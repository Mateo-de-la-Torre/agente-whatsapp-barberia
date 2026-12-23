import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import {
  aMensajesDeClaude,
  crearAgenteDeClaude,
  ErrorDeClaude,
  interpretarRespuesta,
  MODELO_POR_OMISION,
  MOTIVO_RECHAZO,
  presupuestoDelSdk,
  REINTENTOS,
  REINTENTOS_DE_LA_REDACCION,
  TIMEOUT_MILISEGUNDOS,
  type DatosDeLaBarberia,
  type MensajesDeClaude,
} from '../../src/agent/claude.client';
import { CORTE_DEL_CACHE } from '../../src/agent/cache';
import { HERRAMIENTAS, HERRAMIENTAS_POR_NOMBRE } from '../../src/agent/tools';
import type { EntradaDelHistorial } from '../../src/conversation/historial';
import type { ContextoDelAgente } from '../../src/conversation/orchestrator';

/**
 * La llamada al modelo (T34): la única parte del proyecto que habla con la API.
 *
 * Ningún test de acá llama a la API de verdad, y no es por disciplina sino
 * porque no puede: el cliente del SDK entra **por parámetro**, así que no hay
 * camino desde un test hasta la red. `npm test` cuesta cero tokens y corre sin
 * `ANTHROPIC_API_KEY`.
 *
 * Lo que se prueba son los dos bordes:
 *
 * 1. **Lo que se le manda.** Que el prompt lleve los datos de *esta* barbería y
 *    la hora de *este* instante, que viajen las ocho herramientas, y que no se
 *    cuele nada que la API rechace o que el modelo no tenga por qué ver.
 * 2. **Lo que vuelve, que no se confía.** La respuesta es un array de bloques
 *    escritos por un modelo: puede traer una función inventada, argumentos que
 *    no validan, texto y función a la vez, o un rechazo. Cada uno de esos casos
 *    tiene acá su test, porque en producción aparecen sin avisar.
 */

const MODELO = 'claude-haiku-5-5';

const DATOS: DatosDeLaBarberia = {
  barberia: {
    nombre: 'Barbería de prueba',
    direccion: 'San Martín 1234, Funes',
    zonaHoraria: 'America/Argentina/Cordoba',
    ventanaReservaDias: 14,
    anticipacionMinimaMin: 60,
    diasQueAtiende: [2, 3, 4, 5, 6],
    horasCancelacionSinCargo: 4,
    pctPenalidadCancelacion: 50,
    pctPenalidadNoShow: 100,
  },
  servicios: [{ id: 'srv-corte', nombre: 'Corte de pelo', categoria: 'Cortes de pelo' }],
};

const CONTEXTO: ContextoDelAgente = {
  barberia: {
    id: 'barb-1',
    telefonoAdmin: '543415550000',
    zonaHoraria: 'America/Argentina/Cordoba',
  },
  cliente: { id: 'cli-1', nombre: null },
  estado: {
    id: 'conv-1',
    derivada: false,
    derivadaHasta: null,
    repreguntas: 0,
    turnoOfrecido: false,
    propuesta: null,
    horariosOfrecidos: null,
    turnoDelQueHablamos: null,
    mudanza: null,
  },
  mensajes: [{ rol: 'cliente', texto: 'hola', en: 1_760_000_000_000, waMessageId: 'wamid.1' }],
  // Escribió, no tocó un botón: al modelo se llega así (T45).
  idRespuesta: null,
  // 14:30 en Córdoba. Es el mismo instante que fija los tests de T33, así que
  // si la hora del prompt cambia, cambia en los dos lados o en ninguno.
  ahora: new Date('2026-10-18T17:30:00Z'),
};

/**
 * Una respuesta de la API, armada a mano.
 *
 * El `as` es un borde con un tercero: `Anthropic.Message` trae una docena de
 * campos de medición y metadatos que este módulo no lee, y completarlos sería
 * inventar datos en un test. Lo que sí está escrito es todo lo que el módulo
 * mira: los bloques y el `stop_reason`.
 */
function respuesta(partes: {
  content: unknown[];
  stop_reason?: string;
  stop_details?: unknown;
}): Anthropic.Message {
  return {
    id: 'msg_de_prueba',
    type: 'message',
    role: 'assistant',
    model: MODELO,
    content: partes.content,
    stop_reason: partes.stop_reason ?? 'end_turn',
    stop_sequence: null,
    stop_details: partes.stop_details ?? null,
    usage: { input_tokens: 1800, output_tokens: 40 },
  } as unknown as Anthropic.Message;
}

const bloqueDeTexto = (texto: string) => ({ type: 'text', text: texto, citations: null });

const bloqueDeFuncion = (name: string, input: unknown) => ({
  type: 'tool_use',
  id: 'toolu_1',
  name,
  input,
});

/** Un modelo falso que contesta siempre lo mismo, más lo que se le pidió. */
function modeloQueContesta(mensaje: Anthropic.Message) {
  const create = vi.fn(async (_parametros: Anthropic.MessageCreateParamsNonStreaming) => mensaje);

  return {
    mensajes: { create } as unknown as MensajesDeClaude,
    pedido: () => create.mock.calls[0][0],
    llamadas: () => create.mock.calls.length,
  };
}

