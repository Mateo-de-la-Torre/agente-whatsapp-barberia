/**
 * Qué horarios se le pueden ofrecer a un cliente (RF-2.3, RF-2.5, RF-2.8).
 *
 * Es el algoritmo de la sección 3 del plan, y es una **función pura**: recibe los
 * horarios que el barbero declaró, los bloques ya ocupados, los parámetros de la
 * barbería y "ahora", y devuelve la lista. Sin Prisma ni red adentro: quién
 * consulta la base es el ejecutor de `buscar_disponibilidad`, y así el algoritmo
 * se prueba con datos en la mano, sin levantar nada.
 *
 * Nada está fijo en el código: la zona, el tamaño de bloque, la ventana de
 * reserva y la anticipación mínima llegan por parámetro porque viven en
 * `Barberia` (RNF-3, principio 5). Los valores del piloto están en
 * `docs/datos-barberia.md`.
 *
 * Los horarios de inicio no se deducen de una hora de apertura y cierre: son un
 * dato por servicio y por día (RF-2.5). De eso sale gratis la pausa del mediodía
 * —la ausencia de renglones entre las 12:40 y las 14:00— y la excepción del
 * afeitado del sábado a las 15:20. Este módulo no sabe que existen.
 *
 * El descarte por ocupación (RF-2.7, RF-2.9) mira **todos** los bloques que
 * necesita cada candidato y no solo el primero. De eso sale la ocupación "hacia
 * atrás" sin ninguna lógica propia, y de eso sale también qué bloques hay que
 * traer de la base, que es lo que devuelve `rangoDeOcupacion`.
 *
 * Qué horarios de todos los libres se eligen depende de lo que pidió el cliente:
 * con una hora pedida —o con una franja, que T36 convierte en una hora—, los
 * más cercanos a esa hora; sin ninguna de las dos, repartidos a lo largo del
 * día (RF-2.16). Eso último entró con D18, que saca los botones y pone
 * los horarios en texto: la oferta pasó a ser parte de una conversación, y "te
 * puedo ofrecer 09:20, 14:00 o 19:20" le sirve al cliente para contestar algo,
 * mientras que los tres primeros de la mañana solo le sirven si madruga.
 *
 * "No abre ese día", "está todo tomado" y "el servicio no tiene horarios
 * cargados" son tres mensajes distintos (RF-2.10, RF-2.13, RF-2.14) y una lista
 * vacía no alcanza para elegir cuál. Por eso `evaluarDisponibilidad` devuelve,
 * además de los horarios, el motivo por el que no hay ninguno y si el día que
 * pidió el cliente se atiende. El texto lo arma el ejecutor; la distinción se
 * hace acá, que es donde están los datos para hacerla.
 */
import { bloquesQueOcupa } from './blocks';
import { type Fecha, type Hora, aLocal, aUtc, diaSemanaLocal, fechasEntre } from './time';

/** Un renglón de `HorarioServicio`: cuándo puede empezar este servicio. */
export interface HorarioDeclarado {
  /** 0 domingo … 6 sábado, la convención del schema. */
  diaSemana: number;
  /** Hora local de inicio, `HH:mm`. */
  hora: Hora;
}

/**
 * Un tramo del horario vigente: los días que se atienden entre las mismas dos
 * horas, con los extremos declarados.
 */
export interface TramoVigente {
  /** Los días del tramo, de lunes a domingo. */
  dias: number[];
  /** El primer inicio declarado de esos días. */
  desde: Hora;
  /**
   * El último. Es el último turno que se puede **pedir** y no la hora en que el
   * barbero cierra: lo que sigue después de ese inicio es la duración del
   * servicio, que no vive en la grilla.
   */
  hasta: Hora;
}

/**
 * La semana como se lee y no como se guarda: en el schema el domingo es el 0,
 * así que ordenada por número una barbería de fin de semana saldría
 * "domingo y sábado".
 */
const ORDEN_DE_LECTURA = [1, 2, 3, 4, 5, 6, 0];

/**
 * La grilla declarada resumida al **horario vigente** que RF-2.10 pide
 * contestarle al cliente: *"los sábados atiendo de 09:20 a 14:40"*.
 *
 * Los días con los mismos extremos se juntan en un tramo, porque enumerar cinco
 * días con su hora cada uno da un mensaje que nadie lee. La **pausa del
 * mediodía no parte el tramo**: lo que el cliente necesita de esta frase es
 * entre qué horas se atiende, y cuáles están de verdad libres lo contestan los
 * horarios ofrecidos, que son la otra mitad del requisito y viajan en la misma
 * salida.
 *
 * Es por servicio, como la grilla (RF-2.5): el afeitado que el barbero atiende
 * hasta más tarde el sábado contesta su propio horario y no el del corte.
 */
