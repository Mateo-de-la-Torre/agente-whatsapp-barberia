// Tipos compartidos del proyecto (ej. el payload del webhook de WhatsApp,
// el resultado de una llamada a function calling).

/**
 * Qué conversación es: una barbería y el cliente que le escribe.
 *
 * El cliente se identifica por **teléfono y no por `Cliente.id`** porque cuando
 * el mensaje entra todavía puede no haber una fila en Postgres —la crea el
 * orquestador— y el webhook no toca la base (plan, paso 5 del POST). El
 * teléfono, en cambio, viene en el mensaje y ya es único por D12.
 *
 * El teléfono llega **en forma canónica**, tal como lo devuelve
 * `telefonoCanonico`. Nadie lo vuelve a normalizar: eso se hace una sola vez, en
 * el borde, cuando el parser lee el payload de Meta.
 */
export interface ClaveConversacion {
  barberiaId: string;
  telefono: string;
}

/**
 * Lo que tiene todo mensaje entrante, venga de donde venga.
 *
 * Los cuatro campos son los que hacen falta antes de leer una sola palabra:
 * `phoneNumberId` resuelve la barbería, `waMessageId` deduplica los reintentos
 * de Meta (D5), `telefono` identifica a quien escribe —ya en forma canónica
 * (D12), porque si saliera crudo cada consumidor tendría que acordarse de
 * normalizarlo y el día que uno se olvide el barbero deja de ser reconocido
 * como administrador (RF-6.12)— y `enviadoEn` dice si el mensaje es de ahora o
 * de hace cinco días (T52c).
 */
interface MensajeEntranteBase {
  /** `metadata.phone_number_id`: el número de WhatsApp al que le escribieron. */
  phoneNumberId: string;
  /** El `id` del mensaje en Meta. Clave de deduplicación. */
  waMessageId: string;
  /** El remitente en forma canónica, tal como lo devuelve `telefonoCanonico`. */
  telefono: string;
  /**
   * Cuándo lo mandó el cliente, según el `timestamp` de Meta. `null` cuando el
   * payload no lo trajo o no se entendió, y entonces se trata como recién
   * llegado (T52c).
   *
   * Es la hora de **Meta y no la nuestra**, a propósito: es el único dato que
   * distingue un mensaje fresco de uno que Meta retuvo horas o días, porque
   * nuestra hora de recepción es "ahora" para los dos. La nuestra también hace
   * falta, para la ventana que junta los mensajes seguidos, y vive aparte en el
   * pendiente de la bandeja: cada una mide lo que la otra no puede.
   */
  enviadoEn: Date | null;
}

/**
 * Un mensaje entrante ya normalizado: lo único que el resto del sistema ve de
 * un mensaje, haya entrado por el webhook de Meta o por el simulador (D16).
 *
 * Es una unión discriminada por `tipo` y no un objeto con todo opcional, para
 * que no exista el estado imposible de un texto con `idRespuesta` o de una
 * respuesta de botón sin `id`: el que la consume tiene que mirar el `tipo`.
 */
export type MensajeEntranteNormalizado =
  | (MensajeEntranteBase & {
      tipo: 'texto';
      /** El cuerpo del mensaje, sin los espacios de los extremos. Nunca vacío. */
      texto: string;
    })
  | (MensajeEntranteBase & {
      tipo: 'boton';
      /** El `id` que escribimos nosotros al armar el botón: `confirmar`, `cambiar`… */
      idRespuesta: string;
      /** Lo que el cliente vio escrito en el botón. Decorativo: decide el `id`. */
      titulo: string;
    })
  | (MensajeEntranteBase & {
      tipo: 'lista';
      /** El `id` de la fila elegida, con el prefijo que pone `compose.ts` (`srv:`…). */
      idRespuesta: string;
      /** El título de la fila. Decorativo: decide el `id`. */
      titulo: string;
    })
  | (MensajeEntranteBase & {
      tipo: 'no_soportado';
      /** El `type` de Meta, para el log y para el mensaje de "solo por texto". */
      tipoOriginal: string;
    });
