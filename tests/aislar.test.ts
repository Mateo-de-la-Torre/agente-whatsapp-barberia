import { describe, expect, it } from 'vitest';
import { campoRedisUrl, envRedis } from '../src/config/env.redis';
import {
  INDICE_REDIS,
  REDIS_POR_OMISION,
  SUFIJO_BASE,
  baseDeTest,
  redisDeTest,
  sinCredenciales,
} from './aislar';
import { aislar } from './entorno';

/**
 * El aislamiento de la suite (T52s). Dos mitades:
 *
 * - las funciones puras, que son las que deciden contra qué base y contra qué
 *   índice de Redis corre todo;
 * - **el canario**, que es el único test que se entera si alguien saca el
 *   `setupFiles` de `vitest.config.mts`. Sin él, el aislamiento se puede
 *   desarmar sin que se ponga nada en rojo, que es exactamente como se llegó al
 *   problema que esta tarea arregla.
 */

const PRODUCCION = 'postgresql://usuario:secreto@localhost:5432/barberia?schema=public';

describe('la base de test se deriva de la de producción', () => {
  it('le pone el sufijo al nombre y no toca nada más', () => {
    expect(baseDeTest(PRODUCCION)).toBe(
      'postgresql://usuario:secreto@localhost:5432/barberia_test?schema=public',
    );
  });

  it('es idempotente: una URL que ya apunta a la base de test se deja como está', () => {
    const yaEsDeTest = baseDeTest(PRODUCCION);
    expect(baseDeTest(yaEsDeTest)).toBe(yaEsDeTest);
  });

  it('tira si la URL no nombra ninguna base, en vez de inventar uno', () => {
    expect(() => baseDeTest('postgresql://usuario:secreto@localhost:5432')).toThrow(
      /no nombra ninguna base/,
    );
  });

  it('tira si la URL no se puede leer', () => {
    expect(() => baseDeTest('esto no es una url')).toThrow(/DATABASE_URL/);
  });

  it('nunca pone la contraseña en el mensaje de error', () => {
    // Un mensaje de error se lee en consolas, en CI y en capturas de pantalla.
    let mensaje = '';
    try {
      baseDeTest('postgresql://usuario:secreto@localhost:5432');
    } catch (error) {
      mensaje = error instanceof Error ? error.message : String(error);
    }

    expect(mensaje).toContain('no nombra ninguna base');
    expect(mensaje).not.toContain('secreto');
  });
});

describe('el Redis de test es otro índice del mismo servidor', () => {
  it('le pone el índice a una URL que no tiene ninguno', () => {
    expect(redisDeTest('redis://localhost:6379')).toBe(`redis://localhost:6379/${INDICE_REDIS}`);
  });

  it('le cambia el índice al que apunta al del piloto', () => {
    expect(redisDeTest('redis://localhost:6379/0')).toBe(`redis://localhost:6379/${INDICE_REDIS}`);
  });

  it('conserva la contraseña y el host', () => {
    expect(redisDeTest('redis://:clave@127.0.0.1:6380')).toBe(
      `redis://:clave@127.0.0.1:6380/${INDICE_REDIS}`,
    );
  });
});

describe('sinCredenciales', () => {
  it('saca usuario y contraseña', () => {
    expect(sinCredenciales(PRODUCCION)).toBe('postgresql://localhost:5432/barberia?schema=public');
  });

  it('no explota con algo que no es una URL', () => {
    expect(sinCredenciales('cualquier cosa')).toContain('no se pudo leer');
  });
});

describe('el canario del aislamiento', () => {
  it('la suite está corriendo contra la base de test, no contra la del piloto', () => {
    const url = process.env.DATABASE_URL;
    if (url === undefined || url === '') {
      // Sin DATABASE_URL no hay base contra la que correr, y los veinte
      // archivos que la necesitan ya se saltean solos. No hay nada que afirmar.
      return;
    }

    expect(new URL(url).pathname.endsWith(SUFIJO_BASE)).toBe(true);
  });

  it('la suite está corriendo contra el índice de test de Redis', () => {
    // `envRedis` congela la URL al importarse, así que esto prueba lo que de
    // verdad van a usar los ocho archivos que hablan con Redis.
    expect(new URL(envRedis.url).pathname).toBe(`/${INDICE_REDIS}`);
  });

  it('aislar() es idempotente: vitest lo corre una vez por archivo de test', () => {
    const antes = { base: process.env.DATABASE_URL, redis: process.env.REDIS_URL };
    aislar();
    expect({ base: process.env.DATABASE_URL, redis: process.env.REDIS_URL }).toEqual(antes);
  });

  it('el valor por omisión duplicado sigue coincidiendo con el de env.redis.ts', () => {
    // `tests/aislar.ts` no puede importar el campo de zod sin congelar la URL
    // vieja, así que repite el valor. Esto es lo que impide que se separen.
    expect(campoRedisUrl.parse(undefined)).toBe(REDIS_POR_OMISION);
  });
});