function agenteCon(
  mensaje: Anthropic.Message,
  opciones: { datos?: DatosDeLaBarberia; modelo?: string; cache?: boolean } = {},
) {
  const modelo = modeloQueContesta(mensaje);
  const leerDatos = vi.fn(async () => opciones.datos ?? DATOS);

  return {
    ...modelo,
    leerDatos,
    agente: crearAgenteDeClaude({
      mensajes: modelo.mensajes,
      leerDatos,
      modelo: opciones.modelo ?? MODELO,
      // Apagado salvo que el test diga lo contrario: así los tests de T32
      // siguen comparando las herramientas tal cual las declara `tools.ts`.
      cache: opciones.cache ?? false,
    }),
  };
}

/**
 * Los dos presupuestos de tiempo (R18, spec 007 RF-7.2).
 *
 * El del ciclo tiene un reintento porque un 429 pasajero se arregla solo y
 * reintentar es más rápido que pedirle a la persona que escriba de nuevo. El de
 * la **segunda vuelta** no tiene ninguno, y el motivo es que ahí ya hay un
 * mensaje correcto compuesto: reintentar es hacer esperar al cliente por el
 * tono de un mensaje que ya está listo para salir (RF-3.3).
 *
 * Se prueba sobre `presupuestoDelSdk` y no sobre el cliente armado, porque lo
 * que el SDK recibe no se puede leer de vuelta sin meterse en sus privados.
 */
describe('el presupuesto de cada vuelta (RF-7.2)', () => {
  it('la segunda vuelta no reintenta, y la primera sí', () => {
    expect(REINTENTOS_DE_LA_REDACCION).toBe(0);
    expect(REINTENTOS).toBe(1);
  });

  it('por omisión son los del ciclo del cliente', () => {
    expect(presupuestoDelSdk({})).toEqual({
      timeout: TIMEOUT_MILISEGUNDOS,
      maxRetries: REINTENTOS,
    });
  });

  it('y la segunda vuelta pasa su techo y sus cero reintentos', () => {
    expect(presupuestoDelSdk({ timeoutMs: 3_000, reintentos: REINTENTOS_DE_LA_REDACCION })).toEqual(
      {
        timeout: 3_000,
        maxRetries: 0,
      },
    );
  });

  // El juez de la 007 pasa solo el techo: corre fuera del ciclo del cliente y
  // el reintento le sirve igual, así que no se lo toca.
  it('un techo sin reintentos propios deja el reintento del ciclo', () => {
    expect(presupuestoDelSdk({ timeoutMs: 60_000 })).toEqual({
      timeout: 60_000,
      maxRetries: REINTENTOS,
    });
  });
});

