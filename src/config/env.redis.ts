import 'dotenv/config';
import { z } from 'zod';
import { validarEntorno } from './validar';

/**
 * La única variable que necesita una conexión a Redis. Está aparte de ./env.ts
 * por el mismo motivo que ./env.seed.ts: Redis lo abren tres procesos distintos
 * —el servidor web, el worker de recordatorios y los tests— y pedirle la clave
 * de Claude o el token de la Graph API a quien solo quiere abrir un socket es
 * acoplar cosas que no se tocan. El servidor sigue exigiéndolas: las pide
 * ./env.ts, que es suyo.
 *
 * El campo se define una sola vez y ./env.ts lo importa, así que los dos
 * esquemas no pueden quedar con valores por omisión distintos.
 */
export const campoRedisUrl = z.string().min(1).default('redis://localhost:6379');

const vars = validarEntorno(z.object({ REDIS_URL: campoRedisUrl }), 'la conexión a Redis');

export const envRedis = {
  url: vars.REDIS_URL,
} as const;
