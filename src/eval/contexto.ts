import type { EntradaDelHistorial } from '../conversation/historial';
import type { ContextoDelAgente } from '../conversation/orchestrator';
import type { BarberiaDelMensaje } from '../conversation/remitente';
import type { PropuestaPendiente } from '../conversation/state';
import type { CasoDeEvaluacion } from './casos';

/**
 * De un caso de T50 al contexto que recibe el agente (T51).
 *
 * El lote **no pasa por el ciclo**: le habla al puerto `Agente` directo, que es
 * una función sin efectos —`crearAgenteDeClaude` solo lee los datos de la
 * barbería y llama a la API—. Lo que el ciclo haría además es escribir: un
 * `Cliente` por teléfono nuevo, una `Conversacion`, un `EventoAgente` por caso,
 * y los turnos de verdad que dejarían los `confirmar_turno`. Con 38 casos eso
 * es basura en la base, casos que se pisan entre sí —un turno tomado en el caso
 * 12 le cambia la disponibilidad al 30— y una segunda corrida que ya no mide lo
 * mismo. RF-6.7 habla de **mapear a una acción**, no de ejecutarla.
 *
 * Armar el contexto a mano es además lo que vuelve gratis el contexto previo:
 * el intercambio se escribe en memoria y la única llamada que se paga es la del
 * mensaje que se mide.
 */

/**
 * El cliente con el que se mide. No existe en la base y no hace falta que
 * exista: el agente no lo lee —`armarSystemPrompt` no recibe el cliente— y
 * dárselo de alta sería justamente la fila de basura que el lote evita.
 *
 * Va **sin nombre** a propósito: con uno puesto, los casos de
 * `registrar_nombre` estarían midiendo a un cliente que ya se presentó.
 */
const CLIENTE_DE_EVALUACION = { id: 'cliente-de-evaluacion', nombre: null };

/** Un segundo entre mensaje y mensaje, como una conversación cualquiera. */
const SEPARACION_MILISEGUNDOS = 1_000;

export interface DatosDelContexto {
  barberia: BarberiaDelMensaje;
  /** El mismo instante para todos los casos de la corrida, así se comparan. */
  ahora: Date;
  /**
   * La propuesta para los casos que la declaran, resuelta contra el seed.
   *
   * `null` cuando no se pudo armar: entonces el caso no se mide y se dice por
   * qué, en vez de preguntarle al modelo algo que no puede resolver.
   */
  propuesta: PropuestaPendiente | null;
}

export function armarContexto(caso: CasoDeEvaluacion, datos: DatosDelContexto): ContextoDelAgente {
  const previos = caso.previos ?? [];
  const mensajes: EntradaDelHistorial[] = [
    ...previos.map((previo) => ({ rol: previo.rol, texto: previo.texto, en: 0 })),
    { rol: 'cliente' as const, texto: caso.texto, en: 0 },
  ].map((mensaje, posicion, todos) => ({
    ...mensaje,
    // Hacia atrás desde `ahora`: el último es el que se está mandando. El
    // historial los guarda así y el orden es lo único que el modelo ve.
    en: datos.ahora.getTime() - (todos.length - 1 - posicion) * SEPARACION_MILISEGUNDOS,
  }));

  return {
    barberia: datos.barberia,
    cliente: CLIENTE_DE_EVALUACION,
    estado: {
      id: 'conversacion-de-evaluacion',
      derivada: false,
      derivadaHasta: null,
      repreguntas: 0,
      // Ningún caso de T50 supone que ya se le ofreció un turno y no avanzó
      // (RF-6.10): la marca puesta cambiaría el prompt de los 38.
      turnoOfrecido: false,
      // Solo a quien la declaró. Dársela a los demás le diría al modelo que hay
      // un turno esperando el sí donde el caso no lo supone.
      propuesta: caso.requiere === 'propuesta' ? datos.propuesta : null,
      horariosOfrecidos: null,
      turnoDelQueHablamos: null,
      mudanza: null,
    },
    mensajes,
    ahora: datos.ahora,
    // Sin respuesta tocada: con un `idRespuesta`, `crearAgenteConAtajos`
    // contesta sin llamar al modelo y el caso mediría el atajo.
    idRespuesta: null,
  };
}

/**
 * Para qué servicio es la propuesta que hay que armar, leído del propio caso.
 *
 * El conjunto no puede nombrar un `servicioId`: los ids los genera el seed y
 * un precio o un servicio metido en las expectativas rompería el conjunto el
 * día que el barbero cambie el catálogo (RNF-3, decisión de T50). Lo que sí
 * hay es la tarjeta que el caso le muestra al cliente, y ahí el servicio está
 * escrito con el nombre que tiene en la base.
 *
 * Devuelve `null` si ninguno coincide —el barbero lo dio de baja o lo
 * renombró—, y entonces esos casos no se miden y se dice por qué: con un
 * servicio que no está en la lista, `textoPropuesta` devuelve `null` y el
 * bloque desaparece del prompt **sin avisar**.
 */
export function servicioDeLaPropuesta<T extends { id: string; nombre: string }>(
  casos: readonly CasoDeEvaluacion[],
  servicios: readonly T[],
): T | null {
  const contexto = casos
    .filter((caso) => caso.requiere === 'propuesta')
    .flatMap((caso) => caso.previos ?? [])
    .map((previo) => previo.texto)
    .join('\n');

  return servicios.find((servicio) => contexto.includes(servicio.nombre)) ?? null;
}
