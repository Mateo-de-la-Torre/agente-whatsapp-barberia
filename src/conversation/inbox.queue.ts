import { Queue, type JobsOptions } from 'bullmq';
import type { Redis } from 'ioredis';
import { conexionParaCola } from '../db/redis';
import { TTL_HISTORIAL_SEGUNDOS } from './historial';
import type { ClaveConversacion } from '../types';

/**
 * La cola de la bandeja de entrada: lo único que el webhook usa de BullMQ.
 *
 * El webhook contesta 200 a Meta antes de hacer el trabajo (D4, RNF-1), así que
 * entre contestar y procesar hace falta algo que no pierda el mensaje si el
 * proceso se cae en el medio. Eso es esta cola.
 *
 * Es **separada de la de recordatorios** (D13): corren en procesos distintos,
 * los jobs no se parecen —uno se procesa en segundos, el otro se programa con
 * `delay` para dentro de días— y una tanda de recordatorios atrasados no tiene
 * que demorar la respuesta a alguien que está escribiendo en este momento.
 */

/** Sin dos puntos: BullMQ los usa para armar sus claves y rechaza el nombre. */
export const NOMBRE_COLA_BANDEJA = 'bandeja';

/**
 * El nombre del job. Hay uno solo: "corré un ciclo para esta conversación".
 * BullMQ lo usa para distinguir tipos de trabajo dentro de la misma cola, y acá
 * sirve para que el que mire la cola entienda qué está viendo.
 */
export const NOMBRE_JOB_CICLO = 'ciclo';

/**
 * Lo que viaja en el job: **de quién** hay algo nuevo, y nada más.
 *
 * No va el mensaje. Primero porque el worker junta todos los mensajes
 * pendientes de la conversación y responde una sola vez (plan, mensajes
 * seguidos): el contenido lo lee del historial, donde está completo y en orden.
 * Y segundo porque un job es una copia más de datos del cliente dando vueltas
 * en Redis, y la cola no es el lugar donde guardar lo que alguien escribió
 * (RNF-6).
 *
 * Es la misma clave que el historial y el lock, `(barberiaId, telefono)`: el
 * plan describe esto con `clienteId`, pero cuando el mensaje entra todavía
 * puede no haber fila en `Cliente` y el webhook no toca Postgres.
 */
export type JobBandeja = ClaveConversacion;

/**
 * Cuánto espera un job antes de atender la conversación (T52c).
 *
 * Existe porque el lote que el worker junta es "lo que había cuando empecé", y
 * sin esto el job arranca de inmediato: la ventana real para que entre un
 * segundo mensaje son los milisegundos entre que el webhook lo anota y el worker
 * lee la lista. Medido en WhatsApp de verdad: a *"a okey"* y enseguida *"entonces
 * para el de las 14:00 del sábado"* el agente contestó solo el primero.
 *
 * **El reinicio sale gratis de que haya un job por mensaje.** Cada mensaje trae
 * el suyo con esta espera, así que el del último despierta siempre esta misma
 * espera después de ese último mensaje; el que despierta antes ve que entró
 * algo más nuevo y lo deja pasar (`hayQueEsperar`, en el worker). No hace falta
 * reprogramar nada ni un `jobId` por conversación —que además perdería
 * mensajes, ver `encolar`—.
 *
 * **Siete segundos. Fueron cuatro, después diez, y el 2026-12-18 quedaron en el
 * medio.** Los cuatro salían del presupuesto de RNF-1 y no alcanzaron ni una vez
 * en WhatsApp de verdad (T52h): tres tandas escritas a un ritmo normal llegaron
 * separadas por 5, 4 y 6 segundos, y las tres quedaron afuera. La causa de que
 * el margen fuera más chico de lo calculado también está medida: **Meta tarda 3
 * o 4 segundos en entregarnos cada mensaje** —escrito 09:51:25, recibido
 * 09:51:29—, así que dos mensajes escritos casi juntos nos llegan más separados
 * de lo que el cliente los escribió, y esa demora se le cobra igual al
 * presupuesto.
 *
 * **Por qué bajaron igual, y por qué siete y no cinco.** Los diez los paga
 * *todo* mensaje, también el que viene solo, que es el caso de siempre: el job
 * del único mensaje es el último y espera la ventana entera antes de empezar.
 * Con el ciclo medido entre 1,2 y 6,2 s (mediana 3,0), eso ponía la respuesta
 * del caso normal en 11 a 16 segundos, y es lo que el builder venía sintiendo
 * como *"tarda demasiado"*. Siete le saca tres segundos a **cada** respuesta y
 * deja el caso normal en 8 a 13.
 *
 * Siete es el punto medio, y lo que lo justifica es que **las tres separaciones
 * medidas en T52h —5, 4 y 6 s— siguen adentro**, con un segundo de margen sobre
 * la más grande. Cinco dejaba afuera la de 6 y ponía la de 5 justo en el borde,
 * o sea que devolvía el caso que los diez vinieron a arreglar. Lo que se pierde
 * con siete es colchón para una separación mayor a las medidas: si reaparece, el
 * síntoma es exacto y se reconoce sin instrumentar nada —el agente contesta solo
 * el primero de dos mensajes seguidos—, y subirla es cambiar este número y el
 * tope. Es una decisión del builder del 2026-12-18 tomada con esos tres números
 * a la vista.
 *
 * No es configurable por barbería (RNF-3), por lo mismo que
 * `TTL_LOCK_MILISEGUNDOS`: no es una regla del negocio sino cuánto tolera
 * nuestro propio proceso.
 */