export function horarioVigente(horarios: HorarioDeclarado[]): TramoVigente[] {
  const porDia = new Map<number, Hora[]>();
  for (const horario of horarios) {
    porDia.set(horario.diaSemana, [...(porDia.get(horario.diaSemana) ?? []), horario.hora]);
  }

  const tramos: TramoVigente[] = [];
  for (const dia of ORDEN_DE_LECTURA) {
    const horas = porDia.get(dia);
    if (horas === undefined || horas.length === 0) continue;

    // `HH:mm` ordena igual como texto que como hora, que es por lo que el
    // schema la guarda así.
    const ordenadas = [...horas].sort();
    const desde = ordenadas[0];
    const hasta = ordenadas[ordenadas.length - 1];

    const mismoTramo = tramos.find((tramo) => tramo.desde === desde && tramo.hasta === hasta);
    if (mismoTramo === undefined) tramos.push({ dias: [dia], desde, hasta });
    else mismoTramo.dias.push(dia);
  }

  return tramos;
}

export interface ServicioAgenda {
  /** Lo que ocupa en la agenda: `Servicio.bloques`, que no es su duración. */
  bloques: number;
  /** Los renglones declarados para este servicio, de todos los días. */
  horarios: HorarioDeclarado[];
}

/** Los parámetros de agenda de `Barberia`. */
export interface ParametrosAgenda {
  zonaHoraria: string;
  bloqueMinutos: number;
  ventanaReservaDias: number;
  anticipacionMinimaMin: number;
  /**
   * Cuántos horarios devolver como máximo: de 3 a 5 (RF-2.3). No sale de
   * `Barberia` sino de cuántos entran en un mensaje legible, así que lo sabe el
   * compositor y no el dominio. Hasta D18 el techo eran 3 por el límite de
   * botones de Meta; ahora los horarios van en texto y ese techo no existe.
   */
  maxOfrecidos: number;
}

/**
 * Lo que pidió el cliente, ya interpretado. Quien traduce "el sábado tipo 5" es
 * Claude, no este módulo: el modelo devuelve `fecha` y `hora` y acá solo se
 * ordena por cercanía (RF-2.15).
 */
export interface PreferenciaHorario {
  /** Fecha local pedida, `YYYY-MM-DD`. */
  fecha?: Fecha;
  /**
   * Hora local pedida, `HH:mm`. No tiene por qué caer en la grilla (RF-2.11).
   *
   * Su presencia es lo que decide **cómo** se eligen los horarios: con hora
   * pedida se ofrecen los más cercanos a esa hora, y sin hora se reparten a lo
   * largo del día (RF-2.16). La fecha dice *qué* día, no en qué parte del día.
   */
  hora?: Hora;
}

// Más estricto que el de `time.ts`, que solo mira la forma `HH:mm`. Acá importa
// que la hora exista: ver el comentario de `instanteDe`.
const FORMATO_HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const FORMATO_FECHA = /^\d{4}-\d{2}-\d{2}$/;

const MINUTO_MS = 60 * 1000;
const DIA_MS = 24 * 60 * MINUTO_MS;

function aMinutosDelDia(hora: Hora): number {
  const [h, m] = hora.split(':');
  return Number(h) * 60 + Number(m);
}

function validarAhora(ahora: Date): void {
  if (Number.isNaN(ahora.getTime())) {
    throw new Error('El momento actual no es una fecha válida.');
  }
}

/**
 * Los instantes ocupados, como un Set para poder preguntar por cada bloque sin
 * recorrer la lista entera.
 *
 * Un bloque con segundos o milisegundos se rechaza: deja de ser igual a
 * cualquier bloque de la grilla, así que el horario parecería libre y se
 * ofrecería un turno encima de otro. Es la misma trampa que corta
 * `bloquesQueOcupa` del lado de la escritura, y acá importa igual, porque este
 * es el lado que decide qué se ofrece.
 */
function bloquesTomados(ocupados: Date[]): Set<number> {
  const tomados = new Set<number>();
  for (const bloque of ocupados) {
    if (Number.isNaN(bloque.getTime())) {
      throw new Error('Un bloque ocupado no es una fecha válida.');
    }
    if (bloque.getUTCSeconds() !== 0 || bloque.getUTCMilliseconds() !== 0) {
      throw new Error(
        'Un bloque ocupado cae en un minuto exacto, sin segundos ni milisegundos: ' +
          `llegó ${bloque.toISOString()}.`,
      );
    }
    tomados.add(bloque.getTime());
  }
  return tomados;
}

function validarParametros(p: ParametrosAgenda): void {
  if (!Number.isInteger(p.maxOfrecidos) || p.maxOfrecidos < 1) {
    throw new Error(
      `El máximo de horarios a ofrecer tiene que ser un entero positivo, y llegó ${p.maxOfrecidos}.`,
    );
  }
  if (!Number.isInteger(p.ventanaReservaDias) || p.ventanaReservaDias < 0) {
    throw new Error(
      `La ventana de reserva se mide en días enteros y no puede ser negativa, y llegó ${p.ventanaReservaDias}.`,
    );
  }
  if (!Number.isInteger(p.anticipacionMinimaMin) || p.anticipacionMinimaMin < 0) {
    // Una anticipación negativa ofrecería horarios ya pasados.
    throw new Error(
      `La anticipación mínima se mide en minutos enteros y no puede ser negativa, y llegó ${p.anticipacionMinimaMin}.`,
    );
  }
  if (!Number.isInteger(p.bloqueMinutos) || p.bloqueMinutos < 1) {
    throw new Error(
      `El tamaño de bloque tiene que ser un entero positivo de minutos, y llegó ${p.bloqueMinutos}.`,
    );
  }
}

