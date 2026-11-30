import { describe, expect, it } from 'vitest';
import {
  campoServiceAccountEmail,
  campoServiceAccountPrivateKey,
  leerEnvGoogle,
} from '../../src/config/env.google';

const CUERPO = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQCfalsa';
const CLAVE_ESCAPADA = `-----BEGIN PRIVATE KEY-----\\n${CUERPO}\\n-----END PRIVATE KEY-----\\n`;
const CLAVE_MULTILINEA = `-----BEGIN PRIVATE KEY-----\n${CUERPO}\n-----END PRIVATE KEY-----\n`;
const MAIL = 'agente-barbero@agente-barbero.iam.gserviceaccount.com';

function mensajes(resultado: { success: boolean; error?: { issues: { message: string }[] } }) {
  return (resultado.error?.issues ?? []).map((issue) => issue.message).join('\n');
}

describe('campoServiceAccountEmail', () => {
  it('acepta la dirección de una cuenta de servicio', () => {
    expect(campoServiceAccountEmail.safeParse(MAIL).success).toBe(true);
  });

  it('acepta las cuentas de servicio de sistema, que no llevan .iam', () => {
    expect(campoServiceAccountEmail.safeParse('algo@appspot.gserviceaccount.com').success).toBe(
      true,
    );
  });

  it('rechaza una cuenta de Google común', () => {
    const resultado = campoServiceAccountEmail.safeParse('mateo@gmail.com');

    expect(resultado.success).toBe(false);
    expect(mensajes(resultado)).toMatch(/cuenta de servicio/i);
  });

  it('rechaza que falte', () => {
    expect(campoServiceAccountEmail.safeParse(undefined).success).toBe(false);
    expect(campoServiceAccountEmail.safeParse('').success).toBe(false);
  });
});

describe('campoServiceAccountPrivateKey', () => {
  it('desescapa los saltos de línea que se come el entorno', () => {
    const resultado = campoServiceAccountPrivateKey.safeParse(CLAVE_ESCAPADA);

    expect(resultado.success).toBe(true);
    expect(resultado.data).toBe(CLAVE_MULTILINEA);
    expect(resultado.data).toContain('\n');
    expect(resultado.data).not.toContain('\\n');
  });

  it('acepta la clave que ya venía con saltos de verdad', () => {
    const resultado = campoServiceAccountPrivateKey.safeParse(CLAVE_MULTILINEA);

    expect(resultado.success).toBe(true);
    expect(resultado.data).toBe(CLAVE_MULTILINEA);
  });

  it('rechaza la clave pegada en un solo renglón', () => {
    const resultado = campoServiceAccountPrivateKey.safeParse(
      `-----BEGIN PRIVATE KEY----- ${CUERPO} -----END PRIVATE KEY-----`,
    );

    expect(resultado.success).toBe(false);
    expect(mensajes(resultado)).toMatch(/renglón|salto/i);
  });

  it('rechaza la clave sin encabezado', () => {
    const resultado = campoServiceAccountPrivateKey.safeParse(`${CUERPO}\\n${CUERPO}`);

    expect(resultado.success).toBe(false);
    expect(mensajes(resultado)).toMatch(/BEGIN PRIVATE KEY/);
  });

  it('rechaza la clave cortada, sin el cierre', () => {
    const resultado = campoServiceAccountPrivateKey.safeParse(
      `-----BEGIN PRIVATE KEY-----\\n${CUERPO}\\n`,
    );

    expect(resultado.success).toBe(false);
    expect(mensajes(resultado)).toMatch(/END PRIVATE KEY/);
  });

  it('rechaza que falte', () => {
    expect(campoServiceAccountPrivateKey.safeParse(undefined).success).toBe(false);
    expect(campoServiceAccountPrivateKey.safeParse('').success).toBe(false);
  });

  it('nunca pone material de la clave en el mensaje de error', () => {
    const rotas = [
      `-----BEGIN PRIVATE KEY----- ${CUERPO} -----END PRIVATE KEY-----`,
      `${CUERPO}\\n${CUERPO}`,
      `-----BEGIN PRIVATE KEY-----\\n${CUERPO}\\n`,
    ];

    for (const clave of rotas) {
      const texto = mensajes(campoServiceAccountPrivateKey.safeParse(clave));

      expect(texto).not.toBe('');
      expect(texto).not.toContain(CUERPO);
    }
  });
});

describe('leerEnvGoogle', () => {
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

  it('devuelve el mail y la clave ya desescapada', () => {
    const env = conEntorno(
      {
        GOOGLE_SERVICE_ACCOUNT_EMAIL: MAIL,
        GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: CLAVE_ESCAPADA,
      },
      () => leerEnvGoogle(),
    );

    expect(env).toEqual({ email: MAIL, clavePrivada: CLAVE_MULTILINEA });
  });

  it('corta el arranque nombrando las dos variables que faltan', () => {
    const error = conEntorno(
      {
        GOOGLE_SERVICE_ACCOUNT_EMAIL: undefined,
        GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: undefined,
      },
      () => {
        try {
          leerEnvGoogle();
          return null;
        } catch (e) {
          return e as Error;
        }
      },
    );

    expect(error).not.toBeNull();
    expect(error?.message).toContain('GOOGLE_SERVICE_ACCOUNT_EMAIL');
    expect(error?.message).toContain('GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY');
    expect(error?.message).toContain('.env.example');
  });

  it('no deja la clave en el error cuando está mal pegada', () => {
    const error = conEntorno(
      {
        GOOGLE_SERVICE_ACCOUNT_EMAIL: MAIL,
        GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: `-----BEGIN PRIVATE KEY----- ${CUERPO} -----END PRIVATE KEY-----`,
      },
      () => {
        try {
          leerEnvGoogle();
          return null;
        } catch (e) {
          return e as Error;
        }
      },
    );

    expect(error).not.toBeNull();
    expect(error?.message).not.toContain(CUERPO);
  });
});
