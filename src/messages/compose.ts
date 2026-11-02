import type { ResultadoDeEjecucion } from '../conversation/orchestrator';
import { textoPolitica } from '../domain/policy';
import { aLocal, aUtc, fechasEntre, type Fecha } from '../domain/time';
import type {
  HorarioOfrecido,
  SalidaBuscarDisponibilidad,
} from '../agent/executors/buscar-disponibilidad';
import type { SalidaCancelarTurno } from '../agent/executors/cancelar-turno';
import type { SalidaConfirmarTurno } from '../agent/executors/confirmar-turno';
import type { SalidaConsultarTurno } from '../agent/executors/consultar-turno';
import type { SalidaDerivar } from '../agent/executors/derivar';
import type {
  SalidaListarServicios,
  ServicioDelCatalogo,
} from '../agent/executors/listar-servicios';
import type { SalidaPrepararTurno } from '../agent/executors/preparar-turno';
import type { SalidaRegistrarNombre } from '../agent/executors/registrar-nombre';

/**
 * De la salida tipada de un ejecutor al texto que lee el cliente.
 *
 * Es la segunda de las dos capas que pide el plan: los ejecutores devuelven un
 * resultado discriminado y **nunca texto listo para enviar**, y el texto se arma
 * acá. Esa separación es la que deja probar "¿el precio salió de la base?" sin
 * leer una cadena, y cambiar cómo se escribe un mensaje sin tocar una consulta.
 *
 * Función **pura**: no toca Postgres, ni Redis, ni la red. Todo lo que necesita
 * —los precios, la política, la dirección, los horarios— ya viene adentro de la
 * salida, leído de la base por el ejecutor. Acá no se inventa nada (principio 3).
 *
 * **Sin Markdown.** WhatsApp no lo entiende: un `**texto**` le llega al cliente
 * con los cuatro asteriscos a la vista, y lo mismo pasa con `##` y con los links
 * entre corchetes. Para resaltar, la negrita de WhatsApp es un solo asterisco de
 * cada lado, y casi nunca hace falta (RNF-4).
 *
 * Lo que todavía **no** hace: la lista interactiva de servicios con sus tres
 * secciones (T42) y los botones de confirmar/cambiar y el sí/no de la
 * cancelación (T43). Hasta entonces todo sale en texto, que es lo que RNF-5
 * pide que siempre funcione igual.
 */

/** Lo que el compositor necesita del ciclo y no viene en la salida del ejecutor. */
export interface ContextoDelTexto {
  /** El instante del ciclo, para poder decir "hoy" y "mañana". */
  ahora: Date;
  /** `Barberia.zonaHoraria`: el día se cuenta en la zona del barbero, no en UTC. */
  zonaHoraria: string;
}

/** Cualquiera de las ocho salidas. El despachador no necesita saber cuál es. */
export type SalidaDeUnEjecutor =
  | SalidaRegistrarNombre
  | SalidaListarServicios
  | SalidaBuscarDisponibilidad
  | SalidaPrepararTurno
  | SalidaConfirmarTurno
  | SalidaConsultarTurno
  | SalidaCancelarTurno
  | SalidaDerivar;

/** 0 domingo … 6 sábado, la convención de `HorarioServicio` y de `diaSemanaLocal`. */
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

/**
 * A partir de cuántos días el nombre del día solo deja de alcanzar. Con siete,
 * "el jueves" ya puede ser dos jueves distintos y hay que decir cuál.
 */
const DIAS_HASTA_AMBIGUO = 7;

/**
 * Lo que se le dice al cliente cuando los argumentos que devolvió el modelo no
 * pasan su esquema. No es la salida de ningún ejecutor —no llegó a correr
 * ninguno—, pero es texto que lee el cliente, y un mensaje suelto en otro
 * archivo es por donde esta capa se vuelve a mezclar con la de arriba.
 *
 * Se queda con el campo y nunca con el valor: un argumento puede traer el
 * nombre de una persona, y el detalle termina en un log (RNF-6).
 */
export const TEXTO_ARGUMENTOS_INVALIDOS = 'No me quedó claro eso último. ¿Me lo escribís de nuevo?';

