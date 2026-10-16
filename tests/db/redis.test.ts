import 'dotenv/config';
import { Queue, Worker } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { campoRedisUrl, envRedis } from '../../src/config/env.redis';
import { conexionParaCola, redis } from '../../src/db/redis';

/**
 * Las conexiones a Redis (D13, D14). El módulo es solo conexión: no hay lógica
 * que probar, así que lo que se verifica son dos cosas distintas.
 *
 * Una, las opciones. Elegir mal una opción de conexión no falla al abrirla:
 * falla meses después, con el worker colgado o el lock reintentando mientras un
 * cliente espera respuesta. Son justamente las que BullMQ y el lock necesitan
 * distintas, y por eso hay dos formas de conexión y no una.
 *
 * Dos, contra un Redis de verdad: que se escriba y se lea una clave (el "hecho
 * cuando" de T18) y que BullMQ acepte la conexión de la fábrica y procese un
 * job con ella. Un doble de Redis probaría el doble.
 */
let hayRedis = false;

const PREFIJO = 'test-redis-';
const CLAVE = `${PREFIJO}${Date.now()}`;
/** El nombre de una cola de BullMQ no puede llevar `:`. */
const COLA = `${PREFIJO}cola`;

beforeAll(async () => {
  try {
    await redis.ping();
    hayRedis = true;
  } catch {
    // Sin Redis: cada test que lo necesita se saltea solo.
  }
}, 20000);

