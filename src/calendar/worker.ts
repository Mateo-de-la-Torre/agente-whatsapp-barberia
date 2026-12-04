import { Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { conexionParaCola } from '../db/redis';
import {
  NOMBRE_COLA_CALENDARIO,
  NOMBRE_JOB_ACTUALIZAR,
  NOMBRE_JOB_BORRAR,
  NOMBRE_JOB_CREAR,
  NOMBRE_JOB_SINCRONIZAR,
  datosDeActualizacion,
  datosDeBorrado,
  datosDeCreacion,
  datosDeSincronizacion,
  type JobDelCalendario,
} from './cola';
import type { ResultadoDeActualizacion, ResultadoDeBorrado, ResultadoDeCreacion } from './escribir';
import type { ResultadoDeSincronizacion } from './sincronizar';

/**
 * El worker del calendario: lo que convierte un job en un ciclo de relectura.
 *
 * Corre **en el proceso del servidor por ahora** (D12), como ya hace
 * `crearWorkerBandeja`: moverlo a un proceso aparte es un cambio de arranque y
 * no de diseño, y `npm run worker` está reservado para la 006.
 *
 * Qué hace un ciclo no es asunto de este archivo: la sincronización entra **por
 * parámetro**, como el ciclo de la conversación entra en el worker de la
 * bandeja. Así este archivo no importa Prisma ni el cliente de Google, no
 * necesita ninguna variable de entorno para testearse, y quién arma el cliente
 * —y por lo tanto quién obliga a tener la cuenta de servicio configurada— sigue
 * siendo decisión de `index.ts`.
 */

export interface PuertosDelCalendario {
  /** Un ciclo de relectura (C11) para esta barbería. */
  sincronizar: (args: { barberiaId: string; ahora: Date }) => Promise<ResultadoDeSincronizacion>;
  /** El evento del espejo para este turno (C17). */
  crearEvento: (args: { turnoId: string }) => Promise<ResultadoDeCreacion>;
  /** El título y la descripción del evento, cuando el nombre llega (C18). */
  actualizarEvento: (args: { turnoId: string }) => Promise<ResultadoDeActualizacion>;
  /** El evento que se va del calendario cuando el turno se cancela (C19). */
  borrarEvento: (args: { turnoId: string }) => Promise<ResultadoDeBorrado>;
}

/**
 * Cuántas barberías se sincronizan a la vez en un proceso.
 *
 * Un ciclo es casi todo espera —las páginas de Google, Postgres—, así que de a
 * uno una barbería lenta haría esperar a todas las demás. Y no cinco como la
 * bandeja porque cada ciclo abre una transacción y pide páginas contra una cuota
 * que, con cuenta de servicio, **comparten todas las barberías** (plan, cuentas
 * de cuota). No es configurable por barbería (RNF-3): no es una regla del
 * negocio sino cuánto aguanta nuestro propio proceso.
 */
export const SINCRONIZACIONES_EN_PARALELO = 3;

/**
 * Corre un ciclo y **registra el resumen**.
 *
 * `sincronizarCalendario` devuelve las cuentas y no loguea a propósito (C11):
 * el que las registra es este worker, y ese renglón es lo único que dice si el
 * ciclo del piloto está corriendo y qué está contando.
 *
 * Nada se atrapa: lo que tira queda en los fallidos de la cola, que es donde se
 * ve, y BullMQ lo reintenta. Atraparlo acá sería un ciclo que falla en silencio
 * y una ventana de bloques vieja sin que nada lo diga.
 */
export async function manejarSincronizacion(
  barberiaId: string,
  puertos: PuertosDelCalendario,
): Promise<void> {
  const resumen = await puertos.sincronizar({ barberiaId, ahora: new Date() });

  console.log(
    `[calendario] ${barberiaId}: ${resumen.calendarios} calendarios, ${resumen.eventos} eventos, ` +
      `${resumen.instantes} instantes, ${resumen.borrados} bloques borrados, ` +
      `${resumen.insertados} insertados, ${resumen.colisiones} colisiones`,
  );
}

/**
 * Escribe el evento de un turno y **registra lo que pasó**.
 *
 * El renglón es lo mismo que el del ciclo y por el mismo motivo: es lo único que
 * dice si el espejo está funcionando. Y se registra también cuando **no** se
 * escribió nada, con el motivo: hasta C22 el piloto no tiene calendario de
 * escritura y el job es un no-op, que callado sería indistinguible de un espejo
 * que anda.
 *
 * Nada se atrapa: lo que tira queda en los fallidos y BullMQ lo reintenta, que
 * es RF-2.6.
 */
export async function manejarCreacion(
  turnoId: string,
  puertos: PuertosDelCalendario,
): Promise<void> {
  const resultado = await puertos.crearEvento({ turnoId });

  const detalle =
    resultado.escrito === 'no'
      ? `no se escribió nada (${resultado.motivo})`
      : resultado.escrito === 'ya-estaba'
        ? `el evento ya estaba: ${resultado.eventId}`
        : `evento escrito: ${resultado.eventId}`;

  console.log(`[calendario] crear ${turnoId}: ${detalle}`);
}

/**
 * Reescribe el evento de un turno y registra lo que pasó.
 *
 * Mismo renglón y mismo motivo que el de la creación, incluido el caso en que no
 * se actualizó nada: un no-op callado sería indistinguible de un espejo que anda.
 */
export async function manejarActualizacion(
  turnoId: string,
  puertos: PuertosDelCalendario,
): Promise<void> {
  const resultado = await puertos.actualizarEvento({ turnoId });

  const detalle = resultado.actualizado
    ? `título reescrito en ${resultado.eventId}`
    : `no se actualizó nada (${resultado.motivo})`;

  console.log(`[calendario] actualizar ${turnoId}: ${detalle}`);
}

/**
 * Saca el evento del calendario y registra lo que pasó.
 *
 * Mismo renglón y mismo motivo que los otros dos. El caso del medio —`ya no
 * estaba`— es el que conviene poder leer: es el evento que el barbero borró a
 * mano, y verlo en el log es la diferencia entre un borde conocido y una
 * sorpresa.
 */
export async function manejarBorrado(
  turnoId: string,
  puertos: PuertosDelCalendario,
): Promise<void> {
  const resultado = await puertos.borrarEvento({ turnoId });

  const detalle =
    resultado.borrado === 'no'
      ? `no se borró nada (${resultado.motivo})`
      : resultado.borrado === 'ya-no-estaba'
        ? `el evento ya no estaba: ${resultado.eventId}`
        : `evento borrado: ${resultado.eventId}`;

  console.log(`[calendario] borrar ${turnoId}: ${detalle}`);
}

/**
 * El worker vive mientras vive el proceso, pero se crea **cuando alguien lo
 * pide** y no al importar el módulo: `new Worker()` abre el socket en el
 * constructor y se pone a esperar trabajo sobre la cola, igual que `Queue`
 * (medido en T26). A nivel de módulo, importar este archivo sería ponerse a
 * consumir.
 */
let abierto: { worker: Worker<JobDelCalendario>; conexion: Redis } | undefined;

export function crearWorkerCalendario(puertos: PuertosDelCalendario): Worker<JobDelCalendario> {
  if (abierto === undefined) {
    const conexion = conexionParaCola();
    abierto = {
      conexion,
      worker: new Worker<JobDelCalendario>(
        NOMBRE_COLA_CALENDARIO,
        async (job) => {
          if (job.name === NOMBRE_JOB_SINCRONIZAR) {
            return manejarSincronizacion(datosDeSincronizacion(job.data).barberiaId, puertos);
          }

          if (job.name === NOMBRE_JOB_CREAR) {
            return manejarCreacion(datosDeCreacion(job.data).turnoId, puertos);
          }

          if (job.name === NOMBRE_JOB_ACTUALIZAR) {
            return manejarActualizacion(datosDeActualizacion(job.data).turnoId, puertos);
          }

          if (job.name === NOMBRE_JOB_BORRAR) {
            return manejarBorrado(datosDeBorrado(job.data).turnoId, puertos);
          }

          // Los cuatro nombres de la cola están implementados, así que llegar
          // acá es un job de una versión vieja o escrito a mano. Ignorarlo en
          // silencio haría que no corra nunca y que nada lo diga: tirar lo deja
          // en los fallidos, con el nombre adentro del mensaje.
          throw new Error(
            `El worker del calendario no sabe hacer \`${job.name}\`: el job queda en los fallidos.`,
          );
        },
        { connection: conexion, concurrency: SINCRONIZACIONES_EN_PARALELO },
      ),
    };

    // Un job que falla ya se registró donde falló; lo que no puede pasar es que
    // el `error` quede sin manejador y se lleve puesto el proceso, que es el
    // mismo donde se atienden **todas** las conversaciones (RNF-2).
    abierto.worker.on('failed', (job, error) => {
      console.warn(`[calendario] falló el job ${job?.id ?? '(sin id)'}: ${error.message}`);
    });
    abierto.worker.on('error', (error) => {
      console.error('[calendario] error del worker del calendario:', error);
    });
  }

  return abierto.worker;
}

/**
 * Cierra el worker y su conexión. Espera a que terminen los ciclos en curso: un
 * ciclo cortado en el medio no deja la base a medias —la transacción de C11 se
 * encarga—, pero sí deja un job que va a volver a pedir todas las páginas.
 */
export async function cerrarWorkerCalendario(): Promise<void> {
  const estaba = abierto;
  abierto = undefined;
  if (estaba === undefined) return;

  // Cerrar un worker que **todavía está conectando** deja la promesa del socket
  // rechazada y sin dueño (medido en T30, dos por cierre), y en un proceso sin
  // `unhandledRejection` propio eso lo voltea. El tope está para que el apagado
  // no se cuelgue si Redis no aparece: ioredis reintenta para siempre y
  // `waitUntilReady` no resolvería nunca.
  await Promise.race([
    estaba.worker.waitUntilReady().catch(() => undefined),
    new Promise((listo) => setTimeout(listo, 2000)),
  ]);

  await estaba.worker.close();
  // Igual que la cola: `close()` no cierra la conexión que recibió, porque no es
  // suya. La hicimos nosotros y la cerramos nosotros.
  await estaba.conexion.quit();
}