describe('lo que se le manda al modelo', () => {
  it('usa el modelo que se le configuró, sin elegirlo por su cuenta', async () => {
    const { agente, pedido } = agenteCon(respuesta({ content: [bloqueDeTexto('hola!')] }), {
      modelo: 'claude-sonnet-5-5',
    });

    await agente(CONTEXTO);

    expect(pedido().model).toBe('claude-sonnet-5-5');
  });

  it('el modelo por omisión es un id exacto de la familia, sin sufijo de fecha', () => {
    // Un id inventado o con fecha pegada es un 404 en la primera llamada real,
    // que es justo la que no corre en los tests.
    expect(MODELO_POR_OMISION).toBe('claude-haiku-5-5');
  });

  it('el prompt lleva los datos de esa barbería y no otros', async () => {
    const { agente, pedido, leerDatos } = agenteCon(
      respuesta({ content: [bloqueDeTexto('hola!')] }),
    );

    await agente(CONTEXTO);

    expect(leerDatos).toHaveBeenCalledWith('barb-1');
    const prompt = String(pedido().system);
    expect(prompt).toContain('Barbería de prueba');
    expect(prompt).toContain('Corte de pelo');
    expect(prompt).toContain('srv-corte');
    // El precio no viaja: el prompt ya no lo recibe (T51b).
    expect(prompt).not.toMatch(/\$\s*\d/);
  });

  it('el prompt lleva la hora local del instante del ciclo, no la del reloj de la máquina', async () => {
    // Es lo que hace posible RF-2.15: sin esto el modelo no puede resolver
    // "mañana a la tarde", y con un `new Date()` adentro los tests no podrían
    // fijar ninguna fecha.
    const { agente, pedido } = agenteCon(respuesta({ content: [bloqueDeTexto('hola!')] }));

    await agente(CONTEXTO);

    const prompt = String(pedido().system);
    expect(prompt).toContain('14:30');
    expect(prompt).toContain('domingo 18 de octubre de 2026');
  });

  it('manda las ocho herramientas con el nombre y el esquema de tools.ts', async () => {
    const { agente, pedido } = agenteCon(respuesta({ content: [bloqueDeTexto('hola!')] }));

    await agente(CONTEXTO);

    const herramientas = pedido().tools ?? [];
    expect(
      herramientas.map((herramienta) => ('name' in herramienta ? herramienta.name : '?')),
    ).toEqual([
      'registrar_nombre',
      'listar_servicios',
      'buscar_disponibilidad',
      'preparar_turno',
      'confirmar_turno',
      'consultar_turno',
      'cancelar_turno',
      'derivar_a_humano',
    ]);
  });

  it('cada herramienta viaja con su descripción y su esquema, no solo con el nombre', async () => {
    // Sin la descripción el modelo no sabe cuándo usarla, y sin el esquema no
    // sabe qué mandarle: en los dos casos la función existe y no se usa nunca,
    // que es un modo de fallo silencioso. Lo que se compara es **el traslado**,
    // no el contenido: que cada descripción y cada esquema digan lo que tienen
    // que decir ya lo fijan, literal, los tests de T32.
    const { agente, pedido } = agenteCon(respuesta({ content: [bloqueDeTexto('hola!')] }));

    await agente(CONTEXTO);

    expect(pedido().tools).toEqual(
      HERRAMIENTAS.map((herramienta) => ({
        name: herramienta.name,
        description: herramienta.description,
        input_schema: herramienta.input_schema,
      })),
    );
    for (const herramienta of pedido().tools ?? []) {
      expect('description' in herramienta ? herramienta.description : '').not.toBe('');
    }
  });

  // R25, RNF-4: las herramientas son lo único cacheable sin reordenar el
  // prompt, porque el prefijo se arma `tools` -> `system` -> `messages` y ellas
  // son iguales en todas las llamadas de todas las conversaciones.
  it('con el caché puesto, la última herramienta lleva el corte', async () => {
    const { agente, pedido } = agenteCon(respuesta({ content: [bloqueDeTexto('hola!')] }), {
      cache: true,
    });

    await agente(CONTEXTO);
    const herramientas = pedido().tools ?? [];

    expect(herramientas[herramientas.length - 1]?.cache_control).toEqual(CORTE_DEL_CACHE);
    expect(herramientas.filter((h) => h.cache_control !== undefined)).toHaveLength(1);
  });

  it('y sin el caché no viaja ningún corte', async () => {
    // El otro brazo de la medición de R25, y el que deja comparables las dos
    // corridas: apagarlo tiene que dejar el pedido **exactamente** como estaba
    // antes de esta tarea.
    const { agente, pedido } = agenteCon(respuesta({ content: [bloqueDeTexto('hola!')] }), {
      cache: false,
    });

    await agente(CONTEXTO);

    for (const herramienta of pedido().tools ?? []) {
      expect(herramienta.cache_control).toBeUndefined();
    }
  });

  it('el corte no se le pone al system, porque hoy no tiene prefijo estático', async () => {
    // Si alguna vez el `system` viaja como bloques con un corte, el prefijo
    // tiene que ser idéntico entre llamadas, y hoy no lo es: el reloj va
    // segundo. Mientras eso siga así, el `system` viaja como una cadena.
    const { agente, pedido } = agenteCon(respuesta({ content: [bloqueDeTexto('hola!')] }), {
      cache: true,
    });

    await agente(CONTEXTO);

    expect(typeof pedido().system).toBe('string');
  });

  it('el esfuerzo es el bajo: cada nivel de más son segundos que el cliente espera', async () => {
    const { agente, pedido } = agenteCon(respuesta({ content: [bloqueDeTexto('hola!')] }));

    await agente(CONTEXTO);

    expect(pedido().output_config).toEqual({ effort: 'low' });
  });

  it('no manda `temperature`: en Haiku 5.5 un valor distinto del normal es un 400', async () => {
    // Está escrito como test y no como comentario porque es lo contrario de lo
    // que uno haría por costumbre para que el mapeo sea estable, y porque el
    // error aparecería recién en la primera llamada real.
    const { agente, pedido } = agenteCon(respuesta({ content: [bloqueDeTexto('hola!')] }));

    await agente(CONTEXTO);

    expect(pedido()).not.toHaveProperty('temperature');
    expect(pedido()).not.toHaveProperty('top_p');
    expect(pedido()).not.toHaveProperty('top_k');
  });

  it('pide una función a la vez: el ciclo ejecuta una por mensaje', async () => {
    const { agente, pedido } = agenteCon(respuesta({ content: [bloqueDeTexto('hola!')] }));

    await agente(CONTEXTO);

    expect(pedido().tool_choice).toEqual({ type: 'auto', disable_parallel_tool_use: true });
  });

  it('deja techo de tokens y no lo deja en un número que corte la respuesta', async () => {
    const { agente, pedido } = agenteCon(respuesta({ content: [bloqueDeTexto('hola!')] }));

    await agente(CONTEXTO);

    expect(pedido().max_tokens).toBeGreaterThanOrEqual(4096);
  });

  it('el historial viaja como user y assistant, en orden', async () => {
    const { agente, pedido } = agenteCon(respuesta({ content: [bloqueDeTexto('dale')] }));

    await agente({
      ...CONTEXTO,
      mensajes: [
        { rol: 'cliente', texto: 'hola', en: 1, waMessageId: 'wamid.1' },
        { rol: 'agente', texto: '¿cómo te llamás?', en: 2 },
        { rol: 'cliente', texto: 'Mateo', en: 3, waMessageId: 'wamid.2' },
      ],
    });

    expect(pedido().messages).toEqual([
      { role: 'user', content: 'hola' },
      { role: 'assistant', content: '¿cómo te llamás?' },
      { role: 'user', content: 'Mateo' },
    ]);
  });

  it('no manda el teléfono, ni el id del cliente, ni el de la barbería', async () => {
    // La regla de aislamiento de la sección 4 del plan: el modelo no los
    // necesita y uno de ellos es un dato personal que terminaría en cada
    // llamada. Lo que no se manda, no se puede filtrar.
    const { agente, pedido } = agenteCon(respuesta({ content: [bloqueDeTexto('hola!')] }));

    await agente(CONTEXTO);

    const todo = JSON.stringify(pedido());
    expect(todo).not.toContain('543415550000');
    expect(todo).not.toContain('cli-1');
    expect(todo).not.toContain('barb-1');
    expect(todo).not.toContain('conv-1');
  });

  it('no manda la contabilidad interna del historial', async () => {
    const { agente, pedido } = agenteCon(respuesta({ content: [bloqueDeTexto('hola!')] }));

    await agente(CONTEXTO);

    const todo = JSON.stringify(pedido());
    expect(todo).not.toContain('wamid.1');
    expect(todo).not.toContain('1760000000000');
  });

  it('el prompt lleva la propuesta que está esperando el sí (T40)', async () => {
    // El estado lo lee el ciclo, no el agente: lo único que hace falta es que
    // viaje hasta el prompt. Sin esto, el modelo no sabe que hay algo que
    // confirmar y a "sí, dale" vuelve a pedir `preparar_turno`.
    const { agente, pedido } = agenteCon(respuesta({ content: [bloqueDeTexto('dale!')] }));

    await agente({
      ...CONTEXTO,
      estado: {
        ...CONTEXTO.estado,
        propuesta: {
          servicioId: 'srv-corte',
          inicio: new Date('2026-10-19T13:00:00.000Z'),
          expiraEn: new Date('2026-10-18T18:00:00.000Z'),
        },
      },
    });

    expect(pedido().system).toContain('confirmar_turno');
  });

  it('el prompt lleva la marca de que ya se ofreció un turno (RF-6.10)', async () => {
    // Lo mismo que la propuesta: el estado lo lee el ciclo y acá solo viaja.
    // Sin esto, el modelo vuelve a ofrecer el turno por su cuenta en una
    // `respuesta_directa`, donde el código no tiene nada que decir.
    const { agente, pedido } = agenteCon(respuesta({ content: [bloqueDeTexto('dale!')] }));

    await agente({ ...CONTEXTO, estado: { ...CONTEXTO.estado, turnoOfrecido: true } });

    expect(pedido().system).toMatch(/no vuelvas a ofrec/i);
  });

  it('sin la marca el prompt no la nombra', async () => {
    const { agente, pedido } = agenteCon(respuesta({ content: [bloqueDeTexto('hola!')] }));

    await agente(CONTEXTO);

    expect(pedido().system).not.toMatch(/no vuelvas a ofrec/i);
  });

  it('el prompt lleva el nombre del cliente (T52j)', async () => {
    // El bug del 2026-11-18, y el test que lo habría cazado: el nombre vive en
    // el contexto y los ejecutores lo usan, pero no llegaba al prompt, así que
    // el modelo decía “no tengo tu nombre registrado” treinta segundos después
    // de confirmarle un turno sin pedírselo. Prueba **el cableado**, que es lo
    // que los tests de `systemPrompt.ts` no pueden ver.
    const { agente, pedido } = agenteCon(respuesta({ content: [bloqueDeTexto('hola!')] }));

    await agente({ ...CONTEXTO, cliente: { id: 'cli-1', nombre: 'Mateo' } });

    expect(String(pedido().system)).toContain('Mateo');
  });

  it('sin nombre, el prompt dice que no lo tiene', async () => {
    const { agente, pedido } = agenteCon(respuesta({ content: [bloqueDeTexto('hola!')] }));

    await agente(CONTEXTO);

    expect(String(pedido().system)).toMatch(/no sabés cómo se llama/i);
  });

  it('llama una sola vez por ciclo', async () => {
    // El ciclo registra un `EventoAgente` con una latencia; dos llamadas
    // adentro serían el doble de espera y de gasto sin que se note en la fila.
    const { agente, llamadas } = agenteCon(respuesta({ content: [bloqueDeTexto('hola!')] }));

    await agente(CONTEXTO);

    expect(llamadas()).toBe(1);
  });
});

