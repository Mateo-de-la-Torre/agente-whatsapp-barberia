import express from 'express';
import {
  crearAgenteDeClaude,
  crearClienteDelSdk,
  REINTENTOS_DE_LA_REDACCION,
} from './agent/claude.client';
import { crearRedaccionDeClaude } from './agent/redactor';
import { leerDatosDeLaBarberia } from './agent/datos';
import { crearEjecutor } from './agent/executors';
import {
  cerrarColaCalendario,
  encolarActualizacion,
  encolarBorrado,
  encolarCreacion,
  registrarRepetibles,
} from './calendar/cola';
import { crearClienteDeCalendario, crearEventosDeGoogle } from './calendar/google.client';
import { verificarQueSigaLibre } from './calendar/verificacion-previa';
import {
  actualizarEventoDelTurno,
  borrarEventoDelTurno,
  crearEventoDelTurno,
} from './calendar/escribir';
import { sincronizarCalendario } from './calendar/sincronizar';
import { cerrarWorkerCalendario, crearWorkerCalendario } from './calendar/worker';
import { env } from './config/env';
import { leerEnvGoogle } from './config/env.google';
import { anotarEnBandeja } from './conversation/bandeja';
import { cerrarColaBandeja, encolar } from './conversation/inbox.queue';
import { cerrarWorkerBandeja, crearWorkerBandeja } from './conversation/inbox.worker';
import { ejecutarCiclo } from './conversation/orchestrator';
import { crearAgenteConAtajos } from './conversation/shortcuts';
import { atrasoDelMensaje } from './domain/atraso';
import { prisma } from './db/prisma';
import { redis } from './db/redis';
import type { ClaveConversacion } from './types';
import { crearAvisoDeEscritura, crearEnvioPorWhatsApp } from './webhook/whatsapp.client';
import { crearRouterWhatsapp } from './webhook/whatsapp.routes';

const app = express();

// El cuerpo lo parsea el router del webhook, no la aplicación: esa ruta necesita
// además los bytes crudos para verificar la firma de Meta, y un `express.json()`
// global se los comería antes de que `verify` pueda guardarlos.
app.use(
  '/webhook/whatsapp',
  crearRouterWhatsapp({
    verifyToken: env.whatsapp.verifyToken,
    appSecret: env.whatsapp.appSecret,
    // La única consulta del webhook: el número al que le escribieron dice de qué
    // barbería es el mensaje. `whatsappPhoneNumberId` es único en el schema.
    buscarBarberia: (whatsappPhoneNumberId) =>
      prisma.barberia.findUnique({
        where: { whatsappPhoneNumberId },
        select: { id: true },
      }),
    // Guardar antes de encolar: el job dice solo de quién hay algo nuevo, y acá
    // se deduplican los reintentos de Meta.
    anotar: anotarEnBandeja,
    // La bandeja de entrada. El webhook contesta 200 antes de procesar, así que
    // esto es lo que hace que el mensaje no se pierda en el medio.
    encolar,
    // Los puntitos mientras el cliente espera (T52i). Se arma una sola vez y
    // **sin** `phoneNumberId`, al revés que el envío: el webhook atiende los
    // números de todas las barberías y el del mensaje entrante es el único
    // correcto, así que viaja por llamada.
    avisarQueEscribe: crearAvisoDeEscritura({ accessToken: env.whatsapp.accessToken }),
  }),
);

/**
 * El agente de verdad (T40), armado una sola vez.
 *
 * Fuera de `correrCiclo` a propósito: el cliente del SDK mantiene su pool de
 * conexiones, y rearmarlo en cada mensaje tiraría ese pool a la basura. La
 * clave sale de `env.ts`, que ya la exige al arrancar: si falta, el servidor no
 * levanta y el error la nombra, en vez de descubrirlo con el primer cliente que
 * escriba.
 */
const agente = crearAgenteConAtajos(
  crearAgenteDeClaude({
    mensajes: crearClienteDelSdk({ apiKey: env.anthropicApiKey }),
    leerDatos: leerDatosDeLaBarberia(prisma),
    modelo: env.anthropicModel,
    cache: env.cacheDePrompt,
  }),
);

