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

/** El turno que el cliente ya tiene, para poder ofrecerle cambiarlo (RF-3.5). */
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
  /** Ya tiene uno por delante: se le informa y se le ofrece cambiarlo (RF-3.5). */
  | { resultado: 'YA_TIENE_TURNO'; turno: TurnoVigente }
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
  // **Sube solo la grilla, y la asimetría es deliberada.** `revisarInicio`
  // devuelve en la misma llamada los motivos de grilla y el `OCUPADO`, así que
  // *"subir la validación"* no era una sola cosa:
  //
  // - `fuera_de_la_grilla` y `fuera_de_la_ventana` suben, porque es lo que
  //   RF-5.1 pide textual —decírselo **y** ofrecerle lo que sí hay—.
  // - `OCUPADO` **no**, porque ahí la respuesta es una lista de alternativas
  //   para un segundo turno que hoy el cliente no puede sacar, que es lo que la
  //   rama de `YA_TIENE_TURNO` viene defendiendo desde T37.
  // - El instante ilegible **tampoco**, por lo mismo y porque un instante que no
  //   se puede leer no es *"una hora en la que la barbería no atiende"*: es un
  //   error del modelo, no un pedido del cliente.
  //
  // La asimetría se va sola cuando entre RF-7: con más de un turno permitido,
  // ofrecer alternativas pasa a ser la respuesta correcta y `OCUPADO` sube sin
  // discusión.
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

  // RF-3.5: a quien ya tiene turno hay que decirle eso, y no ofrecerle
  // alternativas para un segundo turno que no va a poder sacar.
  //
  // El dominio devuelve todos los que tiene (A15) y acá se mira el primero: el
  // freno sigue siendo el de hoy, y **sacarlo es RF-7.2**, que es otra tarea.
  // Cuando llegue, lo que cambia es esta rama entera y no esta línea.
  const vigente =
    (
      await turnosFuturosActivos(db, {
        barberiaId: contexto.barberiaId,
        clienteId: contexto.clienteId,
        ahora: contexto.ahora,
      })
    )[0] ?? null;

  if (vigente !== null) {
    await olvidarPropuesta(db, contexto.conversacionId);

    // **Acá se anota la mudanza** (T52f). Es el instante exacto en que el
    // sistema se entera de que el cliente quiso otro horario teniendo uno, y
    // es por donde pasaron las dos conversaciones que terminaron mal. Si no
    // quedara escrito, la intención viajaría solo adentro del modelo a lo
    // largo de cuatro llamadas, y entre la cancelación y el turno siguiente
    // hay un turno de conversación donde se pierde.
    //
    // Con el `inicio` ilegible **no se escribe nada**: una mudanza a medio
    // escribir le ofrecería al cliente preparar un horario que nadie puede
    // leer. Ese caso sigue por el camino de abajo, que ya lo contempla.
    //
    // Y **solo si ese horario se podría tomar de verdad**. Antes de A2 eso era
    // una guarda que había que poner acá a mano, porque `YA_TIENE_TURNO` cortaba
    // antes de mirar la grilla y hasta esta rama llegaba cualquier cosa: en la
    // relectura del 2026-11-19 llegó un *"a las 13?"*, que en esta agenda no
    // existe, se guardó igual, y el mensaje de la cancelación terminó
    // ofreciendo **las 13:00**. Ahora la grilla ya contestó más arriba, así que
    // lo único que puede llegar sin ser ofrecible es un horario **ocupado** —y
    // ese tampoco se anota, por el mismo motivo: si al cancelar se lo
    // ofreciera, el `sí` del cliente chocaría con `SLOT_OCUPADO`—.
    //
    // Cuando no se puede tomar, la de antes **queda como estaba** en vez de
    // borrarse: es la última intención que el sistema sí supo validar, y
    // borrarla dejaría la cancelación sin nada que ofrecer, que es el agujero
    // que T52f vino a tapar.
    if (revision !== null && revision.ofrecible) {
      await guardarMudanza(db, contexto.conversacionId, {
        servicioId: datos.servicio.id,
        inicio,
        nombreTercero: argumentos.nombre_tercero ?? null,
        turnoId: vigente.id,
        // El horario que suelta, además del turno que lo tenía (RF-2.6, A13).
        // Es el mismo instante y el id ya está arriba, pero el id deja de
        // servir apenas ese turno se cancela —y se cancela enseguida—: lo que
        // el arrepentido necesita que el sistema recuerde es la hora.
        inicioViejo: vigente.inicio,
        expiraEn: new Date(contexto.ahora.getTime() + HORAS_PARA_CONFIRMAR * HORA_MS),
      });
    }

    const local = aLocal(vigente.inicio, datos.zona);

    return {
      resultado: 'YA_TIENE_TURNO',
      turno: {
        id: vigente.id,
        inicio: vigente.inicio,
        fecha: local.fecha,
        hora: local.hora,
        // El precio del turno que ya tiene, no el de la lista de hoy.
        servicio: { ...vigente.servicio, precio: vigente.precio },
        nombreTercero: vigente.nombreTercero,
      },
    };
  }

  // **El instante ilegible queda acá abajo, y es una decisión de A2.** Podría
  // haber subido con la grilla —el resultado es el mismo `SLOT_NO_VALIDO`— y no
  // subió por dos motivos: su respuesta también es una lista de alternativas
  // para un segundo turno que hoy no se puede sacar, igual que el ocupado; y un
  // instante que no se puede leer **no es una hora en la que la barbería no
  // atiende**, que es lo que RF-5.1 nombra. Es un error del modelo, no un pedido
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

  // **RF-2.6: el que se arrepiente** (A13, D9). Acá abajo el cliente no tiene
  // ningún turno por delante —la rama de arriba ya contestó por el que sí—, y
  // este horario puede ser justo el que acaba de soltar para mudarse. Las dos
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

    return {
      resultado: 'SLOT_OCUPADO',
      servicio: datos.servicio,
      horarios: await alternativasA(db, contexto, datos.servicio.id, {
        fecha_preferida: local.fecha,
        hora_preferida: local.hora,
      }),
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

  return {
    resultado: 'ok',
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
