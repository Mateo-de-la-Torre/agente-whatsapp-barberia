import type { PrismaClient } from '@prisma/client';
import {
  evaluarDisponibilidad,
  rangoDeOcupacion,
  type HorarioDeclarado,
  type TramoVigente,
  horarioVigente,
  type ParametrosAgenda,
  type PreferenciaHorario,
  type ServicioAgenda,
} from '../../domain/availability';
import { normalizarFranja, tramoDeLaFranja, type Franja } from '../../domain/franja';
import { aLocal, diaSemanaLocal, type Fecha, type Hora } from '../../domain/time';
import { guardarHorariosOfrecidos } from '../../conversation/state';

/**
 * Qué horarios hay libres: el ejecutor que conecta el dominio con la base
 * (RF-2.3 a RF-2.16).
 *
 * El algoritmo no está acá —está en `domain/availability.ts`, que es una función
 * pura y se prueba sin levantar nada—. Lo de este archivo es lo que esa función
 * no puede hacer: leer los parámetros de agenda de `Barberia`, la grilla que el
 * barbero declaró en `HorarioServicio`, los bloques tomados en el rango exacto
 * que el descarte necesita, y traducir el diagnóstico a los resultados del
 * contrato. **Ninguno de esos valores está en el código** (principio 5): la
 * zona, el tamaño de bloque, la ventana y la anticipación son de cada inquilino.
 *
 * Es el único lugar del sistema que sabe qué se le puede ofrecer a un cliente, y
 * por eso es también el que deja los horarios guardados en la conversación: lo
 * que se ofreció es lo que después hay que poder cotejar cuando el cliente
 * conteste "las 10" o "la primera" (RF-2.4, D6, T45).
 *
 * Como todos los ejecutores, devuelve un resultado **tipado y discriminado** y
 * nunca texto listo para enviar: el mensaje con los días en forma relativa
 * ("hoy", "mañana", "el jueves") lo arma `compose.ts` en T41-T43. Por eso un
 * horario sale como instante **y** como hora local, y no como una etiqueta ya
 * escrita: el instante es lo que viaja a `preparar_turno`, la hora local es lo
 * que el cliente lee, y quien decide cómo se escribe es el compositor.
 */

/** Lo único que este ejecutor necesita de Prisma. */
export type BaseDeDisponibilidad = Pick<
  PrismaClient,
  'barberia' | 'servicio' | 'bloqueOcupado' | 'conversacion'
>;

/**
 * Cuántos horarios se ofrecen. RF-2.3 pide entre 3 y 5, y son 3 porque es lo
 * que RF-2.16 describe —uno temprano, uno del mediodía y uno de la tarde— y lo
 * que se lee de un vistazo en un mensaje de WhatsApp.
 *
 * No sale de `Barberia` y no es una excepción al principio 5: no es
 * configuración del negocio sino cuántos entran en un mensaje legible, que es
 * una decisión de presentación. Vive acá hasta que exista el compositor; T43 es
 * el que puede moverlo a 5 con los mensajes reales a la vista.
 */
export const MAX_HORARIOS_OFRECIDOS = 3;

const DIA_MS = 24 * 60 * 60 * 1000;

/** Un horario ofrecible, en las dos formas que hacen falta más adelante. */
export interface HorarioOfrecido {
  /** El instante UTC. Es lo que viaja a `preparar_turno` y lo que se guarda. */
  inicio: Date;
  /** La fecha local, `YYYY-MM-DD`. */
  fecha: Fecha;
  /** La hora local, `HH:mm`: lo que el cliente lee. */
  hora: Hora;
}

