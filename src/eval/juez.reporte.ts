import {
  contarVeredictos,
  type ConteoDeFidelidad,
  type ConteoDelJuez,
  type PuntajesPromediados,
  type RegistroDelJuez,
} from './juez';

/**
 * La salida humana del juez y los tres códigos de salida (R5, spec 007 §7).
 *
 * Misma convención visual que `reporte.ts` y `simulador/salida.ts`: texto
 * plano, sin colores, `·` para cada renglón de detalle. Y el mismo propósito:
 * está pensado **para iterar, no para mirar**. El promedio solo no dice nada;
 * lo que sirve es, de cada caso fallado, el texto tal como lo leería el cliente
 * y el porqué que escribió el juez.
 *
 * **La fidelidad se informa en casos y nunca en promedio.** Es la misma regla
 * que la aritmética de R4, pero acá se puede violar sin tocar ni una cuenta:
 * alcanza con imprimirla como *"4,2 de 5"* al lado de los otros dos, y el
 * criterio que era una puerta pasa a ser un sumando. Por eso el renglón dice al
 * lado qué es.
 *
 * **Tres códigos de salida y no dos** (DT-9). Un script que no distingue *"la
 * API no contestó"* de *"el agente inventó un precio"* o bloquea por flakiness
 * o deja pasar una falla de fidelidad. Esto se aparta de la convención de la
 * casa —los otros cuatro CLI usan `1` también para los argumentos mal
 * escritos— y el motivo es ese: acá el `1` tiene que significar una sola cosa.
 */

const SANGRIA = '  ';

/** Cuánto del texto juzgado entra en el detalle de un fallo. */
const LARGO_DEL_TEXTO = 160;

/** Cuánto de un motivo entra en una línea de progreso. */
const LARGO_DEL_MOTIVO = 48;

/** El ancho de la columna del id del caso: el más largo del corpus de hoy. */
const ANCHO_DEL_CASO = 24;

export type CodigoDeSalida = 0 | 1 | 2;

export interface ModelosDeLaCorrida {
  casos: number;
  /** `null` cuando el texto lo escribió el molde, que es todo lo de hoy. */
  modeloQueRedacto: string | null;
  /** `null` con el maniquí. */
  modeloQueJuzgo: string | null;
}

/**
 * Lo que se imprime **antes** de correr.
 *
 * Con un juez de verdad dice que gasta tokens, y lo dice antes de la primera
 * llamada: es RNF-5 en el único lugar donde se puede cumplir. Con el maniquí no
 * promete ningún gasto, porque no hay ninguno.
 */
export function encabezado(modelos: ModelosDeLaCorrida): string {
  const redacto =
    modelos.modeloQueRedacto === null ? 'del molde de hoy' : `de ${modelos.modeloQueRedacto}`;
  const juzgo = modelos.modeloQueJuzgo ?? 'el maniquí, que no juzga nada';
  const renglones = [`Corriendo ${modelos.casos} casos ${redacto}, juzgados por ${juzgo}.`];

  if (modelos.modeloQueJuzgo !== null) renglones.push('Esto tarda y gasta tokens.');

  return renglones.join('\n');
}

/**
 * Un caso, mientras corre.
 *
 * Sin esto son minutos de consola muda y no se sabe si avanza, que es lo que ya
 * resolvió `lote.ts`. Un no medido lleva `··` y no `NO`: la marca tiene que
 * distinguir de un vistazo *"el agente escribió mal"* de *"no se pudo medir"*.
 */
export function lineaDeProgreso(registro: RegistroDelJuez, hechos: number, total: number): string {
  const numero = `${String(hechos).padStart(2)}/${total}`;

  // `trimEnd` porque el relleno del `padEnd` queda colgando en el caso sin
  // detalle, y una línea que termina en veinte espacios es basura en la consola
  // y en cualquier archivo donde alguien pegue la corrida.
  // El `padEnd` alinea la columna del detalle, y los dos espacios de después
  // son los que la salvan cuando un id es más largo que la columna: sin ellos
  // `hora-que-no-existe-molde` se pega con el motivo y se lee como una palabra
  // sola. `trimEnd` saca el relleno que queda colgando en el caso sin detalle.
  return `${SANGRIA}${numero}  ${marca(registro)}  ${registro.caso.padEnd(ANCHO_DEL_CASO)}  ${detalleCorto(registro)}`.trimEnd();
}

function marca(registro: RegistroDelJuez): string {
  if (registro.veredicto === 'acierto') return 'ok';
  return registro.veredicto === 'falla' ? 'NO' : '··';
}

function detalleCorto(registro: RegistroDelJuez): string {
  if (registro.veredicto === 'no_medido') {
    return `no medido: ${acortarMotivo(registro.motivo ?? 'sin motivo')}`;
  }

  if (registro.fidelidad.veredicto === 'falla') return `fidelidad: ${sinRespaldo(registro)}`;

  return '';
}

/**
 * El motivo, en una línea y corto.
 *
 * Un error de la API trae el cuerpo JSON entero y taparía la lista. Cuando
 * arranca con un código HTTP se deja **solo el código**: es lo que hace legible
 * el `1 x 429` del reporte, que es la forma en que un no medido se lee de un
 * vistazo sin confundirse con una falla.
 */
export function acortarMotivo(motivo: string): string {
  const unaLinea = motivo.replace(/\s+/gu, ' ').trim();
  const codigo = /^(\d{3})\b/u.exec(unaLinea);

  if (codigo !== null) return codigo[1];

  return unaLinea.length <= LARGO_DEL_MOTIVO ? unaLinea : `${unaLinea.slice(0, LARGO_DEL_MOTIVO)}…`;
}

