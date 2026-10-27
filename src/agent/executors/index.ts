import type { Ejecutor, ResultadoDeEjecucion } from '../../conversation/orchestrator';
import { textoPolitica } from '../../domain/policy';
import { esNombreDeHerramienta, HERRAMIENTAS_POR_NOMBRE } from '../tools';
import {
  listarServicios,
  type BaseDeServicios,
  type SalidaListarServicios,
  type ServicioDelCatalogo,
} from './listar-servicios';
import {
  registrarNombre,
  type BaseDeClientes,
  type SalidaRegistrarNombre,
} from './registrar-nombre';
import {
  buscarDisponibilidad,
  type BaseDeDisponibilidad,
  type HorarioOfrecido,
  type SalidaBuscarDisponibilidad,
} from './buscar-disponibilidad';
import { prepararTurno, type BaseDePreparacion, type SalidaPrepararTurno } from './preparar-turno';
import {
  confirmarTurno,
  type BaseDeConfirmacion,
  type SalidaConfirmarTurno,
} from './confirmar-turno';
import {
  consultarTurno,
  type BaseDeTurnoDelCliente,
  type SalidaConsultarTurno,
} from './consultar-turno';
import {
  cancelarTurnoDelCliente,
  type BaseDeCancelacion,
  type SalidaCancelarTurno,
} from './cancelar-turno';
import { derivarAHumano, type BaseDeDerivacion, type SalidaDerivar } from './derivar';

/**
 * El despachador: de "el modelo pidió una función" a "se hizo", pasando por la
 * validación.
 *
 * Son **dos capas y no una** porque el plan lo pide así: cada ejecutor devuelve
 * un resultado tipado y discriminado, nunca texto listo para enviar, y el texto
 * lo arma `compose.ts` (T41-T43). Esa separación es la que deja probar "¿el
 * precio salió de la base?" sin leer una cadena, y cambiar cómo se escribe un
 * mensaje sin tocar una consulta. Hasta que exista el compositor, el texto sale
 * de la función `aTexto` del final de este archivo, que está marcada como
 * provisoria y es lo único de acá que T41 va a borrar.
 *
 * **Vuelve a validar los argumentos** aunque el cliente de Claude ya los haya
 * validado (T34). No es desconfianza del modelo: es que por este mismo punto
 * van a entrar los atajos de botón de T45, que no pasan por Claude, y el día
 * que entren nadie se va a acordar de que la validación vivía del otro lado.
 * Este es el último borde antes de escribir en Postgres (principio 2).
 */

export type BaseDeLosEjecutores = BaseDeServicios &
  BaseDeClientes &
  BaseDeDisponibilidad &
  BaseDePreparacion &
  BaseDeConfirmacion &
  BaseDeTurnoDelCliente &
  BaseDeCancelacion &
  BaseDeDerivacion;

/** Lo que va a `EventoAgente.resultado` cuando los argumentos no validan. */
export const RESULTADO_ARGUMENTOS_INVALIDOS = 'ARGUMENTOS_INVALIDOS';

