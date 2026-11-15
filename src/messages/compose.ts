import type {
  AvisoAParte,
  BotonDeRespuesta,
  ListaInteractiva,
  MensajeAlCliente,
  TarjetaDeContacto,
} from './mensaje';
import { textoPolitica } from '../domain/policy';
import { aLocal, aUtc, fechasEntre, type Fecha, type Hora } from '../domain/time';
import type {
  HorarioOfrecido,
  SalidaBuscarDisponibilidad,
} from '../agent/executors/buscar-disponibilidad';
import type { TramoVigente } from '../domain/availability';
import type { SalidaCancelarTurno } from '../agent/executors/cancelar-turno';
import type { SalidaConfirmarTurno } from '../agent/executors/confirmar-turno';
import type { SalidaConsultarTurno } from '../agent/executors/consultar-turno';
import type { SalidaDerivar } from '../agent/executors/derivar';
import type {
  SalidaListarServicios,
  ServicioDelCatalogo,
} from '../agent/executors/listar-servicios';
import type { AlQueApuntaba, SalidaPrepararTurno } from '../agent/executors/preparar-turno';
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
 * Lo que todavía **no** hace: los botones de confirmar/cambiar y el sí/no de la
 * cancelación (T43). La lista de servicios ya se arma acá, pero el texto
 * siempre dice lo mismo que la lista: lo interactivo es un atajo y nunca la
 * única vía (RNF-5).
 */

