import type { UsoDeTokens } from './correr';
import {
  costoEnDolares,
  FACTOR_DE_ESCRIBIR,
  FACTOR_DE_LEER,
  FECHA_DE_LA_LISTA,
  PRECIOS_POR_MILLON,
} from './precios';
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

/**
 * El ancho de la columna del id del caso: el más largo del corpus de hoy,
 * `hora-que-no-existe-modelo`. Creció uno en R23, cuando cada situación empezó a
 * poder dar dos casos.
 */
const ANCHO_DEL_CASO = 25;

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

/**
 * El lado de la corrida que se compara contra la línea base (R23).
 *
 * **El del modelo cuando existe**, porque la línea base de R6 son moldes y lo
 * que RF-1 cambia es lo que el cliente leería: mezclar los dos lados en un
 * promedio tapa el resultado en los dos sentidos. Una corrida sin redacción
 * —la que arma la línea base— se sigue comparando por el promedio de siempre.
 *
 * `conPuntaje > 0` y no `porLado.modelo !== undefined`: cuatro borradores que no
 * llegaron son cuatro `no_medido` sin puntaje, y ahí no hay lado que comparar.
 */
export function elLadoQueSeMide(conteo: ConteoDelJuez): PuntajesPromediados {
  return conteo.porLado.modelo.conPuntaje > 0 ? conteo.porLado.modelo : conteo.puntajes;
}

/** Contra qué compara la puerta: el control de la corrida o el archivo de R6. */
export type Vara = 'control' | 'archivo';

/**
 * **Contra qué se mide el lado del modelo** (D15, decidida el 2026-12-10).
 *
 * Contra los moldes de **su propia corrida**, no contra el archivo que dejó
 * R6. El motivo es una deriva medida, y queda escrita acá porque es lo único
 * que explica por qué esta función existe. Los **mismos cuatro moldes**, con el
 * mismo modelo juez:
 *
 * | Corrida | Naturalidad | Concision |
 * | :-- | --: | --: |
 * | R6, el archivo | 4,0 | 4,5 |
 * | R23, primera | 3,2 | 4,4 |
 * | R23, segunda | 3,2 | 4,6 |
 * | R23, tercera | 3,4 | 4,4 |
 *
 * Entre corridas del mismo día el instrumento se mueve ±0,2; contra R6, casi
 * un punto. Sobre **textos idénticos**: ningún prompt cambió entre esas filas.
 * Así que un *“la naturalidad no subió”* contra el archivo puede ser cierto y no
 * significar nada, y eso es exactamente lo que una puerta no puede hacer.
 *
 * El archivo **no se borra**: sigue impreso al lado de cada puntaje y sigue
 * siendo lo que delata que un molde cambió de texto. Deja de ser la puerta.
 *
 * Se cae al archivo en dos casos, y los dos son el mismo: **no hay control**.
 * Una corrida sin lado del modelo es la que **arma** la línea base —compararla
 * contra sus propios moldes sería compararla contra sí misma, que pasa
 * siempre—, y un control sin un solo puntaje no es un control de cero: es
 * ninguno.
 */
export function laVara(conteo: ConteoDelJuez): Vara {
  if (conteo.porLado.modelo.conPuntaje === 0) return 'archivo';

  return conteo.porLado.molde.conPuntaje > 0 ? 'control' : 'archivo';
}

