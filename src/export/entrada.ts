import type { Fecha } from '../domain/time';

/**
 * Los argumentos del export y dónde cae el archivo cuando no se dice.
 *
 * Mismo reparto que el simulador: lo que se puede probar vive acá y `cli.ts` es
 * cableado. Son dos opciones y nada más —`--barberia`, para cuando hay más de
 * una, y `--salida`—, y la segunda existe porque el archivo lleva nombres y
 * teléfonos de personas: quien lo corre tiene que poder elegir dónde lo deja, y
 * la carpeta no puede estar escrita en el código.
 */

export interface OpcionesDelExport {
  /** `null` = la única que haya; con más de una, `elegirBarberia` pide el id. */
  barberiaId: string | null;
  /** `null` = `carpetaPorOmision`. */
  salida: string | null;
}

export type LecturaDeArgumentos =
  { ok: true; opciones: OpcionesDelExport } | { ok: false; error: string };

/** La carpeta donde cae el export por omisión, relativa a la raíz del proyecto. */
export const CARPETA_BASE = 'export';

export function interpretarArgumentos(argv: string[]): LecturaDeArgumentos {
  let barberiaId: string | null = null;
  let salida: string | null = null;

  for (let i = 0; i < argv.length; i += 1) {
    const opcion = argv[i];

    if (opcion === '--barberia' || opcion === '-b') {
      const valor = valorDe(argv, i);
      if (valor === null) return { ok: false, error: faltaElValor(opcion) };
      barberiaId = valor;
      i += 1;
      continue;
    }

    if (opcion === '--salida' || opcion === '-s') {
      const valor = valorDe(argv, i);
      if (valor === null) return { ok: false, error: faltaElValor(opcion) };
      salida = valor;
      i += 1;
      continue;
    }

    return {
      ok: false,
      error:
        `No entiendo el argumento \`${opcion}\`. Las opciones son ` +
        '`--barberia <id>` (de cuál son los datos) y `--salida <carpeta>` ' +
        '(dónde dejar los archivos).',
    };
  }

  return { ok: true, opciones: { barberiaId, salida } };
}

/**
 * `export/<fecha>-<local>`. Lleva la fecha para no pisar el export de ayer
 * —cada uno es una foto de ese día— y el nombre del local para que dos
 * barberías no se mezclen en la misma carpeta.
 */
export function carpetaPorOmision(nombreDelLocal: string, fecha: Fecha): string {
  return `${CARPETA_BASE}/${fecha}-${aSlug(nombreDelLocal)}`;
}

/**
 * Un nombre de carpeta a partir del nombre del local: sin acentos, sin
 * apóstrofos y sin nada que a un sistema de archivos le moleste.
 */
function aSlug(nombre: string): string {
  const limpio = nombre
    .normalize('NFD')
    // Las marcas diacríticas que NFD dejó separadas de su letra.
    .replaceAll(/[̀-ͯ]/gu, '')
    .toLowerCase()
    // El apóstrofo se borra en vez de volverse guion: *Suncho's* es `sunchos`
    // y no `suncho-s`, que es lo que cualquiera escribiría.
    .replaceAll(/['’]/gu, '')
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-+|-+$/gu, '');

  // Un nombre escrito entero en otro alfabeto, o solo con símbolos, no puede
  // dejar la carpeta llamada `2026-11-05-`.
  return limpio === '' ? 'barberia' : limpio;
}

function valorDe(argv: string[], i: number): string | null {
  const valor = argv[i + 1];

  // Un valor que arranca con guion es la opción siguiente: lo que falta es el
  // valor de esta.
  return valor === undefined || valor.startsWith('-') ? null : valor;
}

function faltaElValor(opcion: string): string {
  return `A \`${opcion}\` le falta el valor.`;
}
