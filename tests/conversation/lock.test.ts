import 'dotenv/config';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { redis } from '../../src/db/redis';
import {
  TTL_LOCK_MILISEGUNDOS,
  conLock,
  liberarLock,
  tomarLock,
} from '../../src/conversation/lock';

/**
 * El lock por conversación (D9).
 *
 * Existe para el caso límite de los mensajes seguidos: el mismo cliente manda
 * tres mensajes en un segundo, el webhook encola tres jobs y sin lock tres
 * workers le arman tres respuestas encimadas. Dos clientes distintos, en cambio,
 * se tienen que atender en paralelo.
 *
 * Todo contra un Redis de verdad, como el historial: lo que hay que verificar es
 * que el `SET NX` sea atómico, que el `PX` quede puesto y que el script Lua no
 * borre el lock de otro, y eso lo contesta Redis. Un doble probaría el doble.
 */
let hayRedis = false;

/** Todas las claves de este archivo arrancan con esto, para borrarlas al final. */
const PREFIJO = 't25';
let contador = 0;

/** Una conversación distinta por test: así ninguno ve el lock de otro. */
function nuevaClave(): { barberiaId: string; telefono: string } {
  contador += 1;
  return { barberiaId: `${PREFIJO}-brb-${contador}`, telefono: '543415551234' };
}

/**
 * La clave de Redis se arma acá a mano y no se importa del módulo: así un cambio
 * en el formato de la clave rompe estos tests, que es lo que tiene que pasar.
 */
function claveDe({ barberiaId, telefono }: { barberiaId: string; telefono: string }): string {
  return `lock:${barberiaId}:${telefono}`;
}

const esperar = (ms: number): Promise<void> => new Promise((listo) => setTimeout(listo, ms));

beforeAll(async () => {
  try {
    await redis.ping();
    hayRedis = true;
  } catch {
    // Sin Redis: cada test se saltea solo.
  }
}, 20000);

afterEach(async () => {
  // Importa que vaya primero: un espía que sobreviva al test se lleva puestos a
  // todos los que vienen después.
  vi.restoreAllMocks();
  if (!hayRedis) return;
  const claves = await redis.keys(`lock:${PREFIJO}-*`);
  if (claves.length > 0) await redis.del(...claves);
});

