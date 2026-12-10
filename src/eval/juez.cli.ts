// Este archivo es un punto de entrada, como `simulador/cli.ts` y
// `export/cli.ts`, y tampoco importa `src/config/env.ts`: el juez no necesita
// la base, ni Redis, ni el token de la Graph API. La línea de dotenv va primero
// por lo mismo que allá —sin ella el `.env` se cargaría de rebote por el primer
// módulo que alguien importe—.
import 'dotenv/config';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { crearClienteDelSdk, REINTENTOS_DE_LA_REDACCION } from '../agent/claude.client';
import { fidelidad } from '../messages/fidelidad';
import { leerEnvClaude } from '../config/env.claude';
import { contandoTokens } from './correr';
import {
  comoLineaBase,
  contarVeredictos,
  crearJuezDeClaude,
  cuantosCasos,
  crearJuezManiqui,
  juzgarElCorpus,
  type RedaccionDelCorpus,
  leerLineaBase,
  lineaBaseComparable,
  TIMEOUT_DEL_JUEZ_MILISEGUNDOS,
  type LecturaDeLaLineaBase,
  type PuertosDelJuez,
  type RegistroDelJuez,
} from './juez';
import { interpretarArgumentos, RUTA_DE_LA_LINEA_BASE, type OpcionesDelJuez } from './juez.entrada';
import { crearRedaccionDelCorpus } from './redaccion-del-corpus';
import {
  codigoDeSalida,
  encabezado,
  formatearReporteDelJuez,
  lineaDeProgreso,
  type GastoDeLaCorrida,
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
  // poder comparar, y enterarse después de pagar los tokens es tarde. El
  // promedio, en cambio, se saca **después** (R23): tiene que salir de los
  // casos que la corrida midió, y cuáles fueron se sabe al terminar.
  let laLineaBase: readonly RegistroDelJuez[] | null = null;
  if (opciones.comparar) {
    const linea = await leerLaLineaBase();
    if (!linea.ok) return noSePudoMedir(linea.motivo);
    laLineaBase = linea.registros;
  }

  const armado = opciones.claude ? elJuezDeVerdad() : elManiqui();
  if (armado === null) return;
  const { puertos, redactar, modeloQueRedacto, gasto } = armado;

  const humano = !opciones.json;
  if (humano) {
    console.log(
      encabezado({
        casos: cuantosCasos(situaciones, { conRedaccion: true }),
        modeloQueRedacto,
        modeloQueJuzgo: puertos.modeloQueJuzgo,
      }),
    );
    console.log('');
  }

  const registros = await juzgarElCorpus(situaciones, {
    ...puertos,
    // El guardia de verdad desde R17. Hasta R16 este puerto aprobaba todo
    // —los moldes son correctos por construcción, DT-6— y ese cero de fallas
    // era tautológico. Ahora la columna de fidelidad del reporte es un dato: la
    // tasa de falsos positivos está medida en
    // `tests/messages/fidelidad.falsos-positivos.test.ts`.
    fidelidadDe: fidelidad,
    // La segunda vuelta (R23): con el maniquí devuelve el molde y con
    // `--claude` le pide el borrador al modelo que redacta en producción.
    redactar,
    modeloQueRedacto,
    // En modo `--json` no se escribe nada más en `stdout`: ahí la salida la
    // lee un script, y una línea de progreso en el medio la rompe.
    avisar: humano
      ? (registro, hechos, total) => console.log(lineaDeProgreso(registro, hechos, total))
      : undefined,
  });

  const conteo = contarVeredictos(registros);
  const contra =
    laLineaBase === null
      ? null
      : lineaBaseComparable(laLineaBase, situaciones, {
          // El promedio del archivo sigue al lado que se mide: si la corrida
          // dejó borradores puntuados, se promedian los moldes de **esas**
          // situaciones. Contra qué compara la **puerta** ya no lo decide esto,
          // sino `laVara` (R26): el archivo quedó como contexto impreso.
          conRedaccion: conteo.porLado.modelo.conPuntaje > 0,
        });

  if (humano) {
    console.log('');
    console.log(formatearReporteDelJuez(registros, contra, gasto()));
  } else {
    for (const registro of registros) console.log(JSON.stringify(registro));
  }

  if (opciones.guardar !== null) await guardar(opciones.guardar, registros, humano);

  process.exitCode = codigoDeSalida(conteo, contra);
}

