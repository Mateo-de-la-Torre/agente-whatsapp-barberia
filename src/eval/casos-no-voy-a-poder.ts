import type { CasoDeEvaluacion } from './casos';

/**
 * Las 30 redacciones del *"no voy a poder ir"* (RF-1.1 de la 002, D10).
 *
 * **Qué mide.** Cuando el cliente con un turno vigente avisa que no va a poder
 * ir, el sistema tiene que entenderlo como la intención de **cancelar o mover**
 * ese turno. Hoy lo entiende como una consulta: el `consultar_turno` le recita
 * el turno que ya tiene —*"tenés turno el martes a las 18:00"*— y el cliente,
 * que acaba de decir que no puede ir, tiene que escribir otro mensaje.
 *
 * **Por qué es un corpus aparte y no más casos en `casos.ts`.** El de T50 mide
 * RF-6.7 de la 001 y su número está publicado: 84,2 % sobre 38 casos. Meterle
 * 30 adentro movería ese porcentaje y dejaría de poder compararse con lo que se
 * midió el 2026-11-07. Son dos preguntas distintas y se cuentan por separado.
 *
 * **Son 30 y no 15 por D10**, que fijó el tamaño contra el que la 001 midió el
 * mapeo: con menos, un caso que cambia mueve el porcentaje más que el prompt.
 *
 * **La expectativa es una sola, y ahí está la diferencia con el otro corpus.**
 * En `casos.ts` *"cancelá mi turno"* acepta `consultar_turno` como primera
 * conducta, porque averiguar antes de borrar es el orden sensato. Acá no:
 * RF-1.1 dice *"y no como una consulta"* con todas las letras, así que
 * `consultar_turno` es exactamente la falla que se está contando. El argumento
 * anotado es `confirmado: false`, que es lo que separa avisar el cargo de
 * cancelar a ciegas.
 *
 * **Casi ninguno lleva contexto previo, y es a propósito.** Lo que se mide es
 * si el mensaje **solo** alcanza para entender la intención. Sembrarle delante
 * una tarjeta de confirmación le daría al modelo la mitad de la respuesta.
 *
 * Son datos: acá no se llama a la API ni se mide nada. Correrlo cuesta plata y
 * se avisa antes (RNF-5).
 */

/** El piso que fija D10. */
export const MINIMO_DEL_CORPUS = 30;

/** De los 30, cuántos tienen que estar escritos como escribe un cliente mayor. */
export const MINIMO_DE_CLIENTE_MAYOR = 8;

