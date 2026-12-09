// Este archivo es un punto de entrada, como `simulador/cli.ts` y
// `export/cli.ts`, y tampoco importa `src/config/env.ts`: el juez no necesita
// la base, ni Redis, ni el token de la Graph API. La línea de dotenv va primero
// por lo mismo que allá —sin ella el `.env` se cargaría de rebote por el primer
// módulo que alguien importe—.
import 'dotenv/config';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { crearClienteDelSdk } from '../agent/claude.client';
import { leerEnvClaude } from '../config/env.claude';
import { contandoTokens, type UsoDeTokens } from './correr';
import {
  comoLineaBase,
  contarVeredictos,
  crearJuezDeClaude,
  crearJuezManiqui,
  juzgarElCorpus,
  leerLineaBase,
  TIMEOUT_DEL_JUEZ_MILISEGUNDOS,
  type Fidelidad,
  type LecturaDeLaLineaBase,
  type PuertosDelJuez,
  type PuntajesPromediados,
  type RegistroDelJuez,
} from './juez';
import { interpretarArgumentos, RUTA_DE_LA_LINEA_BASE, type OpcionesDelJuez } from './juez.entrada';
import {
  codigoDeSalida,
  encabezado,
  formatearReporteDelJuez,
  lineaDeProgreso,
} from './juez.reporte';
import { SITUACIONES, type SituacionMedida } from './situaciones';

/**
 * `npm run juez`: el corpus de la spec 007 juzgado (R5, RF-6.3 y RF-6.5).
 *
 * Este archivo es **cableado**, como `lote.ts` y `export/cli.ts`: lee los
 * argumentos, arma el juez, corre el corpus, imprime y sale con el código que
 * corresponde. Lo que se puede probar vive al lado y tiene tests —`juez.ts` (el
 * prompt, el parseo, la aritmética, la corrida), `juez.entrada.ts` (los
 * argumentos) y `juez.reporte.ts` (la salida humana y los tres códigos)—.
 *
 * **Por omisión corre con el maniquí y no gasta un token** (DT-8). Prueba la
 * plomería entera —el corpus se arma, el molde se deriva, el prompt sale, el
 * veredicto se parsea, el reporte cierra— y no mide nada, que es justo lo que
 * tiene que hacer una corrida gratis. Para medir hay que escribir `--claude`, y
 * ahí el encabezado avisa antes de la primera llamada (RNF-5).
 *
 * **Tres códigos de salida y no dos** (DT-9): `0` pasó, `1` falló, `2` no se
 * pudo medir. Es lo que le permite a un script distinguir *"el agente inventó
 * un precio"* de *"la API no contestó"*.
 */

/**
 * La fidelidad de los moldes, hasta que exista el guardia de R16.
 *
 * No es una trampa y no se esconde: los moldes de hoy son correctos **por
 * construcción** —los escribió `compose.ts` a partir de los mismos hechos, que
 * es el argumento de DT-6— así que lo único que este puerto podría reprobar es
 * el lado del modelo, que todavía no existe. El día que R16 exista, se cambia
 * esta línea y nada más.
 */
const EL_MOLDE_ES_CORRECTO_POR_CONSTRUCCION = (): Fidelidad => ({
  veredicto: 'ok',
  sinRespaldo: [],
});

async function main(): Promise<void> {
  const leido = interpretarArgumentos(process.argv.slice(2));
  if (!leido.ok) return noSePudoMedir(leido.error);

  const opciones = leido.opciones;

  const situaciones = filtrar(SITUACIONES, opciones);
  if (situaciones.length === 0) {
    return noSePudoMedir(
      'Ningún caso para correr: revisá `--situacion` y `--caso`. ' +
        `El corpus tiene ${SITUACIONES.length} situaciones: ` +
        `${SITUACIONES.map((situacion) => situacion.id).join(', ')}.`,
    );
  }

  // La línea base se lee **antes** de gastar: si falta, la corrida no va a
  // poder comparar, y enterarse después de pagar los tokens es tarde.
  let contra: PuntajesPromediados | null = null;
  if (opciones.comparar) {
    const linea = await leerLaLineaBase();
    if (!linea.ok) return noSePudoMedir(linea.motivo);
    contra = contarVeredictos(linea.registros).porLado.molde;
  }

  const armado = opciones.claude ? elJuezDeVerdad() : elManiqui();
  if (armado === null) return;
  const { puertos, tokens } = armado;

  const humano = !opciones.json;
  if (humano) {
    console.log(
      encabezado({
        casos: situaciones.length,
        modeloQueRedacto: null,
        modeloQueJuzgo: puertos.modeloQueJuzgo,
      }),
    );
    console.log('');
  }

  const registros = await juzgarElCorpus(situaciones, {
    ...puertos,
    fidelidadDe: EL_MOLDE_ES_CORRECTO_POR_CONSTRUCCION,
    // En modo `--json` no se escribe nada más en `stdout`: ahí la salida la
    // lee un script, y una línea de progreso en el medio la rompe.
    avisar: humano
      ? (registro, hechos, total) => console.log(lineaDeProgreso(registro, hechos, total))
      : undefined,
  });

  if (humano) {
    console.log('');
    console.log(
      formatearReporteDelJuez(registros, contra, {
        tokens: tokens(),
        modelo: puertos.modeloQueJuzgo,
      }),
    );
  } else {
    for (const registro of registros) console.log(JSON.stringify(registro));
  }

  if (opciones.guardar !== null) await guardar(opciones.guardar, registros, humano);

  process.exitCode = codigoDeSalida(contarVeredictos(registros), contra);
}

