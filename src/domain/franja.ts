/**
 * Dónde termina la mañana y empieza la tarde (T36).
 *
 * Es la pregunta que el contrato de `buscar_disponibilidad` dejó abierta desde
 * T13: la `franja` del cliente son dos tramos, y `Barberia` no tiene ninguna
 * columna que diga cuál es el límite. Meterlo como constante iría contra el
 * principio 5 —el barbero que corta de 9 a 9:40 y de 17 a 17:40 tiene su propio
 * mediodía— y agregar la columna le pediría al barbero configurar algo que ya
 * declaró sin saberlo.
 *
 * **El límite se deduce de los horarios declarados** (RF-2.5), con dos reglas:
 *
 * 1. Si el día tiene una pausa, el límite es el borde de vuelta: la pausa es el
 *    hueco **más grande** entre horarios consecutivos, y es pausa solo si mide
 *    más que el hueco típico de ese día. En el piloto eso da las 14:00 de
 *    martes a viernes, que es cuando el barbero vuelve de comer, sin que nadie
 *    haya escrito "14:00" en ninguna parte.
 * 2. Si no hay ninguna pausa —el sábado del piloto va de 09:20 a 14:40
 *    corrido—, el límite es el **punto medio del día declarado**. Es la única
 *    respuesta que sigue saliendo de los datos: si ese sábado cerrara a las
 *    20:00, el medio se correría solo.
 *
 * De cada tramo sale su **centro temporal**, y eso es lo que el ejecutor le pasa
 * al dominio como `preferencia.hora`. Es decir: **la franja no reparte,
 * acerca**, que es literalmente lo que pide RF-2.16 ("cuando el pedido sí fija
 * día, franja u hora, los más cercanos a lo pedido"). Por eso los tres tramos
 * del reparto —temprano, mediodía, tarde— no tienen por qué coincidir con estas
 * dos franjas: son los dos modos distintos del mismo requisito, y el reparto
 * solo corre cuando el cliente no dijo nada.
 *
 * Es una **función pura** y vive en `domain/` por lo mismo que `blocks.ts`:
 * recibe las horas que declaró el barbero y devuelve un tramo, sin Prisma ni
 * red, así que se prueba con la grilla en la mano.
 */
import type { Hora } from './time';

/** Las dos partes del día del contrato de `buscar_disponibilidad`. */
export type Franja = 'mañana' | 'tarde';

export interface TramoDelDia {
  /** El primer horario declarado del tramo. En `tarde`, es el límite. */
  desde: Hora;
  /** El último. */
  hasta: Hora;
  /**
   * El centro temporal del tramo, que es a lo que se acercan los horarios
   * ofrecidos. No tiene por qué caer en la grilla: es un objetivo de cercanía,
   * y quien elige entre los horarios reales es `evaluarDisponibilidad`.
   */
  centro: Hora;
}

// La misma exigencia que `availability.ts`: que la hora exista, no solo que
// tenga la forma `HH:mm`.
const FORMATO_HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

function aMinutos(hora: Hora): number {
  const [h, m] = hora.split(':');
  return Number(h) * 60 + Number(m);
}

function aHora(minutos: number): Hora {
  const redondeado = Math.round(minutos);
  const h = Math.floor(redondeado / 60);
  const m = redondeado % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * El minuto en que arranca la tarde, de los dos modos de arriba. Recibe los
 * minutos ordenados y sin repetidos, y al menos dos.
 */
function limiteDeLaTarde(minutos: number[]): number {
  let mayor = 0;
  let menor = Infinity;
  let borde = minutos[1];

  for (let i = 1; i < minutos.length; i += 1) {
    const hueco = minutos[i] - minutos[i - 1];
    if (hueco > mayor) {
      mayor = hueco;
      borde = minutos[i];
    }
    if (hueco < menor) {
      menor = hueco;
    }
  }

  // Todos los huecos iguales es un día corrido: no hay pausa de la cual deducir
  // nada, y el medio del día es lo que queda. Se compara contra el hueco más
  // chico y no contra el tamaño de bloque porque el tamaño de bloque es otra
  // cosa —cuánto ocupa un turno en la grilla— y un día puede tener declarado
  // uno de cada dos bloques sin que eso sea una pausa.
  if (mayor <= menor) {
    return (minutos[0] + minutos[minutos.length - 1]) / 2;
  }

  return borde;
}

/**
 * El tramo de una franja para un día, o `null` si ese día no tiene ningún
 * horario en esa franja.
 *
 * `null` no es un error: es una franja que no se puede resolver —un domingo, o
 * la mañana de un día que solo tiene el afeitado de las 15:20— y el ejecutor la
 * trata como si el cliente no hubiera pedido franja, ofreciéndole lo que haya.
 *
 * Las horas pueden llegar desordenadas y con repetidos: es la unión de lo que
 * devolvió `HorarioServicio`, que no tiene un orden propio.
 */
export function tramoDeLaFranja(horasDeclaradas: Hora[], franja: Franja): TramoDelDia | null {
  for (const hora of horasDeclaradas) {
    // Un '25:00' mal cargado correría el centro del día entero en silencio, y
    // ese centro decide qué se le ofrece al cliente.
    if (!FORMATO_HORA.test(hora)) {
      throw new Error(`La hora declarada "${hora}" no es una hora válida en formato HH:mm.`);
    }
  }

  const minutos = [...new Set(horasDeclaradas.map(aMinutos))].sort((a, b) => a - b);
  if (minutos.length === 0) {
    return null;
  }

  // Con un solo horario no hay nada que partir: cae del lado que le toca por su
  // hora, y la otra franja queda vacía.
  const limite = minutos.length === 1 ? minutos[0] : limiteDeLaTarde(minutos);

  const delTramo =
    franja === 'tarde' ? minutos.filter((m) => m >= limite) : minutos.filter((m) => m < limite);

  if (delTramo.length === 0) {
    return null;
  }

  const desde = delTramo[0];
  const hasta = delTramo[delTramo.length - 1];

  return { desde: aHora(desde), hasta: aHora(hasta), centro: aHora((desde + hasta) / 2) };
}

/**
 * Lee una franja de lo que pueda venir, o `null` si no es ninguna de las dos.
 *
 * Lo que entra por `tools.ts` ya pasó por el enum de zod, que exige la eñe;
 * esto está para los atajos de T45, que no pasan por ningún esquema, y es la
 * misma redundancia que `registrarNombre` tiene con el `trim`.
 *
 * "mediodía" y "noche" devuelven `null` a propósito: son partes del día que el
 * contrato no tiene, y mapearlas a una de las dos sería decidir por el cliente
 * algo que no dijo (principio 3).
 */
export function normalizarFranja(valor: string): Franja | null {
  const limpio = valor
    .trim()
    .toLowerCase()
    .normalize('NFD')
    // Saca los diacríticos **menos** U+0303, que es la tilde de la eñe: la eñe
    // es una letra y no una vocal acentuada. Sin esa excepción "MAÑANA" se
    // convertiría en "manana" por un camino y la comparación de abajo dejaría de
    // distinguir, que es justo lo contrario de lo que se quiere.
    .replace(/[̀-̂̄-ͯ]/g, '')
    .normalize('NFC');

  if (limpio === 'mañana' || limpio === 'manana') {
    return 'mañana';
  }
  return limpio === 'tarde' ? 'tarde' : null;
}