/**
 * Los horarios declarados se validan antes de usarlos, y no cuando fallan al
 * convertirse: de eso depende que saltear el salto de horario de verano sea
 * seguro (ver `instanteDe`). Un `'25:00'` mal cargado tiene que doler acá, no
 * desaparecer en silencio de todos los días.
 */
function validarServicio(servicio: ServicioAgenda): void {
  if (!Number.isInteger(servicio.bloques) || servicio.bloques < 1) {
    throw new Error(`Un servicio ocupa al menos un bloque entero, y llegó ${servicio.bloques}.`);
  }
  for (const { diaSemana, hora } of servicio.horarios) {
    if (!Number.isInteger(diaSemana) || diaSemana < 0 || diaSemana > 6) {
      throw new Error(
        `El día de la semana de un horario declarado va de 0 (domingo) a 6 (sábado), y llegó ${diaSemana}.`,
      );
    }
    if (!FORMATO_HORA.test(hora)) {
      throw new Error(`La hora declarada "${hora}" no es una hora válida en formato HH:mm.`);
    }
  }
}

function validarPreferencia(preferencia: PreferenciaHorario, zona: string): void {
  if (preferencia.fecha !== undefined) {
    if (!FORMATO_FECHA.test(preferencia.fecha)) {
      throw new Error(`La fecha preferida "${preferencia.fecha}" no tiene el formato YYYY-MM-DD.`);
    }
    // Lanza si la fecha no existe —un 31 de febrero— o si la zona no existe.
    diaSemanaLocal(preferencia.fecha, zona);
  }
  if (preferencia.hora !== undefined && !FORMATO_HORA.test(preferencia.hora)) {
    throw new Error(
      `La hora preferida "${preferencia.hora}" no es una hora válida en formato HH:mm.`,
    );
  }
}

/**
 * El instante de un horario declarado, o `null` si esa hora local no existe ese
 * día.
 *
 * El único motivo por el que esto puede fallar con datos ya validados es el salto
 * de horario de verano: las 02:20 del día en que el reloj pasa de 02:00 a 03:00
 * no existen, y `aUtc` lanza en vez de correrlas hacia adelante (decisión de
 * T10). Ahí lo correcto es saltear ese horario de ese día y seguir: no se puede
 * ofrecer una hora que no existe, y hacer fallar la búsqueda entera dejaría a esa
 * barbería sin disponibilidad durante toda la ventana.
 *
 * Una zona inexistente no llega hasta acá: `fechasEntre` ya lanzó con su nombre.
 */
function instanteDe(fecha: Fecha, hora: Hora, zona: string): Date | null {
  try {
    return aUtc(fecha, hora, zona);
  } catch {
    return null;
  }
}

/**
 * Los dos extremos de la ventana de reserva, en milisegundos y los dos
 * inclusive: desde la anticipación mínima hasta el final de la ventana (RF-2.3).
 * Vive en una función sola para que lo que se ofrece y lo que se consulta no
 * puedan separarse.
 */
function ventana(ahora: Date, parametros: ParametrosAgenda): { desde: number; hasta: number } {
  return {
    desde: ahora.getTime() + parametros.anticipacionMinimaMin * MINUTO_MS,
    hasta: ahora.getTime() + parametros.ventanaReservaDias * DIA_MS,
  };
}

/**
 * El rango de `BloqueOcupado.inicio` que hay que traer de la base para que el
 * descarte sea correcto (RF-2.7, RF-2.9). Es una sola consulta, y el índice
 * único `(barberiaId, inicio)` la sirve entera (plan, sección 2).
 *
 * El margen es asimétrico a propósito. **Por arriba** hay que pedir
 * `bloques - 1` bloques más que el final de la ventana: el último horario
 * ofrecible puede caer justo en `hasta`, y un servicio de dos bloques necesita
 * también el siguiente, que ya quedó afuera. Sin ese margen se ofrecería un
 * horario con el bloque de al lado tomado, que es exactamente la doble reserva
 * que RF-2.9 prohíbe. **Por abajo** no hace falta ninguno: los bloques de un
 * candidato corren hacia adelante, y cada bloque ocupado es una fila propia, así
 * que un turno que arrancó antes de `desde` aparece igual con la fila del bloque
 * que pisa.
 *
 * Si el rango queda invertido —`hasta` antes que `desde`— no hay nada que
 * consultar ni nada que ofrecer.
 */
