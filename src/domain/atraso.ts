/**
 * Cuánto tardó en llegar un mensaje, y a partir de cuándo eso importa (T52c).
 *
 * Meta reintenta hasta siete días el webhook que no pudo entregar, así que un
 * mensaje puede aparecer mucho después de que el cliente lo escribió. Medido
 * tres veces en WhatsApp de verdad: uno de diez horas y dos de cinco días, y el
 * segundo de esos cayó justo encima de una pregunta del agente y pasó por ser su
 * respuesta. Ahí está el peligro: el mensaje viejo **hereda el sentido del
 * estado de hoy** y no se distingue de uno recién escrito.
 *
 * Función pura y sin zona horaria: es una resta de instantes, y los dos extremos
 * llegan ya como `Date`. Por eso no entra `luxon` ni `src/domain/time.ts`, que
 * son para traducir entre la zona de la barbería y UTC (D8).
 */

/**
 * Los minutos que el mensaje tardó en llegar, si llegó tarde.
 *
 * `null` quiere decir **seguí normal**, y agrupa los tres casos en los que no
 * hay nada que hacer: llegó a tiempo, no vino con qué medirlo, o la barbería
 * tiene el chequeo apagado. Un solo `null` y no tres resultados distintos
 * porque quien llama hace lo mismo en los tres.
 *
 * El límite llega por argumento porque vive en `Barberia.atrasoMaximoMin`
 * (RNF-3): es cuánto atraso acepta esta barbería, no una constante nuestra.
 */
export function atrasoDelMensaje(datos: {
  /** Cuándo lo mandó el cliente, según Meta. `null` si el payload no lo trajo. */
  enviadoEn: Date | null;
  ahora: Date;
  /** `Barberia.atrasoMaximoMin`. En cero o menos, el chequeo queda apagado. */
  limiteMin: number;
}): number | null {
  const { enviadoEn, ahora, limiteMin } = datos;

  // Sin el dato no se puede decidir, y el lado seguro es contestar: tratarlo
  // como viejo dejaría sin atención a cualquier cliente cuyo payload venga raro,
  // y un mensaje sin respuesta rompe RNF-2.
  if (enviadoEn === null) return null;

  // Un límite en cero marcaría como viejo **todo** mensaje, incluido el que
  // acaba de entrar, y la barbería se quedaría sin agente. Apagar el chequeo es
  // la única lectura útil de ese valor.
  if (limiteMin <= 0) return null;

  // Hacia abajo, para que el borde se lea igual que lo escribe el barbero: 9
  // minutos y 59 segundos son 9 minutos y no 10.
  const minutos = Math.floor((ahora.getTime() - enviadoEn.getTime()) / 60_000);

  // El límite incluye su propio valor —"a partir de los 10 minutos"—, así que a
  // los 10 justos ya está atrasado. Un `enviadoEn` adelantado, que es lo que
  // pasa cuando el reloj de Meta y el nuestro no coinciden, da un número
  // negativo y cae de este mismo lado: recién llegado, sin necesitar un clamp.
  if (minutos < limiteMin) return null;

  return minutos;
}