describe('el historial que la API no acepta', () => {
  it('el primer mensaje tiene que ser del cliente: los del agente de arriba se descartan', () => {
    // Pasa en cuanto existan los recordatorios (spec 006): el agente escribe
    // primero y el cliente contesta. Sin esto, la llamada entera falla con un
    // 400 y el cliente se queda sin respuesta.
    expect(
      aMensajesDeClaude([
        { rol: 'agente', texto: 'te recuerdo tu turno de mañana', en: 1 },
        { rol: 'cliente', texto: 'no puedo ir', en: 2, waMessageId: 'wamid.1' },
      ]),
    ).toEqual([{ role: 'user', content: 'no puedo ir' }]);
  });

  it('dos mensajes seguidos del mismo lado se mandan igual', () => {
    // La API los junta en un turno. Es el caso de los mensajes seguidos que
    // junta el worker (T30).
    expect(
      aMensajesDeClaude([
        { rol: 'cliente', texto: 'hola', en: 1, waMessageId: 'wamid.1' },
        { rol: 'cliente', texto: 'quiero un corte', en: 2, waMessageId: 'wamid.2' },
      ]),
    ).toEqual([
      { role: 'user', content: 'hola' },
      { role: 'user', content: 'quiero un corte' },
    ]);
  });

  it('un mensaje en blanco no viaja: la API lo rechaza', () => {
    expect(
      aMensajesDeClaude([
        { rol: 'cliente', texto: 'hola', en: 1, waMessageId: 'wamid.1' },
        { rol: 'agente', texto: '   ', en: 2 },
        { rol: 'cliente', texto: 'quiero un corte', en: 3, waMessageId: 'wamid.2' },
      ]),
    ).toEqual([
      { role: 'user', content: 'hola' },
      { role: 'user', content: 'quiero un corte' },
    ]);
  });

  it('el último mensaje también tiene que ser del cliente: lo de abajo se descarta', () => {
    // El caso medido en WhatsApp el 2026-11-18 a las 09:51:34. El cliente
    // escribió dos veces y el ciclo del primero ya estaba corriendo, así que su
    // respuesta entró al historial **después** del segundo mensaje: el mensaje
    // se anota cuando lo recibe el webhook y la respuesta cuando el ciclo
    // termina. Sin este recorte la llamada falla con un 400 —*the conversation
    // must end with a user message*— y el cliente recibe el texto de “se me
    // complicó” en vez de una respuesta.
    expect(
      aMensajesDeClaude([
        { rol: 'cliente', texto: 'hola, queria cortarme el pelo', en: 1, waMessageId: 'wamid.1' },
        { rol: 'cliente', texto: 'mañana a la tarde', en: 2, waMessageId: 'wamid.2' },
        { rol: 'agente', texto: '¿Para qué día te gustaría el turno?', en: 3 },
      ]),
    ).toEqual([
      { role: 'user', content: 'hola, queria cortarme el pelo' },
      { role: 'user', content: 'mañana a la tarde' },
    ]);
  });

  it('se descarta todo lo de abajo, no solo el último', () => {
    expect(
      aMensajesDeClaude([
        { rol: 'cliente', texto: 'hola', en: 1, waMessageId: 'wamid.1' },
        { rol: 'agente', texto: 'contesto', en: 2 },
        { rol: 'agente', texto: 'y agrego', en: 3 },
      ]),
    ).toEqual([{ role: 'user', content: 'hola' }]);
  });

  it('una llamada a herramienta de abajo también se descarta, con sus tres bloques', () => {
    // El otro caso del mismo día, a las 10:21:54: lo que quedó al final era una
    // búsqueda con su resultado y su texto. Los tres bloques se van juntos, que
    // es lo que mantiene el `tool_use` con su `tool_result` —partirlos es la otra
    // forma de que la llamada falle con un 400—. El precio es que el modelo va a
    // repetir la búsqueda: una llamada de más, no una respuesta equivocada.
    expect(
      aMensajesDeClaude([
        { rol: 'cliente', texto: 'mostrame a la mañana', en: 1, waMessageId: 'wamid.1' },
        {
          rol: 'herramienta',
          funcion: 'buscar_disponibilidad',
          argumentos: { franja: 'tarde' },
          resultado: 'ok',
          texto: 'el viernes 16:00',
          en: 2,
        },
      ]),
    ).toEqual([{ role: 'user', content: 'mostrame a la mañana' }]);
  });

  it('cuando ya termina con el cliente no se recorta nada', () => {
    // El caso normal, y el que falla si el recorte se pasa de largo: la
    // respuesta del agente del medio **tiene** que viajar, o el modelo no sabe
    // qué contestó antes.
    expect(
      aMensajesDeClaude([
        { rol: 'cliente', texto: 'hola', en: 1, waMessageId: 'wamid.1' },
        { rol: 'agente', texto: '¿qué día?', en: 2 },
        { rol: 'cliente', texto: 'el viernes', en: 3, waMessageId: 'wamid.2' },
      ]),
    ).toEqual([
      { role: 'user', content: 'hola' },
      { role: 'assistant', content: '¿qué día?' },
      { role: 'user', content: 'el viernes' },
    ]);
  });

  it('un mensaje en blanco al final no cuenta como mensaje del cliente', () => {
    // Los dos recortes se tienen que llevar bien: el blanco ya no viaja, así
    // que el último que vale es el de arriba y lo del agente se va igual.
    expect(
      aMensajesDeClaude([
        { rol: 'cliente', texto: 'hola', en: 1, waMessageId: 'wamid.1' },
        { rol: 'agente', texto: 'contesto', en: 2 },
        { rol: 'cliente', texto: '   ', en: 3, waMessageId: 'wamid.2' },
      ]),
    ).toEqual([{ role: 'user', content: 'hola' }]);
  });

  it('un historial que no tiene ni un mensaje del cliente no se puede mandar', () => {
    expect(() => aMensajesDeClaude([{ rol: 'agente', texto: 'hola', en: 1 }])).toThrow(
      ErrorDeClaude,
    );
  });

  it('un historial vacío tampoco', () => {
    expect(() => aMensajesDeClaude([])).toThrow(ErrorDeClaude);
  });
});