export function rangoDeOcupacion(args: {
  servicio: ServicioAgenda;
  parametros: ParametrosAgenda;
  ahora: Date;
}): { desde: Date; hasta: Date } {
  const { servicio, parametros, ahora } = args;

  validarAhora(ahora);
  validarParametros(parametros);
  validarServicio(servicio);

  const { desde, hasta } = ventana(ahora, parametros);
  const margen = (servicio.bloques - 1) * parametros.bloqueMinutos * MINUTO_MS;

  return { desde: new Date(desde), hasta: new Date(hasta + margen) };
}

/**
 * Por qué no quedó ningún horario para ofrecer. Son dos casos distintos y dos
 * mensajes distintos: uno es culpa de la configuración y el otro de la agenda.
 *
 * - `SIN_HORARIOS_DECLARADOS`: el servicio no tiene ni un renglón en
 *   `HorarioServicio`, así que no hay nada que ofrecer ningún día. Es el
 *   `NEGOCIO_SIN_CONFIGURAR` de RF-2.14, y además hay que avisarle al barbero.
 * - `AGENDA_LLENA`: hay horarios declarados pero ninguno quedó libre en toda la
 *   ventana de reserva, sea porque están tomados o porque la ventana no llega a
 *   ningún renglón. Es la condición textual de RF-2.13, que además deriva.
 */
export type MotivoSinHorarios = 'SIN_HORARIOS_DECLARADOS' | 'AGENDA_LLENA';

export interface ResultadoDisponibilidad {
  /** Los horarios ofrecibles, hasta `maxOfrecidos`, en orden cronológico. */
  horarios: Date[];
  /** Por qué no hay ninguno. `null` cuando hay al menos uno. */
  motivo: MotivoSinHorarios | null;
  /**
   * El cliente pidió un día en que ese servicio no se atiende (RF-2.10). Es
   * independiente de `horarios`: lo normal es que haya alternativas de otros
   * días y que el mensaje diga las dos cosas, el horario vigente y lo que sí
   * hay. Queda en `false` si no pidió ningún día.
   */
  diaPedidoSinAtencion: boolean;
  /**
   * Si después del último horario ofrecido queda algún otro libre **ese mismo
   * día local** (T52b).
   *
   * Es lo que separa "te ofrezco tres de los muchos que tengo" de "llegaste al
   * final del día": al que pide algo más tarde hay que decirle cuál es el
   * último en vez de ofrecerle otra tanda y esperar a que insista.
   *
   * Se mide contra los **candidatos libres** y no contra la grilla declarada: si
   * el último turno del día está tomado, lo último que se puede ofrecer es el
   * anterior, y prometer que todavía queda algo más tarde sería ofrecer un
   * horario que no existe.
   *
   * El día es el del **último ofrecido**, porque es del que habla el mensaje. Sin
   * ningún horario que ofrecer no hay día del que hablar y queda en `false`: no
   * afirma nada.
   */
  hayMasTardeEseDia: boolean;
}

interface CandidatoOrdenado {
  inicio: Date;
  otroDia: number;
  distancia: number;
  /** Si cae en la hora pedida o después. */
  desde: boolean;
}

/**
 * Los más cercanos a la hora pedida, pero **con los dos lados representados**:
 * el más cercano de todos, después el más cercano del otro lado, y de ahí en más
 * por distancia.
 *
 * Por distancia sola, un hueco de un lado deja al cliente mirando tres horarios
 * para el mismo lado. El que pide un corte a las 12 un jueves —el único día sin
 * ese renglón, con la pausa del mediodía de por medio— recibe las 10:00, 10:40 y
 * 11:20, todas antes, aunque las 14:00 estén exactamente a la misma distancia
 * que las 10:00. Con un lugar de cada lado puede elegir si prefiere adelantarse
 * o esperar, que es la decisión que de verdad está tomando.
 *
 * Solo se reserva **uno** y el resto sigue siendo lo más cercano: la cercanía
 * sigue mandando, y si todo el lugar está de un lado se ofrece lo que hay.
 */
function conLosDosLados(porDistancia: CandidatoOrdenado[]): CandidatoOrdenado[] {
  const masCercano = porDistancia[0];
  if (masCercano === undefined) return porDistancia;

  const delOtroLado = porDistancia.find((candidato) => candidato.desde !== masCercano.desde);
  if (delOtroLado === undefined) return porDistancia;

  return [
    masCercano,
    delOtroLado,
    ...porDistancia.filter((candidato) => candidato !== masCercano && candidato !== delOtroLado),
  ];
}

/**
 * Ordena los candidatos por cercanía a lo que pidió el cliente: primero el día
 * pedido, y dentro de cada grupo los más cercanos a la hora pedida (RF-2.11,
 * RF-2.12). El día pesa más que la hora: si pidió el jueves y hay lugar el
 * jueves, no se le ofrece el martes aunque la hora caiga mejor.
 *
 * Con día y hora pedidos, el día pedido se acomoda para que se vean los dos
 * lados de esa hora: ver `conLosDosLados`. **Con hora pero sin día no se toca**,
 * porque ahí la variedad ya la da el ir a buscar en otros días: a quien pide
 * "a las siete y media" sin decir cuándo le sirve más ver esa hora en dos días
 * que dos horas distintas del mismo. Sin hora, entra ordenado cronológicamente y
 * `sort` es estable, así que el orden del día se mantiene.
 */