/** De qué servicio se está hablando. Sin el precio: eso es `listar_servicios`. */
export interface ServicioBuscado {
  id: string;
  nombre: string;
  /**
   * El precio y la duración, que antes no viajaban (R11 de la 007).
   *
   * No cambian ni lo que este ejecutor decide ni el texto que se compone: la
   * oferta de horarios no nombra un precio. Entran para que **los hechos los
   * tengan** —RF-4.2 y RF-4.4—, que es la única excepción que el plan le deja
   * a los ejecutores. Con esto todas las salidas que llevan un `servicio` lo
   * llevan completo, y los hechos no necesitan campos opcionales.
   */
  precio: number;
  /** Lo que dura para el cliente, no lo que ocupa en la agenda. */
  duracionMin: number;
}

export type SalidaBuscarDisponibilidad =
  | {
      resultado: 'ok';
      servicio: ServicioBuscado;
      horarios: HorarioOfrecido[];
      /**
       * La hora que el cliente nombró, o `null` si no nombró ninguna (R11).
       *
       * Viaja para que los hechos puedan decir si **esa** hora está entre las
       * ofrecidas (`pedidaEstaLibre`, RF-3.4): sin ella, la redacción no tiene
       * con qué contestar *"sí, el martes a las 16:00 lo tengo"* y vuelve a
       * tirar la grilla, que es lo que RF-5.3 de la 002 pide no hacer.
       *
       * Es la hora **pedida** y no una de las ofrecidas: puede no estar entre
       * ellas, y ahí está justamente el dato.
       */
      pedida: Hora | null;
      /**
       * La hora que pidió **está libre**, y es la única que se le ofrece
       * (RF-3.1, A14). `null` cuando no pidió hora, cuando esa hora no se
       * puede, o cuando la búsqueda no contesta un pedido del cliente.
       *
       * Es el mismo horario que queda solo en `horarios`, y viaja aparte
       * porque el mensaje tiene que poder decir **que es el que pidió**: con
       * un horario suelto, lo único que se puede escribir es "lo que tengo".
       * El compositor no lo puede deducir —depende del día pedido, que no está
       * en esta salida— y los hechos tampoco (ver `pedidaEstaLibre`).
       *
       * Opcional en el tipo y nunca ausente en la salida de verdad, por lo
       * mismo que `vuelveAlViejo` en `preparar_turno`: exigirlo obligaría a
       * tocar una treintena de literales de test que no tienen nada que ver
       * con esto, y los tests del ejecutor lo piden `null` de frente.
       */
      pedidaLibre?: HorarioOfrecido | null;
      /**
       * El cliente pidió una hora —o una franja— y después del último que se
       * le ofrece no queda nada más ese día (T52b).
       *
       * Las dos condiciones juntas y resueltas acá, porque las dos son
       * política: el dato de la agenda lo da el dominio, y **cuándo
       * corresponde decírselo** lo decide el ejecutor. Al que no pidió hora no
       * se le dice: no está empujando contra el borde y sería ruido.
       */
      sinNadaMasTarde: boolean;
      /**
       * El cliente pidió una franja y **no quedó nada en ella**: lo que se le
       * ofrece es de otra parte del día (T52g).
       *
       * Por el mismo motivo que `sinNadaMasTarde` se decide acá y no en el
       * dominio: el dato de la agenda lo da `evaluarDisponibilidad`, y **cuándo
       * corresponde decírselo** es política. Medido el 2026-11-17: a las 13:47
       * el cliente pidió *“mostrame a la mañana”* y recibió tres horarios de la
       * tarde sin una palabra de que eran de otra parte del día —los horarios
       * estaban bien, lo que faltaba era decirlo—, y el modelo tapó el agujero
       * solo, con una disculpa por algo que escribió el sistema.
       *
       * Lleva **cuál** franja y no un booleano porque el texto cambia: con la
       * mañana vacía lo que hay es más tarde, y con la tarde vacía más
       * temprano. Y lleva **de qué día**, que es el que el cliente pidió: la
       * búsqueda se derrama al día siguiente cuando el pedido no entra, así
       * que nombrar el día del primer horario ofrecido diría *“el martes a la
       * mañana no me queda nada”* a quien preguntó por el sábado. `null`
       * cuando no pidió día: ahí la franja se mira contra todo lo ofrecido.
       */
      franjaVacia: { franja: Franja; fecha: Fecha | null } | null;
      /**
       * El cliente pidió un día y **no quedó en él ningún horario libre**
       * (RF-4.3). Lleva el día pedido, que es el que el texto nombra: lo que se
       * le ofrece es de otros días, por definición.
       *
       * **No es `DIA_SIN_ATENCION`**, y esa es la mitad del requisito escrita
       * en negativo: ese día **se atiende**, y contestarle "ese día no atiendo"
       * a quien pidió un sábado tapado le dice una política fija en lugar de un
       * día lleno, con lo cual no vuelve a preguntar por un sábado nunca.
       */
      diaSinLugar: Fecha | null;
    }
  /**
   * Pidió un día en que ese servicio no se atiende (RF-2.10). Trae alternativas
   * igual, porque el requisito pide responder con el horario vigente **y**
   * ofrecer algo adentro de él.
   */
  | {
      resultado: 'DIA_SIN_ATENCION';
      servicio: ServicioBuscado;
      horarios: HorarioOfrecido[];
      /**
       * El horario vigente del requisito, resumido de la grilla del servicio:
       * qué días y entre qué horas. Hasta T43b eran solo los días, y el texto
       * ni eso usaba.
       */
      vigente: TramoVigente[];
    }
  /** No quedó nada en toda la ventana (RF-2.13). El compositor además deriva. */
  | { resultado: 'AGENDA_LLENA'; servicio: ServicioBuscado }
  /** La barbería no tiene servicios, o este no tiene horarios cargados (RF-2.14). */
  | { resultado: 'NEGOCIO_SIN_CONFIGURAR' }
  | { resultado: 'SERVICIO_INEXISTENTE' }
  /**
   * El día que pidió no está en la ventana de reserva. Son dos mensajes
   * distintos —"eso ya pasó" y "todavía no tomo turnos para tan lejos"— y el
   * compositor necesita saber cuál.
   */
  | {
      resultado: 'FECHA_FUERA_DE_VENTANA';
      cuando: 'pasada' | 'muy_lejana';
      /** El último día que sí se puede pedir, en fecha local. */
      ultimaFecha: Fecha;
    };

