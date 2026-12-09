import { anotarEnBandeja } from '../conversation/bandeja';
import { procesarBandeja, type ResultadoDeLaBandeja } from '../conversation/inbox.worker';
import type { ResultadoDelCiclo } from '../conversation/orchestrator';
import type { ClaveConversacion, MensajeEntranteNormalizado } from '../types';

/**
 * El borde del simulador: meter un mensaje al circuito y esperar la respuesta.
 *
 * En producción esto está repartido entre dos procesos —el webhook anota el
 * mensaje y contesta 200, el worker junta lo pendiente y dispara el ciclo—, y
 * entre los dos está la cola. Acá no hace falta ninguna de las dos mitades
 * sueltas: una consola manda un mensaje por vez y espera, así que el simulador
 * hace las dos cosas seguidas, sin pasar por BullMQ.
 *
 * Lo que sí usa es **exactamente la misma mecánica**: `anotarEnBandeja` (T30)
 * para la deduplicación y el historial, y `procesarBandeja` (T30) para el lock,
 * la señal de sesión nueva y el descarte de lo pendiente. Esa es la razón por la
 * que D16 dice que el simulador no duplica nada: si tuviera su propia versión de
 * este orden, el día que cambie el de producción el simulador seguiría andando y
 * mentiría, que es lo peor que puede hacer una herramienta de prueba.
 *
 * La cola, en cambio, se saltea a propósito: lo que la cola aporta es el
 * reintento ante un fallo y el 200 inmediato de RNF-1, y ninguna de las dos
 * cosas tiene sentido frente a alguien que está mirando la consola. Un ciclo que
 * explota acá tiene que explotar a la vista, no reintentarse en silencio.
 */

/** Lo que el simulador necesita del orquestador. Es el mismo puerto del worker. */
export interface PuertosDeLaSesion {
  correrCiclo: (
    clave: ClaveConversacion,
    ciclo: {
      sesionNueva: boolean;
      idRespuesta: string | null;
      ahora: Date;
      /** La hora de Meta del último mensaje (T52c). En la consola, siempre ahora. */
      enviadoEn: Date | null;
    },
  ) => Promise<ResultadoDelCiclo>;
}

export type ResultadoDeLaSesion =
  | { tipo: 'ciclo'; resultado: ResultadoDelCiclo; mensajes: number }
  /** Ese `waMessageId` ya lo habíamos recibido: no se procesa de nuevo (T24). */
  | { tipo: 'duplicado' }
  /**
   * Se anotó pero no se llegó a correr el ciclo. Pasa de verdad cuando el
   * servidor está corriendo contra la misma Redis: el lock de la conversación lo
   * tiene él, o ya se llevó lo pendiente. Se informa en vez de tragárselo,
   * porque desde afuera se vería igual que un simulador roto.
   */
  | { tipo: 'sin_ciclo'; estado: Exclude<ResultadoDeLaBandeja['estado'], 'procesado'> };

export async function procesarMensaje(
  barberiaId: string,
  mensaje: MensajeEntranteNormalizado,
  puertos: PuertosDeLaSesion,
): Promise<ResultadoDeLaSesion> {
  const clave: ClaveConversacion = { barberiaId, telefono: mensaje.telefono };

  // Anotar antes de procesar, como el webhook (T30): es lo que deja el mensaje
  // pendiente, y sin pendiente no hay nada que atender. Al historial lo pasa
  // `procesarBandeja`, acá abajo, adentro del lock (RF-5.1).
  const { duplicado } = await anotarEnBandeja(clave, mensaje);
  if (duplicado) return { tipo: 'duplicado' };

  // `procesarBandeja` descarta lo que el ciclo devuelve, porque al worker no le
  // hace falta. Al simulador sí: en qué rama terminó el ciclo es justamente lo
  // que en WhatsApp no se puede ver. Se junta en una lista y no en una variable
  // para no tener que convencer al compilador de que el callback corrió.
  const ciclos: ResultadoDelCiclo[] = [];
  const bandeja = await procesarBandeja(clave, {
    correrCiclo: async (claveDelCiclo, datos) => {
      ciclos.push(await puertos.correrCiclo(claveDelCiclo, datos));
    },
  });

  if (bandeja.estado !== 'procesado') return { tipo: 'sin_ciclo', estado: bandeja.estado };

  const resultado = ciclos.at(0);
  if (resultado === undefined) {
    // No puede pasar: `procesado` significa que el ciclo corrió. Si pasara,
    // callarse sería peor que tirar.
    throw new Error('la bandeja informó un ciclo procesado pero el ciclo no dejó resultado');
  }

  return { tipo: 'ciclo', resultado, mensajes: bandeja.mensajes };
}
