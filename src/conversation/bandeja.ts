import { z } from 'zod';
import { redis } from '../db/redis';
import type { ClaveConversacion, MensajeEntranteNormalizado } from '../types';
import { agregarDelCliente, TTL_HISTORIAL_SEGUNDOS } from './historial';

/**
 * La bandeja de entrada de una conversación: qué entra y qué queda esperando.
 *
 * Son las dos cosas que el webhook hace antes de encolar: **reservar** el
 * `waMessageId` —que es lo que hace que un reintento de Meta no se conteste dos
 * veces— y anotar el mensaje como **pendiente**, con su texto adentro.
 *
 * **Lo que el webhook ya no hace es escribir el historial** (RF-5.1 de la 007).
 * Lo escribe el ciclo, con `anotarEnElHistorial`, adentro del lock y justo
 * antes de atender. El motivo está medido en R7: con el webhook escribiendo al
 * llegar había **dos escritores** del historial sin nada que los coordinara, y
 * un mensaje que entraba mientras el ciclo corría quedaba delante de la
 * respuesta al mensaje anterior. Para el modelo, el pedido nuevo del cliente
 * figuraba ya atendido. Ordenar al leer no arreglaba nada —la lista ya estaba
 * en orden cronológico; el desorden era conversacional—, así que lo que se
 * movió fue el lado que escribe.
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
   * Lo que el cliente diría si lo hubiera escrito, que es lo que va al
   * historial (ver `textoParaHistorial`). **Viaja acá porque el historial lo
   * escribe el ciclo y no el webhook** (RF-5.1): entre que el mensaje llega y
   * que se atiende, el pendiente es el único lugar donde está.
   *
   * **Opcional, y no es cosmético:** al desplegar esto, los pendientes que ya
   * están en Redis vienen sin él y sus mensajes **ya están** en el historial,
   * escritos por el webhook de la versión anterior. Un campo obligatorio los
   * volvería ilegibles y esos clientes no recibirían respuesta nunca (RNF-2).
   * Es el mismo cuidado que `idRespuesta` acá abajo y que el esquema del
   * historial tomó en T40. Quien no lo trae ya está anotado: se saltea.
   */
  texto?: string;
  /**
   * Este mensaje arrancó una conversación. Lo necesita `state.ts` para resetear
   * los contadores (T27). En el job no puede viajar —su payload son la barbería
   * y el teléfono, y nada más—, y agregárselo haría que dos jobs de la misma
   * conversación dejen de ser intercambiables.
   *
   * **Opcional desde RF-5.1, y lo escribe el que puede saberlo.** Lo sabe el
   * alta en el historial (T24), que antes pasaba acá y ahora pasa en el ciclo:
   * los pendientes nuevos no lo traen y la señal sale de `anotarEnElHistorial`.
   * Los de la versión anterior sí lo traen, y como esos no se vuelven a anotar,
   * su campo es la única fuente que les queda.
   */
  sesionNueva?: boolean;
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
  texto: z.string().min(1).optional(),
  sesionNueva: z.boolean().optional(),
  idRespuesta: z.string().min(1).nullish(),
  enviadoEn: z.number().positive().nullish(),
  recibidoEn: z.number().positive().nullish(),
});

/** Lo pendiente de atender de una conversación. */
function clavePendientes({ barberiaId, telefono }: ClaveConversacion): string {
  return `pend:${barberiaId}:${telefono}`;
}

/**
 * La reserva de un mensaje que entró. No lleva la barbería, por el mismo motivo
 * que la del historial: el `id` de Meta es único en toda la plataforma.
 *
 * **Son dos reservas y no una, y la diferencia importa.** Esta contesta "¿ya lo
 * recibimos?" y es la que hace que un reintento de Meta no encole un segundo
 * job. La del historial (`msg:`, en `historial.ts`) contesta "¿ya lo
 * anotamos?". Antes de RF-5.1 las dos preguntas se hacían en el mismo
 * instante y una sola clave alcanzaba; ahora los dos momentos están separados
 * por el lock y por un ciclo que puede caerse en el medio, así que cada
 * pregunta necesita la suya. La del historial es, de paso, lo que hace que
 * anotar sea idempotente: un ciclo que explota deja su pendiente para el job
 * siguiente, y ese mensaje no se anota dos veces.
 */
function claveRecibido(waMessageId: string): string {
  return `recibido:${waMessageId}`;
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
 * Anota un mensaje entrante en la lista de pendientes, con su texto adentro.
 *
 * Devuelve si era un duplicado, y en ese caso **no deja nada**. Quien llama no
 * tiene que encolar un job para un mensaje que ya se atendió.
 *
 * La reserva va **antes** de anotar y no después: si el reintento de Meta
 * llegara a la lista, el agente le contestaría dos veces a quien escribió una
 * (caso límite de la spec). El precio del otro lado es que un corte justo en el
 * medio pierde el mensaje habiéndolo reservado, y esa es la mejor de las dos.
 *
 * **No escribe el historial.** Eso es `anotarEnElHistorial`, y lo llama el
 * ciclo: ver el encabezado del archivo y RF-5.1.
 */
export async function anotarEnBandeja(
  clave: ClaveConversacion,
  mensaje: MensajeEntranteNormalizado,
): Promise<{ duplicado: boolean }> {
  const reservado = await redis.set(
    claveRecibido(mensaje.waMessageId),
    '1',
    'EX',
    TTL_HISTORIAL_SEGUNDOS,
    'NX',
  );
  if (reservado === null) return { duplicado: true };

  await redis
    .multi()
    .rpush(
      clavePendientes(clave),
      JSON.stringify({
        waMessageId: mensaje.waMessageId,
        texto: textoParaHistorial(mensaje),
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
 * Pasa al historial los mensajes que estaban esperando, y dice si alguno
 * arrancó la sesión.
 *
 * **Es el otro lado de RF-5.1**, y el único escritor del historial del lado del
 * cliente. La llama `procesarBandeja` adentro del lock, justo antes del ciclo:
 * adentro, para que nadie más esté escribiendo; y antes, porque el ciclo lee el
 * historial para armar el contexto y un mensaje anotado después dejaría al
 * agente contestando sin saber qué le dijeron.
 *
 * Se saltea el pendiente que no trae `texto`, que es el de la versión anterior:
 * su mensaje ya está en el historial. Y el que sí lo trae puede estar anotado
 * igual, si un ciclo anterior se cayó después de anotarlo; de eso se encarga la
 * deduplicación de `agregarDelCliente`, que para esto es exactamente lo que
 * hace falta.
 */
export async function anotarEnElHistorial(
  clave: ClaveConversacion,
  pendientes: readonly MensajePendiente[],
): Promise<{ sesionNueva: boolean }> {
  let sesionNueva = false;

  // En serie y no en paralelo: el orden del historial es lo que se está
  // arreglando, y `Promise.all` lo dejaría a gusto de Redis.
  for (const pendiente of pendientes) {
    if (pendiente.texto === undefined) continue;

    const alta = await agregarDelCliente(clave, {
      texto: pendiente.texto,
      waMessageId: pendiente.waMessageId,
    });
    // Solo la primera escritura de una conversación puede anunciarla, así que
    // alcanza con que **una** lo haga: es la misma regla que ya aplicaba
    // `procesarBandeja` sobre el campo del pendiente.
    if (!alta.duplicado && alta.sesionNueva) sesionNueva = true;
  }

  return { sesionNueva };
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
