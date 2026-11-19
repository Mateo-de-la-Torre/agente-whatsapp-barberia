import { z } from 'zod';
import { redis } from '../db/redis';
import type { ClaveConversacion, MensajeEntranteNormalizado } from '../types';
import { agregarDelCliente, TTL_HISTORIAL_SEGUNDOS } from './historial';

/**
 * La bandeja de entrada de una conversación: qué entra y qué queda esperando.
 *
 * Son las dos cosas que el webhook hace antes de encolar. El mensaje se guarda
 * en el historial —con deduplicación por `waMessageId`, que es lo que hace que
 * un reintento de Meta no se conteste dos veces— y queda anotado como
 * **pendiente**.
 *
 * La lista de pendientes es lo que resuelve el caso límite de los mensajes
 * seguidos. Hay un job por mensaje (T26, y no se pueden colapsar por
 * conversación sin perder mensajes), así que tres mensajes son tres jobs; lo que
 * distingue "hay algo nuevo que atender" de "esto ya lo contestó otro job" es
 * que la lista esté vacía. Sin ella, el cliente que escribe tres veces recibe
 * tres respuestas.
 *
 * Es una lista aparte y no una marca sobre el historial porque el historial se
 * recorta a los últimos diez mensajes y vence: lo que está pendiente de atender
 * no se puede apoyar en algo que se poda por otra razón.
 */

/** Lo que queda anotado por cada mensaje que entró y todavía no se atendió. */
export interface MensajePendiente {
  waMessageId: string;
  /**
   * Este mensaje arrancó una conversación. Viaja acá porque lo sabe el
   * historial al dar de alta (T24) y lo necesita `state.ts` para resetear los
   * contadores (T27): para cuando el worker lee, la clave ya existe y la señal
   * se perdió. En el job no puede viajar —su payload son la barbería y el
   * teléfono, y nada más—, y agregársela haría que dos jobs de la misma
   * conversación dejen de ser intercambiables.
   */
  sesionNueva: boolean;
  /**
   * El `id` del botón o de la fila que el cliente tocó, si tocó uno. Es lo
   * que resuelve el atajo de T45 sin pasar por Claude.
   *
   * Viaja por acá **y no por el historial**, que guarda a propósito el
   * título y no el `id` (ver `textoParaHistorial`), y tampoco por el job,
   * cuyo payload son la barbería y el teléfono: es el mismo camino y el
   * mismo motivo que `sesionNueva`.
   *
   * **Opcional, y no es cosmético:** `interpretar` descarta lo que no
   * valida. Si el campo fuera obligatorio, al desplegar, cada pendiente que
   * ya está en Redis se volvería ilegible y esos clientes no recibirían
   * respuesta nunca (RNF-2). Es el mismo cuidado que el esquema del
   * historial tomó en T40.
   */
  idRespuesta?: string | null;
  /**
   * Cuándo lo mandó el cliente según Meta, y cuándo nos llegó a nosotros. Los
   * dos en epoch milisegundos, porque el pendiente viaja como JSON por Redis y
   * un `Date` no sobrevive a ese viaje.
   *
   * **Son dos porque miden lo que el otro no puede.** `enviadoEn` es la hora de
   * Meta y es la única con la que se puede saber que un mensaje estuvo cinco
   * días trabado (T52c): la nuestra dice "ahora" para el fresco y para el viejo
   * igual. `recibidoEn` es la nuestra y es la que mide la ventana que junta los
   * mensajes seguidos, donde la de Meta expondría la ventana al desfasaje entre
   * su reloj y el nuestro —un `timestamp` adelantado daría una edad negativa y
   * la ventana no cerraría nunca—.
   *
   * **Opcionales por el mismo motivo que `idRespuesta`:** si fueran
   * obligatorios, al desplegar cada pendiente que ya está en Redis se volvería
   * ilegible y esos clientes no recibirían respuesta nunca (RNF-2).
   */
  enviadoEn?: number | null;
  recibidoEn?: number | null;
}

const esquemaPendiente = z.object({
  waMessageId: z.string().min(1),
  sesionNueva: z.boolean(),
  idRespuesta: z.string().min(1).nullish(),
  enviadoEn: z.number().positive().nullish(),
  recibidoEn: z.number().positive().nullish(),
});

/** Lo pendiente de atender de una conversación. */
function clavePendientes({ barberiaId, telefono }: ClaveConversacion): string {
  return `pend:${barberiaId}:${telefono}`;
}

/**
 * Con qué texto queda un mensaje en el historial.
 *
 * El historial es lo que lee el modelo para saber de qué venían hablando, así
 * que lo que se guarda es **lo que el cliente diría si lo hubiera escrito**: de
 * un botón o de una fila de lista, el título que vio y tocó, no el `id`
 * (`confirmar`, `srv:abc`), que es jerga nuestra y no significa nada en una
 * conversación. Resolver ese `id` sin pasar por Claude es el atajo de T45, y de
 * ahí sale, no de acá.
 *
 * De lo que no se puede leer —un audio, una imagen, un sticker— queda una marca
 * entre corchetes, para que no se confunda con algo que el cliente escribió.
 * Algo tiene que quedar: si no quedara nada, el ciclo no tendría de qué
 * contestar y el cliente se quedaría esperando, cuando lo que corresponde es
 * decirle que por ahora solo por texto.
 */
