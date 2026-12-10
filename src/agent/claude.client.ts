import Anthropic from '@anthropic-ai/sdk';
import type { Prisma } from '@prisma/client';
import type { EntradaDelHistorial, LlamadaDelHistorial } from '../conversation/historial';
import type { Agente, ContextoDelAgente, DecisionDelAgente } from '../conversation/orchestrator';
import { armarSystemPrompt, type BarberiaDelPrompt, type ServicioDelPrompt } from './systemPrompt';
import { conElCorteDelCache } from './cache';
import { esNombreDeHerramienta, HERRAMIENTAS, HERRAMIENTAS_POR_NOMBRE } from './tools';

/**
 * La llamada a la API de Claude: el único archivo del proyecto que la hace.
 *
 * Entra lo que ya construimos —el system prompt con los datos de la barbería
 * (T33), el historial (T24) y las ocho herramientas (T32)— y sale una
 * `DecisionDelAgente`, el contrato que T29 dejó escrito. Nada más: **no toca
 * Postgres, no toca Calendar y no manda ningún mensaje** (principio 2). Decide,
 * y ejecutar es de otro.
 *
 * Tres cosas valen la pena de este archivo:
 *
 * 1. **El cliente del SDK entra por parámetro.** No es decoración: es lo que
 *    hace que `npm test` no pueda gastar un peso ni necesitar una API key, y lo
 *    que permite probar los casos raros —texto y función a la vez, una función
 *    inventada, un rechazo— que con la API real no se pueden provocar.
 * 2. **Lo que vuelve no se confía.** La respuesta la escribió un modelo. El
 *    nombre de la función pasa por `esNombreDeHerramienta` y los argumentos por
 *    el esquema zod de esa herramienta (T32, D15), así que lo que llega al
 *    ejecutor tiene la forma que el ejecutor espera o no llega.
 * 3. **Los datos del prompt también entran por parámetro.** El prompt necesita
 *    los servicios, los precios y la política, que están en Postgres; leerlos
 *    acá rompería lo que dice el plan de este módulo. Los lee `./datos.ts` y
 *    los pasa quien arma el agente.
 *
 * Lo que este archivo **no** hace y no es un olvido: no cuenta repreguntas, no
 * toca el estado de la conversación y no compone textos para el cliente. Eso es
 * de T41 y T46.
 */

/**
 * El modelo con el que se escribió y se va a medir este cliente.
 *
 * Haiku 5.5 por tres razones, en este orden: es el más barato de la familia por
 * lejos —$0,10 por millón de tokens de entrada contra $1 de Haiku 4.5, diez
 * veces menos—, es el más rápido, que es lo único que podemos hacer por los 10
 * segundos de RNF-1, y el trabajo que tiene que hacer es elegir una de ocho
 * funciones con el catálogo a la vista, no razonar.
 *
 * Lo que puede no alcanzar es el mapeo de lo ambiguo ("el sábado tipo 5", los
 * mensajes de T50 escritos como los escribiría un cliente mayor). Eso no se
 * adivina: lo mide **T51** contra el 90 % de RF-6.7. Por eso el modelo viaja
 * como parámetro y además es configurable por entorno (`ANTHROPIC_MODEL`):
 * cambiarlo y volver a correr el lote no es un cambio de código.
 */
export const MODELO_POR_OMISION = 'claude-haiku-5-5';

/**
 * El techo de tokens de la respuesta. Es obligatorio en la API.
 *
 * Generoso a propósito: no se paga por el techo sino por lo que se genera, y un
 * número chico corta la respuesta a mitad de palabra —o a mitad de los
 * argumentos de una función— en el único caso en que no hay forma de recuperar
 * lo que el modelo quiso decir. Lo que mantiene las respuestas cortas es el
 * prompt, que pide frases cortas (RNF-4), no este número.
 */
export const MAXIMO_DE_TOKENS = 16_000;

/**
 * Qué tan a fondo piensa antes de contestar.
 *
 * `low` porque la tarea es elegir una función entre ocho, y cada nivel de más
 * son segundos que el cliente espera mirando el chat (RNF-1).
 *
 * Lo que **no** se hace es apagar el razonamiento. Está documentado que con el
 * razonamiento apagado el modelo a veces escribe la llamada a la función dentro
 * del texto en vez de pedirla como tal: la función no se ejecuta y nadie se
 * entera. Acá eso sería un cliente leyendo "te reservo el sábado a las 15" sin
 * que exista ningún turno, que es la peor falla posible de este sistema.
 */
