import type { SalidaRegistrarNombre } from '../agent/executors/registrar-nombre';
import type {
  SalidaListarServicios,
  ServicioDelCatalogo,
} from '../agent/executors/listar-servicios';
import type {
  HorarioOfrecido,
  SalidaBuscarDisponibilidad,
} from '../agent/executors/buscar-disponibilidad';
import type { SalidaPrepararTurno, ServicioPropuesto } from '../agent/executors/preparar-turno';
import type { SalidaConfirmarTurno } from '../agent/executors/confirmar-turno';
import type { SalidaConsultarTurno } from '../agent/executors/consultar-turno';
import type { SalidaCancelarTurno } from '../agent/executors/cancelar-turno';
import type { SalidaDerivar } from '../agent/executors/derivar';
import type { Penalidad } from '../domain/policy';
import {
  diaEnPalabras,
  duracionTexto,
  enPesos,
  porcentajeTexto,
  type ElInstante,
} from './en-palabras';

/**
 * Con qué se respalda, ante el modelo, el texto que ya salió (T52n).
 *
 * **El problema que vino a resolver.** El `tool_result` que viaja al modelo era
 * el código pelado —`TURNO_ACTIVO`— y el texto con la fecha iba después como un
 * `assistant` común. Desde adentro del modelo, en el mensaje siguiente, una
 * fecha concreta aparecía en su propia boca sin ninguna fuente que la
 * respaldara. El 2026-11-19 a las 08:06 hizo lo razonable desde ahí: se
 * retractó. Le dijo al cliente que *“el «sábado a las 09:20» que te dije no lo
 * tengo verificado”* sobre un turno que estaba en Postgres y que el código
 * había compuesto bien. No es el agente inventando —eso ya está cubierto— sino
 * el modelo **desmintiendo al sistema**, que es peor: no le da al cliente un
 * dato equivocado, le dice que el sistema no es confiable.
 *
 * **La regla, y es la única que hay que tener en la cabeza para tocar este
 * archivo: los datos respaldan lo que el texto afirma, y no agregan nada que el
 * texto no diga.** De ahí sale qué entra —la fecha, la hora, el servicio, el
 * precio, la dirección que el cliente leyó—, qué no —los `id`, el `inicio` en
 * UTC, el `expiraEn`, cualquier teléfono— y cuánto pesa, que queda acotado solo
 * porque el texto es corto. El precedente está escrito en `src/agent/datos.ts`
 * sobre el otro lado del ciclo: *“el teléfono del barbero y el id del número en
 * Meta no le sirven al modelo, y uno de los dos es un dato personal que
 * terminaría viajando en cada llamada a la API”*.
 *
 * **Por qué es una lista blanca de nombres de campo y no un `switch` de los
 * diecinueve códigos.** Las ocho salidas comparten un vocabulario chico —
 * `turno`, `propuesta`, `horarios`, `servicios`, `servicio`, `penalidad`— y
 * escribir una rama por código sería diecinueve lugares donde olvidarse de uno.
 * Pero lo que decide el diseño es el otro lado: con una lista blanca, el día
 * que un ejecutor gane un campo nuevo ese campo **no viaja** hasta que alguien
 * lo agregue acá a propósito. Con un volcado genérico, viajaría solo, y el
 * primero que se cuele puede ser un teléfono.
 *
 * **Los valores renderizados, y por qué un precio viaja dos veces** (R9 de la
 * 007, RF-4.2 y DT-4). Al lado de cada número va la forma en que el cliente lo
 * lee: `precio` y `precioEnPesos`, `duracionMin` y `duracionTexto`, `fecha` y
 * `dia`. No es redundancia: el guardia de R16 **compara cadenas**, así que con
 * solo `17000` un *"$17.000"* correcto no coincidiría con nada y el guardia
 * sería inútil o rechazaría todo. Y salen de **las mismas funciones** que
 * escriben el texto —`en-palabras.ts`, que existe por esto— porque con dos
 * formas de escribir un precio el guardia fallaría contra una de las dos. De
 * paso es RF-4.2: el modelo recibe los hechos ya resueltos en lenguaje humano y
 * no calcula fechas.
 *
 * Función pura: sin base y sin red. **Recibe el instante por parámetro** y no
 * lee ningún reloj, que es lo que le deja escribir el día en palabras sin dejar
 * de ser determinista. Las salidas ya traen `fecha` y `hora` locales, resueltas
 * por los ejecutores con `aLocal`, así que acá no se convierte nada y `luxon`
 * no tiene nada que hacer (D8).
 */

/** Una hora ofrecida, como el cliente la leyó. */
export interface HoraDeLosDatos {
  fecha: string;
  /** RF-2.3: el día en palabras, que es como el texto lo escribe. */
  dia: string;
  hora: string;
}