/**
 * El `id` del botón o de la fila, cuando el mensaje fue uno.
 *
 * Es la contracara de `textoParaHistorial`: de un botón, el historial se
 * queda con el título —que es lo que el cliente diría— y el pendiente con el
 * `id` —que es lo que el atajo de T45 entiende—. Las dos mitades del mismo
 * toque, cada una donde sirve.
 */
function idDeLaRespuesta(mensaje: MensajeEntranteNormalizado): string | null {
  return mensaje.tipo === 'boton' || mensaje.tipo === 'lista' ? mensaje.idRespuesta : null;
}

export function textoParaHistorial(mensaje: MensajeEntranteNormalizado): string {
  switch (mensaje.tipo) {
    case 'texto':
      return mensaje.texto;
    case 'boton':
    case 'lista':
      return mensaje.titulo;
    case 'no_soportado':
      return `[el cliente mandó un mensaje de tipo ${mensaje.tipoOriginal}]`;
  }
}

/**
 * Anota un mensaje entrante: al historial y a la lista de pendientes.
 *
 * Devuelve si era un duplicado, y en ese caso **no deja nada**: ni historial ni
 * pendiente. Quien llama no tiene que encolar un job para un mensaje que ya se
 * atendió.
 */
export async function anotarEnBandeja(
  clave: ClaveConversacion,
  mensaje: MensajeEntranteNormalizado,
): Promise<{ duplicado: boolean }> {
  const alta = await agregarDelCliente(clave, {
    texto: textoParaHistorial(mensaje),
    waMessageId: mensaje.waMessageId,
  });

  if (alta.duplicado) return { duplicado: true };

  await redis
    .multi()
    .rpush(
      clavePendientes(clave),
      JSON.stringify({
        waMessageId: mensaje.waMessageId,
        sesionNueva: alta.sesionNueva,
        idRespuesta: idDeLaRespuesta(mensaje),
        enviadoEn: mensaje.enviadoEn?.getTime() ?? null,
        // La hora la toma este archivo, como ya la toma el historial con el
        // `en` de cada entrada: es el momento en que el mensaje entró, y no hay
        // nadie más arriba que lo sepa mejor.
        recibidoEn: Date.now(),
      }),
    )
    // El mismo vencimiento que el historial (D5b): un pendiente que nadie
    // atendió en 48 h es de una conversación que ya no existe.
    .expire(clavePendientes(clave), TTL_HISTORIAL_SEGUNDOS)
    .exec();

  return { duplicado: false };
}

/**
 * Lo que está esperando ser atendido, del más viejo al más nuevo.
 *
 * **Leer no consume.** Se borra recién cuando el ciclo terminó
 * (`quitarPendientes`): si se borrara acá y el proceso se cayera a mitad del
 * ciclo, ese mensaje no se contestaría nunca y el cliente quedaría esperando
 * (RNF-2). El precio del otro lado es que un corte justo entre el ciclo y el
 * borrado produce una respuesta repetida, y esa es la mejor de las dos.
 */
export async function leerPendientes(clave: ClaveConversacion): Promise<MensajePendiente[]> {
  const crudos = await redis.lrange(clavePendientes(clave), 0, -1);

  const pendientes: MensajePendiente[] = [];
  let ilegibles = 0;
  for (const crudo of crudos) {
    const leido = interpretar(crudo);
    if (leido === null) ilegibles += 1;
    else pendientes.push(leido);
  }

  if (ilegibles > 0) {
    // Sin el contenido: puede ser el id de un mensaje de un cliente.
    console.warn(
      `[bandeja] se saltearon ${ilegibles} pendientes que no se pudieron leer en ${clavePendientes(clave)}`,
    );
  }

  return pendientes;
}

/**
 * Da por atendidos los primeros `cuantos` pendientes.
 *
 * Se quita **por cantidad y no la lista entera**, porque mientras el ciclo
 * contestaba pueden haber entrado mensajes nuevos: borrar todo los perdería, y
 * su propio job ya está en la cola esperando atenderlos.
 */
export async function quitarPendientes(clave: ClaveConversacion, cuantos: number): Promise<void> {
  if (cuantos <= 0) return;

  await redis.ltrim(clavePendientes(clave), cuantos, -1);
}

function interpretar(crudo: string): MensajePendiente | null {
  try {
    const leido = esquemaPendiente.safeParse(JSON.parse(crudo));

    return leido.success ? leido.data : null;
  } catch {
    return null;
  }
}
