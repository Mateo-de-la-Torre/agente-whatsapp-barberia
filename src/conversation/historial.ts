import { z } from 'zod';
import { redis } from '../db/redis';
import type { ClaveConversacion } from '../types';

/**
 * El historial vivo de cada conversación, en Redis (D5).
 *
 * Guarda tres cosas que no son lo mismo:
 *
 * 1. **El contexto para Claude.** Los últimos mensajes del intercambio, en
 *    orden. Se lee en cada mensaje y no sirve después, que es el caso de uso
 *    textual de Redis; en Postgres quedan las decisiones del agente (RNF-6), no
 *    los chats.
 * 2. **La deduplicación de los reintentos de Meta.** Una clave por mensaje con
 *    `SET NX`: si ya estaba, ese mensaje ya se recibió y se descarta.
 * 3. **La señal de sesión nueva.** El plan ata la noción de sesión a este
 *    vencimiento justamente para no tener dos relojes que sincronizar: si la
 *    conversación no existía, arranca una sesión, y `state.ts` (T27) resetea los
 *    contadores de `Conversacion`.
 *
 * El TTL es **deslizante**: cada mensaje lo renueva, así la sesión dura 48 h
 * desde el último mensaje y no desde el primero (D5b). Una lectura no lo
 * renueva: lo que cuenta es la actividad del intercambio, no que alguien lo
 * haya mirado.
 *
 * Lo que **no** hace: nada de Postgres. El volcado del intercambio a
 * `TranscripcionConversacion` cuando la conversación se deriva o falla es de
 * T29 y T47, y es lo único que de esto queda guardado de forma duradera.
 */

/**
 * 48 horas, como pide D5b, para el historial y para las claves de
 * deduplicación. A la dedup le alcanzarían minutos —los reintentos de Meta
 * ocurren enseguida— pero el mismo número para las dos cosas es un número menos
 * que mantener, y una clave por mensaje con 48 h de vida no es nada.
 */
export const TTL_HISTORIAL_SEGUNDOS = 48 * 60 * 60;

/**
 * Cuántos mensajes se conservan, contando los dos lados del intercambio.
 *
 * Para armar el contexto de Claude alcanzan los últimos diez (D5) y una lista
 * sin techo es una conversación de 48 h que termina mandándole al modelo todo lo
 * que se dijo: más tokens, más latencia y peores respuestas. No es un límite
 * configurable por barbería (RNF-3): no es una regla del negocio sino cuánto
 * contexto necesita el modelo.
 */
export const MAXIMO_MENSAJES = 10;

const esquemaMensaje = z.object({
  rol: z.enum(['cliente', 'agente']),
  texto: z.string(),
  /** Cuándo se guardó, en milisegundos epoch (UTC). Se muestra con `domain/time.ts`. */
  en: z.number().int().positive(),
  /** El `id` de Meta. Solo los mensajes del cliente tienen uno. */
  waMessageId: z.string().optional(),
});

/**
 * Una llamada a una herramienta, con su resultado y el texto que vio el cliente.
 *
 * **Las tres cosas en una sola entrada, a propósito.** La API exige que cada
 * `tool_use` vaya seguido de su `tool_result`, y esta lista se recorta a
 * `MAXIMO_MENSAJES` por la punta vieja: con una entrada por bloque, el recorte
 * podría dejar el pedido sin su resultado y la llamada entera fallaría con un
 * 400 —el cliente sin respuesta por algo que no tiene nada que ver con él—.
 * Junta no se puede partir, y además ocupa un lugar de la ventana en vez de
 * tres. Los tres mensajes de la API se arman al convertir (T40).
 */
const esquemaLlamada = z.object({
  rol: z.literal('herramienta'),
  funcion: z.string().min(1),
  /** Los que devolvió el modelo, ya validados por el despachador. */
  argumentos: z.record(z.string(), z.unknown()),
  /** El código que fue a `EventoAgente.resultado`: `ok`, `SLOT_OCUPADO`… */
  resultado: z.string().min(1),
  /** Lo que se le respondió al cliente después de ejecutar. */
  texto: z.string(),
  /**
   * Con qué se respalda ese texto ante el modelo (T52n): los datos con los que
   * el código lo compuso, que viajan en el `tool_result`.
   *
   * **Opcional, y no por prolijidad.** Esta lista vive 48 h en Redis, así que
   * al desplegar hay conversaciones en curso cuyas entradas se escribieron sin
   * este campo. Si el esquema las rechazara, `interpretar` las saltearía por
   * ilegibles y esas conversaciones perderían su contexto en el peor momento:
   * en el medio. Es el mismo motivo por el que T40 dejó la unión de dos formas
   * en vez de reemplazar la vieja.
   *
   * `record` suelto y no la forma exacta de `DatosDeLaLlamada`, por lo mismo
   * mirado del otro lado: el día que un ejecutor sume un campo, lo que ya está
   * escrito en Redis sigue siendo legible. Lo que entra acá lo decide
   * `datos-de-la-salida.ts`, que es donde está la lista blanca.
   */
  datos: z.record(z.string(), z.unknown()).optional(),
  en: z.number().int().positive(),
});

