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
 * Acá vive también la escritura del espejo —`crear`, `actualizar` y `borrar`,
 * C17 a C19—, que es el otro motivo por el que la cola existe: la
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
 * El job del espejo: "escribí el evento de este turno" (C17, RF-2.1).
 *
 * El primero de los tres de la escritura; `actualizar` y `borrar` son C18 y
 * C19. Que la cola lleve varios nombres es justamente para lo que BullMQ los
 * tiene.
 */
export const NOMBRE_JOB_CREAR = 'crear';

/**
 * El job que reescribe el evento cuando el nombre del cliente llega (C18,
 * RF-2.3). El nombre se pide después de confirmar, así que éste es el caso
 * normal y no el raro.
 */
export const NOMBRE_JOB_ACTUALIZAR = 'actualizar';

/**
 * El job que saca el evento del calendario cuando el turno se cancela (C19,
 * RF-2.4). Es el último de los cuatro nombres de esta cola.
 */
export const NOMBRE_JOB_BORRAR = 'borrar';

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
 * Lo que viaja en el job de creación: **de qué turno**, y nada más.
 *
 * No viaja el cuerpo del evento. Se arma cuando el job corre, leyendo la fila:
 * un cuerpo copiado en Redis sería un título viejo el día que el nombre del
 * cliente llegue (C18) y un dato que se puede contradecir con la base. Tampoco
 * viaja el calendario de escritura, que sale de la barbería (RNF-3).
 */
export interface JobDeCreacion {
  turnoId: string;
}

/** Lo mismo que el de creación: de qué turno hay que reescribir el evento. */
export interface JobDeActualizacion {
  turnoId: string;
}

/**
 * Y lo mismo para el borrado. **No viaja el `googleEventId`**, aunque quien
 * encola lo tenga a mano: el job lo lee de la fila cuando corre, que es la
 * fuente de verdad (RNF-3). Un id copiado en Redis sería el de un evento que ya
 * se borró el día que el job se reintente.
 */
export interface JobDeBorrado {
  turnoId: string;
}

/**
 * Todo lo que esta cola sabe llevar. Es el único lugar donde los nombres de job
 * se juntan, así que abrirlo es lo que obliga a decidir, en el worker, qué hacer
 * con cada uno.
 */
export type JobDelCalendario =
  JobDeSincronizacion | JobDeCreacion | JobDeActualizacion | JobDeBorrado;

/**
 * El nombre del job dice qué forma tiene su `data`, y estos dos lo verifican
 * antes de usarlo.
 *
 * Hace falta porque el `data` viene de Redis: un job escrito por una versión
 * vieja, o a mano, puede traer otra cosa. Sin esto, un `turnoId` ausente se
 * colaría como `undefined` hasta la consulta —`findUniqueOrThrow` con `id:
 * undefined` no falla donde se entiende— y el job quedaría fallando por un
 * motivo que no es el real.
 */
function campoDeTexto(datos: JobDelCalendario, campo: string): string | undefined {
  // El `data` de un job es JSON parseado: su tipo es una promesa nuestra, no un
  // hecho, así que acá se lo trata como lo que es antes de confiar en él.
  const valor = (datos as unknown as Record<string, unknown> | null | undefined)?.[campo];

  return typeof valor === 'string' && valor !== '' ? valor : undefined;
}

/** El turno del job, con el nombre adentro del mensaje para que se sepa cuál falló. */
function turnoDelJob(datos: JobDelCalendario, nombreDelJob: string): { turnoId: string } {
  const turnoId = campoDeTexto(datos, 'turnoId');

  if (turnoId === undefined) {
    throw new Error(
      `Un job \`${nombreDelJob}\` sin turnoId: ${JSON.stringify(datos)}. ` +
        'El job queda en los fallidos.',
    );
  }

  return { turnoId };
}

export function datosDeCreacion(datos: JobDelCalendario): JobDeCreacion {
  return turnoDelJob(datos, NOMBRE_JOB_CREAR);
}

export function datosDeActualizacion(datos: JobDelCalendario): JobDeActualizacion {
  return turnoDelJob(datos, NOMBRE_JOB_ACTUALIZAR);
}

export function datosDeBorrado(datos: JobDelCalendario): JobDeBorrado {
  return turnoDelJob(datos, NOMBRE_JOB_BORRAR);
}