afterAll(async () => {
  if (hayRedis) await redis.del(CLAVE);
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

describe('redis.ts', () => {
  describe('las opciones de cada conexión', () => {
    it('la compartida no abre un socket al importar el módulo', () => {
      // Perezosa a propósito: `src/db/` lo importa cualquiera, y una conexión
      // abierta al importar deja el proceso vivo sin que nadie la haya pedido.
      expect(redis.options.lazyConnect).toBe(true);
    });

    it('la compartida corta un comando que no llega, en vez de reintentar para siempre', () => {
      // El lock y el historial están en el camino de la respuesta al cliente
      // (RNF-1): si un comando se queda reintentando, el ciclo se cuelga. Mejor
      // que falle y se responda mal a que nadie reciba nada.
      const reintentos = redis.options.maxRetriesPerRequest;
      expect(typeof reintentos).toBe('number');
      expect(reintentos).toBeGreaterThanOrEqual(1);
      expect(reintentos).toBeLessThanOrEqual(3);
    });

    it('la de la cola pone maxRetriesPerRequest en null', () => {
      const conexion = conexionParaCola();
      expect(conexion.options.maxRetriesPerRequest).toBeNull();
      conexion.disconnect();
    });

    it('la de la cola también es perezosa: la conecta BullMQ', () => {
      const conexion = conexionParaCola();
      expect(conexion.options.lazyConnect).toBe(true);
      conexion.disconnect();
    });

    it('la fábrica devuelve una conexión nueva cada vez, y nunca la compartida', () => {
      // No es un segundo singleton: cada worker pide la suya, porque el worker
      // se queda parado esperando trabajo y lo que comparta ese socket espera
      // detrás.
      const una = conexionParaCola();
      const otra = conexionParaCola();
      expect(una).not.toBe(otra);
      expect(una).not.toBe(redis);
      una.disconnect();
      otra.disconnect();
    });

    it('las dos apuntan al servidor de REDIS_URL', () => {
      const url = new URL(envRedis.url);
      const conexion = conexionParaCola();
      expect(redis.options.host).toBe(url.hostname);
      expect(redis.options.port).toBe(Number(url.port));
      expect(conexion.options.host).toBe(redis.options.host);
      expect(conexion.options.port).toBe(redis.options.port);
      conexion.disconnect();
    });

    it('ninguna usa keyPrefix', () => {
      // BullMQ rechaza una conexión con keyPrefix, y además las claves las
      // nombra quien las escribe: el prefijo no es decisión de la conexión.
      const conexion = conexionParaCola();
      expect(redis.options.keyPrefix).toBeFalsy();
      expect(conexion.options.keyPrefix).toBeFalsy();
      conexion.disconnect();
    });

    it('la espera entre reintentos de conexión está acotada', () => {
      // La estrategia es la de ioredis: reintenta siempre, con la espera
      // acotada en 2 s. El test no prueba código nuestro, prueba una propiedad
      // de la que dependemos —que el proceso se recupere solo sin quedarse
      // esperando minutos— para que nadie la reemplace por una sin techo.
      const estrategia = redis.options.retryStrategy;
      expect(typeof estrategia).toBe('function');
      for (const intento of [1, 2, 5, 20, 100]) {
        const espera = estrategia?.(intento);
        expect(typeof espera).toBe('number');
        expect(espera as number).toBeGreaterThan(0);
        expect(espera as number).toBeLessThanOrEqual(2000);
      }
    });

    it('abrir la conexión tampoco espera para siempre', () => {
      const timeout = redis.options.connectTimeout;
      expect(typeof timeout).toBe('number');
      expect(timeout as number).toBeLessThanOrEqual(5000);
    });

    it('BullMQ no acepta la conexión compartida para un worker', () => {
      // Esta es la razón de que la fábrica exista, y no una preferencia: el
      // worker duplica la conexión que recibe para el comando bloqueante y
      // hereda sus opciones, así que con un contador de reintentos el
      // constructor tira directamente.
      expect(
        () => new Worker(COLA, async () => undefined, { connection: redis, autorun: false }),
      ).toThrow(/maxRetriesPerRequest/);
    });
  });

  describe('la variable REDIS_URL', () => {
    it('sin configurar, apunta al Redis local de docker compose', () => {
      const url = new URL(campoRedisUrl.parse(undefined));
      expect(url.protocol).toBe('redis:');
      expect(['localhost', '127.0.0.1']).toContain(url.hostname);
      // El puerto que publica docker-compose.yml. Si el valor por omisión
      // apuntara a otra parte, levantar el compose no alcanzaría para que
      // arranque nada.
      expect(url.port).toBe('6379');
    });

    it('vacía no es un valor válido', () => {
      // Es el bug que motivó D15: una variable vacía que pasa como buena deja
      // el proceso levantado conectándose a cualquier cosa.
      expect(campoRedisUrl.safeParse('').success).toBe(false);
    });
  });

  describe('contra Redis', () => {
    pruebaConRedis('escribe y lee una clave', async () => {
      await redis.set(CLAVE, 'un valor cualquiera', 'EX', 60);
      expect(await redis.get(CLAVE)).toBe('un valor cualquiera');
      expect(await redis.ttl(CLAVE)).toBeGreaterThan(0);
    });

    pruebaConRedis('el primer comando la abre: nadie llama a connect() a mano', async () => {
      await redis.set(CLAVE, 'abierta sin pedirlo', 'EX', 60);
      expect(redis.status).toBe('ready');
    });

    pruebaConRedis('la conexión de la cola ve las mismas claves que la compartida', async () => {
      // Lo que D13 llama compartir: son dos conexiones distintas contra el
      // mismo Redis, no dos Redis.
      const conexion = conexionParaCola();
      await redis.set(CLAVE, 'escrito por la compartida', 'EX', 60);
      expect(await conexion.get(CLAVE)).toBe('escrito por la compartida');
      await conexion.quit();
    });

    pruebaConRedis(
      'un worker de BullMQ arranca con una conexión de la fábrica y procesa un job',
      async () => {
        const deLaCola = conexionParaCola();
        const delWorker = conexionParaCola();
        const cola = new Queue(COLA, { connection: deLaCola });

        let recibido: unknown;
        const worker = new Worker(
          COLA,
          async (job) => {
            recibido = job.data;
          },
          { connection: delWorker },
        );
        const procesado = new Promise<void>((resolver, rechazar) => {
          worker.on('completed', () => resolver());
          worker.on('failed', (_job, error) => rechazar(error));
        });

        await cola.add('prueba', { que: 'un recordatorio' });
        await procesado;
        expect(recibido).toEqual({ que: 'un recordatorio' });

        await worker.close();
        await cola.obliterate({ force: true });
        await cola.close();
        await deLaCola.quit();
        await delWorker.quit();
      },
      30000,
    );
  });
});