export interface ContextoDisponibilidad {
  barberiaId: string;
  conversacionId: string;
  /** El instante del ciclo, que viaja desde el orquestador para poder fijarlo. */
  ahora: Date;
  /**
   * Esta búsqueda contesta el pedido del cliente, o junta alternativas para
   * otro mensaje (A14).
   *
   * **La misma función sirve a dos preguntas distintas y recién con RF-3.1 eso
   * importa.** El cliente que pide una hora y la tiene libre recibe esa hora y
   * nada más; en cambio `preparar_turno` y `confirmar_turno` llaman acá por
   * `alternativasA` para juntar **lo que hay** —la lista que va a ofrecer otro
   * mensaje, el del horario que no se pudo—, y achicarla a una sola le saca
   * opciones justo al que se quedó sin la suya. El ejecutor no puede deducir
   * cuál de las dos es: se lo tiene que decir quien llama.
   *
   * **Obligatorio y no opcional**, igual que la `mudanza` de A12 y A13: un
   * llamador nuevo tiene que contestar la pregunta, no heredar el defecto que
   * a alguien le quedó cómodo.
   */
  esElPedidoDelCliente: boolean;
}

/**
 * Lo que manda el modelo. Los tipos son los del esquema de `tools.ts`, ya
 * validados por el despachador; `franja` llega como `string` porque este
 * ejecutor la normaliza por su cuenta (ver `normalizarFranja`).
 */
export interface ArgumentosBuscarDisponibilidad {
  servicio_id: string;
  fecha_preferida?: string;
  franja?: string;
  hora_preferida?: string;
}