/** Un turno —o una propuesta, que el texto nombra igual— con lo que se dijo de él. */
export interface TurnoDeLosDatos extends HoraDeLosDatos {
  servicio: string;
  precio: number;
  precioEnPesos: string;
  duracionMin: number;
  duracionTexto: string;
  direccion?: string;
  /** RF-3.7: para quién es, cuando no es para el que escribe. */
  para?: string;
}

/** Un servicio del catálogo, con el precio que el texto lista. */
export interface ServicioDeLosDatos {
  nombre: string;
  precio: number;
  precioEnPesos: string;
  duracionMin: number;
  duracionTexto: string;
}

/**
 * Lo que se cobra por cancelar (RF-5.1 a RF-5.3).
 *
 * **Las dos formas renderizadas entran por D10**, y no son un adorno. Mientras
 * la línea de decisión tenía un término para el monto, un mensaje con penalidad
 * era determinista por definición y el guardia no tenía que mirarlo. Anulado
 * ese término (D9), estos mensajes siguen siendo deterministas **por sus
 * botones** —y eso alcanza hoy—, pero no va a alcanzar en la **002, RF-1.2**:
 * ahí el aviso de *"no voy a poder ir"* informa la penalidad y sale **sin
 * botones** si es el primer mensaje de la conversación. Desde ese día el
 * guardia es lo único que cuida ese dato, y compara cadenas.
 *
 * Los dos viajan **también cuando no hay cargo**, con el cero renderizado: el
 * que decide no nombrarlo es el texto. Omitirlos obligaría al guardia a
 * distinguir "no hay dato" de "el dato es cero".
 */
export interface PenalidadDeLosDatos {
  hayPenalidad: boolean;
  porcentaje: number;
  porcentajeTexto: string;
  monto: number;
  montoEnPesos: string;
}

/**
 * Las ocho salidas, enumeradas acá y no importadas de `compose.ts`.
 *
 * Es la misma unión que `SalidaDeUnEjecutor`, repetida a propósito: el
 * compositor importa **esta** función, así que tomarle el tipo a él cerraría un
 * ciclo entre los dos módulos. La copia no se puede desincronizar en silencio:
 * si mañana aparece un noveno ejecutor y se suma allá pero no acá, la llamada
 * de `componer` deja de compilar.
 */
type SalidaParaLosDatos =
  | SalidaRegistrarNombre
  | SalidaListarServicios
  | SalidaBuscarDisponibilidad
  | SalidaPrepararTurno
  | SalidaConfirmarTurno
  | SalidaConsultarTurno
  | SalidaCancelarTurno
  | SalidaDerivar;

/**
 * `type` y no `interface`, y el motivo es técnico: un alias de tipo es
 * asignable a `Record<string, unknown>` y una interfaz no, y esto tiene que
 * poder viajar como JSON suelto hasta Redis sin un `as` en el medio.
 */
export type DatosDeLaLlamada = {
  nombre?: string;
  servicio?: string;
  servicios?: ServicioDeLosDatos[];
  turno?: TurnoDeLosDatos;
  horarios?: HoraDeLosDatos[];
  penalidad?: PenalidadDeLosDatos;
  /** T52d: la hora que el cliente escribió, cuando el mensaje la nombra. */
  pedida?: string;
  /** T52d: la de la grilla que tenía al lado. */
  alternativa?: HoraDeLosDatos;
  /** El último día que se puede pedir (RF-2.12). */
  ultimaFecha?: string;
  /**
   * El mismo día en palabras. Viaja porque el texto lo escribe así —el caso de
   * `FUERA_DE_VENTANA` lo pasa por `diaEnPalabras`—, y sin él el guardia
   * rechazaría un *"el sábado 28"* correcto. La tabla del plan nombra `dia`
   * como campo de una hora ofrecida; esta fecha no es una hora ofrecida y
   * necesitaba su propio nombre.
   */
  ultimaFechaDia?: string;
};

/**
 * El código que **no** lleva datos teniendo de sobra.
 *
 * La derivación arrastra el teléfono personal del barbero y el del cliente, y
 * ahí la regla de no mandar datos personales pesa más que la de respaldar el
 * texto. No cuesta nada resignarla: la conversación derivada deja de recibir
 * respuestas por 12 h (RF-6.5), así que no hay un mensaje siguiente al que
 * respaldar.
 */
const RESULTADO_DERIVADA = 'DERIVADA';

/**
 * Lo que la proyección sabe leer. Es a propósito más suelto que
 * `SalidaDeUnEjecutor`: acá no se discrimina por código sino por qué campos
 * trajo la salida, y un campo que no esté nombrado en este tipo no se mira.
 */
interface SalidaMirable {
  resultado: string;
  nombre?: unknown;
  servicio?: unknown;
  servicios?: unknown;
  turno?: unknown;
  propuesta?: unknown;
  horarios?: unknown;
  penalidad?: unknown;
  alQueApuntaba?: unknown;
  ultimaFecha?: unknown;
}