function ordenarPorPreferencia(
  candidatos: Date[],
  preferencia: PreferenciaHorario,
  zona: string,
): Date[] {
  if (preferencia.fecha === undefined && preferencia.hora === undefined) {
    return candidatos;
  }

  const minutosPedidos = preferencia.hora === undefined ? null : aMinutosDelDia(preferencia.hora);

  const conClaves: CandidatoOrdenado[] = candidatos.map((inicio) => {
    const local = aLocal(inicio, zona);
    const minutos = aMinutosDelDia(local.hora);

    return {
      inicio,
      otroDia: preferencia.fecha !== undefined && local.fecha !== preferencia.fecha ? 1 : 0,
      distancia: minutosPedidos === null ? 0 : Math.abs(minutos - minutosPedidos),
      desde: minutosPedidos !== null && minutos >= minutosPedidos,
    };
  });

  if (minutosPedidos === null) {
    return conClaves.sort((a, b) => a.otroDia - b.otroDia).map((c) => c.inicio);
  }

  const porDistancia = conClaves.sort((a, b) => a.otroDia - b.otroDia || a.distancia - b.distancia);
  if (preferencia.fecha === undefined) {
    return porDistancia.map((c) => c.inicio);
  }

  // El día pedido primero, y ese grupo acomodado para que se vean los dos lados.
  // El resto de los días queda por distancia: son el plan B.
  const delDiaPedido = porDistancia.filter((candidato) => candidato.otroDia === 0);
  const deOtrosDias = porDistancia.filter((candidato) => candidato.otroDia === 1);

  return [...conLosDosLados(delDiaPedido), ...deOtrosDias].map((c) => c.inicio);
}

/**
 * Los `cuantos` horarios de un día repartidos a lo largo de lo que quedó libre
 * (RF-2.16), de los primeros consecutivos de la grilla.
 *
 * El reparto se mide sobre **lo libre** y no sobre el horario declarado: se
 * parte en tramos iguales el rato que va del primer horario libre al último, y
 * de cada tramo sale el horario más cercano a su borde. Si solo quedó la tarde,
 * se reparte la tarde; nunca se nombra un horario que no esté en la lista.
 *
 * Los dos extremos entran siempre: el primero porque el que pregunta "¿tienen
 * turno?" muchas veces quiere el más próximo, y el último porque es el único que
 * le sirve a quien sale de trabajar. Con menos horarios libres que los pedidos
 * se devuelven todos, que es la respuesta honesta.
 *
 * Recibe el día en orden cronológico y devuelve en el mismo orden.
 */
function espaciar(delDia: Date[], cuantos: number): Date[] {
  if (delDia.length <= cuantos) {
    return [...delDia];
  }

  const primero = delDia[0].getTime();
  const ultimo = delDia[delDia.length - 1].getTime();
  // Con un solo horario a ofrecer, el único borde es el primero y el paso no se
  // usa: el máximo está para no dividir por cero, no como caso aparte.
  const paso = (ultimo - primero) / Math.max(cuantos - 1, 1);

  // Se elige por cercanía a cada borde y se saca de la bolsa, así dos bordes
  // vecinos no pueden caer en el mismo horario cuando hay un hueco grande.
  const libres = [...delDia];
  const elegidos: Date[] = [];
  for (let i = 0; i < cuantos; i += 1) {
    const objetivo = primero + i * paso;
    let mejor = 0;
    for (let j = 1; j < libres.length; j += 1) {
      const distancia = Math.abs(libres[j].getTime() - objetivo);
      if (distancia < Math.abs(libres[mejor].getTime() - objetivo)) {
        mejor = j;
      }
    }
    elegidos.push(...libres.splice(mejor, 1));
  }
  return elegidos;
}

/**
 * Los candidatos agrupados por día **local**, en el orden en que vienen. En hora
 * local y no por el instante: un horario de las 21:00 en Funes ya es del día
 * siguiente en UTC, y para el cliente sigue siendo el martes a la noche.
 */
function porFechaLocal(candidatos: Date[], zona: string): Date[][] {
  const grupos = new Map<Fecha, Date[]>();
  for (const inicio of candidatos) {
    const { fecha } = aLocal(inicio, zona);
    const delDia = grupos.get(fecha);
    if (delDia) {
      delDia.push(inicio);
    } else {
      grupos.set(fecha, [inicio]);
    }
  }
  return [...grupos.values()];
}

/**
 * El reparto de RF-2.16: se reparte el día más próximo con lugar, y si ese día
 * no llega a `maxOfrecidos` se completa con el siguiente, repartido también.
 *
 * Que el reparto sea por día y no sobre toda la ventana es lo que hace que la
 * respuesta se pueda leer: "mañana tengo 09:20, 14:00 y 19:20" es una oferta;
 * tres horarios de tres días distintos es una lista de fechas. El orden de los
 * días lo decide la preferencia, así que el día que pidió el cliente es el que
 * se reparte.
 */
