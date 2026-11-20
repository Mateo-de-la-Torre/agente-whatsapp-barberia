import type { Enviar } from '../conversation/orchestrator';
import type { MensajeParaMandar, TarjetaDeContacto } from '../messages/mensaje';
import { cadena, esObjeto } from './whatsapp.parser';
import { telefonoCanonico } from './telefono';

/**
 * El envío por la WhatsApp Cloud API (T44): lo que hace que el agente conteste
 * de verdad.
 *
 * Es el último maniquí que se va. Hasta acá el ciclo entero funcionaba —el
 * webhook, la cola, el agente, los ejecutores, los textos— y la respuesta se
 * imprimía en consola. Con esto, un mensaje del cliente entra por `whatsapp.routes.ts`
 * y la contestación le llega al teléfono.
 *
 * Dos cosas gobiernan este archivo:
 *
 * 1. **La forma del payload la fija Meta**, y está documentada en la sección 6
 *    del plan. Un `type` equivocado o un campo de más hace que WhatsApp rechace
 *    el mensaje entero, y en el teléfono eso se ve igual que un agente que no
 *    contesta. Por eso `armarPayload` se exporta aparte: la forma se verifica
 *    sin tocar la red.
 * 2. **Reintentar puede ser peor que fallar.** La Cloud API no tiene clave de
 *    idempotencia: si un mensaje salió y el reintento también, el cliente lee
 *    dos veces lo mismo. Así que solo se reintenta lo que Meta dijo que no
 *    procesó —ver `CODIGOS_QUE_SE_REINTENTAN`— y nunca un timeout.
 *
 * El `fetch` y la espera entran **por parámetro**, como la clave del SDK de
 * Claude en `claude.client.ts`: así no hay camino desde un test hasta la red ni
 * a una variable de entorno, y `npm test` corre sin configurar nada.
 */

/** La versión de la Graph API contra la que se escribió el payload del plan. */
export const VERSION_GRAPH = 'v21.0';

const BASE_GRAPH = 'https://graph.facebook.com';

/**
 * Lo que se espera a que Meta conteste. Es más generoso que los 8 s del modelo
 * porque acá no hay nadie mirando una pantalla: el cliente ya escribió y lo que
 * falta es que su mensaje salga.
 */
export const TIMEOUT_MILISEGUNDOS = 10_000;

/**
 * Lo que se espera a Meta para el aviso de “escribiendo” (T52i), mucho menos
 * que para un mensaje.
 *
 * El valor del aviso **se vence**: la espera que tapa dura 10 s, así que un
 * indicador que sale a los nueve llega para nada, y uno que saliera **después**
 * de la respuesta sería peor que no mandarlo —puntitos durante 25 segundos con
 * nadie escribiendo del otro lado—.
 */
export const TIMEOUT_AVISO_MILISEGUNDOS = 3_000;

/** Un reintento, igual que el cliente de Claude. Ver la nota de arriba. */
export const REINTENTOS = 1;

/** Lo que se espera antes del reintento. Corto: hay un cliente esperando. */
export const ESPERA_ENTRE_INTENTOS_MS = 500;

/**
 * Los errores que se reintentan, por `error.code` de la Graph API.
 *
 * **Los topes de Meta no llegan como HTTP 429**: llegan como HTTP 400 con el
 * código adentro del cuerpo, así que la decisión se toma por código y no por
 * status. Los cuatro son topes de velocidad —de la app, de la cuenta, del
 * número y del par emisor/destinatario—: el mensaje no se procesó y volver a
 * intentarlo en medio segundo es lo correcto.
 *
 * Los que **no** están y no es un olvido: `131026` (el número no recibe),
 * `131048` (bloqueo por calidad del número) y `131047` (la ventana de 24 h se
 * cerró y hace falta una plantilla, que es de la spec 006). Reintentar
 * cualquiera de esos tres da exactamente el mismo error.
 *
 * Procedencia: `restricciones-whatsapp.md`, sección de códigos de error.
 */
export const CODIGOS_QUE_SE_REINTENTAN: ReadonlySet<number> = new Set([
  4, // tope de llamadas de la app
  80007, // tope de la cuenta de WhatsApp Business
  130429, // tope de throughput del número
  131056, // demasiados mensajes a ese mismo destinatario
]);