/** Lo que el compositor necesita del ciclo y no viene en la salida del ejecutor. */
export interface ContextoDelTexto {
  /** El instante del ciclo, para poder decir "hoy" y "mañana". */
  ahora: Date;
  /** `Barberia.zonaHoraria`: el día se cuenta en la zona del barbero, no en UTC. */
  zonaHoraria: string;
  /**
   * Si en esta sesión ya se le ofrecieron horarios alguna vez (T52b).
   *
   * Sale de `Conversacion.horariosOfrecidos`, leído **antes** de que el
   * ejecutor de este ciclo lo pise, y se resetea solo cuando arranca una
   * sesión nueva. Con esto la frase que explica que puede pedir otra cosa se
   * dice una vez y no en cada mensaje: cuatro ofertas seguidas cerrando con
   * las mismas catorce palabras es lo que hizo que la primera conversación
   * real sonara a máquina.
   */
  yaHuboOferta: boolean;
  /**
   * Lo último que escribió el cliente, que es lo que RF-6.4 pide que lea el
   * barbero en el aviso de la derivación (T47).
   *
   * Viene del ciclo porque vive en el historial de Redis, que esta capa no
   * toca y los ejecutores tampoco. Puede ser `null`: el historial saltea las
   * entradas ilegibles, así que se puede leer vacío.
   */
  ultimoMensajeDelCliente: string | null;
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

/**
 * La frase del barbero, literal de `datos-barberia.md`: *"q dia te viene
 * bien?"*. Está sola, y no dentro del mensaje que la usa, porque la usan dos:
 * el que tocó un servicio de la lista (T45) y el que preguntó un precio
 * (RF-6.8). Escrita dos veces, un día el barbero cambia una sola.
 */
export const PREGUNTA_CUANDO = '¿Qué día y a qué hora te viene bien?';

/**
 * Cuando el cliente elige un servicio de la lista (T45).
 *
 * **Se le pregunta el día antes de ofrecerle horarios —decisión del builder,
 * 2026-11-04.** Tocar la fila dice qué quiere y no cuándo, y ofrecerle de
 * una los horarios del día más próximo es contestarle una pregunta que no
 * hizo. La frase es la del barbero, literal de `datos-barberia.md`:
 * *"q dia te viene bien?"*.
 *
 * El servicio no se pierde: el historial guarda el **título** de la fila que
 * tocó (T24), así que cuando conteste el día, el modelo tiene las dos mitades
 * y llama a `buscar_disponibilidad` con el servicio y la fecha juntos.
 */
export const TEXTO_PEDIR_CUANDO = `Dale. ${PREGUNTA_CUANDO}`;

/** La etiqueta del botón que abre la lista de servicios. */
const BOTON_SERVICIOS = 'Ver servicios';

/**
 * El único par de botones que quedó, y el motivo de que sea uno.
 *
 * Los ids los fija la sección 6 del plan y los resuelve `shortcuts.ts` (T45).
 *
 * **El par de la cancelación se fue —decisión del builder, 2026-11-04.**
 * Existía desde T43 y en WhatsApp un botón no vence: un "Sí, cancelar" de
 * hace tres días se sigue pudiendo tocar, y ese toque cancelaría el turno de
 * hoy —otro turno, con un cargo del que nunca se le avisó—. Con
 * `confirmar` el mismo toque viejo es inofensivo: no hay propuesta y se le
 * contesta que no tiene nada para confirmar. Cancelar no perdona igual, así
 * que se confirma por texto, que es como venía funcionando antes de T43. El
 * texto del aviso termina en "¿Te lo cancelo?", así que no falta nada.
 */
const BOTONES_PROPUESTA: BotonDeRespuesta[] = [
  { id: 'confirmar', titulo: 'Confirmar' },
  { id: 'cambiar', titulo: 'Ver otros horarios' },
];

/**
 * El cierre de todo mensaje que ofrece horarios (RF-2.3, RF-2.4).
 *
 * Sin esta línea el cliente queda atrapado en la tanda que se le ofreció: si
 * ninguno de los tres le sirve, no sabe que puede pedir otra cosa. Es la mitad
 * de RF-2.4 y lo que convierte la oferta en una conversación en vez de un
 * formulario de tres casilleros.
 */
const SALIDA_ABIERTA = 'Si te viene mejor otro día u otro horario, decime y me fijo.';

/**
 * El cierre de la **segunda** oferta en adelante (T52b).
 *
 * La frase larga ya se dijo y repetirla suena a plantilla, pero terminar en
 * la lista de horas deja el mensaje seco y sin pedirle nada: lo que queda es
 * una pregunta corta, que es como sigue una conversación.
 */
const CIERRE_CORTO = '¿Te sirve alguno?';

/**
 * El cierre del que llegó al borde del día (T52b).
 *
 * Acá hacen falta las dos cosas a la vez: volver a invitarlo a otro día —es lo
 * único que le queda por pedir— y no repetir la frase de arriba. La relectura
 * de la conversación del 2026-11-12 mostró por qué: con el cierre entero, la
 * oferta y el borde salían **dos mensajes seguidos terminados palabra por
 * palabra igual**, que es justo lo que esta tarea vino a sacar.
 */
const SALIDA_EN_EL_BORDE = '¿Te sirve alguno, o te busco otro día?';

/**
 * El cierre del catálogo entero (RF-6.9).
 *
 * RF-6.9 pide mostrarle la lista "y esperar a que elija uno", y un mensaje
 * que termina en el último precio no le dice que puede elegir. Es la misma
 * regla que T43 puso en la oferta de horarios: ningún mensaje cierra sin
 * salida. No es la oferta de RF-6.8 —no le ofrece un turno, le pregunta cuál
 * de los ocho—, así que no gasta la única oferta que RF-6.10 permite.
 */
const CIERRE_DEL_CATALOGO = '¿Cuál te interesa?';

export function componer(salida: SalidaDeUnEjecutor, contexto: ContextoDelTexto): MensajeAlCliente {
  const mensaje: MensajeAlCliente = {
    resultado: salida.resultado,
    texto: aTexto(salida, contexto),
  };

  // Un servicio solo no abre la lista: la pregunta ya lo eligió (RF-6.8).
  if (salida.resultado === 'ok' && 'servicios' in salida && salida.servicios.length > 1) {
    mensaje.lista = listaDeServicios(salida.servicios);
  }

  // Los botones van solo donde hay una decisión que tomar, y el texto pide lo
  // mismo por escrito, así que tocar es un atajo (RNF-5). El aviso de
  // cancelación **no** lleva: ver `BOTONES_PROPUESTA`.
  if (salida.resultado === 'ok' && 'propuesta' in salida) {
    mensaje.botones = BOTONES_PROPUESTA;
  }

  // La derivación es el único caso con dos destinatarios: el cliente recibe la
  // tarjeta del barbero (RF-6.3) y el barbero recibe el aviso (RF-6.4). Los dos
  // salen de la misma salida, leída de la base por el ejecutor.
  if (salida.resultado === 'DERIVADA') {
    mensaje.contacto = tarjetaDelBarbero(salida);
    mensaje.aviso = avisoAlBarbero(salida, contexto);
  }

  return mensaje;
}

/**
 * La tarjeta de contacto del barbero (RF-6.3).
 *
 * No agrega ningún dato: el nombre y el teléfono los leyó el ejecutor de la
 * fila de esa barbería, con su fallback al nombre del local ya resuelto. La
 * tarjeta **no reemplaza al texto**, que sigue diciendo el número escrito: es
 * un atajo y nunca la única vía (RNF-5, constitución).
 */
function tarjetaDelBarbero(salida: SalidaDerivar): TarjetaDeContacto {
  return { nombre: salida.nombreDelBarbero, telefono: salida.telefonoDelBarbero };
}

/**
 * El aviso al barbero, que es el otro mensaje de la derivación (RF-6.4).
 *
 * Lleva las tres cosas que el RF pide —quién es, su número y lo último que
 * escribió— más el motivo que redactó el modelo, que es lo único que le dice de
 * qué se trata antes de abrir el chat. Y cierra con las dos consecuencias
 * prácticas: hasta cuándo el agente no contesta —el plazo sale de `hasta`, que
 * el ejecutor calculó con las horas de la barbería— y que el turno, si lo
 * quiere, lo agenda él.
 *
 * El nombre puede faltar y se lo dice en vez de dejar el renglón vacío: el
 * nombre se pide después de confirmar un turno (RF-1.2), así que una derivación
 * temprana es justo el caso donde todavía no lo sabemos.
 */
function avisoAlBarbero(salida: SalidaDerivar, contexto: ContextoDelTexto): AvisoAParte {
  const { cliente, hasta, motivo } = salida;
  const cuando = aLocal(hasta, contexto.zonaHoraria);
  const ultimo = contexto.ultimoMensajeDelCliente;

  const texto = [
    'Te va a escribir un cliente: lo derivé y dejo de contestarle hasta ' +
      `${diaEnPalabras(cuando.fecha, contexto)} a las ${cuando.hora}.`,
    juntar([
      `${cliente.nombre ?? 'Todavía no sé su nombre'} · ${cliente.telefono}`,
      ultimo === null ? null : `Lo último que me escribió: "${ultimo}"`,
      `Por qué lo derivé: ${motivo}`,
    ]),
    'Si quiere turno, se lo tenés que agendar vos.',
  ].join('\n\n');

  return { telefono: salida.telefonoDelBarbero, mensaje: { texto } };
}

/**
 * El catálogo como lista interactiva: una sección por categoría y una fila por
 * servicio (RF-2.2).
 *
 * Las ocho filas del piloto entran en el máximo de diez, y sus tres categorías
 * en el de diez secciones. El orden es el que trae el ejecutor, que lee
 * `Servicio.orden`: el barbero decide en qué orden se le muestran sus servicios
 * y eso no se reordena acá.
 */
export function listaDeServicios(servicios: ServicioDelCatalogo[]): ListaInteractiva {
  return {
    boton: BOTON_SERVICIOS,
    secciones: [...porCategoria(servicios)].map(([categoria, deLaCategoria]) => ({
      titulo: categoria,
      filas: deLaCategoria.map((servicio) => ({
        id: `srv:${servicio.id}`,
        // El nombre largo no entra en una fila y rebotaría el mensaje: por eso
        // existe `nombreCorto` (D11).
        titulo: servicio.nombreCorto,
        descripcion: `${servicio.duracionMin} min · ${enPesos(servicio.precio)}`,
      })),
    })),
  };
}

/**
 * Los servicios agrupados por categoría, conservando el orden en que vinieron.
 * Lo usan la lista y el texto, que tienen que decir lo mismo.
 */
function porCategoria(servicios: ServicioDelCatalogo[]): Map<string, ServicioDelCatalogo[]> {
  const agrupados = new Map<string, ServicioDelCatalogo[]>();
  for (const servicio of servicios) {
    const juntados = agrupados.get(servicio.categoria) ?? [];
    juntados.push(servicio);
    agrupados.set(servicio.categoria, juntados);
  }
  return agrupados;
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
    if (salida.cuando === 'pasada') return 'Ese día ya pasó. ¿Para cuándo lo querés?';

    // El límite lo dice el sistema y no el modelo (RF-2.17, decisión del
    // 2026-11-02): el día en palabras, porque "2026-11-16" no se lee, y la
    // pregunta al final, porque sin ella el cliente no sabe qué hacer. Este
    // mensaje empieza a salir de verdad desde T46.
    return (
      `Todavía no tomo turnos para tan lejos: por ahora hasta ` +
      `${diaEnPalabras(salida.ultimaFecha, contexto)}.\n\n${SALIDA_ABIERTA}`
    );
  }