function filtrar(
  situaciones: readonly SituacionMedida[],
  opciones: OpcionesDelJuez,
): SituacionMedida[] {
  return situaciones.filter((situacion) => {
    if (opciones.situacion !== null && situacion.id !== opciones.situacion) return false;

    // Cada situación puede dar dos casos —el molde y el borrador del modelo
    // (R23)—, así que `--caso` acepta los dos nombres y también el id pelado,
    // que es la forma corta de pedir *"los dos casos de esta situación"*.
    if (opciones.caso === null) return true;

    return [situacion.id, `${situacion.id}-molde`, `${situacion.id}-modelo`].includes(
      opciones.caso,
    );
  });
}

/**
 * El juez armado, con el redactor y el contador de lo que gastaron los dos.
 *
 * **Dos modelos y dos papeles**: `modelo` redacta lo que el cliente leería y
 * `modeloJuez` lo puntúa, y R1 ya exige que sean distintos. Los tokens se suman
 * porque la corrida paga las dos cosas (RNF-6).
 */
interface ElJuezArmado {
  puertos: PuertosDelJuez;
  /** La segunda vuelta. Con el maniquí devuelve el molde y no gasta nada. */
  redactar: RedaccionDelCorpus;
  modeloQueRedacto: string | null;
  /** Un renglón por modelo: la corrida paga dos y a precios distintos (R24). */
  gasto: () => GastoDeLaCorrida;
}

function elManiqui(): ElJuezArmado {
  return {
    puertos: { juez: crearJuezManiqui(), modeloQueJuzgo: null },
    // **El maniquí devuelve el molde tal cual.** No inventa un borrador: lo
    // único que la corrida gratis prueba es la plomería —que los dos casos por
    // situación salgan, que el guardia corra, que el reporte muestre los dos
    // lados—, y un texto inventado acá se leería como una medición.
    redactar: async (_situacion, molde) => molde.texto,
    modeloQueRedacto: null,
    // Vacío y no un cero: con el maniquí no hay sección de costo, porque un
    // `US$ 0,0000` se lee como una medición y acá no se midió nada.
    gasto: () => [],
  };
}

/**
 * El juez de verdad. Devuelve `null` cuando no se puede armar, y en ese caso ya
 * dejó escrito qué falta: una clave que no está es `2` y no `1`.
 */
function elJuezDeVerdad(): ElJuezArmado | null {
  let modelo: string;
  let modeloJuez: string;
  let apiKey: string;

  try {
    const env = leerEnvClaude();
    apiKey = env.apiKey;
    modelo = env.modelo;
    modeloJuez = env.modeloJuez;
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

  // **El redactor va por su propio cliente**, con su propio contador: son dos
  // modelos distintos y la corrida paga los dos.
  //
  // **Y con el tiempo del juez, no con el presupuesto de producción** (R18). Lo
  // que el corpus mide es el prompt, no el reloj: un borrador que no llega a
  // los 3 segundos quedaría como *no medido* y bajaría la muestra por una
  // latencia que R24 mide aparte y con su propio instrumento.
  const medidoDeLaRedaccion = contandoTokens(
    crearClienteDelSdk({
      apiKey,
      timeoutMs: TIMEOUT_DEL_JUEZ_MILISEGUNDOS,
      reintentos: REINTENTOS_DE_LA_REDACCION,
    }),
  );

  return {
    puertos: {
      juez: crearJuezDeClaude({ mensajes: medido.mensajes, modelo: modeloJuez }),
      modeloQueJuzgo: modeloJuez,
    },
    redactar: crearRedaccionDelCorpus({ mensajes: medidoDeLaRedaccion.mensajes, modelo }),
    modeloQueRedacto: modelo,
    // Separados y no sumados: son dos modelos y dos precios. Sumarlos y
    // cobrarlos al del juez es lo que hizo la corrida de R23, y el número que
    // imprimió estaba mal.
    gasto: () => [
      { rol: 'redacción', modelo, tokens: medidoDeLaRedaccion.total() },
      { rol: 'juez', modelo: modeloJuez, tokens: medido.total() },
    ],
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