function repartirPorDia(candidatos: Date[], zona: string, maxOfrecidos: number): Date[] {
  const horarios: Date[] = [];
  for (const delDia of porFechaLocal(candidatos, zona)) {
    if (horarios.length >= maxOfrecidos) {
      break;
    }
    horarios.push(...espaciar(delDia, maxOfrecidos - horarios.length));
  }
  return horarios;
}

export interface ArgumentosDisponibilidad {
  servicio: ServicioAgenda;
  /** Inicios de bloque ya ocupados, de `BloqueOcupado`. */
  ocupados: Date[];
  parametros: ParametrosAgenda;
  ahora: Date;
  preferencia?: PreferenciaHorario;
}

/**
 * Los horarios que se le pueden ofrecer al cliente para un servicio, como
 * instantes en UTC. Es `evaluarDisponibilidad` sin el diagnóstico, para los
 * lugares donde solo hace falta la lista.
 */
export function horariosOfrecibles(args: ArgumentosDisponibilidad): Date[] {
  return evaluarDisponibilidad(args).horarios;
}

/**
 * Qué se le puede ofrecer al cliente, y si no se le puede ofrecer nada, por qué.
 *
 * Devuelve a lo sumo `maxOfrecidos` horarios y siempre **en orden
 * cronológico**: se leen dentro de un mensaje, y "16:40 · 17:20 · 16:00" se lee
 * mal. Cuáles son esos horarios depende de si el cliente pidió una hora:
 *
 * - **Con hora**, los más cercanos a lo que pidió (RF-2.11, RF-2.12).
 * - **Sin hora**, repartidos a lo largo del día (RF-2.16), porque el que
 *   pregunta "¿tienen turno esta semana?" no quiere los tres primeros de la
 *   mañana, quiere ver cómo viene el día.
 *
 * La fecha pedida no cambia la política, cambia el día: dice *qué* día hay que
 * ofrecer, y la hora dice *en qué parte* de ese día. La `franja`
 * (`mañana`/`tarde`) del contrato de `buscar_disponibilidad` entra por este
 * mismo camino y no agregó ningún parámetro: T36 la traduce al centro de su
 * tramo —deducido de los horarios declarados, en `domain/franja.ts`— y la pasa
 * como `preferencia.hora`, porque fija una parte del día igual que una hora.
 *
 * El diagnóstico se calcula en la misma pasada que los horarios, no en una
 * función aparte: si no, las dos respuestas podrían contradecirse.
 */
export function evaluarDisponibilidad(args: ArgumentosDisponibilidad): ResultadoDisponibilidad {
  const { servicio, ocupados, parametros, ahora, preferencia = {} } = args;
  const zona = parametros.zonaHoraria;

  validarAhora(ahora);
  validarParametros(parametros);
  validarServicio(servicio);
  validarPreferencia(preferencia, zona);

  const tomados = bloquesTomados(ocupados);

  // Agrupados por día para no recorrer la lista entera una vez por fecha.
  const porDia = new Map<number, Hora[]>();
  for (const { diaSemana, hora } of servicio.horarios) {
    const delDia = porDia.get(diaSemana);
    if (delDia) {
      delDia.push(hora);
    } else {
      porDia.set(diaSemana, [hora]);
    }
  }

  // RF-2.10. Se mira el día de la semana y no la ventana: "los domingos no
  // abro" es verdad tanto para el domingo que viene como para el de marzo. Que
  // la fecha esté dentro de la ventana lo valida el ejecutor, que es el que
  // puede decir "no tomo reservas con tanta anticipación".
  const diaPedidoSinAtencion =
    preferencia.fecha !== undefined && !porDia.has(diaSemanaLocal(preferencia.fecha, zona));

  // Sin un solo renglón declarado no hay nada que ofrecer ningún día, y el
  // problema es de configuración: no tiene sentido hablarle del día que pidió.
  if (servicio.horarios.length === 0) {
    return {
      horarios: [],
      motivo: 'SIN_HORARIOS_DECLARADOS',
      diaPedidoSinAtencion: false,
      hayMasTardeEseDia: false,
    };
  }

  const { desde, hasta } = ventana(ahora, parametros);
  if (hasta < desde) {
    return {
      horarios: [],
      motivo: 'AGENDA_LLENA',
      diaPedidoSinAtencion,
      hayMasTardeEseDia: false,
    };
  }

  const candidatos: Date[] = [];
  for (const fecha of fechasEntre(new Date(desde), new Date(hasta), zona)) {
    // Un día sin renglones es un día en que no trabaja, o en que no hace ese
    // servicio. No es un caso especial: simplemente no aporta candidatos.
    const horas = porDia.get(diaSemanaLocal(fecha, zona));
    if (horas === undefined) {
      continue;
    }

    for (const hora of horas) {
      const inicio = instanteDe(fecha, hora, zona);
      if (inicio === null) {
        continue;
      }
      if (inicio.getTime() < desde || inicio.getTime() > hasta) {
        continue;
      }

      // Todos los bloques del servicio y no solo el primero: de eso sale la
      // ocupación "hacia atrás" de RF-2.7 sin lógica propia. Un corte a las
      // 10:00 descarta las 09:20 de una tintura, porque la tintura necesita las
      // dos. Lo que se consulta tiene que cubrir esos bloques: `rangoDeOcupacion`.
      const bloques = bloquesQueOcupa(inicio, servicio.bloques, parametros.bloqueMinutos);
      if (bloques.some((b) => tomados.has(b.getTime()))) {
        continue;
      }

      candidatos.push(inicio);
    }
  }

  // `fechasEntre` devuelve los días en orden y los horarios de cada día se
  // recorren como vienen declarados, así que se ordena una vez acá y el resto
  // del camino conserva el orden.
  candidatos.sort((a, b) => a.getTime() - b.getTime());

  const ordenados = ordenarPorPreferencia(candidatos, preferencia, zona);
  const horarios = (
    preferencia.hora === undefined
      ? repartirPorDia(ordenados, zona, parametros.maxOfrecidos)
      : ordenados.slice(0, parametros.maxOfrecidos)
  ).sort((a, b) => a.getTime() - b.getTime());

  return {
    horarios,
    // RF-2.13: no quedó nada en toda la ventana. Puede ser porque está todo
    // tomado o porque la ventana no alcanza ningún renglón declarado —un
    // servicio que solo se hace los sábados con una ventana de dos días—. Para
    // el cliente es lo mismo y el mensaje es el mismo.
    motivo: horarios.length === 0 ? 'AGENDA_LLENA' : null,
    diaPedidoSinAtencion,
    hayMasTardeEseDia: quedaAlgoMasTarde(horarios, candidatos, zona),
  };
}

