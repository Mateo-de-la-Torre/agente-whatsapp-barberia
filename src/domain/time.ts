import { DateTime } from 'luxon';

/**
 * Conversión entre la zona horaria de la barbería y UTC. Es el único lugar del
 * proyecto donde se hace aritmética de fechas con zona nombrada (plan, sección 2):
 * el resto del código recibe `Date` en UTC o cadenas locales ya convertidas.
 *
 * El reparto es el de AGENTS.md: la base guarda UTC, y `HorarioServicio.hora`
 * guarda hora local porque es lo que declara el barbero y no se tiene que mover
 * si alguna vez cambia el offset de su zona.
 *
 * Funciones puras, sin Prisma ni red adentro. La zona llega siempre por parámetro
 * —es `Barberia.zonaHoraria`, un dato por inquilino— y nunca se toma del reloj
 * del servidor, que en producción está en UTC y en desarrollo en cualquier parte.
 *
 * Quién interpreta "el sábado tipo 5" es Claude, no este módulo: el modelo
 * devuelve `fecha_preferida: "2026-10-03"` y acá se convierte. El backend no
 * parsea lenguaje natural y el modelo no hace aritmética de fechas (RF-2.15).
 */

/** Fecha local de la barbería, en formato `YYYY-MM-DD`. */
export type Fecha = string;

/** Hora local de la barbería, en formato `HH:mm`. Es el formato de `HorarioServicio.hora`. */
export type Hora = string;

export interface InstanteLocal {
  fecha: Fecha;
  hora: Hora;
  /** 0 domingo … 6 sábado, la misma convención que `HorarioServicio.diaSemana`. */
  diaSemana: number;
}

const FORMATO_FECHA = /^\d{4}-\d{2}-\d{2}$/;
const FORMATO_HORA = /^\d{2}:\d{2}$/;

/**
 * Convierte el día de la semana de luxon (1 lunes … 7 domingo) a la convención
 * del schema (0 domingo … 6 sábado). El seed carga los horarios con la segunda,
 * así que mezclarlas haría buscar los horarios del día equivocado.
 */
function aDiaSemana(weekday: number): number {
  return weekday % 7;
}

function construir(fecha: Fecha, hora: Hora, zona: string): DateTime {
  // Los formatos se validan a mano antes de llegar a luxon: `fromISO` acepta
  // variantes como '2026-10-3' o '9:20' y devuelve un instante plausible pero
  // distinto del que se pidió, y un instante equivocado es peor que un error.
  if (!FORMATO_FECHA.test(fecha)) {
    throw new Error(`La fecha "${fecha}" no tiene el formato YYYY-MM-DD.`);
  }
  if (!FORMATO_HORA.test(hora)) {
    throw new Error(`La hora "${hora}" no tiene el formato HH:mm.`);
  }

  const dt = DateTime.fromISO(`${fecha}T${hora}`, { zone: zona });
  if (!dt.isValid) {
    // 'unsupported zone' es el motivo que da luxon para una zona inexistente;
    // se nombra la zona aparte para que el error diga qué revisar.
    throw new Error(
      `No se pudo interpretar ${fecha} ${hora} en la zona "${zona}": ${dt.invalidReason}.`,
    );
  }

  // Salto de horario de verano: las 02:30 del día en que el reloj pasa de 02:00 a
  // 03:00 no existen, y luxon las corre hacia adelante en silencio y las declara
  // válidas. Aceptarlo agendaría el turno a una hora que el barbero no declaró.
  if (dt.toFormat('HH:mm') !== hora) {
    throw new Error(
      `La hora local ${hora} del ${fecha} no existe en la zona "${zona}": ` +
        `ese día el reloj salta a ${dt.toFormat('HH:mm')} por el horario de verano.`,
    );
  }

  return primeraOcurrencia(dt);
}

/**
 * La primera de las dos ocurrencias de una hora local ambigua: la que el reloj
 * marca antes de atrasarse. Devuelve el instante tal cual si la hora ocurre una
 * sola vez, que es el caso de siempre.
 *
 * Hace falta porque `fromISO` resuelve la ambigüedad con el offset que la zona
 * tiene **en el momento en que corre el proceso** (`Settings.now()` de luxon),
 * así que la misma hora local daba un instante distinto según el día en que se
 * preguntara: las 01:30 del 2026-11-01 en Nueva York salían 05:30Z corriendo en
 * octubre y 06:30Z corriendo en noviembre. Un turno guardado una hora corrida
 * según cuándo se lo agendó es peor que cualquier elección fija, y la primera
 * ocurrencia es la que elige quien escribe esa hora: es la que vive antes.
 */
function primeraOcurrencia(dt: DateTime): DateTime {
  // Si el día anterior tiene el mismo offset no hubo transición cerca y no hay
  // nada que decidir. El atajo deja el caso normal en una sola comparación.
  const offsetAnterior = dt.minus({ days: 1 }).offset;
  if (offsetAnterior === dt.offset) return dt;

  // El salto en minutos y no una hora fija: hay zonas que atrasan 30 o 45.
  const candidato = dt.plus({ minutes: dt.offset - offsetAnterior });

  // Que la hora local coincida es lo que distingue una hora ambigua de una
  // transición cualquiera en las cercanías: si el reloj se adelantó, el
  // candidato cae en otra hora y el instante original es el único.
  return candidato.toFormat('yyyy-MM-dd HH:mm') === dt.toFormat('yyyy-MM-dd HH:mm')
    ? candidato
    : dt;
}

