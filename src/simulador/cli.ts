// Este archivo es un punto de entrada, como `src/index.ts`, y el único de los
// dos que no importa `src/config/env.ts` —el simulador no necesita la clave de
// Claude ni el token de la Graph API—. Sin esta línea, el `.env` se cargaría de
// rebote por el primer módulo de configuración que alguien importe, y el día que
// ese import se reordene Prisma se quedaría sin `DATABASE_URL`.
import 'dotenv/config';
import { createInterface } from 'node:readline';
import { agenteFalso } from '../agent/agente.falso';
import {
  crearAgenteDeClaude,
  crearClienteDelSdk,
  REINTENTOS_DE_LA_REDACCION,
} from '../agent/claude.client';
import { crearRedaccionDeClaude } from '../agent/redactor';
import { crearEjecutor } from '../agent/executors';
import { encolarActualizacion, encolarBorrado, encolarCreacion } from '../calendar/cola';
import { verificacionApagada } from '../calendar/verificacion-previa';
import { leerDatosDeLaBarberia } from '../agent/datos';
import { leerEnvClaude } from '../config/env.claude';
import type { Agente } from '../conversation/orchestrator';
import { ejecutarCiclo, type Redaccion } from '../conversation/orchestrator';
import { esAdministrador } from '../conversation/remitente';
import { crearAgenteConAtajos } from '../conversation/shortcuts';
import { contandoTokens, sumarUsos, type UsoDeTokens } from '../eval/correr';
import { correrElLote } from '../eval/lote';
import { prisma } from '../db/prisma';
import { redis } from '../db/redis';
import type { ClaveConversacion } from '../types';
import {
  elegirBarberia,
  generadorDeIds,
  interpretarArgumentos,
  interpretarLinea,
  lectorDeLineas,
  TEXTO_AYUDA,
} from './entrada';
import {
  formatearBienvenida,
  formatearEnviado,
  formatearGastoDeLaConversacion,
  formatearResultado,
} from './salida';
import { procesarMensaje } from './sesion';

/**
 * El simulador: conversar con el agente desde la consola, sin número de
 * WhatsApp, sin túnel y sin credenciales de Meta (D16).
 *
 * Resuelve tres cosas de una: deja construir el sistema entero sin esperar el
 * número de prueba, hace medible RF-6.7 —la suite de evaluación por WhatsApp
 * real sería lenta, cara y dependería de que alguien conteste— y muestra la
 * salida exacta de cada mensaje con su largo en caracteres, que en el teléfono
 * no se puede inspeccionar.
 *
 * Este archivo es **cableado**, como `src/index.ts`: lee los argumentos, abre la
 * consola, arma los puertos y nada más. Lo que se puede probar vive al lado y
 * tiene tests: `entrada.ts` (de lo tecleado a un mensaje), `sesion.ts` (el
 * borde) y `salida.ts` (lo que se imprime).
 *
 * Necesita Postgres y Redis, nada más: por omisión el agente es el maniquí de
 * T29 y el envío se imprime hasta T44. Con `--claude` habla con el modelo de
 * verdad (T34), y entonces también necesita `ANTHROPIC_API_KEY`. Ese es el
 * reparto a propósito: el maniquí es gratis e instantáneo y sirve para probar
 * la plomería, y gastar tokens es algo que se pide explícitamente.
 *
 * Importante: **escribe de verdad**. Usa la misma base y la misma Redis que el
 * servidor, y deja filas en `Cliente`, `Conversacion` y `EventoAgente`. Es lo
 * que se quiere para probar, y es el motivo por el que se apunta a la base local
 * de `docker compose`, no a una con clientes.
 */

const PROMPT = 'vos> ';

async function main(): Promise<void> {
  try {
    await conversar();
  } finally {
    await prisma.$disconnect();
    // Si no se mandó ningún mensaje, la conexión perezosa nunca se abrió y
    // `quit` se queja de cerrar algo que no está abierto. No es un problema.
    await redis.quit().catch(() => undefined);
  }
}

