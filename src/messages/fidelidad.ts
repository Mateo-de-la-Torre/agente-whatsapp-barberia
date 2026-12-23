import type { DatosDeLaLlamada } from './datos-de-la-salida';

/**
 * El guardia: las cifras que el texto afirma contra las que los hechos pueden
 * mostrar (RF-3.2, RNF-2).
 *
 * **Es la pieza que sostiene el principio 3 de la constitución** —*"nunca
 * inventar disponibilidad, precios ni políticas"*— y es la única de la spec que
 * lo vuelve **verificable**. Hasta hoy el principio se cumplía por
 * construcción: el texto era el molde, así que no había nada que verificar.
 * Desde que el modelo redacta (R19, R20) hay un texto que nadie escribió, y
 * esto es lo que lo mira antes de que salga.
 *
 * **Es código y no prompt, y eso es DT-5.** Pedirle a otro modelo que verifique
 * la redacción cuesta plata y latencia en el camino del cliente (RF-7), y un
 * verificador probabilístico no puede sostener un principio: la constitución
 * pide algo verificable, no algo que casi siempre acierta.
 *
 * ---
 *
 * **La regla, y es la que contesta la duda abierta de la spec** —*"¿cómo
 * distingue el guardia un precio de un «40 min»?"*—: **no distingue por forma,
 * distingue por respaldo.** Un *"40 min"* está bien si los hechos traen
 * `duracionTexto: "40 min"` y está mal si traen `"70 min"`. Lo único que se
 * pregunta es si el sistema puede mostrar de dónde salió ese número.
 *
 * ```
 * sinRespaldo = afirmaciones(texto) - respaldo(hechos)
 * vacío -> ok      ·      algo -> falla, y sale el molde (DT-6)
 * ```
 *
 * **Rechaza el mensaje entero y no corrige el dato** (DT-6): un texto parcheado
 * afirma algo que nadie escribió y que ningún test cubre. El molde ya es
 * correcto por construcción, así que el costo de rechazar es volver al
 * comportamiento de hoy.
 *
 * ---
 *
 * **Las formas son cinco y no cuatro, y conviene saber por qué.** La tabla del
 * plan enumera cuatro —horas, precios, duraciones y días en palabras— y el
 * porcentaje entra como quinta por el *Hecho cuando* de **R10**: *"los dos
 * viajan en las salidas que traen penalidad, el guardia de R16 **los va a poder
 * leer**"*. Los dos son `montoEnPesos` y `porcentajeTexto`, y D10 los agregó a
 * la lista blanca con ese único propósito. Sin leer el porcentaje, el aviso de
 * cancelación —el mensaje que D9 dejó sin término de la línea, y que la 002 va a
 * mandar **sin botones**— tendría el monto cuidado y el porcentaje libre.
 * Medido sobre los veintisiete mensajes de R14, leerlo no cuesta nada del lado
 * que el guardia mira: rechaza dos moldes más, la propuesta y el turno
 * confirmado, y los dos son **deterministas** (ver `linea.ts`).
 *
 * **Todo número que no caiga en una de las cinco no se mira.** El guardia no
 * adivina, y mirar de más tampoco es gratis: el costo de leer un número que no
 * es una afirmación es rechazar un texto correcto. Las *"4 horas"* de la
 * política, el número de la dirección, un teléfono y una fecha en castellano
 * —*"el 9 de diciembre"*, que ningún texto escribe— quedan afuera a propósito,
 * y hay un test por cada uno.
 *
 * **Lo que sigue sin cubrir, dicho acá.** Una política inventada en prosa
 * —*"podés cancelar hasta dos horas antes"* cuando son cuatro— no la agarra,
 * porque no es una cifra con forma reconocible. Eso lo ve el juez, que corre
 * después y no en el camino del cliente.
 *
 * ---
 *
 * **La clave lleva el tipo adelante** —`precio:17000`, `duracion:40`— y no es
 * decoración: sin el tipo, un *"$40"* quedaría respaldado por un
 * `duracionTexto: "40 min"`. Es lo mismo escrito y no es el mismo dato.
 *
 * **El respaldo se arma pasando los valores renderizados por el mismo
 * extractor que lee el texto.** Es la conclusión de DT-4 llevada hasta el
 * final: si los hechos se normalizaran por un camino propio, las dos mitades
 * podrían derivar y el guardia fallaría contra una de las dos formas de
 * escribir un precio. Acá hay **un solo normalizador**, así que un hecho
 * respalda exactamente lo que su propia forma renderizada afirma. Un efecto de
 * eso: los números crudos —`precio: 17000`, `duracionMin: 40`— no respaldan
 * nada, que es justo lo que DT-4 quería.
 *
 * **Qué perdona el normalizador, y por qué.** Pasa todo a minúsculas, saca las
 * tildes, completa la hora a dos dígitos y saca el punto de los miles. Un
 * *"9:20"*, un *"miercoles"* o un *"$17000"* son la misma cifra escrita de otra
 * manera: eso es tono y ortografía, no una falla de fidelidad, y rechazarlos
 * sería mandar al molde un texto que dice la verdad.
 *
 * **La duración acepta las dos formas, y es una deuda que R9 dejó escrita.** En
 * los textos hay un *"40 min"* —cinco lugares— y un *"dura 40 minutos"* —uno,
 * que es la situación `precio` del corpus, medida y puntuada 5/5—. Los hechos
 * llevan la corta. Si el guardia aceptara solo esa, rechazaría la única
 * situación del corpus que hoy saca el puntaje más alto.
 *
 * ---
 *
 * Función **pura**: sin base, sin reloj y sin red. No importa nada más que el
 * tipo de los hechos, así que no hay de dónde leer un instante: el día en
 * palabras llega ya resuelto, escrito por `en-palabras.ts` del lado de los
 * hechos y por el molde o el modelo del lado del texto.
 */