/**
 * Un fallo que Meta reportó. Lleva lo necesario para entender qué pasó sin
 * tener que volver a mirar el cuerpo: el status, su `error.code` —que es lo que
 * se busca en la tabla de `restricciones-whatsapp.md`— y el `fbtrace_id`, que
 * es lo que Meta pide para rastrear un pedido en sus propios logs.
 *
 * El token **no** entra acá: este error termina en el log del ciclo.
 */
export class ErrorDeWhatsApp extends Error {
  constructor(
    readonly status: number,
    readonly codigo: number | null,
    readonly fbtraceId: string | null,
    deMeta: string | null,
  ) {
    super(
      `WhatsApp rechazó el mensaje (HTTP ${status}` +
        `${codigo === null ? '' : `, código ${codigo}`}): ${deMeta ?? 'sin detalle'}`,
    );
    this.name = 'ErrorDeWhatsApp';
  }
}

export interface PuertosDelEnvio {
  /** El token de la Graph API. Nunca se loguea ni viaja en el cuerpo. */
  accessToken: string;
  /**
   * El `phone_number_id` **de esta barbería**, que sale de
   * `Barberia.whatsappPhoneNumberId` y no de una variable de entorno: es el dato
   * por el que el webhook enruta el mensaje entrante, y es por inquilino.
   */
  phoneNumberId: string;
  /** Por omisión el `fetch` de Node 22. Entra por parámetro para los tests. */
  fetch?: typeof globalThis.fetch;
  /** La espera entre intentos. Por parámetro para no dormir en los tests. */
  esperar?: (ms: number) => Promise<void>;
}

/**
 * El payload que se le manda a Meta, con la forma de la sección 6 del plan.
 *
 * El texto va al cuerpo en los tres casos: es el mismo que se manda cuando no
 * hay nada interactivo, así que el cliente que no toca nada no se pierde nada
 * (RNF-5). Si llegaran lista y botones a la vez —hoy imposible, `componer` pone
 * una cosa o la otra— gana la lista, y hay un test que lo fija.
 */
export function armarPayload(
  telefono: string,
  mensaje: MensajeParaMandar,
): Record<string, unknown> {
  if (mensaje.lista !== undefined) {
    return {
      ...sobre(telefono),
      type: 'interactive',
      interactive: {
        type: 'list',
        body: { text: mensaje.texto },
        action: {
          button: mensaje.lista.boton,
          sections: mensaje.lista.secciones.map((seccion) => ({
            title: seccion.titulo,
            rows: seccion.filas.map((fila) => ({
              id: fila.id,
              title: fila.titulo,
              description: fila.descripcion,
            })),
          })),
        },
      },
    };
  }

  if (mensaje.botones !== undefined) {
    return {
      ...sobre(telefono),
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: mensaje.texto },
        action: {
          buttons: mensaje.botones.map((boton) => ({
            type: 'reply',
            reply: { id: boton.id, title: boton.titulo },
          })),
        },
      },
    };
  }

  // `preview_url: false` a propósito: varios textos llevan la dirección de la
  // barbería, y con la vista previa encendida WhatsApp le pega un mapa debajo a
  // un mensaje que ya es largo.
  return {
    ...sobre(telefono),
    type: 'text',
    text: { preview_url: false, body: mensaje.texto },
  };
}

/**
 * La tarjeta de contacto del barbero (RF-6.3), que es un **mensaje aparte**.
 *
 * Un payload `contacts` no tiene cuerpo de texto, así que la línea que explica
 * la derivación no puede viajar con él: son dos envíos, y el texto va primero
 * (ver `crearEnvioPorWhatsApp`).
 *
 * El teléfono del barbero también se canoniza, y no es un detalle: lo cargó una
 * persona en `Barberia.telefonoAdmin` y puede traer el 9, espacios o guiones
 * (D12). Un `wa_id` con cualquiera de esas cosas le llega al cliente como un
 * contacto que WhatsApp no reconoce. Meta pide `formatted_name` **y** al menos
 * otro campo del nombre, así que `first_name` lleva la primera palabra: con
 * cualquiera de los dos en blanco rechaza el mensaje.
 */
export function armarPayloadDeContacto(
  telefono: string,
  contacto: TarjetaDeContacto,
): Record<string, unknown> {
  const waId = telefonoCanonico(contacto.telefono);

  return {
    ...sobre(telefono),
    type: 'contacts',
    contacts: [
      {
        name: { formatted_name: contacto.nombre, first_name: primerNombre(contacto.nombre) },
        phones: [{ phone: `+${waId}`, type: 'CELL', wa_id: waId }],
      },
    ],
  };
}