export function datosDeLaSalida(
  salida: SalidaParaLosDatos,
  instante: ElInstante,
): DatosDeLaLlamada | undefined {
  if (salida.resultado === RESULTADO_DERIVADA) return undefined;

  const mirable = salida as SalidaMirable;
  const datos: DatosDeLaLlamada = {};

  if (typeof mirable.nombre === 'string') datos.nombre = mirable.nombre;

  // El servicio del que se está hablando, por su nombre: es lo único de él que
  // el texto dice cuando no está listando precios.
  const servicio = comoServicio(mirable.servicio);
  if (servicio !== undefined) datos.servicio = servicio.nombre;

  if (Array.isArray(mirable.servicios)) {
    datos.servicios = mirable.servicios.map(delCatalogo);
  }

  // `turno` y `propuesta` son la misma cosa para el cliente —un día, una hora y
  // un servicio— y el texto las nombra igual, así que salen por la misma clave.
  const turno = comoTurno(mirable.turno ?? mirable.propuesta, instante);
  if (turno !== undefined) datos.turno = turno;

  if (Array.isArray(mirable.horarios) && mirable.horarios.length > 0) {
    datos.horarios = (mirable.horarios as HorarioOfrecido[]).map((horario) =>
      laHora(horario, instante),
    );
  }

  const penalidad = mirable.penalidad as Penalidad | undefined;
  if (penalidad !== undefined && penalidad !== null) {
    datos.penalidad = {
      hayPenalidad: penalidad.hayPenalidad,
      porcentaje: penalidad.porcentaje,
      porcentajeTexto: porcentajeTexto(penalidad.porcentaje),
      monto: penalidad.monto,
      montoEnPesos: enPesos(penalidad.monto),
    };
  }

  const apuntaba = mirable.alQueApuntaba as
    { pedida: string; horario: HorarioOfrecido } | null | undefined;
  if (apuntaba !== undefined && apuntaba !== null) {
    datos.pedida = apuntaba.pedida;
    datos.alternativa = laHora(apuntaba.horario, instante);
  }

  if (typeof mirable.ultimaFecha === 'string') {
    datos.ultimaFecha = mirable.ultimaFecha;
    datos.ultimaFechaDia = diaEnPalabras(mirable.ultimaFecha, instante);
  }

  // Un objeto vacío sería pagar tokens por nada: hay códigos cuyo texto no
  // afirma ni un dato de la base, y para esos el `tool_result` sigue siendo el
  // código pelado de siempre.
  return Object.keys(datos).length === 0 ? undefined : datos;
}

function laHora(horario: HorarioOfrecido, instante: ElInstante): HoraDeLosDatos {
  return {
    fecha: horario.fecha,
    dia: diaEnPalabras(horario.fecha, instante),
    hora: horario.hora,
  };
}

function delCatalogo(servicio: ServicioDelCatalogo): ServicioDeLosDatos {
  return {
    nombre: servicio.nombre,
    precio: servicio.precio,
    precioEnPesos: enPesos(servicio.precio),
    duracionMin: servicio.duracionMin,
    duracionTexto: duracionTexto(servicio.duracionMin),
  };
}

function comoServicio(valor: unknown): ServicioPropuesto | undefined {
  if (valor === null || typeof valor !== 'object') return undefined;
  const servicio = valor as ServicioPropuesto;

  return typeof servicio.nombre === 'string' ? servicio : undefined;
}

/**
 * El turno tal como el cliente lo leyó.
 *
 * Los campos opcionales se omiten en vez de ir en `null` porque esto viaja como
 * JSON en cada llamada: `"para": null` ocupa lugar para decir que no hay nada
 * que decir, y el modelo lo tiene que leer igual.
 */
function comoTurno(valor: unknown, instante: ElInstante): TurnoDeLosDatos | undefined {
  if (valor === null || typeof valor !== 'object') return undefined;

  const crudo = valor as {
    fecha?: unknown;
    hora?: unknown;
    servicio?: unknown;
    direccion?: unknown;
    nombreTercero?: unknown;
  };
  const servicio = comoServicio(crudo.servicio);

  if (typeof crudo.fecha !== 'string' || typeof crudo.hora !== 'string') return undefined;
  if (servicio === undefined) return undefined;

  const turno: TurnoDeLosDatos = {
    fecha: crudo.fecha,
    dia: diaEnPalabras(crudo.fecha, instante),
    hora: crudo.hora,
    servicio: servicio.nombre,
    precio: servicio.precio,
    precioEnPesos: enPesos(servicio.precio),
    duracionMin: servicio.duracionMin,
    duracionTexto: duracionTexto(servicio.duracionMin),
  };

  if (typeof crudo.direccion === 'string') turno.direccion = crudo.direccion;
  if (typeof crudo.nombreTercero === 'string') turno.para = crudo.nombreTercero;

  return turno;
}