/**
 * Lo que el guardia decidió, con la forma que el juez espera.
 *
 * Es `Fidelidad` de `src/eval/juez.ts` **sin importarla**: `src/messages/` no
 * depende de `src/eval/`, y la compatibilidad la cumple por estructura. Eso es
 * lo que le permitió a R17 cambiar una línea del CLI —la que aprobaba todo
 * porque *"el molde es correcto por construcción"*— y nada más.
 * `tests/messages/fidelidad.test.ts` tiene el test que ata las dos formas.
 */
export interface VeredictoDeFidelidad {
  veredicto: 'ok' | 'falla';
  /** Las claves del texto que ningún hecho puede mostrar. */
  sinRespaldo: string[];
}

/** Los siete nombres, sin tilde: el normalizador ya las sacó de los dos lados. */
const DIAS_SIN_TILDE = 'lunes|martes|miercoles|jueves|viernes|sabado|domingo';

/**
 * Una de las formas que el sistema sabe escribir.
 *
 * El tipo va en la clave y la forma dice cómo se la encuentra. Están en una
 * lista y no en un `if` encadenado porque hay tres maneras de escribir una hora
 * y dos de escribir una duración, y todas tienen que llegar a la misma clave.
 */
interface UnaForma {
  tipo: 'hora' | 'precio' | 'duracion' | 'porcentaje' | 'dia';
  forma: RegExp;
  valor: (encontrado: RegExpMatchArray) => string;
}