export function formatearReporteDelJuez(
  registros: readonly RegistroDelJuez[],
  contra: PuntajesPromediados | null,
  gasto?: GastoDeLaCorrida,
): string {
  const conteo = contarVeredictos(registros);
  const medido = elLadoQueSeMide(conteo);
  const control = conteo.porLado.molde;
  const hayDosLados = medido !== conteo.puntajes && control.conPuntaje > 0;

  const partes = [
    'Juez de la redacción — RF-6',
    `${SANGRIA}${conteo.total} casos · juzgados por ${quienJuzgo(registros)}`,
    '',
    `${SANGRIA}Fidelidad    ${enCasos(conteo.fidelidad)}`,
    `${SANGRIA}Naturalidad  ${puntaje(medido.naturalidad, contra?.naturalidad ?? null)}`,
    `${SANGRIA}Concision    ${puntaje(medido.concision, contra?.concision ?? null)}`,
  ];

  // El molde de **esta** corrida, que es el control del instrumento: son los
  // mismos textos de R6, así que cuánto se movieron dice cuánto se mueve el
  // juez de una corrida a otra, y eso es lo que separa *"mejoró el prompt"* de
  // *"hoy el juez está generoso"*.
  if (hayDosLados) {
    // Cuál de los dos renglones es la puerta (R26). Sin esta marca, un
    // `(−0,5)` contra el archivo al lado de un código 0 se lee como un bug:
    // el número está bien y la puerta mira el otro.
    const esLaVara = contra !== null && laVara(conteo) === 'control';

    partes.push(
      `${SANGRIA}Control      los moldes de esta corrida: naturalidad ` +
        `${conUnDecimal(control.naturalidad ?? 0)} · concision ` +
        `${conUnDecimal(control.concision ?? 0)}` +
        `${esLaVara ? '  ← la vara (D15)' : ''}`,
    );
  }

  if (conteo.noMedidos > 0) {
    partes.push(`${SANGRIA}No medidos   ${conteo.noMedidos}          (${porMotivo(conteo)})`);
  }

  // Solo cuando hubo gasto de verdad: con el maniquí un `US$ 0,0000` se lee
  // como una medición de costo, y no se midió ningún costo.
  if (gasto !== undefined && gasto.some((uno) => uno.modelo !== null)) {
    partes.push('', ...seccionDelCosto(gasto));
  }

  if (registros.length > 0) {
    partes.push('', 'Por situación', ...registros.map(puntajesDelCaso));
  }

  const fallados = registros.filter((registro) => registro.veredicto === 'falla');
  if (fallados.length > 0) {
    partes.push('', `Los ${fallados.length} que fallaron`, ...fallados.map(detalleDelFallo));
  }

  return partes.join('\n');
}

/**
 * Los dos puntajes de cada caso, que es **lo que la línea base es** (RF-6.5).
 *
 * El promedio de arriba sirve para la puerta; esto sirve para la comparación de
 * R23, que es por caso. Está acá y no solo en el archivo JSON por un motivo
 * práctico: una línea base que para leerse hay que abrir con un editor es una
 * línea base que nadie mira.
 */
function puntajesDelCaso(registro: RegistroDelJuez): string {
  const puntajes =
    registro.naturalidad === null || registro.concision === null
      ? `sin medir${registro.motivo === null ? '' : `: ${acortarMotivo(registro.motivo)}`}`
      : `naturalidad ${registro.naturalidad} · concision ${registro.concision}`;

  return `${SANGRIA}· ${registro.caso.padEnd(ANCHO_DEL_CASO)}  ${puntajes}`;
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
 *
 * Contra qué se compara lo decide `laVara` (R26). Lo que **no** cambió es
 * *cuándo* se compara: sigue haciendo falta `--comparar`, o sea un `contra` que
 * no sea nulo. Una corrida suelta mide y no reprueba, que es lo que el comando
 * promete y lo que deja medir sin que un rojo de tono tape la medición.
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

  // El lado del modelo cuando la corrida lo tiene (R23): es lo que el cliente
  // leería, y es lo único que un prompt puede cambiar.
  const { naturalidad, concision } = elLadoQueSeMide(conteo);
  const vara = laVara(conteo) === 'control' ? conteo.porLado.molde : contra;

  if (naturalidad === null || concision === null) return 2;
  if (vara.naturalidad === null || vara.concision === null) return 2;

  return naturalidad < vara.naturalidad || concision < vara.concision ? 1 : 0;
}

/** Lo que gastó **un** modelo, que es la unidad en la que se puede cobrar. */
export interface GastoDeUnModelo {
  /** Para qué se lo llamó: `redacción`, `juez`. Es lo que vuelve útil el reparto. */
  rol: string;
  /** `null` con el maniquí, que no gasta. */
  modelo: string | null;
  tokens: UsoDeTokens;
}

/**
 * Lo que costó la corrida, **un renglón por modelo**.
 *
 * Era un solo `UsoDeTokens` con un solo modelo, y desde R23 eso está mal: la
 * corrida redacta con uno y juzga con otro, así que el total cobraba los tokens
 * de los dos al precio del juez. Con haiku redactando **sobreestima** y con opus
 * **subestima**, y es un número con el que se decide algo —D12 supone que el
 * juez es barato—. R23 imprimió el número mal y lo dejó anotado como deuda de
 * esta tarea.
 */
