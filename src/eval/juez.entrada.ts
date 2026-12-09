/**
 * Los argumentos de `npm run juez` (R5, spec 007 §7 y DT-8).
 *
 * Mismo reparto que `export/entrada.ts` y `simulador/entrada.ts`: lo que se
 * puede probar vive acá y el `.cli.ts` es cableado.
 *
 * **El maniquí es el modo por omisión y los tokens se piden a mano.** Es el
 * precedente de `npm run simular`, donde `--claude` también es opt-in, y es lo
 * que hace cumplible RNF-5 —*"cada corrida que gasta tokens se avisa antes"*—
 * sin depender de que alguien se acuerde: para gastar hay que escribirlo.
 */

export interface OpcionesDelJuez {
  /** `false` = el maniquí, que no toca la red y no gasta un token. */
  claude: boolean;
  /** El registro de §2.2, uno por línea, a `stdout`. Para scripts. */
  json: boolean;
  /** Solo los casos de una situación, por su id. `null` = todas. */
  situacion: string | null;
  /** Un caso, para iterar sin pagar el corpus entero. `null` = todos. */
  caso: string | null;
  /** Dónde escribir el resultado como línea base. `null` = no se guarda. */
  guardar: string | null;
  /** Comparar contra la línea base guardada. Sin ella, la corrida no mide. */
  comparar: boolean;
}

export type LecturaDeArgumentos =
  { ok: true; opciones: OpcionesDelJuez } | { ok: false; error: string };

/**
 * Dónde cae la línea base cuando no se dice otra ruta.
 *
 * Va **dentro de la spec** y no en una carpeta de datos: es la medición que le
 * da denominador a RF-6.5, así que se lee al lado del documento que la pide y
 * se revisa en el mismo diff. No lleva nada que no esté ya en el repo —los
 * moldes del corpus están en `situaciones.ts`—, así que se commitea.
 */
export const RUTA_DE_LA_LINEA_BASE = 'sdd-agent/docs/specs/007-tono/linea-base.json';

const OPCIONES_QUE_HAY =
  'Las opciones son `--claude` (gasta tokens), `--linea-base`, `--comparar`, ' +
  '`--situacion <id>`, `--caso <id>`, `--json` y `--guardar <ruta>`.';

export function interpretarArgumentos(argv: string[]): LecturaDeArgumentos {
  let claude = false;
  let json = false;
  let lineaBase = false;
  let comparar = false;
  let situacion: string | null = null;
  let caso: string | null = null;
  let guardar: string | null = null;

  for (let i = 0; i < argv.length; i += 1) {
    const opcion = argv[i];

    if (opcion === '--claude') {
      claude = true;
      continue;
    }

    if (opcion === '--json') {
      json = true;
      continue;
    }

    if (opcion === '--linea-base') {
      lineaBase = true;
      continue;
    }

    if (opcion === '--comparar') {
      comparar = true;
      continue;
    }

    if (opcion === '--situacion' || opcion === '--caso' || opcion === '--guardar') {
      const valor = valorDe(argv, i);
      if (valor === null) return { ok: false, error: faltaElValor(opcion) };

      if (opcion === '--situacion') situacion = valor;
      else if (opcion === '--caso') caso = valor;
      else guardar = valor;

      i += 1;
      continue;
    }

    return {
      ok: false,
      error: `No entiendo el argumento \`${opcion}\`. ${OPCIONES_QUE_HAY}`,
    };
  }

  // Una escribe la línea base y la otra la lee. Juntas, la corrida se
  // compararía contra el archivo que ella misma acaba de pisar: el resultado
  // siempre empataría y la comparación no diría nada.
  if (lineaBase && comparar) {
    return {
      ok: false,
      error:
        '`--linea-base` escribe la línea base y `--comparar` la lee: no van juntas. ' +
        'Primero se guarda, después se compara.',
    };
  }

  return {
    ok: true,
    opciones: {
      claude,
      json,
      situacion,
      caso,
      // `--linea-base` es `--guardar` con la ruta de siempre; una ruta
      // explícita le gana, que es lo que permite guardar una prueba sin pisar
      // la medición buena.
      guardar: guardar ?? (lineaBase ? RUTA_DE_LA_LINEA_BASE : null),
      comparar,
    },
  };
}

function valorDe(argv: string[], i: number): string | null {
  const valor = argv[i + 1];

  // Un valor que arranca con guion es la opción siguiente: lo que falta es el
  // valor de esta. Mismo criterio que `export/entrada.ts`.
  return valor === undefined || valor.startsWith('-') ? null : valor;
}

function faltaElValor(opcion: string): string {
  return `A \`${opcion}\` le falta el valor.`;
}