function filtrar(
  situaciones: readonly SituacionMedida[],
  opciones: OpcionesDelJuez,
): SituacionMedida[] {
  return situaciones.filter((situacion) => {
    if (opciones.situacion !== null && situacion.id !== opciones.situacion) return false;

    // Hoy cada situación da un caso, el del molde. Cuando entre la redacción
    // del modelo (R18 a R21) va a dar dos, y este filtro va a tener que mirar
    // el caso y no la situación.
    return opciones.caso === null || opciones.caso === `${situacion.id}-molde`;
  });
}

/** El juez armado, con el contador de lo que gastó colgado al lado. */
interface ElJuezArmado {
  puertos: PuertosDelJuez;
  tokens: () => UsoDeTokens;
}

const SIN_GASTO: UsoDeTokens = { entrada: 0, salida: 0, cacheEscrito: 0, cacheLeido: 0 };

function elManiqui(): ElJuezArmado {
  return {
    puertos: { juez: crearJuezManiqui(), modeloQueJuzgo: null },
    tokens: () => ({ ...SIN_GASTO }),
  };
}

/**
 * El juez de verdad. Devuelve `null` cuando no se puede armar, y en ese caso ya
 * dejó escrito qué falta: una clave que no está es `2` y no `1`.
 */
function elJuezDeVerdad(): ElJuezArmado | null {
  let modelo: string;
  let apiKey: string;

  try {
    const env = leerEnvClaude();
    apiKey = env.apiKey;
    modelo = env.modeloJuez;
  } catch (error) {
    noSePudoMedir(error instanceof Error ? error.message : String(error));

    return null;
  }

  // El puerto del SDK va envuelto para sumar lo que gastó cada llamada, igual
  // que en el lote (`contandoTokens`, `correr.ts`) y por el mismo motivo:
  // `claude.client.ts` descarta `usage` porque no tiene dónde ponerlo. Acá el
  // número no es de regalo —es RNF-6 y es lo que confirma o desmiente D12—.
  const medido = contandoTokens(
    crearClienteDelSdk({ apiKey, timeoutMs: TIMEOUT_DEL_JUEZ_MILISEGUNDOS }),
  );

  return {
    puertos: {
      juez: crearJuezDeClaude({ mensajes: medido.mensajes, modelo }),
      modeloQueJuzgo: modelo,
    },
    tokens: medido.total,
  };
}

async function leerLaLineaBase(): Promise<LecturaDeLaLineaBase> {
  const ruta = resolve(RUTA_DE_LA_LINEA_BASE);

  let crudo: string;
  try {
    crudo = await readFile(ruta, 'utf8');
  } catch {
    return {
      ok: false,
      motivo:
        `No hay línea base en ${RUTA_DE_LA_LINEA_BASE}, así que no hay con qué comparar. ` +
        'Se arma con `npm run juez -- --linea-base --claude` (R6).',
    };
  }

  return leerLineaBase(crudo);
}

async function guardar(
  ruta: string,
  registros: readonly RegistroDelJuez[],
  humano: boolean,
): Promise<void> {
  const destino = resolve(ruta);
  await writeFile(destino, comoLineaBase(registros), 'utf8');

  // En `--json` esto iría a `stdout` y ensuciaría el stream que lee el script.
  if (humano) console.log(`\nLínea base en ${destino}`);
}

/** El `2` de DT-9: no se pudo medir, que no es lo mismo que haber medido mal. */
function noSePudoMedir(mensaje: string): void {
  console.error(mensaje);
  process.exitCode = 2;
}

void main();