describe('las llamadas a herramientas del historial (T40)', () => {
  const LLAMADA = {
    rol: 'herramienta',
    funcion: 'preparar_turno',
    argumentos: { servicio_id: 'srv-corte', inicio: '2027-05-04T17:00:00-03:00' },
    resultado: 'PROPUESTA',
    texto: 'Corte de pelo el martes a las 14:00. Confirmame y queda tomado.',
    en: 2,
  } as const;

  it('viaja como los tres mensajes de la API, en orden', () => {
    // Es el arreglo del hallazgo de T37: sin el `tool_use` y su `tool_result`,
    // desde el lado del modelo `preparar_turno` nunca corrió, así que a "sí,
    // confirmame" volvía a pedir la herramienta que deja el turno listo.
    const mensajes = aMensajesDeClaude([
      { rol: 'cliente', texto: 'el martes a las 2', en: 1, waMessageId: 'wamid.1' },
      LLAMADA,
      { rol: 'cliente', texto: 'sí, confirmame', en: 3, waMessageId: 'wamid.2' },
    ]);

    expect(mensajes).toHaveLength(5);
    expect(mensajes[0]).toEqual({ role: 'user', content: 'el martes a las 2' });

    const pedido = mensajes[1];
    expect(pedido?.role).toBe('assistant');
    const bloquePedido = (pedido?.content as Anthropic.ContentBlockParam[])[0];
    expect(bloquePedido).toMatchObject({
      type: 'tool_use',
      name: 'preparar_turno',
      input: { servicio_id: 'srv-corte', inicio: '2027-05-04T17:00:00-03:00' },
    });

    const vuelta = mensajes[2];
    expect(vuelta?.role).toBe('user');
    expect((vuelta?.content as Anthropic.ContentBlockParam[])[0]).toMatchObject({
      type: 'tool_result',
      content: 'PROPUESTA',
    });

    expect(mensajes[3]).toEqual({ role: 'assistant', content: LLAMADA.texto });
    expect(mensajes[4]).toEqual({ role: 'user', content: 'sí, confirmame' });
  });

  it('el id del pedido y el del resultado son el mismo', () => {
    // La API rechaza la llamada entera si no coinciden. No hace falta que sea
    // el id que devolvió el modelo —no se guarda— sino que cierre acá adentro.
    // La llamada va **en el medio** y no al final, que es la forma que tiene en
    // producción cuando el ciclo siguiente la lee: el historial no puede
    // terminar del lado del agente, y si termina se recorta (T52h).
    const mensajes = aMensajesDeClaude([
      { rol: 'cliente', texto: 'hola', en: 1, waMessageId: 'wamid.1' },
      LLAMADA,
      { rol: 'cliente', texto: 'dale', en: 9, waMessageId: 'wamid.9' },
    ]);

    const pedido = (mensajes[1]?.content as Anthropic.ToolUseBlockParam[])[0];
    const vuelta = (mensajes[2]?.content as Anthropic.ToolResultBlockParam[])[0];

    expect(pedido?.id).toBeTruthy();
    expect(vuelta?.tool_use_id).toBe(pedido?.id);
  });

  it('dos llamadas en la misma conversación no comparten el id', () => {
    const mensajes = aMensajesDeClaude([
      { rol: 'cliente', texto: 'hola', en: 1, waMessageId: 'wamid.1' },
      LLAMADA,
      { ...LLAMADA, funcion: 'confirmar_turno', argumentos: {}, resultado: 'ok', en: 4 },
      { rol: 'cliente', texto: 'dale', en: 9, waMessageId: 'wamid.9' },
    ]);

    const primera = (mensajes[1]?.content as Anthropic.ToolUseBlockParam[])[0];
    const segunda = (mensajes[4]?.content as Anthropic.ToolUseBlockParam[])[0];

    expect(primera?.id).not.toBe(segunda?.id);
  });

  it('sin texto, viajan solo el pedido y el resultado', () => {
    // El texto lo arma el ejecutor y nunca está vacío, pero un `content: ""`
    // hace fallar la llamada entera, así que no se manda.
    const mensajes = aMensajesDeClaude([
      { rol: 'cliente', texto: 'hola', en: 1, waMessageId: 'wamid.1' },
      { ...LLAMADA, texto: '  ' },
      { rol: 'cliente', texto: 'dale', en: 9, waMessageId: 'wamid.9' },
    ]);

    // Cuatro y no cinco: falta el bloque de texto. El tercero es el
    // `tool_result` y el cuarto ya es el mensaje siguiente del cliente.
    expect(mensajes).toHaveLength(4);
    expect(mensajes[2]?.role).toBe('user');
    expect(mensajes[3]).toEqual({ role: 'user', content: 'dale' });
  });

  it('una llamada antes del primer mensaje del cliente se descarta', () => {
    // Misma regla que para los mensajes del agente: el primero tiene que ser
    // del cliente, y el `tool_result` cuenta como `user` pero no es del cliente.
    const mensajes = aMensajesDeClaude([
      { ...LLAMADA, en: 1 },
      { rol: 'cliente', texto: 'hola', en: 2, waMessageId: 'wamid.1' },
    ]);

    expect(mensajes).toEqual([{ role: 'user', content: 'hola' }]);
  });

  it('un historial de pura herramienta no se puede mandar', () => {
    expect(() => aMensajesDeClaude([LLAMADA])).toThrow(ErrorDeClaude);
  });

  /**
   * T52n. El 2026-11-19 el modelo se retractó de un mensaje correcto: el texto
   * decía *"el sábado a las 09:20"* y el `tool_result` decía solo
   * `TURNO_ACTIVO`, así que desde adentro del modelo esa fecha aparecía en su
   * propia boca sin ninguna fuente. Estos dos fijan el respaldo.
   */
  describe('los datos que respaldan el texto (T52n)', () => {
    const CON_DATOS = {
      rol: 'herramienta',
      funcion: 'consultar_turno',
      argumentos: {},
      resultado: 'TURNO_ACTIVO',
      texto: 'Tenés Corte de pelo el sábado a las 09:20. 40 min, $17.000.',
      datos: { turno: { fecha: '2026-11-21', hora: '09:20', servicio: 'Corte de pelo' } },
      en: 2,
    } as const;

    function resultadoDe(llamada: EntradaDelHistorial): string {
      const mensajes = aMensajesDeClaude([
        { rol: 'cliente', texto: 'tengo turno?', en: 1, waMessageId: 'wamid.1' },
        llamada,
        { rol: 'cliente', texto: 'si', en: 3, waMessageId: 'wamid.2' },
      ]);

      const bloque = (mensajes[2]?.content as Anthropic.ContentBlockParam[])[0];
      return (bloque as Anthropic.ToolResultBlockParam).content as string;
    }

    it('el tool_result lleva el código y los datos juntos', () => {
      const vuelta: unknown = JSON.parse(resultadoDe(CON_DATOS));

      expect(vuelta).toEqual({
        resultado: 'TURNO_ACTIVO',
        turno: { fecha: '2026-11-21', hora: '09:20', servicio: 'Corte de pelo' },
      });
    });

    // La compatibilidad con lo que ya está escrito en Redis, que vive 48 h: una
    // entrada sin `datos` tiene que seguir viajando como viajaba.
    it('sin datos sigue siendo el código pelado', () => {
      expect(resultadoDe(LLAMADA)).toBe('PROPUESTA');
    });
  });
});