export function componer(
  salida: SalidaDeUnEjecutor,
  contexto: ContextoDelTexto,
): ResultadoDeEjecucion {
  return { resultado: salida.resultado, texto: aTexto(salida, contexto) };
}

/**
 * El día como lo diría una persona: "hoy", "mañana", "el jueves".
 *
 * RF-2.3 lo pide para la oferta de horarios, y vale igual para cualquier fecha
 * que se nombre en una frase: una fecha en números no se lee. Hay registro de
 * que confunde hasta al modelo —en la prueba del 2026-10-26 ofreció horarios de
 * un día distinto del que le habían pedido y se corrigió solo dos mensajes
 * después—, así que al cliente le pasa lo mismo.
 *
 * Devuelve el día **con su artículo** ("el jueves") para que las frases que lo
 * usan no tengan que preocuparse por la preposición.
 *
 * Exportada porque T43 arma con esto la oferta de horarios.
 */
export function diaEnPalabras(fecha: Fecha, contexto: ContextoDelTexto): string {
  const hoy = aLocal(contexto.ahora, contexto.zonaHoraria).fecha;
  if (fecha === hoy) return 'hoy';

  // El mediodía como hora de referencia: ninguna zona salta el horario de verano
  // a esa hora, así que la fecha no se corre al día siguiente. Es el mismo
  // criterio que usa `diaSemanaLocal`.
  const alMediodia = aUtc(fecha, '12:00', contexto.zonaHoraria);
  const dias = fechasEntre(contexto.ahora, alMediodia, contexto.zonaHoraria).length - 1;

  if (dias === 1) return 'mañana';

  const diaSemana = aLocal(alMediodia, contexto.zonaHoraria).diaSemana;
  const nombre = DIAS[diaSemana] ?? fecha;

  // Pasada, o tan lejos que el nombre del día solo ya no la ubica. `fechasEntre`
  // devuelve vacío cuando el final quedó atrás, y de ahí sale el -1.
  if (dias < 0 || dias >= DIAS_HASTA_AMBIGUO) {
    return `el ${nombre} ${Number(fecha.slice(8, 10))}`;
  }

  return `el ${nombre}`;
}