const LAS_FORMAS: UnaForma[] = [
  // La hora como la escriben los moldes: "11:00", y "9:20" completada a dos
  // dígitos para que coincida con el "09:20" que traen los hechos.
  { tipo: 'hora', forma: /\b(\d{1,2}):(\d{2})\b/g, valor: (m) => `${aDosDigitos(m[1])}:${m[2]}` },

  // La hora pelada, que es la que una persona escribe: "a las 16", "de las 16".
  // El `(?![:\d])` es lo que evita contar "a las 16:40" dos veces.
  { tipo: 'hora', forma: /\blas (\d{1,2})(?![:\d])/g, valor: (m) => `${aDosDigitos(m[1])}:00` },

  // "16 hs", "16h". El `\b` del final es lo que deja afuera a "4 horas", que es
  // la anticipación de la política y no una hora del día.
  { tipo: 'hora', forma: /\b(\d{1,2})\s?hs?\b/g, valor: (m) => `${aDosDigitos(m[1])}:00` },

  // El precio con el punto de los miles de `enPesos`, o sin él.
  {
    tipo: 'precio',
    forma: /\$\s?(\d{1,3}(?:\.\d{3})+|\d+)/g,
    valor: (m) => m[1].replace(/\./g, ''),
  },

  // Las dos formas de la duración: la corta de los hechos y la de la oración.
  { tipo: 'duracion', forma: /\b(\d{1,3})\s?min(?:utos?)?\b/g, valor: (m) => m[1] },

  // El porcentaje de la penalidad, con el espacio que escribe `porcentajeTexto`
  // o sin él.
  { tipo: 'porcentaje', forma: /\b(\d{1,3})\s?%/g, valor: (m) => m[1] },

  // Los días, en las formas que `diaEnPalabras` sabe producir. "mañana" no se
  // cuenta cuando viene de franja —"a la mañana no me queda nada"—, que es la
  // única trampa del castellano que estas formas tienen.
  { tipo: 'dia', forma: /\bhoy\b/g, valor: () => 'hoy' },
  { tipo: 'dia', forma: /(?<!la )\bmanana\b/g, valor: () => 'manana' },
  { tipo: 'dia', forma: new RegExp(`\\b(${DIAS_SIN_TILDE})\\b`, 'g'), valor: (m) => m[1] },

  // El día con su número, que `diaEnPalabras` escribe cuando el nombre solo ya
  // no ubica —"el sábado 5"—. El `(?!\s*:)` es lo que impide leer el 11 de "el
  // martes 11:00" como el número del día: ahí el 11 es la hora.
  {
    tipo: 'dia',
    forma: new RegExp(`\\b(${DIAS_SIN_TILDE})\\s+(\\d{1,2})\\b(?!\\s*:)`, 'g'),
    valor: (m) => `${m[1]} ${m[2]}`,
  },
];

/**
 * Las cifras que un texto afirma, normalizadas.
 *
 * Exportada porque es la mitad que se puede probar sola —lo que el guardia
 * **no** mira se fija sin armar un solo hecho— y porque R17 necesita saber qué
 * forma generó un rechazo para poder decidir si alguna hay que dejar de mirar.
 */
export function afirmaciones(texto: string): Set<string> {
  const plano = aLaFormaComun(texto);
  const dichas = new Set<string>();

  for (const { tipo, forma, valor } of LAS_FORMAS) {
    for (const encontrado of plano.matchAll(forma)) dichas.add(`${tipo}:${valor(encontrado)}`);
  }

  return dichas;
}

/**
 * Qué puede mostrar cada campo de los hechos.
 *
 * **El `Record` es el candado**, y es el mismo que usa el test de los diecisiete
 * códigos: un campo nuevo en `DatosDeLaLlamada` no compila hasta que alguien
 * diga qué cifra muestra, aunque la respuesta sea *"ninguna"*. Sin eso, el día
 * que un campo entre a la lista blanca el guardia lo ignoraría en silencio y
 * empezaría a rechazar textos correctos —que es exactamente lo que R9 vio venir
 * con `ultimaFechaDia`, y por eso ese campo existe—.
 *
 * Cada entrada devuelve **valores renderizados**, no claves: las claves las
 * saca `afirmaciones`, que es el único normalizador.
 */
type QueMuestra = (hechos: DatosDeLaLlamada) => string[];

