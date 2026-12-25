import type { PrismaClient } from '@prisma/client';
import {
  horarioAlQueApuntaba,
  revisarInicio,
  type ParametrosAgenda,
  type ServicioAgenda,
} from '../../domain/availability';
import { turnosFuturosActivos } from '../../domain/booking';
import type { Politica } from '../../domain/policy';
import { aLocal, type Fecha, type Hora } from '../../domain/time';
import {
  esElHorarioQueSolto,
  guardarHorariosOfrecidos,
  guardarMudanza,
  guardarPropuesta,
  type MudanzaPendiente,
} from '../../conversation/state';
import {
  buscarDisponibilidad,
  MAX_HORARIOS_OFRECIDOS,
  type BaseDeDisponibilidad,
  type HorarioOfrecido,
} from './buscar-disponibilidad';

/**
 * `preparar_turno` (RF-3.1, RF-3.5, RF-3.7): el resumen que el cliente tiene que
 * leer antes de decir que sí.
 *
 * **Este ejecutor no agenda nada.** Es la mitad de RF-3.6 que vive de este lado:
 * no escribe un `Turno`, no ocupa un `BloqueOcupado` y no le saca el horario a
 * nadie. Lo único que deja es la propuesta en `Conversacion`, que es lo que
 * después le permite a `confirmar_turno` existir sin argumentos (D3). La otra
 * mitad del requisito es esa: que agendar sea imposible sin haber pasado por
 * acá, y no que el prompt se lo pida al modelo.
 *
 * De eso se desprende algo que hay que decirle al cliente **explícitamente**:
 * que todavía no tiene turno. El riesgo real no es técnico sino que alguien vea
 * el resumen, se olvide de confirmar y se presente igual. Por eso el resultado
 * se llama `propuesta` y no `turno`, y el aviso de que no está reservado va al
 * final del mensaje que arma el compositor (T41), no insinuado entre los datos.
 *
 * **Revalida el horario que manda el modelo**, con `revisarInicio`, que es el
 * mismo código que decide qué se ofrece. No se coteja contra los horarios que se
 * le mostraron: eso rechazaría "mejor once y media" cuando esa hora existe y
 * está libre, y la protección de verdad —que el horario esté en la grilla que
 * declaró el barbero, libre y dentro de la ventana— no la da la lista sino la
 * grilla. El cotejo contra la lista tenía sentido cuando el valor venía del id
 * de un botón, que es opaco; los botones de horario se fueron con D18.
 *
 * Cuando el horario no se puede, **trae alternativas en el mismo resultado**:
 * "te lo ganaron, pero tengo 14:40 y 15:20". Las consigue llamando a
 * `buscar_disponibilidad` con la fecha y la hora de lo que se perdió, así que
 * son las más cercanas a lo que el cliente quería y quedan guardadas para que
 * pueda contestar "la primera" (RF-2.4). Es el único lugar donde un ejecutor
 * llama a otro, y es a propósito: el compositor no puede consultar la base, y
 * mandarle al cliente un "no" a secas lo obliga a volver a preguntar.
 *
 * Las piezas que `confirmar_turno` también necesita —leer la agenda del
 * servicio, conseguir alternativas, olvidar la propuesta— se exportan desde acá
 * en vez de duplicarse: son los dos lados de la misma operación, y que las dos
 * mitades lean la configuración igual es parte de que el resumen que el cliente
 * leyó sea el turno que termina agendado.
 */

export type BaseDePreparacion = BaseDeDisponibilidad & Pick<PrismaClient, 'turno'>;

/**
 * Cuánto vale una propuesta sin confirmar.
 *
 * Es generoso a propósito, y no sale de `Barberia`: preparar **no reserva**, así
 * que una propuesta vieja no le saca el lugar a nadie y no hay nada que un
 * barbero quiera configurar acá. El riesgo de que el cliente tarde no es el
 * vencimiento sino que otro agarre el horario, y de eso se encarga el índice
 * único cuando confirma.
 *
 * Son seis horas porque es más que cualquier ida y vuelta real de WhatsApp —el
 * que contesta "dale" lo hace en minutos— y menos que un cambio de día: un
 * resumen de anoche que reapareciera confirmado a la mañana le daría un turno
 * que ya no tiene a la vista. El reseteo de sesión nueva de T27 la borra antes
 * igual, y `confirmar_turno` revalida todo de nuevo: esto es el último recurso,
 * no el mecanismo.
 */
export const HORAS_PARA_CONFIRMAR = 6;

const HORA_MS = 60 * 60 * 1000;
const MINUTO_MS = 60 * 1000;

/** El servicio como va en el resumen: con precio y duración, que el cliente lee. */
export interface ServicioPropuesto {
  id: string;
  nombre: string;
  precio: number;
  /** Lo que dura para el cliente, no lo que ocupa en la agenda. */
  duracionMin: number;
}

/**
 * Todo lo que RF-3.1 pide mostrar antes de pedir confirmación. Sin una línea de
 * texto armada: el mensaje es de `compose.ts`, incluido el aviso de que esto
 * **todavía no está agendado**.
 */
export interface ResumenPropuesta {
  servicio: ServicioPropuesto;
  /** El instante UTC: es lo que se guarda y lo que viaja a `confirmar_turno`. */
  inicio: Date;
  fecha: Fecha;
  hora: Hora;
  direccion: string;
  /** Los tres parámetros de RF-3.3, de `Barberia`. El texto lo arma el compositor. */
  politica: Politica;
  nombreTercero: string | null;
  expiraEn: Date;
}

