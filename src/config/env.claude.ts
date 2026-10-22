import 'dotenv/config';
import { z } from 'zod';
import { MODELO_POR_OMISION } from '../agent/claude.client';
import { validarEntorno } from './validar';

/**
 * Las dos variables que necesita hablar con Claude.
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
 * El id del modelo. Tiene valor por omisión para que no haya que configurar
 * nada para probar, y es configurable para poder medir T51 con otro modelo sin
 * tocar código.
 */
export const campoAnthropicModel = z.preprocess(
  // Vacía cuenta como no puesta. Sin esto, la línea `ANTHROPIC_MODEL=` que
  // queda al copiar el `.env.example` cortaría el arranque en vez de usar el
  // valor por omisión, que es exactamente lo que esa línea quiere decir.
  (valor) => (valor === '' ? undefined : valor),
  z.string().min(1).default(MODELO_POR_OMISION),
);

export interface EnvDeClaude {
  apiKey: string;
  modelo: string;
}

export function leerEnvClaude(): EnvDeClaude {
  const vars = validarEntorno(
    z.object({
      ANTHROPIC_API_KEY: campoAnthropicApiKey,
      ANTHROPIC_MODEL: campoAnthropicModel,
    }),
    'la conexión con Claude',
  );

  return { apiKey: vars.ANTHROPIC_API_KEY, modelo: vars.ANTHROPIC_MODEL };
}