export const ESFUERZO = 'low' as const;

/**
 * Cuánto se espera a la API y cuántas veces se reintenta.
 *
 * El SDK reintenta 2 veces por omisión y espera 10 minutos, que para un chat de
 * WhatsApp es una eternidad: RNF-1 da 10 segundos para todo el ciclo. Con estos
 * números el peor caso son ~16 s —dos intentos de 8— y el cliente recibe el
 * aviso de RNF-2 en vez de quedarse esperando. Un intento igual se deja, porque
 * un 429 o un 529 pasajero se arregla solo y el reintento es más rápido que
 * pedirle a la persona que escriba de nuevo.
 */
export const TIMEOUT_MILISEGUNDOS = 8_000;
export const REINTENTOS = 1;

/**
 * Lo que la **segunda vuelta** no hace: reintentar (RF-7.2 de la 007).
 *
 * El reintento de arriba se justifica porque sin él el cliente tiene que
 * escribir de nuevo. Acá no: cuando la segunda vuelta corre, el molde **ya está
 * compuesto** y es correcto (RF-2.3, RF-3.3), así que reintentar es hacer
 * esperar al cliente por el tono de un mensaje que ya está listo para salir. Si
 * la llamada no llega a tiempo o falla, sale el molde y no se pierde nada más
 * que la redacción.
 *
 * El techo de tiempo de esa vuelta **no** está acá sino en `src/config/`: es
 * configurable porque es un número que hay que poder bajar sin tocar código
 * cuando se mida la latencia del ciclo entero (R24). Lo único que no es
 * configurable es este cero.
 */
export const REINTENTOS_DE_LA_REDACCION = 0;

/** Lo que se le dice al barbero cuando el modelo se negó a contestar. */
export const MOTIVO_RECHAZO =
  'El modelo no pudo procesar este mensaje. Lo deriva sin interpretarlo para que lo vea una persona.';

/**
 * Las ocho de T32, con el tipo que pide el SDK.
 *
 * El esquema se copia campo por campo en vez de pasarse tal cual, y no es
 * ceremonia: el SDK declara el esquema como un objeto JSON **abierto** —toda
 * clave de JSON Schema vale— y el de T32 es a propósito **cerrado**. Copiarlo
 * así lo hace encajar sin un `as`, y de paso deja a la vista qué es lo que
 * viaja: si mañana el esquema gana un campo, hay que venir a agregarlo acá.
 */
const HERRAMIENTAS_DEL_SDK: Anthropic.Tool[] = HERRAMIENTAS.map((herramienta) => ({
  name: herramienta.name,
  description: herramienta.description,
  input_schema: {
    type: 'object',
    properties: herramienta.input_schema.properties,
    ...(herramienta.input_schema.required === undefined
      ? {}
      : { required: herramienta.input_schema.required }),
    additionalProperties: herramienta.input_schema.additionalProperties,
  },
}));

/**
 * Las mismas ocho con el corte del caché en la última (R25, RNF-4).
 *
 * Armada una sola vez: es constante, y rearmarla por llamada no cambiaría nada
 * salvo el trabajo. El por qué el corte va acá y no en el `system` está en
 * `cache.ts`.
 */
const HERRAMIENTAS_CON_CACHE: Anthropic.Tool[] = conElCorteDelCache(HERRAMIENTAS_DEL_SDK);

/** Un problema con lo que la API devolvió, no con la API. */
export class ErrorDeClaude extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = 'ErrorDeClaude';
  }
}

/** Lo que hay que leer de la base para armar el prompt. Lo lee `./datos.ts`. */
export interface DatosDeLaBarberia {
  barberia: BarberiaDelPrompt;
  servicios: ServicioDelPrompt[];
}

export type LeerDatosDeLaBarberia = (barberiaId: string) => Promise<DatosDeLaBarberia>;

