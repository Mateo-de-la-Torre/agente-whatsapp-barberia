import type { PrismaClient } from '@prisma/client';
import { cancelarTurno } from '../../domain/booking';
import { calcularPenalidad, type Penalidad } from '../../domain/policy';
import { mudanzaDelTurno, type MudanzaPendiente } from '../../conversation/state';
import type { PuertosDelEspejo } from './espejo';
import {
  turnosQueVienen,
  type BaseDeTurnoDelCliente,
  type ContextoConsultarTurno,
  type TurnoActivo,
} from './consultar-turno';

/**
 * `cancelar_turno` (RF-5.1 a RF-5.4): el aviso primero, la cancelación después.
 *
 * **Son dos llamadas y no una.** Con `confirmado: false` no se escribe nada:
 * se calcula cuánto costaría cancelar y se devuelve para que el cliente lo lea.
 * Con `confirmado: true` —y solo después de un sí explícito— se cancela de
 * verdad. RF-5.1 pide esa confirmación **aunque no haya cargo**, así que el
 * paso existe siempre: nadie pierde un turno por escribir "cancelar" de más.
 *
 * El aviso y el cobro usan **la misma función pura**, `calcularPenalidad`: el
 * aviso la llama desde acá y la cancelación la llama adentro de la transacción
 * del dominio, con el precio y la política leídos de la base. Así el criterio no
 * puede divergir entre lo que se avisa y lo que se cobra.
 *
 * **Si el cargo cambió entre el aviso y el sí, se cancela igual y se informa el
 * monto real** (decisión del builder, 2026-10-26). El caso es el cliente que
 * pregunta a cuatro horas justas del turno —"no tiene cargo"—, se toma unos
 * minutos para contestar y dice que sí cuando ya entró en las cuatro. No se le
 * vuelve a preguntar: `cancelarTurno` devuelve la penalidad que de verdad
 * aplicó y eso es lo que sale en el mensaje. La alternativa —avisar de nuevo y
 * pedir otro sí— obligaba a guardar el aviso en la conversación, y el borde es
 * de minutos; además **el sistema no cobra nada**: marca `penalidadAplicada` y
 * `montoPenalidad` para que el barbero los vea. Si alguna vez el cobro se
 * automatiza, esta decisión se vuelve a mirar.
 *
 * Cambiar día u hora (RF-5.4) no tiene función propia: es cancelar y volver a
 * reservar, en ese orden y con el horario nuevo mirado antes. Eso lo encadena
 * el modelo, y el orden está en el system prompt.
 */

export type BaseDeCancelacion = BaseDeTurnoDelCliente & Pick<PrismaClient, '$transaction'>;

export type SalidaCancelarTurno =
  /** Lo que costaría. **No se canceló nada todavía** (RF-5.1, RF-5.2). */
  | { resultado: 'AVISO_DE_CANCELACION'; turno: TurnoActivo; penalidad: Penalidad }
  /** Cancelado, con la penalidad que quedó aplicada (RF-5.3). */
  | { resultado: 'CANCELADO'; turno: TurnoActivo; penalidad: Penalidad }
  /**
   * Tiene varios y nada dice de cuál (RF-7.4, A20). **No se canceló nada.**
   *
   * Es el camino que sostiene la garantía: un ejecutor que no puede saber de
   * cuál le hablan no escribe. La alternativa —cancelar el más próximo— es lo
   * que hacía este archivo hasta A20, y con un solo turno era correcta; con
   * dos, el que venía hablando del jueves perdía el del martes.
   *
   * Lleva **los turnos y no un turno**, que es la forma del mensaje: la
   * pregunta tiene que nombrarlos con día y hora (RF-7.3), porque *"¿cuál de
   * los dos?"* sin decir cuáles son no se puede contestar.
   */
  | { resultado: 'CUAL_TURNO'; turnos: TurnoActivo[] }
  /** No tiene ningún turno por delante. El mismo texto que RF-4.2. */
  | { resultado: 'SIN_TURNO' }
  /** Arrancó entre que se leyó y se iba a cancelar. No se cancela lo que ya pasó. */
  | { resultado: 'TURNO_YA_PASO' };

/**
 * Lo mismo que `consultar_turno` más el cambio ya aceptado (A12).
 *
 * **La mudanza es obligatoria y no opcional a propósito.** Es el único dato
 * que decide si la confirmación se saca, así que un `?` dejaría que un llamador
 * nuevo se la olvide y se quede en silencio con la conducta vieja. Con el campo
 * exigido, el compilador obliga a contestar la pregunta —aunque la respuesta
 * sea `null`—, que es el mismo candado de `LO_QUE_MUESTRA` en `fidelidad.ts`.
 */
