import type { MensajesDeClaude } from '../agent/claude.client';
import { crearRedactor } from '../agent/redactor';
import { armarSystemPrompt } from '../agent/systemPrompt';
import type { EntradaDelHistorial } from '../conversation/historial';
import type { RedaccionDelCorpus } from './juez';
import {
  BARBERIA_DEL_CORPUS,
  SERVICIOS_DEL_CORPUS,
  type MoldeDeHoy,
  type SituacionMedida,
} from './situaciones';

/**
 * La segunda vuelta para el corpus (R23): de una situación medida al pedido que
 * recibe el redactor de R19.
 *
 * **Por qué existe este archivo y no está en el `.cli.ts`.** Es traducción y no
 * cableado: qué prompt, qué historial y qué hechos recibe el modelo es
 * exactamente lo que puede estar mal sin que se vea —una corrida con el prompt
 * equivocado sale igual de prolija y no mide RF-1—, así que lleva tests.
 *
 * **El prompt sale de `armarSystemPrompt` y no de una copia reducida.** Es lo
 * que vuelve legítima la medición: lo que se le manda al modelo acá es lo mismo
 * que `elPromptDeLaVuelta` le manda en producción (R20), con la persona y los
 * ejemplos de R23 adentro. Un prompt propio para evaluar mediría un prompt que
 * no existe.
 *
 * **Y el reloj es el del recorrido medido**, no el de la corrida: los hechos
 * dicen *"el viernes"* porque así los calculó el código ese día, y con el
 * instante de hoy el prompt le contestaría que hoy es otro día.
 */

/** El system prompt de la situación, con la barbería del corpus. */
export function elPromptDelCorpus(situacion: SituacionMedida): string {
  return armarSystemPrompt({
    barberia: BARBERIA_DEL_CORPUS,
    servicios: SERVICIOS_DEL_CORPUS,
    ahora: situacion.contexto.ahora,
  });
}

/** Un segundo entre el mensaje del agente y el del cliente, como `contexto.ts`. */
const SEPARACION_MILISEGUNDOS = 1_000;

/**
 * El intercambio como lo leería el modelo: lo último que el cliente leyó y lo
 * que escribió después.
 *
 * Dos entradas y no diez: de las cinco situaciones, lo único que quedó medido
 * del historial es ese par (el resto ya había rotado de Redis cuando se miró,
 * y está declarado en el corpus). Inventar los ocho mensajes de alrededor
 * sería inventar la conversación.
 */
export function elHistorialDe(situacion: SituacionMedida): EntradaDelHistorial[] {
  const en = situacion.contexto.ahora.getTime();
  const loQueLeyo = situacion.contexto.ultimoQueLeyoElCliente;

  return [
    ...(loQueLeyo === null || loQueLeyo === undefined
      ? []
      : [{ rol: 'agente' as const, texto: loQueLeyo, en: en - SEPARACION_MILISEGUNDOS }]),
    { rol: 'cliente' as const, texto: situacion.mensajeDelCliente, en },
  ];
}

export interface PuertosDeLaRedaccionDelCorpus {
  mensajes: MensajesDeClaude;
  /** El modelo que redacta. Tiene que ser distinto del que juzga (R1). */
  modelo: string;
}

export function crearRedaccionDelCorpus(
  puertos: PuertosDeLaRedaccionDelCorpus,
): RedaccionDelCorpus {
  const redactar = crearRedactor(puertos);

  return async (situacion, molde: MoldeDeHoy) => {
    // Sin hechos no hay nada que redactar (RF-4.5). La línea ya lo garantiza
    // —un mensaje sin hechos es determinista— y acá queda cerrado por tipo.
    if (molde.hechos === undefined) return null;

    return redactar({
      promptBase: elPromptDelCorpus(situacion),
      resultado: molde.resultado,
      hechos: molde.hechos,
      mensajes: elHistorialDe(situacion),
    });
  };
}