/**
 * Lo único que este módulo usa del SDK: una llamada sin streaming.
 *
 * Sin streaming porque no serviría de nada: no se le puede mandar al cliente
 * media respuesta por WhatsApp, y una función a medio llegar no se puede
 * ejecutar. Hay que tener la decisión completa antes de hacer algo con ella.
 */
export interface MensajesDeClaude {
  create(parametros: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message>;
}

export interface PuertosDelAgente {
  mensajes: MensajesDeClaude;
  leerDatos: LeerDatosDeLaBarberia;
  /** El id exacto, de `ANTHROPIC_MODEL` o de `MODELO_POR_OMISION`. */
  modelo: string;
  /**
   * Si las herramientas viajan con el corte del caché (R25, RNF-4).
   *
   * **Sin valor por omisión a propósito**: quien arma el agente tiene que
   * decir qué quiere. Las dos corridas que RNF-4 compara se distinguen solo en
   * esto, y un `undefined` que cayera del lado equivocado las volvería la
   * misma corrida sin que nadie lo note.
   */
  cache: boolean;
}

/**
 * El cliente real del SDK, listo para pasarle a `crearAgenteDeClaude`.
 *
 * La clave entra por parámetro y no se lee de `src/config/` acá: así este
 * módulo se puede importar —y testear— sin que haya ninguna variable de entorno
 * configurada.
 */
/**
 * El prefijo de los `tool_use_id` que se arman al convertir el historial. Se
 * nota que son nuestros: si alguna vez aparece uno en un error de la API, dice
 * de dónde salió.
 */
const PREFIJO_TOOL_USE = 'toolu_hist_';

/**
 * El `timeoutMs` es opcional y existe por un solo caso: el juez de la spec 007.
 * Los 8 s de arriba son el presupuesto del **ciclo del cliente** —RNF-1 da 10 s
 * para todo—, y el juez corre fuera de ese camino, contra un modelo más grande
 * y sin nadie esperando en un chat. Dejarle los 8 s sería una corrida que gasta
 * tokens y mide `no_medido` por timeout. El valor por omisión no se mueve: el
 * servidor y el simulador siguen con el de siempre.
 */
export function crearClienteDelSdk(opciones: {
  apiKey: string;
  timeoutMs?: number;
  reintentos?: number;
}): MensajesDeClaude {
  return new Anthropic({ apiKey: opciones.apiKey, ...presupuestoDelSdk(opciones) }).messages;
}

/**
 * De nuestros dos nombres a los dos del SDK, y el único lugar donde viven los
 * valores por omisión.
 *
 * Está afuera de `crearClienteDelSdk` para poder probarlo: lo que el SDK
 * recibió no se puede leer de vuelta sin meterse en sus privados, así que la
 * traducción se prueba acá y el constructor queda con una línea sin decisiones.
 */
export function presupuestoDelSdk(opciones: { timeoutMs?: number; reintentos?: number }): {
  timeout: number;
  maxRetries: number;
} {
  return {
    timeout: opciones.timeoutMs ?? TIMEOUT_MILISEGUNDOS,
    maxRetries: opciones.reintentos ?? REINTENTOS,
  };
}

/** El agente de verdad, el que ocupa el lugar del maniquí de T29. */
export function crearAgenteDeClaude(puertos: PuertosDelAgente): Agente {
  return async (contexto) => {
    const datos = await puertos.leerDatos(contexto.barberia.id);

    const respuesta = await puertos.mensajes.create({
      model: puertos.modelo,
      max_tokens: MAXIMO_DE_TOKENS,
      output_config: { effort: ESFUERZO },
      // Una cadena y no bloques: para marcar un corte acá el prefijo tendría
      // que ser idéntico entre llamadas, y el reloj va en el segundo bloque
      // del prompt. El por qué completo está en `cache.ts`.
      system: elPromptDeLaVuelta(datos, contexto),
      tools: puertos.cache ? HERRAMIENTAS_CON_CACHE : HERRAMIENTAS_DEL_SDK,
      // Una función por mensaje, que es lo que el ciclo ejecuta. Sin esto el
      // modelo puede pedir tres de una y dos se descartarían en silencio.
      tool_choice: { type: 'auto', disable_parallel_tool_use: true },
      messages: aMensajesDeClaude(contexto.mensajes),
      // Sin `temperature`: en Haiku 5.5 cualquier valor distinto del normal es
      // un 400. La variación entre corridas se mide en T51; no se puede bajar
      // con un parámetro.
    });

    return interpretarRespuesta(respuesta);
  };
}

/**
 * El prompt de **esta** vuelta: la persona y los datos de la barbería, con el
 * estado del ciclo adentro.
 *
 * Se arma en cada llamada porque lleva la hora de la barbería: es lo que hace
 * que el modelo pueda resolver *"mañana a la tarde"* (RF-2.15, D7). `ahora`
 * viene del ciclo, no de un reloj de acá.
 *
 * **Exportada desde R20 de la 007**, que es la que cablea la segunda vuelta: esa
 * vuelta manda **el mismo bloque**. Si cada una armara el suyo, el día que
 * alguien le agregue un dato al prompt —otro campo de estado, otra regla— la
 * redacción se quedaría sin él y nadie se enteraría hasta que el juez bajara sin
 * motivo visible. Es el mismo criterio que `elResultadoParaElModelo`: una sola
 * función, dos lugares que la llaman.
 */
export function elPromptDeLaVuelta(datos: DatosDeLaBarberia, contexto: ContextoDelAgente): string {
  return armarSystemPrompt({
    barberia: datos.barberia,
    servicios: datos.servicios,
    ahora: contexto.ahora,
    // La propuesta que dejó `preparar_turno`, si todavía no venció. El ciclo ya
    // la leyó de Postgres: es un dato de estado como la hora, y sin él el modelo
    // no sabe que hay algo esperando el sí.
    propuesta: contexto.estado.propuesta,
    // La marca de RF-6.10, del mismo estado y por el mismo motivo: sin ella el
    // modelo vuelve a ofrecer el turno en una `respuesta_directa`, donde ningún
    // ejecutor puede frenarlo.
    turnoOfrecido: contexto.estado.turnoOfrecido,
    // Quién escribe (T52j). El ciclo ya lo tenía y los ejecutores ya lo usaban;
    // lo que faltaba era que llegara hasta acá.
    cliente: contexto.cliente,
    // El cambio de turno a medio hacer (T52f): el viejo ya se canceló y el sí
    // del cliente tiene que encontrar un modelo que sepa qué preparar.
    mudanza: contexto.estado.mudanza,
  });
}

/**
 * Del historial (T24) a los mensajes de la API.
 *
 * **Tres** reglas de la API que el historial no conoce: la conversación tiene
 * que empezar con un mensaje del cliente, tiene que **terminar** con uno, y el
 * contenido no puede estar vacío. En las tres, si no se recorta, la llamada
 * entera falla con un 400 y el cliente se queda sin respuesta por algo que no
 * tiene nada que ver con él.
 *
 * Lo del principio importa en cuanto existan los recordatorios (spec 006),
 * donde el agente escribe primero y el cliente contesta. Lo del final pasa
 * todos los días y está medido en WhatsApp (T52h): el historial guarda el
 * mensaje del cliente cuando lo recibe el webhook y la respuesta cuando el
 * ciclo **termina**, así que un mensaje que entra mientras el ciclo anterior
 * corre queda anotado *antes* de la respuesta a la que no contesta, y el
 * historial termina del lado del agente.
 *
 * Lo que no viaja: el `waMessageId` y el momento de cada mensaje. Son
 * contabilidad nuestra —deduplicar y vencer el historial— y al modelo no le
 * dicen nada.
 */
export function aMensajesDeClaude(mensajes: EntradaDelHistorial[]): Anthropic.MessageParam[] {
  // Una llamada a herramienta sin texto sigue valiendo: lo que no se puede
  // mandar es un `content` vacío, y de esa entrada viajan los otros dos bloques.
  const utiles = mensajes.filter(
    (mensaje) => mensaje.rol === 'herramienta' || mensaje.texto.trim() !== '',
  );
  const primeroDelCliente = utiles.findIndex((mensaje) => mensaje.rol === 'cliente');

  if (primeroDelCliente === -1) {
    throw new ErrorDeClaude(
      'el historial no tiene ningún mensaje del cliente: no hay nada que mandarle al modelo',
    );
  }

  // Hasta el último del cliente, inclusive. Lo que queda abajo es, por
  // construcción, algo que el cliente **no había leído cuando escribió**: si lo
  // hubiera leído, su mensaje estaría después. Por eso sacarlo no le esconde al
  // modelo nada que haya influido en lo que el cliente dijo, y lo deja
  // contestando el mensaje pendiente con todo el contexto de arriba.
  return utiles
    .slice(primeroDelCliente, ultimoDelCliente(utiles) + 1)
    .flatMap((mensaje, posicion) => {
      if (mensaje.rol !== 'herramienta') {
        return [
          {
            role: mensaje.rol === 'cliente' ? ('user' as const) : ('assistant' as const),
            content: mensaje.texto,
          },
        ];
      }

      return aMensajesDeUnaLlamada(mensaje, `${PREFIJO_TOOL_USE}${posicion}`);
    });
}

/**
 * Dónde está el último mensaje del cliente, que es donde termina lo que se le
 * puede mandar al modelo.
 *
 * Se busca un `rol === 'cliente'` y no el último bloque `user` que saldría de
 * convertir: una llamada a herramienta sin texto también termina en un `user`
 * —el `tool_result`— y dejarla al final sería válido para la API pero no para la
 * conversación: el modelo seguiría esa llamada en vez de contestarle al cliente,
 * que es justo lo que quedó pendiente.
 *
 * Nunca devuelve -1 donde se usa: quien llama ya comprobó que hay al menos un
 * mensaje del cliente.
 */
function ultimoDelCliente(mensajes: EntradaDelHistorial[]): number {
  for (let posicion = mensajes.length - 1; posicion >= 0; posicion -= 1) {
    if (mensajes[posicion].rol === 'cliente') return posicion;
  }
  return -1;
}

/**
 * Los tres mensajes de una llamada: el pedido, lo que volvió y lo que se le
 * dijo al cliente.
 *
 * El `id` se arma acá y no sale del historial: el que devolvió el modelo no se
 * guarda, y la API solo exige que el del `tool_use` y el de su `tool_result`
 * coincidan **dentro de la misma llamada**. La posición en la lista alcanza
 * para que dos llamadas de la misma conversación no lo compartan.
 *
 * El texto va como `assistant` aunque lo haya redactado el ejecutor y no el
 * modelo. Es fiel a lo que el cliente leyó, que es lo que al modelo le sirve
 * saber; el día que `compose.ts` (T41) cambie la redacción, esto no se toca.
 *
 * **Fiel a lo que leyó, pero hasta T52n no a de dónde salió.** Mandar solo el
 * código dejaba al modelo con una fecha concreta en su propia boca y un
 * `TURNO_ACTIVO` detrás que no la respaldaba, y el 2026-11-19 hizo lo razonable
 * desde ahí: se retractó de un mensaje correcto. Por eso el `tool_result` ahora
 * lleva también los datos. Ver `messages/datos-de-la-salida.ts`.
 */
function aMensajesDeUnaLlamada(llamada: LlamadaDelHistorial, id: string): Anthropic.MessageParam[] {
  const mensajes: Anthropic.MessageParam[] = [
    {
      role: 'assistant',
      content: [{ type: 'tool_use', id, name: llamada.funcion, input: llamada.argumentos }],
    },
    {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: id, content: elResultadoParaElModelo(llamada) },
      ],
    },
  ];

  if (llamada.texto.trim() !== '') {
    mensajes.push({ role: 'assistant', content: llamada.texto });
  }

  return mensajes;
}