function aTexto(salida: SalidaDeUnEjecutor, contexto: ContextoDelTexto): string {
  if (salida.resultado === 'NEGOCIO_SIN_CONFIGURAR') {
    return 'Todavía no tengo los horarios cargados acá. Te paso con el barbero.';
  }

  if (salida.resultado === 'SERVICIO_INEXISTENTE') {
    return 'Ese no me figura entre los servicios. ¿Querés que te pase la lista?';
  }

  if (salida.resultado === 'NOMBRE_INVALIDO') {
    return '¿Cómo te anotamos? Con el nombre solo alcanza.';
  }

  if (salida.resultado === 'AGENDA_LLENA') {
    return `No me queda nada libre para ${salida.servicio.nombre} en los próximos días.`;
  }

  if (salida.resultado === 'FECHA_FUERA_DE_VENTANA') {
    return salida.cuando === 'pasada'
      ? 'Ese día ya pasó. ¿Para cuándo lo querés?'
      : `Todavía no tomo turnos para tan lejos: por ahora hasta el ${salida.ultimaFecha}.`;
  }

  if (salida.resultado === 'DIA_SIN_ATENCION') {
    return `Ese día no atiendo. Lo que tengo: ${enHorarios(salida.horarios)}`;
  }

  if (salida.resultado === 'SLOT_NO_VALIDO') {
    const aviso =
      salida.porque === 'fuera_de_la_ventana'
        ? 'Para ese momento no puedo tomarte turno.'
        : 'Ese horario no lo tengo.';

    return `${aviso} ${conLoQueHay(salida.horarios)}`;
  }

  if (salida.resultado === 'SLOT_OCUPADO') {
    return `Justo me lo ganaron. ${conLoQueHay(salida.horarios)}`;
  }

  if (salida.resultado === 'YA_TIENE_TURNO') {
    const { turno } = salida;

    return (
      `Ya tenés turno para ${turno.servicio.nombre} ${diaEnPalabras(turno.fecha, contexto)} ` +
      `a las ${turno.hora}. ¿Lo querés cambiar por este?`
    );
  }

  if (salida.resultado === 'SIN_PROPUESTA') {
    return '¿Qué turno querés que te confirme? Decime el día y te paso los horarios.';
  }

  if (salida.resultado === 'PROPUESTA_VENCIDA') {
    return `Ese horario ya quedó viejo. ${conLoQueHay(salida.horarios)}`;
  }

  if (salida.resultado === 'SIN_TURNO') {
    // Sirve igual para el que pregunta por su turno (RF-4.2) y para el que
    // quiere cancelar uno que no tiene: en los dos casos lo que falta es el
    // turno, y ofrecerle sacarlo es la salida.
    return 'No te encuentro ningún turno reservado. ¿Querés que te busque uno?';
  }

  if (salida.resultado === 'TURNO_YA_PASO') {
    return 'Ese turno ya empezó, así que no puedo cancelarlo por acá.';
  }

  if (salida.resultado === 'TURNO_ACTIVO') {
    const { turno } = salida;

    return juntar([
      `Tenés ${turno.servicio.nombre} ${diaEnPalabras(turno.fecha, contexto)} a las ${turno.hora}.`,
      `${turno.servicio.duracionMin} min, ${enPesos(turno.servicio.precio)}. ${turno.direccion}.`,
      turno.nombreTercero === null ? null : `El turno es para ${turno.nombreTercero}.`,
    ]);
  }

  if (salida.resultado === 'AVISO_DE_CANCELACION') {
    const { turno, penalidad } = salida;
    // **No se canceló nada todavía.** La pregunta va al final y el cargo antes,
    // para que no diga que sí sin haber leído cuánto sale (RF-5.2).
    const cargo = penalidad.hayPenalidad
      ? `Cancelarlo ahora tiene un cargo de ${enPesos(penalidad.monto)}, el ` +
        `${penalidad.porcentaje} % del servicio.`
      : 'Estás a tiempo de cancelarlo sin cargo.';

    return juntar([
      `${turno.servicio.nombre}, ${diaEnPalabras(turno.fecha, contexto)} a las ${turno.hora}.`,
      cargo,
      '¿Te lo cancelo?',
    ]);
  }

  if (salida.resultado === 'CANCELADO') {
    const { turno, penalidad } = salida;

    return juntar([
      `Listo, cancelé el turno: ${diaEnPalabras(turno.fecha, contexto)} a las ${turno.hora}.`,
      penalidad.hayPenalidad
        ? `Queda un cargo de ${enPesos(penalidad.monto)}, el ${penalidad.porcentaje} % del servicio.`
        : null,
    ]);
  }

  if (salida.resultado === 'DERIVADA') {
    // El número va en el texto porque la tarjeta de contacto de RF-6.3 llega
    // con T47 y necesita T44: hasta entonces, decirle "te paso con el barbero"
    // sin decirle a dónde escribir lo deja sin salida. Es el teléfono de la
    // base, no uno inventado.
    //
    // **El motivo no se le dice al cliente.** Es para el barbero (RF-6.4), y
    // puede traer el nombre de una persona o lo que el cliente escribió de mal
    // modo; repetírselo no ayuda a nadie.
    return (
      'Esto te lo resuelve mejor el barbero: escribile al ' +
      `${salida.telefonoDelBarbero}, de acá en más te atiende él.`
    );
  }

  if ('propuesta' in salida) {
    const { propuesta } = salida;

    // El aviso de que **no está reservado** va al final y en una línea aparte:
    // el riesgo que evita es que el cliente vea el resumen, se olvide de
    // confirmar y se presente igual.
    //
    // Acá **no se pide el nombre**: RF-1.2 lo pone al final del mensaje de
    // confirmación, con el turno ya agendado. Pedirlo en el resumen le agrega
    // un paso al que escribe por primera vez —que al principio son todos— y
    // encima se lee como si faltara el nombre del tercero cuando el turno es
    // para otro.
    return juntar([
      `${propuesta.servicio.nombre}, ${diaEnPalabras(propuesta.fecha, contexto)} ` +
        `a las ${propuesta.hora}.`,
      `${propuesta.servicio.duracionMin} min, ${enPesos(propuesta.servicio.precio)}. ` +
        `${propuesta.direccion}.`,
      textoPolitica(propuesta.politica),
      propuesta.nombreTercero === null ? null : `El turno es para ${propuesta.nombreTercero}.`,
      'Todavía NO te lo reservé: confirmame y queda tomado.',
    ]);
  }

  if ('turno' in salida) {
    const { turno } = salida;

    return juntar([
      `Listo, te lo tomé: ${turno.servicio.nombre}, ` +
        `${diaEnPalabras(turno.fecha, contexto)} a las ${turno.hora}.`,
      `${turno.servicio.duracionMin} min, ${enPesos(turno.servicio.precio)}. ${turno.direccion}.`,
      textoPolitica(turno.politica),
      turno.nombreTercero === null ? null : `El turno es para ${turno.nombreTercero}.`,
      // El para qué adentro del pedido: es la única vez que se lo preguntamos,
      // y el que entiende para qué sirve contesta (RF-1.2).
      salida.pedirNombre ? '¿Cómo te anoto? Te queda guardado para los próximos turnos.' : null,
    ]);
  }

  if ('nombre' in salida) {
    return `Listo, te anoto como ${salida.nombre}.`;
  }

  if ('horarios' in salida) {
    return `Para ${salida.servicio.nombre} tengo ${enHorarios(salida.horarios)}`;
  }

  return enCatalogo(salida.servicios);
}