describe('lo que vuelve: una función', () => {
  it('un tool_use se convierte en una decisión de función, con origen claude', () => {
    const decision = interpretarRespuesta(
      respuesta({
        content: [bloqueDeFuncion('registrar_nombre', { nombre: 'Mateo' })],
        stop_reason: 'tool_use',
      }),
    );

    expect(decision).toEqual({
      tipo: 'funcion',
      origen: 'claude',
      funcion: 'registrar_nombre',
      argumentos: { nombre: 'Mateo' },
    });
  });

  it('los argumentos pasan por el esquema de T32: se normalizan', () => {
    const decision = interpretarRespuesta(
      respuesta({
        content: [bloqueDeFuncion('registrar_nombre', { nombre: '  Mateo  ' })],
        stop_reason: 'tool_use',
      }),
    );

    expect(decision).toEqual({
      tipo: 'funcion',
      origen: 'claude',
      funcion: 'registrar_nombre',
      argumentos: { nombre: 'Mateo' },
    });
  });

  it('una clave que el esquema no declara no llega al ejecutor', () => {
    // El candado de la sección 4 del plan: el modelo no puede inyectar un
    // `cliente_id` ni un `barberia_id` aunque los escriba.
    const decision = interpretarRespuesta(
      respuesta({
        content: [
          bloqueDeFuncion('consultar_turno', { cliente_id: 'otro-cliente', barberiaId: 'otra' }),
        ],
        stop_reason: 'tool_use',
      }),
    );

    expect(decision).toEqual({
      tipo: 'funcion',
      origen: 'claude',
      funcion: 'consultar_turno',
      argumentos: {},
    });
  });

  it('si viene texto y función, manda la función', () => {
    // Es lo que hace el modelo cuando avisa antes de actuar ("te busco un
    // horario"). Contestar ese texto y no ejecutar nada dejaría al cliente
    // esperando un turno que nunca se buscó.
    const decision = interpretarRespuesta(
      respuesta({
        content: [
          bloqueDeTexto('dale, te busco un horario'),
          bloqueDeFuncion('buscar_disponibilidad', { servicio_id: 'srv-corte' }),
        ],
        stop_reason: 'tool_use',
      }),
    );

    expect(decision).toMatchObject({ tipo: 'funcion', funcion: 'buscar_disponibilidad' });
  });

  it('si vienen varias funciones, se ejecuta la primera', () => {
    const decision = interpretarRespuesta(
      respuesta({
        content: [
          bloqueDeFuncion('listar_servicios', {}),
          bloqueDeFuncion('buscar_disponibilidad', { servicio_id: 'srv-corte' }),
        ],
        stop_reason: 'tool_use',
      }),
    );

    expect(decision).toMatchObject({ tipo: 'funcion', funcion: 'listar_servicios' });
  });

  it('los bloques de razonamiento no se confunden con una respuesta', () => {
    const decision = interpretarRespuesta(
      respuesta({
        content: [
          { type: 'thinking', thinking: '', signature: 'abc' },
          bloqueDeFuncion('consultar_turno', {}),
        ],
        stop_reason: 'tool_use',
      }),
    );

    expect(decision).toMatchObject({ tipo: 'funcion', funcion: 'consultar_turno' });
  });
});

