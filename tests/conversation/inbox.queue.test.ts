import 'dotenv/config';
import { Worker, type JobsOptions } from 'bullmq';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { conexionParaCola, redis } from '../../src/db/redis';
import {
  NOMBRE_COLA_BANDEJA,
  NOMBRE_JOB_CICLO,
  cerrarColaBandeja,
  colaBandeja,
  encolar,
} from '../../src/conversation/inbox.queue';

/**
 * La cola de la bandeja de entrada (D13).
 *
 * Es lo único que el webhook usa de BullMQ: encola un job por mensaje con la
 * conversación a la que pertenece, y el worker de T30 toma el lock, junta lo
 * pendiente y corre un solo ciclo. El 200 a Meta sale antes (RNF-1), así que
 * esto es lo que hace que el mensaje no se pierda entre que se contesta y que se
 * procesa.
 *
 * Contra un Redis de verdad y con un `Worker` de verdad: lo que hay que
 * verificar es que el job quede escrito con una forma que BullMQ sepa consumir,
 * y eso lo contesta BullMQ. Un doble probaría el doble.
 */
let hayRedis = false;

const CLAVE = { barberiaId: 't26-brb', telefono: '543415551234' };

/**
 * Las claves se arman acá a mano y no se importan: así un cambio del nombre de
 * la cola o del prefijo de BullMQ rompe estos tests, que es lo que tiene que
 * pasar —el worker de T30 y cualquier panel miran estas claves—.
 */
const CLAVE_DEMORADOS = `bull:bandeja:delayed`;
const claveJob = (id: string): string => `bull:bandeja:${id}`;

interface JobCrudo {
  name: string;
  data: Record<string, unknown>;
  opts: JobsOptions;
}

/**
 * Los jobs que están esperando, tal como quedaron escritos en Redis.
 *
 * Se leen de **`delayed` y no de `wait`**: desde T52c cada job sale con el
 * `delay` que junta los mensajes seguidos, así que BullMQ lo parquea en el
 * conjunto de los demorados y lo pasa a `wait` recién cuando le toca. Que este
 * helper haya tenido que cambiar es justo lo que las claves a mano venían a
 * avisar.
 */
async function enLaCola(): Promise<JobCrudo[]> {
  const ids = await redis.zrange(CLAVE_DEMORADOS, 0, -1);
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
  await colaBandeja().obliterate({ force: true });
});

