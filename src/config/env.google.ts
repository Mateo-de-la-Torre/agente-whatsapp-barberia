import 'dotenv/config';
import { z } from 'zod';
import { validarEntorno } from './validar';

const ENCABEZADO = '-----BEGIN PRIVATE KEY-----';
const CIERRE = '-----END PRIVATE KEY-----';

export const campoServiceAccountEmail = z
  .string({ error: 'falta la dirección de la cuenta de servicio de Google' })
  .min(1, { error: 'falta la dirección de la cuenta de servicio de Google' })
  .refine((valor) => /^[^\s@]+@[^\s@]+\.gserviceaccount\.com$/.test(valor), {
    error:
      'no parece una cuenta de servicio: se espera algo@proyecto.iam.gserviceaccount.com, no una cuenta de Google común',
  });

export const campoServiceAccountPrivateKey = z
  .string({ error: 'falta la clave privada de la cuenta de servicio de Google' })
  .min(1, { error: 'falta la clave privada de la cuenta de servicio de Google' })
  .transform((valor) => valor.replace(/\\n/g, '\n'))
  .refine((clave) => clave.startsWith(ENCABEZADO), {
    error: `la clave privada no empieza con ${ENCABEZADO}`,
  })
  .refine((clave) => clave.includes(CIERRE), {
    error: `la clave privada no tiene el ${CIERRE}: parece cortada`,
  })
  .refine((clave) => clave.trimEnd().includes('\n'), {
    error:
      'la clave privada quedó en un solo renglón: los saltos de línea van escapados como \\n y se desescapan acá',
  });

export interface EnvDeGoogle {
  email: string;
  clavePrivada: string;
}

export function leerEnvGoogle(): EnvDeGoogle {
  const vars = validarEntorno(
    z.object({
      GOOGLE_SERVICE_ACCOUNT_EMAIL: campoServiceAccountEmail,
      GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: campoServiceAccountPrivateKey,
    }),
    'la conexión con Google Calendar',
  );

  return {
    email: vars.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    clavePrivada: vars.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY,
  };
}
