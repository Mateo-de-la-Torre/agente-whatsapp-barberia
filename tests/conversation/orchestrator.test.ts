import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { RESULTADO_DERIVADA } from '../../src/agent/executors/derivar';
import {
  crearEjecutor,
  RESULTADO_ARGUMENTOS_INVALIDOS,
  type PuertosDeLosEjecutores,
} from '../../src/agent/executors';
import {
  FUNCION_MENSAJE_ATRASADO,
  TECHO_DE_CARACTERES_DE_LA_REDACCION,
  TEXTO_ADMINISTRADOR,
  TEXTO_ERROR,
  ejecutarCiclo,
  type Agente,
  type ContextoDelAgente,
  type DecisionDelAgente,
  type Ejecutor,
  type Enviar,
  type PuertosDelCiclo,
  type Redaccion,
} from '../../src/conversation/orchestrator';
import { moldeDeHoy, SITUACIONES } from '../../src/eval/situaciones';
import type { DatosDeLaLlamada } from '../../src/messages/datos-de-la-salida';
import type { MensajeAlCliente, MensajeParaMandar } from '../../src/messages/mensaje';
import { agenteFalso, ejecutorFalso, FUNCION_FALSA } from '../../src/agent/agente.falso';
import {
  PREFIJO_DE_LA_REPETICION,
  textoMensajeAtrasado,
  textoPedirCuando,
} from '../../src/messages/compose';
import {
  agregarDelAgente,
  agregarDelCliente,
  leerHistorial,
} from '../../src/conversation/historial';
import { crearAgenteConAtajos } from '../../src/conversation/shortcuts';
import { derivar } from '../../src/conversation/state';
import { redis } from '../../src/db/redis';

/**
 * El ciclo completo, con un agente falso (RNF-2, RNF-6).
 *
 * Lo que se prueba acá no es qué contesta el agente —eso es del modelo, y en
 * esta tarea el agente es un maniquí— sino la plomería: que las piezas que
 * venimos escribiendo se enhebren en el orden del plan, que **todo ciclo que
 * llega al agente deje exactamente una fila** en `EventoAgente` (RNF-6) y que
 * ningún mensaje quede sin respuesta, ni cuando algo explota (RNF-2).
 *
 * Va contra Postgres y contra Redis de verdad, porque lo que hay que ver es qué
 * filas quedaron y qué quedó en el historial. Los tres puertos del ciclo —quién
 * decide, quién ejecuta y quién manda el mensaje— son dobles: son justamente lo
 * que todavía no existe.
 */
const prisma = new PrismaClient();

/** Los puertos del calendario no son asunto de este archivo: solo tienen que existir. */
const PUERTOS_FALSOS: PuertosDeLosEjecutores = {
  espejo: {
    encolarCreacion: async () => undefined,
    encolarActualizacion: async () => undefined,
    encolarBorrado: async () => undefined,
  },
  verificarEnElCalendario: async () => ({ veredicto: 'libre' }),
};
let hayBase = false;
let hayRedis = false;

const PREFIJO = 'test-ciclo-';
const marca = `${PREFIJO}${Date.now()}`;
const ids = { barberia: '', conServicios: '' };

const ADMIN = '543415558001';
const CLIENTE = '543415558002';

/** Un martes de 2027 a las 10:00 de Funes: lejos de cualquier dato real. */
const AHORA = new Date('2027-05-04T13:00:00.000Z');

/** La zona no la mira el ciclo; viaja para el compositor (T41). */
const ZONA = 'America/Argentina/Cordoba';

const barberia = () => ({ id: ids.barberia, telefonoAdmin: ADMIN, zonaHoraria: ZONA });
const clave = (telefono = CLIENTE) => ({ barberiaId: ids.barberia, telefono });

/** Los puertos del ciclo, todos dobles salvo la base. */
function puertos(sobre: Partial<PuertosDelCiclo> = {}): PuertosDelCiclo {
  return {
    db: prisma,
    agente: agenteFalso(),
    ejecutar: ejecutorFalso(),
    enviar: vi.fn(async () => {}),
    ...sobre,
  };
}

function correr(
  sobre: Partial<PuertosDelCiclo> = {},
  entrada: {
    telefono?: string;
    sesionNueva?: boolean;
    idRespuesta?: string;
    /** Los minutos de atraso del mensaje (T52c). Por omisión, llegó a tiempo. */
    atraso?: number;
  } = {},
) {
  const puertosDelCiclo = puertos(sobre);
  return {
    puertosDelCiclo,
    resultado: ejecutarCiclo(puertosDelCiclo, barberia(), {
      telefono: entrada.telefono ?? CLIENTE,
      sesionNueva: entrada.sesionNueva ?? true,
      idRespuesta: entrada.idRespuesta ?? null,
      ahora: AHORA,
      atraso: entrada.atraso ?? null,
    }),
  };
}

const eventos = () => prisma.eventoAgente.findMany({ where: { barberiaId: ids.barberia } });
const contarClientes = () => prisma.cliente.count({ where: { barberiaId: ids.barberia } });

async function borrarBarberias(barberias: string[]) {
  if (barberias.length === 0) return;
  const where = { barberiaId: { in: barberias } };
  await prisma.eventoAgente.deleteMany({ where });
  await prisma.bloqueOcupado.deleteMany({ where });
  await prisma.turno.deleteMany({ where });
  await prisma.servicio.deleteMany({ where });
  await prisma.transcripcionConversacion.deleteMany({ where });
  await prisma.conversacion.deleteMany({ where });
  await prisma.cliente.deleteMany({ where });
  await prisma.barberia.deleteMany({ where: { id: { in: barberias } } });
}

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    hayBase = true;
  } catch {
    /* sin base: cada test se saltea solo */
  }
  try {
    await redis.ping();
    hayRedis = true;
  } catch {
    /* sin Redis: idem */
  }
  if (!hayBase) return;

  const viejas = await prisma.barberia.findMany({
    where: { telefono: { startsWith: PREFIJO } },
    select: { id: true },
  });
  await borrarBarberias(viejas.map((b) => b.id));

  ids.barberia = (
    await prisma.barberia.create({
      data: {
        nombre: 'ciclo',
        telefono: `${marca}-negocio`,
        whatsappPhoneNumberId: `${marca}-negocio`,
        telefonoAdmin: ADMIN,
        direccion: 'Funes',
      },
    })
  ).id;

  // La segunda barbería existe para T52l: la lista de servicios abajo del
  // saludo necesita servicios cargados, y la de arriba no tiene ninguno a
  // propósito —el resto del archivo prueba la plomería con ejecutores falsos—.
  ids.conServicios = (
    await prisma.barberia.create({
      data: {
        nombre: 'ciclo con servicios',
        telefono: `${marca}-con-servicios`,
        whatsappPhoneNumberId: `${marca}-con-servicios`,
        telefonoAdmin: ADMIN,
        direccion: 'Funes',
        servicios: {
          create: [
            {
              nombre: 'Corte de pelo',
              nombreCorto: 'Corte de pelo',
              categoria: 'Cortes de pelo',
              precio: 17000,
              duracionMin: 40,
              orden: 0,
            },
            {
              nombre: 'Afeitado de barba',
              nombreCorto: 'Afeitado de barba',
              categoria: 'Emprolijamiento de barba',
              precio: 9000,
              duracionMin: 30,
              orden: 1,
            },
          ],
        },
      },
    })
  ).id;
}, 30000);