/**
 * La hora a la que se acercan los horarios, de lo que pidió el cliente.
 *
 * Una hora concreta le gana a la franja: es más específica, y el modelo manda
 * las dos cuando el cliente dice "a la tarde, tipo 5". Una franja se traduce al
 * centro de su tramo, deducido de los horarios declarados —del día pedido si lo
 * hay, y si no de todos—, que es la decisión que esta tarea vino a cerrar.
 *
 * Una franja que no se puede resolver se ignora y el pedido queda como si no
 * hubiera traído ninguna: pasa con un día que no tiene horarios en esa parte del
 * día, y la respuesta correcta es ofrecerle lo que hay y no rechazarlo.
 */
function horaPedida(
  argumentos: ArgumentosBuscarDisponibilidad,
  horarios: HorarioDeclarado[],
  diaPedido: number | null,
): { hora: Hora | undefined; franja: Franja | null; desde?: Hora; hasta?: Hora } {
  if (argumentos.hora_preferida !== undefined) {
    // La hora concreta le gana, así que la franja **no se usó para buscar**:
    // avisar después que quedó vacía sería hablar de algo que no se miró.
    return { hora: argumentos.hora_preferida, franja: null };
  }
  if (argumentos.franja === undefined) {
    return { hora: undefined, franja: null };
  }

  const franja = normalizarFranja(argumentos.franja);
  if (franja === null) {
    return { hora: undefined, franja: null };
  }

  const delDia = diaPedido === null ? horarios : horarios.filter((h) => h.diaSemana === diaPedido);

  const tramo = tramoDeLaFranja(
    delDia.map((h) => h.hora),
    franja,
  );

  // Sin tramo, esa franja **no existe ese día**: la búsqueda sigue como si no
  // hubiera traído ninguna —no se rechaza el pedido— pero la franja viaja
  // igual, porque al cliente lo que le llega sigue siendo de otra parte del
  // día y eso hay que decírselo (T52g).
  if (tramo === null) return { hora: undefined, franja };

  return { hora: tramo.centro, franja, desde: tramo.desde, hasta: tramo.hasta };
}

/**
 * Si lo que se le ofrece al cliente **no es de la franja que pidió** (T52g).
 *
 * Devuelve cuál franja quedó vacía, o `null` cuando no hay nada que avisar.
 * Son dos situaciones y al cliente se le ven iguales: la franja existe ese
 * día pero no quedó lugar en ella —la mañana de hoy que ya pasó—, y la franja
 * no existe ese día —un servicio con un solo turno a las 09:20—. En la
 * segunda `horaPedida` no trae tramo, y alcanza con que haya franja.
 *
 * **No decide qué horarios se ofrecen**, solo mira los que ya se eligieron: es
 * una lectura, no un filtro. Si esta función cambiara la oferta, el arreglo
 * estaría mal.
 */
function franjaQueQuedoVacia(
  pedido: { franja: Franja | null; desde?: Hora; hasta?: Hora },
  fecha: Fecha | null,
  horarios: HorarioOfrecido[],
): { franja: Franja; fecha: Fecha | null } | null {
  const { franja, desde, hasta } = pedido;
  if (franja === null) return null;

  // Sin tramo, esa franja no existe ese día: todo lo que se ofrezca es de
  // otra parte del día, por definición.
  if (desde === undefined || hasta === undefined) return { franja, fecha };

  // **Solo el día que pidió**, cuando pidió uno. La búsqueda se derrama al
  // día siguiente si el pedido no entra, y un 10:00 del martes no es la
  // mañana del sábado que el cliente preguntó. Sin día pedido se miran todos,
  // porque ahí la franja no estaba atada a ninguno.
  const delDiaPedido = fecha === null ? horarios : horarios.filter((h) => h.fecha === fecha);

  // Las horas locales son `HH:mm` de largo fijo, así que comparar como texto
  // es comparar cronológicamente. Es el mismo criterio que ya usan los tests
  // de este ejecutor.
  const algunoEnLaFranja = delDiaPedido.some(
    (horario) => horario.hora >= desde && horario.hora <= hasta,
  );

  return algunoEnLaFranja ? null : { franja, fecha };
}