/**
 * Un turno que el cliente ya tiene.
 *
 * Hasta A18 era el que `YA_TIENE_TURNO` devolvía para ofrecerle cambiarlo
 * (RF-3.5 de la 001). Desde RF-7.2 ya no frena nada: es uno de los que viajan
 * en la propuesta para que el mensaje pueda decirle cuáles tiene.
 */
export interface TurnoVigente {
  id: string;
  inicio: Date;
  fecha: Fecha;
  hora: Hora;
  servicio: ServicioPropuesto;
  nombreTercero: string | null;
}

/**
 * La hora que el cliente escribió y el horario de la grilla que tenía al lado,
 * cuando le estaba apuntando a uno (RF-2.9, T52d). Las dos cosas juntas porque
 * el mensaje nombra las dos: *"lo más cerca de las 09:30 que tengo es mañana a
 * las 09:20"* (la frase cambió en T52g: la vieja afirmaba que a esa hora no
 * abría, y eso solo era cierto antes de la apertura). `null` cuando no hay nada
 * que proponer, y el cliente
 * lee lo que hay como siempre.
 */
export interface AlQueApuntaba {
  pedida: Hora;
  horario: HorarioOfrecido;
}

/** Por qué un horario no se puede tomar, de los dos motivos que no son ocupación. */
export type PorqueNoValido = 'fuera_de_la_grilla' | 'fuera_de_la_ventana';

export type SalidaPrepararTurno =
  | {
      resultado: 'ok';
      propuesta: ResumenPropuesta;
      /**
       * Este horario es el que el cliente acababa de soltar (RF-2.6, A13).
       *
       * Lo decide el ejecutor y no el compositor: la marca sale de la mudanza,
       * que es un dato del sistema, y acá es donde está. El mensaje la usa para
       * nombrarlo como **el suyo** y no como un turno cualquiera.
       */
      vuelveAlViejo?: boolean;
      /**
       * Los turnos que el cliente **ya tiene** por delante (002, RF-7.2).
       *
       * La otra mitad del requisito: tomarlo como un turno más es la mitad
       * fácil, y la que de verdad hacía falta es que el mensaje le diga cuáles
       * tiene, porque si no se entera de que ahora tiene dos cuando llega el
       * día. Del más próximo al más lejano, como los devuelve el dominio.
       *
       * **Opcional, al revés que en `TURNO_ACTIVO`** (A17), y el motivo es cuál
       * es el caso común de cada uno: aquel código existe para contestar qué
       * turnos tiene —uno sin la lista no significa nada—, y éste contesta
       * *"te preparo este"*, que la mayoría de las veces se le contesta a
       * alguien que no tiene ninguno. Un `[]` en cada propuesta no le dejaría
       * al texto nada que decir y viajaría en cada llamada.
       */
      turnos?: TurnoVigente[];
    }
  /**
   * El horario no existe en la grilla del barbero, o cae fuera de la ventana de
   * reserva. Son dos mensajes distintos —"ese horario no lo tengo" y "para tan
   * pronto no puedo"— y el compositor necesita saber cuál.
   */
  | {
      resultado: 'SLOT_NO_VALIDO';
      porque: PorqueNoValido;
      servicio: ServicioPropuesto;
      horarios: HorarioOfrecido[];
      /** El de al lado, cuando le erró a la grilla por poco (T52d). */
      alQueApuntaba: AlQueApuntaba | null;
    }
  /** Se lo ganaron entre la oferta y el pedido (RF-3.4), con alternativas. */
  | {
      resultado: 'SLOT_OCUPADO';
      servicio: ServicioPropuesto;
      horarios: HorarioOfrecido[];
      /** El que soltó y ya no está: la otra mitad de RF-2.6 (A13). */
      vuelveAlViejo?: boolean;
    }
  /**
   * **Ese horario lo ocupa un turno del propio cliente** (RF-7, A23).
   *
   * La tercera duda abierta de RF-7 contestada, y es la más chica de las tres:
   * que dos turnos no se solapen ya lo garantiza el índice único de
   * `BloqueOcupado`, así que lo único que faltaba era el mensaje. Hasta acá
   * este caso salía por `SLOT_OCUPADO` y el cliente leía *"justo me lo
   * ganaron"*, que sobre su propio turno es falso dos veces: no se lo ganó
   * nadie, y el que está a esa hora es él.
   *
   * **Es un código aparte y no una marca sobre `SLOT_OCUPADO`** —como sí lo es
   * `vuelveAlViejo`—, porque no es el mismo hecho contado con un detalle más:
   * allá el horario se perdió y acá no se perdió nada. Y las dos marcas se
   * excluyen: el horario que soltó para mudarse no lo puede estar ocupando un
   * turno suyo.
   *
   * Lleva **el turno que está en el medio** con día y hora (RF-7.3) —sin eso el
   * mensaje le deja al cliente el mismo trabajo que antes— y las alternativas
   * de siempre, porque ningún *"no"* de este sistema se va solo.
   */
  | {
      resultado: 'SE_PISA_CON_EL_SUYO';
      turno: TurnoVigente;
      servicio: ServicioPropuesto;
      horarios: HorarioOfrecido[];
    }
  /**
   * **Ya tiene todos los turnos que puede tener** (RF-7, A22).
   *
   * Es la primera duda abierta de RF-7 contestada. Hasta A18 el límite era uno y
   * lo imponía el freno de este mismo ejecutor; cuando ese freno se fue no quedó
   * ninguno, y nada frenaba a alguien que reservara diez.
   *
   * Lleva **las dos cosas que el mensaje necesita**: el número —para explicar
   * por qué no, y sale de `Barberia`, nunca de una constante (RNF-3)— y los
   * turnos con día y hora (RF-7.3), para que pueda elegir cuál cancelar sin
   * tener que preguntar antes cuáles tiene.
   */
  | { resultado: 'TOPE_DE_TURNOS'; turnos: TurnoVigente[]; tope: number }
  | { resultado: 'SERVICIO_INEXISTENTE' }
  | { resultado: 'NEGOCIO_SIN_CONFIGURAR' };

