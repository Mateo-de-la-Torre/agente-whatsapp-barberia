import type { MensajeEntranteNormalizado } from '../types';
import { telefonoCanonico } from './telefono';

/**
 * Normalización del payload de los webhooks de Meta (paso 4 del POST).
 *
 * Este es el único archivo que mira el payload crudo. Lo que entra ya pasó la
 * firma, así que es auténtico, pero auténtico no quiere decir que tenga la
 * forma que esperamos: por el mismo webhook llegan los acuses de entrega de los
 * mensajes que mandamos nosotros, tipos de mensaje que este sistema no atiende,
 * y campos que la Graph API suma sin avisar. De acá sale una lista de
 * `MensajeEntranteNormalizado` y nada más.
 *
 * **Nunca tira y nunca procesa a medias.** Una excepción acá se lleva puesta la
 * tanda entera —Meta agrupa varios mensajes, y hasta varios números, en un solo
 * POST— y encima deja a Meta reintentando el mismo payload para siempre. Así
 * que un mensaje que no se entiende se descarta solo, sin arrastrar a los que
 * vinieron con él.
 *
 * La regla de qué se descarta y qué sale marcado como no soportado es una sola:
 * **se descarta lo que no se puede ni contestar ni deduplicar**, o sea lo que no
 * tiene `phone_number_id`, `id` o un remitente normalizable. Todo lo demás sale,
 * en el peor caso como `no_soportado`, porque ningún mensaje del cliente puede
 * quedar sin respuesta (RNF-2) y el silencio no es una respuesta.
 *
 * Lo que decide qué hacer con cada uno es el orquestador: acá no se contesta, no
 * se guarda y no se encola nada.
 */

/** El único `field` al que estamos suscritos. Los demás no traen mensajes. */
const CAMPO_MENSAJES = 'messages';

// Una lista también entra acá, y está bien: el único uso que tiene este
// predicado es leerle un campo a lo que devuelve, y una lista no tiene ninguno
// de los campos que buscamos. Descartarla aparte era una condición que ningún
// test podía distinguir, porque el chequeo del campo que viene después la
// alcanza igual.
export function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null;
}

/** El valor si es una cadena con algo adentro. Una cadena vacía no identifica nada. */
export function cadena(valor: unknown): string | undefined {
  return typeof valor === 'string' && valor.length > 0 ? valor : undefined;
}

/** Los campos comunes, ya validados, de un mensaje que se puede contestar. */
type Base = Pick<
  MensajeEntranteNormalizado,
  'phoneNumberId' | 'waMessageId' | 'telefono' | 'enviadoEn'
>;

/**
 * Cuándo lo mandó el cliente: el `timestamp` de Meta, en segundos unix.
 *
 * Devuelve `null` cuando no vino o no se entiende, y eso **no descarta el
 * mensaje**: la regla de este archivo es que se descarta lo que no se puede ni
 * contestar ni deduplicar, y sin la hora el mensaje se contesta igual. Río
 * abajo un `null` se trata como recén llegado (`src/domain/atraso.ts`).
 *
 * Acepta la cadena que manda Meta y también el número: la Graph API ya cambió
 * de tipo otros campos del payload, y la tolerancia acá no cuesta nada. Un cero
 * o un negativo no son una hora de envío, son un payload que no entendemos.
 */
function cuandoLoMando(valor: unknown): Date | null {
  const segundos = typeof valor === 'number' ? valor : Number(cadena(valor));
  if (!Number.isFinite(segundos) || segundos <= 0) return null;

  return new Date(segundos * 1000);
}

function noSoportado(base: Base, tipoOriginal: string): MensajeEntranteNormalizado {
  return { ...base, tipo: 'no_soportado', tipoOriginal };
}

/**
 * Los mensajes de un payload de Meta, en el orden en que vinieron.
 *
 * Devuelve una lista vacía cuando el payload no trae ninguno: es el caso de los
 * acuses de entrega (`value.statuses`), que llegan por este mismo webhook. Si no
 * se distinguieran, el agente terminaría contestándole a sus propias respuestas,
 * porque el `recipient_id` de un acuse parece un remitente.
 */