async function conversar(): Promise<void> {
  const leido = interpretarArgumentos(process.argv.slice(2));
  if (!leido.ok) return fallar(leido.error);

  const { barberiaId, telefono, claude, lote, corpus } = leido.opciones;

  // Antes de tocar la base: si se pidió el modelo real y falta la clave, que
  // corte acá con el mensaje de qué falta y no después de haber escrito. Sale
  // por `fallar` como los demás errores de arranque: lo que hay que leer es qué
  // variable falta, no treinta líneas de pila.
  let armado;
  try {
    armado = claude
      ? agenteDeClaude()
      : // Sin `--claude` no hay segunda vuelta y salen los moldes: es lo que
        // hace que el simulador arranque sin clave y sin gastar un token.
        {
          agente: agenteFalso(),
          redactar: undefined,
          modelo: null,
          tokens: undefined,
          gasto: undefined,
          cache: false,
        };
  } catch (error) {
    return fallar(error instanceof Error ? error.message : String(error));
  }
  const { agente, redactar, modelo, tokens, gasto, cache: cacheando } = armado;

  const elegida = elegirBarberia(
    await prisma.barberia.findMany({
      select: { id: true, nombre: true, telefonoAdmin: true, zonaHoraria: true },
      orderBy: { nombre: 'asc' },
    }),
    barberiaId,
  );
  if (!elegida.ok) return fallar(elegida.error);
  const barberia = elegida.barberia;

  // El lote no es una conversación: son mediciones que no se hablan entre sí
  // (T51). No abre la consola porque no hay nadie tecleando, y no pasa por el
  // ciclo porque medir el mapeo no requiere ejecutar nada —el motivo entero
  // está en `src/eval/contexto.ts`—.
  if (lote) {
    return await correrElLote({
      db: prisma,
      agente,
      leerDatos: leerDatosDeLaBarberia(prisma),
      barberia,
      modelo,
      tokens,
      corpus,
    });
  }

  console.log(
    formatearBienvenida({
      barberia,
      telefono,
      esAdministrador: esAdministrador(barberia, telefono),
      modelo,
    }),
  );

  /**
   * El agente —maniquí o real—, los ejecutores y el envío de T44.
   *
   * El ejecutor es el de verdad desde T35: `registrar_nombre` y
   * `listar_servicios` escriben y leen Postgres, y las otras seis contestan que
   * todavía no están. `ejecutorFalso` sigue vivo para los tests del ciclo, que
   * no quieren una base para probar la plomería.
   */
  const correrCiclo = (
    clave: ClaveConversacion,
    ciclo: {
      sesionNueva: boolean;
      idRespuesta: string | null;
      ahora: Date;
      enviadoEn: Date | null;
    },
  ) =>
    ejecutarCiclo(
      {
        db: prisma,
        // Con los atajos adelante, igual que en producción: `/boton confirmar`
        // y `/lista srv:<id>` tienen que hacer acá lo mismo que en el
        // teléfono, o el simulador mentiría (D16).
        agente: crearAgenteConAtajos(agente),
        // La segunda vuelta (spec 007). Solo con `--claude`: con el maniquí no
        // hay a quién pedirle un borrador, y el molde es lo que sale.
        redactar,
        // Encola de verdad: el simulador escribe en la base de verdad, así que
        // a un turno real le corresponde su evento. Sin un worker arriba el job
        // espera en la cola, que es lo mismo que le pasa a un turno confirmado
        // mientras el servidor está reiniciando.
        ejecutar: crearEjecutor(prisma, {
          espejo: { encolarCreacion, encolarActualizacion, encolarBorrado },
          // Apagada: el simulador necesita Postgres y Redis y nada más (D16),
          // así que no lleva las credenciales de Google. Confirma por el mismo
          // camino que un servidor con Google caído, que es RF-6.3.
          verificarEnElCalendario: verificacionApagada,
        }),
        enviar: async (destino, mensaje) => {
          console.log(formatearEnviado(destino, mensaje));
        },
      },
      barberia,
      {
        telefono: clave.telefono,
        sesionNueva: ciclo.sesionNueva,
        idRespuesta: ciclo.idRespuesta,
        ahora: ciclo.ahora,
        // Lo que se escribe en la consola acaba de escribirse: acá no hay
        // reintentos de Meta que puedan entregar algo viejo (T52c).
        atraso: null,
      },
    );

  const nuevoId = generadorDeIds();
  const consola = createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: PROMPT,
  });

  // Ctrl+C cierra la consola en vez de voltear el proceso, así las conexiones se
  // sueltan igual que con `/salir` y con Ctrl+D.
  consola.once('SIGINT', () => consola.close());
  const proximaLinea = lectorDeLineas(consola);

  try {
    for (;;) {
      consola.prompt();
      const linea = await proximaLinea();
      if (linea === null) break;

      const accion = interpretarLinea(linea, { telefono, waMessageId: nuevoId() });

      if (accion.tipo === 'salir') break;
      if (accion.tipo === 'nada') continue;
      if (accion.tipo === 'ayuda') {
        console.log(TEXTO_AYUDA);
        continue;
      }
      if (accion.tipo === 'error') {
        console.error(accion.texto);
        continue;
      }

      // Un fallo del ciclo sale a la vista y no corta la sesión: lo que se está
      // haciendo acá es justamente probar, y la conversación sigue sirviendo.
      try {
        const resultado = await procesarMensaje(barberia.id, accion.mensaje, { correrCiclo });
        console.log(formatearResultado(resultado));
      } catch (error) {
        console.error('· el mensaje no se pudo procesar', error);
      }
    }
  } finally {
    consola.close();
    // Al cerrar y no por mensaje: el número que decide algo es el de la
    // conversación entera (RF-7.1), y renglón por renglón taparía el mensaje.
    // Con el maniquí no se imprime nada: no hubo gasto que cobrar.
    if (gasto !== undefined && modelo !== null) {
      console.log(formatearGastoDeLaConversacion({ ...gasto(), modelo, cacheando }));
    }
  }
}