export interface ContextoPrepararTurno {
  barberiaId: string;
  clienteId: string;
  conversacionId: string;
  ahora: Date;
  /**
   * El cambio a medio hacer, leído del estado por el despachador (A13).
   *
   * **Obligatorio y no opcional a propósito**, igual que en el ejecutor de
   * cancelar: es el único dato que distingue al que se arrepiente del que saca
   * un turno, así que un `?` dejaría que un llamador nuevo se lo olvide y se
   * quede en silencio con la conducta vieja. Que la respuesta pueda ser `null`
   * no es lo mismo que no contestar.
   *
   * Entra por parámetro y no se lee acá adentro aunque este ejecutor sí
   * conozca la conversación: el ciclo ya leyó el estado una vez, y dos
   * lecturas del mismo dato en el mismo ciclo son dos cosas que se pueden
   * contradecir.
   */
  mudanza: MudanzaPendiente | null;
}

export interface ArgumentosPrepararTurno {
  servicio_id: string;
  /** Un horario tal cual lo devolvió `buscar_disponibilidad`, en ISO con huso. */
  inicio: string;
  nombre_tercero?: string;
}

/** La configuración que las dos mitades necesitan, ya resuelta. */
export interface AgendaDelServicio {
  zona: string;
  bloqueMinutos: number;
  direccion: string;
  politica: Politica;
  /**
   * Cuántos turnos futuros puede tener un cliente a la vez (RF-7, A22).
   *
   * **No es un parámetro de la agenda** y por eso no está en `parametros`: no
   * depende del servicio ni de la grilla, es una regla sobre el cliente. Viaja
   * acá porque ésta es la lectura que los dos ejecutores que agendan ya hacen y
   * ya lee `Barberia`, así que no cuesta una consulta. Nunca una constante en
   * `src/` (RNF-3, principio 5).
   */
  maxTurnosFuturos: number;
  parametros: ParametrosAgenda;
  servicio: ServicioPropuesto;
  /** Los bloques y la grilla, como los quiere el dominio. */
  agenda: ServicioAgenda;
}

export type LecturaDeAgenda =
  | { leida: true; datos: AgendaDelServicio }
  | { leida: false; resultado: 'SERVICIO_INEXISTENTE' | 'NEGOCIO_SIN_CONFIGURAR' };

/**
 * La barbería y el servicio que hacen falta para decidir sobre un horario.
 *
 * Distingue "ese servicio no existe" de "este negocio no tiene nada cargado"
 * (RF-2.14), que son dos mensajes distintos y el segundo además avisa al
 * barbero. Un servicio sin un solo renglón declarado también es configuración
 * que falta: no hay horario que tomar ningún día.
 */
export async function leerAgendaDelServicio(
  db: BaseDePreparacion,
  barberiaId: string,
  servicioId: string,
): Promise<LecturaDeAgenda> {
  // Como en T36: una barbería que no existe sería un bug nuestro, y lo correcto
  // es que el ciclo lo registre como ERROR_INTERNO (RNF-2) y no devolver un
  // código de negocio que nadie va a mirar.
  const barberia = await db.barberia.findUniqueOrThrow({
    where: { id: barberiaId },
    select: {
      zonaHoraria: true,
      bloqueMinutos: true,
      ventanaReservaDias: true,
      anticipacionMinimaMin: true,
      direccion: true,
      horasCancelacionSinCargo: true,
      pctPenalidadCancelacion: true,
      pctPenalidadNoShow: true,
      maxTurnosFuturos: true,
    },
  });

  // El `where` lleva la barbería: un `servicio_id` de otro inquilino no se lee
  // ni con el id exacto, y el aislamiento no depende del modelo.
  const servicio = await db.servicio.findFirst({
    where: { id: servicioId, barberiaId, activo: true },
    select: {
      id: true,
      nombre: true,
      precio: true,
      duracionMin: true,
      bloques: true,
      horarios: { select: { diaSemana: true, hora: true } },
    },
  });

  if (servicio === null) {
    const activos = await db.servicio.count({ where: { barberiaId, activo: true } });

    return {
      leida: false,
      resultado: activos === 0 ? 'NEGOCIO_SIN_CONFIGURAR' : 'SERVICIO_INEXISTENTE',
    };
  }

  if (servicio.horarios.length === 0) {
    return { leida: false, resultado: 'NEGOCIO_SIN_CONFIGURAR' };
  }

  return {
    leida: true,
    datos: {
      zona: barberia.zonaHoraria,
      bloqueMinutos: barberia.bloqueMinutos,
      direccion: barberia.direccion,
      // El tope de turnos futuros por cliente (RF-7, A22). Viaja con esta
      // lectura porque es la que los dos ejecutores que agendan ya hacen, y
      // ésta ya lee `Barberia`: ponerlo acá no cuesta una consulta, y ponerlo
      // además en `DatosDelNegocio` dejaría dos fuentes para el mismo número.
      maxTurnosFuturos: barberia.maxTurnosFuturos,
      politica: {
        horasCancelacionSinCargo: barberia.horasCancelacionSinCargo,
        pctPenalidadCancelacion: barberia.pctPenalidadCancelacion,
        pctPenalidadNoShow: barberia.pctPenalidadNoShow,
      },
      parametros: {
        zonaHoraria: barberia.zonaHoraria,
        bloqueMinutos: barberia.bloqueMinutos,
        ventanaReservaDias: barberia.ventanaReservaDias,
        anticipacionMinimaMin: barberia.anticipacionMinimaMin,
        maxOfrecidos: MAX_HORARIOS_OFRECIDOS,
      },
      servicio: {
        id: servicio.id,
        nombre: servicio.nombre,
        precio: servicio.precio.toNumber(),
        duracionMin: servicio.duracionMin,
      },
      agenda: { bloques: servicio.bloques, horarios: servicio.horarios },
    },
  };
}

