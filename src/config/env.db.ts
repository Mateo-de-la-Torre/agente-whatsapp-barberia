import 'dotenv/config';
import { z } from 'zod';
import { validarEntorno } from './validar';

/**
 * La única variable que necesita abrir la base. Está aparte de ./env.ts por el
 * mismo motivo que ./env.redis.ts: Postgres lo abren varios procesos y pedirle
 * la clave de Claude o el token de la Graph API a quien solo quiere conectarse
 * es acoplar cosas que no se tocan.
 *
 * Lo necesita el export (T49), y ahí el motivo es más fuerte que la comodidad:
 * **es lo que tiene que poder correr el día que todo lo demás esté apagado.** Si
 * exigiera las credenciales de Meta, el barbero no podría llevarse sus datos
 * justo el día que se va de la plataforma, que es cuando el principio 6 importa.
 *
 * El campo se define una sola vez y ./env.ts y ./env.seed.ts lo importan, así
 * que los tres esquemas no pueden quedar con mensajes distintos.
 *
 * **No valida al importarse**, a diferencia de ./env.redis.ts: esta variable no
 * tiene valor por omisión, así que importar el campo para armar otro esquema no
 * puede ser lo que corte el arranque. Valida cuando se la llama, como
 * ./env.claude.ts.
 */

export const campoDatabaseUrl = z
  .string({ error: 'falta la cadena de conexión a Postgres' })
  .min(1);

export function leerEnvBase(): { databaseUrl: string } {
  const vars = validarEntorno(
    z.object({ DATABASE_URL: campoDatabaseUrl }),
    'la conexión a Postgres',
  );

  return { databaseUrl: vars.DATABASE_URL };
}