afterAll(async () => {
  await cerrarColaBandeja();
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

describe('inbox.queue.ts', () => {
  describe('lo que la tarea pide', () => {
    pruebaConRedis('el job queda visible en Redis', async () => {
      await encolar(CLAVE);

      const [job, ...resto] = await enLaCola();
      expect(resto).toEqual([]);
      // El nombre va literal y no contra la constante: es lo que ve el worker
      // de T30 y cualquier panel de BullMQ, así que cambiarlo tiene que doler.
      expect(job.name).toBe('ciclo');
      expect(NOMBRE_JOB_CICLO).toBe('ciclo');
      expect(job.data).toEqual({ barberiaId: 't26-brb', telefono: '543415551234' });
    });

    pruebaConRedis(
      'un worker de verdad lo recibe con la conversación adentro',
      async () => {
        // Lo que ningún test de claves de Redis puede asegurar: que lo escrito
        // tenga la forma que BullMQ sabe consumir.
        const conexion = conexionParaCola();
        let recibido: unknown;
        const worker = new Worker(
          NOMBRE_COLA_BANDEJA,
          async (job) => {
            recibido = job.data;
          },
          { connection: conexion },
        );
        const procesado = new Promise<void>((resolver, rechazar) => {
          worker.on('completed', () => resolver());
          worker.on('failed', (_job, error) => rechazar(error));
        });

        await encolar(CLAVE);
        await procesado;

        expect(recibido).toEqual(CLAVE);
        await worker.close();
        await conexion.quit();
        // Arriba de la ventana de T52c: el job se despierta diez segundos
        // después de encolarlo —medido, 10,16 s—, así que los 5 s por omisión de
        // vitest no alcanzan. Si este se cae por tiempo con el resto en verde,
        // lo más probable es que esté prendido `npm run dev`: su worker de
        // bandeja se lleva el job antes que el de acá.
      },
      20_000,
    );
  });

  describe('qué viaja en el job', () => {
    pruebaConRedis('la conversación y nada más', async () => {
      await encolar(CLAVE);

      const [job] = await enLaCola();
      // Ni el texto del mensaje ni el id de Meta: el job dice *de quién* hay
      // algo nuevo, y el contenido lo lee el worker del historial. Un job es
      // una copia más de datos del cliente dando vueltas en Redis (RNF-6), y
      // además el que se procesa junta todos los mensajes pendientes, no uno.
      expect(Object.keys(job.data).sort()).toEqual(['barberiaId', 'telefono']);
    });

    pruebaConRedis('el teléfono va tal como llega, sin normalizar de nuevo', async () => {
      // La contracara de T21: el número se normaliza una sola vez, en el borde.
      await encolar({ barberiaId: 't26-brb', telefono: '5493415551234' });

      const [job] = await enLaCola();
      expect(job.data['telefono']).toBe('5493415551234');
    });

    pruebaConRedis('dos mensajes de la misma conversación son dos jobs', async () => {
      // A propósito: no se colapsan con un `jobId` por conversación. Si el
      // segundo mensaje llegara mientras el primer job está activo, BullMQ lo
      // descartaría por repetido y ese mensaje no se procesaría nunca. Dos jobs
      // y uno que no encuentra nada que hacer es el precio correcto.
      await encolar(CLAVE);
      await encolar(CLAVE);

      expect(await enLaCola()).toHaveLength(2);
    });

    pruebaConRedis('dos conversaciones son dos jobs distintos', async () => {
      await encolar(CLAVE);
      await encolar({ barberiaId: 't26-brb', telefono: '543415559999' });

      const jobs = await enLaCola();
      // Ordenados, porque el orden de la lista de espera es cosa de BullMQ
      // —mete los nuevos por el otro extremo— y no algo que prometamos.
      expect(jobs.map((job) => job.data['telefono']).sort()).toEqual([
        '543415551234',
        '543415559999',
      ]);
    });
  });

  describe('las opciones del job', () => {
    pruebaConRedis('reintenta con espera creciente', async () => {
      await encolar(CLAVE);

      const [job] = await enLaCola();
      // El motivo no es un Redis caído: es el lock. Si otro worker está
      // atendiendo esta misma conversación, este job tiene que volver a
      // intentar más tarde (plan, mensajes seguidos). Sin reintentos, el
      // mensaje se perdería; sin espera creciente, los intentos se gastan en
      // los primeros milisegundos.
      expect(job.opts.attempts).toBe(5);
      expect(job.opts.backoff).toEqual({ type: 'exponential', delay: 500 });
    });

    pruebaConRedis('espera diez segundos antes de atender, para juntar lo seguido', async () => {
      await encolar(CLAVE);

      const [job] = await enLaCola();
      // La ventana de T52c. Sin esto el job arranca de inmediato y el lote es
      // "lo que había cuando empecé": el cliente escribe dos cosas y recibe
      // respuesta a la primera. El reinicio sale de que haya un job por
      // mensaje, cada uno con su propia espera. El número va a mano a propósito:
      // es el que hay que venir a cambiar acá si alguien mueve la constante.
      expect(job.opts.delay).toBe(10000);
    });

    pruebaConRedis('los jobs terminados no se acumulan para siempre', async () => {
      await encolar(CLAVE);

      const [job] = await enLaCola();
      // Cada job guardado es el teléfono de un cliente en Redis (RNF-6), y una
      // cola que nunca se purga es una base de datos que nadie mira.
      expect(job.opts.removeOnComplete).toEqual({ age: 3600, count: 1000 });
      // Los que fallaron duran más, porque son los que se van a ir a mirar,
      // pero no más que la conversación de la que hablan: 48 h, las de D5b.
      expect(job.opts.removeOnFail).toEqual({ age: 48 * 60 * 60, count: 1000 });
    });
  });

  describe('la cola', () => {
    pruebaConRedis('es una sola para todo el proceso', async () => {
      // Una cola por llamada sería una conexión a Redis por mensaje.
      expect(colaBandeja()).toBe(colaBandeja());
    });

    pruebaConRedis('cerrarla la libera, y se puede volver a encolar después', async () => {
      // Lo necesita cualquier apagado prolijo y lo necesitan los tests: una
      // cola abierta deja el proceso vivo.
      const antes = colaBandeja();
      await encolar(CLAVE);
      const conLaCola = await conectados();

      await cerrarColaBandeja();

      // La conexión se cierra también. `close()` de BullMQ **no** cierra la que
      // recibió, porque no es suya: medido, deja el socket abierto y Redis lo
      // sigue contando. Se mira contra Redis y no el `status` de ioredis, que
      // pasa a `end` recién cuando el socket cierra de verdad.
      await vi.waitFor(async () => expect(await conectados()).toBe(conLaCola - 1));
      expect(colaBandeja()).not.toBe(antes);
      await encolar(CLAVE);
      expect(await enLaCola()).toHaveLength(2);
    });

    it('cerrar una cola que nunca se abrió no es un error', async () => {
      // Pasa en cualquier apagado que no haya recibido un solo mensaje. El
      // primer cierre es para que no quede abierta de un test anterior; el que
      // importa es el segundo, sobre una cola que no existe.
      await cerrarColaBandeja();

      await expect(cerrarColaBandeja()).resolves.toBeUndefined();
    });

    it('el nombre no lleva dos puntos', () => {
      // BullMQ los usa para armar sus propias claves y rechaza el nombre.
      expect(NOMBRE_COLA_BANDEJA).toBe('bandeja');
      expect(NOMBRE_COLA_BANDEJA).not.toContain(':');
    });
  });
});