/**
 * Los bloques tomados que este candidato necesita, que corren hacia adelante
 * desde su inicio. Traer toda la ventana es para ofrecer; acá se revisa un
 * horario solo.
 */
export async function bloquesDelCandidato(
  db: BaseDePreparacion,
  barberiaId: string,
  inicio: Date,
  datos: AgendaDelServicio,
): Promise<Date[]> {
  const ultimo = new Date(
    inicio.getTime() + (datos.agenda.bloques - 1) * datos.bloqueMinutos * MINUTO_MS,
  );
  const ocupados = await db.bloqueOcupado.findMany({
    where: { barberiaId, inicio: { gte: inicio, lte: ultimo } },
    select: { inicio: true },
  });

  return ocupados.map((bloque) => bloque.inicio);
}

/**
 * El turno **del propio cliente** que ocupa alguno de los bloques que este
 * candidato necesita, o `null` (RF-7, A23).
 *
 * No contesta si el horario se puede tomar —eso ya lo dijo `revisarInicio`—
 * sino **quién lo tiene**, que es lo único que separa *"justo me lo ganaron"*
 * de *"ese horario se te pisa con el tuyo"*. Los dos salen del mismo `OCUPADO`,
 * y el primero, dicho a alguien que tiene el turno, es falso.
 *
 * **Lo contesta `BloqueOcupado` y no una cuenta de duraciones**, y de eso
 * depende que las dos respuestas no se puedan contradecir: es la misma tabla,
 * el mismo rango de bloques y la misma barbería que produjeron el veredicto.
 * Con `servicio.duracionMin` habría que suponer que un servicio ocupa
 * `ceil(duración / bloque)` bloques, y el barbero puede declarar dos bloques
 * para cuarenta minutos: ahí el ejecutor diría *"no es tuyo"* sobre un bloque
 * que sí lo es.
 *
 * El filtro va por la **relación** y no por `turnoId`: la ocupación externa
 * —Fresha, el rato que el barbero se bloqueó— no tiene turno (spec 003) y queda
 * afuera sola, y el turno de otro cliente tampoco entra, que es el aislamiento
 * de siempre.
 *
 * **Corre solo en el camino del error y solo si tiene turnos.** Sin turnos no
 * hay nada que pisar y se contesta sin preguntarle nada a la base; con turnos,
 * es una consulta por índice en la rama que ya paga la búsqueda de
 * alternativas.
 *
 * El `turnoId` se resuelve contra los turnos que el ejecutor **ya leyó** y no
 * contra la base otra vez: lo que el mensaje necesita —día, hora y servicio—
 * está ahí. Un bloque suyo que no esté entre ellos hoy no existe —cancelar
 * borra los bloques y el candidato es futuro—, y si existiera, contestar `null`
 * deja el mensaje genérico, que es lo peor que puede pasar y no una mentira.
 */
export async function elTurnoSuyoQuePisa(
  db: BaseDePreparacion,
  contexto: { barberiaId: string; clienteId: string },
  inicio: Date,
  datos: AgendaDelServicio,
  suyos: TurnoVigente[],
): Promise<TurnoVigente | null> {
  if (suyos.length === 0) return null;

  const ultimo = new Date(
    inicio.getTime() + (datos.agenda.bloques - 1) * datos.bloqueMinutos * MINUTO_MS,
  );
  const pisados = await db.bloqueOcupado.findMany({
    where: {
      barberiaId: contexto.barberiaId,
      inicio: { gte: inicio, lte: ultimo },
      turno: { clienteId: contexto.clienteId },
    },
    select: { turnoId: true },
    orderBy: { inicio: 'asc' },
  });

  for (const bloque of pisados) {
    const suyo = suyos.find((turno) => turno.id === bloque.turnoId);
    if (suyo !== undefined) return suyo;
  }

  return null;
}