  if (salida.resultado === 'DIA_SIN_ATENCION') {
    // Las dos mitades de RF-2.10 en el mismo mensaje: el horario vigente y algo
    // adentro de él. El horario estuvo en la salida desde T36 y el texto no lo
    // usaba, así que al cliente se le decía "ese día no atiendo" sin decirle
    // cuáles sí (la deuda que anotó T43, cerrada en T43b).
    return ofreciendo(
      `Ese día no atiendo.${elHorarioVigente(salida.vigente)}\n\nLo que tengo:`,
      salida.horarios,
      contexto,
    );
  }

  if (salida.resultado === 'SLOT_NO_VALIDO') {
    // El que le erró a la grilla por poco se va con una propuesta y no con una
    // lista (T52d). Es la única de las cuatro cosas de esa conversación que
    // dejaba al cliente sin turno: escribió *"9:30"*, leyó *"ese horario no lo
    // tengo"* con los mismos tres debajo, y tuvo que insistir para que
    // apareciera la hora que tenía al lado.
    if (salida.alQueApuntaba !== null) {
      return elDeAlLado(salida.alQueApuntaba, contexto);
    }

    const aviso =
      salida.porque === 'fuera_de_la_ventana'
        ? 'Para ese momento no puedo tomarte turno.'
        : 'Ese horario no lo tengo.';

    return `${aviso} ${conLoQueHay(salida.horarios, contexto)}`;
  }