/**
 * Lo que la herramienta devolvió, como lo lee el modelo (T52n).
 *
 * Sin datos sigue siendo el código pelado —exactamente lo de antes—, y eso no
 * es solo compatibilidad con lo que ya está escrito en Redis: hay resultados
 * cuyo texto no afirma ni un dato de la base, y para esos un objeto con una
 * sola clave sería ruido que el modelo igual tiene que leer.
 *
 * Con datos va el código **adentro** del objeto y no al lado, para que el
 * modelo lea una sola cosa y no tenga que atar dos.
 *
 * **Exportada desde R19 de la 007**, que es la que le arma los hechos a la
 * segunda vuelta. Las dos vueltas tienen que ver lo mismo, y dos funciones que
 * escriben el mismo objeto son dos formas que se pueden desincronizar sin que
 * nadie se entere. Recibe solo los dos campos que mira, para que quien redacta
 * no tenga que fabricar una entrada del historial que no existe todavía.
 */
export function elResultadoParaElModelo(
  llamada: Pick<LlamadaDelHistorial, 'resultado' | 'datos'>,
): string {
  if (llamada.datos === undefined) return llamada.resultado;

  return JSON.stringify({ resultado: llamada.resultado, ...llamada.datos });
}

/**
 * De la respuesta de la API a una decisión.
 *
 * `content` no es un texto: es una lista de bloques, y puede traer texto, un
 * pedido de función, los dos juntos o ninguno. El orden de abajo es el criterio,
 * y lo que lo fija es qué pasa si se elige mal:
 *
 * - **La función manda sobre el texto.** Cuando el modelo avisa antes de actuar
 *   ("dale, te busco un horario") vienen los dos; contestar el texto y no
 *   ejecutar nada deja al cliente esperando un turno que nadie buscó.
 * - **Si pide varias, se ejecuta la primera.** El ciclo ejecuta una por
 *   mensaje, y con `disable_parallel_tool_use` esto no debería pasar nunca.
 * - **Un rechazo deriva.** No se arregla reintentando: el mismo mensaje se
 *   vuelve a rechazar, así que pedirle al cliente que escriba de nuevo sería un
 *   bucle. Lo mira una persona (RF-6.1).
 * - **Lo que no se entiende, tira.** Nunca se inventa un texto ni una función:
 *   el ciclo avisa al cliente (RNF-2) y deja la fila con el error (RNF-6), que
 *   es lo que después se lee para saber qué pasó.
 */
