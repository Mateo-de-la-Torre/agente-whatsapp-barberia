import 'dotenv/config';
import { z } from 'zod';
import { validarEntorno } from './validar';

/**
 * Variables que solo usa prisma/seed.ts. Están aparte de ./env.ts a propósito:
 * el servidor no las necesita y pedírselas le impediría arrancar sin motivo.
 *
 * Los tres teléfonos van por entorno y no en el código porque el de administrador
 * es el número personal del barbero y no tiene por qué estar en el repositorio.
 */
const esquema = z.object({
  DATABASE_URL: z.string({ error: 'falta la cadena de conexión a Postgres' }).min(1),
  BARBERIA_TELEFONO: z.string({ error: 'falta el número de WhatsApp del negocio' }).min(1),
  BARBERIA_WHATSAPP_PHONE_NUMBER_ID: z
    .string({ error: 'falta el identificador del número en Meta' })
    .min(1),
  BARBERIA_TELEFONO_ADMIN: z.string({ error: 'falta el teléfono personal del barbero' }).min(1),
});

const vars = validarEntorno(esquema, 'el seed');

export const envSeed = {
  telefono: vars.BARBERIA_TELEFONO,
  whatsappPhoneNumberId: vars.BARBERIA_WHATSAPP_PHONE_NUMBER_ID,
  telefonoAdmin: vars.BARBERIA_TELEFONO_ADMIN,
} as const;
