import { z } from 'zod';
import { ErrorDeClaude, type MensajesDeClaude } from '../agent/claude.client';
import type { DatosDeLaLlamada } from '../messages/datos-de-la-salida';
import type { Veredicto } from './correr';
import { moldeDeHoy, type MoldeDeHoy, type SituacionMedida } from './situaciones';

/**
 * El juez de la redacción: su prompt y el parseo de lo que contesta (R3, spec
 * 007 RF-6.1, RF-6.2 y RF-6.6).
 *
 * **Tres criterios, y solo dos se le preguntan al modelo.** RF-6.1 pide
 * fidelidad, naturalidad y concisión. La fidelidad la calcula **el código** —el
 * guardia de `fidelidad.ts`, R16— y entra acá ya resuelta, por el parámetro
 * `fidelidad`. Preguntársela al modelo sería medir la alucinación con el
 * alucinador: el que puede inventar un precio no es quien tiene que decidir si
 * se inventó un precio. Lo que sí es de opinión —si suena a una persona y si
 * dice lo que importa sin relleno— es lo único que se le pregunta.
 *
 * **La fidelidad es una puerta y no un puntaje** (RF-6.2). Una falla fija el
 * veredicto en `falla` cualesquiera sean los otros dos, y los puntajes **se
 * guardan igual**: son lo que R23 compara contra la línea base, y sacarlos del
 * promedio por un caso reprobado lo sesgaría.
 *
 * **Un juez que se traba no reprueba al agente.** Acá la frontera de
 * `correr.ts` **se invierte**: allá un `ErrorDeClaude` es culpa del modelo que
 * se mide y cuenta como falla; acá el que se mide es el que redactó, y el juez
 * es el instrumento. Un instrumento roto manda el caso a `no_medido`, que es la
 * tercera cubeta y existe por el mismo motivo que allá: un 429 o un timeout no
 * son el modelo escribiendo mal, y contarlos como fallas haría que el número
 * dependa de la conexión.
 *
 * El juez entra **por parámetro**, así que ni un test de esta casa llega a la
 * red. Lo que gasta tokens es el CLI con `--claude` (R5), y se avisa antes.
 */

/** Lo que el guardia decidió sobre las cifras del texto (`fidelidad.ts`, R16). */
export interface Fidelidad {
  veredicto: 'ok' | 'falla';
  /** Las afirmaciones del texto que no estaban en los hechos. */
  sinRespaldo: string[];
}

/** Si el texto lo escribió un molde de `compose.ts` o lo redactó el modelo. */
export type LadoDelTexto = 'molde' | 'modelo';

/**
 * El piso de los dos puntajes de opinión, sobre 5.
 *
 * Un 1 o un 2 es *"suena a formulario"* o *"tiene relleno"*; de 3 para arriba es
 * un mensaje que el barbero podría mandar. El número es el que R6 va a poder
 * discutir con distribuciones reales en la mano: hoy no hay ninguna, así que
 * queda acá, en un solo lugar, y no repartido por el código.
 */
export const MINIMO_ACEPTABLE = 3;

/**
 * Lo que el juez tiene que devolver.
 *
 * Enteros de 1 a 5 y un porqué obligatorio. El porqué no se usa para contar:
 * está para poder leer un caso raro sin volver a pagar la corrida, y porque un
 * puntaje que hay que justificar sale menos al azar.
 */
export const esquemaDelVeredicto = z.object({
  naturalidad: z.number().int().min(1).max(5),
  concision: z.number().int().min(1).max(5),
  porque: z.string().min(1),
});

export type VeredictoDelJuez = z.infer<typeof esquemaDelVeredicto>;

export type ResultadoDelParseo =
  { ok: true; veredicto: VeredictoDelJuez } | { ok: false; motivo: string };

/** Un texto a juzgar, con todo lo que hace falta para juzgarlo. */
export interface EntradaDelJuez {
  caso: string;
  situacion: string;
  lado: LadoDelTexto;
  /** El mensaje que leyó —o leería— el cliente. */
  texto: string;
  /** Con qué se respalda, o `undefined` cuando el texto no afirma ningún dato. */
  hechos: DatosDeLaLlamada | undefined;
  fidelidad: Fidelidad;
  /** El id del modelo que redactó, o `null` si fue un molde. */
  modeloQueRedacto: string | null;
}

