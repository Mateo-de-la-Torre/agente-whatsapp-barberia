import type Anthropic from '@anthropic-ai/sdk';

/**
 * Dónde se marca el caché de prompt, y por qué hoy solo puede ser ahí (RNF-4).
 *
 * **El caché exige un prefijo idéntico.** La API arma el prefijo en el orden
 * `tools` -> `system` -> `messages`, y una lectura solo pega si todo lo que hay
 * hasta el bloque marcado es byte por byte lo mismo que la vez anterior. De ahí
 * sale la única decisión de este archivo, que es dónde poner el corte.
 *
 * **En el `system` no se puede, todavía.** El prompt de hoy lleva el reloj en
 * el segundo bloque (`AHORA`, con la hora de la barbería), así que entre dos
 * llamadas separadas por un minuto el prefijo ya cambió. Lo cacheable existe y
 * está medido desde R22 —`elPromptEstatico`, que es el 88,9 % del prompt
 * pelado— pero **no está al principio**, y ponerlo al principio es reordenar el
 * prompt: una decisión que R22 dejó anotada para esta tarea y que pasa por el
 * juez, porque cambia lo que el modelo lee. Acá no se reordena nada.
 *
 * **En las herramientas sí, y sin tocar una palabra.** Las ocho de T32 no
 * dependen de la barbería, del reloj ni del cliente: son idénticas en todas las
 * llamadas de todas las conversaciones. Un corte en la última cachea las ocho,
 * porque el prefijo es acumulativo. Es el único lugar donde el caché se puede
 * activar hoy sin cambiar el prompt, y es lo que R25 mide.
 *
 * **Solo alcanza a la primera vuelta.** La segunda no manda herramientas —no
 * tiene nada que decidir— así que de este corte no recibe nada. Lo que la
 * ayudaría es el `system` cacheado, o sea el reordenamiento.
 */

/**
 * El mínimo del caché para `claude-haiku-5-5`: **512 tokens**, de la lista del
 * 2026-12-10.
 *
 * Está escrito porque cambia el diagnóstico: DT-10 anotó como riesgo que *"el
 * caché tiene un mínimo de tokens para activarse"*, y con 512 ese riesgo
 * desaparece para cualquier prefijo de este repo. El número **es por modelo** y
 * se mueve mucho: haiku 4.5 pide 4.096, con los que nada de acá llegaría.
 *
 * Por debajo del mínimo la API **no devuelve ningún error**: procesa el pedido
 * sin cachear. Enterarse es mirar el `usage`, que es lo que hace
 * `comoSalioElCache`.
 */
export const MINIMO_DEL_CACHE_TOKENS = 512;

/**
 * El corte, con el TTL por omisión de 5 minutos.
 *
 * `ephemeral` es el único tipo que existe. El TTL de una hora cuesta el doble
 * escribir en vez de 1,25 veces, y no se usa: una conversación de WhatsApp pasa
 * en minutos, y lo que no se lee en 5 minutos tampoco se iba a leer en 60.
 */
export const CORTE_DEL_CACHE: Anthropic.CacheControlEphemeral = { type: 'ephemeral' };

type ConCorte<T> = T & { cache_control?: Anthropic.CacheControlEphemeral };

/**
 * Las herramientas con el corte en la última, que es **un** corte y no ocho.
 *
 * Marcar cada una no agregaría prefijo —el de la última ya las cubre todas— y
 * gastaría los cuatro cortes que la API permite por pedido. Los otros tres
 * quedan libres para el día que el `system` sea cacheable.
 *
 * Lo único que entra es el corte: el nombre, la descripción y el esquema viajan
 * intactos. No es prolijidad, es que **cambiar la definición de cualquier
 * herramienta invalida el caché de las herramientas, del system y de los
 * mensajes**.
 */
export function conElCorteDelCache<T extends object>(herramientas: readonly T[]): ConCorte<T>[] {
  const ultima = herramientas.length - 1;

  return herramientas.map((herramienta, indice) =>
    indice === ultima ? { ...herramienta, cache_control: CORTE_DEL_CACHE } : { ...herramienta },
  );
}
