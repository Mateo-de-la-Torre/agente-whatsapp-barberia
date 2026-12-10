import { aLocal, aUtc, fechasEntre, type Fecha } from '../domain/time';

/**
 * Los números, escritos como los diría una persona: el precio, la duración y el
 * día.
 *
 * **Por qué están en un módulo propio y no en `compose.ts`, que es donde
 * nacieron.** Desde RF-4.2 de la 007 los hechos que viajan al modelo llevan el
 * valor renderizado **al lado** del número —`precio` y `precioEnPesos`,
 * `duracionMin` y `duracionTexto`, `fecha` y `dia`—, y el guardia de R16
 * **compara cadenas**: con solo `17000`, un *"$17.000"* correcto en el texto no
 * coincidiría con nada y el guardia sería inútil o rechazaría todo (DT-4).
 *
 * Para que eso funcione, el texto y los hechos tienen que escribir un precio
 * **de una sola forma**, o sea con la misma función. Y `datos-de-la-salida.ts`
 * no podía importarla de `compose.ts`, porque `compose.ts` lo importa a él: el
 * ciclo que el encabezado de ese archivo ya evitaba a propósito al enumerar las
 * ocho salidas en vez de tomarle el tipo al compositor. Así que las tres
 * bajaron acá, y los dos módulos dependen de este.
 *
 * Las tres son **puras**: no tocan la base, ni la red, ni el reloj. El instante
 * entra por parámetro, que es lo que le deja a `diaEnPalabras` decir "hoy" sin
 * leer ningún reloj.
 */

/**
 * Lo único que hace falta para poder decir "hoy": el instante y la zona.
 *
 * Es a propósito más chico que `ContextoDelTexto`, que además arrastra la
 * mudanza, la oferta previa y los dos últimos mensajes. `ContextoDelTexto` lo
 * cumple por forma, así que el compositor sigue pasando el suyo entero sin
 * convertir nada, y este módulo no se entera de que existe.
 */
export interface ElInstante {
  /** El instante del ciclo. */
  ahora: Date;
  /** `Barberia.zonaHoraria`: el día se cuenta en la zona del barbero, no en UTC. */
  zonaHoraria: string;
}

/**
 * 0 domingo … 6 sábado, la convención de `HorarioServicio` y de `diaSemanaLocal`.
 *
 * Exportada porque `compose.ts` también nombra días sueltos, en la frase que
 * dice qué días trabaja la barbería.
 */
export const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

/**
 * A partir de cuántos días el nombre del día solo deja de alcanzar. Con siete,
 * "el jueves" ya puede ser dos jueves distintos y hay que decir cuál.
 */
const DIAS_HASTA_AMBIGUO = 7;

/** El precio con el signo y el punto de los miles: `$17.000`. */
export function enPesos(precio: number): string {
  return `$${precio.toLocaleString('es-AR')}`;
}

/**
 * La duración en su forma corta: `40 min`.
 *
 * **Es la forma corta y no la de la oración, y la diferencia tiene
 * consecuencia.** Los cinco lugares que escriben una duración en una
 * descripción o en una enumeración dicen *"40 min"* —y la descripción de una
 * fila de lista de WhatsApp tiene tope duro de caracteres—. El sexto, el
 * catálogo de un servicio solo, dice *"dura 40 minutos"* en medio de una
 * oración, porque ahí "min" se lee mal. Son dos formas, y esta función fija la
 * que viaja en los hechos. El guardia **acepta las dos** desde R16, que es lo
 * que tenía que pasar para no rechazar un texto correcto, y R17 lo midió: la
 * forma de la oración no genera ni un falso positivo. No se unificaron porque
 * unificar era cambiarle el texto a un caso medido del corpus.
 */
export function duracionTexto(duracionMin: number): string {
  return `${duracionMin} min`;
}

/**
 * El porcentaje con su signo: `50 %`.
 *
 * **El espacio antes del signo no es cosmético:** es la forma que ya escriben
 * los cuatro lugares que dicen un porcentaje, y el guardia de R16 compara
 * cadenas. Un `50%` pegado no coincidiría con el `50 %` del texto.
 *
 * Dos de esos cuatro lugares **no** pasan por acá: las líneas de la política,
 * que las arma `textoPolitica` en `src/domain/policy.ts` con su propia
 * plantilla. No se las hizo pasar porque sería `domain/` importando de
 * `messages/`, al revés de como van las capas. Hay un test que ata las dos
 * formas, así que si alguna deriva cae ahí y no en el guardia.
 */
export function porcentajeTexto(porcentaje: number): string {
  return `${porcentaje} %`;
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
 */
export function diaEnPalabras(fecha: Fecha, instante: ElInstante): string {
  const hoy = aLocal(instante.ahora, instante.zonaHoraria).fecha;
  if (fecha === hoy) return 'hoy';

  // El mediodía como hora de referencia: ninguna zona salta el horario de verano
  // a esa hora, así que la fecha no se corre al día siguiente. Es el mismo
  // criterio que usa `diaSemanaLocal`.
  const alMediodia = aUtc(fecha, '12:00', instante.zonaHoraria);
  const dias = fechasEntre(instante.ahora, alMediodia, instante.zonaHoraria).length - 1;

  if (dias === 1) return 'mañana';

  const diaSemana = aLocal(alMediodia, instante.zonaHoraria).diaSemana;
  const nombre = DIAS[diaSemana] ?? fecha;

  // Pasada, o tan lejos que el nombre del día solo ya no la ubica. `fechasEntre`
  // devuelve vacío cuando el final quedó atrás, y de ahí sale el -1.
  if (dias < 0 || dias >= DIAS_HASTA_AMBIGUO) return conNumero(nombre, fecha);

  return `el ${nombre}`;
}

/**
 * El mismo día, **siempre con su número**: *“el martes 24”* (R27, D16).
 *
 * No reemplaza a `diaEnPalabras`: viaja **al lado** de ella en los hechos. El
 * motivo es una medición. R23 vio el primer falso positivo del lado del
 * modelo: los hechos traían la forma corta —`dia: “el martes”`— y el borrador
 * escribió *“el martes 24”*, con el número bien sacado del reloj que el prompt
 * le da. Correcto, sin respaldo, descartado. R24 lo volvió a ver cuatro veces
 * sobre conversaciones de verdad, ahora con `dia: “mañana”` y el borrador
 * escribiendo *“el viernes”*: la mitad de todos los descartes medidos.
 *
 * La salida no es aflojarle la comparación al guardia —ignorarle el número a un
 * nombre de día haría pasar un *“el martes 31”*, que es un dato falso— sino
 * **darle el número como hecho**, para que quede verificado y no perdonado.
 *
 * Que las dos formas salgan de la misma línea —`conNumero`— no es ahorro de
 * código: si derivaran, el respaldo tendría dos días distintos para la misma
 * fecha y el guardia aprobaría uno de los dos textos equivocados.
 */
export function diaConNumeroEnPalabras(fecha: Fecha, instante: ElInstante): string {
  // El mediodía, por el mismo motivo que arriba: ninguna zona salta el horario
  // de verano a esa hora, así que la fecha no se corre al día siguiente.
  const alMediodia = aUtc(fecha, '12:00', instante.zonaHoraria);
  const diaSemana = aLocal(alMediodia, instante.zonaHoraria).diaSemana;

  return conNumero(DIAS[diaSemana] ?? fecha, fecha);
}

function conNumero(nombre: string, fecha: Fecha): string {
  return `el ${nombre} ${Number(fecha.slice(8, 10))}`;
}