/**
 * La propuesta anterior se borra en **cualquier** camino que no termine en una
 * propuesta nueva ni en un turno.
 *
 * Si no se borrara, el cliente que pidió otro horario y recibió "ese está
 * ocupado, tengo estos" podría decir "dale" y confirmar la propuesta de antes,
 * que no es la que tiene a la vista: se iría con un turno que no pidió. Lo que
 * está mirando son las alternativas, y para tomar una de esas hay que volver a
 * pasar por `preparar_turno`.
 */
export async function olvidarPropuesta(
  db: BaseDePreparacion,
  conversacionId: string,
): Promise<void> {
  await guardarPropuesta(db, conversacionId, null);
}

/**
 * Los horarios que sí se pueden, lo más cerca posible de lo que el cliente
 * quería. Es `buscar_disponibilidad` entera y no una consulta aparte: así las
 * alternativas se eligen con el mismo criterio de cercanía (RF-2.11, RF-2.12) y
 * quedan guardadas en la conversación para que el cliente pueda contestar "la
 * primera" (RF-2.4).
 *
 * Si tampoco hay alternativas, la lista vuelve vacía y el compositor dirá lo que
 * corresponda: acá no hay un error que agregar.
 */
export async function alternativasA(
  db: BaseDePreparacion,
  contexto: { barberiaId: string; conversacionId: string; ahora: Date },
  servicioId: string,
  preferencia: { fecha_preferida?: string; hora_preferida?: string },
): Promise<HorarioOfrecido[]> {
  const salida = await buscarDisponibilidad(
    db,
    {
      barberiaId: contexto.barberiaId,
      conversacionId: contexto.conversacionId,
      ahora: contexto.ahora,
      // **No es el pedido del cliente: son alternativas** (A14). Lo que vuelve
      // de acá lo lista otro mensaje —el del horario que no se pudo—, y la
      // hora que se pasa por preferencia es justamente la que falló. Si esto
      // dijera `true`, una propuesta vencida cuyo horario sigue libre volvería
      // con una sola opción, que es sacarle salidas al que se quedó sin la
      // suya.
      esElPedidoDelCliente: false,
    },
    { servicio_id: servicioId, ...preferencia },
  );

  return salida.resultado === 'ok' || salida.resultado === 'DIA_SIN_ATENCION'
    ? salida.horarios
    : [];
}

/**
 * Qué proponerle al que le erró a la grilla, para el mensaje.
 *
 * La cuenta la hace el dominio; acá solo se busca de vuelta el `HorarioOfrecido`
 * que le corresponde, porque el mensaje necesita la fecha y la hora locales y no
 * un instante.
 *
 * Solo con `fuera_de_la_grilla`. Fuera de la ventana el problema no es la hora
 * sino el día —el aviso es *"para tan pronto"* o *"para tan lejos no puedo"*— y
 * ahí una propuesta de horario le contesta algo que no preguntó.
 *
 * Las alternativas se piden con la fecha y la hora que escribió, así que el más
 * cercano de todos está entre ellas: buscar sobre esta lista y no sobre la
 * grilla entera deja de regalo que lo que se propone **ya se le está
 * ofreciendo**.
 */
export function leApuntaba(args: {
  pedido: Date;
  pedida: Hora;
  porque: PorqueNoValido;
  alternativas: HorarioOfrecido[];
  parametros: ParametrosAgenda;
}): AlQueApuntaba | null {
  if (args.porque !== 'fuera_de_la_grilla') return null;

  const elegido = horarioAlQueApuntaba({
    pedido: args.pedido,
    candidatos: args.alternativas.map((horario) => horario.inicio),
    parametros: args.parametros,
  });
  if (elegido === null) return null;

  const horario = args.alternativas.find(
    (candidato) => candidato.inicio.getTime() === elegido.getTime(),
  );

  return horario === undefined ? null : { pedida: args.pedida, horario };
}

/**
 * La preferencia con la que se piden las alternativas, según por qué falló.
 *
 * Fuera de la ventana se piden **sin la fecha**: el día que pidió no se puede, y
 * buscar en él devolvería el mismo rechazo. Con la hora sola, lo que vuelve es
 * el día más próximo a esa hora del día, que es lo más parecido a lo que quería.
 */
export function preferenciaDeAlternativas(
  local: { fecha: Fecha; hora: Hora },
  porque: PorqueNoValido,
): { fecha_preferida?: string; hora_preferida?: string } {
  return porque === 'fuera_de_la_ventana'
    ? { hora_preferida: local.hora }
    : { fecha_preferida: local.fecha, hora_preferida: local.hora };
}

/**
 * La respuesta a un horario que la grilla no tiene (RF-5.1, A2).
 *
 * Está acá afuera porque desde A2 la rama corre **antes** del chequeo del turno
 * vigente, y dejarla en línea partía la lectura del orden justo donde importa
 * entenderlo. No cambió nada de lo que hace: las alternativas con su preferencia
 * (`preferenciaDeAlternativas`), la hora de al lado de T52d y su anotación en
 * `horariosOfrecidos`.
 *
 * **No llama a `olvidarPropuesta`**: eso lo hace quien la llama, igual que las
 * otras ramas, para que el "acá no queda nada preparado" se lea en el mismo
 * lugar en todas.
 */
