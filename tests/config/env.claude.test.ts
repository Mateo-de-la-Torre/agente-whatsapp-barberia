import { describe, expect, it } from 'vitest';
import { MODELO_POR_OMISION } from '../../src/agent/claude.client';
import {
  MODELO_DEL_JUEZ_POR_OMISION,
  campoAnthropicModelJuez,
  leerEnvClaude,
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

describe('leerEnvClaude', () => {
  it('devuelve el modelo del juez por omisión sin que haya que configurar nada', () => {
    const env = conEntorno(
      { ANTHROPIC_API_KEY: CLAVE, ANTHROPIC_MODEL: undefined, ANTHROPIC_MODEL_JUEZ: undefined },
      () => leerEnvClaude(),
    );

    expect(env).toEqual({
      apiKey: CLAVE,
      modelo: MODELO_POR_OMISION,
      modeloJuez: MODELO_DEL_JUEZ_POR_OMISION,
    });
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