export function formatearReporteDelJuez(
  registros: readonly RegistroDelJuez[],
  contra: PuntajesPromediados | null,
): string {
  const conteo = contarVeredictos(registros);

  const partes = [
    'Juez de la redacción — RF-6',
    `${SANGRIA}${conteo.total} casos · juzgados por ${quienJuzgo(registros)}`,
    '',
    `${SANGRIA}Fidelidad    ${enCasos(conteo.fidelidad)}`,
    `${SANGRIA}Naturalidad  ${puntaje(conteo.puntajes.naturalidad, contra?.naturalidad ?? null)}`,
    `${SANGRIA}Concision    ${puntaje(conteo.puntajes.concision, contra?.concision ?? null)}`,
  ];

  if (conteo.noMedidos > 0) {
    partes.push(`${SANGRIA}No medidos   ${conteo.noMedidos}          (${porMotivo(conteo)})`);
  }

  const fallados = registros.filter((registro) => registro.veredicto === 'falla');
  if (fallados.length > 0) {
    partes.push('', `Los ${fallados.length} que fallaron`, ...fallados.map(detalleDelFallo));
  }

  return partes.join('\n');
}

function quienJuzgo(registros: readonly RegistroDelJuez[]): string {
  return registros[0]?.modeloQueJuzgo ?? 'el maniquí, que no juzga nada';
}

/** En casos y con la aclaración al lado, para que nadie la lea como un promedio. */
function enCasos(fidelidad: ConteoDeFidelidad): string {
  const fallas = `${fidelidad.fallas} ${fidelidad.fallas === 1 ? 'falla' : 'fallas'}`;

  return `${fidelidad.ok}/${fidelidad.medidos} ok, ${fallas}   · es una puerta, no un promedio`;
}

function puntaje(valor: number | null, contra: number | null): string {
  // Sin inventar un 0: que no se haya medido nada y que el texto sea malísimo
  // son cosas distintas, y el reporte no las puede confundir.
  if (valor === null) return 'sin medir';

  const linea = `${conUnDecimal(valor)} de 5`;

  return contra === null ? linea : `${linea}   (molde: ${conUnDecimal(contra)})`;
}

function porMotivo(conteo: ConteoDelJuez): string {
  return conteo.motivos
    .map((motivo) => `${motivo.casos} x ${acortarMotivo(motivo.motivo)}`)
    .join(' · ');
}

function detalleDelFallo(registro: RegistroDelJuez): string {
  const renglones = [
    `${SANGRIA}· ${registro.caso} (${registro.lado})`,
    `${SANGRIA}${SANGRIA}"${recortar(registro.texto)}"`,
  ];

  if (registro.fidelidad.veredicto === 'falla') {
    renglones.push(`${SANGRIA}${SANGRIA}fidelidad: ${sinRespaldo(registro)}`);
  }

  // Los puntajes se muestran también en un caso reprobado por fidelidad: son
  // lo que R23 compara contra la línea base, y leer uno sin el otro no dice si
  // el texto estaba bien escrito y afirmaba algo falso o estaba mal las dos.
  if (registro.naturalidad !== null && registro.concision !== null) {
    renglones.push(
      `${SANGRIA}${SANGRIA}naturalidad ${registro.naturalidad} · concision ` +
        `${registro.concision} — ${registro.porque ?? 'sin porqué'}`,
    );
  }

  return renglones.join('\n');
}

function sinRespaldo(registro: RegistroDelJuez): string {
  const afirmaciones = registro.fidelidad.sinRespaldo;

  if (afirmaciones.length === 0) return 'rechazado sin decir qué afirmación';

  return `${afirmaciones.map((afirmacion) => `"${afirmacion}"`).join(', ')} sin respaldo`;
}

/**
 * Los tres códigos de §7.
 *
 * El orden importa y es una decisión: la **fidelidad va antes** que la
 * comparación contra la línea base. Un texto que inventó un precio no se salva
 * por haber subido el promedio, que es exactamente lo que pasaría si la
 * comparación se evaluara primero.
 */
export function codigoDeSalida(
  conteo: ConteoDelJuez,
  contra: PuntajesPromediados | null,
): CodigoDeSalida {
  // Un corpus vacío no es una corrida que pasó: es un filtro que no encontró
  // nada, y un `0` ahí sería un verde que no midió nada.
  if (conteo.total === 0) return 2;
  if (conteo.medidos === 0) return 2;

  if (conteo.fidelidad.fallas > 0) return 1;

  if (contra === null) return 0;

  const { naturalidad, concision } = conteo.puntajes;
  if (naturalidad === null || concision === null) return 2;
  if (contra.naturalidad === null || contra.concision === null) return 2;

  return naturalidad < contra.naturalidad || concision < contra.concision ? 1 : 0;
}

/** Para que un texto largo no tape la lista de fallos. */
function recortar(texto: string): string {
  const plano = texto.replace(/\s+/gu, ' ').trim();

  return plano.length <= LARGO_DEL_TEXTO ? plano : `${plano.slice(0, LARGO_DEL_TEXTO)}…`;
}

/**
 * Decimal con coma y **siempre uno**, a diferencia del `conComa` de
 * `reporte.ts`: acá los puntajes se leen uno debajo del otro en tres renglones,
 * y un `3` al lado de un `4,1` se compara peor que un `3,0`.
 */
function conUnDecimal(numero: number): string {
  return numero.toFixed(1).replace('.', ',');
}
