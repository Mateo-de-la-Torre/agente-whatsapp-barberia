import type { Agente, Ejecutor } from '../conversation/orchestrator';

/**
 * El maniquí que ocupa el lugar de Claude hasta T40.
 *
 * Existe para separar dos problemas que, mezclados, no se pueden probar: la
 * plomería del ciclo —¿se escribe el evento?, ¿una excepción deja al cliente sin
 * respuesta?— es determinista y tiene que dar lo mismo mil veces; el modelo es
 * variable por definición, cuesta plata por llamada y necesita red y una API key
 * que recién llega en T52.
 *
 * No se tira cuando llegue Claude: es lo que siguen usando los tests del ciclo y
 * lo que hace que el simulador (T31) arranque sin configurar nada.
 *
 * Decide **siempre lo mismo**, y a propósito es `listar_servicios`: la única
 * función del catálogo que no escribe nada ni toca la agenda. Un maniquí que
 * decidiera `crear_turno` dejaría turnos de prueba en la base de alguien.
 */
export const FUNCION_FALSA = 'listar_servicios';

/** Que se note en la conversación que del otro lado todavía no hay nadie. */
export const TEXTO_FALSO =
  'Soy una respuesta de prueba: el agente de verdad todavía no está conectado.';

export function agenteFalso(): Agente {
  return async () => ({
    tipo: 'funcion',
    origen: 'falso',
    funcion: FUNCION_FALSA,
    argumentos: {},
  });
}

/**
 * El ejecutor que ocupa el lugar de los de T35–T39. Devuelve `ok` siempre: los
 * resultados reales —`SLOT_OCUPADO`, `AGENDA_LLENA`— salen de ejecutar contra la
 * base, y eso es justamente lo que todavía no hay.
 */
export function ejecutorFalso(): Ejecutor {
  return async () => ({ resultado: 'ok', texto: TEXTO_FALSO });
}