/** Darle un prompt a un modelo y recibir su texto. Un maniquí o el de verdad. */
export type Juez = (prompt: string) => Promise<string>;

export interface PuertosDelJuez {
  juez: Juez;
  /** El id del modelo que juzga, o `null` con el maniquí. */
  modeloQueJuzgo: string | null;
}

/** Un caso evaluado. Es lo que `--json` imprime y lo que se guarda de línea base. */
export interface RegistroDelJuez {
  caso: string;
  situacion: string;
  lado: LadoDelTexto;
  texto: string;
  fidelidad: Fidelidad;
  /** `null` cuando el juez no se pudo leer: un 0 contaría como un puntaje malo. */
  naturalidad: number | null;
  concision: number | null;
  porque: string | null;
  veredicto: Veredicto;
  /** Por qué no se midió, o `null` cuando se midió. */
  motivo: string | null;
  modeloQueRedacto: string | null;
  modeloQueJuzgo: string | null;
}

export async function juzgar(
  entrada: EntradaDelJuez,
  puertos: PuertosDelJuez,
): Promise<RegistroDelJuez> {
  const base = {
    caso: entrada.caso,
    situacion: entrada.situacion,
    lado: entrada.lado,
    texto: entrada.texto,
    fidelidad: entrada.fidelidad,
    modeloQueRedacto: entrada.modeloQueRedacto,
    modeloQueJuzgo: puertos.modeloQueJuzgo,
  };

  const parseo = await preguntarle(entrada, puertos);

  if (!parseo.ok) {
    return {
      ...base,
      naturalidad: null,
      concision: null,
      porque: null,
      // Una falla de fidelidad la calculó el código y no el juez: que el juez
      // no conteste no borra un dato sin respaldo que ya se midió.
      veredicto: entrada.fidelidad.veredicto === 'falla' ? 'falla' : 'no_medido',
      motivo: parseo.motivo,
    };
  }

  const { naturalidad, concision, porque } = parseo.veredicto;

  return {
    ...base,
    naturalidad,
    concision,
    porque,
    veredicto: decidir(entrada.fidelidad, naturalidad, concision),
    motivo: null,
  };
}

/**
 * El veredicto del caso.
 *
 * La fidelidad va **primero y sola**: si entrara en un promedio con los otros
 * dos, dos cincos y una falla darían 3,33 y pasarían el mínimo. Es el mutante
 * (g) del plan y el motivo de que esto no sea una cuenta.
 */
function decidir(fidelidad: Fidelidad, naturalidad: number, concision: number): Veredicto {
  if (fidelidad.veredicto === 'falla') return 'falla';

  return naturalidad >= MINIMO_ACEPTABLE && concision >= MINIMO_ACEPTABLE ? 'acierto' : 'falla';
}

