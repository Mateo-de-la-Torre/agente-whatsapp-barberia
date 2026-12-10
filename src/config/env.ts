import 'dotenv/config';
import { z } from 'zod';
import {
  campoAnthropicApiKey,
  campoAnthropicModel,
  campoDelCache,
  campoTimeoutDeLaRedaccion,
} from './env.claude';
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

  // Motor de IA. Los tres campos se definen en ./env.claude.ts, que es el que
  // usa el simulador: así el nombre del modelo por omisión es uno solo.
  ANTHROPIC_API_KEY: campoAnthropicApiKey,
  ANTHROPIC_MODEL: campoAnthropicModel,

  // El techo de la segunda vuelta, la que redacta (spec 007, RF-7.2). Lo valida
  // el servidor y no solo el simulador porque el que corre esa vuelta es el
  // ciclo: un despliegue con el número mal puesto no tiene que levantar. El
  // esquema exige que sea menor que el techo de la primera vuelta.
  TIMEOUT_REDACCION_MILISEGUNDOS: campoTimeoutDeLaRedaccion,

  // El caché de prompt (spec 007, R25). Lo valida el servidor por lo mismo que
  // el techo de la redacción: el que hace las llamadas es el ciclo.
  ANTHROPIC_CACHE: campoDelCache,

  // WhatsApp Cloud API. El identificador del número NO está acá: vive en la
  // tabla Barberia, porque es lo que enruta cada webhook a su barbería.
  WHATSAPP_ACCESS_TOKEN: z.string({ error: 'falta el token de la Graph API' }).min(1),
  WHATSAPP_VERIFY_TOKEN: z
    .string({ error: 'falta el token que Meta repite al verificar el webhook' })
    .min(1),
  WHATSAPP_APP_SECRET: z
    .string({ error: 'falta el secreto con el que se firma cada webhook' })
    .min(1),

  // Google Calendar: las dos variables de la cuenta de servicio viven en
  // ./env.google.ts y no acá, porque las lee el cliente de Calendar y no el
  // servidor. Lo que se guarda por barbería es el id del calendario, en la base.
});

const vars = validarEntorno(esquema, 'el servidor');

export const env = {
  port: vars.PORT,
  databaseUrl: vars.DATABASE_URL,
  redisUrl: vars.REDIS_URL,
  anthropicApiKey: vars.ANTHROPIC_API_KEY,
  anthropicModel: vars.ANTHROPIC_MODEL,
  timeoutRedaccionMs: vars.TIMEOUT_REDACCION_MILISEGUNDOS,
  cacheDePrompt: vars.ANTHROPIC_CACHE,
  whatsapp: {
    accessToken: vars.WHATSAPP_ACCESS_TOKEN,
    verifyToken: vars.WHATSAPP_VERIFY_TOKEN,
    appSecret: vars.WHATSAPP_APP_SECRET,
  },
} as const;
