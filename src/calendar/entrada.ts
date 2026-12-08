export const OPCION_DEL_CALENDARIO_DE_PRUEBA = '--calendario-de-prueba';
export const DIAS_POR_OMISION = 15;

export interface OpcionesDeVerificacion {
  calendarId: string;
}

export interface OpcionesDeEspionaje {
  calendarId: string;
  dias: number;
}

/**
 * Lo que se le carga a una barbería: el calendario donde el agente **escribe**
 * y la lista de los que **lee**.
 *
 * Las dos son opcionales y solo se escribe lo que se nombró: el que viene a
 * cargar la lista de lectura no quiere perder el de escritura de paso. Que no
 * venga ninguna es un error y no un no-op, porque el comando escribe en la
 * base: si no hay nada que cargar, lo que hay es un argumento mal escrito.
 */
export interface OpcionesDeIds {
  /** `null` = la única barbería que haya; con más de una hay que nombrarla. */
  barberiaId: string | null;
  escritura?: string;
  lectura?: string[];
}

/**
 * Un id de calendario de Google es una dirección: la de un calendario
 * secundario (`...@group.calendar.google.com`) o la cuenta que lo tiene. No se
 * valida más que eso —quién puede escribir en él lo dice Google y lo prueba
 * `npm run calendario:verificar`—, pero alcanza para atajar lo que se pega por
 * error: el nombre del calendario, o la URL de la pantalla donde se copió.
 */
const FORMATO_DE_CALENDARIO = /^[^\s,]+@[^\s,]+$/;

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

export function interpretarArgumentosDeIds(argv: string[]): Lectura<OpcionesDeIds> {
  let barberiaId: string | null = null;
  let escritura: string | undefined;
  const lectura: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const opcion = argv[i];

    if (opcion === '--barberia' || opcion === '-b') {
      const valor = valorDe(argv, i);
      if (valor === null) return { ok: false, error: faltaElValor(opcion) };
      barberiaId = valor;
      i += 1;
      continue;
    }

    if (opcion === '--escritura' || opcion === '-e') {
      const valor = valorDe(argv, i);
      if (valor === null) return { ok: false, error: faltaElValor(opcion) };
      if (!FORMATO_DE_CALENDARIO.test(valor)) return { ok: false, error: noEsUnCalendario(valor) };
      escritura = valor;
      i += 1;
      continue;
    }

    if (opcion === '--lectura' || opcion === '-l') {
      const valor = valorDe(argv, i);
      if (valor === null) return { ok: false, error: faltaElValor(opcion) };

      const sueltos = valor
        .split(',')
        .map((uno) => uno.trim())
        .filter((uno) => uno !== '');

      if (sueltos.length === 0) {
        return {
          ok: false,
          error: `A \`${opcion}\` le va al menos un id de calendario, separados por comas.`,
        };
      }

      for (const uno of sueltos) {
        if (!FORMATO_DE_CALENDARIO.test(uno)) return { ok: false, error: noEsUnCalendario(uno) };
        if (!lectura.includes(uno)) lectura.push(uno);
      }

      i += 1;
      continue;
    }

    return { ok: false, error: `No entiendo el argumento \`${opcion}\`. ${elUsoDeLosIds()}` };
  }

  if (escritura === undefined && lectura.length === 0) {
    return { ok: false, error: `No hay nada que cargar. ${elUsoDeLosIds()}` };
  }

  return {
    ok: true,
    opciones: {
      barberiaId,
      ...(escritura === undefined ? {} : { escritura }),
      ...(lectura.length === 0 ? {} : { lectura }),
    },
  };
}

function elUsoDeLosIds(): string {
  return (
    'Las opciones son `--escritura <id>` (el calendario donde el agente escribe los turnos), ' +
    '`--lectura <id,id>` (los que lee para saber qué está ocupado, y se puede repetir) y ' +
    '`--barberia <id>` (hace falta solo si hay más de una). Se escribe solo lo que se nombra.'
  );
}

function noEsUnCalendario(valor: string): string {
  return (
    `\`${valor}\` no parece un id de calendario de Google. Va la dirección completa, ` +
    'como `algo@group.calendar.google.com` o la cuenta que lo tiene.'
  );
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