/**
 * Las dos formas, en una unión y no reemplazando a la vieja: al desplegar T40,
 * lo que ya está en Redis tiene la forma de antes y vive 48 h más. Si el
 * esquema la rechazara, `interpretar` saltearía esas entradas como ilegibles y
 * cualquier conversación en curso perdería su contexto.
 */
const esquemaEntrada = z.union([esquemaMensaje, esquemaLlamada]);

export type MensajeDelHistorial = z.infer<typeof esquemaMensaje>;
export type LlamadaDelHistorial = z.infer<typeof esquemaLlamada>;

/** Una línea del intercambio: un mensaje de alguno de los dos, o una llamada. */
export type EntradaDelHistorial = z.infer<typeof esquemaEntrada>;

/** Lo que devuelve el alta de un mensaje del cliente. */
export type AltaDeMensaje =
  /**
   * Ya lo habíamos anotado. Es un reintento de Meta, o un ciclo anterior que lo
   * anotó y se cayó antes de terminar. No se guardó nada y no hay nada que
   * decir de la sesión.
   */
  | { duplicado: true }
  | {
      duplicado: false;
      /** La conversación no existía antes de este mensaje: arranca una sesión. */
      sesionNueva: boolean;
    };

export interface HistorialLeido {
  /** Los mensajes legibles, del más viejo al más nuevo. */
  mensajes: EntradaDelHistorial[];
  /**
   * La clave no existe: nunca hubo conversación, o venció por inactividad.
   *
   * **La señal que vale sigue siendo la de `agregarDelCliente`**, y hay que
   * llevarla hasta donde se usa. Desde RF-5.1 de la 007 el webhook ya no
   * escribe al llegar —escribe el ciclo, adentro del lock—, así que quien lee
   * acá antes de que el ciclo anote **sí** ve la clave vacía; pero el ciclo
   * anota antes de leer, que es justo el orden que RF-5.1 impuso. O sea que
   * esta señal no se volvió la buena: mide otra cosa, "no hay conversación
   * escrita todavía", y para eso sirve —el simulador de T31— además de para no
   * preguntarle a Redis dos veces lo mismo.
   */
  sesionNueva: boolean;
}

/**
 * La conversación. Lleva la barbería adelante porque el mismo cliente le puede
 * escribir a dos, y cada una tiene que ver solo lo suyo.
 */
function claveHistorial({ barberiaId, telefono }: ClaveConversacion): string {
  return `hist:${barberiaId}:${telefono}`;
}

/**
 * La clave de deduplicación de un mensaje. No lleva la barbería: el `id` de Meta
 * es único en toda la plataforma, así que el mismo id en dos barberías no puede
 * ser otro mensaje.
 */
function claveMensaje(waMessageId: string): string {
  return `msg:${waMessageId}`;
}

/**
 * Guarda un mensaje del cliente, si no lo habíamos anotado antes.
 *
 * **Lo llama el ciclo y no el webhook**, desde `anotarEnElHistorial`, adentro
 * del lock de la conversación: es RF-5.1 de la 007, y el motivo está en el
 * encabezado de `bandeja.ts`.
 *
 * La deduplicación va **antes** de escribir y no después: si el reintento de
 * Meta llegara a la lista, el agente le contestaría dos veces a quien escribió
 * una (caso límite de la spec). Y como el reintento no es actividad del cliente,
 * tampoco renueva el vencimiento de la sesión.
 *
 * Desde que escribe el ciclo, esta misma clave hace un segundo trabajo que
 * antes no hacía falta: **vuelve idempotente la anotación**. Lo pendiente se
 * borra recién cuando el ciclo terminó (RNF-2), así que un ciclo que explota
 * deja su pendiente para el job siguiente, y sin esto ese mensaje quedaría dos
 * veces en el historial.
 */