export const VENTANA_JUNTAR_MS = 7_000;

/**
 * Cómo se reintenta un job. El motivo no es un Redis caído: es el lock. Si otro
 * worker está atendiendo esta misma conversación, este job tiene que volver a
 * intentar más tarde, y mientras tanto el otro ciclo puede haber contestado por
 * los dos.
 *
 * Cinco intentos con espera creciente desde medio segundo: 0,5 s, 1 s, 2 s y 4 s,
 * unos siete segundos en total. Es más de lo que tarda un ciclo —que es lo que
 * hay que esperar— y menos de lo que un cliente tolera en silencio.
 */
const REINTENTOS: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 500 },
};

/**
 * Qué se tira y cuándo. Cada job guardado es el teléfono de un cliente
 * ocupando lugar en Redis (RNF-6), y una cola que no se purga es una base de
 * datos que nadie mira.
 *
 * Los terminados duran una hora, lo que alcanza para mirar una tanda que acaba
 * de pasar. Los que fallaron duran más, porque son los que se van a ir a ver,
 * pero no más que la conversación de la que hablan: el mismo vencimiento que el
 * historial (D5b), porque un job huérfano de su conversación ya no explica nada.
 */
const RETENCION: JobsOptions = {
  removeOnComplete: { age: 60 * 60, count: 1000 },
  removeOnFail: { age: TTL_HISTORIAL_SEGUNDOS, count: 1000 },
};

/**
 * La cola se crea cuando alguien la usa, no al importar el módulo.
 *
 * No es simetría con `src/db/redis.ts`: es que BullMQ **abre el socket en el
 * constructor** de `Queue` —incluso con una conexión `lazyConnect`, porque la
 * conecta él—, así que una cola a nivel de módulo haría que importar este
 * archivo conecte a Redis. Lo importa el webhook, que lo importan los tests, y
 * una conexión que nadie pidió deja el proceso vivo y llena la salida de
 * intentos de reconexión cuando Redis no está.
 */
let abierta: { cola: Queue<JobBandeja>; conexion: Redis } | undefined;

export function colaBandeja(): Queue<JobBandeja> {
  if (abierta === undefined) {
    const conexion = conexionParaCola();
    abierta = {
      conexion,
      cola: new Queue<JobBandeja>(NOMBRE_COLA_BANDEJA, {
        connection: conexion,
        defaultJobOptions: { ...REINTENTOS, ...RETENCION },
      }),
    };
  }

  return abierta.cola;
}

/**
 * Deja anotado que esta conversación tiene algo nuevo.
 *
 * Un job por mensaje, sin colapsarlos con un `jobId` por conversación: si el
 * segundo mensaje llegara mientras el primer job está activo, BullMQ lo
 * descartaría por repetido y ese mensaje no se procesaría nunca. Dos jobs, y
 * uno que no encuentra nada que hacer, es el precio correcto.
 */
export async function encolar(clave: ClaveConversacion): Promise<void> {
  await colaBandeja().add(
    NOMBRE_JOB_CICLO,
    { barberiaId: clave.barberiaId, telefono: clave.telefono },
    // La espera que junta los mensajes seguidos. Va por job y no en las opciones
    // por omisión de la cola para que se lea al lado de quién la necesita.
    { delay: VENTANA_JUNTAR_MS },
  );
}

/**
 * Cierra la cola y su conexión. Hace falta en cualquier apagado prolijo y en los
 * tests: una cola abierta deja el proceso vivo. Volver a encolar después la
 * abre de nuevo.
 */
export async function cerrarColaBandeja(): Promise<void> {
  const estaba = abierta;
  abierta = undefined;
  if (estaba === undefined) return;

  await estaba.cola.close();
  // `close()` no cierra la conexión que recibió, porque no es suya: la hicimos
  // nosotros y la cerramos nosotros.
  await estaba.conexion.quit().catch(() => estaba.conexion.disconnect());
}