/**
 * Fecha y hora locales de la barbería al instante en UTC que les corresponde.
 * Es la dirección que se usa al reservar: el barbero declara "sábado 15:20" y la
 * base guarda el instante.
 *
 * Lanza si el formato no es el esperado, si la zona no existe o si esa hora local
 * no existe ese día. En una hora ambigua —la que ocurre dos veces cuando el reloj
 * se atrasa— toma la primera de las dos.
 */
export function aUtc(fecha: Fecha, hora: Hora, zona: string): Date {
  return construir(fecha, hora, zona).toUTC().toJSDate();
}

/**
 * Un instante en UTC a la fecha, hora y día de la semana locales de la barbería.
 * Es la dirección que se usa al mostrar: la base tiene el instante y el cliente
 * lee "Sáb 15:20".
 */
export function aLocal(instante: Date, zona: string): InstanteLocal {
  const dt = DateTime.fromJSDate(instante, { zone: zona });
  if (!dt.isValid) {
    throw new Error(
      `No se pudo interpretar el instante en la zona "${zona}": ${dt.invalidReason}.`,
    );
  }

  return {
    fecha: dt.toFormat('yyyy-MM-dd'),
    hora: dt.toFormat('HH:mm'),
    diaSemana: aDiaSemana(dt.weekday),
  };
}

/**
 * Día de la semana de una fecha local, en la convención de `HorarioServicio`.
 * Es lo que decide qué horarios declarados aplican: el sábado 15:20 del afeitado
 * se encuentra buscando por `diaSemana = 6`.
 */
export function diaSemanaLocal(fecha: Fecha, zona: string): number {
  // El mediodía como hora de referencia: ninguna zona salta el horario de verano
  // a esa hora, así que la fecha nunca se corre al día siguiente.
  return aDiaSemana(construir(fecha, '12:00', zona).weekday);
}

/**
 * El primer instante de una fecha local de la barbería (003, C9).
 *
 * Es con lo que se arman los eventos de día completo de Google: el campo `date`
 * trae `"2026-12-02"` y el intervalo ocupado va de la medianoche de ese día a la
 * del siguiente, porque el `end` de la API es **exclusivo**.
 *
 * No usa `aUtc(fecha, '00:00', zona)` y la diferencia importa, porque los dos
 * extremos del horario de verano caen justo en la medianoche en esta región:
 *
 * - **Si la medianoche no existe** —Santiago de Chile, el 2026-09-06, donde el
 *   reloj salta de 00:00 a 01:00— `aUtc` lanza a propósito: una hora declarada
 *   que no existe es un turno mal agendado y es mejor el error. Pero acá no hay
 *   nada declarado: es un día cerrado que empieza cuando empieza, y lanzar
 *   voltearía el ciclo de sincronización entero por un feriado, dejando quince
 *   días sin releer el calendario. Se toma **el primer instante que existe**, o
 *   sea la 01:00, y ese día mide 23 horas, que es lo que de verdad mide.
 * - **Si la medianoche ocurre dos veces** —La Habana, el 2026-11-01, donde el
 *   reloj vuelve de 01:00 a 00:00— se toma **la primera**. `startOf('day')` de
 *   luxon devuelve la segunda, y con esa quedaría una hora del día cerrado
 *   contando como libre.
 */
export function comienzoDelDia(fecha: Fecha, zona: string): Date {
  if (!FORMATO_FECHA.test(fecha)) {
    throw new Error(`La fecha "${fecha}" no tiene el formato YYYY-MM-DD.`);
  }

  // Desde el mediodía y no desde la medianoche: ninguna zona salta el horario de
  // verano a esa hora, así que `startOf` nunca parte de un instante inexistente.
  const dt = DateTime.fromISO(`${fecha}T12:00`, { zone: zona }).startOf('day');
  if (!dt.isValid) {
    throw new Error(
      `No se pudo interpretar el comienzo del ${fecha} en la zona "${zona}": ${dt.invalidReason}.`,
    );
  }

  return primeraOcurrencia(dt).toUTC().toJSDate();
}

/**
 * Las fechas locales que toca un intervalo de instantes, extremos incluidos.
 * La ventana de reserva se define en instantes —desde una hora después de ahora
 * hasta 14 días más tarde— pero los horarios se buscan por día local, así que el
 * recorrido del algoritmo de disponibilidad necesita esta lista.
 *
 * Los días se cuentan por la fecha local, no por la de UTC: a las 21:30 de un
 * sábado en Funes ya es domingo en UTC, y contar por UTC buscaría los horarios de
 * un día en que la barbería no abre.
 *
 * Devuelve vacío si el final es anterior al principio.
 */
export function fechasEntre(desde: Date, hasta: Date, zona: string): Fecha[] {
  const primera = DateTime.fromJSDate(desde, { zone: zona }).startOf('day');
  const ultima = DateTime.fromJSDate(hasta, { zone: zona }).startOf('day');
  if (!primera.isValid || !ultima.isValid) {
    throw new Error(
      `No se pudo recorrer el intervalo en la zona "${zona}": ` +
        `${primera.invalidReason ?? ultima.invalidReason}.`,
    );
  }

  const fechas: Fecha[] = [];
  for (let dia = primera; dia <= ultima; dia = dia.plus({ days: 1 })) {
    fechas.push(dia.toFormat('yyyy-MM-dd'));
  }
  return fechas;
}
