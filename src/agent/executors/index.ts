import type { Ejecutor, ResultadoDeEjecucion } from '../../conversation/orchestrator';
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
import { resultadoNoImplementada, TEXTO_NO_IMPLEMENTADA } from './pendientes';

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

export type BaseDeLosEjecutores = BaseDeServicios & BaseDeClientes & BaseDeDisponibilidad;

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

      default:
        return { resultado: resultadoNoImplementada(funcion), texto: TEXTO_NO_IMPLEMENTADA };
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

/* ------------------------------------------------------------------------ *
 * Provisorio hasta T41-T43: el texto real lo arma `src/messages/compose.ts`,
 * que agrupa por categoría, usa `nombreCorto` y arma la lista interactiva de
 * WhatsApp (RF-2.2). Lo de acá es lo mínimo para que el simulador muestre algo
 * verdadero —precios de la base, no inventados— y nada más. Sin Markdown: un
 * `**texto**` le llega al cliente con los cuatro asteriscos a la vista.
 * ------------------------------------------------------------------------ */

type SalidaDeUnEjecutor =
  SalidaRegistrarNombre | SalidaListarServicios | SalidaBuscarDisponibilidad;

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
