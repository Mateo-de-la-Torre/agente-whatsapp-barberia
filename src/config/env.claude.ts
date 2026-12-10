import 'dotenv/config';
import { z } from 'zod';
import { MODELO_POR_OMISION, TIMEOUT_MILISEGUNDOS } from '../agent/claude.client';
import { validarEntorno } from './validar';

/**
 * Las cuatro variables que necesita hablar con Claude: la clave, el modelo que
 * decide y redacta, el modelo que **juzga** lo redactado (spec 007, D12) y el
 * presupuesto de tiempo de la **segunda vuelta** (spec 007, RF-7.2).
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

/**
 * Cuánto se espera a la segunda vuelta, la que redacta (spec 007, RF-7.2).
 *
 * **Tres segundos, y es un techo y no un objetivo.** La llamada es corta —un
 * mensaje de dos o tres frases, con el mismo prompt y los hechos— así que lo
 * normal es que vuelva mucho antes. El número está para el caso en que no
 * vuelva: ahí el molde sale igual y el cliente espera tres segundos de más, no
 * ocho.
 *
 * **La cuenta, dicha de frente.** RNF-1 de la 001 da 10 segundos para el ciclo
 * entero y la primera vuelta tiene 8 de techo **más un reintento**, así que el
 * peor caso ya no entraba antes de esta spec. Lo que esta variable hace es que
 * la segunda vuelta no empeore el caso típico y que el que sí empeora sea
 * acotado y medible: 3 segundos, sin reintentos. Bajar el techo de la primera
 * vuelta o sacarle el reintento es otra discusión, con otra medición —R24 mide
 * el ciclo con sus dos vueltas— y RF-7.3 tiene la salida escrita: si la segunda
 * vuelta se vuelve el cuello de botella, se saca.
 */
export const TIMEOUT_DE_LA_REDACCION_POR_OMISION = 3_000;

/**
 * El techo de la segunda vuelta, en milisegundos.
 *
 * **La relación de RF-7.2 la sostiene el esquema**, y eso es lo importante de
 * este campo: *"presupuesto propio y más corto que la primera"* no es algo que
 * se pueda dejar en un comentario cuando el valor entra por una variable de
 * entorno. Un `.env` con 12000 ahí no arranca, con el nombre de la variable en
 * el error. Es el mismo criterio que el modelo del juez: lo que la spec afirma,
 * el código lo verifica.
 *
 * La variable vacía cuenta como no puesta, por lo mismo que los dos campos de
 * modelo: el renglón que queda al copiar el `.env.example` quiere decir *"usá
 * el de siempre"* y no *"no hay presupuesto"*.
 */
export const campoTimeoutDeLaRedaccion = z.preprocess(
  (valor) => (valor === '' ? undefined : valor),
  z.coerce
    .number({ error: 'el presupuesto de la segunda vuelta va en milisegundos' })
    .int('el presupuesto de la segunda vuelta va en milisegundos enteros')
    .positive()
    .lt(
      TIMEOUT_MILISEGUNDOS,
      `el techo de la segunda vuelta tiene que ser menor que los ${TIMEOUT_MILISEGUNDOS} ms de la primera vuelta (RF-7.2)`,
    )
    .default(TIMEOUT_DE_LA_REDACCION_POR_OMISION),
);

/**
 * El interruptor del caché de prompt (R25, RNF-4).
 *
 * **Existe para poder medir**, igual que el modelo del juez: las dos corridas
 * que RNF-4 pide —con y sin `cache_control`— son el mismo comando con esta
 * variable cambiada. Y sirve después: si el caché se comportara raro en
 * producción, se apaga sin desplegar código.
 *
 * **Solo `0` y `1`, y cualquier otra cosa corta el arranque.** Un
 * `ANTHROPIC_CACHE=false` interpretado como verdadero haría que la corrida
 * *sin* caché midiera *con* caché, y las dos corridas saldrían idénticas sin
 * que nadie se entere. Es el mismo criterio que el resto del archivo: lo que
 * no se entiende no se adivina.
 */
export const campoDelCache = z.preprocess(
  (valor) => (valor === '' ? undefined : valor),
  z
    .enum(['0', '1'], { error: 'el caché de prompt se prende con 1 y se apaga con 0' })
    .default('1')
    .transform((valor) => valor === '1'),
);

export interface EnvDeClaude {
  apiKey: string;
  modelo: string;
  /** Solo lo usa el juez (`npm run juez`); el servidor nunca juzga. */
  modeloJuez: string;
  /** El techo de la segunda vuelta (RF-7.2). Los reintentos son cero y no se configuran. */
  timeoutRedaccionMs: number;
  /** Si las herramientas viajan con el corte del caché (R25). */
  cache: boolean;
}

export function leerEnvClaude(): EnvDeClaude {
  const vars = validarEntorno(
    z.object({
      ANTHROPIC_API_KEY: campoAnthropicApiKey,
      ANTHROPIC_MODEL: campoAnthropicModel,
      ANTHROPIC_MODEL_JUEZ: campoAnthropicModelJuez,
      TIMEOUT_REDACCION_MILISEGUNDOS: campoTimeoutDeLaRedaccion,
      ANTHROPIC_CACHE: campoDelCache,
    }),
    'la conexión con Claude',
  );

  return {
    apiKey: vars.ANTHROPIC_API_KEY,
    modelo: vars.ANTHROPIC_MODEL,
    modeloJuez: vars.ANTHROPIC_MODEL_JUEZ,
    timeoutRedaccionMs: vars.TIMEOUT_REDACCION_MILISEGUNDOS,
    cache: vars.ANTHROPIC_CACHE,
  };
}
