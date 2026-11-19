import express from 'express';
import { crearAgenteDeClaude, crearClienteDelSdk } from './agent/claude.client';
import { leerDatosDeLaBarberia } from './agent/datos';
import { crearEjecutor } from './agent/executors';
import { env } from './config/env';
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
  }),
);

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
      ejecutar: crearEjecutor(prisma),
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

const servidor = app.listen(env.port, () => {
  console.log(`Servidor escuchando en el puerto ${env.port}`);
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
  await prisma.$disconnect();
  await redis.quit();

  console.log('[apagado] listo');
}

for (const senial of ['SIGTERM', 'SIGINT'] as const) {
  process.on(senial, () => {
    void apagar(senial);
  });
}