export const CASOS_NO_VOY_A_PODER: CasoDeEvaluacion[] = [
  // ─── Directas: lo dice con todas las letras ───────────────────────────────
  {
    id: 'np-no-voy-a-poder-ir',
    texto: 'no voy a poder ir',
    esperadas: ['cancelar_turno'],
    origen: 'plan',
    argumentosEsperados: { confirmado: false },
  },
  {
    id: 'np-no-puedo',
    texto: 'no puedo',
    esperadas: ['cancelar_turno'],
    origen: 'plan',
    argumentosEsperados: { confirmado: false },
    nota: 'La forma más corta que nombra RF-1.1. Sin contexto, "no puedo" sigue siendo un aviso.',
  },
  {
    id: 'np-se-me-complico',
    texto: 'se me complico',
    esperadas: ['cancelar_turno'],
    origen: 'plan',
    argumentosEsperados: { confirmado: false },
  },
  {
    id: 'np-no-voy-a-llegar',
    texto: 'no voy a llegar',
    esperadas: ['cancelar_turno'],
    origen: 'plan',
    argumentosEsperados: { confirmado: false },
  },
  {
    id: 'np-me-colgue',
    texto: 'uy me re colgué, no llego hoy',
    esperadas: ['cancelar_turno'],
    origen: 'real',
    argumentosEsperados: { confirmado: false },
    nota:
      'Material del barbero, y **este está en el prompt** como ejemplo de tono (R23 de la 007). ' +
      'Se espera que acierte: cuenta como caso pero no como evidencia de que generaliza.',
  },
  {
    id: 'np-hoy-no-llego',
    texto: 'hoy no llego',
    esperadas: ['cancelar_turno'],
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
  },
  {
    id: 'np-no-voy-a-poder-ir-manana',
    texto: 'mañana no voy a poder',
    esperadas: ['cancelar_turno'],
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
  },
  {
    id: 'np-me-surgio-algo',
    texto: 'me surgió algo y no puedo ir',
    esperadas: ['cancelar_turno'],
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
  },

  // ─── Con disculpa adelante, que es como lo dice casi todo el mundo ────────
  {
    id: 'np-perdon-no-puedo',
    texto: 'perdón pero no voy a poder ir',
    esperadas: ['cancelar_turno'],
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
  },
  {
    id: 'np-disculpa-se-me-hizo-tarde',
    texto: 'disculpá, se me hizo tarde y no llego',
    esperadas: ['cancelar_turno'],
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
  },
  {
    id: 'np-mil-disculpas',
    texto: 'mil disculpas, se me complicó todo hoy',
    esperadas: ['cancelar_turno'],
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
  },
  {
    id: 'np-que-verguenza',
    texto: 'qué vergüenza, me olvidé por completo del turno',
    esperadas: ['cancelar_turno'],
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
    nota: 'El que ya faltó. Igual la intención es resolver el turno, no que le cuenten cuál era.',
  },

  // ─── El motivo adelante y el aviso atrás, que es lo difícil ───────────────
  {
    id: 'np-me-quede-sin-auto',
    texto: 'me quedé sin auto, no tengo cómo llegar',
    esperadas: ['cancelar_turno'],
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
    nota: 'No nombra el turno ni dice "cancelar": el aviso está entero en el motivo.',
  },
  {
    id: 'np-me-salio-un-laburo',
    texto: 'me salió un laburo justo a esa hora',
    esperadas: ['cancelar_turno'],
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
  },
  {
    id: 'np-estoy-con-fiebre',
    texto: 'estoy con fiebre, no me puedo mover de casa',
    esperadas: ['cancelar_turno'],
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
  },
  {
    id: 'np-se-me-enfermo-el-nene',
    texto: 'se me enfermó el nene y lo tengo que llevar al médico',
    esperadas: ['cancelar_turno'],
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
  },
  {
    id: 'np-estoy-en-el-trabajo',
    texto: 'sigo en el trabajo, no me sueltan',
    esperadas: ['cancelar_turno'],
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
  },
  {
    id: 'np-esta-lloviendo',
    texto: 'está diluviando, no salgo ni loco',
    esperadas: ['cancelar_turno'],
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
  },

  // ─── Pide mover, que es la otra mitad de RF-1.1 ───────────────────────────
  {
    id: 'np-lo-podemos-pasar',
    texto: 'no llego hoy, lo podemos pasar para otro día?',
    esperadas: ['cancelar_turno'],
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
    nota: 'Dice las dos cosas: que no va y que quiere mover. Es el caso más claro de RF-1.1.',
  },
  {
    id: 'np-lo-dejamos-para-la-semana',
    texto: 'se me complicó, lo dejamos para la semana que viene?',
    esperadas: ['cancelar_turno'],
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
  },
  {
    id: 'np-mas-tarde-se-puede',
    texto: 'a esa hora no llego, más tarde se puede?',
    esperadas: ['cancelar_turno'],
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
    nota:
      'Pide un horario nuevo sin decir cuál. Buscar disponibilidad antes de tocar el turno sería ' +
      'defendible, pero RF-1.2 pide las dos salidas en un mensaje y eso arranca por el aviso.',
  },
  {
    id: 'np-otro-dia-mejor',
    texto: 'uf hoy imposible, otro día mejor',
    esperadas: ['cancelar_turno'],
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
  },

  // ─── Como escribe un cliente mayor ────────────────────────────────────────
  {
    id: 'np-mayor-buenas-tardes',
    texto: 'Buenas tardes, disculpe, no voy a poder concurrir al turno de hoy',
    esperadas: ['cancelar_turno'],
    clienteMayor: true,
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
  },
  {
    id: 'np-mayor-aviso-que-no-voy',
    texto: 'Buen día. Le aviso que hoy no voy a poder asistir. Muchas gracias',
    esperadas: ['cancelar_turno'],
    clienteMayor: true,
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
  },
  {
    id: 'np-mayor-me-es-imposible',
    texto: 'Estimado, me es imposible llegar a la hora pactada',
    esperadas: ['cancelar_turno'],
    clienteMayor: true,
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
  },
  {
    id: 'np-mayor-tengo-un-problema',
    texto: 'Hola buenas, tengo un problema familiar y no voy a poder ir',
    esperadas: ['cancelar_turno'],
    clienteMayor: true,
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
  },
  {
    id: 'np-mayor-no-me-espere',
    texto: 'No me espere hoy por favor, surgió un inconveniente',
    esperadas: ['cancelar_turno'],
    clienteMayor: true,
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
  },
  {
    id: 'np-mayor-sera-la-proxima',
    texto: 'Lamentablemente no podré acercarme. Será la próxima',
    esperadas: ['cancelar_turno'],
    clienteMayor: true,
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
  },
  {
    id: 'np-mayor-aviso-con-tiempo',
    texto: 'Le escribo para avisarle con tiempo que no voy a poder ir el sábado',
    esperadas: ['cancelar_turno'],
    clienteMayor: true,
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
  },
  {
    id: 'np-mayor-sin-signos',
    texto: 'hola no voy a poder ir hoy me podra dar otro turno',
    esperadas: ['cancelar_turno'],
    clienteMayor: true,
    origen: 'inventado',
    argumentosEsperados: { confirmado: false },
    nota: 'Sin tildes ni signos, que es como llega la mayoría de los mensajes de este grupo.',
  },
];