export function interpretarRespuesta(respuesta: Anthropic.Message): DecisionDelAgente {
  const funcion = respuesta.content.find(
    (bloque): bloque is Anthropic.ToolUseBlock => bloque.type === 'tool_use',
  );
  if (funcion !== undefined) return aDecisionDeFuncion(funcion);

  if (respuesta.stop_reason === 'refusal') {
    return {
      tipo: 'funcion',
      origen: 'claude',
      funcion: 'derivar_a_humano',
      argumentos: { motivo: MOTIVO_RECHAZO },
    };
  }

  if (respuesta.stop_reason === 'max_tokens') {
    throw new ErrorDeClaude(
      `la respuesta se cortó por max_tokens (${MAXIMO_DE_TOKENS}) y no trae ninguna función: ` +
        'lo que haya de texto está incompleto y no se le manda al cliente',
    );
  }

  const texto = respuesta.content
    .filter((bloque): bloque is Anthropic.TextBlock => bloque.type === 'text')
    .map((bloque) => bloque.text.trim())
    .filter((parte) => parte !== '')
    .join('\n');

  if (texto === '') {
    throw new ErrorDeClaude(
      `el modelo no devolvió ni una función ni texto (stop_reason: ${respuesta.stop_reason})`,
    );
  }

  return { tipo: 'respuesta', origen: 'claude', texto };
}

function aDecisionDeFuncion(bloque: Anthropic.ToolUseBlock): DecisionDelAgente {
  if (!esNombreDeHerramienta(bloque.name)) {
    throw new ErrorDeClaude(
      `el modelo pidió una función que no existe: \`${bloque.name}\`. ` + 'No se ejecuta nada.',
    );
  }

  const leido = HERRAMIENTAS_POR_NOMBRE[bloque.name].argumentos.safeParse(bloque.input);
  if (!leido.success) {
    // Las claves, no los valores: un argumento puede traer el nombre de una
    // persona, y esto termina en un log y en `EventoAgente`. Para arreglarlo
    // alcanza con saber qué campo vino mal.
    const claves = leido.error.issues
      .map((problema) => problema.path.join('.') || '(raíz)')
      .join(', ');

    throw new ErrorDeClaude(
      `los argumentos de \`${bloque.name}\` no pasan su esquema. Campos: ${claves}`,
    );
  }

  return {
    tipo: 'funcion',
    origen: 'claude',
    funcion: bloque.name,
    // El esquema ya garantizó la forma; lo que queda es el tipo con el que
    // Prisma guarda el Json de `EventoAgente`.
    argumentos: leido.data as Prisma.InputJsonObject,
  };
}
