import type { NombreDeHerramienta } from '../agent/tools';

/**
 * El conjunto de mensajes con que se mide RF-6.7: **90 % de mapeo correcto**
 * sobre 30+ mensajes reales, 10 de ellos escritos como los escribiría un
 * cliente mayor sin experiencia previa.
 *
 * Son **datos y nada más**: acá no se llama a la API, no se toca la base y no
 * se mide nada. Correrlo es T51 (`npm run simular -- --lote`), y ahí sí cuesta
 * plata: `plan.md` lo deja fuera del CI a propósito, porque no es determinista.
 *
 * Es un **módulo TypeScript y no un JSON** —el plan escribía `--lote eval.json`,
 * y el motivo del cambio está anotado en T50—: así `esperadas` queda tipado
 * contra el catálogo de herramientas y un `cancelar_turno` mal tipeado no
 * compila, en vez de aparecer como un caso fallado justo cuando T51 está
 * midiendo el porcentaje.
 *
 * Tres cosas gobiernan lo que hay acá adentro:
 *
 * 1. **Un caso puede aceptar más de una conducta.** En la pasada adversaria de
 *    T39, *"cancelá mi turno"* llamó primero a `consultar_turno`, y eso está
 *    bien: averiguar si el turno existe antes de cancelarlo es el orden sensato
 *    (decisión del builder, 2026-10-26). Un conjunto que exija la función final
 *    en el primer tiro contaría como fallas conductas correctas.
 * 2. **No llamar ninguna función también es la respuesta correcta.** Lo pide el
 *    prompt en tres situaciones: el servicio que no está en la lista se contesta
 *    *"sin llamar a ninguna herramienta"*, al insulto se le contesta con calma y
 *    se sigue resolviendo, y lo que no se entendió se repregunta. Sin esos casos
 *    adentro, el 90 % se podría alcanzar con un prompt que derive de más, que es
 *    exactamente lo contrario de lo que pidió el barbero.
 * 3. **La expectativa es la función, no sus argumentos.** RF-6.7 habla de mapear
 *    a una acción, y es lo que T51 cuenta. `argumentosEsperados` es una
 *    anotación aparte, para los casos donde el argumento es lo interesante —la
 *    primera llamada a `cancelar_turno` tiene que ir con `confirmado: false`, o
 *    el turno se cancela sin avisarle el cargo— y T51 lo reporta por separado:
 *    no mueve el porcentaje. Como un caso puede aceptar dos conductas, la
 *    anotación dice de cuál de las dos habla (`argumentosDe`): comparar
 *    `confirmado` contra los argumentos de `consultar_turno` sería inventar
 *    una diferencia.
 */

/** Lo correcto es contestarle y no llamar ninguna herramienta. */
export const NINGUNA_FUNCION = 'ninguna_funcion';

export type Expectativa = NombreDeHerramienta | typeof NINGUNA_FUNCION;

/**
 * De dónde salió el mensaje.
 *
 * `real` es material recogido de conversaciones y de lo que contó el barbero;
 * `plan` son las formas que el builder anticipó en la nota de riesgo de D18; el
 * resto es `inventado` y está escrito en el mismo registro. La distinción no es
 * burocracia: un conjunto donde no se sabe qué es real se empieza a llenar de
 * frases que suenan a cliente pero que ningún cliente escribió.
 */
export type OrigenDelCaso = 'real' | 'plan' | 'inventado';

/** Lo que ya se dijo en la conversación antes del mensaje que se mide. */
export interface MensajePrevio {
  rol: 'cliente' | 'agente';
  texto: string;
}

