import { aLocal } from '../domain/time';
import { contar, type ResultadoDeUnCaso, type ResultadoDelLote } from './correr';

/**
 * El reporte del lote (T51), en la convención visual de `simulador/salida.ts`:
 * texto plano, sin colores, con `·` para cada renglón de detalle.
 *
 * Está pensado para **iterar, no para mirar**. El porcentaje solo no dice nada;
 * lo que sirve es, de cada caso fallado, el mensaje tal como lo escribió el
 * cliente, qué se esperaba y qué eligió el modelo. Eso es lo que convierte
 * "dio 84 %" en "confunde preparar con buscar".
 *
 * Tres cosas se informan **aparte y nunca mezcladas con el porcentaje**: los
 * casos que no se pudieron medir —un 429 no es el modelo mapeando mal—, los
 * argumentos anotados —RF-6.7 habla de mapear a una acción— y la latencia, que
 * es de regalo: 38 muestras reales contra los 10 s de RNF-1.
 */

const SANGRIA = '  ';

/** Cuánto de la respuesta del modelo entra en el reporte. */
const LARGO_DE_LA_RESPUESTA = 220;

/** Lo que el proyecto ya tiene medido del modelo del piloto (T34). */
const PRECIO_POR_MILLON_DE_ENTRADA = 0.1;

export interface BarberiaDelReporte {
  nombre: string;
  zonaHoraria: string;
}

export function formatearReporte(
  resultado: ResultadoDelLote,
  barberia: BarberiaDelReporte,
): string {
  const conteo = contar(resultado);
  const local = aLocal(resultado.ahora, barberia.zonaHoraria);

  const partes = [
    'Lote de evaluación — RF-6.7',
    `${SANGRIA}${conteo.total} casos · ${barberia.nombre} · ${local.fecha} ${local.hora}` +
      ` · ${resultado.modelo === null ? 'el maniquí, que no mide nada' : resultado.modelo}`,
    '',
    `${SANGRIA}Mapeo correcto              ${linea(conteo.porcentajeGlobal, conteo.aciertos, conteo.medidos)}`,
    `${SANGRIA}Los que esperan función     ${linea(
      conteo.conFuncion.porcentaje,
      conteo.conFuncion.aciertos,
      conteo.conFuncion.medidos,
    )}`,
  ];

  const fallados = resultado.casos.filter((caso) => caso.veredicto === 'falla');
  if (fallados.length > 0) {
    partes.push('', `Los ${fallados.length} que fallaron`, ...fallados.map(detalleDelFallo));
  }

  const sinMedir = resultado.casos.filter((caso) => caso.veredicto === 'no_medido');
  if (sinMedir.length > 0) {
    partes.push(
      '',
      `No se midieron ${sinMedir.length}, y no cuentan como fallas del modelo`,
      ...sinMedir.map((caso) => `${SANGRIA}· ${caso.id}: ${caso.motivo ?? 'sin motivo'}`),
    );
  }

  if (conteo.argumentos.comparados > 0) {
    partes.push('', ...seccionDeArgumentos(resultado, conteo.argumentos));
  }

  partes.push('', ...seccionDeLaCorrida(resultado));

  return partes.join('\n');
}

function linea(porcentaje: number | null, parte: number, total: number): string {
  // Sin inventar un 0 %: que no se haya medido nada y que el modelo haya errado
  // todo son cosas distintas, y el reporte no las puede confundir.
  if (porcentaje === null) return 'sin medir';

  return `${conComa(porcentaje)} %   ${parte} de ${total}`;
}

function detalleDelFallo(caso: ResultadoDeUnCaso): string {
  const eligio =
    caso.elegida === null ? `se cortó: ${caso.motivo ?? ''}` : `eligió ${caso.elegida}`;
  const renglones = [
    `${SANGRIA}· ${caso.id}`,
    `${SANGRIA}${SANGRIA}"${caso.texto}"`,
    `${SANGRIA}${SANGRIA}esperaba ${caso.esperadas.join(' o ')} · ${eligio}`,
  ];

  // Lo que contestó, recortado: con un `ninguna_funcion` inesperado es la
  // única forma de saber si repreguntó bien o contestó de memoria.
  if (caso.respuesta !== null) {
    renglones.push(`${SANGRIA}${SANGRIA}contestó: "${recortar(caso.respuesta)}"`);
  }

  if (caso.nota !== null) renglones.push(`${SANGRIA}${SANGRIA}nota: ${caso.nota}`);

  return renglones.join('\n');
}

/** Para que un párrafo del modelo no tape la lista de fallos. */
function recortar(texto: string): string {
  const plano = texto.replace(/\s+/g, ' ').trim();

  return plano.length <= LARGO_DE_LA_RESPUESTA
    ? plano
    : `${plano.slice(0, LARGO_DE_LA_RESPUESTA)}…`;
}

function seccionDeArgumentos(
  resultado: ResultadoDelLote,
  conteo: { comparados: number; coinciden: number },
): string[] {
  const diferentes = resultado.casos.filter((caso) => caso.argumentos?.coinciden === false);

  return [
    `Argumentos anotados: ${conteo.coinciden} de ${conteo.comparados} coinciden` +
      ' (se informan aparte, no mueven el porcentaje)',
    ...diferentes.map(
      (caso) =>
        `${SANGRIA}· ${caso.id}: esperaba ${JSON.stringify(caso.argumentos?.esperados)}` +
        ` · llegó ${JSON.stringify(caso.argumentos?.recibidos)}`,
    ),
  ];
}

function seccionDeLaCorrida(resultado: ResultadoDelLote): string[] {
  const latencias = resultado.casos
    .map((caso) => caso.latenciaMs)
    .filter((valor): valor is number => valor !== null)
    .sort((a, b) => a - b);

  const { entrada, salida, cacheEscrito, cacheLeido } = resultado.tokens;
  const renglones: string[] = [];

  if (latencias.length > 0) {
    renglones.push(
      `Latencia: mediana ${enSegundos(mediana(latencias))}, máxima ` +
        `${enSegundos(latencias[latencias.length - 1])} · RNF-1 da 10 s para todo el ciclo`,
    );
  }

  renglones.push(
    `Tokens: ${conMiles(entrada)} de entrada, ${conMiles(salida)} de salida · ` +
      (cacheEscrito + cacheLeido === 0
        ? 'sin caché de prompt'
        : `caché: ${conMiles(cacheEscrito)} escritos, ${conMiles(cacheLeido)} leídos`),
    `${SANGRIA}la entrada, al precio medido en T34, son ` +
      `US$ ${((entrada / 1_000_000) * PRECIO_POR_MILLON_DE_ENTRADA).toFixed(4).replace('.', ',')}`,
  );

  return renglones;
}

function mediana(ordenados: number[]): number {
  const medio = Math.floor(ordenados.length / 2);

  return ordenados.length % 2 === 1
    ? ordenados[medio]
    : (ordenados[medio - 1] + ordenados[medio]) / 2;
}

function enSegundos(milisegundos: number): string {
  // Siempre con un decimal: "3 s" y "3,4 s" leídos uno debajo del otro se
  // comparan peor, y acá lo que se mira es si alguno se acerca a los 10.
  return `${(milisegundos / 1_000).toFixed(1).replace('.', ',')} s`;
}

/** Decimal con coma y siempre uno, como se escriben los números en español. */
function conComa(numero: number): string {
  return Number.isInteger(numero) ? String(numero) : numero.toFixed(1).replace('.', ',');
}

/** Miles con punto, a mano: no depende de que el Node de turno traiga ICU. */
function conMiles(numero: number): string {
  return String(numero).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}
