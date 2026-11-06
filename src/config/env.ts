import 'dotenv/config';
import { z } from 'zod';
import { campoAnthropicApiKey, campoAnthropicModel } from './env.claude';
import { campoDatabaseUrl } from './env.db';
import { campoRedisUrl } from './env.redis';
import { validarEntorno } from './validar';

/**
 * Variables que necesita el servidor para funcionar. Se validan al importar este
 * módulo, así que un despliegue al que le falte algo no levanta.
 *
 * Las variables del seed no están acá: viven en ./env.seed.ts, porque el servidor
 * no las necesita y exigírselas le impediría arrancar sin motivo.
 */
const esquema = z.object({
  // Infraestructura. Los dos campos se definen en ./env.db.ts y
  // ./env.redis.ts, que son los que usan el export y el worker: así el mensaje
  // de lo que falta es uno solo.
  DATABASE_URL: campoDatabaseUrl,
  REDIS_URL: campoRedisUrl,
  PORT: z.coerce.number().int().positive().default(3000),

  // Motor de IA. Los dos campos se definen en ./env.claude.ts, que es el que
  // usa el simulador: así el nombre del modelo por omisión es uno solo.
  ANTHROPIC_API_KEY: campoAnthropicApiKey,
  ANTHROPIC_MODEL: campoAnthropicModel,

  // WhatsApp Cloud API. El identificador del número NO está acá: vive en la
  // tabla Barberia, porque es lo que enruta cada webhook a su barbería.
  WHATSAPP_ACCESS_TOKEN: z.string({ error: 'falta el token de la Graph API' }).min(1),
  WHATSAPP_VERIFY_TOKEN: z
    .string({ error: 'falta el token que Meta repite al verificar el webhook' })
    .min(1),
  WHATSAPP_APP_SECRET: z
    .string({ error: 'falta el secreto con el que se firma cada webhook' })
    .min(1),

  // Google Calendar: opcionales hasta la spec 003.
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_REDIRECT_URI: z.string().optional(),
});

const vars = validarEntorno(esquema, 'el servidor');

export const env = {
  port: vars.PORT,
  databaseUrl: vars.DATABASE_URL,
  redisUrl: vars.REDIS_URL,
  anthropicApiKey: vars.ANTHROPIC_API_KEY,
  anthropicModel: vars.ANTHROPIC_MODEL,
  whatsapp: {
    accessToken: vars.WHATSAPP_ACCESS_TOKEN,
    verifyToken: vars.WHATSAPP_VERIFY_TOKEN,
    appSecret: vars.WHATSAPP_APP_SECRET,
  },
  google: {
    clientId: vars.GOOGLE_CLIENT_ID,
    clientSecret: vars.GOOGLE_CLIENT_SECRET,
    redirectUri: vars.GOOGLE_REDIRECT_URI,
  },
} as const;
