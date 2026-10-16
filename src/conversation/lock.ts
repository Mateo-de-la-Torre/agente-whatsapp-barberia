import { randomUUID } from 'node:crypto';
import { redis } from '../db/redis';
import type { ClaveConversacion } from '../types';

/**
 * El lock por conversación, en Redis (D9).
 *
 * Existe para el caso límite de los mensajes seguidos: el mismo cliente manda
 * tres mensajes en un segundo, el webhook encola tres jobs y sin esto tres
 * workers le arman tres respuestas encimadas. Con esto, uno procesa y los otros
 * reintentan con espera (T30) hasta encontrar el intercambio ya respondido.
 *
 * Es **por conversación y no global** porque dos clientes distintos se tienen
 * que atender en paralelo; el mismo cliente, en orden. La clave es la misma que
 * la del historial, `(barberiaId, telefono)`, y por el mismo motivo: cuando el
 * mensaje entra todavía puede no haber fila en `Cliente`.
 */

/**
 * El lock se suelta solo a los 30 segundos. No es cuánto tarda un ciclo —tarda
 * unos segundos— sino el **seguro ante la caída del worker**: si el proceso se
 * muere con el lock tomado, nadie va a ejecutar la liberación, y sin
 * vencimiento esa conversación quedaría muda hasta que alguien entre a Redis a
 * mano. Medio minuto es lo que el cliente puede esperar sin volver a escribir.
 *
 * No es un límite configurable por barbería (RNF-3): no es una regla del
 * negocio sino cuánto tolera nuestro propio proceso.
 */
export const TTL_LOCK_MILISEGUNDOS = 30_000;

/** Lo que devuelve `conLock`. */
export type ResultadoConLock<T> =
  /** El lock estaba tomado: la función no se ejecutó. Quien llama reintenta. */
  { tomado: false } | { tomado: true; resultado: T };

function claveLock({ barberiaId, telefono }: ClaveConversacion): string {
  return `lock:${barberiaId}:${telefono}`;
}

/**
 * Toma el lock de la conversación, si está libre.
 *
 * Devuelve el **token** del dueño, que es lo único que después permite
 * liberarlo, o `null` si lo tiene otro. No es reentrante: dentro del mismo
 * ciclo no se pide dos veces.
 *
 * El token es aleatorio y distinto en cada toma. Con un valor fijo —un `1`, o
 * el nombre del worker— un proceso que se quedó colgado más que el TTL
 * liberaría el lock del que lo reemplazó, que es justo lo que el lock tiene que
 * impedir.
 */
export async function tomarLock(clave: ClaveConversacion): Promise<string | null> {
  const token = randomUUID();
  const tomado = await redis.set(claveLock(clave), token, 'PX', TTL_LOCK_MILISEGUNDOS, 'NX');
  return tomado === null ? null : token;
}

/**
 * Borra el lock **solo si sigue siendo nuestro**.
 *
 * Va en Lua y no en un `GET` y un `DEL` sueltos porque entre los dos comandos
 * hay una ventana: si el lock vence ahí —el ciclo tardó más que el TTL— y otro
 * worker lo toma, el `DEL` le borra el lock al que está trabajando y las
 * respuestas se enciman otra vez. El script corre entero sin que nada se meta
 * en el medio.
 */
const SCRIPT_LIBERAR = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
end
return 0
`;

/**
 * Libera el lock. Devuelve si realmente borró el nuestro: `false` significa que
 * ya no era nuestro —venció y lo tomó otro, o venció y nadie lo tomó—, lo que
 * no es un error pero sí vale la pena que quien llama lo sepa, porque dice que
 * el ciclo tardó más que el TTL.
 */
export async function liberarLock(clave: ClaveConversacion, token: string): Promise<boolean> {
  const borradas: unknown = await redis.eval(SCRIPT_LIBERAR, 1, claveLock(clave), token);
  return borradas === 1;
}

/**
 * Corre la función con el lock tomado, y lo suelta pase lo que pase.
 *
 * Es la forma en que se usa: el `finally` es la diferencia entre un ciclo que
 * falla y una conversación que queda muda 30 segundos. Si el lock estaba
 * tomado, la función no se ejecuta y se informa con `tomado: false`, que es lo
 * que el worker necesita para reintentar el job en vez de darlo por hecho.
 */
export async function conLock<T>(
  clave: ClaveConversacion,
  fn: () => Promise<T>,
): Promise<ResultadoConLock<T>> {
  const token = await tomarLock(clave);
  if (token === null) return { tomado: false };

  try {
    return { tomado: true, resultado: await fn() };
  } finally {
    // Un fallo al liberar no se propaga: el trabajo ya se hizo, y tirar acá
    // haría que el job se reintente y el cliente reciba dos respuestas. El lock
    // se suelta solo al vencer. Tampoco puede tapar la excepción de `fn`, que
    // es la que explica lo que pasó.
    await liberarLock(clave, token).catch((error: unknown) => {
      console.warn('[lock] no se pudo liberar el lock de la conversación; vence solo', error);
    });
  }
}