export interface ContextoDeCancelacion extends ContextoConsultarTurno {
  /** El cambio que el cliente ya aceptó, leído del estado por el despachador. */
  mudanza: MudanzaPendiente | null;
  /**
   * De cuál de sus turnos se viene hablando (RF-7.4, A19, A20).
   *
   * Sale de `Conversacion.turnoDelQueHablamos`, que escribió el sistema cuando
   * armó el último mensaje que nombró un turno, y llega por el despachador como
   * la mudanza. **Obligatorio y no opcional**, por el mismo motivo que ella: es
   * el dato que decide **cuál** se borra, así que un `?` dejaría que un llamador
   * nuevo se lo olvide y se quede en silencio cancelando el más próximo.
   *
   * Puede apuntar a un turno que ya no está, y eso no es un error: entre el
   * mensaje que lo nombró y el sí del cliente, el turno pudo cancelarse desde
   * cualquier otro lado. Lo que **no** puede es alcanzar el turno de otro,
   * porque acá se usa para buscar dentro de la lista del cliente y nunca para ir
   * a la base.
   */
  turnoDelQueHablamos: string | null;
}

export interface ArgumentosCancelarTurno {
  /** `false` para avisar el cargo, `true` para cancelar de verdad. */
  confirmado: boolean;
  /**
   * El día y la hora del turno que el cliente nombró, cuando tiene varios y
   * contestó cuál (RF-7.4, A20b).
   *
   * **No es un id, y de eso depende el requisito.** RF-7.4 prohíbe que cancelar
   * dependa de *"un id elegido por el modelo"*, y un horario no lo es: es un
   * dato que el cliente **leyó en pantalla** —el mensaje que le preguntó cuál
   * los nombró con día y hora— y se resuelve adentro de sus propios turnos, así
   * que por acá no se puede alcanzar una fila que no sea suya ni una que no se
   * le haya mostrado. Es la misma forma con la que `preparar_turno` recibe el
   * horario desde la 001.
   *
   * Opcional porque el caso común no lo necesita: con un solo turno, o con uno
   * ya nombrado por el sistema, no hay nada que resolver.
   */
  inicio?: string;
}

/**
 * Se llama así y no `cancelarTurno` porque esa es la del dominio, que es la que
 * escribe. Importarlas con el mismo nombre en el despachador sería una fuente
 * de confusión en el único lugar donde se cancela un turno de verdad.
 */
export async function cancelarTurnoDelCliente(
  db: BaseDeCancelacion,
  contexto: ContextoDeCancelacion,
  argumentos: ArgumentosCancelarTurno,
  puertos: PuertosDelEspejo,
): Promise<SalidaCancelarTurno> {
  const { negocio, turnos } = await turnosQueVienen(db, contexto);
  if (turnos.length === 0) {
    return { resultado: 'SIN_TURNO' };
  }

  const turno = elQueTieneALaVista(turnos, {
    dijo: argumentos.inicio,
    nombrado: contexto.turnoDelQueHablamos,
  });
  if (turno === null) {
    return { resultado: 'CUAL_TURNO', turnos };
  }

  if (!argumentos.confirmado) {
    const penalidad = calcularPenalidad({
      inicio: turno.inicio,
      ahora: contexto.ahora,
      // `Turno.precio`: lo que el cliente aceptó, no lo que el servicio vale
      // hoy. Lo pone así `turnoQueViene` (ver `TurnoActivo.servicio`).
      precio: turno.servicio.precio,
      politica: negocio.politica,
    });

    // **RF-2.1: la confirmación que se saca** (A12, D2, DT7). Con el cambio ya
    // aceptado y sin cargo, este paso sigue de largo y cancela: volver a
    // preguntarle si cancela el viejo es la misma decisión partida en dos, y el
    // 2026-11-21 fue el segundo de los cuatro *"si"* que el cliente tuvo que
    // escribir.
    //
    // **Y RF-2.2 es la mitad que no se negocia:** con cargo la confirmación se
    // queda, porque ahí el cliente no confirma una cancelación sino **plata**.
    // Las confirmaciones de la 001 existen por dos motivos —no perder un turno
    // por error y no cobrarle sin avisar— y el cambio aceptado solo vuelve
    // redundante el primero (RNF-2).
    //
    // *"Ya lo aceptó"* no se infiere del texto: es `mudanza`, que escribe
    // `preparar_turno` cuando el cliente pide otro horario teniendo uno (DT7).
    // Y tiene que apuntar a **este** turno: lo que autorizó fue soltar ese, no
    // cualquiera que tenga por delante.
    const yaLoAcepto =
      !penalidad.hayPenalidad &&
      mudanzaDelTurno(contexto.mudanza, turno.id, contexto.ahora) !== null;

    if (!yaLoAcepto) {
      return { resultado: 'AVISO_DE_CANCELACION', turno, penalidad };
    }
  }

  // Acá se escribe. Va el `id` del turno que se le mostró y no "el más
  // próximo": entre el aviso y el sí pudo aparecer otro, y lo que el cliente
  // aceptó cancelar es el que tiene a la vista.
  const cancelado = await cancelarTurno(db, {
    barberiaId: contexto.barberiaId,
    clienteId: contexto.clienteId,
    turnoId: turno.id,
    ahora: contexto.ahora,
  });

  if (!cancelado.ok) {
    return { resultado: cancelado.error };
  }

  // El espejo del calendario (RF-2.4) va por la cola y **después** de que la
  // transacción cerró: D10. Y el error se registra en vez de propagarse, porque
  // el turno **ya está cancelado**: contestarle "no se pudo" a un cliente que ya
  // perdió su turno es el peor de los dos errores. Lo que se pierde es que el
  // evento se quede en pie, ocupando un horario que volvió a estar en venta.
  try {
    await puertos.encolarBorrado(turno.id);
  } catch (error) {
    console.error(`[calendario] no se pudo encolar el borrado del turno ${turno.id}:`, error);
  }

  // La penalidad es la que aplicó la transacción, no la que se avisó: si el
  // turno cruzó el límite de horas mientras el cliente decidía, el mensaje dice
  // lo que de verdad quedó en la base.
  return { resultado: 'CANCELADO', turno, penalidad: cancelado.penalidad };
}

