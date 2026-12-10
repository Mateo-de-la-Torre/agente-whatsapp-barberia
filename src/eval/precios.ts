import type { UsoDeTokens } from './correr';

/**
 * Qué cuesta un token, y cuánto salió lo que se gastó (RNF-6).
 *
 * **Está aparte del reporte del juez porque ya no es del juez.** Nació ahí en
 * R5, cuando lo único que gastaba era la corrida que puntuaba; desde R24 el
 * simulador también necesita cobrar lo que gastó una conversación, y un precio
 * copiado en dos archivos es un precio que va a quedar viejo en uno de los dos.
 *
 * Es el dato que decide algo: D12 supuso que el juez es *"lo bastante barato
 * para correrlo en cada tarea y no una vez por spec"*, y RF-7.1 pregunta lo
 * mismo de la segunda vuelta. Las dos cosas se confirman o se desmienten con
 * este número, no con una estimación: por eso se cobra del `usage` que devuelve
 * la API y no de los caracteres del prompt.
 *
 * **Un modelo cuyo precio no está en la tabla no se cobra a ojo.** Se muestran
 * los tokens, que son el dato duro, y se dice que no se sabe cuánto costó.
 * Inventar el precio sería peor que no darlo: el número se usaría para decidir.
 */
export interface PrecioPorMillon {
  entrada: number;
  salida: number;
}

/** Cuándo se leyó la lista de precios. Un precio sin fecha no se puede auditar. */
export const FECHA_DE_LA_LISTA = '2026-12-08';

/**
 * Los precios verificados en la lista de ese día, en dólares por millón de
 * tokens. Están los **dos que este repo usa** y ninguno más: el que decide y
 * redacta, y el que juzga. `claude-opus-5-5`, que D12 deja disponible para los
 * casos donde el builder no coincida con el juez, no está porque su precio no se
 * verificó.
 */
export const PRECIOS_POR_MILLON: Readonly<Record<string, PrecioPorMillon>> = {
  'claude-sonnet-5-5': { entrada: 2, salida: 10 },
  'claude-haiku-5-5': { entrada: 0.1, salida: 0.5 },
};

/** `null` cuando no se sabe el precio; `0` cuando se sabe y no se gastó. */
export function costoEnDolares(tokens: UsoDeTokens, modelo: string | null): number | null {
  if (modelo === null) return 0;

  const precio = PRECIOS_POR_MILLON[modelo];
  if (precio === undefined) return null;

  return (
    (tokens.entrada / 1_000_000) * precio.entrada + (tokens.salida / 1_000_000) * precio.salida
  );
}