export async function agregarDelCliente(
  clave: ClaveConversacion,
  mensaje: { texto: string; waMessageId: string },
): Promise<AltaDeMensaje> {
  const reservada = await redis.set(
    claveMensaje(mensaje.waMessageId),
    '1',
    'EX',
    TTL_HISTORIAL_SEGUNDOS,
    'NX',
  );
  if (reservada === null) return { duplicado: true };

  const largo = await empujar(clave, {
    rol: 'cliente',
    texto: mensaje.texto,
    en: Date.now(),
    waMessageId: mensaje.waMessageId,
  });

  return { duplicado: false, sesionNueva: largo === 1 };
}

/**
 * Guarda lo que el agente respondió, para que el próximo mensaje tenga el
 * intercambio completo. No se deduplica: el `id` lo pone Meta al recibir, y esto
 * sale de acá.
 */
export async function agregarDelAgente(clave: ClaveConversacion, texto: string): Promise<void> {
  await empujar(clave, { rol: 'agente', texto, en: Date.now() });
}

/**
 * Guarda que se ejecutó una herramienta: qué se pidió, qué contestó y qué leyó
 * el cliente.
 *
 * Es lo que hace que el modelo sepa, en el mensaje siguiente, que la función ya
 * corrió. Sin esto el historial solo tenía el texto, y desde el lado del modelo
 * `preparar_turno` nunca había pasado: a "sí, confirmame" volvía a pedirla
 * (hallazgo de T37).
 */
export async function agregarLlamada(
  clave: ClaveConversacion,
  llamada: {
    funcion: string;
    argumentos: Record<string, unknown>;
    resultado: string;
    texto: string;
    /** Lo que respalda el texto ante el modelo (T52n). */
    datos?: Record<string, unknown>;
  },
): Promise<void> {
  await empujar(clave, { rol: 'herramienta', ...llamada, en: Date.now() });
}

/** El intercambio tal como está, y si la conversación existía. */
export async function leerHistorial(clave: ClaveConversacion): Promise<HistorialLeido> {
  const crudos = await redis.lrange(claveHistorial(clave), 0, -1);

  const mensajes: EntradaDelHistorial[] = [];
  crudos.forEach((crudo, posicion) => {
    const mensaje = interpretar(crudo, posicion);
    if (mensaje !== undefined) mensajes.push(mensaje);
  });

  // La sesión se mira por la clave y no por lo que se pudo interpretar: si todas
  // las entradas fueran ilegibles, `mensajes` queda vacío pero la conversación
  // existe, y resetear los contadores ahí sería perder el estado de alguien que
  // está en medio de una charla.
  return { mensajes, sesionNueva: crudos.length === 0 };
}

/**
 * Agrega el mensaje, recorta la lista y renueva el vencimiento, en un solo viaje
 * y sin que nadie pueda leer la lista a medio recortar.
 *
 * Devuelve el largo de la lista después de agregar, que es lo que dice si la
 * conversación existía: **1 significa que la clave no estaba**, porque Redis
 * borra las listas vacías. Sale gratis y es atómico, a diferencia de preguntar
 * con un `EXISTS` antes.
 */
async function empujar(clave: ClaveConversacion, mensaje: EntradaDelHistorial): Promise<number> {
  const k = claveHistorial(clave);

  const respuestas = await redis
    .multi()
    .rpush(k, JSON.stringify(mensaje))
    .ltrim(k, -MAXIMO_MENSAJES, -1)
    .expire(k, TTL_HISTORIAL_SEGUNDOS)
    .exec();

  const alta = respuestas?.[0];
  if (alta === undefined || alta[0] !== null || typeof alta[1] !== 'number') {
    // Si esto falla, el mensaje del cliente no se guardó. Quien llama lo
    // registra y, desde T29, le contesta que hubo un problema (RNF-2): es lo
    // último que hay que tapar.
    throw new Error(
      'No se pudo guardar el mensaje en el historial de Redis. ' +
        `Respuesta inesperada de la transacción: ${JSON.stringify(respuestas)}`,
    );
  }

  return alta[1];
}

/** Una entrada de la lista, o `undefined` si no se puede leer. */
function interpretar(crudo: string, posicion: number): EntradaDelHistorial | undefined {
  let json: unknown;
  try {
    json = JSON.parse(crudo);
  } catch {
    json = undefined;
  }

  const resultado = esquemaEntrada.safeParse(json);
  if (resultado.success) return resultado.data;

  // Perder una línea del contexto es molesto; que no se pueda leer el historial
  // deja al cliente sin respuesta, así que se saltea. Queda registrado que pasó
  // —un cambio de formato entre despliegues se ve acá primero— pero sin el
  // contenido, que puede ser lo que escribió un cliente (RNF-6).
  console.warn(`[historial] se ignoró una entrada ilegible (posición ${posicion})`);
  return undefined;
}