/**
 * Cuál de sus turnos es **el que el cliente tiene a la vista**, o `null` si eso
 * no se puede saber (RF-7.4, A20 y A20b).
 *
 * Tres respuestas y una negativa, en este orden:
 *
 * 1. **El que acaba de nombrar**, resuelto por día y hora (A20b). Va primero
 *    porque es lo más nuevo que se sabe: lo anotado viene de un mensaje
 *    anterior y esto, de éste.
 * 2. **El que el sistema nombró**, si sigue entre los suyos (A20). Es el caso
 *    que RF-7.4 pide y lo que hace que cancelar no dependa de un id elegido por
 *    el modelo.
 * 3. **El único que tiene**, cuando tiene uno solo. Ahí no hay ambigüedad que
 *    resolver —el único que tiene es el que tiene a la vista— y preguntar sería
 *    un mensaje de más en el camino de siempre, que es el 99 % de las veces.
 * 4. **`null`** si tiene varios y nada dice de cuál. No se escribe: se pregunta.
 *
 * **Las dos búsquedas son sobre `turnos` y ninguna contra la base**, y esa es la
 * mitad que protege la garantía. Los dos datos llegan de afuera y los dos pueden
 * venir mal: el id anotado es un id pelado sin clave foránea y el horario lo
 * compone el modelo, así que cualquiera de los dos podría apuntar a una fila que
 * no es de este cliente. Buscándolos adentro de su lista, que ya viene filtrada
 * por él, el peor caso es que **no encuentren nada**: nunca que alcancen un
 * turno ajeno.
 *
 * **Lo que no resuelve se ignora en vez de frenar.** Un id que ya no existe o un
 * horario que no es de ninguno de los suyos se tratan como si no hubieran
 * llegado, y de ahí en más decide la cuenta: con uno solo no hay ambigüedad que
 * una pregunta pueda resolver, y con varios se pregunta.
 *
 * **Y cuál de dos turnos del mismo día quiso no lo adivina nadie**, que es el
 * borde que el plan dejó anotado (§4). No hace falta: el horario resuelve uno
 * solo —dos turnos no pueden empezar a la misma hora, lo impide `BloqueOcupado`—
 * y el aviso nombra ese con su día y su hora antes de tocar nada, así que el que
 * confirma ya leyó cuál es (RF-5.1).
 */
function elQueTieneALaVista(
  turnos: TurnoActivo[],
  dicho: { dijo: string | undefined; nombrado: string | null },
): TurnoActivo | null {
  if (dicho.dijo !== undefined) {
    // Un horario ilegible queda en `NaN` y no coincide con ninguno, que es el
    // resultado correcto: el patrón del esquema ya rechazó lo que no tiene
    // forma de horario, y lo que pase de ahí es un turno que no es suyo.
    const cuando = new Date(dicho.dijo).getTime();
    const ese = turnos.find((turno) => turno.inicio.getTime() === cuando);

    if (ese !== undefined) return ese;
  }

  const suyo = turnos.find((turno) => turno.id === dicho.nombrado);
  if (suyo !== undefined) return suyo;

  return turnos.length === 1 ? (turnos[0] ?? null) : null;
}