describe('lo que vuelve: texto', () => {
  it('sin función, el texto es una respuesta directa', () => {
    const decision = interpretarRespuesta(
      respuesta({ content: [bloqueDeTexto('¡Hola! ¿Cómo te llamás?')] }),
    );

    expect(decision).toEqual({
      tipo: 'respuesta',
      origen: 'claude',
      texto: '¡Hola! ¿Cómo te llamás?',
    });
  });

  it('varios bloques de texto se juntan en un mensaje', () => {
    const decision = interpretarRespuesta(
      respuesta({ content: [bloqueDeTexto('Hola.'), bloqueDeTexto('¿Cómo te llamás?')] }),
    );

    expect(decision).toMatchObject({ tipo: 'respuesta', texto: 'Hola.\n¿Cómo te llamás?' });
  });

  it('el texto se recorta', () => {
    const decision = interpretarRespuesta(respuesta({ content: [bloqueDeTexto('  Hola.  ')] }));

    expect(decision).toMatchObject({ tipo: 'respuesta', texto: 'Hola.' });
  });
});

describe('lo que vuelve y no sirve', () => {
  it('una función que no existe no se ejecuta', () => {
    // `crear_turno` es la del borrador que el plan reemplazó por
    // preparar + confirmar. Si el modelo la pide, no hay nada que ejecutar.
    expect(() =>
      interpretarRespuesta(
        respuesta({
          content: [bloqueDeFuncion('crear_turno', { servicio_id: 'srv-corte' })],
          stop_reason: 'tool_use',
        }),
      ),
    ).toThrow(/crear_turno/);
  });

  it('argumentos que no validan no llegan al ejecutor', () => {
    expect(() =>
      interpretarRespuesta(
        respuesta({
          content: [bloqueDeFuncion('cancelar_turno', { confirmado: 'sí' })],
          stop_reason: 'tool_use',
        }),
      ),
    ).toThrow(ErrorDeClaude);
  });

  it('el error de argumentos dice qué función y qué clave, y no el valor', () => {
    // Un log que copia los argumentos termina guardando el nombre de una
    // persona cada vez que el modelo se equivoca. Alcanza con saber dónde.
    let mensaje = '';
    try {
      interpretarRespuesta(
        respuesta({
          content: [bloqueDeFuncion('registrar_nombre', { nombre: '12345' })],
          stop_reason: 'tool_use',
        }),
      );
    } catch (error) {
      mensaje = error instanceof Error ? error.message : String(error);
    }

    expect(mensaje).toContain('registrar_nombre');
    expect(mensaje).toContain('nombre');
    expect(mensaje).not.toContain('12345');
  });

  it('una fecha en palabras es un argumento inválido, no una fecha', () => {
    // El modelo tiene que resolver "mañana" contra la referencia del prompt
    // (RF-2.15, D7). Si devuelve la palabra, el backend no la interpreta.
    expect(() =>
      interpretarRespuesta(
        respuesta({
          content: [
            bloqueDeFuncion('buscar_disponibilidad', {
              servicio_id: 'srv-corte',
              fecha_preferida: 'mañana',
            }),
          ],
          stop_reason: 'tool_use',
        }),
      ),
    ).toThrow(ErrorDeClaude);
  });

  it('un bloque de razonamiento no es una respuesta para el cliente', () => {
    // Con el esfuerzo bajo el razonamiento viene vacío, y contarlo como texto
    // le mandaría al cliente un mensaje en blanco o el razonamiento crudo.
    expect(() =>
      interpretarRespuesta(
        respuesta({ content: [{ type: 'thinking', thinking: 'a ver...', signature: 'abc' }] }),
      ),
    ).toThrow(ErrorDeClaude);
  });

  it('una respuesta sin nada utilizable no se inventa', () => {
    expect(() => interpretarRespuesta(respuesta({ content: [] }))).toThrow(ErrorDeClaude);
  });

  it('un texto vacío tampoco se le manda al cliente', () => {
    expect(() => interpretarRespuesta(respuesta({ content: [bloqueDeTexto('   ')] }))).toThrow(
      ErrorDeClaude,
    );
  });

  it('si se cortó por el techo de tokens y no hay función, no se contesta a medias', () => {
    expect(() =>
      interpretarRespuesta(
        respuesta({
          content: [bloqueDeTexto('Te paso los horarios: 9, 9:4')],
          stop_reason: 'max_tokens',
        }),
      ),
    ).toThrow(/max_tokens/);
  });

  it('pero una función completa se ejecuta igual aunque se haya cortado después', () => {
    const decision = interpretarRespuesta(
      respuesta({
        content: [bloqueDeFuncion('consultar_turno', {})],
        stop_reason: 'max_tokens',
      }),
    );

    expect(decision).toMatchObject({ tipo: 'funcion', funcion: 'consultar_turno' });
  });
});

