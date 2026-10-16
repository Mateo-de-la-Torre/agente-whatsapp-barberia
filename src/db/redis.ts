import { Redis, type RedisOptions } from 'ioredis';
import { envRedis } from '../config/env.redis';

/**
 * Conexiones a Redis. Solo conexión: lo que se guarda —el lock, el historial,
 * la deduplicación— vive en src/conversation/, porque no es infraestructura
 * sino lógica de conversación que casualmente se guarda acá (D14).
 *
 * Hay dos formas y no una porque los dos usos piden lo contrario (D13):
 *
 * - El **lock y el historial** están en el camino de la respuesta al cliente.
 *   Un comando que no llega tiene que cortar, no reintentar mientras alguien
 *   mira el "escribiendo…" (RNF-1).
 * - Un **worker de BullMQ** se queda parado en un comando bloqueante esperando
 *   trabajo, a veces por decenas de segundos. Ahí un contador de reintentos por
 *   comando aborta la espera, y por eso BullMQ exige `maxRetriesPerRequest` en
 *   null: si se le pasa una conexión que lo tenga en un número, el constructor
 *   del worker falla con "your redis options maxRetriesPerRequest must be
 *   null". No es evitable con cuidado: es incompatible.
 *
 * La **misma opción no sirve para los dos**, así que una conexión sola tendría
 * que elegir a quién perjudicar.
 */
function crearConexion(propias: RedisOptions): Redis {
  return new Redis(envRedis.url, {
    // Perezosa: importar este módulo no abre un socket. `src/db/` lo importa
    // cualquiera —el simulador, un test, un script suelto— y una conexión
    // abierta al importar deja el proceso vivo sin que nadie la haya pedido. El
    // primer comando la abre sola, y BullMQ conecta la suya al arrancar.
    lazyConnect: true,
    // La mitad de los 10 s que trae ioredis: un Redis que no contesta en 5 s no
    // va a contestar, y del otro lado hay alguien esperando respuesta (RNF-1).
    connectTimeout: 5000,
    // La reconexión no se toca: ioredis ya reintenta indefinidamente con la
    // espera acotada en 2 s, que es exactamente lo que hace falta. Una
    // `retryStrategy` propia acá sería una línea que no cambia nada.

    // Sin keyPrefix: BullMQ rechaza una conexión que lo tenga, y además el
    // nombre de una clave es decisión de quien la escribe, no de la conexión.
    ...propias,
  });
}

/**
 * La conexión de todos los días: lock, historial, deduplicación. Una sola para
 * todo el proceso, como `prisma`.
 */
export const redis = crearConexion({ maxRetriesPerRequest: 2 });

/**
 * Una conexión nueva para una cola o un worker de BullMQ. Es una fábrica y no
 * un segundo singleton porque el worker se queda parado en el comando
 * bloqueante, y todo lo que comparta ese socket espera detrás: la bandeja y los
 * recordatorios no se tienen que demorar entre ellos (D13).
 */
export function conexionParaCola(): Redis {
  return crearConexion({ maxRetriesPerRequest: null });
}