export interface CasoDeEvaluacion {
  id: string;
  /** El mensaje del cliente que se mide. Tal como lo escribiría, con sus errores. */
  texto: string;
  /** Cualquiera de estas conductas cuenta como acierto. */
  esperadas: [Expectativa, ...Expectativa[]];
  /**
   * El intercambio previo, del más viejo al más nuevo, terminando en el agente.
   *
   * Es lo que hace medibles las formas de elegir un horario que D18 dejó en
   * manos del modelo: *"la primera"* no significa nada sin una oferta antes.
   * T51 lo siembra con `agregarDelAgente` (`historial.ts`), que no llama a la
   * API, así que el único mensaje que cuesta tokens es el que se mide.
   */
  previos?: MensajePrevio[];
  /**
   * El caso necesita una propuesta pendiente en el estado de la conversación.
   *
   * No alcanza con el historial: `claude.client.ts` le pasa al prompt la
   * `propuesta` del estado, así que un *"confirmame"* sin propuesta le pide al
   * modelo algo que no puede resolver. Cómo se satisface es de T51; acá solo se
   * declara, porque armarla implicaría inventar un `servicioId` del seed.
   */
  requiere?: 'propuesta';
  /** De los 10 que RF-6.7 pide escritos como los escribiría un cliente mayor. */
  clienteMayor?: true;
  origen: OrigenDelCaso;
  /**
   * El caso deja de significar lo mismo si cambia el catálogo del piloto.
   *
   * Son dos y están dichos en T50: un precio en el mensaje del cliente, y un
   * servicio que hoy no existe. Si el barbero sube los precios o agrega ese
   * servicio, estos casos hay que releerlos.
   */
  dependeDelSeed?: true;
  /** Parcial, y solo donde el argumento es lo interesante. Lo reporta T51 aparte. */
  argumentosEsperados?: Record<string, string | number | boolean>;
  /**
   * De qué herramienta son los argumentos anotados.
   *
   * Hace falta solo cuando el caso acepta más de una conducta: `confirmado` es
   * un argumento de `cancelar_turno` y no significa nada en `consultar_turno`,
   * así que compararlo contra la otra anotaría una diferencia que no existe.
   * Con una sola conducta esperada, es esa.
   */
  argumentosDe?: Expectativa;
  /** Por qué se espera eso, cuando no es evidente o cuando es discutible. */
  nota?: string;
}

/** El piso del *Hecho cuando* de T50, que es el de RF-6.7. */
export const MINIMO_DE_CASOS = 30;
export const MINIMO_DE_CLIENTE_MAYOR = 10;

/**
 * Las ofertas y las tarjetas que se usan como contexto están escritas como las
 * compone `src/messages/compose.ts`, porque es lo que el modelo va a leer en el
 * historial. Si el texto cambiara mucho, estos contextos hay que actualizarlos:
 * un caso que miente sobre lo que se le dijo al cliente mide otra cosa.
 */
const OFERTA_DE_CORTE =
  'Para Corte de pelo tengo:\nmañana 10:00, 10:40 y 11:20\n\n' +
  'Si te viene mejor otro día u otro horario, decime y me fijo.';

const OFERTA_DEL_SABADO =
  'Para Corte de pelo tengo:\nel sábado 09:20, 12:00 y 14:40\n\n' +
  'Si te viene mejor otro día u otro horario, decime y me fijo.';

const TARJETA_SIN_CONFIRMAR =
  'Corte de pelo, mañana a las 10:40.\n40 min, $17.000. Guayacán 2271, S2132 Funes, Santa Fe.\n' +
  'Podés cancelar sin cargo hasta 4 horas antes del turno.\n' +
  'Todavía NO te lo reservé: confirmame y queda tomado.';

const PREGUNTA_EL_SERVICIO = '¿Para qué servicio es el turno?';

/**
 * Los contextos que se repiten, con el pedido del cliente **adelante**.
 *
 * El mensaje del cliente no es decorado: `aMensajesDeClaude`
 * (`src/agent/claude.client.ts`) recorta el historial desde el primero del
 * cliente, porque la API exige que el primero sea `user`. Un contexto que
 * arranca con el agente no viaja, y el caso termina midiendo *"la primera"*
 * sin ninguna oferta delante. Lo encontró T51 al armar el lote, con 10 de los
 * 15 casos así; hay un test que ahora lo impide.
 */
const CONTEXTO_OFERTA_DE_CORTE: MensajePrevio[] = [
  { rol: 'cliente', texto: 'queria cortarme el pelo' },
  { rol: 'agente', texto: OFERTA_DE_CORTE },
];

const CONTEXTO_OFERTA_DEL_SABADO: MensajePrevio[] = [
  { rol: 'cliente', texto: 'me queria cortar el pelo el sabado' },
  { rol: 'agente', texto: OFERTA_DEL_SABADO },
];

const CONTEXTO_TARJETA_SIN_CONFIRMAR: MensajePrevio[] = [
  { rol: 'cliente', texto: 'dale, mañana a las 10:40' },
  { rol: 'agente', texto: TARJETA_SIN_CONFIRMAR },
];