export function parsearPayload(cuerpo: unknown): MensajeEntranteNormalizado[] {
  const mensajes: MensajeEntranteNormalizado[] = [];
  if (!esObjeto(cuerpo) || !Array.isArray(cuerpo.entry)) return mensajes;

  for (const entrada of cuerpo.entry) {
    if (!esObjeto(entrada) || !Array.isArray(entrada.changes)) continue;

    for (const cambio of entrada.changes) {
      if (!esObjeto(cambio) || cambio.field !== CAMPO_MENSAJES) continue;

      const valor = cambio.value;
      if (!esObjeto(valor)) continue;

      // Sin barbería no hay a quién atribuirle el mensaje ni con qué número
      // contestarle: es preferible perderlo que atenderlo con la equivocada.
      const metadata = valor.metadata;
      const phoneNumberId = esObjeto(metadata) ? cadena(metadata.phone_number_id) : undefined;
      if (phoneNumberId === undefined) continue;

      // Un `value` sin `messages` es un acuse de entrega, o un aviso de los que
      // Meta manda por el mismo campo. No hay nada que normalizar.
      if (!Array.isArray(valor.messages)) continue;

      for (const crudo of valor.messages) {
        const mensaje = normalizar(crudo, phoneNumberId);
        if (mensaje !== undefined) mensajes.push(mensaje);
      }
    }
  }

  return mensajes;
}

function normalizar(crudo: unknown, phoneNumberId: string): MensajeEntranteNormalizado | undefined {
  if (!esObjeto(crudo)) return undefined;

  const waMessageId = cadena(crudo.id);
  const remitente = cadena(crudo.from);
  // Sin `id` el mensaje se volvería a procesar en cada reintento de Meta (D5), y
  // sin remitente no hay a quién contestarle.
  if (waMessageId === undefined || remitente === undefined) return undefined;

  let telefono: string;
  try {
    telefono = telefonoCanonico(remitente);
  } catch {
    // `telefonoCanonico` tira con una entrada que no es un teléfono
    // internacional. A un remitente así no se le puede contestar ni comparar
    // contra el `telefonoAdmin` de la barbería (RF-6.12): no sirve de nada.
    return undefined;
  }

  const base: Base = {
    phoneNumberId,
    waMessageId,
    telefono,
    enviadoEn: cuandoLoMando(crudo.timestamp),
  };
  // El `type` es lo que Meta dice que mandó. Si no viniera, el mensaje igual se
  // contesta: el cliente escribió algo y merece una respuesta.
  const tipoOriginal = cadena(crudo.type) ?? 'desconocido';

  if (tipoOriginal === 'text') {
    const texto = esObjeto(crudo.text) ? cadena(crudo.text.body)?.trim() : undefined;
    // Un texto vacío no se puede mandar desde WhatsApp, así que esto es un
    // payload que no entendemos. Sale como no soportado y no como un texto
    // vacío, que es lo que la API de Claude rechaza.
    if (texto === undefined || texto.length === 0) return noSoportado(base, tipoOriginal);
    return { ...base, tipo: 'texto', texto };
  }

  if (tipoOriginal === 'interactive') return interactivo(crudo.interactive, base);

  // Audio, imagen, sticker, ubicación, documento, contacto, el `button` de las
  // quick replies de plantilla y lo que Meta agregue mañana. El caso límite de
  // la spec pide contestar que por ahora solo se atiende por texto, y no derivar;
  // de eso se encarga el orquestador con el `tipoOriginal` en la mano.
  return noSoportado(base, tipoOriginal);
}

/**
 * El `id` de la fila o del botón que tocó el cliente. Lo escribimos nosotros al
 * armar el mensaje, así que `shortcuts.ts` lo resuelve sin pasar por Claude (D6).
 */
function interactivo(bruto: unknown, base: Base): MensajeEntranteNormalizado {
  if (!esObjeto(bruto)) return noSoportado(base, 'interactive');

  const subtipo = cadena(bruto.type);
  if (subtipo === undefined) return noSoportado(base, 'interactive');
  // Los formularios (`nfm_reply`) y lo que Meta sume después. Va el subtipo y no
  // `interactive`, que en un log no dice nada.
  if (subtipo !== 'list_reply' && subtipo !== 'button_reply') return noSoportado(base, subtipo);

  const respuesta = bruto[subtipo];
  if (!esObjeto(respuesta)) return noSoportado(base, subtipo);

  // El cliente tocó algo, así que callarse rompe RNF-2; pero sin el `id` no hay
  // forma de saber qué eligió.
  const idRespuesta = cadena(respuesta.id);
  if (idRespuesta === undefined) return noSoportado(base, subtipo);

  // El título es lo que se guarda en el historial como lo que dijo el cliente;
  // la decisión la toma el `id`. Si no viniera, no se pierde nada.
  const titulo = cadena(respuesta.title) ?? '';

  if (subtipo === 'list_reply') return { ...base, tipo: 'lista', idRespuesta, titulo };
  return { ...base, tipo: 'boton', idRespuesta, titulo };
}
