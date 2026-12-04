import 'dotenv/config';
import { Worker, type JobsOptions } from 'bullmq';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { conexionParaCola, redis } from '../../src/db/redis';
import {
  NOMBRE_COLA_CALENDARIO,
  NOMBRE_JOB_ACTUALIZAR,
  NOMBRE_JOB_BORRAR,
  NOMBRE_JOB_CREAR,
  NOMBRE_JOB_SINCRONIZAR,
  PREFIJO_REPETIBLE,
  cerrarColaCalendario,
  colaCalendario,
  datosDeActualizacion,
  datosDeBorrado,
  datosDeCreacion,
  datosDeSincronizacion,
  encolarActualizacion,
  encolarBorrado,
  encolarCreacion,
  encolarSincronizacion,
  registrarRepetibles,
} from '../../src/calendar/cola';

/**
 * La cola `calendario` (C14, D11).
 *
 * Es el carril por el que va a correr la relectura periódica: el repetible de
 * C15 encola un job por barbería y el worker de C14 corre el ciclo. Separada de
 * `bandeja` a propósito —una tanda de sincronizaciones no tiene que demorar la
 * respuesta de alguien que está escribiendo—, y eso también se afirma acá.
 *
 * Contra un Redis de verdad y con un `Worker` de verdad, como `inbox.queue.ts`:
 * lo que hay que verificar es que el job quede escrito con una forma que BullMQ
 * sepa consumir, y eso lo contesta BullMQ. Un doble probaría el doble.
 */
let hayRedis = false;

const BARBERIA = 'c14-brb';
const TURNO = 'c17-trn-0001';

/**
 * Las claves se arman acá a mano y no se importan: así un cambio del nombre de
 * la cola o del prefijo de BullMQ rompe estos tests, que es lo que tiene que
 * pasar —el worker y cualquier panel miran estas claves—.
 */
const CLAVE_ESPERANDO = 'bull:calendario:wait';
const claveJob = (id: string): string => `bull:calendario:${id}`;

interface JobCrudo {
  name: string;
  data: Record<string, unknown>;
  opts: JobsOptions;
}

/**
 * Los jobs que están esperando, tal como quedaron escritos en Redis.
 *
 * Se leen de **`wait` y no de `delayed`**, al revés que la bandeja: acá el job
 * sale sin `delay` porque no hay nada que juntar, así que BullMQ lo pone a
 * esperar de una.
 */
async function enLaCola(): Promise<JobCrudo[]> {
  const ids = await redis.lrange(CLAVE_ESPERANDO, 0, -1);
  const crudos = await Promise.all(ids.map((id) => redis.hgetall(claveJob(id))));
  return crudos.map((crudo) => ({
    name: crudo.name,
    data: JSON.parse(crudo.data) as Record<string, unknown>,
    opts: JSON.parse(crudo.opts) as JobsOptions,
  }));
}

/** Cuántas conexiones tiene abiertas este Redis, según Redis. */
async function conectados(): Promise<number> {
  return String(await redis.client('LIST'))
    .trim()
    .split('\n').length;
}

beforeAll(async () => {
  try {
    await redis.ping();
    hayRedis = true;
  } catch {
    // Sin Redis: cada test se saltea solo.
  }
}, 20000);

afterEach(async () => {
  if (!hayRedis) return;
  // La cola es la de verdad, con el nombre de verdad: el "hecho cuando" es que
  // el job quede visible en Redis, y una cola con otro nombre probaría otra
  // cosa. Por eso se vacía después de cada test.
  await colaCalendario().obliterate({ force: true });
});

afterAll(async () => {
  await cerrarColaCalendario();
  await redis.quit().catch(() => redis.disconnect());
});

function pruebaConRedis(nombre: string, fn: () => Promise<void>, timeout?: number) {
  it(
    nombre,
    async (ctx) => {
      if (!hayRedis) ctx.skip('no hay Redis: levantalo con `docker compose up -d`');
      await fn();
    },
    timeout,
  );
}