export type GastoDeLaCorrida = readonly GastoDeUnModelo[];

/** La columna donde siguen los renglones que cuelgan de `Costo`. */
const COLUMNA_DEL_COSTO = `${SANGRIA}             `;

/**
 * El total de la corrida, o `null` si falta el precio de algún modelo.
 *
 * **No se totaliza lo que se sabe y se calla el resto**: un total al que le
 * falta un modelo se leería como el costo de la corrida, y sería menor que el
 * real. Es la misma regla que un modelo sin precio: antes que dar un número que
 * se va a usar para decidir, no darlo.
 */
export function costoTotal(gasto: GastoDeLaCorrida): number | null {
  let total = 0;
  for (const uno of gasto) {
    const costo = costoEnDolares(uno.tokens, uno.modelo);
    if (costo === null) return null;
    total += costo;
  }

  return total;
}

function seccionDelCosto(gasto: GastoDeLaCorrida): string[] {
  const [unico] = gasto;
  if (gasto.length === 1 && unico !== undefined) {
    return [
      ...renglonesDeUnModelo(unico, `${SANGRIA}Costo        `),
      ...renglonDelCache(unico.tokens),
    ];
  }

  const total = costoTotal(gasto);
  const renglones = [
    `${SANGRIA}Costo        ` +
      (total === null
        ? `sin total: falta el precio de algún modelo`
        : `US$ ${conCuatroDecimales(total)} en total, entre ${gasto.length} modelos`),
  ];

  for (const uno of gasto) {
    renglones.push(...renglonesDeUnModelo(uno, `${COLUMNA_DEL_COSTO}${uno.rol} · `));
  }

  for (const uno of gasto) renglones.push(...renglonDelCache(uno.tokens));

  return renglones;
}

/** Lo que gastó un modelo y a qué precio: dos renglones, o uno si no se sabe. */
function renglonesDeUnModelo(uno: GastoDeUnModelo, encabezado: string): string[] {
  const { modelo, tokens } = uno;
  const costo = costoEnDolares(tokens, modelo);
  const cuanto =
    costo === null ? `sin precio conocido para ${modelo}` : `US$ ${conCuatroDecimales(costo)}`;

  const renglones = [
    `${encabezado}${cuanto} · ${conMiles(tokens.entrada)} de entrada, ` +
      `${conMiles(tokens.salida)} de salida`,
  ];

  const precio = modelo === null ? undefined : PRECIOS_POR_MILLON[modelo];
  if (precio !== undefined) {
    renglones.push(
      `${COLUMNA_DEL_COSTO}  a US$ ${precio.entrada} y US$ ${precio.salida} por millón ` +
        `(${modelo}, lista del ${FECHA_DE_LA_LISTA})`,
    );
  }

  return renglones;
}

/**
 * Las escrituras y las lecturas de caché, que se cobran a otro precio.
 *
 * **Desde R25 están adentro del total**, cada una a su factor —1,25 escribir,
 * 0,1 leer—. El renglón sigue porque los tokens son el dato duro y porque la
 * proporción entre lo escrito y lo leído es lo que dice si el caché rindió:
 * mucho escrito y poco leído es haber pagado el 25 % de más por nada.
 */
function renglonDelCache(tokens: UsoDeTokens): string[] {
  if (tokens.cacheEscrito + tokens.cacheLeido === 0) return [];

  return [
    `${COLUMNA_DEL_COSTO}${conMiles(tokens.cacheEscrito)} escritos y ` +
      `${conMiles(tokens.cacheLeido)} leídos de caché, a ${FACTOR_DE_ESCRIBIR} y ` +
      `${FACTOR_DE_LEER} del precio de entrada: ya están en el total`,
  ];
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

/**
 * Cuatro decimales, como el costo de `reporte.ts`: una corrida de cinco casos
 * sale centavos, y con dos decimales todo daría `US$ 0,01` o `US$ 0,02` y no se
 * podría comparar una corrida con otra.
 */
function conCuatroDecimales(numero: number): string {
  return numero.toFixed(4).replace('.', ',');
}

/** Miles con punto, a mano: no depende de que el Node de turno traiga ICU. */
function conMiles(numero: number): string {
  return String(numero).replace(/\B(?=(\d{3})+(?!\d))/gu, '.');
}
