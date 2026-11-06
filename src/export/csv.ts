import { Prisma } from '@prisma/client';

/**
 * El idioma del archivo que se abre en una planilla (RNF-7, principio 6).
 *
 * Todo acá es puro: se arma texto, no se escribe nada. Y nada de esto es
 * cuestión de gusto. El *Hecho cuando* de T49 es que el archivo **abra bien en
 * una planilla**, y la máquina que lo abre está en `es-AR` —se leyó su
 * configuración regional antes de elegir: `sList = ';'`, `sDecimal = ','`—, así
 * que las tres decisiones son las que esa planilla necesita:
 *
 * 1. **Separador `;`.** Con coma, Excel en esta configuración mete toda la fila
 *    en una sola columna. De paso, una coma en el nombre de un cliente deja de
 *    poder partir la fila.
 * 2. **BOM UTF-8.** Sin él, Excel abre el archivo como ANSI y *"Perfilado y
 *    arreglo de barba"* sale roto. No da error: sale mal y listo.
 * 3. **Coma decimal.** `17000.00` se lee como texto o como 1700000, y la suma de
 *    una columna de precios deja de dar.
 *
 * El costo está asumido y escrito en la tarea: para leer esto con otra
 * herramienta hay que decirle el dialecto —`sep=';', decimal=','`—. Las fechas,
 * en cambio, van en ISO (`YYYY-MM-DD`), que esta planilla reconoce igual y
 * cualquier otra cosa también.
 */

export const SEPARADOR = ';';
export const BOM = '﻿';

/** RFC 4180. Excel lee las dos, pero esto se abre en Windows. */
const FIN_DE_LINEA = '\r\n';

/**
 * Lo que una planilla evalúa si lo encuentra al principio de la celda. Un
 * cliente que se llama `=HYPERLINK("http://...")` no es un caso teórico: el
 * nombre lo escribe él (RF-1.2).
 */
const ARRANQUES_DE_FORMULA = ['=', '+', '-', '@', '\t', '\r'];

const NECESITAN_COMILLAS = [SEPARADOR, '"', '\n', '\r'];

/**
 * Una celda con texto que **escribió una persona**: el nombre del cliente
 * (RF-1.2) o el del tercero (RF-3.7).
 *
 * Además de escapar, desactiva la fórmula con un apóstrofo, que es lo que hace
 * que la planilla muestre la celda como texto.
 */
export function celdaDeTexto(valor: string | null | undefined): string {
  if (valor === null || valor === undefined || valor === '') return '';

  const sinFormula = ARRANQUES_DE_FORMULA.includes(valor.slice(0, 1)) ? `'${valor}` : valor;

  return entrecomillar(sinFormula);
}

/**
 * Una celda que generamos nosotros: una fecha, un estado, un teléfono, un
 * número.
 *
 * **No** lleva el apóstrofo, y eso es a propósito: aplicárselo a todo
 * convertiría un monto negativo en texto y dejaría de sumar en la planilla. La
 * defensa contra fórmulas es para el texto que escribe otro.
 */
export function celdaDeDato(valor: string | null | undefined): string {
  if (valor === null || valor === undefined) return '';

  return entrecomillar(valor);
}

/**
 * Un importe, con coma decimal y siempre dos decimales. Sin dato queda la celda
 * vacía y no un cero: no es lo mismo no haber cobrado penalidad que haber
 * cobrado cero.
 *
 * Pasa por `Prisma.Decimal` y no por `Number` porque es lo que devuelve la base
 * para `Decimal(12, 2)`, y redondear plata en punto flotante es la clase de
 * error que aparece recién con el total del mes.
 */
export function numeroParaPlanilla(
  valor: Prisma.Decimal | number | string | null | undefined,
): string {
  if (valor === null || valor === undefined) return '';

  return new Prisma.Decimal(valor).toFixed(2).replace('.', ',');
}

/** El archivo entero: el BOM, el encabezado y las filas ya escapadas. */
export function armarCsv(encabezado: string[], filas: string[][]): string {
  const lineas = [encabezado, ...filas].map((fila) => fila.join(SEPARADOR));

  // Cada línea termina con su fin de línea, la última incluida: un archivo que
  // no termina en salto deja herramientas que no leen la última fila.
  return BOM + lineas.map((linea) => `${linea}${FIN_DE_LINEA}`).join('');
}

function entrecomillar(valor: string): string {
  const hayQue = NECESITAN_COMILLAS.some((caracter) => valor.includes(caracter));

  return hayQue ? `"${valor.replaceAll('"', '""')}"` : valor;
}
