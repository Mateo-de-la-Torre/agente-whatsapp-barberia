export const OPCION_DEL_CALENDARIO_DE_PRUEBA = '--calendario-de-prueba';
export const DIAS_POR_OMISION = 15;

export interface OpcionesDeVerificacion {
  calendarId: string;
}

export interface OpcionesDeEspionaje {
  calendarId: string;
  dias: number;
}

export type Lectura<T> = { ok: true; opciones: T } | { ok: false; error: string };

export function interpretarArgumentosDeVerificacion(
  argv: string[],
): Lectura<OpcionesDeVerificacion> {
  let calendarId: string | null = null;

  for (let i = 0; i < argv.length; i += 1) {
    const opcion = argv[i];

    if (opcion === OPCION_DEL_CALENDARIO_DE_PRUEBA) {
      const valor = valorDe(argv, i);
      if (valor === null) return { ok: false, error: faltaElValor(opcion) };
      calendarId = valor;
      i += 1;
      continue;
    }

    return { ok: false, error: `No entiendo el argumento \`${opcion}\`. ${elUso()}` };
  }

  if (calendarId === null) return { ok: false, error: elUso() };

  return { ok: true, opciones: { calendarId } };
}

export function interpretarArgumentosDeEspionaje(argv: string[]): Lectura<OpcionesDeEspionaje> {
  let calendarId: string | null = null;
  let dias: number = DIAS_POR_OMISION;

  for (let i = 0; i < argv.length; i += 1) {
    const opcion = argv[i];

    if (opcion === '--calendario' || opcion === '-c') {
      const valor = valorDe(argv, i);
      if (valor === null) return { ok: false, error: faltaElValor(opcion) };
      calendarId = valor;
      i += 1;
      continue;
    }

    if (opcion === '--dias' || opcion === '-d') {
      const valor = valorDe(argv, i);
      if (valor === null) return { ok: false, error: faltaElValor(opcion) };
      if (!/^[1-9][0-9]*$/.test(valor)) {
        return {
          ok: false,
          error: `A \`${opcion}\` le va un número entero de días mayor que cero, no \`${valor}\`.`,
        };
      }
      dias = Number(valor);
      i += 1;
      continue;
    }

    return {
      ok: false,
      error:
        `No entiendo el argumento \`${opcion}\`. Las opciones son ` +
        '`--calendario <id>` (cuál mirar, obligatorio) y `--dias <n>` ' +
        `(cuántos días hacia adelante, por omisión ${DIAS_POR_OMISION}).`,
    };
  }

  if (calendarId === null) {
    return {
      ok: false,
      error: 'Falta `--calendario <id>`: hay que decir cuál mirar. Este comando solo lee.',
    };
  }

  return { ok: true, opciones: { calendarId, dias } };
}

function elUso(): string {
  return (
    `Hay que pasar \`${OPCION_DEL_CALENDARIO_DE_PRUEBA} <id>\`, con el nombre completo. ` +
    'Este comando **crea y borra eventos**, así que el calendario se nombra a propósito ' +
    'y nunca por omisión: no se corre contra el calendario de una barbería de verdad.'
  );
}

function valorDe(argv: string[], i: number): string | null {
  const valor = argv[i + 1];

  return valor === undefined || valor.startsWith('-') ? null : valor;
}

function faltaElValor(opcion: string): string {
  return `A \`${opcion}\` le falta el valor.`;
}