/**
 * El día que el cliente pidió, si no quedó en él ni un horario ofrecible
 * (RF-4.3).
 *
 * **Alcanza con mirar lo que se ofrece**, y eso lo garantiza el orden:
 * `ordenarPorPreferencia` pone el día pedido primero en sus tres ramas y
 * `repartirPorDia` llena desde el primer grupo, así que si ese día tenía un
 * candidato libre, al menos uno de los ofrecidos es de él. Es la misma
 * inferencia que hace `franjaQueQuedoVacia`.
 *
 * Una fecha pasada o más allá de la ventana no llega acá: `FECHA_FUERA_DE_VENTANA`
 * las cortó antes, así que un día sin horarios ofrecibles es un día lleno.
 *
 * **No decide qué horarios se ofrecen**, igual que `franjaQueQuedoVacia`: es una
 * lectura de los que ya se eligieron.
 */
function diaPedidoSinLugar(fecha: Fecha | null, horarios: HorarioOfrecido[]): Fecha | null {
  if (fecha === null) return null;

  return horarios.some((horario) => horario.fecha === fecha) ? null : fecha;
}

/**
 * La hora que el cliente pidió, si está entre las que se le pueden ofrecer
 * (RF-3.1, A14).
 *
 * **Es `hora_preferida` y no la hora con la que se buscó**: una franja también
 * se traduce a una hora —el centro de su tramo—, y el que pide "a la tarde" no
 * pidió una hora. Contestarle con una sola sería elegir por él (principio 3).
 *
 * **Y es del día que pidió.** La misma hora de otro día no es la suya: con el
 * sábado tapado, la búsqueda se derrama al martes y ahí también hay un 14:00;
 * darlo por bueno le contestaría *"sí, tengo las 14:00"* justo el día que no
 * queda ninguna. Sin día pedido se mira contra todo lo ofrecido, que es lo
 * mismo que hacen `franjaQueQuedoVacia` y `diaPedidoSinLugar`.
 *
 * **No decide qué horarios hay**, solo elige entre los que ya se eligieron: si
 * esta función tuviera que buscar en la agenda, estaría en el lugar equivocado.
 */
function laPedidaQueEstaLibre(
  argumentos: ArgumentosBuscarDisponibilidad,
  horarios: HorarioOfrecido[],
): HorarioOfrecido | null {
  const pedida = argumentos.hora_preferida;
  if (pedida === undefined) return null;

  const fecha = argumentos.fecha_preferida;
  const delDiaPedido = fecha === undefined ? horarios : horarios.filter((h) => h.fecha === fecha);

  return delDiaPedido.find((horario) => horario.hora === pedida) ?? null;
}