describe('cola.ts', () => {
  describe('lo que la tarea pide', () => {
    pruebaConRedis('el job queda visible en Redis', async () => {
      await encolarSincronizacion(BARBERIA);

      const [job, ...resto] = await enLaCola();
      expect(resto).toEqual([]);
      // El nombre va literal y no contra la constante: es lo que ve el worker y
      // cualquier panel de BullMQ, así que cambiarlo tiene que doler.
      expect(job.name).toBe('sincronizar');
      expect(NOMBRE_JOB_SINCRONIZAR).toBe('sincronizar');
      expect(job.data).toEqual({ barberiaId: BARBERIA });
    });

    pruebaConRedis(
      'un worker de verdad lo recibe con la barbería adentro',
      async () => {
        // Lo que ningún test de claves de Redis puede asegurar: que lo escrito
        // tenga la forma que BullMQ sabe consumir.
        const conexion = conexionParaCola();
        let recibido: unknown;
        let nombre: string | undefined;
        const worker = new Worker(
          NOMBRE_COLA_CALENDARIO,
          async (job) => {
            recibido = job.data;
            nombre = job.name;
          },
          { connection: conexion },
        );
        const procesado = new Promise<void>((resolver, rechazar) => {
          worker.on('completed', () => resolver());
          worker.on('failed', (_job, error) => rechazar(error));
        });

        await encolarSincronizacion(BARBERIA);
        await procesado;

        expect(recibido).toEqual({ barberiaId: BARBERIA });
        expect(nombre).toBe('sincronizar');
        await worker.close();
        await conexion.quit();
      },
      20_000,
    );
  });

  describe('qué viaja en el job', () => {
    pruebaConRedis('la barbería y nada más', async () => {
      await encolarSincronizacion(BARBERIA);

      const [job] = await enLaCola();
      // **Ni el instante.** La ventana es `[ahora, ahora + ventanaSincronizacionDias)`
      // y el `ahora` que vale es el de cuando el ciclo corre, no el de cuando el
      // repetible lo programó: un job demorado que llevara su propio instante
      // sincronizaría una ventana corrida hacia atrás. Y tampoco la
      // configuración de la barbería, que sale de la fila (RNF-3).
      expect(Object.keys(job.data)).toEqual(['barberiaId']);
    });

    pruebaConRedis('dos barberías son dos jobs distintos', async () => {
      await encolarSincronizacion(BARBERIA);
      await encolarSincronizacion('c14-otra');

      const jobs = await enLaCola();
      // Ordenados, porque el orden de la lista de espera es cosa de BullMQ
      // —mete los nuevos por el otro extremo— y no algo que prometamos.
      expect(jobs.map((job) => job.data['barberiaId']).sort()).toEqual(['c14-brb', 'c14-otra']);
    });
  });

  describe('las opciones del job', () => {
    pruebaConRedis('reintenta pocas veces y rápido', async () => {
      await encolarSincronizacion(BARBERIA);

      const [job] = await enLaCola();
      // Decisión del builder: tres intentos con espera creciente desde 2 s, unos
      // 6 s en total, bien abajo de los 120 s del intervalo del piloto. Un corte
      // de red de un segundo se arregla en el reintento en vez de costar un
      // intervalo entero de bloques viejos. Los números van a mano a propósito.
      expect(job.opts.attempts).toBe(3);
      expect(job.opts.backoff).toEqual({ type: 'exponential', delay: 2000 });
    });

    pruebaConRedis('arranca ya: no hay nada que juntar', async () => {
      await encolarSincronizacion(BARBERIA);

      const [job] = await enLaCola();
      // Al revés que la bandeja, que espera diez segundos para juntar los
      // mensajes seguidos (T52c). Acá el job es "corré un ciclo" y no hay nada
      // que llegue después que convenga esperar.
      expect(job.opts.delay ?? 0).toBe(0);
    });

    pruebaConRedis('los jobs terminados no se acumulan para siempre', async () => {
      await encolarSincronizacion(BARBERIA);

      const [job] = await enLaCola();
      // Un ciclo cada dos minutos son 30 jobs por hora y por barbería, y una
      // cola que no se purga es una base de datos que nadie mira.
      expect(job.opts.removeOnComplete).toEqual({ age: 3600, count: 1000 });
      // Los que fallaron duran hasta el otro día, porque un ciclo fallido se
      // mira cuando alguien nota que los bloques están viejos, no a los dos
      // minutos.
      expect(job.opts.removeOnFail).toEqual({ age: 48 * 60 * 60, count: 1000 });
    });
  });

  describe('la cola', () => {
    pruebaConRedis('es una sola para todo el proceso', async () => {
      // Una cola por llamada sería una conexión a Redis por ciclo.
      expect(colaCalendario()).toBe(colaCalendario());
    });

    pruebaConRedis('cerrarla la libera, y se puede volver a encolar después', async () => {
      // Lo necesita cualquier apagado prolijo y lo necesitan los tests: una
      // cola abierta deja el proceso vivo.
      const antes = colaCalendario();
      await encolarSincronizacion(BARBERIA);
      const conLaCola = await conectados();

      await cerrarColaCalendario();

      // La conexión se cierra también. `close()` de BullMQ **no** cierra la que
      // recibió, porque no es suya: medido en T26, deja el socket abierto y
      // Redis lo sigue contando.
      await vi.waitFor(async () => expect(await conectados()).toBe(conLaCola - 1));
      expect(colaCalendario()).not.toBe(antes);
      await encolarSincronizacion(BARBERIA);
      expect(await enLaCola()).toHaveLength(2);
    });

    it('cerrar una cola que nunca se abrió no es un error', async () => {
      // Pasa en cualquier apagado de un proceso que no sincronizó nada. El
      // primer cierre es para que no quede abierta de un test anterior; el que
      // importa es el segundo, sobre una cola que no existe.
      await cerrarColaCalendario();

      await expect(cerrarColaCalendario()).resolves.toBeUndefined();
    });

    it('el nombre no lleva dos puntos', () => {
      // BullMQ los usa para armar sus propias claves y rechaza el nombre.
      expect(NOMBRE_COLA_CALENDARIO).toBe('calendario');
      expect(NOMBRE_COLA_CALENDARIO).not.toContain(':');
    });

    pruebaConRedis('es una cola aparte de la bandeja (D11)', async () => {
      // La razón de D11, afirmada: una tanda de sincronizaciones no tiene que
      // demorar la respuesta de alguien que está escribiendo. Si las dos colas
      // fueran la misma, los ciclos y los mensajes harían fila juntos. Se mira
      // antes y después en vez de exigir cero, porque el índice de test lo
      // comparten todos los archivos de la suite.
      const antes = (await redis.keys('bull:bandeja:*')).sort();

      await encolarSincronizacion(BARBERIA);

      expect((await redis.keys('bull:bandeja:*')).sort()).toEqual(antes);
      expect(await enLaCola()).toHaveLength(1);
    });
  });

  /**
   * El repetible por barbería (C15, RF-6.1 y RNF-3).
   *
   * Es lo que hace que la relectura sea periódica y no una sola vez al
   * arrancar, con la frecuencia de la columna de **cada** barbería. Registrar y
   * refrescar son la misma operación a propósito: cambiar la frecuencia es
   * borrar el repetible y volver a crearlo, y si eso viviera en dos lugares
   * distintos quedarían dos repetibles para la misma barbería.
   */
  describe('el repetible por barbería', () => {
    const idRepetible = (barberiaId: string): string => `${PREFIJO_REPETIBLE}${barberiaId}`;

    async function repetibles(): Promise<{ key: string; name: string; every: string | number }[]> {
      const programados = await colaCalendario().getJobSchedulers(0, -1);
      return programados
        .map((programado) => ({
          key: programado.key,
          name: programado.name,
          every: programado.every ?? 0,
        }))
        .sort((uno, otro) => uno.key.localeCompare(otro.key));
    }

    pruebaConRedis('uno por barbería, con el intervalo de su columna', async () => {
      await registrarRepetibles([{ id: BARBERIA, sincronizacionSegundos: 120 }]);

      // El id lleva el prefijo y el de la barbería: es lo que hace que el
      // segundo arranque encuentre el mismo repetible en vez de agregar otro.
      expect(await repetibles()).toEqual([
        { key: idRepetible(BARBERIA), name: 'sincronizar', every: 120_000 },
      ]);
    });

    pruebaConRedis('el primer ciclo sale ya, sin esperar el intervalo', async () => {
      // **Medido**, y es más de lo que la tarea pedía: `upsertJobScheduler` deja
      // el primer job esperando con `delay` en cero y recién el segundo sale al
      // intervalo. Así el barbero no espera dos minutos después de un
      // despliegue para que su bloqueo cuente, y el repetible registrado en un
      // arranque que no leyó nada igual sincroniza una vez.
      //
      // Y de paso afirma lo que ninguna lista de repetibles asegura: que el job
      // que sale de acá es el que el worker sabe atender.
      await registrarRepetibles([{ id: BARBERIA, sincronizacionSegundos: 120 }]);

      const [job, ...resto] = await enLaCola();
      expect(resto).toEqual([]);
      expect(job.name).toBe(NOMBRE_JOB_SINCRONIZAR);
      expect(job.data).toEqual({ barberiaId: BARBERIA });
      expect(job.opts.delay ?? 0).toBe(0);
    });

    pruebaConRedis('cada barbería tiene la suya (RNF-3)', async () => {
      await registrarRepetibles([
        { id: BARBERIA, sincronizacionSegundos: 120 },
        { id: 'c14-otra', sincronizacionSegundos: 20 },
      ]);

      expect(await repetibles()).toEqual([
        { key: idRepetible(BARBERIA), name: 'sincronizar', every: 120_000 },
        { key: idRepetible('c14-otra'), name: 'sincronizar', every: 20_000 },
      ]);
    });

    pruebaConRedis('cambiar la frecuencia y volver a arrancar no deja dos repetibles', async () => {
      // **El "hecho cuando" de la tarea.** Con `add` y un `repeat` nuevo, BullMQ
      // arma una clave distinta y el viejo sigue vivo: dos repetibles para la
      // misma barbería, el doble de ciclos y nadie avisando.
      await registrarRepetibles([{ id: BARBERIA, sincronizacionSegundos: 120 }]);

      await registrarRepetibles([{ id: BARBERIA, sincronizacionSegundos: 20 }]);

      expect(await repetibles()).toEqual([
        { key: idRepetible(BARBERIA), name: 'sincronizar', every: 20_000 },
      ]);
    });

    pruebaConRedis('el repetible de una barbería que ya no está se borra', async () => {
      // Un huérfano se despierta igual cada dos minutos y su job falla con
      // "la barbería no existe", para siempre y sin que nadie lo mire.
      await registrarRepetibles([
        { id: BARBERIA, sincronizacionSegundos: 120 },
        { id: 'c14-vieja', sincronizacionSegundos: 120 },
      ]);

      const resumen = await registrarRepetibles([{ id: BARBERIA, sincronizacionSegundos: 120 }]);

      expect(await repetibles()).toEqual([
        { key: idRepetible(BARBERIA), name: 'sincronizar', every: 120_000 },
      ]);
      expect(resumen).toEqual({ registrados: 1, borrados: 1 });
    });

    pruebaConRedis('sin barberías no queda ningún repetible, y no es un error', async () => {
      // Pasa en una base vacía y en un arranque después de borrar la última
      // barbería. Es el caso donde el borrado de huérfanos es todo el trabajo.
      await registrarRepetibles([{ id: BARBERIA, sincronizacionSegundos: 120 }]);

      await expect(registrarRepetibles([])).resolves.toEqual({ registrados: 0, borrados: 1 });

      expect(await repetibles()).toEqual([]);
    });

    pruebaConRedis('no se lleva puesto un repetible que no es de la sincronización', async () => {
      // El borrado mira el prefijo y no "todo lo que haya": el día que esta cola
      // tenga otro repetible —una limpieza, un resumen diario—, el arranque de
      // la relectura no es quién para borrarlo.
      await colaCalendario().upsertJobScheduler(
        'otra-cosa',
        { every: 60_000 },
        { name: NOMBRE_JOB_SINCRONIZAR, data: { barberiaId: BARBERIA } },
      );

      await registrarRepetibles([{ id: BARBERIA, sincronizacionSegundos: 120 }]);

      // Ordenados por id, que es lo que hace `repetibles()`: 'otra-cosa' va
      // antes que 'sincronizar-...'.
      expect((await repetibles()).map((programado) => programado.key)).toEqual([
        'otra-cosa',
        idRepetible(BARBERIA),
      ]);
    });

    pruebaConRedis('una frecuencia de cero no se registra: tira y nombra la barbería', async () => {
      // La columna es un `Int` sin tope por abajo, y un cero significaría "cada
      // cero milisegundos": la cola se llena de jobs hasta que alguien lo nota.
      // Tirar al arrancar es ruidoso, y es el mismo criterio con el que una
      // variable de entorno mal puesta no deja levantar el servidor.
      await expect(
        registrarRepetibles([{ id: BARBERIA, sincronizacionSegundos: 0 }]),
      ).rejects.toThrow(new RegExp(BARBERIA));

      expect(await repetibles()).toEqual([]);
    });

    pruebaConRedis('una frecuencia negativa tampoco', async () => {
      await expect(
        registrarRepetibles([{ id: BARBERIA, sincronizacionSegundos: -120 }]),
      ).rejects.toThrow(new RegExp(BARBERIA));

      expect(await repetibles()).toEqual([]);
    });
  });

  describe('el job `crear` (C17)', () => {
    pruebaConRedis('queda visible en Redis con el turno adentro', async () => {
      await encolarCreacion(TURNO);

      const [job, ...resto] = await enLaCola();
      expect(resto).toEqual([]);
      // El nombre va literal, como el de sincronizar: es lo que ve el worker y
      // cualquier panel de BullMQ.
      expect(job.name).toBe('crear');
      expect(NOMBRE_JOB_CREAR).toBe('crear');
      expect(job.data).toEqual({ turnoId: TURNO });
    });

    pruebaConRedis('el turno y nada más: ni el cuerpo del evento ni el calendario', async () => {
      // El cuerpo se arma cuando el job corre, leyendo la fila: un cuerpo
      // copiado en Redis sería un título viejo el día que el nombre llegue
      // (C18), y el calendario de escritura sale de la barbería (RNF-3).
      await encolarCreacion(TURNO);

      const [job] = await enLaCola();
      expect(Object.keys(job.data)).toEqual(['turnoId']);
    });

    pruebaConRedis('hereda los tres intentos y el backoff de la cola (RF-2.6)', async () => {
      // Acá el reintento es lo único que salva la escritura: a diferencia de la
      // relectura, no hay un ciclo periódico que vuelva a intentarlo solo.
      await encolarCreacion(TURNO);

      const [job] = await enLaCola();
      expect(job.opts.attempts).toBe(3);
      expect(job.opts.backoff).toEqual({ type: 'exponential', delay: 2000 });
    });

    pruebaConRedis(
      'un worker de verdad lo recibe con el turno adentro',
      async () => {
        const conexion = conexionParaCola();
        let recibido: unknown;
        let nombre: string | undefined;
        const worker = new Worker(
          NOMBRE_COLA_CALENDARIO,
          async (job) => {
            recibido = job.data;
            nombre = job.name;
          },
          { connection: conexion },
        );
        const procesado = new Promise<void>((resolver, rechazar) => {
          worker.on('completed', () => resolver());
          worker.on('failed', (_job, error) => rechazar(error));
        });

        await encolarCreacion(TURNO);
        await procesado;

        expect(recibido).toEqual({ turnoId: TURNO });
        expect(nombre).toBe('crear');
        await worker.close();
        await conexion.quit();
      },
      20_000,
    );

    pruebaConRedis('los dos nombres conviven en la misma cola', async () => {
      await encolarSincronizacion(BARBERIA);
      await encolarCreacion(TURNO);

      const nombres = (await enLaCola()).map((job) => job.name).sort();
      expect(nombres).toEqual(['crear', 'sincronizar']);
    });
  });

  describe('los lectores de la unión', () => {
    // La cola lleva dos tipos de job y va a llevar cuatro. El nombre dice qué
    // forma tiene el `data`, y si no coinciden lo que corresponde es tirar: un
    // `undefined` colado adelante haría una lectura de la base con `id:
    // undefined`, que en Prisma no falla donde se entiende.
    it('el de creación devuelve el turno cuando la forma es la correcta', () => {
      expect(datosDeCreacion({ turnoId: TURNO })).toEqual({ turnoId: TURNO });
    });

    it('el de sincronización devuelve la barbería', () => {
      expect(datosDeSincronizacion({ barberiaId: BARBERIA })).toEqual({ barberiaId: BARBERIA });
    });

    it('el de creación tira si el job no trae turnoId, y nombra el job', () => {
      expect(() => datosDeCreacion({ barberiaId: BARBERIA })).toThrow(/crear/);
    });

    it('el de sincronización tira si el job no trae barberiaId', () => {
      expect(() => datosDeSincronizacion({ turnoId: TURNO })).toThrow(/sincronizar/);
    });

    it('y tiran también con un turnoId vacío, que no es un id', () => {
      expect(() => datosDeCreacion({ turnoId: '' })).toThrow(/crear/);
    });
  });

  describe('el job `actualizar` (C18)', () => {
    pruebaConRedis('queda visible en Redis con el turno adentro', async () => {
      await encolarActualizacion(TURNO);

      const [job, ...resto] = await enLaCola();
      expect(resto).toEqual([]);
      expect(job.name).toBe('actualizar');
      expect(NOMBRE_JOB_ACTUALIZAR).toBe('actualizar');
      expect(job.data).toEqual({ turnoId: TURNO });
      expect(Object.keys(job.data)).toEqual(['turnoId']);
    });

    pruebaConRedis('hereda los tres intentos y el backoff de la cola (RF-2.6)', async () => {
      await encolarActualizacion(TURNO);

      const [job] = await enLaCola();
      expect(job.opts.attempts).toBe(3);
      expect(job.opts.backoff).toEqual({ type: 'exponential', delay: 2000 });
    });

    pruebaConRedis('los tres nombres conviven en la misma cola', async () => {
      await encolarSincronizacion(BARBERIA);
      await encolarCreacion(TURNO);
      await encolarActualizacion(TURNO);

      const nombres = (await enLaCola()).map((job) => job.name).sort();
      expect(nombres).toEqual(['actualizar', 'crear', 'sincronizar']);
    });

    it('su lector tira si el job no trae turnoId, y nombra el job', () => {
      expect(() => datosDeActualizacion({ barberiaId: BARBERIA })).toThrow(/actualizar/);
      expect(datosDeActualizacion({ turnoId: TURNO })).toEqual({ turnoId: TURNO });
    });
  });

  describe('el job `borrar` (C19)', () => {
    pruebaConRedis('queda visible en Redis con el turno adentro', async () => {
      await encolarBorrado(TURNO);

      const [job, ...resto] = await enLaCola();
      expect(resto).toEqual([]);
      expect(job.name).toBe('borrar');
      expect(NOMBRE_JOB_BORRAR).toBe('borrar');
      expect(job.data).toEqual({ turnoId: TURNO });
      expect(Object.keys(job.data)).toEqual(['turnoId']);
    });

    pruebaConRedis('hereda los tres intentos y el backoff de la cola (RF-2.6)', async () => {
      await encolarBorrado(TURNO);

      const [job] = await enLaCola();
      expect(job.opts.attempts).toBe(3);
      expect(job.opts.backoff).toEqual({ type: 'exponential', delay: 2000 });
    });

    pruebaConRedis('los cuatro nombres conviven en la misma cola', async () => {
      await encolarSincronizacion(BARBERIA);
      await encolarCreacion(TURNO);
      await encolarActualizacion(TURNO);
      await encolarBorrado(TURNO);

      const nombres = (await enLaCola()).map((job) => job.name).sort();
      expect(nombres).toEqual(['actualizar', 'borrar', 'crear', 'sincronizar']);
    });

    it('su lector tira si el job no trae turnoId, y nombra el job', () => {
      expect(() => datosDeBorrado({ barberiaId: BARBERIA })).toThrow(/borrar/);
      expect(datosDeBorrado({ turnoId: TURNO })).toEqual({ turnoId: TURNO });
    });
  });
});