/**
 * Si después del último ofrecido queda otro candidato **libre** el mismo día.
 *
 * Los candidatos son todos los que pasaron el descarte, así que acá no se mira
 * la grilla: un día cuyo último turno está tomado termina, para el cliente, en
 * el anterior. `candidatos` viene ordenado, pero esto no depende de eso: se
 * compara con el instante y con la fecha local de cada uno.
 */
function quedaAlgoMasTarde(horarios: Date[], candidatos: Date[], zona: string): boolean {
  const ultimo = horarios[horarios.length - 1];
  if (ultimo === undefined) return false;

  const dia = aLocal(ultimo, zona).fecha;

  return candidatos.some(
    (candidato) => candidato.getTime() > ultimo.getTime() && aLocal(candidato, zona).fecha === dia,
  );
}

/** Por qué un inicio puntual no se puede tomar. */
export type MotivoNoOfrecible = 'FUERA_DE_LA_GRILLA' | 'FUERA_DE_LA_VENTANA' | 'OCUPADO';

export type RevisionDeInicio =
  { ofrecible: true } | { ofrecible: false; motivo: MotivoNoOfrecible };

/**
 * Si un horario puntual se puede tomar, y si no, por qué (T37).
 *
 * Es la vuelta de `evaluarDisponibilidad`: en vez de "¿qué le puedo ofrecer?",
 * contesta "¿esto que me pidió se puede?". La necesita `preparar_turno`, que
 * recibe un instante del modelo y tiene que revalidarlo antes de dejar un turno
 * listo para confirmar, y después `confirmar_turno`, porque entre el resumen y
 * el sí del cliente pueden haber pasado cosas.
 *
 * Vive acá y no en el ejecutor, y usa los mismos `ventana`, `instanteDe` y
 * `bloquesQueOcupa` que la búsqueda, por lo mismo que `crearTurno` usa
 * `bloquesQueOcupa` en vez de calcular los bloques por su cuenta: si las dos
 * respuestas se separaran, se podría preparar un horario que el buscador nunca
 * ofrecería, o rechazar uno que acaba de ofrecer. Hay un test que recorre todo
 * lo que `horariosOfrecibles` devuelve y comprueba que esto lo acepte.
 *
 * Los tres motivos existen porque al cliente se le dicen cosas distintas: "ese
 * horario no lo tengo", "para tan pronto/tan lejos no puedo" y "justo me lo
 * ganaron, pero tengo estos". El último además trae alternativas, y el ejecutor
 * es el que las consigue.
 *
 * `maxOfrecidos` no se usa para nada acá: viene porque los parámetros entran
 * enteros, como en el resto del módulo.
 */
