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

/**
 * Los dos factores del caché de prompt, sobre el precio de entrada (R25).
 *
 * **Escribir cuesta de más.** Es lo que vuelve al caché una apuesta y no un
 * descuento: la entrada vive 5 minutos, y la conversación que escribe y no
 * alcanza a leer salió un 25 % más cara que si no se hubiera cacheado nada.
 * Por eso el ahorro se calcula con signo.
 */
export const FACTOR_DE_ESCRIBIR = 1.25;
export const FACTOR_DE_LEER = 0.1;

/**
 * Cuántas lecturas necesita **una** escritura para pagarse.
 *
 * Escribir cuesta 0,25 de más y leer ahorra 0,9, así que el umbral es
 * 0,25 / 0,9: poco más de una lectura cada cuatro escrituras. El caché no se
 * pierde por el precio —es barísimo— sino por no llegar a leer.
 */
export function lecturasParaEmpatar(): number {
  return (FACTOR_DE_ESCRIBIR - 1) / (1 - FACTOR_DE_LEER);
}

/**
 * `null` cuando no se sabe el precio; `0` cuando se sabe y no se gastó.
 *
 * Los tokens de caché **entran en el total** desde R25, cada uno a su factor.
 * Antes se informaban aparte con la leyenda *“el total de arriba no los
 * incluye”*, que era honesto y servía de poco: un total que no incluye lo que
 * se gastó no se puede poner contra otro.
 */
export function costoEnDolares(tokens: UsoDeTokens, modelo: string | null): number | null {
  if (modelo === null) return 0;

  const precio = PRECIOS_POR_MILLON[modelo];
  if (precio === undefined) return null;

  return (
    (tokens.entrada / 1_000_000) * precio.entrada +
    (tokens.salida / 1_000_000) * precio.salida +
    (tokens.cacheEscrito / 1_000_000) * precio.entrada * FACTOR_DE_ESCRIBIR +
    (tokens.cacheLeido / 1_000_000) * precio.entrada * FACTOR_DE_LEER
  );
}

/**
 * Lo que el caché ahorró, **o lo que costó de más**, contra no cachear nada.
 *
 * Es el número que RNF-4 pide escrito, y puede ser negativo: una corrida que
 * escribió y no leyó pagó el 25 % de más sobre ese prefijo. Imprimirlo como
 * cero haría parecer que el caché es gratis cuando no rinde.
 *
 * El contrafactual es exacto y no una estimación: cada token escrito y cada
 * token leído se habrían cobrado a precio de entrada, así que la diferencia es
 * `(1 - factor)` por token.
 */
export function ahorroDelCache(tokens: UsoDeTokens, modelo: string | null): number | null {
  if (modelo === null) return 0;

  const precio = PRECIOS_POR_MILLON[modelo];
  if (precio === undefined) return null;

  const leido = (tokens.cacheLeido / 1_000_000) * precio.entrada * (1 - FACTOR_DE_LEER);
  const escrito = (tokens.cacheEscrito / 1_000_000) * precio.entrada * (1 - FACTOR_DE_ESCRIBIR);

  return leido + escrito;
}

/**
 * Qué pasó con el caché en una corrida, leído del `usage`.
 *
 * **`no_se_activo` es el caso que hay que poder ver.** Si el prefijo no llega
 * al mínimo del modelo, la API procesa el pedido sin cachear y **no devuelve
 * ningún error**: los dos contadores quedan en cero y, sin mirarlos, una
 * corrida con el caché puesto se ve igual que una sin él. Es la única forma de
 * distinguir *“no rindió”* de *“nunca se enchufó”*.
 */
export function comoSalioElCache(
  tokens: UsoDeTokens,
): 'no_se_activo' | 'escribio_sin_leer' | 'rindio' {
  if (tokens.cacheEscrito === 0 && tokens.cacheLeido === 0) return 'no_se_activo';

  return tokens.cacheLeido === 0 ? 'escribio_sin_leer' : 'rindio';
}