/**
 * El agente de verdad (T34). Devuelve también con qué modelo, para que lo diga
 * la bienvenida: a partir de acá cada mensaje que se escriba es una llamada a
 * la API, y eso tiene que estar a la vista.
 */
function agenteDeClaude(): {
  agente: Agente;
  redactar: Redaccion;
  modelo: string;
  tokens: () => UsoDeTokens;
  /** Las dos vueltas por separado, que es lo que se cobra al cerrar (R24). */
  gasto: () => { decision: UsoDeTokens; redaccion: UsoDeTokens };
  /** Si el caché va puesto (R25). Lo necesita el cierre: los dos contadores en
   * cero no distinguen *no se pidió* de *se pidió y no se activó*. */
  cache: boolean;
} {
  const { apiKey, modelo, timeoutRedaccionMs, cache } = leerEnvClaude();

  // El puerto del SDK va envuelto para sumar lo que gastó cada llamada. Es la
  // única forma de saber el costo sin tocar `claude.client.ts`, que descarta
  // `usage` porque no tiene dónde ponerlo: `Agente` devuelve la decisión y
  // nada más. En la consola el contador no se mira; en el lote es el dato.
  const medido = contandoTokens(crearClienteDelSdk({ apiKey }));

  // **Dos clientes y dos contadores** (spec 007, R20). Dos porque el
  // presupuesto de la segunda vuelta es otro —el techo corto de R18 y cero
  // reintentos— y eso se fija al armar el cliente. Dos contadores porque cada
  // uno cuenta lo suyo, y lo que el simulador muestra es la suma: lo que cuesta
  // un mensaje ahora son **las dos llamadas**, y mostrar solo la primera
  // escondería justo lo que R24 tiene que medir.
  const medidoDeLaRedaccion = contandoTokens(
    crearClienteDelSdk({
      apiKey,
      timeoutMs: timeoutRedaccionMs,
      reintentos: REINTENTOS_DE_LA_REDACCION,
    }),
  );

  return {
    modelo,
    tokens: () => sumarUsos(medido.total(), medidoDeLaRedaccion.total()),
    // La suma le sirve al lote, que mide una vuelta sola; a la conversación no:
    // lo que RF-7.1 pregunta es cuánto puso **cada** vuelta, porque la primera
    // es la línea base de la segunda.
    gasto: () => ({ decision: medido.total(), redaccion: medidoDeLaRedaccion.total() }),
    cache,
    agente: crearAgenteDeClaude({
      mensajes: medido.mensajes,
      leerDatos: leerDatosDeLaBarberia(prisma),
      modelo,
      // El interruptor de R25: con `ANTHROPIC_CACHE=0` esta misma
      // conversación se vuelve a correr sin caché, y las dos son comparables.
      cache,
    }),
    redactar: crearRedaccionDeClaude({
      mensajes: medidoDeLaRedaccion.mensajes,
      leerDatos: leerDatosDeLaBarberia(prisma),
      modelo,
    }),
  };
}

function fallar(error: string): void {
  console.error(error);
  process.exitCode = 1;
}

void main();