/**
 * El horario de la grilla al que el cliente le estaba apuntando, si hay uno.
 *
 * Nace de la segunda conversación real por WhatsApp (T52d): escribió *"9:30"*,
 * que no es un inicio declarado —la grilla salta de las 09:20 a las 10:00—, y
 * el agente le contestó *"Ese horario no lo tengo"* con la misma tanda de tres
 * debajo. Recién cuando insistió el modelo **improvisó** las 09:20. Esa cuenta
 * tiene que salir de acá: qué hay libre lo sabe el dominio y nadie más
 * (principio 3).
 *
 * El mecanismo es el de RF-2.9 —devolver lo más cercano— aplicado a la hora que
 * el cliente **escribe**, y no al horario que se ocupó mientras tanto.
 *
 * Tres condiciones, que son lo que separa "le erró a la grilla por diez minutos"
 * de "no tengo nada parecido a lo que me pidió":
 *
 * - **El mismo día local.** Proponerle otro día no es acercarle la hora, y el
 *   mensaje terminaría nombrando una fecha que no pidió.
 * - **A menos de un bloque.** `bloqueMinutos` es la separación de la grilla y
 *   vive en la base (RNF-3): más lejos que eso quiere decir que el horario de al
 *   lado está tomado, y ahí lo que corresponde es mostrarle lo que hay y no
 *   empujarle un turno que no pidió. El límite es estricto: a un bloque justo,
 *   lo que escribió es **otro** horario de la grilla.
 * - **Que haya candidatos**, que es el caso de la agenda sin nada cerca.
 *
 * Empatado —el que pide las 09:40 entre las 09:20 y las 10:00— gana el **más
 * temprano**: de los dos es el que lo atiende antes, y la regla tiene que ser una
 * sola o el mensaje cambia según el orden en que lleguen los candidatos.
 *
 * Devuelve un candidato, nunca una hora calculada: lo que se propone es siempre
 * algo que ya estaba libre.
 */
export function horarioAlQueApuntaba(args: {
  pedido: Date;
  candidatos: Date[];
  parametros: ParametrosAgenda;
}): Date | null {
  const { pedido, candidatos, parametros } = args;
  validarParametros(parametros);

  // Lo que el modelo manda puede no ser una fecha: sin un instante no hay a qué
  // apuntarle, y el ejecutor ya tiene su camino para eso.
  if (Number.isNaN(pedido.getTime())) return null;

  const zona = parametros.zonaHoraria;
  const dia = aLocal(pedido, zona).fecha;
  const limite = parametros.bloqueMinutos * 60 * 1_000;

  let mejor: Date | null = null;
  for (const candidato of candidatos) {
    if (aLocal(candidato, zona).fecha !== dia) continue;

    const distancia = Math.abs(candidato.getTime() - pedido.getTime());
    if (distancia >= limite) continue;

    if (mejor === null) {
      mejor = candidato;
      continue;
    }

    const deMejor = Math.abs(mejor.getTime() - pedido.getTime());
    if (distancia < deMejor || (distancia === deMejor && candidato.getTime() < mejor.getTime())) {
      mejor = candidato;
    }
  }

  return mejor;
}

export function revisarInicio(args: ArgumentosDisponibilidad & { inicio: Date }): RevisionDeInicio {
  const { inicio, servicio, ocupados, parametros, ahora } = args;
  const zona = parametros.zonaHoraria;

  validarAhora(ahora);
  validarParametros(parametros);
  validarServicio(servicio);

  if (Number.isNaN(inicio.getTime())) {
    return { ofrecible: false, motivo: 'FUERA_DE_LA_GRILLA' };
  }

  // La ida y vuelta por la zona, y no `getUTCHours`: un horario declarado es un
  // día de la semana y una hora **locales** (RF-2.5, RF-2.15).
  const local = aLocal(inicio, zona);

  // Que el instante sea exactamente el de ese renglón, y no solo que caiga en la
  // misma hora: así un inicio con segundos o milisegundos —que `bloquesQueOcupa`
  // rechaza con una excepción, porque desalineado el índice único no ve la
  // colisión— sale por acá como una respuesta y no como un error interno. El
  // valor lo manda el modelo, así que tiene que ser contestable.
  const canonico = instanteDe(local.fecha, local.hora, zona);
  if (canonico === null || canonico.getTime() !== inicio.getTime()) {
    return { ofrecible: false, motivo: 'FUERA_DE_LA_GRILLA' };
  }

  const declarado = servicio.horarios.some(
    (horario) => horario.diaSemana === local.diaSemana && horario.hora === local.hora,
  );
  if (!declarado) {
    return { ofrecible: false, motivo: 'FUERA_DE_LA_GRILLA' };
  }

  // La misma ventana que la búsqueda, inclusiva de los dos lados: lo que no se
  // puede ofrecer tampoco se puede tomar.
  const { desde, hasta } = ventana(ahora, parametros);
  if (inicio.getTime() < desde || inicio.getTime() > hasta) {
    return { ofrecible: false, motivo: 'FUERA_DE_LA_VENTANA' };
  }

  const tomados = bloquesTomados(ocupados);
  const bloques = bloquesQueOcupa(inicio, servicio.bloques, parametros.bloqueMinutos);
  if (bloques.some((bloque) => tomados.has(bloque.getTime()))) {
    return { ofrecible: false, motivo: 'OCUPADO' };
  }

  return { ofrecible: true };
}