export function crearEjecutor(db: BaseDeLosEjecutores): Ejecutor {
  return async (decision, contexto) => {
    const funcion = decision.funcion;

    // Llegar acá con algo que no es una herramienta sería un bug nuestro: el
    // cliente de Claude ya lo rechaza y los atajos se arman con nombres del
    // catálogo. Que tire —y no que devuelva un resultado— es lo que hace que el
    // ciclo lo registre como ERROR_INTERNO y el cliente reciba el aviso de
    // RNF-2, en vez de un código inventado que nadie va a mirar.
    if (!esNombreDeHerramienta(funcion)) {
      throw new Error(`se pidió ejecutar \`${funcion}\`, que no es una herramienta.`);
    }

    const donde = { barberiaId: contexto.barberia.id, clienteId: contexto.cliente.id };

    /** Lo que las dos funciones sobre un turno que ya existe necesitan. */
    const sobreSuTurno = { ...donde, ahora: contexto.ahora };

    /** Lo que las dos mitades del turno necesitan del ciclo. */
    const delTurno = {
      barberiaId: contexto.barberia.id,
      clienteId: contexto.cliente.id,
      clienteNombre: contexto.cliente.nombre,
      conversacionId: contexto.estado.id,
      ahora: contexto.ahora,
    };

    // El `switch` por nombre, con el esquema concreto en cada rama, es lo que
    // deja que los argumentos lleguen tipados al ejecutor sin un solo `as`: con
    // el esquema sacado del mapa, su salida sería la unión de los ocho.
    switch (funcion) {
      case 'registrar_nombre': {
        const leido = HERRAMIENTAS_POR_NOMBRE.registrar_nombre.argumentos.safeParse(
          decision.argumentos,
        );
        if (!leido.success) return invalidos();

        return aTexto(await registrarNombre(db, donde, leido.data));
      }

      case 'listar_servicios': {
        const leido = HERRAMIENTAS_POR_NOMBRE.listar_servicios.argumentos.safeParse(
          decision.argumentos,
        );
        if (!leido.success) return invalidos();

        return aTexto(await listarServicios(db, donde, leido.data));
      }

      case 'buscar_disponibilidad': {
        const leido = HERRAMIENTAS_POR_NOMBRE.buscar_disponibilidad.argumentos.safeParse(
          decision.argumentos,
        );
        if (!leido.success) return invalidos();

        // La conversación y el reloj además de la barbería: este ejecutor deja
        // guardado lo que ofreció (RF-2.4) y el "ahora" viaja por parámetro
        // para poder fijarlo en un test, como en todo el dominio.
        return aTexto(
          await buscarDisponibilidad(
            db,
            {
              barberiaId: contexto.barberia.id,
              conversacionId: contexto.estado.id,
              ahora: contexto.ahora,
            },
            leido.data,
          ),
        );
      }

      case 'preparar_turno': {
        const leido = HERRAMIENTAS_POR_NOMBRE.preparar_turno.argumentos.safeParse(
          decision.argumentos,
        );
        if (!leido.success) return invalidos();

        return aTexto(await prepararTurno(db, delTurno, leido.data));
      }

      case 'confirmar_turno': {
        const leido = HERRAMIENTAS_POR_NOMBRE.confirmar_turno.argumentos.safeParse(
          decision.argumentos,
        );
        if (!leido.success) return invalidos();

        // La propuesta sale del estado que el ciclo ya leyó, no de los
        // argumentos: esta herramienta no tiene ninguno, y eso es lo que hace
        // imposible agendar sin haber mostrado el resumen antes (D3).
        return aTexto(
          await confirmarTurno(db, { ...delTurno, propuesta: contexto.estado.propuesta }),
        );
      }

      case 'consultar_turno': {
        const leido = HERRAMIENTAS_POR_NOMBRE.consultar_turno.argumentos.safeParse(
          decision.argumentos,
        );
        if (!leido.success) return invalidos();

        // Sin argumentos, como `confirmar_turno`: el cliente sale de la
        // conversación, así que nadie puede preguntar por el turno de otro.
        return aTexto(await consultarTurno(db, sobreSuTurno));
      }

      case 'cancelar_turno': {
        const leido = HERRAMIENTAS_POR_NOMBRE.cancelar_turno.argumentos.safeParse(
          decision.argumentos,
        );
        if (!leido.success) return invalidos();

        return aTexto(await cancelarTurnoDelCliente(db, sobreSuTurno, leido.data));
      }

      case 'derivar_a_humano': {
        const leido = HERRAMIENTAS_POR_NOMBRE.derivar_a_humano.argumentos.safeParse(
          decision.argumentos,
        );
        if (!leido.success) return invalidos();

        // La conversación y no el cliente: lo que se deriva es el chat, y es el
        // único ejecutor que no necesita saber quién escribió.
        return aTexto(
          await derivarAHumano(
            db,
            {
              barberiaId: contexto.barberia.id,
              conversacionId: contexto.estado.id,
              ahora: contexto.ahora,
            },
            leido.data,
          ),
        );
      }

      default:
        // Con las ocho ramas puestas, acá `funcion` es `never`: ya no queda
        // herramienta sin ejecutor. El día que `tools.ts` sume una novena y se
        // olvide de esto, no compila — que es el único momento en que ese
        // olvido se puede atajar gratis, antes de que un cliente lo encuentre.
        return sinEjecutor(funcion);
    }
  };
}

/**
 * El texto se queda con el campo, nunca con el valor: un argumento puede traer
 * el nombre de una persona y esto termina en un log y en un mensaje.
 */
function invalidos(): ResultadoDeEjecucion {
  return {
    resultado: RESULTADO_ARGUMENTOS_INVALIDOS,
    texto: 'No me quedó claro eso último. ¿Me lo escribís de nuevo?',
  };
}

/** El `default` del `switch`, hoy inalcanzable. Ver el comentario de ahí. */
function sinEjecutor(funcion: never): never {
  throw new Error(`se pidió ejecutar \`${String(funcion)}\`, que no tiene ejecutor.`);
}

/* ------------------------------------------------------------------------ *
 * Provisorio hasta T41-T43: el texto real lo arma `src/messages/compose.ts`,
 * que agrupa por categoría, usa `nombreCorto` y arma la lista interactiva de
 * WhatsApp (RF-2.2). Lo de acá es lo mínimo para que el simulador muestre algo
 * verdadero —precios de la base, no inventados— y nada más. Sin Markdown: un
 * `**texto**` le llega al cliente con los cuatro asteriscos a la vista.
 * ------------------------------------------------------------------------ */