afterAll(async () => {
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

describe('lock.ts', () => {
  describe('lo que la tarea pide', () => {
    pruebaConRedis('de diez tomas simultáneas gana una sola', async () => {
      const clave = nuevaClave();

      const resultados = await Promise.all(Array.from({ length: 10 }, () => tomarLock(clave)));

      const ganadores = resultados.filter((token) => token !== null);
      expect(ganadores).toHaveLength(1);
      // Y el que ganó es el que está en Redis, no otro.
      expect(await redis.get(claveDe(clave))).toBe(ganadores[0]);
    });

    pruebaConRedis('liberar con un token ajeno no borra el lock del otro', async () => {
      const clave = nuevaClave();
      const mio = await tomarLock(clave);

      const liberado = await liberarLock(clave, 'token-de-otro');

      expect(liberado).toBe(false);
      expect(await redis.get(claveDe(clave))).toBe(mio);
      // Y el dueño lo sigue pudiendo liberar.
      expect(await liberarLock(clave, mio as string)).toBe(true);
    });

    pruebaConRedis('vencido el TTL se puede volver a tomar', async () => {
      const clave = nuevaClave();
      const primero = await tomarLock(clave);
      expect(primero).not.toBeNull();

      // El vencimiento lo hace Redis igual que con los 30 s reales; lo único que
      // se acorta es la espera del test.
      await redis.pexpire(claveDe(clave), 40);
      expect(await tomarLock(clave)).toBeNull();
      await esperar(80);

      const segundo = await tomarLock(clave);
      expect(segundo).not.toBeNull();
      expect(segundo).not.toBe(primero);
    });
  });

  describe('tomar', () => {
    pruebaConRedis('el lock queda con el vencimiento puesto', async () => {
      const clave = nuevaClave();

      await tomarLock(clave);

      // En milisegundos: un lock sin vencimiento deja la conversación muda
      // hasta que alguien entre a Redis a mano, y uno con el TTL en segundos
      // vencería a los 30 ms.
      const pttl = await redis.pttl(claveDe(clave));
      expect(pttl).toBeGreaterThan(TTL_LOCK_MILISEGUNDOS - 1000);
      expect(pttl).toBeLessThanOrEqual(TTL_LOCK_MILISEGUNDOS);
    });

    it('el vencimiento es de 30 segundos, como dice el plan', () => {
      // Es el seguro ante la caída del worker: si el proceso se muere con el
      // lock tomado, la conversación se destraba sola en medio minuto. El número
      // está en el plan (D9), así que un cambio tiene que pasar por acá.
      expect(TTL_LOCK_MILISEGUNDOS).toBe(30_000);
    });

    pruebaConRedis('el token va en el valor y no en la clave', async () => {
      const clave = nuevaClave();

      const token = await tomarLock(clave);

      // Si el token estuviera en la clave, dos tomas serían dos claves
      // distintas y el lock no bloquearía nada.
      expect(await redis.get(claveDe(clave))).toBe(token);
    });

    pruebaConRedis('cada toma usa un token distinto', async () => {
      const clave = nuevaClave();
      const primero = await tomarLock(clave);
      await liberarLock(clave, primero as string);

      const segundo = await tomarLock(clave);

      // Con un token fijo, el worker que se quedó colgado liberaría el lock del
      // que lo reemplazó.
      expect(segundo).not.toBe(primero);
      expect(segundo).toEqual(expect.any(String));
    });

    pruebaConRedis('no es reentrante: tomarlo dos veces seguidas falla', async () => {
      const clave = nuevaClave();

      expect(await tomarLock(clave)).not.toBeNull();
      expect(await tomarLock(clave)).toBeNull();
    });

    pruebaConRedis('dos barberías con el mismo teléfono no se bloquean', async () => {
      // El mismo cliente le puede escribir a dos barberías, y una no tiene por
      // qué esperar a la otra.
      const telefono = '543415559999';
      const unaBarberia = { barberiaId: `${PREFIJO}-brb-a`, telefono };
      const otraBarberia = { barberiaId: `${PREFIJO}-brb-b`, telefono };

      expect(await tomarLock(unaBarberia)).not.toBeNull();
      expect(await tomarLock(otraBarberia)).not.toBeNull();
    });

    pruebaConRedis('dos clientes de la misma barbería no se bloquean', async () => {
      // Lo que D9 descarta: un lock global serializaría toda la barbería.
      const barberiaId = `${PREFIJO}-brb-compartida`;

      expect(await tomarLock({ barberiaId, telefono: '543415551111' })).not.toBeNull();
      expect(await tomarLock({ barberiaId, telefono: '543415552222' })).not.toBeNull();
    });

    pruebaConRedis('no vuelve a normalizar el teléfono', async () => {
      // La contracara de lo que hace el parser (T21): el número se normaliza una
      // sola vez, en el borde. Si este módulo normalizara de nuevo, un llamador
      // que pasa el número crudo andaría acá y fallaría más adelante.
      const barberiaId = `${PREFIJO}-brb-crudo`;

      expect(await tomarLock({ barberiaId, telefono: '5493415551234' })).not.toBeNull();
      expect(await tomarLock({ barberiaId, telefono: '543415551234' })).not.toBeNull();
    });
  });

  describe('liberar', () => {
    pruebaConRedis('el dueño lo libera y queda libre para otro', async () => {
      const clave = nuevaClave();
      const token = await tomarLock(clave);

      expect(await liberarLock(clave, token as string)).toBe(true);

      expect(await redis.exists(claveDe(clave))).toBe(0);
      expect(await tomarLock(clave)).not.toBeNull();
    });

    pruebaConRedis('liberar un lock que no existe no es un error', async () => {
      // Pasa cuando el ciclo tardó más que el TTL: el lock venció solo y no hay
      // nada que borrar. Quien llama se tiene que enterar, no reventar.
      expect(await liberarLock(nuevaClave(), 'cualquiera')).toBe(false);
    });

    pruebaConRedis('un lock vencido y tomado por otro no se lo borra al nuevo', async () => {
      // El caso que obliga al Lua: un `GET` y un `DEL` sueltos dejan una ventana
      // entre los dos donde el lock puede cambiar de dueño, y el que venía
      // tarde le borra el lock al que está trabajando.
      const clave = nuevaClave();
      const viejo = await tomarLock(clave);
      await redis.pexpire(claveDe(clave), 40);
      await esperar(80);
      const nuevo = await tomarLock(clave);

      expect(await liberarLock(clave, viejo as string)).toBe(false);

      expect(await redis.get(claveDe(clave))).toBe(nuevo);
    });

    pruebaConRedis('liberar dos veces con el mismo token no toca al que sigue', async () => {
      const clave = nuevaClave();
      const primero = await tomarLock(clave);
      await liberarLock(clave, primero as string);
      const segundo = await tomarLock(clave);

      expect(await liberarLock(clave, primero as string)).toBe(false);

      expect(await redis.get(claveDe(clave))).toBe(segundo);
    });
  });

  describe('conLock', () => {
    pruebaConRedis('corre la función, devuelve lo que devolvió y libera', async () => {
      const clave = nuevaClave();

      const resultado = await conLock(clave, async () => 'listo');

      expect(resultado).toEqual({ tomado: true, resultado: 'listo' });
      expect(await redis.exists(claveDe(clave))).toBe(0);
    });

    pruebaConRedis('mientras la función corre, el lock está tomado', async () => {
      const clave = nuevaClave();
      let tomadoAdentro: string | null = 'no se probó';

      await conLock(clave, async () => {
        tomadoAdentro = await tomarLock(clave);
      });

      expect(tomadoAdentro).toBeNull();
    });

    pruebaConRedis('si la función tira, libera igual y la excepción sale', async () => {
      // Sin el `finally`, un ciclo que falla deja la conversación muda 30 s.
      const clave = nuevaClave();

      await expect(
        conLock(clave, async () => {
          throw new Error('se cayó el ciclo');
        }),
      ).rejects.toThrow('se cayó el ciclo');

      expect(await redis.exists(claveDe(clave))).toBe(0);
    });

    pruebaConRedis('con el lock tomado por otro no corre la función', async () => {
      const clave = nuevaClave();
      const otro = await tomarLock(clave);
      let corrio = false;

      const resultado = await conLock(clave, async () => {
        corrio = true;
      });

      expect(resultado).toEqual({ tomado: false });
      expect(corrio).toBe(false);
      // Y no le liberó el lock al que lo tenía.
      expect(await redis.get(claveDe(clave))).toBe(otro);
    });

    pruebaConRedis('una liberación que falla no se lleva puesto el resultado', async () => {
      // El trabajo ya se hizo: si acá se tirara, el job se reintentaría y el
      // cliente recibiría dos respuestas. El lock vence solo en 30 s.
      const clave = nuevaClave();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(redis, 'eval').mockRejectedValue(new Error('se cortó Redis'));

      const resultado = await conLock(clave, async () => 'listo');

      expect(resultado).toEqual({ tomado: true, resultado: 'listo' });
      expect(warn).toHaveBeenCalledOnce();
    });

    pruebaConRedis('una liberación que falla no tapa la excepción de la función', async () => {
      const clave = nuevaClave();
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(redis, 'eval').mockRejectedValue(new Error('se cortó Redis'));

      await expect(
        conLock(clave, async () => {
          throw new Error('se cayó el ciclo');
        }),
      ).rejects.toThrow('se cayó el ciclo');
    });
  });
});