/**
 * La segunda vuelta, la que redacta (spec 007, R20). Armada una sola vez y
 * aparte del agente, porque **su cliente del SDK es otro**: el techo corto de
 * `TIMEOUT_REDACCION_MILISEGUNDOS` y cero reintentos (RF-7.2). Con los 8
 * segundos y el reintento de la primera vuelta, dos llamadas no entran en los
 * 10 de RNF-1.
 */
const redactar = crearRedaccionDeClaude({
  mensajes: crearClienteDelSdk({
    apiKey: env.anthropicApiKey,
    timeoutMs: env.timeoutRedaccionMs,
    reintentos: REINTENTOS_DE_LA_REDACCION,
  }),
  leerDatos: leerDatosDeLaBarberia(prisma),
  modelo: env.anthropicModel,
});

/**
 * Un ciclo para la conversación que el worker levantó de la cola.
 *
 * Acá se juntan las dos mitades: el job trae la conversación —barbería y
 * teléfono— y el ciclo necesita además la configuración de esa barbería. La
 * consulta vive en este archivo y no adentro del orquestador por lo mismo que
 * todo el resto: el que coordina recibe lo que necesita, y el único que sabe de
 * dónde sale es `index.ts`.
 */
async function correrCiclo(
  clave: ClaveConversacion,
  ciclo: {
    sesionNueva: boolean;
    idRespuesta: string | null;
    ahora: Date;
    enviadoEn: Date | null;
  },
) {
  const barberia = await prisma.barberia.findUnique({
    where: { id: clave.barberiaId },
    // El último campo es para mandar: el `phone_number_id` es por inquilino y
    // es el que dice desde qué número sale la respuesta.
    select: {
      id: true,
      telefonoAdmin: true,
      zonaHoraria: true,
      whatsappPhoneNumberId: true,
      // A partir de cuánto atraso un mensaje de Meta llega viejo (T52c). Es un
      // límite por barbería (RNF-3) y la comparación se hace acá, que es el
      // único lugar que sabe de dónde sale la configuración.
      atrasoMaximoMin: true,
    },
  });

  if (barberia === null) {
    // El job quedó huérfano: la barbería se borró entre el mensaje y el ciclo.
    // Tirar deja el job en los fallidos, que es donde se puede ver.
    throw new Error(`La barbería ${clave.barberiaId} del job ya no existe.`);
  }

  return ejecutarCiclo(
    {
      db: prisma,
      agente,
      redactar,
      ejecutar: crearEjecutor(prisma, {
        espejo: { encolarCreacion, encolarActualizacion, encolarBorrado },
        // La única llamada sincrónica a Google del sistema (RF-6.2, C21). Las
        // dos mitades otra vez: el job trae la barbería y el ejecutor necesita
        // además la base y el cliente de Google.
        verificarEnElCalendario: (args) => verificarQueSigaLibre({ db: prisma, calendario }, args),
      }),
      // Ya no hay maniquíes: la respuesta sale por la Cloud API (T44). Se arma
      // por ciclo y no una sola vez como el agente, porque el número desde el
      // que se manda es el de **esta** barbería; es un closure sobre `fetch`, no
      // un pool de conexiones que valga la pena conservar.
      enviar: crearEnvioPorWhatsApp({
        accessToken: env.whatsapp.accessToken,
        phoneNumberId: barberia.whatsappPhoneNumberId,
      }),
    },
    barberia,
    {
      telefono: clave.telefono,
      sesionNueva: ciclo.sesionNueva,
      idRespuesta: ciclo.idRespuesta,
      ahora: ciclo.ahora,
      // Acá se juntan las dos mitades: la hora de Meta la trajo la bandeja y el
      // límite salió de la fila de la barbería. El ciclo recibe la decisión ya
      // tomada, no los datos para tomarla.
      atraso: atrasoDelMensaje({
        enviadoEn: ciclo.enviadoEn,
        ahora: ciclo.ahora,
        limiteMin: barberia.atrasoMaximoMin,
      }),
    },
  );
}