async function elHorarioQueNoExiste(
  db: BaseDePreparacion,
  contexto: ContextoPrepararTurno,
  datos: AgendaDelServicio,
  inicio: Date,
  porque: PorqueNoValido,
): Promise<SalidaPrepararTurno> {
  const local = aLocal(inicio, datos.zona);

  const alternativas = await alternativasA(
    db,
    contexto,
    datos.servicio.id,
    preferenciaDeAlternativas(local, porque),
  );

  const apuntaba = leApuntaba({
    pedido: inicio,
    pedida: local.hora,
    porque,
    alternativas,
    parametros: datos.parametros,
  });

  // La hora de al lado **queda escrita** (T52f, viene de T52e). El mensaje que la
  // propone no lista las alternativas, así que lo último que el cliente vio es
  // esa hora y nada más: `horariosOfrecidos` tiene que decir eso y no la tanda
  // que `alternativasA` acaba de guardar. Sin esto, el sistema no sabe que
  // prometió nada —se midió: el modelo prepara 4 de 7 veces y las otras se
  // desdice— y el atajo del botón no puede cotejarla.
  if (apuntaba !== null) {
    await guardarHorariosOfrecidos(db, contexto.conversacionId, [apuntaba.horario.inicio]);
  }

  return {
    resultado: 'SLOT_NO_VALIDO',
    porque,
    servicio: datos.servicio,
    horarios: alternativas,
    alQueApuntaba: apuntaba,
  };
}

/**
 * Los turnos que el cliente ya tiene, en la hora de la barbería (RF-7.2, A22).
 *
 * Estaba escrito adentro de la rama de `ok` hasta A22. Salió afuera porque ahora
 * lo leen dos cosas —el tope y el resumen— y la conversión a hora local tiene
 * que ser la misma para las dos: un `aLocal` de más o de menos no se ve en los
 * tipos y sale por el lado del cliente, que lee una hora en UTC.
 */
export async function turnosFuturosDelCliente(
  db: BaseDePreparacion,
  contexto: { barberiaId: string; clienteId: string; ahora: Date },
  zona: string,
): Promise<TurnoVigente[]> {
  const suyos = await turnosFuturosActivos(db, {
    barberiaId: contexto.barberiaId,
    clienteId: contexto.clienteId,
    ahora: contexto.ahora,
  });

  return suyos.map((turno) => {
    const suyo = aLocal(turno.inicio, zona);

    return {
      id: turno.id,
      inicio: turno.inicio,
      fecha: suyo.fecha,
      hora: suyo.hora,
      // El precio del turno que ya tiene, no el de la lista de hoy.
      servicio: { ...turno.servicio, precio: turno.precio },
      nombreTercero: turno.nombreTercero,
    };
  });
}