export function datosDeSincronizacion(datos: JobDelCalendario): JobDeSincronizacion {
  const barberiaId = campoDeTexto(datos, 'barberiaId');

  if (barberiaId === undefined) {
    throw new Error(
      `Un job \`${NOMBRE_JOB_SINCRONIZAR}\` sin barberiaId: ${JSON.stringify(datos)}. ` +
        'El job queda en los fallidos.',
    );
  }

  return { barberiaId };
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
let abierta: { cola: Queue<JobDelCalendario>; conexion: Redis } | undefined;

export function colaCalendario(): Queue<JobDelCalendario> {
  if (abierta === undefined) {
    const conexion = conexionParaCola();
    abierta = {
      conexion,
      cola: new Queue<JobDelCalendario>(NOMBRE_COLA_CALENDARIO, {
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
 * Pide que se escriba el evento de este turno (RF-2.1).
 *
 * Lo llama `confirmar-turno.ts` cuando el turno quedó agendado, **afuera de la
 * transacción y afuera del camino del mensaje** (D10): el cliente recibe su
 * confirmación sin esperar a Google, y el reintento de la cola es lo que hace
 * que RF-2.6 no haya que escribirlo.
 *
 * Sin `delay`: el criterio de la spec es que el evento aparezca en menos de un
 * minuto, y un job de éstos corre en milisegundos. La cola está para que el
 * reintento exista, no para demorar.
 */
export async function encolarCreacion(turnoId: string): Promise<void> {
  await colaCalendario().add(NOMBRE_JOB_CREAR, { turnoId });
}

/**
 * Pide que se reescriba el evento de este turno (RF-2.3).
 *
 * Lo llama `registrar-nombre.ts` cuando el cliente dice cómo se llama, que por
 * RF-1.2 de la 001 pasa **después** de confirmar: hasta ese momento el evento
 * del barbero dice el servicio y un teléfono.
 */
export async function encolarActualizacion(turnoId: string): Promise<void> {
  await colaCalendario().add(NOMBRE_JOB_ACTUALIZAR, { turnoId });
}

/**
 * Pide que se saque del calendario el evento de este turno (RF-2.4).
 *
 * Lo llama `cancelar-turno.ts` cuando la cancelación ya quedó escrita. Un turno
 * cancelado cuyo evento se queda en pie es peor que un evento que falta: el
 * barbero ve ocupado un horario que el agente ya volvió a poner en venta, y con
 * el two-way de Fresha (D2) ese evento se lo sigue bloqueando también a la
 * reserva pública.
 */
export async function encolarBorrado(turnoId: string): Promise<void> {
  await colaCalendario().add(NOMBRE_JOB_BORRAR, { turnoId });
}

/**
 * El prefijo del id del repetible de cada barbería.
 *
 * El id es `sincronizar-<barberiaId>` y es **deterministico a propósito**: es lo
 * que hace que el segundo arranque encuentre el repetible que dejó el primero y
 * lo refresque, en vez de agregar otro al lado.
 *
 * Y el prefijo es lo que hace que el borrado de huérfanos pueda mirar *solo lo
 * suyo*: el día que esta cola tenga otro repetible, el arranque de la relectura
 * no es quién para borrarlo.
 */
export const PREFIJO_REPETIBLE = 'sincronizar-';

/** Lo único que hace falta de una barbería para programarle su relectura. */
export interface BarberiaQueSincroniza {
  id: string;
  sincronizacionSegundos: number;
}

export interface ResumenDeRepetibles {
  registrados: number;
  borrados: number;
}

/**
 * Deja programada la relectura periódica de cada barbería, con la frecuencia de
 * su columna (RF-6.1, RNF-3).
 *
 * **Registrar y refrescar son la misma operación**, y eso es el requisito y no
 * una comodidad: cambiar la frecuencia es borrar el repetible y volver a
 * crearlo, y si eso viviera en otro lugar quedarían dos repetibles para la
 * misma barbería —el doble de ciclos, y nadie avisando—. Con `add` y un
 * `repeat` nuevo pasaría exactamente eso, porque BullMQ arma una clave distinta
 * por cada combinación de opciones; `upsertJobScheduler` con un id nuestro lo
 * reemplaza en el lugar.
 *
 * Se registran **todas** las barberías y no solo las que ya tienen calendarios
 * configurados: un ciclo sin calendarios es un no-op que ni toca la base ni
 * gasta cuota —`sincronizarCalendario` se vuelve con las cuentas en cero—, y
 * así el día que el barbero comparta el calendario la relectura arranca sola,
 * sin reiniciar el servidor.
 *
 * Lo último es borrar los repetibles que ya no le corresponden a ninguna
 * barbería: un huérfano se despierta igual cada dos minutos y su job falla con
 * "la barbería no existe", para siempre y sin que nadie lo mire.
 */
export async function registrarRepetibles(
  barberias: BarberiaQueSincroniza[],
): Promise<ResumenDeRepetibles> {
  const cola = colaCalendario();

  // Todas antes de tocar la cola: una frecuencia imposible es un error de
  // configuración y no la mitad de un arranque.
  for (const barberia of barberias) {
    if (!Number.isFinite(barberia.sincronizacionSegundos) || barberia.sincronizacionSegundos <= 0) {
      throw new Error(
        `La barbería ${barberia.id} tiene sincronizacionSegundos en ${barberia.sincronizacionSegundos}: ` +
          'no es una frecuencia, y cada cero milisegundos llenaría la cola de ciclos.',
      );
    }
  }

  for (const barberia of barberias) {
    await cola.upsertJobScheduler(
      `${PREFIJO_REPETIBLE}${barberia.id}`,
      { every: barberia.sincronizacionSegundos * 1000 },
      { name: NOMBRE_JOB_SINCRONIZAR, data: { barberiaId: barberia.id } },
    );
  }

  const registrados = new Set(barberias.map((barberia) => `${PREFIJO_REPETIBLE}${barberia.id}`));
  const programados = await cola.getJobSchedulers(0, -1);
  const huerfanos = programados.filter(
    (programado) =>
      programado.key.startsWith(PREFIJO_REPETIBLE) && !registrados.has(programado.key),
  );

  for (const huerfano of huerfanos) {
    await cola.removeJobScheduler(huerfano.key);
  }

  return { registrados: barberias.length, borrados: huerfanos.length };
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