async function preguntarle(
  entrada: EntradaDelJuez,
  puertos: PuertosDelJuez,
): Promise<ResultadoDelParseo> {
  try {
    return parsearVeredicto(await puertos.juez(promptDelJuez(entrada)));
  } catch (error) {
    // Todo lo que tire el juez es el instrumento y no el medido, incluido un
    // `ErrorDeClaude`: no hay caso en que una falla suya repruebe al agente.
    return { ok: false, motivo: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * De lo que contestó el juez al veredicto tipado.
 *
 * **El motivo nunca repite lo que contestó.** Lo que se juzga es un mensaje al
 * cliente y puede llevar su nombre adentro —*"Listo, te anoto como Mateo"*—, y
 * el motivo termina en un log (RNF-6). Se dice qué campo está mal y no con qué
 * valor, el mismo criterio que `TEXTO_ARGUMENTOS_INVALIDOS`.
 */
export function parsearVeredicto(crudo: string): ResultadoDelParseo {
  const objeto = primerObjeto(crudo);
  if (objeto === null) {
    return { ok: false, motivo: 'el juez no contestó un objeto JSON' };
  }

  let crudoComoJson: unknown;
  try {
    crudoComoJson = JSON.parse(objeto);
  } catch {
    return { ok: false, motivo: 'lo que el juez contestó no es JSON válido' };
  }

  const resultado = esquemaDelVeredicto.safeParse(crudoComoJson);
  if (resultado.success) return { ok: true, veredicto: resultado.data };

  const problemas = resultado.error.issues
    .map((issue) => `${issue.path.join('.') || '(raíz)'}: ${issue.message}`)
    .join('; ');

  return { ok: false, motivo: `el veredicto del juez no tiene la forma pedida — ${problemas}` };
}

/**
 * El primer objeto JSON del texto, o `null`.
 *
 * Un modelo contesta con frecuencia envolviendo el JSON en prosa o en un bloque
 * de código, y exigirle el objeto pelado convertiría en `no_medido` un veredicto
 * que estaba bien. Se busca de la primera llave a la última: un objeto anidado
 * adentro queda incluido, que es lo que se quiere.
 */
function primerObjeto(crudo: string): string | null {
  const desde = crudo.indexOf('{');
  const hasta = crudo.lastIndexOf('}');

  return desde === -1 || hasta <= desde ? null : crudo.slice(desde, hasta + 1);
}

/**
 * La fidelidad, en casos y **nunca en promedio** (R4, RF-6.2).
 *
 * Promediar un criterio que es falla automática lo convierte en un criterio
 * más: con dos cincos y una falla, un promedio daría 3,33 y aprobaría.
 */
export interface ConteoDeFidelidad {
  /** Los casos con veredicto. Un `no_medido` no entra en ninguna cubeta. */
  medidos: number;
  ok: number;
  fallas: number;
}

/** Los dos puntajes de opinión, promediados. `null` cuando no hay ninguno. */
export interface PuntajesPromediados {
  /**
   * Los casos que trajeron puntaje, que **no** es lo mismo que los medidos: un
   * caso con una falla de fidelidad y el juez trabado tiene veredicto —está
   * medido— y no tiene puntajes. Los dos conteos se llaman distinto a propósito.
   */
  conPuntaje: number;
  naturalidad: number | null;
  concision: number | null;
}

/** Por qué no se midió y cuántos cayeron por lo mismo. */
export interface MotivoNoMedido {
  motivo: string;
  casos: number;
}

export interface ConteoDelJuez {
  total: number;
  medidos: number;
  aciertos: number;
  fallas: number;
  noMedidos: number;
  /** Agrupados por el motivo exacto; acortarlo para mostrarlo es del CLI (R5). */
  motivos: MotivoNoMedido[];
  fidelidad: ConteoDeFidelidad;
  puntajes: PuntajesPromediados;
  /** El mismo cálculo partido por lado: es lo que compara RF-6.5. */
  porLado: { molde: PuntajesPromediados; modelo: PuntajesPromediados };
}

/**
 * Los conteos de una corrida.
 *
 * Es lo único de la tarea que puede estar mal sin que se vea: un promedio mal
 * calculado sale igual de prolijo que uno bien calculado, y este número es el
 * que va a decidir si la spec sirvió. Por eso vive en una función aparte y se
 * prueba con registros armados a mano, sin juez —el mismo motivo por el que
 * `contar` está separada de `correrLote` en `correr.ts`—.
 *
 * **Tres cubetas y no dos**, heredadas de `correr.ts`: un 429 o un timeout no
 * son el agente escribiendo mal, así que los porcentajes salen sobre lo que sí
 * se midió y los no medidos se dicen aparte con su motivo.
 */
export function contarVeredictos(registros: readonly RegistroDelJuez[]): ConteoDelJuez {
  const medidos = registros.filter((registro) => registro.veredicto !== 'no_medido');
  const sinMedir = registros.filter((registro) => registro.veredicto === 'no_medido');

  return {
    total: registros.length,
    medidos: medidos.length,
    aciertos: medidos.filter((registro) => registro.veredicto === 'acierto').length,
    fallas: medidos.filter((registro) => registro.veredicto === 'falla').length,
    noMedidos: sinMedir.length,
    motivos: agruparMotivos(sinMedir),
    fidelidad: {
      medidos: medidos.length,
      ok: medidos.filter((registro) => registro.fidelidad.veredicto === 'ok').length,
      fallas: medidos.filter((registro) => registro.fidelidad.veredicto === 'falla').length,
    },
    // Los puntajes de un caso reprobado por fidelidad **sí** entran: están
    // medidos, y son lo que R23 compara contra la línea base. Sacarlos del
    // promedio por un caso reprobado lo sesgaría.
    puntajes: promediar(medidos),
    porLado: {
      molde: promediar(medidos.filter((registro) => registro.lado === 'molde')),
      modelo: promediar(medidos.filter((registro) => registro.lado === 'modelo')),
    },
  };
}

function promediar(registros: readonly RegistroDelJuez[]): PuntajesPromediados {
  const naturalidad = registros.map((registro) => registro.naturalidad).filter(esNumero);
  const concision = registros.map((registro) => registro.concision).filter(esNumero);

  return {
    conPuntaje: naturalidad.length,
    naturalidad: promedio(naturalidad),
    concision: promedio(concision),
  };
}

function esNumero(puntaje: number | null): puntaje is number {
  return puntaje !== null;
}

/**
 * Con un decimal, como el `porcentaje` de `correr.ts`. **`null` y no 0 cuando no
 * hay nada**: un 0 de 5 se lee como el peor puntaje posible, y lo que pasó es
 * que no se midió nada.
 */
function promedio(puntajes: readonly number[]): number | null {
  if (puntajes.length === 0) return null;

  const suma = puntajes.reduce((total, puntaje) => total + puntaje, 0);

  return Math.round((suma / puntajes.length) * 10) / 10;
}

/** En el orden en que aparecieron: el primero que falló se lee primero. */
function agruparMotivos(sinMedir: readonly RegistroDelJuez[]): MotivoNoMedido[] {
  const porMotivo = new Map<string, number>();

  for (const registro of sinMedir) {
    const motivo = registro.motivo ?? 'sin motivo';
    porMotivo.set(motivo, (porMotivo.get(motivo) ?? 0) + 1);
  }

  return [...porMotivo].map(([motivo, casos]) => ({ motivo, casos }));
}

/**
 * El prompt del juez.
 *
 * Lleva los **hechos** a propósito, y no solo el texto: sin ellos no se puede
 * ver que un mensaje se dejó afuera el único dato que importaba, que es
 * exactamente lo que pasó en el Anexo 3 a las 18:23:52. Eso no es un cuarto
 * criterio —RF-6.1 define tres— sino la lectura literal del primero: un
 * mensaje que ignora el dato que tenía a mano es lo que suena a formulario.
 */
export function promptDelJuez(entrada: EntradaDelJuez): string {
  const hechos =
    entrada.hechos === undefined
      ? 'Sin hechos: en esta situación el sistema no tenía ningún dato de la base para mostrar.'
      : JSON.stringify(entrada.hechos, null, 2);

  return [
    'Sos el encargado de calidad de una barbería de Funes, Santa Fe, y revisás los',
    'mensajes que el agente de WhatsApp le manda a los clientes. El barbero habla en',
    'español rioplatense, cordial y directo, frases cortas, sin tono de call center.',
    '',
    'Puntuá el mensaje con dos criterios, cada uno con un entero del 1 al 5:',
    '',
    '- naturalidad: ¿suena a alguien del local o a un formulario? Un 5 es un mensaje',
    '  que el barbero podría haber escrito él. Un 1 es una plantilla. Baja el puntaje',
    '  si usa fórmulas de call center, si repite una frase hecha, si trata al cliente',
    '  de usted, o si pone más de un emoji. Baja el puntaje también si el mensaje',
    '  ignora un dato que los hechos traían y que la situación pedía: alguien que',
    '  atiende el mostrador y sabe el precio lo dice.',
    '- concision: ¿una o dos frases cortas, sin relleno? Un 5 dice lo que importa y',
    '  nada más. Un 1 se va en vueltas, se disculpa de más o explica lo obvio.',
    '',
    'No juzgues si los números son correctos: eso ya lo verificó el código antes de',
    'que esto te llegue. Vos juzgás cómo está escrito.',
    '',
    `Situación: ${entrada.situacion}`,
    '',
    'Hechos que el sistema tenía a mano:',
    hechos,
    '',
    'Mensaje a puntuar:',
    entrada.texto,
    '',
    'Contestá solo con un objeto JSON, sin texto alrededor, con esta forma exacta:',
    '{"naturalidad": <1 a 5>, "concision": <1 a 5>, "porque": "<una frase>"}',
  ].join('\n');
}

/**
 * El techo de tokens del veredicto del juez.
 *
 * Chico a propósito, al revés que el del agente: lo que tiene que volver es un
 * objeto de tres campos, y no hay ningún caso en que un veredicto legítimo
 * ocupe más. Si alguna vez se corta, lo que pasó es que el modelo se puso a
 * explicar, y eso cae a `no_medido` con su motivo en vez de contarse como una
 * falla del que redactó.
 */
export const MAXIMO_DE_TOKENS_DEL_JUEZ = 2_000;

/**
 * Qué tan a fondo piensa el juez.
 *
 * `low` como el agente, y por un motivo parecido: puntuar dos criterios de un
 * mensaje de dos frases no es una tarea de razonamiento largo. Acá además hay
 * un motivo propio: el juez corre fuera del camino del cliente, así que lo que
 * se cuida no son los 10 s de RNF-1 sino el costo por corrida, que es lo que
 * decide si el juez se puede correr en cada tarea (D12).
 */
export const ESFUERZO_DEL_JUEZ = 'low' as const;

/**
 * Cuánto se espera al juez.
 *
 * Un minuto, contra los 8 s del agente, y no es un descuido: los 8 s son el
 * presupuesto del ciclo del cliente (RNF-1 da 10 s para todo) y acá no hay
 * nadie esperando en un chat. Con los 8 s, una corrida que **ya gastó** los
 * tokens de entrada mediría `no_medido` por timeout, que es la peor forma de
 * pagar: se paga y no se mide.
 */
export const TIMEOUT_DEL_JUEZ_MILISEGUNDOS = 60_000;

/**
 * El juez de verdad.
 *
 * Usa el **puerto** del SDK, no el SDK: `crearClienteDelSdk` sigue siendo el
 * único lugar donde se instancia el cliente de Anthropic (`AGENTS.md`), y acá
 * entra ya armado. De paso es lo que hace que esto se pueda probar sin clave y
 * sin red, como el agente en `claude.client.test.ts`.
 *
 * **Sin herramientas y sin system prompt.** El juez no ejecuta nada y no tiene
 * persona: lo único que se le manda es el prompt de `promptDelJuez`, que ya
 * lleva adentro quién es y qué tiene que contestar.
 */
export function crearJuezDeClaude(puertos: { mensajes: MensajesDeClaude; modelo: string }): Juez {
  return async (prompt) => {
    const respuesta = await puertos.mensajes.create({
      model: puertos.modelo,
      max_tokens: MAXIMO_DE_TOKENS_DEL_JUEZ,
      output_config: { effort: ESFUERZO_DEL_JUEZ },
      messages: [{ role: 'user', content: prompt }],
    });

    // Los bloques se juntan en vez de tomarse el primero: un modelo puede
    // partir un JSON corto en dos bloques de texto, y quedarse con uno sería
    // un `no_medido` por un veredicto que estaba bien.
    const texto = respuesta.content
      .map((bloque) => (bloque.type === 'text' ? bloque.text : ''))
      .join('');

    // Esto lo atrapa `preguntarle` y se vuelve `no_medido`: el instrumento no
    // contestó, y eso no es el agente escribiendo mal.
    if (texto.trim() === '') throw new ErrorDeClaude('el juez no devolvió texto');

    return texto;
  };
}

/** Lo que el maniquí pone en el `porque`, para que su puntaje no se lea como medido. */
export const PORQUE_DEL_MANIQUI = 'el maniquí no juzga nada: contesta siempre lo mismo';

/**
 * El juez de mentira, que es el modo por omisión del CLI (DT-8).
 *
 * Contesta siempre el **mínimo aceptable**, no un cinco: con el maniquí la
 * corrida prueba la plomería —que el corpus se arma, que el prompt sale, que el
 * veredicto se parsea y que el reporte cierra— y no mide nada. Un 5 regalado
 * haría que una corrida gratis se pudiera confundir con una medición buena.
 */
export function crearJuezManiqui(): Juez {
  const veredicto = JSON.stringify({
    naturalidad: MINIMO_ACEPTABLE,
    concision: MINIMO_ACEPTABLE,
    porque: PORQUE_DEL_MANIQUI,
  });

  return async () => veredicto;
}

/**
 * El guardia de fidelidad: `texto × hechos → ok | falla`.
 *
 * Es la firma de `fidelidad` en `src/messages/fidelidad.ts` (R16), y desde R17
 * el CLI le pasa esa función. Antes le pasaba una que aprobaba todo, y eso no
 * era una trampa: los moldes de hoy son correctos por construcción (DT-6), así
 * que el único lado que este puerto podía reprobar era el del modelo, que
 * todavía no existe. El cero de fallas de la línea base de R6 viene de esa
 * época y por eso era tautológico.
 *
 * Sigue entrando **por parámetro** y no importado acá: es lo que le permite a
 * un test provocar la falla sin la red, y lo que mantuvo esta corrida sin
 * tocar cuando el guardia apareció.
 */
export type GuardiaDeFidelidad = (texto: string, hechos: DatosDeLaLlamada | undefined) => Fidelidad;

/**
 * La **segunda vuelta para el corpus** (R23): el borrador que el cliente
 * leería, o `null` cuando no llegó.
 *
 * Entra por parámetro por lo mismo que el juez y el guardia: así un test
 * provoca cualquier caso sin la red, y así la corrida con maniquí no gasta un
 * token. Recibe el molde ya derivado para no volver a calcularlo —y para que
 * los hechos que viajan al modelo sean **los mismos** que el guardia va a
 * verificar—.
 */
export type RedaccionDelCorpus = (
  situacion: SituacionMedida,
  molde: MoldeDeHoy,
) => Promise<string | null>;

export interface PuertosDeLaCorrida extends PuertosDelJuez {
  fidelidadDe: GuardiaDeFidelidad;
  /**
   * La segunda vuelta. **Sin esto sale solo el molde**, que es la corrida de R6
   * y sigue siendo la que arma la línea base.
   */
  redactar?: RedaccionDelCorpus;
  /** El id del modelo que redacta, para el registro. */
  modeloQueRedacto?: string | null;
  /** Caso por caso mientras corre: sin esto son minutos de consola muda. */
  avisar?: (registro: RegistroDelJuez, hechos: number, total: number) => void;
}

/**
 * El corpus juzgado, de a un caso por vez.
 *
 * **Uno o dos casos por situación**: el del **molde**, siempre —es la línea base
 * de RF-6.5 y de R6, y en una corrida con redacción es además el control—, y
 * el del **modelo** cuando hay redactor y la línea manda ese mensaje al modelo.
 * Sin redactor, la corrida es exactamente la de R6.
 *
 * **El borrador se juzga crudo, y es una decisión.** En producción un borrador
 * que el guardia rechaza se descarta y sale el molde (R20); acá queda
 * registrado con su falla. Si el corpus lo tapara con el molde, la columna de
 * fidelidad del lado del modelo no podría dar una falla **nunca**, y es justo
 * la que el *Hecho cuando* de R23 mira.
 *
 * De a uno y no en paralelo, por lo mismo que `correrLote`: el progreso tiene
 * que significar algo mientras corre, y cinco llamadas simultáneas a un modelo
 * grande es la forma más rápida de comerse un 429 y no medir nada.
 */
export async function juzgarElCorpus(
  situaciones: readonly SituacionMedida[],
  puertos: PuertosDeLaCorrida,
): Promise<RegistroDelJuez[]> {
  // El texto y los hechos se **derivan** del código de verdad, no se copian: es
  // la regla que gobierna `situaciones.ts` y acá se respeta sola.
  const planeadas = situaciones.map((situacion) => ({ situacion, molde: moldeDeHoy(situacion) }));
  const redactar = puertos.redactar;
  const total = cuantosCasos(situaciones, { conRedaccion: redactar !== undefined });

  const registros: RegistroDelJuez[] = [];

  const anotar = (registro: RegistroDelJuez): void => {
    registros.push(registro);
    puertos.avisar?.(registro, registros.length, total);
  };

  for (const { situacion, molde } of planeadas) {
    anotar(
      await juzgar(
        {
          caso: `${situacion.id}-molde`,
          situacion: situacion.situacion,
          lado: 'molde',
          texto: molde.texto,
          hechos: molde.hechos,
          fidelidad: puertos.fidelidadDe(molde.texto, molde.hechos),
          // Un molde no lo escribió ningún modelo, y el registro lo dice.
          modeloQueRedacto: null,
        },
        puertos,
      ),
    );

    if (redactar === undefined || !molde.redactable) continue;

    const borrador = await redactar(situacion, molde);
    const modeloQueRedacto = puertos.modeloQueRedacto ?? null;

    if (borrador === null) {
      anotar(sinBorrador(situacion, { modeloQueRedacto, modeloQueJuzgo: puertos.modeloQueJuzgo }));
      continue;
    }

    anotar(
      await juzgar(
        {
          caso: `${situacion.id}-modelo`,
          situacion: situacion.situacion,
          lado: 'modelo',
          texto: borrador,
          hechos: molde.hechos,
          fidelidad: puertos.fidelidadDe(borrador, molde.hechos),
          modeloQueRedacto,
        },
        puertos,
      ),
    );
  }

  return registros;
}

/**
 * Cuántos casos va a correr, **antes** de correrlos.
 *
 * Lo necesita el encabezado de RNF-5: el aviso de que la corrida gasta tokens
 * tiene que decir cuántas llamadas van a salir, y con la redacción puesta no es
 * una por situación. La cuenta vive acá y no en el CLI para que sea la misma
 * que usa la corrida.
 */
export function cuantosCasos(
  situaciones: readonly SituacionMedida[],
  opciones: { conRedaccion: boolean },
): number {
  if (!opciones.conRedaccion) return situaciones.length;

  return (
    situaciones.length + situaciones.filter((situacion) => moldeDeHoy(situacion).redactable).length
  );
}

/**
 * El caso del modelo cuando la segunda vuelta no devolvió nada.
 *
 * **No se saltea**, y es lo mismo que hace `juzgar` con un juez trabado: si
 * desapareciera, el promedio del lado del modelo subiría justo cuando al modelo
 * le fue mal. La fidelidad va en `ok` porque no hay texto que verificar, y eso
 * no infla ninguna cuenta: un `no_medido` no entra en ninguna cubeta de
 * `contarVeredictos`.
 */
function sinBorrador(
  situacion: SituacionMedida,
  modelos: { modeloQueRedacto: string | null; modeloQueJuzgo: string | null },
): RegistroDelJuez {
  return {
    caso: `${situacion.id}-modelo`,
    situacion: situacion.situacion,
    lado: 'modelo',
    texto: '',
    fidelidad: { veredicto: 'ok', sinRespaldo: [] },
    naturalidad: null,
    concision: null,
    porque: null,
    veredicto: 'no_medido',
    motivo: 'la segunda vuelta no devolvió borrador: en producción sale el molde',
    ...modelos,
  };
}

/**
 * La forma del archivo de línea base.
 *
 * El tipo es la anotación y no el inferido a propósito: si `RegistroDelJuez`
 * gana un campo, este esquema **deja de compilar** hasta que lo agreguen. Sin
 * eso, la línea base de R6 se podría leer con un campo de menos y la
 * comparación de R23 saldría prolija y mal.
 *
 * Lo que vuelve de un archivo **no se confía**, por el mismo motivo que lo que
 * vuelve del modelo (`claude.client.ts`): lo escribió una corrida vieja, de
 * otra versión del código, y puede no tener nada que ver con lo que hoy se
 * espera.
 */
export const esquemaDelRegistro: z.ZodType<RegistroDelJuez> = z.object({
  caso: z.string(),
  situacion: z.string(),
  lado: z.enum(['molde', 'modelo']),
  texto: z.string(),
  fidelidad: z.object({
    veredicto: z.enum(['ok', 'falla']),
    sinRespaldo: z.array(z.string()),
  }),
  naturalidad: z.number().nullable(),
  concision: z.number().nullable(),
  porque: z.string().nullable(),
  veredicto: z.enum(['acierto', 'falla', 'no_medido']),
  motivo: z.string().nullable(),
  modeloQueRedacto: z.string().nullable(),
  modeloQueJuzgo: z.string().nullable(),
});

/** Un archivo vacío no es una línea base: es un archivo. */
export const esquemaDeLaLineaBase = z.array(esquemaDelRegistro).min(1);

export type LecturaDeLaLineaBase =
  { ok: true; registros: RegistroDelJuez[] } | { ok: false; motivo: string };

/**
 * La línea base leída de un archivo.
 *
 * Devuelve el motivo en vez de tirar porque el CLI tiene que poder salir con
 * **2 y no con 1** cuando falta o está mal (DT-9): no haber podido medir no es
 * lo mismo que haber medido mal.
 */
export function leerLineaBase(crudo: string): LecturaDeLaLineaBase {
  let comoJson: unknown;
  try {
    comoJson = JSON.parse(crudo);
  } catch {
    return { ok: false, motivo: 'la línea base no es JSON válido' };
  }

  const resultado = esquemaDeLaLineaBase.safeParse(comoJson);
  if (!resultado.success) {
    return {
      ok: false,
      motivo:
        'la línea base no tiene la forma de una lista de registros del juez: ' +
        resultado.error.issues
          .slice(0, 3)
          .map((issue) => `${issue.path.join('.') || '(raíz)'}: ${issue.message}`)
          .join('; '),
    };
  }

  return { ok: true, registros: resultado.data };
}

/**
 * La línea base recortada a los casos que la corrida mide (R23).
 *
 * **Lo mismo contra lo mismo, y por eso existe.** La línea base de R6 son los
 * **cinco** moldes; el lado del modelo solo puede tener **cuatro**, porque el
 * `saludo` es determinista (RF-4.5) y no se redacta. Y el `saludo` es el peor
 * caso de la línea base —naturalidad 2—, así que promediarlo en la vara la
 * baja de 4,0 a 3,6 y le regala a la redacción cuatro décimas que no ganó.
 * Con `--situacion` el desajuste es peor todavía: un caso contra el promedio de
 * cinco.
 *
 * Lo mismo vale sin redacción: el recorte es a las situaciones que **corrieron**,
 * que con el corpus entero son las cinco y la vara no se mueve.
 */
export function lineaBaseComparable(
  registros: readonly RegistroDelJuez[],
  situaciones: readonly SituacionMedida[],
  opciones: { conRedaccion: boolean },
): PuntajesPromediados {
  const medidas = situaciones.filter(
    (situacion) => !opciones.conRedaccion || moldeDeHoy(situacion).redactable,
  );
  const suyos = new Set(medidas.map((situacion) => `${situacion.id}-molde`));
  const recortada = registros.filter((registro) => suyos.has(registro.caso));

  // Un recorte vacío es una línea base de otro corpus. Se compara contra todo
  // —lo que hacía antes de R23— en vez de no comparar contra nada; el reporte
  // imprime los casos, así que el desajuste se ve.
  return contarVeredictos(recortada.length > 0 ? recortada : registros).porLado.molde;
}

/** El JSON que se guarda como línea base, con el salto final que espera prettier. */
export function comoLineaBase(registros: readonly RegistroDelJuez[]): string {
  return `${JSON.stringify(registros, null, 2)}\n`;
}