  if (salida.resultado === 'SLOT_OCUPADO') {
    return `Justo me lo ganaron. ${conLoQueHay(salida.horarios, contexto)}`;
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

  if (salida.resultado === 'YA_CONFIRMADO') {
    const { turno } = salida;

    // El que volvió a tocar "Confirmar" cuando ya tenía el turno. Antes caía
    // en `SIN_PROPUESTA` y leía *"¿Qué turno querés que te confirme?"*, que a
    // alguien que acaba de agendar lo desconcierta y encima lo invita a sacar
    // otro. Los datos son los mismos que escribe `TURNO_ACTIVO`.
    return juntar([
      `Ya tenés el turno confirmado: ${turno.servicio.nombre} ` +
        `${diaEnPalabras(turno.fecha, contexto)} a las ${turno.hora}.`,
      'Si lo querés cambiar o cancelar, decime.',
    ]);
  }

  if (salida.resultado === 'PROPUESTA_VENCIDA') {
    return `Ese horario ya quedó viejo. ${conLoQueHay(salida.horarios, contexto)}`;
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
    // El número **sigue** en el texto aunque desde T47 vaya también la tarjeta:
    // la tarjeta es un atajo y nunca la única vía (RNF-5), y es un segundo
    // mensaje que puede no salir. Es el teléfono de la base, no uno inventado.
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
    // El camino feliz de RF-2.3, y el mensaje que más se ve.
    //
    // Al que pidió algo más tarde y llegó al final del día se le contesta eso
    // **antes** de ofrecerle nada (T52b): en la primera conversación real tuvo
    // que pedirlo dos veces para enterarse de que el sábado cerraba 14:40.
    const borde = 'sinNadaMasTarde' in salida && salida.sinNadaMasTarde;

    return ofreciendo(
      borde ? elFinalDelDia(salida.horarios, contexto) : `Para ${salida.servicio.nombre} tengo:`,
      salida.horarios,
      contexto,
      borde,
    );
  }

  return enCatalogo(salida.servicios, salida.ofrecerDia);
}

/** Las líneas que quedaron, una por renglón. Las vacías no ocupan lugar. */
function juntar(lineas: (string | null)[]): string {
  return lineas.filter((linea): linea is string => linea !== null).join('\n');
}

/**
 * Lo que queda cuando el horario pedido no se puede.
 *
 * **Sin alternativas cerca, no se promete una derivación —T46b, 2026-11-04.**
 * Este texto decía "te paso con el barbero" y **nadie derivaba**: quien lo
 * compone es `buscar_disponibilidad` o `preparar_turno`, que no tienen
 * derivación ninguna, así que el cliente leía que lo pasaban con el barbero y
 * al mensaje siguiente le contestaba el agente igual. Lo encontró la pasada
 * adversaria de T46b. Y con la política nueva tampoco correspondería: no tener
 * horarios cerca no es ninguno de los dos motivos de RF-6.1. Lo que va es
 * decirle la verdad y dejarle la salida abierta, que es lo único que le queda.
 */
/**
 * El horario de al lado, propuesto de una (RF-2.9, T52d).
 *
 * Nombra las tres cosas que el cliente necesita para decir que sí sin volver a
 * preguntar: la hora que pidió —para que vea que se le leyó bien—, el día y la
 * hora que se le propone. El día no es relleno: lo que se reserva es un
 * instante, y el fallo de T39 fue justamente un día que el cliente no había
 * pedido.
 *
 * Y termina en pregunta, que es la parte que no se puede perder: acá se
 * **propone**, el turno lo toma el cliente aceptando esa hora. Nada se agenda
 * con un horario distinto del que él aceptó.
 *
 * La lista no va. Si al lado de una propuesta concreta se le pegan los otros
 * horarios, el mensaje vuelve a ser el formulario que T52b y T52d vinieron a
 * sacar, y la propuesta compite con su propia alternativa.
 */
function elDeAlLado(apuntaba: AlQueApuntaba, contexto: ContextoDelTexto): string {
  const { pedida, horario } = apuntaba;

  return (
    `A las ${pedida} no arranco: lo más cerca que tengo es ` +
    `${diaEnPalabras(horario.fecha, contexto)} a las ${horario.hora}. ¿Te lo tomo?`
  );
}

function conLoQueHay(horarios: HorarioOfrecido[], contexto: ContextoDelTexto): string {
  return horarios.length === 0
    ? `Y no me queda nada cerca. ${SALIDA_ABIERTA}`
    : ofreciendo('Lo que tengo:', horarios, contexto);
}

/**
 * El horario vigente en una frase, o nada.
 *
 * Nada cuando no hay tramos: no puede pasar —un servicio sin renglones sale por
 * `NEGOCIO_SIN_CONFIGURAR` (RF-2.14)— y si pasara, media frase le dice menos al
 * cliente que ninguna.
 *
 * Lo que se nombra sale de la grilla y nada más (principio 3): un día que no
 * esté declarado no aparece acá, y las horas son los extremos que puso el
 * barbero, sin redondear.
 */
function elHorarioVigente(vigente: TramoVigente[]): string {
  if (vigente.length === 0) return '';

  const tramos = vigente.map(
    (tramo) => `los ${enDias(tramo.dias)} de ${tramo.desde} a ${tramo.hasta}`,
  );

  return ` Trabajo ${enumerar(tramos)}.`;
}

/** `[2, 3, 6]` → "martes, miércoles y sábados". */
function enDias(dias: number[]): string {
  return enumerar(dias.map((dia) => enPlural(DIAS[dia] ?? '')));
}

/** El plural de los días, que en castellano solo cambia en dos. */
function enPlural(dia: string): string {
  return dia === 'sábado' || dia === 'domingo' ? `${dia}s` : dia;
}

/** `["a", "b", "c"]` → "a, b y c". */
function enumerar(partes: string[]): string {
  if (partes.length <= 1) return partes.join('');

  return `${partes.slice(0, -1).join(', ')} y ${partes[partes.length - 1]}`;
}

/**
 * El encabezado del que llegó al final del día: qué día y cuál es el último.
 *
 * Sale del último horario ofrecido, que es el mismo que el dominio miró para
 * decir que no queda nada después (principio 3: acá no se inventa una hora).
 *
 * El encabezado dice **de qué habla**, y eso es T52d (2). Cerraba con *"Lo que
 * me queda:"*, que un cliente lee como "esto es todo lo que tengo", y el
 * mensaje siguiente lo desmintió solo: a *"a la mañana nada?"* aparecieron las
 * 09:20, las 10:00 y las 10:40. Lo que queda más tarde no es todo lo que queda.
 */
function elFinalDelDia(horarios: HorarioOfrecido[], contexto: ContextoDelTexto): string {
  const ultimo = horarios[horarios.length - 1];
  if (ultimo === undefined) return 'Lo que tengo:';

  return (
    `No tengo nada más tarde ${diaEnPalabras(ultimo.fecha, contexto)}: lo último es a ` +
    `las ${ultimo.hora}. Lo más tarde que me queda:`
  );
}

/**
 * Encabezado, la oferta en renglones, y el cierre separado por un renglón en
 * blanco. Lo usan los seis mensajes que ofrecen horarios, para que no haya dos
 * que se espacien distinto: con los textos a la vista se ve enseguida, y en un
 * test no se ve nunca.
 */
function ofreciendo(
  encabezado: string,
  horarios: HorarioOfrecido[],
  contexto: ContextoDelTexto,
  enElBordeDelDia = false,
): string {
  // La frase entera va la primera vez y gana a todo lo demás: es la que le
  // enseña que puede pedir otra cosa (RF-2.4) y todavía no la leyó. Después
  // cierra corto, salvo en el borde del día, donde la invitación a otro día
  // tiene que volver —dicha distinto, no repetida—.
  const cierre = !contexto.yaHuboOferta
    ? SALIDA_ABIERTA
    : enElBordeDelDia
      ? SALIDA_EN_EL_BORDE
      : CIERRE_CORTO;

  return `${encabezado}\n${enOferta(horarios, contexto)}\n\n${cierre}`;
}

/**
 * La oferta de horarios: un renglón por día, con el día nombrado como lo diría
 * una persona (RF-2.3).
 *
 * La fecha en números no se lee, y hay registro de que desorienta **al propio
 * modelo**: en la pasada adversaria de T39 ofreció horarios de un día distinto
 * del que le habían pedido y se corrigió solo dos mensajes después. Si al
 * modelo le pasa, al cliente también.
 *
 * Un renglón por día y no todo en una frase porque una tanda puede cruzar días
 * —`repartirPorDia` completa con el siguiente cuando un día no llena el cupo— y
 * en una frase larga el día queda lejos de sus horas, que es exactamente la
 * confusión que esto viene a sacar.
 */
function enOferta(horarios: HorarioOfrecido[], contexto: ContextoDelTexto): string {
  const porDia = new Map<Fecha, Hora[]>();
  for (const horario of horarios) {
    const delDia = porDia.get(horario.fecha) ?? [];
    delDia.push(horario.hora);
    porDia.set(horario.fecha, delDia);
  }

  return [...porDia]
    .map(([fecha, horas]) => `${diaEnPalabras(fecha, contexto)} ${enHoras(horas)}`)
    .join('\n');
}

/** "14:00", "14:00 y 14:40", "10:00, 12:40 y 16:00": como se lee en voz alta. */
function enHoras(horas: Hora[]): string {
  if (horas.length <= 1) return horas.join('');

  const ultima = horas[horas.length - 1] as Hora;
  return `${horas.slice(0, -1).join(', ')} y ${ultima}`;
}

/**
 * El catálogo en texto, que acompaña a la lista interactiva y dice lo mismo.
 *
 * No es un provisorio: en una lista de WhatsApp el precio vive adentro de la
 * fila, detrás del botón, así que el cliente que no toca nada no ve ninguno.
 * Y ese es justamente el cliente del que nace el producto —el que hoy no entra
 * al link de Fresha—, así que los ocho precios van en el cuerpo del mensaje y
 * la lista queda como atajo (decisión del builder, 2026-11-03; RNF-5).
 */
function enCatalogo(servicios: ServicioDelCatalogo[], ofrecerDia: boolean): string {
  const uno = servicios[0];
  if (servicios.length === 1 && uno !== undefined) {
    // RF-6.8: preguntó por uno concreto, así que no se le abre el catálogo y
    // no se le vuelve a pedir que elija el servicio —ya quedó elegido por la
    // pregunta—. Y el mensaje **ofrece el día**: el que pregunta un precio
    // casi siempre pregunta para sacar turno, y cerrar acá lo obligaba a
    // arrancar de nuevo. Si corresponde ofrecerlo lo decidió el ejecutor,
    // que es el único que vio el estado (RF-6.10).
    return juntar([
      `${uno.nombre} sale ${enPesos(uno.precio)} y dura ${uno.duracionMin} minutos.`,
      ofrecerDia ? PREGUNTA_CUANDO : null,
    ]);
  }

  const bloques = [...porCategoria(servicios)].map(
    ([categoria, deLaCategoria]) =>
      `${categoria}\n` +
      deLaCategoria
        .map(
          (servicio) =>
            `- ${servicio.nombre}: ${enPesos(servicio.precio)}, ${servicio.duracionMin} min`,
        )
        .join('\n'),
  );

  return ['Estos son los servicios:', ...bloques, CIERRE_DEL_CATALOGO].join('\n\n');
}

function enPesos(precio: number): string {
  return `$${precio.toLocaleString('es-AR')}`;
}
