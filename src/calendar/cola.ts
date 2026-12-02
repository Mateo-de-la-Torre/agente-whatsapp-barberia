import { Queue, type JobsOptions } from 'bullmq';
import type { Redis } from 'ioredis';
import { conexionParaCola } from '../db/redis';

/**
 * La cola del calendario: el carril por el que corre la relectura periódica.
 *
 * Es **una cola propia** (D11), separada de `bandeja` y de la de recordatorios
 * por la misma razón de D13 de la 001: una tanda de sincronizaciones no tiene
 * que demorar la respuesta de alguien que está escribiendo en este momento.
 *
 * Acá va a vivir también la escritura del espejo —`crear`, `actualizar` y
 * `borrar`, C17 a C19—, que es el otro motivo por el que la cola existe: la
 * escritura en Google nunca corre dentro de la transacción del turno ni en el
 * camino del mensaje (D10), y el reintento es lo que una cola ya sabe hacer.
 */

/** Sin dos puntos: BullMQ los usa para armar sus claves y rechaza el nombre. */
export const NOMBRE_COLA_CALENDARIO = 'calendario';

/**
 * El nombre del job de la relectura: "corré un ciclo para esta barbería".
 * BullMQ lo usa para distinguir tipos de trabajo dentro de la misma cola, y acá
 * va a hacer falta de verdad cuando entren los tres jobs del espejo.
 */
export const NOMBRE_JOB_SINCRONIZAR = 'sincronizar';

/**
 * Lo que viaja en el job: **de qué barbería** hay que releer el calendario, y
 * nada más.
 *
 * No va el instante. La ventana es `[ahora, ahora + ventanaSincronizacionDias)`
 * y el `ahora` que vale es el de **cuando el ciclo corre**, no el de cuando el
 * repetible lo programó: un job que esperó —el worker ocupado, el proceso que
 * recién levanta, un reintento— y llevara su propio instante sincronizaría una
 * ventana corrida hacia atrás, y el final del rango quedaría sin cerrar.
 *
 * Tampoco va la configuración de la barbería: la lee `sincronizarCalendario` de
 * la fila, que es la fuente de verdad (RNF-3). Un job es una copia de datos
 * dando vueltas en Redis, y la frecuencia o la ventana copiadas ahí serían dos
 * valores que se pueden contradecir.
 */
export interface JobDeSincronizacion {
  barberiaId: string;
}

/**
 * Cómo se reintenta un job. Tres intentos con espera creciente desde dos
 * segundos: 2 s y 4 s, unos seis en total, **bien abajo** de los 120 s del
 * intervalo del piloto.
 *
 * Un ciclo que falla no deja un hueco —el `DELETE` y el `INSERT` van en una
 * transacción (C11), así que la base queda como estaba—: lo que se pierde es
 * frescura. Pero un corte de red de un segundo arreglado en el reintento es
 * mejor que un intervalo entero de bloques viejos, y el siguiente ciclo
 * periódico no es consuelo para los otros tres jobs de esta cola: la escritura
 * del espejo no tiene ninguno que la salve, y RF-2.6 es justamente eso.
 *
 * Y no cinco desde medio segundo como la bandeja: ahí el motivo es el lock
 * —esperar a que otro ciclo suelte la conversación—, que acá no existe, así que
 * serían cinco pedidos a Google en siete segundos contra una cuota que, con
 * cuenta de servicio, comparten todas las barberías (plan, cuentas de cuota).
 */
const REINTENTOS: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 2000 },
};

/**
 * Qué se tira y cuándo. Una cola que no se purga es una base de datos que nadie
 * mira: con un ciclo cada dos minutos son 30 jobs por hora y por barbería.
 *
 * Los terminados duran una hora, lo que alcanza para mirar una tanda que acaba
 * de pasar. Los que fallaron duran hasta el otro día, porque un ciclo fallido se
 * mira cuando alguien nota que los bloques están viejos y no a los dos minutos.
 * No sale del vencimiento del historial como en la bandeja: ese número es el de
 * una conversación, y acá no hay ninguna.
 */
const HORA_SEGUNDOS = 60 * 60;
const RETENCION: JobsOptions = {
  removeOnComplete: { age: HORA_SEGUNDOS, count: 1000 },
  removeOnFail: { age: 48 * HORA_SEGUNDOS, count: 1000 },
};

/**
 * La cola se crea cuando alguien la usa, no al importar el módulo: BullMQ
 * **abre el socket en el constructor** de `Queue` —incluso con una conexión
 * `lazyConnect`, porque la conecta él—, así que una cola a nivel de módulo haría
 * que importar este archivo conecte a Redis. Es la lección medida de
 * `inbox.queue.ts`.
 */
let abierta: { cola: Queue<JobDeSincronizacion>; conexion: Redis } | undefined;

export function colaCalendario(): Queue<JobDeSincronizacion> {
  if (abierta === undefined) {
    const conexion = conexionParaCola();
    abierta = {
      conexion,
      cola: new Queue<JobDeSincronizacion>(NOMBRE_COLA_CALENDARIO, {
        connection: conexion,
        defaultJobOptions: { ...REINTENTOS, ...RETENCION },
      }),
    };
  }

  return abierta.cola;
}

/**
 * Pide un ciclo de relectura para esta barbería.
 *
 * Sin `delay`, al revés que la bandeja: ahí la espera junta los mensajes
 * seguidos, y acá no hay nada que llegue después que convenga esperar. El
 * criterio de la spec es que el barbero vea su bloqueo contado pronto.
 */
export async function encolarSincronizacion(barberiaId: string): Promise<void> {
  await colaCalendario().add(NOMBRE_JOB_SINCRONIZAR, { barberiaId });
}

/**
 * Cierra la cola y su conexión. Hace falta en cualquier apagado prolijo y en los
 * tests: una cola abierta deja el proceso vivo. Volver a encolar después la
 * abre de nuevo.
 */
export async function cerrarColaCalendario(): Promise<void> {
  const estaba = abierta;
  abierta = undefined;
  if (estaba === undefined) return;

  await estaba.cola.close();
  // `close()` no cierra la conexión que recibió, porque no es suya: la hicimos
  // nosotros y la cerramos nosotros.
  await estaba.conexion.quit().catch(() => estaba.conexion.disconnect());
}