/** El sobre de cualquier payload: a quién va, en la forma que Meta reconoce (D12). */
function sobre(telefono: string): Record<string, unknown> {
  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: telefonoCanonico(telefono),
  };
}

/** La primera palabra, o el nombre entero si es una sola. */
function primerNombre(nombre: string): string {
  return nombre.trim().split(/\s+/)[0] ?? nombre;
}

/**
 * El payload del aviso de “escribiendo”, con la forma de la doc de Meta (T52i).
 *
 * No lleva sobre: el destinatario sale del `wamid` del mensaje entrante, que
 * es el único dato que viaja. Y `status: 'read'` va **pegado** al indicador
 * porque la doc no documenta una forma de mandar uno sin el otro: el precio de
 * los puntitos son los tildes azules, y es una decisión tomada (T52i).
 */
export function armarPayloadDeEscritura(waMessageId: string): Record<string, unknown> {
  return {
    messaging_product: 'whatsapp',
    status: 'read',
    message_id: waMessageId,
    typing_indicator: { type: 'text' },
  };
}

/** Mostrarle al cliente que del otro lado se está escribiendo (T52i). */
export type AvisarQueEscribe = (phoneNumberId: string, waMessageId: string) => Promise<void>;

/**
 * El aviso de “escribiendo”, listo para pasarle al webhook.
 *
 * **No se ata a una barbería**, al revés que `crearEnvioPorWhatsApp`: lo llama
 * el webhook, que atiende los números de todas y recién con el mensaje en la
 * mano sabe a cuál le escribieron. El `phone_number_id` entra por llamada y es
 * el del mensaje entrante, que es exactamente el número al que el cliente le
 * escribió.
 *
 * **Nunca tira y nunca reintenta.** Es decorado: si no sale, el cliente espera
 * sin puntitos, que es lo que pasaba antes de T52i. Lo que no puede pasar es
 * que un indicador fallido le cueste la respuesta a alguien (RNF-2), y por eso
 * el error muere acá adentro en vez de subir al webhook. Reintentar tampoco
 * sirve: ver `TIMEOUT_AVISO_MILISEGUNDOS`.
 */
export function crearAvisoDeEscritura(puertos: {
  accessToken: string;
  fetch?: typeof globalThis.fetch;
}): AvisarQueEscribe {
  const pedir = puertos.fetch ?? globalThis.fetch;

  return async (phoneNumberId, waMessageId) => {
    try {
      await unIntento(
        pedir,
        `${BASE_GRAPH}/${VERSION_GRAPH}/${phoneNumberId}/messages`,
        puertos.accessToken,
        armarPayloadDeEscritura(waMessageId),
        TIMEOUT_AVISO_MILISEGUNDOS,
      );
    } catch (error) {
      // Sin el `wamid` ni el número: lo único accionable es que Meta lo
      // rechazó, y el candidato número uno es la versión de la Graph API
      // —`VERSION_GRAPH` es anterior a que el indicador existiera—.
      console.warn(
        `[whatsapp] no se pudo mostrar que el agente está escribiendo: ${describir(error)}`,
      );
    }
  };
}

/**
 * El envío de verdad, listo para pasarle al ciclo como puerto `Enviar`.
 *
 * Se arma **una vez por barbería**: el `phone_number_id` queda atado acá, así
 * `Enviar` sigue llevando `(telefono, mensaje)` y el ciclo no se enteró de que
 * el proyecto es multi-tenant.
 */