const LO_QUE_MUESTRA: Record<keyof DatosDeLaLlamada, QueMuestra> = {
  // Un nombre no es una cifra.
  nombre: () => [],
  servicio: (hechos) =>
    hechos.servicio === undefined
      ? []
      : [hechos.servicio.precioEnPesos, hechos.servicio.duracionTexto],
  servicios: (hechos) =>
    (hechos.servicios ?? []).flatMap((servicio) => [
      servicio.precioEnPesos,
      servicio.duracionTexto,
    ]),
  turno: (hechos) =>
    hechos.turno === undefined
      ? []
      : [
          hechos.turno.hora,
          hechos.turno.dia,
          hechos.turno.diaConNumero,
          hechos.turno.precioEnPesos,
          hechos.turno.duracionTexto,
        ],
  // Los mismos cinco del turno, por cada uno de los que tiene (RF-7.3). Sin
  // esta entrada, el texto que nombra el segundo turno se bloquea entero: es
  // la mitad del requisito que vive en este archivo.
  turnos: (hechos) =>
    (hechos.turnos ?? []).flatMap((turno) => [
      turno.hora,
      turno.dia,
      turno.diaConNumero,
      turno.precioEnPesos,
      turno.duracionTexto,
    ]),
  horarios: (hechos) =>
    (hechos.horarios ?? []).flatMap((hora) => [hora.hora, hora.dia, hora.diaConNumero]),
  // Los dos de D10. El cero también viaja, así que "$0" queda respaldado.
  penalidad: (hechos) =>
    hechos.penalidad === undefined
      ? []
      : [hechos.penalidad.montoEnPesos, hechos.penalidad.porcentajeTexto],
  // La hora que el cliente escribió: el texto la nombra para decirle que no la
  // tiene (T52d), así que tiene que poder respaldarla.
  pedida: (hechos) => (hechos.pedida === undefined ? [] : [hechos.pedida]),
  alternativa: (hechos) =>
    hechos.alternativa === undefined
      ? []
      : [hechos.alternativa.hora, hechos.alternativa.dia, hechos.alternativa.diaConNumero],
  // Los indicadores son booleanos: no hay cifra que mostrar.
  escrituraConfirmada: () => [],
  pedidaEstaLibre: () => [],
  primeraOfertaDeLaSesion: () => [],
  // Los dos de las salidas del aviso (002, RF-1.2) tampoco muestran una cifra,
  // y conviene saber qué queda sin cubrir: que mover pague el mismo cargo es
  // **prosa**, así que un *"cambiarlo no te cuesta nada"* pasa por acá sin que
  // el guardia lo vea. Es el mismo límite que la política inventada de arriba,
  // y lo ve el juez. Lo que el guardia sí cuida es el monto, que viaja por
  // `penalidad` y sale una sola vez en el texto.
  sePuedeMover: () => [],
  moverCuestaLoMismo: () => [],
  // La fecha en números no la escribe ningún texto —para eso está la de al
  // lado— así que no respalda nada.
  ultimaFecha: () => [],
  ultimaFechaDia: (hechos) => (hechos.ultimaFechaDia === undefined ? [] : [hechos.ultimaFechaDia]),
  ultimaFechaDiaConNumero: (hechos) =>
    hechos.ultimaFechaDiaConNumero === undefined ? [] : [hechos.ultimaFechaDiaConNumero],
};

function respaldo(hechos: DatosDeLaLlamada | undefined): Set<string> {
  const puede = new Set<string>();
  if (hechos === undefined) return puede;

  for (const mostrar of Object.values(LO_QUE_MUESTRA)) {
    for (const renderizado of mostrar(hechos)) {
      for (const clave of afirmaciones(renderizado)) puede.add(clave);
    }
  }

  return puede;
}

/**
 * El guardia (RF-3.2).
 *
 * `hechos` puede no estar, y entonces no hay nada que respalde una cifra. No es
 * un borde raro: es RF-4.5 del otro lado —un mensaje sin hechos no se redacta—
 * y acá queda contestado igual, porque una función pura no se puede apoyar en
 * que alguien la llame bien.
 */
export function fidelidad(
  texto: string,
  hechos: DatosDeLaLlamada | undefined,
): VeredictoDeFidelidad {
  const puede = respaldo(hechos);
  const sinRespaldo = [...afirmaciones(texto)].filter((clave) => !puede.has(clave));

  if (sinRespaldo.length === 0) return { veredicto: 'ok', sinRespaldo: [] };

  return { veredicto: 'falla', sinRespaldo };
}

/** Minúsculas y sin tildes, de los dos lados de la comparación. */
function aLaFormaComun(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/** "9" → "09": la hora de los hechos siempre viene con los dos dígitos. */
function aDosDigitos(hora: string): string {
  return hora.padStart(2, '0');
}