/** Las líneas que quedaron, una por renglón. Las vacías no ocupan lugar. */
function juntar(lineas: (string | null)[]): string {
  return lineas.filter((linea): linea is string => linea !== null).join('\n');
}

/** Lo que queda cuando el horario pedido no se puede. Sin alternativas, no se miente. */
function conLoQueHay(horarios: HorarioOfrecido[]): string {
  return horarios.length === 0
    ? 'Y no me queda nada cerca, así que te paso con el barbero.'
    : `Lo que tengo: ${enHorarios(horarios)}`;
}

/**
 * Los horarios con la fecha cruda y todo. Nombrar el día en relativo acá, repartir
 * de 3 a 5 y cerrar dejando abierta la salida de otro día es **T43**: el ayudante
 * que hace falta —`diaEnPalabras`— ya está escrito arriba.
 */
function enHorarios(horarios: HorarioOfrecido[]): string {
  return horarios.map((horario) => `${horario.fecha} ${horario.hora}`).join(' · ');
}

/**
 * El catálogo en texto. La lista interactiva de WhatsApp, con `nombreCorto` y
 * sus tres secciones, es T42; esto es lo que se manda mientras tanto y lo que
 * sigue valiendo cuando el cliente escribe en vez de tocar (RNF-5).
 */
function enCatalogo(servicios: ServicioDelCatalogo[]): string {
  const uno = servicios[0];
  if (servicios.length === 1 && uno !== undefined) {
    // RF-6.8: preguntó por uno concreto, así que no se le abre el catálogo.
    return `${uno.nombre} sale ${enPesos(uno.precio)} y dura ${uno.duracionMin} minutos.`;
  }

  const porCategoria = new Map<string, ServicioDelCatalogo[]>();
  for (const servicio of servicios) {
    const juntados = porCategoria.get(servicio.categoria) ?? [];
    juntados.push(servicio);
    porCategoria.set(servicio.categoria, juntados);
  }

  const bloques = [...porCategoria].map(
    ([categoria, deLaCategoria]) =>
      `${categoria}\n` +
      deLaCategoria
        .map(
          (servicio) =>
            `- ${servicio.nombre}: ${enPesos(servicio.precio)}, ${servicio.duracionMin} min`,
        )
        .join('\n'),
  );

  return ['Estos son los servicios:', ...bloques].join('\n\n');
}

function enPesos(precio: number): string {
  return `$${precio.toLocaleString('es-AR')}`;
}
