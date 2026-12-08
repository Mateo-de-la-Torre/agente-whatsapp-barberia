import 'dotenv/config';
import { z } from 'zod';
import { MODELO_POR_OMISION } from '../agent/claude.client';
import { validarEntorno } from './validar';

/**
 * Las tres variables que necesita hablar con Claude: la clave, el modelo que
 * decide y redacta, y el modelo que **juzga** lo redactado (spec 007, D12).
 *
 * Están acá, y no solo en ./env.ts, por el mismo motivo que las de Redis: el
 * simulador habla con el modelo y no tiene por qué pedir el token de la Graph
 * API ni el secreto del webhook. El servidor sigue exigiéndolas todas: las pide
 * ./env.ts, que es suyo y que importa de acá los dos campos para que los
 * esquemas no queden con valores por omisión distintos.
 *
 * A diferencia de los otros módulos de configuración, este **no valida al
 * importarse** sino cuando se lo llama. Es a propósito: el simulador arranca sin
 * ninguna credencial y solo necesita la clave si se le pide el modelo real
 * (`--claude`). Si validara al importar, importarlo para leer el nombre del
 * modelo volvería obligatoria una clave que ese arranque no va a usar.
 */

export const campoAnthropicApiKey = z
  .string({ error: 'falta la clave de la API de Claude' })
  .min(1);

/**
 * El modelo que juzga la redacción del agente (spec 007, RF-6.1 y D12).
 *
 * Tiene que ser **distinto** del que redacta: si fueran el mismo, el modelo que
 * escribió el mensaje decidiría si suena natural, y el número que RF-6 existe
 * para producir no mediría nada. Eso no es un comentario sino una aserción, y
 * vive en `tests/config/env.claude.test.ts`.
 *
 * Está acá y no en `src/eval/` porque ese módulo nace en R3, y un archivo
 * creado solo para guardar una constante es la carpeta que nadie pidió. Si
 * cuando el juez exista la necesita al lado, se muda ahí con el precedente de
 * `MODELO_POR_OMISION`, que vive junto al cliente que lo usa.
 */
export const MODELO_DEL_JUEZ_POR_OMISION = 'claude-sonnet-5-5';

/**
 * Un id de modelo configurable con valor por omisión.
 *
 * Los dos campos de modelo comparten la misma rareza y por eso comparten la
 * función: la variable **vacía cuenta como no puesta**. Sin ese preprocesado, el
 * renglón `ANTHROPIC_MODEL=` que queda al copiar el `.env.example` cortaría el
 * arranque en vez de usar el valor por omisión, que es exactamente lo que ese
 * renglón quiere decir.
 */
function campoDeModelo(porOmision: string) {
  return z.preprocess(
    (valor) => (valor === '' ? undefined : valor),
    z.string().min(1).default(porOmision),
  );
}

/**
 * El id del modelo. Tiene valor por omisión para que no haya que configurar
 * nada para probar, y es configurable para poder medir T51 con otro modelo sin
 * tocar código.
 */
export const campoAnthropicModel = campoDeModelo(MODELO_POR_OMISION);

/**
 * El id del modelo del juez. Configurable por el mismo motivo que el otro, y con
 * uno más: el costo por corrida es lo que decide si el juez se puede correr en
 * cada tarea o una sola vez por spec, así que medirlo con otro modelo no puede
 * exigir tocar código.
 */
export const campoAnthropicModelJuez = campoDeModelo(MODELO_DEL_JUEZ_POR_OMISION);

export interface EnvDeClaude {
  apiKey: string;
  modelo: string;
  /** Solo lo usa el juez (`npm run juez`); el servidor nunca juzga. */
  modeloJuez: string;
}

export function leerEnvClaude(): EnvDeClaude {
  const vars = validarEntorno(
    z.object({
      ANTHROPIC_API_KEY: campoAnthropicApiKey,
      ANTHROPIC_MODEL: campoAnthropicModel,
      ANTHROPIC_MODEL_JUEZ: campoAnthropicModelJuez,
    }),
    'la conexión con Claude',
  );

  return {
    apiKey: vars.ANTHROPIC_API_KEY,
    modelo: vars.ANTHROPIC_MODEL,
    modeloJuez: vars.ANTHROPIC_MODEL_JUEZ,
  };
}