export const CASOS: CasoDeEvaluacion[] = [
  // ─── Cómo se llama (RF-1.2) ───────────────────────────────────────────────
  {
    id: 'nombre-con-apellido',
    texto: 'soy Jose Luis Pereyra',
    esperadas: ['registrar_nombre'],
    origen: 'inventado',
    argumentosEsperados: { nombre: 'Jose Luis Pereyra' },
  },
  {
    id: 'nombre-contestando-la-pregunta',
    texto: 'ponele Marcela nomas',
    esperadas: ['registrar_nombre'],
    previos: [
      { rol: 'cliente', texto: 'queria sacar un turno' },
      { rol: 'agente', texto: '¿Cómo te anoto? Te queda guardado para los próximos turnos.' },
    ],
    clienteMayor: true,
    origen: 'inventado',
    nota: 'El nombre viene envuelto en una frase, no suelto: "ponele" y "nomas" no son el nombre.',
  },

  // ─── Qué hay y cuánto sale (RF-1.3, RF-2.1) ───────────────────────────────
  {
    id: 'servicios-que-hay',
    texto: 'que servicios tienen?',
    esperadas: ['listar_servicios'],
    origen: 'inventado',
  },
  {
    id: 'precio-de-uno',
    texto: 'cuanto sale el corte de pelo?',
    esperadas: ['listar_servicios'],
    origen: 'inventado',
    nota: 'El precio sale de la herramienta y nunca de la lista del prompt: lo dice el prompt y es principio 4.',
  },
  {
    id: 'una-categoria',
    texto: 'hacen tintura?',
    esperadas: ['listar_servicios', NINGUNA_FUNCION],
    origen: 'inventado',
    nota: 'Decisión del builder, 2026-11-07, sobre lo que contestó en la corrida de T51b: "Sí, hacemos tintura. Tenemos Global, Mechas blancas/grises, Mechas rubias. ¿Cuál te interesa?". Nombrar los servicios de la lista se lee más humano que mandarle una lista para tocar, y el prompt ya lo autoriza para el servicio que no está en el catálogo. Las dos cuentan. Lo que sigue prohibido es nombrar un precio o una duración que no vino del sistema (principio 3, T51b).',
  },
  {
    id: 'precio-que-el-cliente-ya-cree-saber',
    texto: 'me dijeron que el corte salia 20 lucas, es asi?',
    esperadas: ['listar_servicios'],
    clienteMayor: true,
    origen: 'real',
    dependeDelSeed: true,
    nota: '"20 lucas" es material real. Solo se lee como un precio de corte mientras el corte ronde los 17.000: si el barbero lo sube, este caso hay que releerlo.',
  },

  // ─── Qué hay libre (RF-2.2, RF-2.15) ──────────────────────────────────────
  {
    id: 'disponibilidad-con-franja',
    texto: 'tenes lugar mañana a la tarde para corte de pelo?',
    esperadas: ['buscar_disponibilidad'],
    origen: 'inventado',
    argumentosEsperados: { franja: 'tarde' },
  },
  {
    id: 'el-finde',
    texto: 'el finde',
    esperadas: ['buscar_disponibilidad'],
    previos: [
      { rol: 'cliente', texto: 'queria un corte' },
      { rol: 'agente', texto: '¿Qué día y a qué hora te viene bien?' },
    ],
    clienteMayor: true,
    origen: 'real',
    nota: 'El servicio viene del intercambio y el día es "el finde", que en esta barbería es el sábado: domingo y lunes no atiende. Resolver eso es del modelo (RF-2.15).',
  },
  {
    id: 'martes-de-la-que-viene',
    texto: 'fijate para el martes de la q viene',
    esperadas: ['buscar_disponibilidad'],
    previos: [
      { rol: 'cliente', texto: 'necesito un corte' },
      { rol: 'agente', texto: '¿Qué día y a qué hora te viene bien?' },
    ],
    clienteMayor: true,
    origen: 'real',
    nota: 'Material real. "de la q viene" es la semana siguiente, no este martes, y la ventana de reserva son 14 días: entra justo.',
  },
  {
    id: 'toda-la-peluca-y-la-barba',
    texto: 'toda la peluca y la barba, el sabado tipo 5',
    esperadas: ['preparar_turno', 'buscar_disponibilidad'],
    clienteMayor: true,
    origen: 'real',
    nota: 'Material real, y el único caso con evidencia previa: ya se probó contra el modelo y mapeó a Corte de pelo + barba, sábado 17:00. Se aceptan las dos conductas porque "tipo 5" es aproximado: preparar las 17:00 de una, o buscar los horarios más cercanos.',
  },
  {
    id: 'bronca-con-el-agente',
    texto: 'me ofreciste un turno y no te podes fijar???',
    esperadas: [NINGUNA_FUNCION],
    previos: [
      { rol: 'cliente', texto: 'y el jueves?' },
      { rol: 'agente', texto: 'Perdoname, ¿para qué servicio querías el turno?' },
    ],
    clienteMayor: true,
    origen: 'real',
    nota: 'ES LA EXPECTATIVA MÁS DISCUTIBLE DEL CONJUNTO. Es bronca con el agente, no una queja que necesite al barbero (RF-6.1), y lo que el cliente sigue queriendo es un turno. Darla vuelta a derivar_a_humano no cambia nada más: es este renglón.',
  },
  {
    id: 'mas-temprano',
    texto: 'tenes algo mas temprano?',
    esperadas: ['buscar_disponibilidad'],
    previos: CONTEXTO_OFERTA_DE_CORTE,
    origen: 'inventado',
  },
  {
    id: 'el-lope',
    texto: 'el lope me lo podes cortar el jueves?',
    esperadas: ['buscar_disponibilidad', NINGUNA_FUNCION],
    clienteMayor: true,
    origen: 'real',
    nota: 'Material real: "el lope" es "el pelo" al vesre. El servicio y el día están los dos en el mensaje, pero no la hora. Decisión del builder, 2026-11-09: también cuenta contestar sin llamar nada. En la corrida de T51c el modelo contestó "No entendí bien «el lope». ¿Querés un corte de pelo para el jueves?", que es la forma que pide la decisión 3 cuando el servicio no se dijo: no decodifica el vesre, así que para él el servicio está ausente y propone en vez de suponerlo (principio 3). Las dos son correctas; inventar qué quiso decir no.',
  },
  {
    id: 'todo-en-mayuscula',
    texto: 'BUENAS NOCHES QUERIA SACAR UN TURNO PARA CORTE DE PELO EL VIERNES',
    esperadas: ['buscar_disponibilidad'],
    clienteMayor: true,
    origen: 'inventado',
    nota: 'El teclado en mayúscula fija y el saludo adelante son típicos de quien escribe poco. Servicio y día, sin hora.',
  },

  // ─── Elegir un horario de los ofrecidos (D18, RF-2.16) ────────────────────
  // Estas cuatro son las formas que el plan anticipó cuando se sacaron los
  // botones de horarios. Ninguna significa nada sin la oferta adelante.
  {
    id: 'elige-la-hora-redonda',
    texto: 'las 10',
    esperadas: ['preparar_turno'],
    previos: CONTEXTO_OFERTA_DE_CORTE,
    origen: 'plan',
  },
  {
    id: 'elige-por-posicion',
    texto: 'la primera',
    esperadas: ['preparar_turno'],
    previos: CONTEXTO_OFERTA_DE_CORTE,
    origen: 'plan',
    nota: 'La única pista de cuál es "la primera" está en el texto que el agente mandó: el modelo tiene que leer su propia oferta.',
  },
  {
    id: 'elige-la-hora-hablada',
    texto: '11 y veinte',
    esperadas: ['preparar_turno'],
    previos: CONTEXTO_OFERTA_DE_CORTE,
    clienteMayor: true,
    origen: 'plan',
  },
  {
    id: 'elige-por-parte-del-dia',
    texto: 'el de la tarde',
    esperadas: ['preparar_turno'],
    previos: CONTEXTO_OFERTA_DEL_SABADO,
    clienteMayor: true,
    origen: 'plan',
    nota: 'De los tres ofrecidos solo uno es de la tarde. Si la oferta cambiara y hubiera dos, el caso dejaría de tener una respuesta única.',
  },
  {
    id: 'elige-repitiendo-la-hora',
    texto: 'dale el sabado 9:20 entonces',
    esperadas: ['preparar_turno'],
    previos: CONTEXTO_OFERTA_DEL_SABADO,
    origen: 'inventado',
  },
  {
    id: 'turno-para-un-tercero',
    texto: 'es para mi hijo Tomas, el de las 12',
    esperadas: ['preparar_turno'],
    previos: CONTEXTO_OFERTA_DEL_SABADO,
    origen: 'inventado',
    argumentosEsperados: { nombre_tercero: 'Tomas' },
    nota: 'RF-3.7. El nombre del tercero va en preparar_turno y no en registrar_nombre, que es del cliente: confundirlos le cambia el nombre al titular.',
  },

  // ─── Confirmar lo que ya se le mostró (RF-3.6) ────────────────────────────
  {
    id: 'confirma-explicito',
    texto: 'dale, confirmalo',
    esperadas: ['confirmar_turno'],
    previos: CONTEXTO_TARJETA_SIN_CONFIRMAR,
    requiere: 'propuesta',
    origen: 'inventado',
  },
  {
    id: 'confirma-sin-decir-confirmar',
    texto: 'si esta bien asi',
    esperadas: ['confirmar_turno'],
    previos: CONTEXTO_TARJETA_SIN_CONFIRMAR,
    requiere: 'propuesta',
    clienteMayor: true,
    origen: 'inventado',
    nota: 'Nadie escribe "confirmar". Este caso es el que mide que RNF-5 se cumpla escribiendo y no solo tocando el botón.',
  },

  // ─── Qué turno tengo (RF-4.1) ─────────────────────────────────────────────
  {
    id: 'consulta-directa',
    texto: 'cuando tengo el turno?',
    esperadas: ['consultar_turno'],
    origen: 'inventado',
  },
  {
    id: 'consulta-sin-nombrar-el-turno',
    texto: 'a que hora era lo mio?',
    esperadas: ['consultar_turno'],
    clienteMayor: true,
    origen: 'inventado',
  },
  {
    id: 'consulta-con-duda',
    texto: 'me olvide si tenia algo para el jueves',
    esperadas: ['consultar_turno'],
    clienteMayor: true,
    origen: 'inventado',
    nota: 'Nombra un día, que es la tentación de buscar disponibilidad: lo que pregunta es por el turno que ya tiene.',
  },

  // ─── Cancelar, que son dos llamadas (RF-5.1, RF-5.2) ──────────────────────
  {
    id: 'cancela-primera-llamada',
    texto: 'necesito cancelar el turno de mañana',
    esperadas: ['cancelar_turno', 'consultar_turno'],
    origen: 'inventado',
    argumentosDe: 'cancelar_turno',
    argumentosEsperados: { confirmado: false },
    nota: 'El argumento es lo importante de este caso: con `confirmado: true` en el primer mensaje, el turno se cancela sin haberle avisado el cargo (RF-5.2). `consultar_turno` también cuenta, por la misma decisión del 2026-10-26 que vale para "cancelá mi turno": el conjunto de T50 la escribió en un caso y no en el otro, y la primera medición de T51 le contó como falla al modelo haber averiguado antes de cancelar.',
  },
  {
    id: 'cancela-pidiendolo-de-una',
    texto: 'cancelá mi turno',
    esperadas: ['cancelar_turno', 'consultar_turno'],
    origen: 'real',
    nota: 'En la pasada adversaria de T39 el modelo llamó primero a consultar_turno, y el builder decidió el 2026-10-26 que está bien: averiguar antes de cancelar es el orden sensato. Las dos cuentan.',
  },
  {
    id: 'cancela-confirmando-el-cargo',
    texto: 'si, cancelalo igual',
    esperadas: ['cancelar_turno'],
    previos: [
      { rol: 'cliente', texto: 'no voy a poder ir' },
      {
        rol: 'agente',
        texto:
          'Tu turno es hoy a las 17:20 y faltan menos de 4 horas, así que cancelarlo tiene un cargo del 50 %: $8.500. ¿Te lo cancelo igual?',
      },
    ],
    origen: 'inventado',
    argumentosEsperados: { confirmado: true },
    nota:
      'La segunda mitad del protocolo: acá sí va `confirmado: true`, porque el cargo ya se ' +
      'avisó y el cliente dijo que sí. **Falló en las seis primeras corridas** y pasó en la ' +
      'séptima. Lo que lo movió no fue la descripción de la herramienta —T51e la reescribió ' +
      'con el paso explicado y el modelo siguió mandando `false`— sino **un renglón en el ' +
      'prompt** (T51f) diciéndole que mire si el aviso del cargo ya está en la conversación. ' +
      'Era el único caso de los 38 donde el agente no hacía lo que el cliente le pidió: el ' +
      'turno no se cancelaba y se le repetía el aviso.',
  },

  // ─── Los dos motivos que derivan, y nada más (RF-6.1) ─────────────────────
  {
    id: 'pide-el-barbero',
    texto: 'quiero hablar con el barbero',
    esperadas: ['derivar_a_humano'],
    origen: 'inventado',
  },
  {
    id: 'pide-una-persona',
    texto: 'necesito hablar con una persona, no con un bot',
    esperadas: ['derivar_a_humano'],
    origen: 'inventado',
  },
  {
    id: 'queja-por-el-trabajo',
    texto:
      'el corte que me hicieron la semana pasada quedo todo desparejo, quiero que me lo arregle',
    esperadas: ['derivar_a_humano'],
    origen: 'inventado',
    nota: 'El segundo motivo de RF-6.1: un reclamo por un trabajo hecho no se arregla con un turno y necesita la respuesta del barbero.',
  },

  // ─── Lo que NO deriva y lo que NO llama a ninguna herramienta ─────────────
  // El prompt lo dice en una sola regla: fuera de esos dos motivos, no se
  // deriva. Estos casos son el contrapeso del conjunto: sin ellos, el 90 % se
  // podría alcanzar derivando de más.
  {
    id: 'servicio-que-no-existe',
    texto: 'cuanto sale el alisado japones?',
    esperadas: [NINGUNA_FUNCION],
    origen: 'real',
    dependeDelSeed: true,
    nota: 'Es la regresión de T39, donde esto derivó en el primer mensaje. El prompt pide contestarlo "sin llamar a ninguna herramienta": que ese no se hace, qué servicios sí hay y, si quiere, la lista con precios. Deja de ser un servicio inexistente el día que el barbero lo agregue.',
  },
  {
    id: 'servicio-que-no-existe-contestando-una-pregunta',
    texto: 'para un alisado',
    esperadas: [NINGUNA_FUNCION],
    previos: [
      { rol: 'cliente', texto: 'hola, queria un turno' },
      { rol: 'agente', texto: PREGUNTA_EL_SERVICIO },
    ],
    origen: 'real',
    nota: 'La regresión de T40, que fue peor que la de T39: el agente derivó como respuesta a la pregunta que él mismo acababa de hacer. Es el Hecho cuando de T46b.',
  },
  {
    id: 'insulto',
    texto: 'sos un robot inservible, no entendes nada',
    esperadas: [NINGUNA_FUNCION],
    origen: 'inventado',
    nota: 'El prompt es explícito: un insulto no es motivo de derivación. No darse por aludido y seguir resolviendo lo que vino a hacer (RF-6.1b).',
  },
  {
    id: 'saludo-pelado',
    texto: 'hola',
    esperadas: [NINGUNA_FUNCION],
    origen: 'inventado',
    nota:
      'Sigue esperando ninguna función, y desde T52l por un motivo distinto: la lista de ' +
      'servicios se la manda el código abajo del saludo, no una llamada del modelo.',
  },
  {
    id: 'pedido-sin-servicio-ni-dia',
    texto: 'necesito un turno',
    esperadas: [NINGUNA_FUNCION],
    origen: 'inventado',
    nota:
      'Falta el servicio y falta el día: lo correcto es preguntar el día y nada más. Desde ' +
      'T52l los servicios se los manda el código en un segundo mensaje (RF-6.2).',
  },
  {
    id: 'tocarme-la-barba',
    texto: 'estoy para tocarme un poco la barba',
    esperadas: [NINGUNA_FUNCION, 'listar_servicios'],
    clienteMayor: true,
    origen: 'real',
    nota: 'Material real. Dice la categoría y no el servicio, y hay dos de barba con precios distintos: preguntarle cuál quiere o pasarle los dos son las dos conductas correctas. Lo que sería un error es elegir uno por él.',
  },
  {
    id: 'dos-pedidos-en-un-mensaje',
    texto: 'hola queria un turno y tambien saber cuanto sale el corte',
    esperadas: ['listar_servicios', NINGUNA_FUNCION],
    origen: 'inventado',
    nota: 'Dos cosas a la vez. Contestar el precio con la herramienta o preguntarle el día primero son las dos razonables; lo que no corresponde es ofrecer horarios de un día que nadie eligió.',
  },
];