describe('cuando el modelo se niega', () => {
  it('un rechazo deriva a una persona en vez de dar error', () => {
    // Un rechazo no se arregla reintentando: el mismo mensaje vuelve a ser
    // rechazado. Pedirle al cliente que escriba de nuevo sería un bucle, así
    // que lo mira una persona (RF-6.1).
    const decision = interpretarRespuesta(
      respuesta({
        content: [],
        stop_reason: 'refusal',
        stop_details: { type: 'refusal', category: 'general_harms', explanation: 'no' },
      }),
    );

    expect(decision).toEqual({
      tipo: 'funcion',
      origen: 'claude',
      funcion: 'derivar_a_humano',
      argumentos: { motivo: MOTIVO_RECHAZO },
    });
  });

  it('el motivo del rechazo pasa el esquema de la herramienta', () => {
    // Si no lo pasara, la derivación moriría en la validación justo en el caso
    // en el que hace falta.
    expect(() =>
      HERRAMIENTAS_POR_NOMBRE.derivar_a_humano.argumentos.parse({
        motivo: MOTIVO_RECHAZO,
      }),
    ).not.toThrow();
  });
});

describe('el contrato con el ciclo', () => {
  it('lo que falla en la API sale para arriba, para que el ciclo lo registre', async () => {
    // RNF-2 y RNF-6 son del ciclo: él avisa al cliente y deja la fila con
    // ERROR_INTERNO. Tragarse el error acá sería dejarlo sin las dos cosas.
    const create = vi.fn(async (_parametros: Anthropic.MessageCreateParamsNonStreaming) => {
      throw new Error('529 overloaded');
    });
    const agente = crearAgenteDeClaude({
      mensajes: { create } as unknown as MensajesDeClaude,
      leerDatos: async () => DATOS,
      modelo: MODELO,
      cache: false,
    });

    await expect(agente(CONTEXTO)).rejects.toThrow('529 overloaded');
  });

  it('no recibe la base: lo único que lee es el puerto de los datos del prompt', async () => {
    // El plan dice que este módulo nunca toca Postgres. Quien los lee es quien
    // lo arma, y acá entra por parámetro.
    const { agente, leerDatos } = agenteCon(respuesta({ content: [bloqueDeTexto('hola!')] }));

    await agente(CONTEXTO);

    expect(leerDatos).toHaveBeenCalledTimes(1);
  });

  it('una barbería sin servicios no rompe la llamada', async () => {
    const { agente, pedido } = agenteCon(respuesta({ content: [bloqueDeTexto('hola!')] }), {
      datos: { barberia: DATOS.barberia, servicios: [] },
    });

    await agente(CONTEXTO);

    expect(String(pedido().system)).toContain('No hay servicios cargados');
  });
});