export async function prepararTurno(
  db: BaseDePreparacion,
  contexto: ContextoPrepararTurno,
  argumentos: ArgumentosPrepararTurno,
): Promise<SalidaPrepararTurno> {
  const lectura = await leerAgendaDelServicio(db, contexto.barberiaId, argumentos.servicio_id);
  if (!lectura.leida) {
    await olvidarPropuesta(db, contexto.conversacionId);
    return { resultado: lectura.resultado };
  }

  const datos = lectura.datos;

  // **Cuáles tiene, leídos una sola vez y usados por dos cosas** (A22). Hasta
  // acá esta consulta vivía abajo, con la propuesta ya decidida, porque lo
  // único que la necesitaba era el resumen. El tope la necesita **antes** de
  // proponer nada, así que subió; y como es la misma lectura, sigue siendo una
  // sola consulta. Lo que se paga es que ahora también corre en los caminos que
  // no terminan en un resumen —el horario que no existe, el ocupado—, y es un
  // precio barato: son los caminos del error, no el de siempre.
  const suyos = await turnosFuturosDelCliente(db, contexto, datos.zona);

  // **Y el tope va primero de todo** (RF-7, A22). Antes que la grilla a
  // propósito: al que ya no puede sacar otro, decirle *"ese horario no lo
  // tengo"* lo manda a elegir una hora para después negarle el turno igual.
  // Son dos mensajes para un solo "no".
  if (suyos.length >= datos.maxTurnosFuturos) {
    // No se olvida ninguna propuesta vieja y no se escribe ninguna nueva: este
    // camino no deja nada que confirmar, que es lo que lo vuelve un tope de
    // verdad y no un cartel.
    return { resultado: 'TOPE_DE_TURNOS', turnos: suyos, tope: datos.maxTurnosFuturos };
  }

  const inicio = new Date(argumentos.inicio);
  const legible = !Number.isNaN(inicio.getTime());

  // **Una sola revisión, leída por las tres ramas de abajo** (A2, DT1). Hasta
  // RF-5 se llamaba dos veces con los mismos argumentos —una adentro de
  // `YA_TIENE_TURNO` para decidir si anotar la mudanza y otra en el camino
  // normal—, y esa duplicación era puro síntoma del orden invertido: la rama de
  // arriba necesitaba saber lo que la de abajo iba a calcular. Con la grilla
  // arriba se calcula una vez y se reparte, y de paso se ahorra una consulta a
  // `bloquesDelCandidato`.
  //
  // Con el instante ilegible no hay nada que revisar y queda en `null`: ver la
  // rama del ilegible, más abajo, que es donde se contesta.
  const revision = legible
    ? revisarInicio({
        inicio,
        servicio: datos.agenda,
        ocupados: await bloquesDelCandidato(db, contexto.barberiaId, inicio, datos),
        parametros: datos.parametros,
        ahora: contexto.ahora,
      })
    : null;

  // **RF-5.1: la hora que no existe se contesta antes que el turno vigente**
  // (A2, D6). Medido el 2026-11-21: el cliente pidió las 20:00 de un viernes
  // —que en esa agenda no existen, lo último es 18:40— y leyó *"ya tenés turno
  // el martes a las 18:00, ¿lo querés cambiar por este?"*. Una pregunta sobre
  // cambiar su turno por un horario que no existe. El código ya sabía la
  // respuesta: la calculaba adentro de la otra rama y la usaba solo para no
  // anotar la mudanza. Nadie se la decía al cliente.
  //
  // **Sube solo la grilla, y la asimetría se resolvió sola en A18.**
  // `revisarInicio` devuelve en la misma llamada los motivos de grilla y el
  // `OCUPADO`, así que *"subir la validación"* no era una sola cosa:
  //
  // - `fuera_de_la_grilla` y `fuera_de_la_ventana` suben, porque es lo que
  //   RF-5.1 pide textual —decírselo **y** ofrecerle lo que sí hay—.
  // - `OCUPADO` **no** subió, porque mientras el turno vigente frenaba su
  //   respuesta eran alternativas para un segundo turno que el cliente no podía
  //   sacar.
  // - El instante ilegible **tampoco**, por lo mismo y porque un instante que no
  //   se puede leer no es *"una hora en la que la barbería no atiende"*: es un
  //   error del modelo, no un pedido del cliente.
  //
  // A2 dejó anotado que la asimetría se iba a ir sola cuando entrara RF-7, y se
  // fue sin mover nada: RF-7.2 sacó el freno que había en el medio, así que los
  // dos casos bajan solos hasta la rama que ofrece alternativas y ésa pasó a ser
  // la respuesta correcta. Lo que queda es que `revisarInicio` se llama una
  // sola vez, que era la otra mitad de A2.
  if (revision !== null && !revision.ofrecible && revision.motivo !== 'OCUPADO') {
    await olvidarPropuesta(db, contexto.conversacionId);

    return elHorarioQueNoExiste(
      db,
      contexto,
      datos,
      inicio,
      revision.motivo === 'FUERA_DE_LA_VENTANA' ? 'fuera_de_la_ventana' : 'fuera_de_la_grilla',
    );
  }

  // **RF-7.2: tener un turno dejó de frenar** (A18). Acá había una rama que
  // cortaba con `YA_TIENE_TURNO` —*"ya tenés turno el sábado a las 10:00, ¿lo
  // querés cambiar por este?"*— y era el límite deliberado de la 001 (RF-3.5).
  // El 2026-11-19 el builder quiso una tintura teniendo un corte y el agente se
  // mareó: pedir un segundo turno no es pedir cambiar el primero. Lo que el
  // requisito pide es tomarlo como uno más **y decirle cuáles tiene**, y eso
  // último viaja en la propuesta, más abajo.
  //
  // **Con el freno se fue la escritura de la mudanza de T52f**, que vivía acá y
  // no tenía otro lugar. No es un olvido: esa escritura leía *"quiso otro
  // horario teniendo uno"* como *"se quiere mudar"*, y esa lectura era cierta
  // solamente mientras el segundo turno fuera imposible. Ahora el mismo pedido
  // llega hasta la propuesta, que borra la mudanza al guardarse, así que
  // anotarla acá sería anotarla y borrarla en la misma llamada.
  //
  // **A24 la mudó a la rama donde el pedido sigue siendo imposible por su
  // propio turno** —`SE_PISA_CON_EL_SUYO`, más abajo—, que es el único caso que
  // quedó donde lo que se interpone es un turno suyo. Todo lo que la **lee**
  // nunca se movió: el `CANCELADO` que ofrece el horario nuevo, la confirmación
  // que A12 no vuelve a pedir, el arrepentido de A13 y el bloque del prompt.

  // **El instante ilegible queda acá abajo, y es una decisión de A2.** Podría
  // haber subido con la grilla —el resultado es el mismo `SLOT_NO_VALIDO`— y no
  // subió por dos motivos: su respuesta también es una lista de alternativas,
  // igual que la del ocupado —y cuando se decidió, para un segundo turno que el
  // cliente todavía no podía sacar—; y un instante que no se puede leer **no es
  // una hora en la que la barbería no atiende**, que es lo que RF-5.1 nombra. Es un error del modelo, no un pedido
  // del cliente. Sin instante no se puede ni ubicar el día, así que las
  // alternativas salen sin preferencia: lo que haya más próximo.
  if (revision === null) {
    await olvidarPropuesta(db, contexto.conversacionId);

    return {
      resultado: 'SLOT_NO_VALIDO',
      porque: 'fuera_de_la_grilla',
      servicio: datos.servicio,
      horarios: await alternativasA(db, contexto, datos.servicio.id, {}),
      // Sin un instante no hay hora que nombrar ni a qué apuntarle.
      alQueApuntaba: null,
    };
  }

  // **RF-2.6: el que se arrepiente** (A13, D9). Este horario puede ser justo el
  // que el cliente acaba de soltar para mudarse. Hasta A18 acá abajo no había
  // llegado nadie con un turno por delante —la rama del freno contestaba por
  // él—; ahora llegan los dos, y eso no cambia nada: lo que la marca mira es el
  // horario que soltó, no cuántos turnos tiene. Las dos
  // respuestas que siguen son las mismas de siempre; lo único que cambia es
  // que el mensaje sabe que ese horario era **el suyo**.
  //
  // Que siga libre o no **lo contesta la agenda**, no esta marca: entre la
  // cancelación y el arrepentimiento el horario volvió al mundo y lo pudo
  // tomar cualquiera, incluso Fresha desde el mismo calendario. Por eso la
  // marca viaja sobre los dos resultados y no reemplaza a ninguno.
  const vuelveAlViejo = esElHorarioQueSolto(contexto.mudanza, inicio, contexto.ahora);

  // Se lo ganaron entre la oferta y el pedido (RF-3.4). Llegar hasta acá sin ser
  // ofrecible **solo puede ser `OCUPADO`**: los motivos de grilla ya contestaron
  // arriba. Es la mitad de `revisarInicio` que no subió, y el porqué está en el
  // comentario de la revisión.
  if (!revision.ofrecible) {
    await olvidarPropuesta(db, contexto.conversacionId);

    const local = aLocal(inicio, datos.zona);
    const horarios = await alternativasA(db, contexto, datos.servicio.id, {
      fecha_preferida: local.fecha,
      hora_preferida: local.hora,
    });

    // **Y quién tiene ese bloque** (RF-7, A23). La pregunta va acá abajo, con
    // el "no" ya decidido: lo que cambia no es si el horario se puede tomar
    // sino cuál de los dos "no" se le dice. Se pregunta **antes** que
    // `vuelveAlViejo` porque lo que el cliente tiene le gana a lo que hizo
    // cualquier otro: si el bloque es de un turno suyo, no se lo ganó nadie.
    const elSuyo = await elTurnoSuyoQuePisa(db, contexto, inicio, datos, suyos);

    if (elSuyo !== null) {
      // **Y el cambio queda anotado** (RF-2.1, A24). Acá es donde la mudanza de
      // T52f volvió a tener quien la escriba. Su definición es *"el turno que
      // el cliente quiso cuando ya tenía uno, y cuál se lo bloqueaba"*, y éste
      // es el único caso que quedó donde eso es **literal**: en todos los demás
      // tener un turno dejó de bloquear nada (RF-7.2), y por eso A18 se llevó
      // puesto al productor viejo —leía *"quiso otro horario teniendo uno"*
      // como *"se quiere mudar"*, y eso solo era cierto mientras el segundo
      // turno fuera imposible—. Acá lo es, y lo es **por su propio turno**.
      //
      // Lo que le compra al cliente es el paso que A12 sacó: si pide que le
      // cancelen ese turno y no hay cargo, se cancela sin volver a preguntarle
      // y el mensaje le ofrece este horario (RF-2.1, RF-2.4). Si en cambio toma
      // una de las alternativas, el `ok` de más abajo la borra sola.
      //
      // **El horario que suelta es el del turno y no el que pidió**: cuando lo
      // que se pisa es el segundo bloque, el turno empieza antes. Es el dato
      // con el que RF-2.6 reconoce al que vuelve atrás.
      await guardarMudanza(db, contexto.conversacionId, {
        servicioId: datos.servicio.id,
        inicio,
        nombreTercero: argumentos.nombre_tercero ?? null,
        turnoId: elSuyo.id,
        inicioViejo: elSuyo.inicio,
        // La primera mitad: el turno viejo está entero y puede quedarse así.
        viejoCancelado: false,
        expiraEn: new Date(contexto.ahora.getTime() + HORAS_PARA_CONFIRMAR * HORA_MS),
      });

      return {
        resultado: 'SE_PISA_CON_EL_SUYO',
        turno: elSuyo,
        servicio: datos.servicio,
        horarios,
      };
    }

    return {
      resultado: 'SLOT_OCUPADO',
      servicio: datos.servicio,
      horarios,
      vuelveAlViejo,
    };
  }

  const local = aLocal(inicio, datos.zona);
  const expiraEn = new Date(contexto.ahora.getTime() + HORAS_PARA_CONFIRMAR * HORA_MS);
  const nombreTercero = argumentos.nombre_tercero ?? null;

  await guardarPropuesta(db, contexto.conversacionId, {
    servicioId: datos.servicio.id,
    inicio,
    expiraEn,
    nombreTercero,
  });

  // La mudanza terminó: el horario nuevo ya tiene su resumen esperando el sí
  // (T52f). Dejarla viva haría que la próxima cancelación —la que sea— le
  // ofreciera preparar esto de nuevo.
  //
  // **También cuando lo que se preparó fue el viejo** (RF-2.6): el que vuelve
  // atrás decidió no mudarse, y el cambio se cierra igual.
  await guardarMudanza(db, contexto.conversacionId, null);

  // **Y cuáles tiene ya** (RF-7.2): los mismos que leyó el tope allá arriba, sin
  // una segunda consulta. Viaja solo cuando hay alguno, que es el caso raro.
  return {
    resultado: 'ok',
    ...(suyos.length === 0 ? {} : { turnos: suyos }),
    propuesta: {
      servicio: datos.servicio,
      inicio,
      fecha: local.fecha,
      hora: local.hora,
      direccion: datos.direccion,
      politica: datos.politica,
      nombreTercero,
      expiraEn,
    },
    vuelveAlViejo,
  };
}
