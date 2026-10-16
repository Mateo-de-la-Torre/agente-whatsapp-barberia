/**
 * La forma canónica de un número de teléfono (D12).
 *
 * El mismo celular argentino llega escrito de dos maneras: con el `9` que va
 * después del código de país y sin él, según de qué campo del webhook salga o
 * quién lo haya tipeado. Guardado crudo, eso rompe dos cosas: un cliente
 * conocido entra como nuevo y se le vuelve a pedir el nombre (RF-1.4), y el
 * barbero deja de ser reconocido como administrador (RF-6.12).
 *
 * Se aplica **al guardar y al buscar, sin excepciones**. Una sola de las dos
 * puntas no sirve de nada: lo único que importa es que las dos formas del mismo
 * número terminen en la misma cadena.
 */

/** Lo más corto que puede ser un número internacional de verdad. */
const MINIMO_DIGITOS = 8;
/** El máximo de E.164. Más que esto no es un teléfono. */
const MAXIMO_DIGITOS = 15;

/**
 * Argentina: código de país, el 9 de los celulares, y diez dígitos de área y
 * abonado. El largo es lo que permite distinguirlo: sin esos diez dígitos
 * atrás, el 9 es parte del número de alguien.
 */
const CELULAR_ARGENTINO = /^549(\d{10})$/;

/**
 * Devuelve el número en la forma con la que se guarda y se compara: solo
 * dígitos, sin `+`, y sin el `9` de los celulares argentinos.
 *
 * **Se saca el 9 y no se agrega** porque agregarlo es ambiguo: un fijo de doce
 * dígitos y un celular al que le falta el 9 son exactamente la misma cadena, y
 * no hay manera de saber a cuál había que ponérselo. Sacarlo, en cambio, es una
 * sola dirección y las dos formas colapsan. El riesgo que queda es un fijo y un
 * celular que compartan los diez dígitos finales, que serían dos abonados
 * distintos con el mismo número: no pasa.
 *
 * Tira si lo que recibe no puede ser un teléfono —incluida una cadena sin
 * ningún dígito, que cae en el chequeo de largo con cero— en vez de devolver algo
 * inofensivo. Es a propósito: si una entrada basura devolviera la cadena vacía,
 * dos de ellas se compararían iguales y cualquier cliente pasaría a ser el
 * administrador. El mensaje no incluye el número —es un dato personal y esto
 * termina en un log—, solo cuántos dígitos tenía.
 */
export function telefonoCanonico(entrada: string): string {
  // El 00 es cómo se disca internacionalmente desde un teléfono; no es parte
  // del número.
  const digitos = entrada.replace(/\D/g, '').replace(/^00/, '');

  if (digitos.startsWith('0')) {
    throw new Error(
      'El teléfono tiene que estar en formato internacional, como +54 9 341 555-1234. ' +
        'Este empieza con 0, que es la forma de discarlo dentro del país: interpretarlo ' +
        'pide reglas de área y de prefijo 15 que no se pueden verificar acá.',
    );
  }

  if (digitos.length < MINIMO_DIGITOS || digitos.length > MAXIMO_DIGITOS) {
    throw new Error(
      `Un teléfono tiene entre ${MINIMO_DIGITOS} y ${MAXIMO_DIGITOS} dígitos (E.164); ` +
        `este tiene ${digitos.length}.`,
    );
  }

  const celular = CELULAR_ARGENTINO.exec(digitos);
  // México arrastra el mismo problema con un `1` después del 52 (D12 lo
  // nombra), pero su regla no es la argentina y no hay un tenant mexicano
  // contra el que verificarla. Hasta que lo haya, esos números pasan enteros.
  return celular === null ? digitos : `54${celular[1]}`;
}
