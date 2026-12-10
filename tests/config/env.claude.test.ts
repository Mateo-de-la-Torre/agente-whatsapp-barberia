import { describe, expect, it } from 'vitest';
import { MODELO_POR_OMISION, TIMEOUT_MILISEGUNDOS } from '../../src/agent/claude.client';
import {
  campoAnthropicModelJuez,
  campoDelCache,
  campoTimeoutDeLaRedaccion,
  leerEnvClaude,
  MODELO_DEL_JUEZ_POR_OMISION,
  TIMEOUT_DE_LA_REDACCION_POR_OMISION,
} from '../../src/config/env.claude';

/**
 * El modelo del juez (R1, spec 007 D12).
 *
 * Lo que de verdad protege este archivo es la última aserción del primer
 * bloque: que el juez **no** sea el mismo modelo que redacta. Si lo fuera, el
 * mismo modelo que escribió el mensaje decidiría si suena natural, y el número
 * que RF-6 existe para producir no mediría nada. Es el patrón de C24 —se
 * verifica, no se promete—: el día que alguien iguale los dos valores por
 * comodidad, se entera acá.
 */

const CLAVE = 'sk-ant-falsa-para-el-test';

function conEntorno<T>(vars: Record<string, string | undefined>, fn: () => T): T {
  const antes = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));

  try {
    for (const [k, v] of Object.entries(vars)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    return fn();
  } finally {
    for (const [k, v] of Object.entries(antes)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

describe('MODELO_DEL_JUEZ_POR_OMISION', () => {
  it('es claude-sonnet-5-5 (D12)', () => {
    expect(MODELO_DEL_JUEZ_POR_OMISION).toBe('claude-sonnet-5-5');
  });

  it('no es el modelo que redacta: el juez no se puede juzgar a sí mismo', () => {
    expect(MODELO_DEL_JUEZ_POR_OMISION).not.toBe(MODELO_POR_OMISION);
  });
});

describe('campoAnthropicModelJuez', () => {
  it('usa el valor por omisión cuando no está puesta', () => {
    const resultado = campoAnthropicModelJuez.safeParse(undefined);

    expect(resultado.success).toBe(true);
    expect(resultado.data).toBe(MODELO_DEL_JUEZ_POR_OMISION);
  });

  it('trata la variable vacía como no puesta', () => {
    // El renglón `ANTHROPIC_MODEL_JUEZ=` que queda al copiar el .env.example no
    // puede cortar el arranque: dice "usá el de siempre", no "no hay modelo".
    const resultado = campoAnthropicModelJuez.safeParse('');

    expect(resultado.success).toBe(true);
    expect(resultado.data).toBe(MODELO_DEL_JUEZ_POR_OMISION);
  });

  it('respeta el modelo que se le ponga', () => {
    const resultado = campoAnthropicModelJuez.safeParse('claude-opus-5-5');

    expect(resultado.success).toBe(true);
    expect(resultado.data).toBe('claude-opus-5-5');
  });
});

/**
 * El presupuesto de tiempo de la segunda vuelta (R18, spec 007 RF-7.2).
 *
 * **La aserción que importa es la primera**, y es la que RF-7.2 pide: el techo
 * de la segunda vuelta tiene que ser **estrictamente menor** que el de la
 * primera. No alcanza con escribirlo en un comentario, porque es una variable
 * de entorno: alguien le puede poner cualquier número a mano, en un `.env` que
 * nadie revisa. Por eso el que lo sostiene es el **esquema**, y por eso hay
 * tests de que un valor que no cumple la relación **no arranca**.
 */
describe('el presupuesto de la segunda vuelta (RF-7.2)', () => {
  it('es estrictamente menor que el techo de la primera vuelta', () => {
    expect(TIMEOUT_DE_LA_REDACCION_POR_OMISION).toBeLessThan(TIMEOUT_MILISEGUNDOS);
  });

  it('son 3 segundos, y el de la primera vuelta sigue en 8', () => {
    expect(TIMEOUT_DE_LA_REDACCION_POR_OMISION).toBe(3_000);
    expect(TIMEOUT_MILISEGUNDOS).toBe(8_000);
  });
});

describe('campoTimeoutDeLaRedaccion', () => {
  it('usa el valor por omisión cuando no está puesta', () => {
    const resultado = campoTimeoutDeLaRedaccion.safeParse(undefined);

    expect(resultado.success).toBe(true);
    expect(resultado.data).toBe(TIMEOUT_DE_LA_REDACCION_POR_OMISION);
  });

  it('trata la variable vacía como no puesta', () => {
    const resultado = campoTimeoutDeLaRedaccion.safeParse('');

    expect(resultado.success).toBe(true);
    expect(resultado.data).toBe(TIMEOUT_DE_LA_REDACCION_POR_OMISION);
  });

  it('respeta el número que se le ponga, que llega como cadena', () => {
    const resultado = campoTimeoutDeLaRedaccion.safeParse('1500');

    expect(resultado.success).toBe(true);
    expect(resultado.data).toBe(1500);
  });

  // Acá está el candado de RF-7.2: la relación entre los dos presupuestos la
  // sostiene el esquema y no la buena memoria del que escribe el `.env`.
  it.each([
    ['el techo de la primera vuelta', String(TIMEOUT_MILISEGUNDOS)],
    ['más que la primera vuelta', '9000'],
    ['los 10 segundos de RNF-1 enteros', '10000'],
  ])('no arranca con %s', (_caso, valor) => {
    const resultado = campoTimeoutDeLaRedaccion.safeParse(valor);

    expect(resultado.success).toBe(false);
  });

  it.each([
    ['cero', '0'],
    ['un negativo', '-1'],
    ['algo que no es un número', 'tres segundos'],
    ['un decimal, porque son milisegundos', '2500.5'],
  ])('tampoco arranca con %s', (_caso, valor) => {
    const resultado = campoTimeoutDeLaRedaccion.safeParse(valor);

    expect(resultado.success).toBe(false);
  });

  it('el mensaje de error nombra la relación que no se cumple', () => {
    const resultado = campoTimeoutDeLaRedaccion.safeParse('9000');

    expect(resultado.success).toBe(false);
    expect(JSON.stringify(resultado.error?.issues)).toMatch(/primera vuelta/);
  });
});

describe('leerEnvClaude', () => {
  it('devuelve el modelo del juez por omisión sin que haya que configurar nada', () => {
    const env = conEntorno(
      {
        ANTHROPIC_API_KEY: CLAVE,
        ANTHROPIC_MODEL: undefined,
        ANTHROPIC_MODEL_JUEZ: undefined,
        TIMEOUT_REDACCION_MILISEGUNDOS: undefined,
      },
      () => leerEnvClaude(),
    );

    expect(env).toEqual({
      apiKey: CLAVE,
      modelo: MODELO_POR_OMISION,
      modeloJuez: MODELO_DEL_JUEZ_POR_OMISION,
      timeoutRedaccionMs: TIMEOUT_DE_LA_REDACCION_POR_OMISION,
      cache: true,
    });
  });

  it('deja bajar el presupuesto de la segunda vuelta sin tocar código', () => {
    const env = conEntorno(
      { ANTHROPIC_API_KEY: CLAVE, TIMEOUT_REDACCION_MILISEGUNDOS: '1200' },
      () => leerEnvClaude(),
    );

    expect(env.timeoutRedaccionMs).toBe(1200);
  });

  it('y no deja subirlo por encima de la primera vuelta', () => {
    const error = conEntorno(
      { ANTHROPIC_API_KEY: CLAVE, TIMEOUT_REDACCION_MILISEGUNDOS: '12000' },
      () => {
        try {
          leerEnvClaude();
          return null;
        } catch (e) {
          return e as Error;
        }
      },
    );

    expect(error).not.toBeNull();
    expect(error?.message).toContain('TIMEOUT_REDACCION_MILISEGUNDOS');
  });

  it('deja cambiar el modelo del juez sin tocar el que redacta', () => {
    const env = conEntorno(
      { ANTHROPIC_API_KEY: CLAVE, ANTHROPIC_MODEL: undefined, ANTHROPIC_MODEL_JUEZ: 'otro-modelo' },
      () => leerEnvClaude(),
    );

    expect(env.modeloJuez).toBe('otro-modelo');
    expect(env.modelo).toBe(MODELO_POR_OMISION);
  });

  it('sigue cortando el arranque cuando falta la clave, y el juez no lo tapa', () => {
    const error = conEntorno(
      { ANTHROPIC_API_KEY: undefined, ANTHROPIC_MODEL_JUEZ: undefined },
      () => {
        try {
          leerEnvClaude();
          return null;
        } catch (e) {
          return e as Error;
        }
      },
    );

    expect(error).not.toBeNull();
    expect(error?.message).toContain('ANTHROPIC_API_KEY');
    expect(error?.message).toContain('.env.example');
  });
});

/**
 * El interruptor del caché de prompt (R25, RNF-4).
 *
 * Existe por la misma razón que el modelo del juez es configurable: para poder
 * **medir** sin tocar código. Las dos corridas que RNF-4 pide —con y sin
 * `cache_control`— son el mismo comando con esta variable cambiada, que es la
 * única forma de que sean comparables.
 */
describe('campoDelCache', () => {
  it('por omisión el caché está puesto', () => {
    expect(campoDelCache.parse(undefined)).toBe(true);
  });

  it('la variable vacía cuenta como no puesta, como los demás campos', () => {
    expect(campoDelCache.parse('')).toBe(true);
  });

  it('se apaga con un 0 y se prende con un 1', () => {
    expect(campoDelCache.parse('0')).toBe(false);
    expect(campoDelCache.parse('1')).toBe(true);
  });

  it('y cualquier otra cosa corta el arranque en vez de adivinar', () => {
    // Un `ANTHROPIC_CACHE=false` que se interpretara como `true` haría que la
    // corrida sin caché midiera con caché, y las dos corridas de RNF-4
    // quedarían idénticas sin que nadie se entere.
    const resultado = campoDelCache.safeParse('false');

    expect(resultado.success).toBe(false);
    expect(JSON.stringify(resultado.error?.issues)).toMatch(/0|1/);
  });
});

describe('leerEnvClaude y el caché', () => {
  it('lo deja apagar sin tocar código, que es lo que hace la medición posible', () => {
    const env = conEntorno({ ANTHROPIC_API_KEY: CLAVE, ANTHROPIC_CACHE: '0' }, () =>
      leerEnvClaude(),
    );

    expect(env.cache).toBe(false);
  });
});