beforeEach(async () => {
  if (hayBase) {
    const where = { barberiaId: { in: [ids.barberia, ids.conServicios] } };
    await prisma.eventoAgente.deleteMany({ where });
    await prisma.transcripcionConversacion.deleteMany({ where });
    await prisma.conversacion.deleteMany({ where });
    // Los turnos antes que los clientes, y no por prolijidad: un turno que
    // quedó colgado le rompe el borrado del cliente por clave ajena, y el
    // archivo entero se cae a partir del test siguiente. Entraron con T52q.
    await prisma.bloqueOcupado.deleteMany({ where });
    await prisma.turno.deleteMany({ where });
    await prisma.cliente.deleteMany({ where });
  }
  if (hayRedis) {
    const claves = await redis.keys('hist:*');
    if (claves.length > 0) await redis.del(...claves);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (hayBase) await borrarBarberias([ids.barberia, ids.conServicios]);
  await prisma.$disconnect();
  if (hayRedis) redis.disconnect();
});

/** El ciclo necesita las dos cosas: el estado está en Postgres, el historial en Redis. */
function prueba(nombre: string, fn: () => Promise<void>, timeout?: number) {
  it(
    nombre,
    async (ctx) => {
      if (!hayBase || !hayRedis) {
        ctx.skip('faltan Postgres o Redis: levantalos con `docker compose up -d`');
      }
      await fn();
    },
    timeout,
  );
}

/** Lo que el webhook va a dejar antes de encolar (T30): el mensaje del cliente. */
async function llegaUnMensaje(texto = 'hola', waMessageId = `wamid.${Date.now()}`) {
  await agregarDelCliente(clave(), { texto, waMessageId });
}

/** Un agente que decide lo que el test quiera. */
function agenteQueDecide(decision: DecisionDelAgente): Agente {
  return vi.fn(async () => decision);
}

/** Un agente que anota qué contexto recibió, para poder mirarlo después. */
function agenteQueAnota(): { agente: Agente; visto: () => ContextoDelAgente } {
  let capturado: ContextoDelAgente | null = null;
  const agente: Agente = vi.fn(async (contexto): Promise<DecisionDelAgente> => {
    capturado = contexto;
    return { tipo: 'respuesta', origen: 'falso', texto: 'ok' };
  });

  return {
    agente,
    visto: () => {
      if (capturado === null) throw new Error('nunca se llamó al agente');
      return capturado;
    },
  };
}

describe('orchestrator.ts', () => {
  describe('lo que la tarea pide', () => {
    prueba('un mensaje entrante produce exactamente una fila en EventoAgente', async () => {
      await llegaUnMensaje();

      await correr().resultado;

      const filas = await eventos();
      expect(filas).toHaveLength(1);
      expect(filas[0]).toMatchObject({
        // El literal y no `FUNCION_FALSA`: comparar la constante contra sí misma
        // es una tautología que pasa con cualquier valor.
        funcion: 'listar_servicios',
        resultado: 'ok',
        origen: 'falso',
      });
      expect(FUNCION_FALSA).toBe('listar_servicios');
      // Cuelga de la conversación de este cliente, que es lo que la hace
      // reconstruible (RNF-6).
      const conversacion = await prisma.conversacion.findFirstOrThrow({
        where: { barberiaId: ids.barberia },
      });
      expect(filas[0]?.conversacionId).toBe(conversacion.id);
    });

    prueba('una excepción forzada también produce una, con resultado de error', async () => {
      await llegaUnMensaje();
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const agente: Agente = vi.fn(async () => {
        throw new Error('se cayó el modelo');
      });

      await correr({ agente }).resultado;

      const filas = await eventos();
      expect(filas).toHaveLength(1);
      expect(filas[0]?.resultado).toBe('ERROR_INTERNO');
      // Dice la verdad sobre lo que pasó: no llegó a haber decisión.
      expect(filas[0]?.funcion).toBe('sin_decision');
      expect(filas[0]?.argumentos).toBeNull();
    });
  });

  describe('el ciclo, de punta a punta', () => {
    prueba('le responde al cliente lo que el ejecutor devolvió', async () => {
      await llegaUnMensaje();
      const ejecutar: Ejecutor = vi.fn(async () => ({
        resultado: 'ok',
        texto: 'tenemos a las 10',
      }));

      const { puertosDelCiclo, resultado } = correr({ ejecutar });
      await resultado;

      expect(puertosDelCiclo.enviar).toHaveBeenCalledWith(CLIENTE, {
        resultado: 'ok',
        texto: 'tenemos a las 10',
      });
    });

    prueba('la lista y los botones del compositor llegan al envío', async () => {
      // Hasta T44 el puerto llevaba solo el texto, así que la lista de T42 y los
      // botones de T43 viajaban sin que los tipos los vieran: el ciclo los
      // podía tirar a la basura y ningún test se iba a enterar.
      await llegaUnMensaje();
      const botones = [{ id: 'confirmar', titulo: 'Confirmar' }];
      const ejecutar: Ejecutor = vi.fn(async () => ({
        resultado: 'ok',
        texto: '¿Confirmo?',
        botones,
      }));

      const { puertosDelCiclo, resultado } = correr({ ejecutar });
      await resultado;

      expect(puertosDelCiclo.enviar).toHaveBeenCalledWith(
        CLIENTE,
        expect.objectContaining({ botones }),
      );
    });

    prueba('la respuesta queda en el historial, para el próximo mensaje', async () => {
      await llegaUnMensaje('hola');
      const ejecutar: Ejecutor = vi.fn(async () => ({ resultado: 'ok', texto: 'buenas!' }));

      await correr({ ejecutar }).resultado;

      // El maniquí decide una función, así que la entrada que queda es la
      // llamada (T40). Qué rol lleva cada caso lo fijan los dos tests de abajo;
      // lo que importa acá es que el texto que leyó el cliente esté.
      const { mensajes } = await leerHistorial(clave());
      expect(mensajes.map((m) => m.texto)).toEqual(['hola', 'buenas!']);
    });

    prueba('si hubo función, al historial va la llamada y no solo el texto (T40)', async () => {
      // Lo que el modelo necesita para saber que la herramienta ya corrió. Con
      // solo el texto, a "sí, confirmame" volvía a pedir `preparar_turno`.
      await llegaUnMensaje('el martes a las 2');
      const agente = agenteQueDecide({
        tipo: 'funcion',
        origen: 'claude',
        funcion: 'preparar_turno',
        argumentos: { servicio_id: 'srv-corte' },
      });
      const ejecutar: Ejecutor = vi.fn(async () => ({
        resultado: 'PROPUESTA',
        texto: 'Corte el martes a las 14:00. Confirmame.',
      }));

      await correr({ agente, ejecutar }).resultado;

      const { mensajes } = await leerHistorial(clave());
      const llamada = mensajes[1];
      if (llamada === undefined || llamada.rol !== 'herramienta') {
        throw new Error('se esperaba una entrada de herramienta');
      }
      expect(llamada.funcion).toBe('preparar_turno');
      expect(llamada.argumentos).toEqual({ servicio_id: 'srv-corte' });
      expect(llamada.resultado).toBe('PROPUESTA');
      expect(llamada.texto).toContain('Confirmame');
    });

    prueba('y con ellos los datos que respaldan el texto (T52n)', async () => {
      // El eslabón que T52j dejó como lección: un test del armado no cubre el
      // cableado. Allá los tests probaban que el prompt ponía el nombre, pero
      // nada probaba que el cliente del modelo se lo pasara, que era el bug.
      // Acá se mira lo que **queda guardado**, que es lo que el ciclo siguiente
      // va a leer para armar el `tool_result`.
      await llegaUnMensaje('tengo turno?');
      const agente = agenteQueDecide({
        tipo: 'funcion',
        origen: 'claude',
        funcion: 'consultar_turno',
        argumentos: {},
      });
      const ejecutar: Ejecutor = vi.fn(async () => ({
        resultado: 'TURNO_ACTIVO',
        texto: 'Tenés Corte de pelo el sábado a las 09:20.',
        datos: {
          escrituraConfirmada: false,
          turno: {
            fecha: '2026-11-21',
            dia: 'hoy',
            diaConNumero: 'el sábado 21',
            hora: '09:20',
            servicio: 'Corte de pelo',
            precio: 17000,
            precioEnPesos: '$17.000',
            duracionMin: 40,
            duracionTexto: '40 min',
          },
        },
      }));

      await correr({ agente, ejecutar }).resultado;

      const { mensajes } = await leerHistorial(clave());
      const llamada = mensajes[1];
      if (llamada === undefined || llamada.rol !== 'herramienta') {
        throw new Error('se esperaba una entrada de herramienta');
      }
      expect(llamada.datos).toEqual({
        escrituraConfirmada: false,
        turno: {
          fecha: '2026-11-21',
          // Los tres que R9 agregó: el valor renderizado al lado del número,
          // que es lo que vuelve verificable un "$17.000" del texto (DT-4).
          dia: 'hoy',
          diaConNumero: 'el sábado 21',
          hora: '09:20',
          servicio: 'Corte de pelo',
          precio: 17000,
          precioEnPesos: '$17.000',
          duracionMin: 40,
          duracionTexto: '40 min',
        },
      });
    });

    prueba('un resultado sin datos no inventa un objeto vacío', async () => {
      await llegaUnMensaje('tengo turno?');
      const agente = agenteQueDecide({
        tipo: 'funcion',
        origen: 'claude',
        funcion: 'consultar_turno',
        argumentos: {},
      });
      const ejecutar: Ejecutor = vi.fn(async () => ({
        resultado: 'SIN_TURNO',
        texto: 'No te encuentro ningún turno reservado.',
      }));

      await correr({ agente, ejecutar }).resultado;

      const { mensajes } = await leerHistorial(clave());
      const llamada = mensajes[1];
      if (llamada === undefined || llamada.rol !== 'herramienta') {
        throw new Error('se esperaba una entrada de herramienta');
      }
      expect(llamada.datos).toBeUndefined();
    });

    prueba('una respuesta directa sigue yendo como mensaje del agente', async () => {
      await llegaUnMensaje('gracias!');
      const agente = agenteQueDecide({ tipo: 'respuesta', origen: 'claude', texto: 'de nada' });

      await correr({ agente }).resultado;

      const { mensajes } = await leerHistorial(clave());
      expect(mensajes[1]?.rol).toBe('agente');
    });

    prueba('crea el cliente y la conversación si es la primera vez que escribe', async () => {
      await llegaUnMensaje();

      await correr().resultado;

      expect(await contarClientes()).toBe(1);
      expect(await prisma.conversacion.count({ where: { barberiaId: ids.barberia } })).toBe(1);
    });

    prueba('le pasa al agente el historial y el estado de la conversación', async () => {
      await llegaUnMensaje('quiero un corte');
      const { agente, visto } = agenteQueAnota();

      await correr({ agente }).resultado;

      const contexto = visto();
      expect(contexto.mensajes.map((m) => m.texto)).toEqual(['quiero un corte']);
      expect(contexto.estado.repreguntas).toBe(0);
      expect(contexto.estado.derivada).toBe(false);
      // Y quién es, que es de donde sale el pedido de nombre (RF-1.2).
      expect(contexto.cliente.nombre).toBeNull();
      expect(contexto.barberia.id).toBe(ids.barberia);
    });

    prueba('una respuesta sin función queda como respuesta_directa, sin argumentos', async () => {
      await llegaUnMensaje();
      const agente = agenteQueDecide({ tipo: 'respuesta', origen: 'claude', texto: 'hola!' });

      const { puertosDelCiclo, resultado } = correr({ agente });
      await resultado;

      const [fila] = await eventos();
      expect(fila?.funcion).toBe('respuesta_directa');
      expect(fila?.argumentos).toBeNull();
      expect(fila?.origen).toBe('claude');
      // El texto sale tal cual: una respuesta directa no pasa por el ejecutor.
      expect(puertosDelCiclo.enviar).toHaveBeenCalledWith(CLIENTE, {
        resultado: 'ok',
        texto: 'hola!',
      });
    });

    prueba('registra la función con sus argumentos y el resultado del ejecutor', async () => {
      await llegaUnMensaje();
      const agente = agenteQueDecide({
        tipo: 'funcion',
        origen: 'atajo',
        funcion: 'buscar_disponibilidad',
        argumentos: { servicio_id: 'srv-1', franja: 'tarde' },
      });
      const ejecutar: Ejecutor = vi.fn(async () => ({
        resultado: 'AGENDA_LLENA',
        texto: 'no me queda nada',
      }));

      await correr({ agente, ejecutar }).resultado;

      const [fila] = await eventos();
      expect(fila).toMatchObject({
        funcion: 'buscar_disponibilidad',
        resultado: 'AGENDA_LLENA',
        origen: 'atajo',
      });
      expect(fila?.argumentos).toEqual({ servicio_id: 'srv-1', franja: 'tarde' });
    });

    prueba('el origen lo declara quien decidió, no el ciclo', async () => {
      // Sin esto el promedio de latencia de RNF-1 mezcla los atajos de 50 ms con
      // las llamadas al modelo, y ninguno de los dos números dice nada.
      await llegaUnMensaje();
      const agente = agenteQueDecide({ tipo: 'respuesta', origen: 'atajo', texto: 'listo' });

      await correr({ agente }).resultado;

      expect((await eventos())[0]?.origen).toBe('atajo');
    });

    prueba('la señal de sesión nueva llega hasta el estado', async () => {
      // Quien la sabe es el historial (T24) y quien la usa es `state.ts` (T27):
      // el ciclo es el que la transporta.
      await llegaUnMensaje();
      await correr({}, { sesionNueva: false }).resultado;
      const conversacion = await prisma.conversacion.findFirstOrThrow({
        where: { barberiaId: ids.barberia },
      });
      await prisma.conversacion.update({
        where: { id: conversacion.id },
        data: { repreguntas: 2, turnoOfrecido: true },
      });

      const { agente, visto } = agenteQueAnota();
      await correr({ agente }, { sesionNueva: true }).resultado;

      expect(visto().estado.repreguntas).toBe(0);
      expect(visto().estado.turnoOfrecido).toBe(false);
    });

    prueba('si la sesión no es nueva, los contadores se conservan', async () => {
      // El complemento del test de arriba: sin esto, un ciclo que resetea
      // siempre pasaría las dos pruebas igual, y el cliente perdería a mitad de
      // la charla el turno que ya se le había ofrecido.
      await llegaUnMensaje();
      await correr({}, { sesionNueva: false }).resultado;
      const conversacion = await prisma.conversacion.findFirstOrThrow({
        where: { barberiaId: ids.barberia },
      });
      await prisma.conversacion.update({
        where: { id: conversacion.id },
        data: { repreguntas: 2, turnoOfrecido: true },
      });

      const { agente, visto } = agenteQueAnota();
      await correr({ agente }, { sesionNueva: false }).resultado;

      expect(visto().estado.repreguntas).toBe(2);
      expect(visto().estado.turnoOfrecido).toBe(true);
    });

    prueba('el agente ve el instante del ciclo, no el reloj de la máquina', async () => {
      // Es lo que el system prompt necesita para decirle al modelo qué día es
      // en la barbería (RF-2.15, T33 y T34). Si saliera de un `new Date()`
      // adentro del agente, ningún test podría fijar una fecha.
      await llegaUnMensaje();
      const { agente, visto } = agenteQueAnota();

      await correr({ agente }).resultado;

      expect(visto().ahora).toEqual(AHORA);
    });

    prueba('el agente ve el id del botón que el cliente tocó (T45)', async () => {
      // El ciclo lo pasa y no lo mira: el único que lo entiende es el atajo,
      // que se envuelve alrededor del agente. Sin este viaje, el `id` muere en
      // la bandeja y tocar un botón no hace nada.
      await llegaUnMensaje();
      const { agente, visto } = agenteQueAnota();

      await correr({ agente }, { idRespuesta: 'confirmar' }).resultado;

      expect(visto().idRespuesta).toBe('confirmar');
    });

    prueba('el que escribió llega al agente sin ningún id', async () => {
      await llegaUnMensaje('hola');
      const { agente, visto } = agenteQueAnota();

      await correr({ agente }).resultado;

      expect(visto().idRespuesta).toBeNull();
    });

    prueba('el agente ve el nombre del cliente que ya lo había dado', async () => {
      await prisma.cliente.create({
        data: { barberiaId: ids.barberia, telefono: CLIENTE, nombre: 'Rodrigo' },
      });
      await llegaUnMensaje();
      const { agente, visto } = agenteQueAnota();

      await correr({ agente }).resultado;

      expect(visto().cliente.nombre).toBe('Rodrigo');
    });

    prueba('la latencia que se registra es el tiempo que tardó el ciclo', async () => {
      // Es el número que alimenta la medición de RNF-1: un cero fijo pasaría
      // desapercibido y haría que el sistema parezca instantáneo para siempre.
      await llegaUnMensaje();
      const agente: Agente = vi.fn(async (): Promise<DecisionDelAgente> => {
        await new Promise((listo) => setTimeout(listo, 20));
        return { tipo: 'respuesta', origen: 'falso', texto: 'ok' };
      });

      await correr({ agente }).resultado;

      expect((await eventos())[0]?.latenciaMs).toBeGreaterThanOrEqual(20);
    });
  });

  describe('los cortes: a quién no se le contesta como a un cliente', () => {
    prueba('el mensaje del barbero no deja evento ni cliente, y se le avisa', async () => {
      const { puertosDelCiclo, resultado } = correr({}, { telefono: ADMIN });

      expect(await resultado).toEqual({ tipo: 'administrador' });
      expect(await eventos()).toHaveLength(0);
      expect(await contarClientes()).toBe(0);
      expect(puertosDelCiclo.enviar).toHaveBeenCalledWith(ADMIN, { texto: TEXTO_ADMINISTRADOR });
    });

    prueba('el barbero no llega al agente', async () => {
      const agente = agenteQueDecide({ tipo: 'respuesta', origen: 'falso', texto: 'hola' });

      await correr({ agente }, { telefono: ADMIN }).resultado;

      expect(agente).not.toHaveBeenCalled();
    });

    prueba('a una conversación derivada no se le responde nada (RF-6.5)', async () => {
      await llegaUnMensaje();
      // Un primer ciclo para que exista la conversación, y se deriva.
      await correr().resultado;
      const conversacion = await prisma.conversacion.findFirstOrThrow({
        where: { barberiaId: ids.barberia },
      });
      await derivar(prisma, conversacion.id, { horasDerivacion: 12, ahora: AHORA });
      await prisma.eventoAgente.deleteMany({ where: { barberiaId: ids.barberia } });

      const agente = agenteQueDecide({ tipo: 'respuesta', origen: 'falso', texto: 'hola' });
      const { puertosDelCiclo, resultado } = correr({ agente });

      expect(await resultado).toEqual({ tipo: 'derivada' });
      expect(puertosDelCiclo.enviar).not.toHaveBeenCalled();
      expect(agente).not.toHaveBeenCalled();
      // No hubo decisión del agente: no hay nada que registrar.
      expect(await eventos()).toHaveLength(0);
    });

    prueba('la derivación vencida no corta: el ciclo vuelve a atender (RF-6.6)', async () => {
      await llegaUnMensaje();
      await correr().resultado;
      const conversacion = await prisma.conversacion.findFirstOrThrow({
        where: { barberiaId: ids.barberia },
      });
      await prisma.conversacion.update({
        where: { id: conversacion.id },
        data: { derivadaHasta: new Date(AHORA.getTime() - 1000) },
      });
      await prisma.eventoAgente.deleteMany({ where: { barberiaId: ids.barberia } });

      const { puertosDelCiclo, resultado } = correr({}, { sesionNueva: false });

      expect((await resultado).tipo).toBe('respondido');
      expect(puertosDelCiclo.enviar).toHaveBeenCalled();
      expect(await eventos()).toHaveLength(1);
    });
  });

  /**
   * Los dos efectos de la derivación que no son para el cliente (T47).
   *
   * Van **después** de contestarle y los dos best-effort, que es la regla que
   * este archivo ya tenía escrita: *primero se contesta y después se registra*.
   * El aviso le escribe al barbero, que casi nunca tiene la ventana de 24 h
   * abierta (`restricciones-whatsapp.md`), así que **fallar es lo esperable**:
   * si eso volteara el ciclo, el job reintentaría y le mandaría la tarjeta de
   * nuevo a un cliente que ya quedó mudo por 12 h.
   */
  describe('el mensaje que Meta entregó viejo (T52c)', () => {
    prueba('no llega al agente, y se le contesta igual', async () => {
      // El corte entero: con atraso, el ciclo contesta por su cuenta y el modelo
      // no ve el mensaje. Por eso **no puede** tocar la agenda: no hay decisión
      // que validar porque no hubo quien decida (D3).
      await llegaUnMensaje('?');
      const agente = agenteQueDecide({ tipo: 'respuesta', origen: 'falso', texto: 'hola' });

      const ejecutar = vi.fn(ejecutorFalso());
      const { puertosDelCiclo, resultado } = correr({ agente, ejecutar }, { atraso: 7200 });
      await resultado;

      expect(agente).not.toHaveBeenCalled();
      expect(ejecutar).not.toHaveBeenCalled();
      expect(puertosDelCiclo.enviar).toHaveBeenCalledWith(CLIENTE, {
        texto: textoMensajeAtrasado(7200),
      });
      expect(await resultado).toMatchObject({ tipo: 'respondido' });
    });

    // El caso del 2026-11-17 a las 14:24, escrito tal cual: el `?` de cinco días
    // cayó encima de *"¿Te sirve mañana miércoles por la mañana?"* y el modelo lo
    // leyó como el sí. Con la pregunta cambiada por *"¿Te cancelo el turno?"*, ese
    // mismo `?` entraba como confirmación de una cancelación.
    prueba('ni siquiera cuando contestaría perfecto la última pregunta', async () => {
      await agregarDelCliente(clave(), {
        texto: 'claro ya paso hoy a la mañana',
        waMessageId: 'wamid.a',
      });
      await agregarDelAgente(clave(), '¿Te sirve mañana miércoles por la mañana?');
      await llegaUnMensaje('?', 'wamid.b');
      const agente = agenteQueDecide({
        tipo: 'funcion',
        origen: 'falso',
        funcion: 'buscar_disponibilidad',
        argumentos: { franja: 'mañana' },
      });

      const ejecutar = vi.fn(ejecutorFalso());
      await correr({ agente, ejecutar }, { atraso: 7200 }).resultado;

      expect(agente).not.toHaveBeenCalled();
      expect(ejecutar).not.toHaveBeenCalled();
    });

    prueba('queda registrado con nombre propio y origen del sistema', async () => {
      // El nombre propio es lo que permite contarlos en producción, y el origen
      // es para que estos ciclos de milisegundos no bajen el promedio de
      // latencia de RNF-1.
      await llegaUnMensaje('?');

      await correr({}, { atraso: 600 }).resultado;

      const [evento] = await eventos();
      expect(evento?.funcion).toBe(FUNCION_MENSAJE_ATRASADO);
      expect(evento?.origen).toBe('sistema');
      expect(evento?.resultado).toBe('ok');
      expect(evento?.argumentos).toBeNull();
    });

    prueba('la respuesta queda en el historial, para el ciclo que venga', async () => {
      // Si no quedara, el próximo ciclo vería el mensaje viejo sin contestar y
      // podría atenderlo de nuevo.
      await llegaUnMensaje('?');

      await correr({}, { atraso: 600 }).resultado;

      const { mensajes } = await leerHistorial(clave());
      expect(mensajes.map((m) => m.rol)).toEqual(['cliente', 'agente']);
      expect(mensajes.at(-1)?.texto).toBe(textoMensajeAtrasado(600));
    });

    prueba(
      'a una conversación derivada no se le contesta, ni aunque el mensaje sea viejo',
      async () => {
        // El orden de los cortes importa: RF-6.5 gana. Al derivado no se le
        // contesta nada, y un mensaje atrasado no es la excepción.
        await llegaUnMensaje();
        await correr().resultado;
        const conversacion = await prisma.conversacion.findFirstOrThrow({
          where: { barberiaId: ids.barberia },
        });
        await derivar(prisma, conversacion.id, { horasDerivacion: 12, ahora: AHORA });
        await prisma.eventoAgente.deleteMany({ where: { barberiaId: ids.barberia } });

        const { puertosDelCiclo, resultado } = correr({}, { atraso: 7200 });

        expect(await resultado).toEqual({ tipo: 'derivada' });
        expect(puertosDelCiclo.enviar).not.toHaveBeenCalled();
        expect(await eventos()).toHaveLength(0);
      },
    );

    prueba('sin atraso, el ciclo sigue normal y el agente decide', async () => {
      // La contracara, que es la que prueba que el corte no se dispara solo.
      await llegaUnMensaje('hola');
      const agente = agenteQueDecide({ tipo: 'respuesta', origen: 'falso', texto: 'hola!' });

      await correr({ agente }).resultado;

      expect(agente).toHaveBeenCalledTimes(1);
    });
  });

  describe('los efectos de la derivación (RF-6.4, RF-6.5)', () => {
    const AVISO = { texto: 'Te va a escribir un cliente.' };

    /** Lo que el compositor devuelve cuando el ejecutor derivó. */
    const derivando: Ejecutor = () =>
      Promise.resolve({
        // El literal y no la constante: compararla contra sí misma pasaría con
        // cualquier valor. Que sea el mismo lo fija el test de abajo.
        resultado: 'DERIVADA',
        texto: 'Esto te lo resuelve mejor el barbero: escribile al 543415559001.',
        contacto: { nombre: 'Nico', telefono: '543415559001' },
        aviso: { telefono: ADMIN, mensaje: AVISO },
      });

    const transcripciones = () =>
      prisma.transcripcionConversacion.findMany({ where: { barberiaId: ids.barberia } });

    it('el código con el que el ciclo reconoce la derivación es el del ejecutor', () => {
      expect(RESULTADO_DERIVADA).toBe('DERIVADA');
    });

    prueba('el aviso sale al teléfono del barbero, después del mensaje del cliente', async () => {
      await llegaUnMensaje('quiero hablar con el barbero');

      const { puertosDelCiclo, resultado } = correr({ ejecutar: derivando });
      await resultado;

      const enviar = puertosDelCiclo.enviar as ReturnType<typeof vi.fn>;
      expect(enviar).toHaveBeenCalledTimes(2);
      // El orden es el que importa: el cliente primero.
      expect(enviar.mock.calls[0]?.[0]).toBe(CLIENTE);
      expect(enviar.mock.calls[1]).toEqual([ADMIN, AVISO]);
    });

    prueba('un mensaje sin aviso no le escribe a nadie más', async () => {
      await llegaUnMensaje();

      const { puertosDelCiclo, resultado } = correr();
      await resultado;

      expect(puertosDelCiclo.enviar).toHaveBeenCalledTimes(1);
    });

    prueba('si el aviso al barbero falla, el cliente no se entera', async () => {
      // Es el caso **esperable** en el piloto: fuera de la ventana de 24 h Meta
      // exige plantilla y devuelve 131047. Lo que no puede pasar es que el
      // ciclo lo tome por un mensaje que no se mandó.
      const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await llegaUnMensaje('quiero hablar con el barbero');
      const enviar = vi.fn(async (destino: string) => {
        if (destino === ADMIN) throw new Error('la ventana de 24 h está cerrada');
      });

      const { resultado } = correr({ ejecutar: derivando, enviar });

      expect((await resultado).tipo).toBe('respondido');
      // Ni un segundo mensaje al cliente, ni un ERROR_INTERNO en el registro.
      expect(enviar).toHaveBeenCalledTimes(2);
      expect(enviar).not.toHaveBeenCalledWith(CLIENTE, { texto: TEXTO_ERROR });
      expect((await eventos())[0]?.resultado).toBe('DERIVADA');
      expect(avisos).toHaveBeenCalled();
    });

    prueba('la derivación deja el intercambio en TranscripcionConversacion', async () => {
      await llegaUnMensaje('quiero hablar con el barbero');

      await correr({ ejecutar: derivando }).resultado;

      const [fila] = await transcripciones();
      expect(fila?.motivo).toBe('derivacion');
      // Lo que se vuelca es el historial que el ciclo ya había leído, así que
      // lleva lo que el cliente escribió —que es justo lo que el barbero
      // necesita para entender de qué se trata—.
      expect(JSON.stringify(fila?.mensajes)).toContain('quiero hablar con el barbero');
    });

    prueba('si no se le pudo contestar al cliente, no se vuelca nada', async () => {
      // Fija el orden: el volcado va **después** del envío. Si fuera antes, un
      // ciclo que terminó en error dejaría la transcripción de una derivación
      // que el cliente nunca llegó a leer. El volcado del camino de error tiene
      // su propio `motivo` y quedó pendiente (T29).
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await llegaUnMensaje('quiero hablar con el barbero');
      const enviar = vi.fn(async () => {
        throw new Error('no salió el mensaje');
      });

      expect((await correr({ ejecutar: derivando, enviar }).resultado).tipo).toBe('error');

      expect(await transcripciones()).toHaveLength(0);
    });

    prueba('un ciclo que no derivó no vuelca nada', async () => {
      await llegaUnMensaje();

      await correr().resultado;

      expect(await transcripciones()).toHaveLength(0);
    });

    prueba('si el volcado falla, el cliente ya tiene su respuesta', async () => {
      const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(prisma.transcripcionConversacion, 'create').mockRejectedValue(
        new Error('se cayó Postgres justo ahí'),
      );
      await llegaUnMensaje('quiero hablar con el barbero');

      const { puertosDelCiclo, resultado } = correr({ ejecutar: derivando });

      expect((await resultado).tipo).toBe('respondido');
      expect(puertosDelCiclo.enviar).not.toHaveBeenCalledWith(CLIENTE, { texto: TEXTO_ERROR });
      expect(avisos).toHaveBeenCalled();
    });

    prueba('es una fila por derivación, no una por mensaje (RF-6.5)', async () => {
      // El *Hecho cuando* de T47, completo: tras derivar, el mensaje siguiente
      // de ese cliente no genera ninguna respuesta, y la fila sigue siendo una.
      await llegaUnMensaje('quiero hablar con el barbero');
      await correr({ ejecutar: derivando }).resultado;

      // El plazo lo pone el ejecutor de verdad (T39) y acá el ejecutor es un
      // doble, así que se escribe a mano: lo que este test mira es el ciclo
      // siguiente, no quién dejó la marca.
      const conversacion = await prisma.conversacion.findFirstOrThrow({
        where: { barberiaId: ids.barberia },
      });
      await derivar(prisma, conversacion.id, { horasDerivacion: 12, ahora: AHORA });

      await llegaUnMensaje('hola? estas ahi?', `wamid.${Date.now()}-2`);
      const { puertosDelCiclo, resultado } = correr(
        { ejecutar: derivando },
        { sesionNueva: false },
      );

      expect(await resultado).toEqual({ tipo: 'derivada' });
      expect(puertosDelCiclo.enviar).not.toHaveBeenCalled();
      expect(await transcripciones()).toHaveLength(1);
    });
  });

  /**
   * El único camino automático de derivación (RF-6.2).
   *
   * El tope del piloto es 10 y acá se baja a propósito: lo que se prueba es
   * la regla y no el número, y diez ciclos por test serían diez veces el
   * tiempo contra Postgres y Redis. Que el número salga de la fila de la
   * barbería lo fija `repreguntas.test.ts`.
   */
  describe('la derivación por insistencia (RF-6.2)', () => {
    const AVISO = { texto: 'Te va a escribir un cliente.' };

    const derivando: Ejecutor = () =>
      Promise.resolve({
        resultado: 'DERIVADA',
        texto: 'Esto te lo resuelve mejor el barbero: escribile al 543415559001.',
        contacto: { nombre: 'Nico', telefono: '543415559001' },
        aviso: { telefono: ADMIN, mensaje: AVISO },
      });

    const TEXTO_DEL_MODELO = 'No te entendí, ¿me lo escribís de otra forma?';
    const sinEntender = () =>
      agenteQueDecide({ tipo: 'respuesta', origen: 'claude', texto: TEXTO_DEL_MODELO });

    const topeEn = (maxRepreguntas: number) =>
      prisma.barberia.update({ where: { id: ids.barberia }, data: { maxRepreguntas } });

    const contador = async () =>
      (
        await prisma.conversacion.findFirstOrThrow({
          where: { barberiaId: ids.barberia },
          select: { repreguntas: true },
        })
      ).repreguntas;

    const transcripciones = () =>
      prisma.transcripcionConversacion.findMany({ where: { barberiaId: ids.barberia } });

    /** Si el atajo resuelve, el modelo no se tiene que llamar (T45). */
    const elModeloNoSeLlama: Agente = vi.fn(async () => {
      throw new Error('el atajo tenia que resolver sin pasar por el modelo');
    });

    /**
     * Un toque de fila de punta a punta, con `crearAgenteConAtajos` de verdad y
     * no con un agente de mentira: lo que se mide es que el ciclo mire el
     * `origen` que el atajo le pone, y una decision ya armada se saltea justo
     * esa parte. El titulo entra como lo que dijo el cliente, que es lo que
     * hace el webhook, y el `id` entra por el ciclo (T52o).
     */
    const tocaUnaFila = async (titulo: string, numero: number) => {
      await llegaUnMensaje(titulo, `wamid.${Date.now()}-fila-${numero}`);
      await correr(
        { agente: crearAgenteConAtajos(elModeloNoSeLlama) },
        { sesionNueva: false, idRespuesta: 'srv:servicio-corte' },
      ).resultado;
    };

    beforeEach(async () => {
      if (hayBase) await topeEn(2);
    });

    afterEach(async () => {
      // El valor por defecto del esquema, para que los demás describes no
      // hereden un tope de dos y deriven sin pedirlo.
      if (hayBase) await topeEn(10);
    });

    it('el código con el que el ciclo reconoce los argumentos inválidos es el del despachador', () => {
      expect(RESULTADO_ARGUMENTOS_INVALIDOS).toBe('ARGUMENTOS_INVALIDOS');
    });

    prueba('un intercambio antes del tope, el agente sigue contestando', async () => {
      await llegaUnMensaje('mmm');

      const { puertosDelCiclo, resultado } = correr({ agente: sinEntender() });

      expect((await resultado).tipo).toBe('respondido');
      expect(puertosDelCiclo.enviar).toHaveBeenCalledWith(CLIENTE, {
        resultado: 'ok',
        texto: TEXTO_DEL_MODELO,
      });
      expect(await contador()).toBe(1);
    });

    prueba('al llegar al tope deriva en vez de seguir respondiendo', async () => {
      await llegaUnMensaje('mmm');
      await correr({ agente: sinEntender() }).resultado;

      await llegaUnMensaje('eso', `wamid.${Date.now()}-2`);
      const ejecutar = vi.fn(derivando);
      const { puertosDelCiclo, resultado } = correr(
        { agente: sinEntender(), ejecutar },
        { sesionNueva: false },
      );

      expect((await resultado).tipo).toBe('respondido');
      // La decisión que se ejecuta no es la del modelo: es la derivación que
      // armó el ciclo, y pasa por el ejecutor de siempre.
      const llamadas = ejecutar as ReturnType<typeof vi.fn>;
      expect(llamadas.mock.calls[0]?.[0]).toMatchObject({
        tipo: 'funcion',
        funcion: 'derivar_a_humano',
      });
      // Y el texto del modelo no sale: RF-6.2 dice *en vez de seguir
      // respondiendo*, no *además de*.
      expect(puertosDelCiclo.enviar).not.toHaveBeenCalledWith(
        CLIENTE,
        expect.objectContaining({ texto: TEXTO_DEL_MODELO }),
      );
      // Dos ciclos, dos filas, y la del segundo dice que se derivó. Sin
      // `orderBy` no hay orden garantizado, así que se mira el conjunto.
      const funciones = (await eventos()).map((fila) => fila.funcion);
      expect(funciones).toHaveLength(2);
      expect(funciones).toContain('derivar_a_humano');
    });

    prueba('la derivación por insistencia deja tarjeta, aviso y transcripción', async () => {
      // No duplica nada de T47: al pasar por el mismo ejecutor, los tres
      // efectos salen solos. Si el ciclo armara su propio mensaje, el cliente
      // se quedaría sin la tarjeta y el barbero sin el aviso.
      await topeEn(1);
      await llegaUnMensaje('mmm');

      const { puertosDelCiclo, resultado } = correr({
        agente: sinEntender(),
        ejecutar: derivando,
      });
      await resultado;

      const enviar = puertosDelCiclo.enviar as ReturnType<typeof vi.fn>;
      expect(enviar).toHaveBeenCalledTimes(2);
      expect(enviar.mock.calls[0]?.[1]).toMatchObject({
        contacto: { nombre: 'Nico', telefono: '543415559001' },
      });
      expect(enviar.mock.calls[1]).toEqual([ADMIN, AVISO]);
      expect(await transcripciones()).toHaveLength(1);
    });

    prueba('después de derivar, el contador queda en cero', async () => {
      // Si quedara en el tope, el primer mensaje después de que la derivación
      // se levanta volvería a derivar al instante. Y pasa de verdad: la sesión
      // de Redis dura 48 h deslizantes y la derivación 12 h, así que el
      // reseteo por sesión nueva no alcanza para limpiarlo.
      await topeEn(1);
      await llegaUnMensaje('mmm');

      await correr({ agente: sinEntender(), ejecutar: derivando }).resultado;

      expect(await contador()).toBe(0);
    });

    prueba('una función que corrió reinicia la racha', async () => {
      // RF-6.2 dice *sigue sin avanzar*: hacen falta intercambios seguidos.
      // El que sacó turno y después pregunta diez cosas no se tiene que
      // acercar al tope.
      await topeEn(3);
      await llegaUnMensaje('mmm');
      await correr({ agente: sinEntender() }).resultado;
      expect(await contador()).toBe(1);

      await llegaUnMensaje('queria un corte', `wamid.${Date.now()}-2`);
      await correr({}, { sesionNueva: false }).resultado;

      expect(await contador()).toBe(0);
    });

    prueba('un ARGUMENTOS_INVALIDOS suma, porque el cliente recibió una repregunta', async () => {
      // Lo que el cliente ve es *No me quedó claro eso último*, igual que
      // cuando el modelo repregunta: el contador mide la conversación que no
      // avanza, no de quién es la culpa (`plan.md`).
      await topeEn(3);
      await llegaUnMensaje('para un alisado');
      const ejecutar: Ejecutor = () =>
        Promise.resolve({ resultado: 'ARGUMENTOS_INVALIDOS', texto: 'No me quedó claro.' });

      await correr({ ejecutar }).resultado;

      expect(await contador()).toBe(1);
    });

    /**
     * El botón de confirmar no suma, pero **no por ser un atajo**: su decisión
     * es una `funcion` y la guarda del contador solo mira las `respuesta`. Este
     * test pasaría igual con `origen: 'claude'`, y por eso no alcanza: el que
     * mide el atajo de verdad es el de abajo (T52r).
     */
    prueba('el botón que confirma no llega al contador: su decisión es una función', async () => {
      await llegaUnMensaje('Confirmar');
      const agente = agenteQueDecide({
        tipo: 'funcion',
        origen: 'atajo',
        funcion: 'confirmar_turno',
        argumentos: {},
      });

      await correr({ agente }, { idRespuesta: 'confirmar' }).resultado;

      expect(await contador()).toBe(0);
    });

    prueba('tocar una fila no suma: el cliente eligió, no insistió', async () => {
      await tocaUnaFila('Corte de pelo', 1);

      expect(await contador()).toBe(0);
    });

    prueba('tres filas seguidas con el tope en dos no derivan', async () => {
      await tocaUnaFila('Corte de pelo', 1);
      await tocaUnaFila('Corte de pelo + barba', 2);
      await tocaUnaFila('Tintura global', 3);

      expect(await contador()).toBe(0);
      expect((await eventos()).map((fila) => fila.funcion)).not.toContain('derivar_a_humano');
    });

    prueba('una fila tocada reinicia la racha que venía', async () => {
      await llegaUnMensaje('mmm');
      await correr({ agente: sinEntender() }).resultado;
      expect(await contador()).toBe(1);

      await tocaUnaFila('Corte de pelo', 2);

      // Las dos aserciones, y la segunda no es de adorno: sin ella este test
      // pasa por el motivo equivocado. Con el contador sumando, el toque lo
      // lleva al tope, deriva, y la derivación es una `funcion` que `ajustarRacha`
      // resetea: el cero saldría de haber derivado y no de haber avanzado.
      expect(await contador()).toBe(0);
      expect((await eventos()).map((fila) => fila.funcion)).not.toContain('derivar_a_humano');
    });

    /**
     * **La segunda vuelta no es una decisión** (R21, spec 007, §5 del plan).
     *
     * El invariante que esta spec podía romper, y la forma de romperlo era
     * silenciosa: la racha cuenta `decision.tipo === 'respuesta'`, o sea *otra
     * llamada al modelo que devuelve texto*, y la redacción es exactamente eso.
     * Si hubiera entrado por el camino de la decisión, **cada función que corre
     * bien sumaría una repregunta** y toda conversación terminaría derivada a
     * una persona a los `maxRepreguntas` ciclos. Nada falla, el agente contesta
     * bien, y el cliente queda mudo doce horas.
     *
     * Los tres tests son las tres propiedades del plan, en orden. Cada uno mira
     * **el contador de Postgres**, que es el único lugar donde el daño se ve.
     */
    describe('la segunda vuelta no es una decisión (R21, RF-6.2 de la 001)', () => {
      prueba(
        '1. una función que corre bien y se redacta no suma, y reinicia la racha',
        async () => {
          await topeEn(3);
          // Primero una repregunta de verdad, para que haya racha que reiniciar:
          // un cero no prueba nada si nunca hubo nada que borrar.
          await llegaUnMensaje('mmm');
          await correr({ agente: sinEntender() }).resultado;
          expect(await contador()).toBe(1);

          await llegaUnMensaje('tenés el viernes?', `wamid.${Date.now()}-redactado`);
          const { redactar } = redaccionQueDevuelve(BORRADOR);
          const { enviar, textos } = envioQueAnota();

          await correr(
            {
              agente: agenteQueDecide(DECIDE_UNA_FUNCION),
              ejecutar: ejecutorDelModelo(),
              enviar,
              redactar,
            },
            { sesionNueva: false },
          ).resultado;

          // Las dos mitades: que se redactó de verdad —sin esto el test pasaría
          // con la redacción apagada— y que la racha se reinició igual.
          expect(textos()).toContain(BORRADOR);
          expect(await contador()).toBe(0);
        },
      );

      prueba('2. tres redacciones que caen al molde no suman ni derivan a nadie', async () => {
        // El tope está en 2: si cada caída al molde contara, el tercer mensaje
        // derivaría a una persona sin que nada haya fallado para el cliente, que
        // leyó tres respuestas correctas. Las tres formas de caer, una por
        // ciclo: el borrador que no llega, el que el guardia rechaza y el que
        // pasa el techo.
        const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const LAS_TRES_CAIDAS = [null, BORRADOR_QUE_INVENTA, `Dale, ahí te busco. `.repeat(30)];

        for (const [vuelta, borrador] of LAS_TRES_CAIDAS.entries()) {
          await llegaUnMensaje('y el viernes?', `wamid.${Date.now()}-molde-${vuelta}`);
          const { redactar } = redaccionQueDevuelve(borrador);
          const { enviar, textos } = envioQueAnota();

          await correr(
            {
              agente: agenteQueDecide(DECIDE_UNA_FUNCION),
              ejecutar: ejecutorDelModelo(),
              enviar,
              redactar,
            },
            { sesionNueva: vuelta === 0 },
          ).resultado;

          expect(textos()).toContain(MOLDE);
        }
        avisos.mockRestore();

        expect(await contador()).toBe(0);
        expect((await eventos()).map((fila) => fila.funcion)).not.toContain('derivar_a_humano');
      });

      prueba(
        '3. un ARGUMENTOS_INVALIDOS sigue sumando, y su mensaje sigue siendo determinista',
        async () => {
          await topeEn(3);
          await llegaUnMensaje('para un alisado');
          const doble = redaccionQueDevuelve('Mirá, decime bien qué querías y lo vemos juntos.');
          const { enviar, textos } = envioQueAnota();
          // **Con hechos a propósito**: así lo único que lo deja del lado
          // determinista es el término 3 —el código de RF-2.4— y no el término 4.
          // Sin los hechos, este test pasaría por el motivo equivocado.
          const ejecutar: Ejecutor = () =>
            Promise.resolve({
              resultado: RESULTADO_ARGUMENTOS_INVALIDOS,
              texto: 'No me quedó claro eso último.',
              datos: HECHOS_DEL_VIERNES,
            });

          await correr({ ejecutar, enviar, redactar: doble.redactar }).resultado;

          expect(await contador()).toBe(1);
          expect(doble.llamadas()).toBe(0);
          expect(textos()).toContain('No me quedó claro eso último.');
        },
      );
    });
  });

  describe('RNF-2: ningún mensaje queda sin respuesta', () => {
    prueba('si el agente explota, se le avisa al cliente', async () => {
      await llegaUnMensaje();
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const agente: Agente = vi.fn(async () => {
        throw new Error('se cayó el modelo');
      });

      const { puertosDelCiclo, resultado } = correr({ agente });

      expect((await resultado).tipo).toBe('error');
      expect(puertosDelCiclo.enviar).toHaveBeenCalledWith(CLIENTE, { texto: TEXTO_ERROR });
    });

    prueba('si el ejecutor explota, se le avisa al cliente y queda el evento', async () => {
      await llegaUnMensaje();
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const ejecutar: Ejecutor = vi.fn(async () => {
        throw new Error('se cayó la base');
      });

      const { puertosDelCiclo, resultado } = correr({ ejecutar });
      await resultado;

      expect(puertosDelCiclo.enviar).toHaveBeenCalledWith(CLIENTE, { texto: TEXTO_ERROR });
      expect((await eventos())[0]?.resultado).toBe('ERROR_INTERNO');
    });

    prueba('el evento de error guarda qué se estaba haciendo', async () => {
      // Para diagnosticar hace falta saber en qué función falló, que es
      // justamente lo que no se puede reconstruir después (RNF-6).
      await llegaUnMensaje();
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const agente = agenteQueDecide({
        tipo: 'funcion',
        origen: 'claude',
        funcion: 'crear_turno',
        argumentos: { servicio_id: 'srv-1' },
      });
      const ejecutar: Ejecutor = vi.fn(async () => {
        throw new Error('se cayó la base');
      });

      await correr({ agente, ejecutar }).resultado;

      const [fila] = await eventos();
      expect(fila?.funcion).toBe('crear_turno');
      expect(fila?.argumentos).toEqual({ servicio_id: 'srv-1' });
      expect(fila?.resultado).toBe('ERROR_INTERNO');
    });

    prueba('el fallo queda registrado en el log, con la conversación', async () => {
      await llegaUnMensaje();
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const agente: Agente = vi.fn(async () => {
        throw new Error('se cayó el modelo');
      });

      await correr({ agente }).resultado;

      expect(error).toHaveBeenCalledTimes(1);
      expect(String(error.mock.calls[0]?.[0])).toContain('[orchestrator]');
    });

    prueba('si falla antes de que haya conversación, igual se le avisa', async () => {
      // Sin `conversacionId` no hay dónde colgar el evento —lo exige la FK—, y
      // avisarle al cliente sigue siendo obligatorio.
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const db = {
        ...prisma,
        cliente: {
          upsert: vi.fn(async () => {
            throw new Error('se cayó la base');
          }),
        },
      } as unknown as PuertosDelCiclo['db'];

      const { puertosDelCiclo, resultado } = correr({ db });

      expect(await resultado).toEqual({ tipo: 'error', eventoId: null });
      expect(puertosDelCiclo.enviar).toHaveBeenCalledWith(CLIENTE, { texto: TEXTO_ERROR });
      expect(await eventos()).toHaveLength(0);
    });

    prueba('si el envío explota, el ciclo no se cae y el evento queda', async () => {
      await llegaUnMensaje();
      vi.spyOn(console, 'error').mockImplementation(() => {});
      // El segundo fallo se registra con `warn`, y acá es el esperado.
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const enviar = vi.fn(async () => {
        throw new Error('se cayó WhatsApp');
      });

      const { resultado } = correr({ enviar });

      expect((await resultado).tipo).toBe('error');
      expect((await eventos())[0]?.resultado).toBe('ERROR_INTERNO');
      // Se intentó el mensaje bueno y después el aviso de error: los dos fallan,
      // pero el ciclo termina y el job no reintenta para siempre.
      expect(enviar).toHaveBeenCalledTimes(2);
    });

    prueba('un fallo después de responder no le manda dos mensajes al cliente', async () => {
      // El historial se escribe después del envío: si eso falla, el cliente ya
      // tiene su respuesta y avisarle de un problema sería mentirle.
      await llegaUnMensaje();
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(redis, 'multi').mockImplementation(() => {
        throw new Error('se cayó Redis');
      });
      const enviar = vi.fn(async () => {});

      const { resultado } = correr({ enviar });

      expect((await resultado).tipo).toBe('error');
      expect(enviar).toHaveBeenCalledTimes(1);
      expect((await eventos())[0]?.resultado).toBe('ERROR_INTERNO');
    });
  });

  describe('la lista de servicios abajo del saludo (T52l)', () => {
    /**
     * Otro número y otra barbería: acá los servicios están cargados, y el resto
     * del archivo prueba la plomería contra una barbería sin ninguno.
     */
    const OTRO = '543415558009';
    const SALUDO = 'Hola! ¿Para qué día querés el turno?';

    const claveDeAca = () => ({ barberiaId: ids.conServicios, telefono: OTRO });

    /** Un envío que guarda lo que salió, en orden. */
    function envioEspia(): { enviar: Enviar; salieron: MensajeParaMandar[] } {
      const salieron: MensajeParaMandar[] = [];
      return {
        salieron,
        enviar: async (_telefono, mensaje) => {
          salieron.push(mensaje);
        },
      };
    }

    async function correrAca(
      sobre: Partial<PuertosDelCiclo> = {},
      entrada: { texto?: string; sesionNueva?: boolean } = {},
    ) {
      await agregarDelCliente(claveDeAca(), {
        texto: entrada.texto ?? 'hola',
        waMessageId: `wamid.${marca}-${Date.now()}`,
      });

      return ejecutarCiclo(
        {
          db: prisma,
          agente: agenteQueDecide({ tipo: 'respuesta', origen: 'claude', texto: SALUDO }),
          ejecutar: ejecutorFalso(),
          enviar: vi.fn(async () => {}),
          ...sobre,
        },
        { id: ids.conServicios, telefonoAdmin: ADMIN, zonaHoraria: ZONA },
        {
          telefono: OTRO,
          sesionNueva: entrada.sesionNueva ?? true,
          idRespuesta: null,
          ahora: AHORA,
          atraso: null,
        },
      );
    }

    prueba('al saludo le sigue la lista, y son dos mensajes de verdad', async () => {
      const { enviar, salieron } = envioEspia();

      const resultado = await correrAca({ enviar });

      expect(resultado.tipo).toBe('respondido');
      expect(salieron).toHaveLength(2);
      // El orden importa: la lista va **abajo**, no arriba.
      expect(salieron[0]?.texto).toBe(SALUDO);
      // Y el segundo lleva las dos cosas: los precios en el cuerpo (RNF-5) y la
      // lista interactiva con las filas que resuelve el atajo de T45.
      expect(salieron[1]?.texto).toContain('$17.000');
      expect(salieron[1]?.lista?.secciones.flatMap((seccion) => seccion.filas)).toHaveLength(2);
    });

    prueba('los dos quedan en el historial, en el orden en que los leyó', async () => {
      // Sin esto el modelo no sabría, en el mensaje siguiente, que los
      // servicios ya están a la vista, y volvería a pedirle que diga cuál.
      const { enviar, salieron } = envioEspia();

      await correrAca({ enviar });

      const { mensajes } = await leerHistorial(claveDeAca());
      expect(mensajes.map((entrada) => entrada.texto)).toEqual([
        'hola',
        SALUDO,
        salieron[1]?.texto,
      ]);
    });

    prueba('el que ya dijo qué quiere recibe un solo mensaje', async () => {
      const { enviar, salieron } = envioEspia();

      await correrAca({ enviar }, { texto: 'hola, quiero un corte' });

      expect(salieron).toHaveLength(1);
      expect(salieron[0]?.texto).toBe(SALUDO);
    });

    prueba('un ciclo que ejecutó una función no lleva lista', async () => {
      const { enviar, salieron } = envioEspia();

      await correrAca({ enviar, agente: agenteFalso() });

      expect(salieron).toHaveLength(1);
    });

    prueba('y un ciclo que no arranca la sesión tampoco', async () => {
      const { enviar, salieron } = envioEspia();

      await correrAca({ enviar }, { sesionNueva: false });

      expect(salieron).toHaveLength(1);
    });

    prueba('si la lista no sale, el ciclo igual contestó', async () => {
      // Best-effort, como la tarjeta de la derivación: el cliente se queda con
      // el saludo —lo que tenía antes de T52l— y no recibe un "se me complicó
      // algo" encima de una respuesta que ya leyó.
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      let llamadas = 0;
      const enviar: Enviar = async () => {
        llamadas += 1;
        if (llamadas === 2) throw new Error('se cayó WhatsApp');
      };

      const resultado = await correrAca({ enviar });

      expect(resultado.tipo).toBe('respondido');
      expect(llamadas).toBe(2);
      // Una sola fila, con el resultado bueno: el ciclo no fue un error.
      const filas = await prisma.eventoAgente.findMany({
        where: { barberiaId: ids.conServicios },
      });
      expect(filas).toHaveLength(1);
      expect(filas[0]?.resultado).toBe('ok');
      // Y el historial no dice que se mostró algo que no se mostró.
      const { mensajes } = await leerHistorial(claveDeAca());
      expect(mensajes.map((entrada) => entrada.texto)).toEqual(['hola', SALUDO]);
    });
  });
});

describe('el mismo texto, dos veces seguidas (T52m)', () => {
  // El cableado completo, y es el único test que prueba la ida entera: el
  // ciclo guarda en Redis lo que el cliente leyó, el ciclo siguiente lo lee
  // del historial, el despachador se lo pasa al compositor y el compositor
  // decide. Con `ejecutorFalso` no se ve nada de esto —devuelve un texto fijo
  // sin pasar por `componer`—, así que acá va el despachador de verdad.
  //
  // Es la lección de T52j: un test del armado no cubre el cableado.
  const consultando = agenteQueDecide({
    tipo: 'funcion',
    origen: 'claude',
    funcion: 'consultar_turno',
    argumentos: {},
  });

  /** Un ciclo con el despachador de verdad, y el texto que le salió al cliente. */
  async function unCiclo(): Promise<string> {
    const mandados: string[] = [];
    const enviar: Enviar = async (_telefono, mensaje) => {
      mandados.push(mensaje.texto);
    };

    const { resultado } = correr(
      { agente: consultando, ejecutar: crearEjecutor(prisma, PUERTOS_FALSOS), enviar },
      { sesionNueva: false },
    );
    await resultado;

    const unico = mandados[0];
    if (mandados.length !== 1 || unico === undefined) {
      throw new Error(`el ciclo mandó ${mandados.length} mensajes y se esperaba uno`);
    }

    return unico;
  }

  prueba('dos ciclos que llegan al mismo resultado no mandan el mismo texto', async () => {
    // El caso del 2026-11-19: `hola` y `tengo turno?` se juntaron y arrancó el
    // ciclo; el `o no?` entró después de que ese ciclo ya se había llevado los
    // pendientes, así que para la bandeja era algo nuevo y abrió su propia
    // ventana. Los dos ciclos llegaron a SIN_TURNO.
    await llegaUnMensaje('tengo turno?');
    const primera = await unCiclo();

    await llegaUnMensaje('o no?');
    const segunda = await unCiclo();

    expect(primera).toMatch(/busque uno/i);
    expect(segunda).not.toBe(primera);
    expect(segunda).toContain(primera);
    expect(segunda.startsWith(PREFIJO_DE_LA_REPETICION)).toBe(true);
  });

  prueba('el historial guarda lo que el cliente leyó, con el prefijo y todo', async () => {
    // Si guardara el texto sin el prefijo, el ciclo siguiente creería que
    // nunca lo dijo y el tercer mensaje saldría prefijado de nuevo. Es la
    // misma regla que T52l: el historial no puede decir que se mostró algo
    // que no se mostró.
    await llegaUnMensaje('tengo turno?');
    const primera = await unCiclo();
    await llegaUnMensaje('o no?');
    const segunda = await unCiclo();

    const { mensajes } = await leerHistorial(clave());

    expect(mensajes.map((entrada) => entrada.texto)).toEqual([
      'tengo turno?',
      primera,
      'o no?',
      segunda,
    ]);
  });

  prueba('al tercer ciclo vuelve el texto pelado', async () => {
    await llegaUnMensaje('tengo turno?');
    const primera = await unCiclo();
    await llegaUnMensaje('o no?');
    const segunda = await unCiclo();
    await llegaUnMensaje('hola?');
    const tercera = await unCiclo();

    expect(tercera).toBe(primera);
    expect(tercera).not.toBe(segunda);
  });
});
describe('el servicio que tocó, nombrado (T52o)', () => {
  // **El cableado completo, y es el único test que lo cubre.** El webhook deja
  // el **título** de la fila en el historial de Redis (`textoParaHistorial`), el
  // ciclo lo lee y lo pone en el contexto, el atajo lo saca de ahí y el
  // compositor lo nombra. El test del atajo le pasa el historial a mano, así
  // que no ve nada de este viaje: es la lección de T52j otra vez.

  const CORTE = 'Corte de pelo';
  const TINTURA = 'Tintura global';

  /** El modelo no se tiene que llamar: si se llama, el atajo dejó de resolver. */
  const nunca: Agente = vi.fn(async () => {
    throw new Error('el atajo tenía que resolver sin pasar por el modelo');
  });

  /**
   * Un toque de fila, de punta a punta: el título entra como lo que dijo el
   * cliente —que es lo que hace el webhook— y el `id` entra por el ciclo.
   */
  async function tocaLaFila(titulo: string, servicioId: string): Promise<string> {
    const mandados: string[] = [];
    const enviar: Enviar = async (_telefono, mensaje) => {
      mandados.push(mensaje.texto);
    };

    await llegaUnMensaje(titulo);
    const { resultado } = correr(
      { agente: crearAgenteConAtajos(nunca), enviar },
      { sesionNueva: false, idRespuesta: `srv:${servicioId}` },
    );
    await resultado;

    const unico = mandados[0];
    if (mandados.length !== 1 || unico === undefined) {
      throw new Error(`el ciclo mandó ${mandados.length} mensajes y se esperaba uno`);
    }

    return unico;
  }

  prueba('dos filas seguidas reciben dos respuestas distintas', async () => {
    // El caso medido del 2026-11-19: `11:02:26` tocó Corte de pelo y `11:04:53`
    // tocó Tintura global, y las dos veces leyó exactamente lo mismo.
    const primera = await tocaLaFila(CORTE, 'servicio-corte');
    const segunda = await tocaLaFila(TINTURA, 'servicio-tintura');

    expect(primera).toContain(CORTE);
    expect(segunda).toContain(TINTURA);
    expect(segunda).not.toBe(primera);
    expect(segunda).not.toContain(CORTE);
  });

  prueba('el título llega desde Redis y no del `id`', async () => {
    // Lo que prueba que el viaje es el que decimos: el `id` del atajo no tiene
    // nada que ver con el nombre, y el texto igual nombra lo que el cliente
    // vio en la pantalla.
    const texto = await tocaLaFila(CORTE, 'un-id-que-no-se-parece-a-nada');

    expect(texto).toBe(textoPedirCuando(CORTE));
    expect(texto).not.toContain('un-id-que-no-se-parece-a-nada');
  });

  /**
   * **El cableado de RF-4.4 (R11), de punta a punta.**
   *
   * Los tres tests de arriba usan `id` inventados a propósito —prueban que el
   * título sale del historial y no de la base—. Estos necesitan lo contrario:
   * una fila de verdad, porque lo que se mide es que el ciclo vaya a buscarle
   * el precio. Es el agujero medido del Anexo 3: el 2026-11-24 a las 18:23:52
   * el cliente tocó *"Corte + barba"* y el mensaje que leyó no decía el precio
   * ni lo llevaba en los hechos.
   */
  async function tocaUnaFilaDeVerdad(
    titulo: string,
    servicioId: string,
  ): Promise<MensajeAlCliente> {
    // El `as` es a propósito y no un atajo: `Enviar` recibe un
    // `MensajeParaMandar`, que **no** declara `datos`, porque los hechos no se
    // le mandan al cliente. Lo que el ciclo pasa por ese puerto es un
    // `MensajeAlCliente`, que sí los lleva, y es lo que se está midiendo.
    const mandados: MensajeAlCliente[] = [];
    const enviar: Enviar = async (_telefono, mensaje) => {
      mandados.push(mensaje as MensajeAlCliente);
    };

    await llegaUnMensaje(titulo);
    await correr(
      { agente: crearAgenteConAtajos(nunca), enviar },
      { sesionNueva: false, idRespuesta: `srv:${servicioId}` },
    ).resultado;

    const primero = mandados[0];
    if (primero === undefined) throw new Error('el ciclo no mandó nada');
    return primero;
  }

  /**
   * La barbería del ciclo no tiene servicios a propósito —T52l usa la otra—,
   * así que el que haga falta se crea y se borra acá: dejarlo colgado le pondría
   * una lista abajo del saludo a los tests que no la esperan.
   */
  afterEach(async () => {
    if (hayBase) await prisma.servicio.deleteMany({ where: { barberiaId: ids.barberia } });
  });

  prueba('el atajo trae el precio y la duración del servicio tocado (RF-4.4)', async () => {
    const creado = await prisma.servicio.create({
      data: {
        barberiaId: ids.barberia,
        nombre: 'Corte + barba',
        nombreCorto: 'Corte + barba',
        categoria: 'Cortes de pelo',
        precio: 19000,
        duracionMin: 70,
        bloques: 2,
      },
    });

    const mensaje = await tocaUnaFilaDeVerdad('Corte + barba', creado.id);

    // **El texto no cambió** —cambiarlo es de la redacción— y los hechos sí.
    expect(mensaje.texto).toBe(textoPedirCuando('Corte + barba'));
    expect(mensaje.datos?.servicio).toEqual({
      nombre: 'Corte + barba',
      precio: 19000,
      precioEnPesos: '$19.000',
      duracionMin: 70,
      duracionTexto: '70 min',
    });
    expect(mensaje.datos?.escrituraConfirmada).toBe(false);
  });

  prueba('un `id` que no existe no inventa hechos (RF-4.5)', async () => {
    // Es el caso de los otros tres tests de este describe, y tiene que seguir
    // contestando igual: sin el hecho el mensaje queda del lado determinista,
    // pero el cliente recibe su respuesta lo mismo.
    const mensaje = await tocaUnaFilaDeVerdad(CORTE, 'un-id-que-no-existe');

    expect(mensaje.texto).toBe(textoPedirCuando(CORTE));
    expect(mensaje.datos).toBeUndefined();
  });

  prueba('un servicio de otra barbería no se lee ni con el `id` exacto', async () => {
    // El mismo aislamiento que el `where` de los ejecutores: un `id` arrastrado
    // de otra conversación no alcanza para leer una fila ajena. La fila existe
    // y es de `ids.conServicios`.
    const ajeno = await prisma.servicio.findFirstOrThrow({
      where: { barberiaId: ids.conServicios },
      select: { id: true },
    });

    const mensaje = await tocaUnaFilaDeVerdad(CORTE, ajeno.id);

    expect(mensaje.datos).toBeUndefined();
  });

  prueba('el historial queda diciendo de qué servicio se está hablando', async () => {
    // La otra mitad del agujero, y sale gratis: nuestra respuesta se guarda con
    // `agregarDelAgente`, así que nombrar el servicio deja en la última palabra
    // del intercambio cuál quedó vivo. Antes, con dos títulos en el historial y
    // dos respuestas idénticas, no lo sabía ni el cliente ni el modelo.
    await tocaLaFila(CORTE, 'servicio-corte');
    const segunda = await tocaLaFila(TINTURA, 'servicio-tintura');

    const { mensajes } = await leerHistorial(clave());
    const ultimo = mensajes.at(-1);

    expect(ultimo?.texto).toBe(segunda);
    expect(ultimo?.texto).toContain(TINTURA);
  });

  prueba('el atajo sigue sin llamar al modelo', async () => {
    // `nunca` tira si lo llaman, así que el test entero es la aserción; esto
    // lo deja dicho de todas formas, porque es lo único que esta rama compra.
    await tocaLaFila(CORTE, 'servicio-corte');

    expect(nunca).not.toHaveBeenCalled();
  });
});

describe('el turno que ya terminó deja de estar confirmado (T52q)', () => {
  // **El cableado, y es lo único que lo cubre.** El ciclo cierra los turnos
  // vencidos del cliente que escribe antes de armar cualquier cosa, así que lo
  // que se mira acá no es la respuesta: son las filas de la base. Va con la
  // barbería que tiene servicios cargados porque un `Turno` necesita uno, y con
  // Prisma de verdad porque un doble probaría el doble (T52j).

  const QUIEN_ESCRIBE = '543415558010';
  const EL_OTRO = '543415558011';

  /** Dos horas antes de `AHORA`: terminó hace una hora y veinte. */
  const YA_TERMINO = new Date(AHORA.getTime() - 2 * 60 * 60 * 1000);
  const TODAVIA_NO = new Date(AHORA.getTime() + 2 * 60 * 60 * 1000);

  async function unCliente(telefono: string): Promise<string> {
    const cliente = await prisma.cliente.create({
      data: { barberiaId: ids.conServicios, telefono },
    });

    return cliente.id;
  }

  /** Un turno de 40 minutos, confirmado, con el inicio que el test quiera. */
  async function unTurno(clienteId: string, inicio: Date): Promise<string> {
    const servicio = await prisma.servicio.findFirstOrThrow({
      where: { barberiaId: ids.conServicios },
      orderBy: { orden: 'asc' },
    });
    const turno = await prisma.turno.create({
      data: {
        barberiaId: ids.conServicios,
        clienteId,
        servicioId: servicio.id,
        inicio,
        fin: new Date(inicio.getTime() + 40 * 60 * 1000),
        precio: 17000,
      },
    });

    return turno.id;
  }

  /** Un ciclo cualquiera: cuál sea la respuesta no importa, importa la base. */
  async function unCiclo(telefono = QUIEN_ESCRIBE): Promise<void> {
    await agregarDelCliente(
      { barberiaId: ids.conServicios, telefono },
      { texto: 'hola', waMessageId: `wamid.${marca}-${Date.now()}` },
    );

    await ejecutarCiclo(
      {
        db: prisma,
        agente: agenteQueDecide({ tipo: 'respuesta', origen: 'claude', texto: 'Hola!' }),
        ejecutar: ejecutorFalso(),
        enviar: vi.fn(async () => {}),
      },
      { id: ids.conServicios, telefonoAdmin: ADMIN, zonaHoraria: ZONA },
      { telefono, sesionNueva: false, idRespuesta: null, ahora: AHORA, atraso: null },
    );
  }

  const estadoDe = async (id: string) =>
    (await prisma.turno.findUniqueOrThrow({ where: { id } })).estado;

  prueba('un ciclo cierra el turno que ya terminó', async () => {
    const cliente = await unCliente(QUIEN_ESCRIBE);
    const turno = await unTurno(cliente, YA_TERMINO);

    await unCiclo();

    expect(await estadoDe(turno)).toBe('completado');
  });

  prueba('el turno que todavía no pasó sigue confirmado', async () => {
    // El ciclo corre en cada mensaje: si el umbral estuviera mal, cerraría el
    // turno que el cliente viene a confirmar.
    const cliente = await unCliente(QUIEN_ESCRIBE);
    const vencido = await unTurno(cliente, YA_TERMINO);
    const queViene = await unTurno(cliente, TODAVIA_NO);

    await unCiclo();

    expect(await estadoDe(vencido)).toBe('completado');
    expect(await estadoDe(queViene)).toBe('confirmado');
  });

  prueba('el turno vencido de otro cliente no lo toca este ciclo', async () => {
    // El ciclo pasa el cliente, no solo la barbería: el de al lado se cierra
    // cuando escribe él, o en el barrido del export. Si este test se pusiera
    // verde con el cableado sin `clienteId`, no estaríamos probando el alcance.
    const cliente = await unCliente(QUIEN_ESCRIBE);
    const otro = await unCliente(EL_OTRO);
    const suyo = await unTurno(cliente, YA_TERMINO);
    const ajeno = await unTurno(otro, new Date(YA_TERMINO.getTime() + 40 * 60 * 1000));

    await unCiclo();

    expect(await estadoDe(suyo)).toBe('completado');
    expect(await estadoDe(ajeno)).toBe('confirmado');
  });
});

/**
 * La segunda vuelta cableada en el ciclo (R20, spec 007).
 *
 * **El orden es el requisito**: la línea decide quién escribe, la segunda vuelta
 * redacta, el guardia verifica, y recién entonces sale el mensaje. Lo que estos
 * tests fijan no es que el modelo escriba bien —eso lo mide el juez— sino que
 * **ningún camino de fallo deje al cliente sin respuesta** (RF-3.3, y RNF-2 de
 * la 001): el molde ya está compuesto antes de llamar al redactor, así que
 * descartar un borrador cuesta cero.
 *
 * El redactor es un doble en los nueve tests. La llamada de verdad es de R19 y
 * tiene sus propios tests contra un doble del SDK: acá lo que se prueba es el
 * cableado.
 */
const HECHOS_DEL_VIERNES: DatosDeLaLlamada = {
  servicio: {
    nombre: 'Corte de pelo',
    precio: 17000,
    precioEnPesos: '$17.000',
    duracionMin: 40,
    duracionTexto: '40 min',
  },
  horarios: [
    { fecha: '2027-05-07', dia: 'el viernes', diaConNumero: 'el viernes 7', hora: '16:00' },
    { fecha: '2027-05-07', dia: 'el viernes', diaConNumero: 'el viernes 7', hora: '16:40' },
  ],
  escrituraConfirmada: false,
};

/** El molde de hoy, que es el piso (RF-2.3, D5). */
const MOLDE = 'Esa hora ya está tomada. El viernes tengo 16:00 y 16:40.';

/** Un borrador que el guardia aprueba: las dos horas y el día están en los hechos. */
const BORRADOR = 'Uy, esa se me ocupó. El viernes tengo 16:00 o 16:40, ¿cuál te queda mejor?';

/** Uno que el guardia rechaza: ese precio no está en ningún hecho. */
const BORRADOR_QUE_INVENTA = 'Te lo dejo el viernes a las 16:00, y sale $25.000.';

/** El mensaje que cae del lado del modelo: sin botones, sin escritura, con hechos. */
function ejecutorDelModelo(sobre: Partial<MensajeAlCliente> = {}): Ejecutor {
  return async () => ({
    resultado: 'SLOT_OCUPADO',
    texto: MOLDE,
    datos: HECHOS_DEL_VIERNES,
    ...sobre,
  });
}

function redaccionQueDevuelve(borrador: string | null) {
  const espia = vi.fn(
    async (
      _pedido: { resultado: string; hechos: DatosDeLaLlamada },
      _contexto: ContextoDelAgente,
    ) => borrador,
  );

  return {
    redactar: espia as Redaccion,
    pedido: () => espia.mock.calls[0][0],
    contexto: () => espia.mock.calls[0][1],
    llamadas: () => espia.mock.calls.length,
  };
}

/** Lo único que este bloque necesita del agente: que haya una función que ejecutar. */
const DECIDE_UNA_FUNCION: DecisionDelAgente = {
  tipo: 'funcion',
  origen: 'claude',
  funcion: FUNCION_FALSA,
  argumentos: {},
};

/** Un envio que anota los textos que salieron, en orden. */
function envioQueAnota() {
  const enviar = vi.fn(async (_telefono: string, _mensaje: MensajeParaMandar) => {});

  return { enviar, textos: () => enviar.mock.calls.map((llamada) => llamada[1].texto) };
}

describe('la segunda vuelta en el ciclo (RF-3.1)', () => {
  prueba('el borrador reemplaza al molde cuando pasa el guardia', async () => {
    await llegaUnMensaje('tenés el viernes a las 16?');
    const { redactar } = redaccionQueDevuelve(BORRADOR);
    const { enviar, textos } = envioQueAnota();

    await correr({
      agente: agenteQueDecide(DECIDE_UNA_FUNCION),
      ejecutar: ejecutorDelModelo(),
      enviar,
      redactar,
    }).resultado;

    expect(textos()).toContain(BORRADOR);
  });

  prueba('el orden es línea, redacción y después enviar', async () => {
    await llegaUnMensaje();
    const orden: string[] = [];
    const redactar: Redaccion = vi.fn(async () => {
      orden.push('redactar');
      return BORRADOR;
    });
    const enviar: Enviar = vi.fn(async () => {
      orden.push('enviar');
    });

    await correr({
      agente: agenteQueDecide(DECIDE_UNA_FUNCION),
      ejecutar: ejecutorDelModelo(),
      enviar,
      redactar,
    }).resultado;

    expect(orden).toEqual(['redactar', 'enviar']);
  });

  prueba('a la redacción le llegan el código y los hechos del mensaje compuesto', async () => {
    await llegaUnMensaje();
    const doble = redaccionQueDevuelve(BORRADOR);

    await correr({
      agente: agenteQueDecide(DECIDE_UNA_FUNCION),
      ejecutar: ejecutorDelModelo(),
      redactar: doble.redactar,
    }).resultado;

    expect(doble.pedido()).toEqual({ resultado: 'SLOT_OCUPADO', hechos: HECHOS_DEL_VIERNES });
    // Y el contexto del ciclo, que es de donde sale el prompt de la segunda
    // vuelta: el mismo historial que vio la primera.
    expect(doble.contexto().mensajes.at(-1)?.texto).toBe('hola');
  });

  prueba('un mensaje determinista no pasa por la segunda vuelta', async () => {
    await llegaUnMensaje();
    const doble = redaccionQueDevuelve(BORRADOR);
    const { enviar, textos } = envioQueAnota();

    // Botones: término 1 de la línea. El molde sale tal cual y nadie redacta.
    await correr({
      agente: agenteQueDecide(DECIDE_UNA_FUNCION),
      ejecutar: ejecutorDelModelo({ botones: [{ id: 'confirmar', titulo: 'Confirmar' }] }),
      enviar,
      redactar: doble.redactar,
    }).resultado;

    expect(doble.llamadas()).toBe(0);
    expect(textos()).toContain(MOLDE);
  });

  prueba('sin puerto de redacción sale el molde, como antes de esta spec', async () => {
    await llegaUnMensaje();
    const { enviar, textos } = envioQueAnota();

    await correr({
      agente: agenteQueDecide(DECIDE_UNA_FUNCION),
      ejecutar: ejecutorDelModelo(),
      enviar,
    }).resultado;

    expect(textos()).toContain(MOLDE);
  });
});

/**
 * Los cuatro caminos de RF-3.3, que terminan todos en el molde.
 *
 * Son el motivo por el que esta spec es segura: el mensaje correcto ya está
 * compuesto y mandarlo no depende de que la segunda vuelta funcione.
 */
describe('cuando la segunda vuelta no sirve, sale el molde (RF-3.3)', () => {
  prueba('el borrador en null —timeout, rechazo, texto vacío— deja el molde', async () => {
    await llegaUnMensaje();
    const { redactar } = redaccionQueDevuelve(null);
    const { enviar, textos } = envioQueAnota();

    const resultado = await correr({
      agente: agenteQueDecide(DECIDE_UNA_FUNCION),
      ejecutar: ejecutorDelModelo(),
      enviar,
      redactar,
    }).resultado;

    expect(textos()).toContain(MOLDE);
    expect(resultado.tipo).toBe('respondido');
  });

  // El que más importa: el redactor de R19 no tira, pero el adaptador de verdad
  // lee la base para armar el prompt. Si eso explotara acá, el ciclo entraría al
  // catch y le mandaría TEXTO_ERROR a un cliente que tenía su molde listo.
  prueba('una segunda vuelta que explota deja el molde, y no el aviso de error', async () => {
    await llegaUnMensaje();
    const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const redactar: Redaccion = vi.fn(async () => {
      throw new Error('se cayó la base al armar el prompt');
    });
    const { enviar, textos } = envioQueAnota();

    const resultado = await correr({
      agente: agenteQueDecide(DECIDE_UNA_FUNCION),
      ejecutar: ejecutorDelModelo(),
      enviar,
      redactar,
    }).resultado;

    expect(textos()).toContain(MOLDE);
    expect(textos()).not.toContain(TEXTO_ERROR);
    expect(resultado.tipo).toBe('respondido');
    expect(avisos).toHaveBeenCalled();
  });

  // El mutante (c) del plan: el borrador reemplaza al molde aunque la fidelidad
  // lo rechace. Sin el guardia cableado, este cliente lee un precio inventado.
  prueba('un borrador que el guardia rechaza no sale (RF-3.2)', async () => {
    await llegaUnMensaje();
    const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { redactar } = redaccionQueDevuelve(BORRADOR_QUE_INVENTA);
    const { enviar, textos } = envioQueAnota();

    await correr({
      agente: agenteQueDecide(DECIDE_UNA_FUNCION),
      ejecutar: ejecutorDelModelo(),
      enviar,
      redactar,
    }).resultado;

    expect(textos()).toContain(MOLDE);
    expect(textos()).not.toContain(BORRADOR_QUE_INVENTA);
    // El aviso lleva la clave sin respaldo, que es lo único con lo que se puede
    // diagnosticar por qué un borrador se cayó.
    expect(String(avisos.mock.calls[0]?.[0])).toContain('precio:25000');
  });

  prueba('un borrador que pasa el techo de caracteres no sale', async () => {
    await llegaUnMensaje();
    const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Fiel —no afirma ninguna cifra— y largo: lo único que lo descarta es el techo.
    const larguisimo = 'Dale, ahí te busco. '.repeat(30);
    const { redactar } = redaccionQueDevuelve(larguisimo);
    const { enviar, textos } = envioQueAnota();

    expect(larguisimo.length).toBeGreaterThan(TECHO_DE_CARACTERES_DE_LA_REDACCION);

    await correr({
      agente: agenteQueDecide(DECIDE_UNA_FUNCION),
      ejecutar: ejecutorDelModelo(),
      enviar,
      redactar,
    }).resultado;

    expect(textos()).toContain(MOLDE);
    expect(avisos).toHaveBeenCalled();
  });
});

/**
 * El techo de caracteres, que **sale de medir los moldes** y no de una opinión
 * (plan, §12: *"poner un número antes de medirlo sería inventarlo"*).
 *
 * **El candado de verdad no está acá sino en `tests/messages/linea.test.ts`**,
 * que es donde viven los veintiocho moldes: ahí se mide que ninguno pase el
 * techo y que quede holgura sobre el más largo del lado del modelo. Lo que se
 * fija acá es el número y que los cinco del corpus de R2 —los mismos que el
 * juez puntúa— entren cómodos, que es la otra punta: el techo no puede estar
 * por debajo de lo que la línea base ya mide.
 */
describe('el techo de caracteres de la redacción', () => {
  it('son 350 caracteres', () => {
    expect(TECHO_DE_CARACTERES_DE_LA_REDACCION).toBe(350);
  });

  it('deja entrar a los cinco moldes del corpus de R2 con holgura', () => {
    const largos = SITUACIONES.map((situacion) => moldeDeHoy(situacion).texto.length);

    expect(Math.max(...largos) * 2).toBeLessThan(TECHO_DE_CARACTERES_DE_LA_REDACCION);
  });
});

/**
 * RF-3.5: la redacción cambia lo que lee el cliente, **no la contabilidad**.
 */
describe('lo que queda registrado con la redacción puesta (RF-3.5)', () => {
  prueba('`EventoAgente` guarda el código del resultado y no el texto redactado', async () => {
    await llegaUnMensaje();
    const { redactar } = redaccionQueDevuelve(BORRADOR);

    await correr({
      agente: agenteQueDecide(DECIDE_UNA_FUNCION),
      ejecutar: ejecutorDelModelo(),
      redactar,
    }).resultado;

    const filas = await eventos();

    expect(filas).toHaveLength(1);
    expect(filas[0].resultado).toBe('SLOT_OCUPADO');
    expect(filas[0].funcion).toBe(FUNCION_FALSA);
    // Ni el borrador ni el molde: en esta fila no va texto del cliente.
    expect(JSON.stringify(filas[0])).not.toContain('cuál te queda mejor');
    expect(JSON.stringify(filas[0])).not.toContain('ya está tomada');
  });

  prueba('el historial guarda lo que el cliente leyó, que es el borrador', async () => {
    await llegaUnMensaje();
    const { redactar } = redaccionQueDevuelve(BORRADOR);

    await correr({
      agente: agenteQueDecide(DECIDE_UNA_FUNCION),
      ejecutar: ejecutorDelModelo(),
      redactar,
    }).resultado;

    const { mensajes } = await leerHistorial(clave());
    const llamada = mensajes.find((entrada) => entrada.rol === 'herramienta');

    expect(llamada?.texto).toBe(BORRADOR);
    // Y el resultado y los hechos siguen siendo los del ejecutor: lo que cambió
    // es cómo se lo dijo, no qué pasó.
    expect(llamada?.resultado).toBe('SLOT_OCUPADO');
    expect(llamada?.datos).toEqual(HECHOS_DEL_VIERNES);
  });
});

/**
 * El reparto de la latencia y la suerte del borrador (R24, RF-7.1 y RF-7.3).
 *
 * **Qué pregunta contesta esto y por qué no se podía contestar antes.**
 * `EventoAgente.latenciaMs` mide el ciclo entero desde R0, así que con la
 * segunda vuelta puesta (R20) sigue siendo cierto y deja de ser útil: un ciclo
 * de 6 segundos puede ser una decisión lenta o una redacción lenta, y RF-7.3
 * —*"si la segunda vuelta se vuelve el cuello de botella, se saca"*— **exige
 * saber cuál**. Lo mismo del otro lado: R20 cerró diciendo que si el borrador
 * se usa o se descarta *"hoy solo está en los avisos del log"*, y R23 midió de
 * costado que con haiku se descartan dos de cuatro. Eso tiene que ser una
 * columna, no un hallazgo de una corrida.
 *
 * **Los tres campos son opcionales a propósito**, y es el argumento de `origen`
 * otra vez: un mensaje determinista no tiene segunda vuelta, y escribirle un
 * cero convertiría *"no hubo"* en *"tardó nada"*. Un promedio sobre esa
 * columna mentiría hacia abajo, que es justo el sentido en el que una medición
 * de latencia no puede mentir.
 */
describe('el reparto de la latencia (R24, RF-7.1 y RF-7.3)', () => {
  /** El único evento del ciclo que se acaba de correr. */
  async function elEvento() {
    const filas = await eventos();
    expect(filas).toHaveLength(1);

    return filas[0];
  }

  prueba('un borrador que sale deja las dos latencias y dice que se usó', async () => {
    await llegaUnMensaje('tenés el viernes a las 16?');
    const { redactar } = redaccionQueDevuelve(BORRADOR);

    await correr({
      agente: agenteQueDecide(DECIDE_UNA_FUNCION),
      ejecutar: ejecutorDelModelo(),
      redactar,
    }).resultado;

    const evento = await elEvento();
    expect(evento?.redaccion).toBe('usada');
    expect(evento?.latenciaDecisionMs).not.toBeNull();
    expect(evento?.latenciaRedaccionMs).not.toBeNull();
  });

  prueba('las dos vueltas caben adentro del ciclo, que es lo que las contiene', async () => {
    await llegaUnMensaje();
    const { redactar } = redaccionQueDevuelve(BORRADOR);

    await correr({
      agente: agenteQueDecide(DECIDE_UNA_FUNCION),
      ejecutar: ejecutorDelModelo(),
      redactar,
    }).resultado;

    const evento = await elEvento();
    const dosVueltas = (evento?.latenciaDecisionMs ?? 0) + (evento?.latenciaRedaccionMs ?? 0);
    expect(dosVueltas).toBeLessThanOrEqual(evento?.latenciaMs ?? -1);
  });

  prueba('un mensaje determinista no tiene segunda vuelta, y la columna lo dice', async () => {
    // El molde con botones: la línea no lo manda al modelo (RF-2.1), así que
    // no se gastó una llamada y **no hay** latencia de redacción que anotar.
    await llegaUnMensaje();
    const doble = redaccionQueDevuelve(BORRADOR);

    await correr({
      agente: agenteQueDecide(DECIDE_UNA_FUNCION),
      ejecutar: ejecutorDelModelo({ botones: [{ id: 'confirmar', titulo: 'Confirmar' }] }),
      redactar: doble.redactar,
    }).resultado;

    const evento = await elEvento();
    expect(doble.llamadas()).toBe(0);
    expect(evento?.redaccion).toBe('determinista');
    expect(evento?.latenciaRedaccionMs).toBeNull();
    // Y la primera vuelta sí se pagó: esa columna nunca falta cuando el modelo
    // decidió.
    expect(evento?.latenciaDecisionMs).not.toBeNull();
  });

  prueba('un borrador que el guardia rechaza queda como descartado, con su tiempo', async () => {
    // Se pagó la llamada y salió el molde: es el caso exacto que RF-7.3 tiene
    // que poder contar, y el que R23 vio dos veces de cuatro con haiku.
    await llegaUnMensaje();
    const { redactar } = redaccionQueDevuelve(BORRADOR_QUE_INVENTA);
    const { enviar, textos } = envioQueAnota();

    await correr({
      agente: agenteQueDecide(DECIDE_UNA_FUNCION),
      ejecutar: ejecutorDelModelo(),
      enviar,
      redactar,
    }).resultado;

    const evento = await elEvento();
    expect(textos()).toContain(MOLDE);
    expect(evento?.redaccion).toBe('descartada');
    expect(evento?.latenciaRedaccionMs).not.toBeNull();
  });

  prueba('un borrador que no llega también se cuenta: la llamada se pagó', async () => {
    await llegaUnMensaje();
    const { redactar } = redaccionQueDevuelve(null);

    await correr({
      agente: agenteQueDecide(DECIDE_UNA_FUNCION),
      ejecutar: ejecutorDelModelo(),
      redactar,
    }).resultado;

    const evento = await elEvento();
    expect(evento?.redaccion).toBe('descartada');
    expect(evento?.latenciaRedaccionMs).not.toBeNull();
  });

  prueba('sin redactor la columna queda vacía, que es la línea base de ayer', async () => {
    // El despliegue sin segunda vuelta —y el simulador con el maniquí— tiene
    // que quedar distinguible de *"se intentó y no se usó"*: es contra esto que
    // se compara el costo de la spec.
    await llegaUnMensaje();

    await correr({
      agente: agenteQueDecide(DECIDE_UNA_FUNCION),
      ejecutar: ejecutorDelModelo(),
    }).resultado;

    const evento = await elEvento();
    expect(evento?.redaccion).toBeNull();
    expect(evento?.latenciaRedaccionMs).toBeNull();
    expect(evento?.latenciaDecisionMs).not.toBeNull();
  });

  prueba('y el ciclo le devuelve el reparto a quien lo llamó', async () => {
    // Para que el simulador pueda imprimirlo sin consultar la base: es la única
    // forma de ver el reparto mientras se conversa, y es con lo que se mide el
    // recorrido de RF-7.1.
    await llegaUnMensaje();
    const { redactar } = redaccionQueDevuelve(BORRADOR);

    const resultado = await correr({
      agente: agenteQueDecide(DECIDE_UNA_FUNCION),
      ejecutar: ejecutorDelModelo(),
      redactar,
    }).resultado;

    const evento = await elEvento();
    expect(resultado.tipo).toBe('respondido');
    if (resultado.tipo !== 'respondido') return;

    expect(resultado.latencias.redaccion).toBe('usada');
    expect(resultado.latencias.decisionMs).toBe(evento?.latenciaDecisionMs);
    expect(resultado.latencias.redaccionMs).toBe(evento?.latenciaRedaccionMs);
    expect(resultado.latencias.cicloMs).toBeGreaterThanOrEqual(0);
  });
});
