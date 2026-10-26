/**
 * La herramienta que todavía no tiene ejecutor.
 *
 * El modelo ya las ve: las ocho viajan en cada llamada desde T32, y recortar el
 * catálogo para que solo estén las implementadas sería peor —el modelo
 * contestaría de memoria lo que no puede pedir, que es justo lo que el
 * principio 3 prohíbe—. Así, cuando pide una que falta, queda una fila en
 * `EventoAgente` que dice cuál y el cliente recibe una respuesta en vez de
 * silencio (RNF-2).
 *
 * Esto se vacía solo: T38 se llevó `consultar_turno` y `cancelar_turno`, y
 * cuando T39 se lleve la última el archivo se borra.
 */

/** Qué tarea trae cada una, para que el pendiente se lea sin abrir `tasks.md`. */
export const PENDIENTES_POR_FUNCION: Record<string, string> = {
  derivar_a_humano: 'T39',
};

/**
 * El código que va a `EventoAgente.resultado`. Lleva el nombre adentro porque
 * estas filas se van a mezclar con las reales cuando se mida T51: un resultado
 * genérico no diría cuál faltaba.
 */
export function resultadoNoImplementada(funcion: string): string {
  return `NO_IMPLEMENTADA:${funcion}`;
}

/**
 * Lo que lee el cliente. Es de prueba y se nota a propósito: el simulador es el
 * único lugar donde esto puede pasar hoy, y confundirlo con una respuesta real
 * haría perder tiempo buscando un bug que no existe.
 */
export const TEXTO_NO_IMPLEMENTADA =
  'Esa parte todavía no está conectada, así que no puedo resolverla por acá.';
