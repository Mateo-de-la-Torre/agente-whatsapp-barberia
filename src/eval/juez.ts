import { z } from 'zod';
import type { DatosDeLaLlamada } from '../messages/datos-de-la-salida';
import type { Veredicto } from './correr';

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

/** Lo que el guardia decidió sobre las cifras del texto (R16 lo va a llenar). */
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