crearWorkerBandeja({ correrCiclo });

/**
 * El cliente de Google Calendar, armado una sola vez.
 *
 * Acá —y no adentro de `google.client.ts`— es donde se leen las credenciales de
 * la cuenta de servicio, por lo mismo que el resto: el único que sabe de dónde
 * sale la configuración es este archivo.
 *
 * **Si faltan, el servidor no levanta**, y el error nombra la variable. Es una
 * decisión del builder (C15) y el motivo es que la alternativa es peor: con la
 * relectura apagada, los bloques de la última sincronización quedan congelados
 * en la base y el agente los sigue usando como si fueran de ahora, así que
 * ofrece horarios que Fresha ya tomó (RF-3.7). A eso lo descubre un cliente con
 * el turno pisado; a esto, el que despliega.
 */
const calendario = crearClienteDeCalendario({ eventos: crearEventosDeGoogle(leerEnvGoogle()) });

crearWorkerCalendario({
  // Las dos mitades, como en `correrCiclo`: el job trae la barbería y el ciclo
  // necesita además la base y el cliente de Google. El worker recibe una
  // función y no sabe de ninguna de las dos cosas.
  sincronizar: (args) => sincronizarCalendario({ db: prisma, calendario }, args),
  crearEvento: (args) => crearEventoDelTurno({ db: prisma, calendario }, args),
  actualizarEvento: (args) => actualizarEventoDelTurno({ db: prisma, calendario }, args),
  borrarEvento: (args) => borrarEventoDelTurno({ db: prisma, calendario }, args),
});

/**
 * Deja programada la relectura periódica de cada barbería (RF-6.1).
 *
 * Se registran **todas** y con la frecuencia de su propia columna (RNF-3). El
 * primer ciclo de cada una sale enseguida y el siguiente al intervalo, así que
 * un despliegue no se paga con dos minutos de bloques viejos.
 */
async function programarRelectura() {
  const barberias = await prisma.barberia.findMany({
    select: { id: true, sincronizacionSegundos: true },
  });
  const resumen = await registrarRepetibles(barberias);

  console.log(
    `[calendario] relectura programada: ${resumen.registrados} barberías, ` +
      `${resumen.borrados} repetibles huérfanos borrados`,
  );
}

const servidor = app.listen(env.port, () => {
  console.log(`Servidor escuchando en el puerto ${env.port}`);
});

programarRelectura().catch((error) => {
  console.error('[calendario] no se pudo programar la relectura:', error);
  // Se cae el arranque, por el mismo motivo por el que se cae sin las
  // credenciales: un servidor que atiende pero no relee ofrece horarios que
  // Fresha ya tomó, y eso no lo dice ningún log.
  process.exit(1);
});

/**
 * Apagado prolijo. Sin esto, un despliegue corta una conversación a mitad de la
 * respuesta: el worker espera a que los ciclos en curso terminen, y recién
 * después se sueltan la cola y las conexiones. El servidor deja de aceptar
 * pedidos primero, así Meta reintenta lo que ya no vamos a atender en vez de
 * recibir un 200 por algo que se perdió.
 */
let apagando = false;
async function apagar(senial: string) {
  if (apagando) return;
  apagando = true;
  console.log(`[apagado] llegó ${senial}: cerrando`);

  servidor.close();
  await cerrarWorkerBandeja();
  await cerrarColaBandeja();
  // El worker antes que la cola, igual que la bandeja: un ciclo cortado en el
  // medio no deja la base a medias —la transacción se encarga—, pero cerrar la
  // cola con el worker encima le saca el piso al que está corriendo.
  await cerrarWorkerCalendario();
  await cerrarColaCalendario();
  await prisma.$disconnect();
  await redis.quit();

  console.log('[apagado] listo');
}

for (const senial of ['SIGTERM', 'SIGINT'] as const) {
  process.on(senial, () => {
    void apagar(senial);
  });
}