export async function buscarDisponibilidad(
  db: BaseDeDisponibilidad,
  contexto: ContextoDisponibilidad,
  argumentos: ArgumentosBuscarDisponibilidad,
): Promise<SalidaBuscarDisponibilidad> {
  // Primero la barbería, y `findUniqueOrThrow`: llegar acá con un id que no
  // existe sería un bug nuestro —lo resolvió el webhook por
  // `whatsappPhoneNumberId`—, y lo correcto es que el ciclo lo registre como
  // ERROR_INTERNO y no que devuelva un código de negocio que nadie va a mirar.
  const barberia = await db.barberia.findUniqueOrThrow({
    where: { id: contexto.barberiaId },
    select: {
      zonaHoraria: true,
      bloqueMinutos: true,
      ventanaReservaDias: true,
      anticipacionMinimaMin: true,
    },
  });

  const parametros: ParametrosAgenda = { ...barberia, maxOfrecidos: MAX_HORARIOS_OFRECIDOS };
  const zona = barberia.zonaHoraria;

  // El `where` lleva la barbería además del id: un `servicio_id` de otro
  // inquilino —inventado o arrastrado de otra conversación— no se puede leer ni
  // con el id exacto. El aislamiento no depende de que el modelo se porte bien.
  const servicio = await db.servicio.findFirst({
    where: { id: argumentos.servicio_id, barberiaId: contexto.barberiaId, activo: true },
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
    // Dos consultas solo en el camino de error, y la segunda distingue "ese
    // servicio no existe" de "este negocio no tiene nada cargado": son dos
    // mensajes distintos y el segundo además avisa al barbero (RF-2.14).
    const activos = await db.servicio.count({
      where: { barberiaId: contexto.barberiaId, activo: true },
    });

    return { resultado: activos === 0 ? 'NEGOCIO_SIN_CONFIGURAR' : 'SERVICIO_INEXISTENTE' };
  }

  const buscado: ServicioBuscado = {
    id: servicio.id,
    nombre: servicio.nombre,
    // `Decimal` no sobrevive al JSON del `tool_result`, igual que en
    // `preparar-turno.ts`.
    precio: servicio.precio.toNumber(),
    duracionMin: servicio.duracionMin,
  };

  // Sin un solo renglón declarado no hay nada que ofrecer ningún día, y el
  // problema es de configuración y no de la agenda. `evaluarDisponibilidad`
  // también lo detecta, pero cortar acá evita consultar bloques al vacío.
  if (servicio.horarios.length === 0) {
    return { resultado: 'NEGOCIO_SIN_CONFIGURAR' };
  }

  // La ventana se mide en días locales y no en instantes: el cliente pide "el
  // martes", no "dentro de 336 horas". El último día pedible es el que cae
  // cuando se agota la ventana, aunque ese día ya no queden horas ofrecibles.
  const hoy = aLocal(contexto.ahora, zona).fecha;
  const ultimaFecha = aLocal(
    new Date(contexto.ahora.getTime() + barberia.ventanaReservaDias * DIA_MS),
    zona,
  ).fecha;

  if (argumentos.fecha_preferida !== undefined) {
    // Se chequea antes que si el día se atiende: a quien pide un día que ya
    // pasó, "eso ya pasó" le dice más que "los lunes no abro".
    if (argumentos.fecha_preferida < hoy) {
      return { resultado: 'FECHA_FUERA_DE_VENTANA', cuando: 'pasada', ultimaFecha };
    }
    if (argumentos.fecha_preferida > ultimaFecha) {
      return { resultado: 'FECHA_FUERA_DE_VENTANA', cuando: 'muy_lejana', ultimaFecha };
    }
  }

  const agenda: ServicioAgenda = { bloques: servicio.bloques, horarios: servicio.horarios };

  // El rango lo decide el dominio y no este archivo: tiene un margen asimétrico
  // —`bloques - 1` por arriba— sin el cual se ofrecería un horario con el bloque
  // de al lado tomado. Que lo que se consulta y lo que se ofrece salgan de la
  // misma función es lo que evita que se separen.
  const rango = rangoDeOcupacion({ servicio: agenda, parametros, ahora: contexto.ahora });

  const bloques = await db.bloqueOcupado.findMany({
    // Acotado a la barbería: sin eso, el turno de un inquilino taparía el
    // horario de otro. El índice único `(barberiaId, inicio)` sirve la consulta.
    where: { barberiaId: contexto.barberiaId, inicio: { gte: rango.desde, lte: rango.hasta } },
    select: { inicio: true },
  });

  // Por `diaSemanaLocal` y no a mano: la aritmética de fechas con zona vive en
  // `domain/time.ts` y en ningún otro archivo (D8).
  const diaPedido =
    argumentos.fecha_preferida === undefined
      ? null
      : diaSemanaLocal(argumentos.fecha_preferida, zona);

  const pedido = horaPedida(argumentos, servicio.horarios, diaPedido);

  const preferencia: PreferenciaHorario = {
    fecha: argumentos.fecha_preferida,
    hora: pedido.hora,
  };

  // Una franja ya viene traducida a hora por `horaPedida`, así que el que
  // dice "a la tarde" cuenta igual que el que dice "tipo 7".
  const pidioHora = preferencia.hora !== undefined;

  const evaluado = evaluarDisponibilidad({
    servicio: agenda,
    ocupados: bloques.map((bloque) => bloque.inicio),
    parametros,
    ahora: contexto.ahora,
    preferencia,
  });

  // `fecha` y `hora` y no el `InstanteLocal` entero: el `diaSemana` que trae
  // `aLocal` es de la grilla y no le sirve a nadie de este lado.
  const encontrados = evaluado.horarios.map((inicio) => {
    const local = aLocal(inicio, zona);
    return { inicio, fecha: local.fecha, hora: local.hora };
  });

  // **RF-3.1: la hora pedida, si está libre, se ofrece sola** (A14). Lo medido
  // el 2026-11-20: el modelo leyó bien *"algo a las 4"* y la respuesta fue la
  // grilla del día, donde el cliente volvió a elegir la hora que acababa de
  // pedir. Es una decisión del ejecutor y no del texto, igual que
  // `sinNadaMasTarde` y `franjaVacia`: el dato lo da el dominio y cuándo
  // corresponde usarlo es política.
  //
  // Solo cuando la búsqueda contesta al cliente: ver `esElPedidoDelCliente`.
  const pedidaLibre = contexto.esElPedidoDelCliente
    ? laPedidaQueEstaLibre(argumentos, encontrados)
    : null;

  // Lo que se le va a ofrecer, que desde acá abajo es lo único que importa:
  // lo que se guarda, lo que mira el borde del día y lo que lee el compositor
  // salen todos de la misma lista. Si lo ofrecido y lo guardado se separaran,
  // "la primera" resolvería contra algo que el cliente no vio (RF-2.4).
  const horarios = pedidaLibre === null ? encontrados : [pedidaLibre];

  if (horarios.length > 0) {
    // Lo que se ofreció queda guardado para poder cotejar la respuesta del
    // cliente (RF-2.4). Cuando no hay nada que ofrecer **no se toca**: un pedido
    // que no encontró horarios no invalida la oferta que el cliente tiene a la
    // vista en el mensaje anterior.
    await guardarHorariosOfrecidos(
      db,
      contexto.conversacionId,
      horarios.map((horario) => horario.inicio),
    );
  }

  // El orden importa: sin ningún horario en toda la ventana, lo que corresponde
  // es AGENDA_LLENA, que es el caso que deriva (RF-2.13). Decirle "los domingos
  // no abro" y no ofrecerle nada lo deja sin salida.
  if (horarios.length === 0) {
    return evaluado.motivo === 'SIN_HORARIOS_DECLARADOS'
      ? { resultado: 'NEGOCIO_SIN_CONFIGURAR' }
      : { resultado: 'AGENDA_LLENA', servicio: buscado };
  }

  if (evaluado.diaPedidoSinAtencion) {
    return {
      resultado: 'DIA_SIN_ATENCION',
      servicio: buscado,
      horarios,
      vigente: horarioVigente(servicio.horarios),
    };
  }

  return {
    resultado: 'ok',
    servicio: buscado,
    horarios,
    pedida: argumentos.hora_preferida ?? null,
    pedidaLibre,
    // Con la hora pedida en la mano, el borde del día se calla (A14): el aviso
    // de T52b es para el que empuja contra el final del día sin enterarse, y
    // este no empuja contra nada —le estamos dando lo que pidió—. Dos avisos
    // sobre un mensaje que ya contesta es el formulario de RNF-4.
    sinNadaMasTarde: pidioHora && !evaluado.hayMasTardeEseDia && pedidaLibre === null,
    franjaVacia: franjaQueQuedoVacia(pedido, argumentos.fecha_preferida ?? null, horarios),
    diaSinLugar: diaPedidoSinLugar(argumentos.fecha_preferida ?? null, horarios),
  };
}