type SalidaDeUnEjecutor =
  | SalidaRegistrarNombre
  | SalidaListarServicios
  | SalidaBuscarDisponibilidad
  | SalidaPrepararTurno
  | SalidaConfirmarTurno
  | SalidaConsultarTurno
  | SalidaCancelarTurno
  | SalidaDerivar;

function aTexto(salida: SalidaDeUnEjecutor): ResultadoDeEjecucion {
  if (salida.resultado === 'NEGOCIO_SIN_CONFIGURAR') {
    return {
      resultado: salida.resultado,
      texto: 'Todavía no tengo los horarios cargados acá. Te paso con el barbero.',
    };
  }

  if (salida.resultado === 'SERVICIO_INEXISTENTE') {
    return {
      resultado: salida.resultado,
      texto: 'Ese no me figura entre los servicios. ¿Querés que te pase la lista?',
    };
  }

  if (salida.resultado === 'NOMBRE_INVALIDO') {
    return {
      resultado: salida.resultado,
      texto: '¿Cómo te anotamos? Con el nombre solo alcanza.',
    };
  }

  if (salida.resultado === 'AGENDA_LLENA') {
    return {
      resultado: salida.resultado,
      texto: `No me queda nada libre para ${salida.servicio.nombre} en los próximos días.`,
    };
  }

  if (salida.resultado === 'FECHA_FUERA_DE_VENTANA') {
    return {
      resultado: salida.resultado,
      texto:
        salida.cuando === 'pasada'
          ? 'Ese día ya pasó. ¿Para cuándo lo querés?'
          : `Todavía no tomo turnos para tan lejos: por ahora hasta el ${salida.ultimaFecha}.`,
    };
  }

  if (salida.resultado === 'DIA_SIN_ATENCION') {
    return {
      resultado: salida.resultado,
      texto: `Ese día no atiendo. Lo que tengo: ${enHorarios(salida.horarios)}`,
    };
  }

  if (salida.resultado === 'SLOT_NO_VALIDO') {
    const aviso =
      salida.porque === 'fuera_de_la_ventana'
        ? 'Para ese momento no puedo tomarte turno.'
        : 'Ese horario no lo tengo.';

    return { resultado: salida.resultado, texto: `${aviso} ${conLoQueHay(salida.horarios)}` };
  }

  if (salida.resultado === 'SLOT_OCUPADO') {
    return {
      resultado: salida.resultado,
      texto: `Justo me lo ganaron. ${conLoQueHay(salida.horarios)}`,
    };
  }

  if (salida.resultado === 'YA_TIENE_TURNO') {
    return {
      resultado: salida.resultado,
      texto:
        `Ya tenés turno para ${salida.turno.servicio.nombre} el ${salida.turno.fecha} ` +
        `a las ${salida.turno.hora}. ¿Lo querés cambiar por este?`,
    };
  }

  if (salida.resultado === 'SIN_PROPUESTA') {
    return {
      resultado: salida.resultado,
      texto: '¿Qué turno querés que te confirme? Decime el día y te paso los horarios.',
    };
  }

  if (salida.resultado === 'PROPUESTA_VENCIDA') {
    return {
      resultado: salida.resultado,
      texto: `Ese horario ya quedó viejo. ${conLoQueHay(salida.horarios)}`,
    };
  }

  if (salida.resultado === 'SIN_TURNO') {
    // Sirve igual para el que pregunta por su turno (RF-4.2) y para el que
    // quiere cancelar uno que no tiene: en los dos casos lo que falta es el
    // turno, y ofrecerle sacarlo es la salida.
    return {
      resultado: salida.resultado,
      texto: 'No te encuentro ningún turno reservado. ¿Querés que te busque uno?',
    };
  }

  if (salida.resultado === 'TURNO_YA_PASO') {
    return {
      resultado: salida.resultado,
      texto: 'Ese turno ya empezó, así que no puedo cancelarlo por acá.',
    };
  }

  if (salida.resultado === 'TURNO_ACTIVO') {
    const { turno } = salida;

    return {
      resultado: salida.resultado,
      texto: [
        `Tenés ${turno.servicio.nombre} el ${turno.fecha} a las ${turno.hora}.`,
        `${turno.servicio.duracionMin} min, ${enPesos(turno.servicio.precio)}. ${turno.direccion}.`,
        turno.nombreTercero === null ? null : `El turno es para ${turno.nombreTercero}.`,
      ]
        .filter((linea): linea is string => linea !== null)
        .join('\n'),
    };
  }

  if (salida.resultado === 'AVISO_DE_CANCELACION') {
    const { turno, penalidad } = salida;
    // **No se canceló nada todavía.** La pregunta va al final y el cargo antes,
    // para que no diga que sí sin haber leído cuánto sale (RF-5.2).
    const cargo = penalidad.hayPenalidad
      ? `Cancelarlo ahora tiene un cargo de ${enPesos(penalidad.monto)}, el ` +
        `${penalidad.porcentaje} % del servicio.`
      : 'Estás a tiempo de cancelarlo sin cargo.';

    return {
      resultado: salida.resultado,
      texto:
        `${turno.servicio.nombre} el ${turno.fecha} a las ${turno.hora}.\n` +
        `${cargo}\n` +
        '¿Te lo cancelo?',
    };
  }

  if (salida.resultado === 'CANCELADO') {
    const { turno, penalidad } = salida;
    const cargo = penalidad.hayPenalidad
      ? `\nQueda un cargo de ${enPesos(penalidad.monto)}, el ${penalidad.porcentaje} % del servicio.`
      : '';

    return {
      resultado: salida.resultado,
      texto: `Listo, cancelé el turno del ${turno.fecha} a las ${turno.hora}.${cargo}`,
    };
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
    return {
      resultado: salida.resultado,
      texto:
        'Esto te lo resuelve mejor el barbero: escribile al ' +
        `${salida.telefonoDelBarbero}, de acá en más te atiende él.`,
    };
  }

  if ('propuesta' in salida) {
    const { propuesta } = salida;

    // El aviso de que **no está reservado** va al final y en una línea aparte: el
    // riesgo que esto evita es que el cliente vea el resumen, se olvide de
    // confirmar y se presente igual. El texto definitivo es de T41.
    //
    // Acá **no se pide el nombre**: RF-1.2 lo pone al final del mensaje de
    // confirmación, con el turno ya agendado. Pedirlo en el resumen le agrega
    // un paso al que escribe por primera vez —que al principio son todos— y
    // encima se lee como si faltara el nombre del tercero cuando el turno es
    // para otro.
    const lineas = [
      `${propuesta.servicio.nombre} el ${propuesta.fecha} a las ${propuesta.hora}.`,
      `${propuesta.servicio.duracionMin} min, ${enPesos(propuesta.servicio.precio)}. ` +
        `${propuesta.direccion}.`,
      textoPolitica(propuesta.politica),
      propuesta.nombreTercero === null ? null : `El turno es para ${propuesta.nombreTercero}.`,
      'Todavía NO te lo reservé: confirmame y queda tomado.',
    ].filter((linea): linea is string => linea !== null);

    return { resultado: salida.resultado, texto: lineas.join('\n') };
  }

  if ('turno' in salida) {
    const { turno } = salida;
    const lineas = [
      `Listo, te lo tomé: ${turno.servicio.nombre} el ${turno.fecha} a las ${turno.hora}.`,
      `${turno.servicio.duracionMin} min, ${enPesos(turno.servicio.precio)}. ${turno.direccion}.`,
      textoPolitica(turno.politica),
      turno.nombreTercero === null ? null : `El turno es para ${turno.nombreTercero}.`,
      // El para qué adentro del pedido: es la única vez que se lo preguntamos,
      // y el que entiende para qué sirve contesta.
      salida.pedirNombre ? '¿Cómo te anoto? Te queda guardado para los próximos turnos.' : null,
    ].filter((linea): linea is string => linea !== null);

    return { resultado: salida.resultado, texto: lineas.join('\n') };
  }

  if ('nombre' in salida) {
    return { resultado: salida.resultado, texto: `Listo, te anoto como ${salida.nombre}.` };
  }

  if ('horarios' in salida) {
    return {
      resultado: salida.resultado,
      texto: `Para ${salida.servicio.nombre} tengo ${enHorarios(salida.horarios)}`,
    };
  }

  return { resultado: salida.resultado, texto: enTexto(salida.servicios) };
}

/** Lo que queda cuando el horario pedido no se puede. Sin alternativas, no se miente. */
function conLoQueHay(horarios: HorarioOfrecido[]): string {
  return horarios.length === 0
    ? 'Y no me queda nada cerca, así que te paso con el barbero.'
    : `Lo que tengo: ${enHorarios(horarios)}`;
}

/**
 * Los horarios con la fecha cruda y todo: nombrar el día en forma relativa
 * —"hoy", "mañana", "el jueves"— es parte de RF-2.3 y lo hace el compositor.
 */
function enHorarios(horarios: HorarioOfrecido[]): string {
  return horarios.map((horario) => `${horario.fecha} ${horario.hora}`).join(' · ');
}

function enTexto(servicios: ServicioDelCatalogo[]): string {
  const uno = servicios[0];
  if (servicios.length === 1 && uno !== undefined) {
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