export function crearEnvioPorWhatsApp(puertos: PuertosDelEnvio): Enviar {
  const pedir = puertos.fetch ?? globalThis.fetch;
  const esperar =
    puertos.esperar ?? ((ms: number) => new Promise<void>((listo) => setTimeout(listo, ms)));
  const url = `${BASE_GRAPH}/${VERSION_GRAPH}/${puertos.phoneNumberId}/messages`;

  const mandar = async (payload: Record<string, unknown>): Promise<void> => {
    for (let intento = 0; ; intento += 1) {
      try {
        const wamid = await unIntento(pedir, url, puertos.accessToken, payload);

        // Ni el teléfono ni el token: el `wamid` es lo único con lo que se puede
        // rastrear un mensaje, y es lo único que hace falta. Mismo criterio que
        // el log del barbero en T28.
        console.log(
          `[whatsapp] salió un mensaje ${String(payload.type)} · ${wamid ?? 'sin wamid'}`,
        );

        return;
      } catch (error) {
        if (intento >= REINTENTOS || !seReintenta(error)) throw error;

        console.warn(`[whatsapp] falló el envío y se reintenta una vez: ${describir(error)}`);
        await esperar(ESPERA_ENTRE_INTENTOS_MS);
      }
    }
  };

  return async (telefono, mensaje) => {
    await mandar(armarPayload(telefono, mensaje));

    // La tarjeta va **después** y es best-effort —T47—. Después porque si
    // fuera primero y el texto fallara, el cliente recibiría un contacto sin
    // ninguna explicación. Y best-effort porque el texto ya dijo el número
    // escrito (RNF-5): si esto tirara, el ciclo lo tomaría por un mensaje que
    // no salió y le agregaría un "se me complicó algo" a un cliente que ya
    // leyó su respuesta y ya quedó mudo por 12 h (RF-6.5).
    if (mensaje.contacto === undefined) return;

    try {
      await mandar(armarPayloadDeContacto(telefono, mensaje.contacto));
    } catch (error) {
      console.warn(
        `[whatsapp] el mensaje salió pero la tarjeta de contacto no: ${describir(error)}`,
      );
    }
  };
}

/** Un POST. Devuelve el `wamid` si vino, y tira `ErrorDeWhatsApp` si Meta rechazó. */
async function unIntento(
  pedir: typeof globalThis.fetch,
  url: string,
  accessToken: string,
  payload: Record<string, unknown>,
  timeoutMs = TIMEOUT_MILISEGUNDOS,
): Promise<string | null> {
  const respuesta = await pedir(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    // Sin esto, un Meta que no contesta deja el job colgado y el lock de la
    // conversación tomado.
    signal: AbortSignal.timeout(timeoutMs),
  });

  const cuerpo = await leerJson(respuesta);

  if (!respuesta.ok) throw errorDeLaRespuesta(respuesta.status, cuerpo);

  // El mensaje salió: el 200 lo dice. Que no venga el `wamid` no es un fallo,
  // porque nadie lo necesita para contestar: sirve para rastrear.
  const mensajes = esObjeto(cuerpo) ? cuerpo.messages : undefined;
  const primero = Array.isArray(mensajes) ? mensajes[0] : undefined;

  return (esObjeto(primero) ? cadena(primero.id) : undefined) ?? null;
}

/**
 * El cuerpo, si es JSON. Un 502 de un proxy delante de Meta devuelve HTML, y
 * explotar al leerlo perdería el error de verdad.
 */
async function leerJson(respuesta: Response): Promise<unknown> {
  try {
    return await respuesta.json();
  } catch {
    return undefined;
  }
}

function errorDeLaRespuesta(status: number, cuerpo: unknown): ErrorDeWhatsApp {
  const error = esObjeto(cuerpo) && esObjeto(cuerpo.error) ? cuerpo.error : undefined;
  const codigo = typeof error?.code === 'number' ? error.code : null;

  return new ErrorDeWhatsApp(
    status,
    codigo,
    (error === undefined ? undefined : cadena(error.fbtrace_id)) ?? null,
    (error === undefined ? undefined : cadena(error.message)) ?? null,
  );
}

/**
 * Solo lo que Meta contestó, y solo si dijo que no lo procesó.
 *
 * Un timeout o una conexión cortada **no** se reintentan: son los únicos casos
 * en los que el mensaje puede haber salido igual, y duplicarle la respuesta al
 * cliente es peor que que el ciclo registre el fallo y le avise (RNF-2).
 */
function seReintenta(error: unknown): boolean {
  if (!(error instanceof ErrorDeWhatsApp)) return false;

  return (
    error.status >= 500 || (error.codigo !== null && CODIGOS_QUE_SE_REINTENTAN.has(error.codigo))
  );
}

/** Para el log del reintento: sin el cuerpo del mensaje y sin el token. */
function describir(error: unknown): string {
  return error instanceof ErrorDeWhatsApp
    ? `HTTP ${error.status}, código ${error.codigo ?? 'sin código'}`
    : 'un fallo de red';
}
