import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import {
  elPromptDeLaVuelta,
  elResultadoParaElModelo,
  MAXIMO_DE_TOKENS,
  type DatosDeLaBarberia,
  type MensajesDeClaude,
} from '../../src/agent/claude.client';
import {
  crearRedaccionDeClaude,
  crearRedactor,
  ENCABEZADO_DE_LOS_HECHOS,
  INSTRUCCION_DE_LA_REDACCION,
  MAXIMO_DE_TOKENS_DE_LA_REDACCION,
  type PedidoDeRedaccion,
} from '../../src/agent/redactor';
import type { ContextoDelAgente } from '../../src/conversation/orchestrator';
import type { EntradaDelHistorial } from '../../src/conversation/historial';
import { PREFIJO_DE_LA_REPETICION } from '../../src/messages/compose';
import type { DatosDeLaLlamada } from '../../src/messages/datos-de-la-salida';

/**
 * La segunda vuelta (R19, spec 007): la llamada que redacta el mensaje.
 *
 * **Ningún test de acá toca la red**, por lo mismo que en `claude.client.ts`: el
 * cliente del SDK entra por parámetro, así que no hay camino desde un test
 * hasta la API. La corrida cuesta cero tokens y no necesita `ANTHROPIC_API_KEY`.
 *
 * Lo que se prueba son las dos puntas, y la primera es la que importa más:
 *
 * 1. **Cuándo devuelve `null`.** Es el camino de RF-3.3 y el que decide si el
 *    cliente recibe algo: timeout, error de red, rechazo del modelo, texto
 *    cortado por el techo de tokens, texto vacío, o una respuesta que parece una
 *    decisión en vez de un borrador. En todos sale el molde, que el ciclo ya
 *    tiene compuesto, y **nunca silencio** (001, RNF-2).
 * 2. **Qué se le manda.** Que viajen los hechos del `tool_result` y nada más
 *    —ni un `id`, ni un instante UTC, ni un teléfono—, que no viaje ni una
 *    herramienta, y que el techo de tokens sea el chico y no los 16.000 de la
 *    primera vuelta.
 */

const MODELO = 'claude-haiku-5-5';

const HECHOS: DatosDeLaLlamada = {
  servicio: {
    nombre: 'Corte de pelo',
    precio: 17000,
    precioEnPesos: '$17.000',
    duracionMin: 40,
    duracionTexto: '40 min',
  },
  horarios: [
    { fecha: '2026-12-11', dia: 'el viernes', diaConNumero: 'el viernes 11', hora: '16:00' },
    { fecha: '2026-12-11', dia: 'el viernes', diaConNumero: 'el viernes 11', hora: '16:40' },
  ],
  pedida: '16:00',
  pedidaEstaLibre: true,
  primeraOfertaDeLaSesion: true,
  escrituraConfirmada: false,
};

const HISTORIAL: EntradaDelHistorial[] = [
  { rol: 'cliente', texto: 'hola, tenés lugar el viernes?', en: 1_760_000_000_000 },
  {
    rol: 'herramienta',
    funcion: 'buscar_disponibilidad',
    argumentos: { fecha: '2026-12-11' },
    resultado: 'ok',
    texto: 'El viernes tengo 16:00 y 16:40.',
    en: 1_760_000_030_000,
    datos: HECHOS,
  },
  { rol: 'cliente', texto: 'dale, a las 16 me va bien', en: 1_760_000_060_000 },
];

const PEDIDO: PedidoDeRedaccion = {
  promptBase: 'SOS QUIEN ATIENDE EL MOSTRADOR DE LA BARBERIA DE PRUEBA.',
  resultado: 'ok',
  hechos: HECHOS,
  mensajes: HISTORIAL,
};

/**
 * Una respuesta de la API, armada a mano.
 *
 * El `as` es un borde con un tercero, y la nota es la misma que en
 * `claude.client.test.ts`: `Anthropic.Message` trae una docena de campos de
 * medición que este módulo no lee, y completarlos sería inventar datos en un
 * test. Lo que sí está escrito es lo que el módulo mira.
 */
function respuesta(partes: { content: unknown[]; stop_reason?: string }): Anthropic.Message {
  return {
    id: 'msg_de_prueba',
    type: 'message',
    role: 'assistant',
    model: MODELO,
    content: partes.content,
    stop_reason: partes.stop_reason ?? 'end_turn',
    stop_sequence: null,
    stop_details: null,
    usage: { input_tokens: 1800, output_tokens: 40 },
  } as unknown as Anthropic.Message;
}

const bloqueDeTexto = (texto: string) => ({ type: 'text', text: texto, citations: null });

/** El redactor con un modelo falso que contesta siempre lo mismo. */
function redactorQueRecibe(mensaje: Anthropic.Message, modelo = MODELO) {
  const create = vi.fn(async (_parametros: Anthropic.MessageCreateParamsNonStreaming) => mensaje);
  const mensajes = { create } as unknown as MensajesDeClaude;

  return {
    redactar: crearRedactor({ mensajes, modelo }),
    pedido: () => create.mock.calls[0][0],
    llamadas: () => create.mock.calls.length,
  };
}

/** El redactor con un modelo que falla, que es el caso de RF-3.3. */
function redactorQueFalla(error: Error) {
  const create = vi.fn(async (_parametros: Anthropic.MessageCreateParamsNonStreaming) => {
    throw error;
  });
  const mensajes = { create } as unknown as MensajesDeClaude;

  return {
    redactar: crearRedactor({ mensajes, modelo: MODELO }),
    llamadas: () => create.mock.calls.length,
  };
}

/**
 * Lo que el redactor avisa cuando la llamada falla.
 *
 * Se silencia porque si no la corrida de la suite se llena de avisos, y se
 * **mira** porque una segunda vuelta que no llega sin dejar rastro no se puede
 * diagnosticar: es lo único que queda de ese camino hasta que R20 registre el
 * código en `EventoAgente`.
 */
function mirandoElAviso() {
  const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {});

  return {
    dijo: () => avisos.mock.calls.map((llamada) => String(llamada[0])).join('\n'),
    veces: () => avisos.mock.calls.length,
    listo: () => avisos.mockRestore(),
  };
}

/** El `system` del pedido, que acá siempre viaja como lista de bloques. */
function bloquesDelSistema(pedido: Anthropic.MessageCreateParamsNonStreaming): string[] {
  const bloques = pedido.system;
  if (!Array.isArray(bloques)) throw new Error('el system no viajó como lista de bloques');

  return bloques.map((bloque) => (bloque.type === 'text' ? bloque.text : ''));
}

const todoElPedido = (pedido: Anthropic.MessageCreateParamsNonStreaming) => JSON.stringify(pedido);

describe('el borrador que vuelve', () => {
  it('es el texto que escribió el modelo', async () => {
    const { redactar } = redactorQueRecibe(
      respuesta({ content: [bloqueDeTexto('Dale, te anoto el viernes a las 16:00.')] }),
    );

    expect(await redactar(PEDIDO)).toBe('Dale, te anoto el viernes a las 16:00.');
  });

  it('viene sin los espacios de los bordes, y con los bloques juntos', async () => {
    const { redactar } = redactorQueRecibe(
      respuesta({ content: [bloqueDeTexto('  Dale.  '), bloqueDeTexto('Te anoto a las 16:00.')] }),
    );

    expect(await redactar(PEDIDO)).toBe('Dale.\nTe anoto a las 16:00.');
  });

  it('es null cuando el modelo no devolvió texto', async () => {
    const { redactar } = redactorQueRecibe(respuesta({ content: [] }));

    expect(await redactar(PEDIDO)).toBeNull();
  });

  it('es null cuando el texto está vacío', async () => {
    const { redactar } = redactorQueRecibe(respuesta({ content: [bloqueDeTexto('   ')] }));

    expect(await redactar(PEDIDO)).toBeNull();
  });
});

/**
 * El camino de RF-3.3, que es el que decide si el cliente recibe algo.
 *
 * Los cinco casos terminan igual —`null`— y el ciclo manda el molde que ya
 * tenía compuesto. Acá no se reintenta y no se tira: una excepción que saliera
 * de este módulo rompería el ciclo en el único lugar donde ya hay una respuesta
 * correcta lista para mandar.
 */
describe('cuando la segunda vuelta no llega (RF-3.3)', () => {
  it('el timeout devuelve null', async () => {
    const timeout = new Error('Request timed out.');
    timeout.name = 'APIConnectionTimeoutError';
    const { redactar } = redactorQueFalla(timeout);
    const aviso = mirandoElAviso();

    expect(await redactar(PEDIDO)).toBeNull();

    aviso.listo();
  });

  it('un 429 devuelve null', async () => {
    const { redactar } = redactorQueFalla(new Error('429 rate_limit_error'));
    const aviso = mirandoElAviso();

    expect(await redactar(PEDIDO)).toBeNull();

    aviso.listo();
  });

  it('y lo avisa con el código y el error, sin una palabra del cliente', async () => {
    const { redactar } = redactorQueFalla(new Error('429 rate_limit_error'));
    const aviso = mirandoElAviso();

    await redactar(PEDIDO);
    const dicho = aviso.dijo();
    aviso.listo();

    expect(dicho).toContain('[redactor]');
    expect(dicho).toContain('ok');
    expect(dicho).toContain('429 rate_limit_error');
    // Lo que el cliente escribió no va a un log, y tampoco el texto del molde.
    expect(dicho).not.toContain('a las 16 me va bien');
  });

  // El bloque de texto no sobra: con un `content` vacío el `null` saldría igual
  // por no haber texto, y el test pasaría sin mirar el rechazo.
  it('el rechazo del modelo devuelve null, aunque venga con texto', async () => {
    const { redactar } = redactorQueRecibe(
      respuesta({ content: [bloqueDeTexto('No puedo ayudarte con eso.')], stop_reason: 'refusal' }),
    );

    expect(await redactar(PEDIDO)).toBeNull();
  });

  // Un texto cortado a mitad de palabra es peor que el molde, y el molde está.
  it('un texto cortado por el techo de tokens devuelve null', async () => {
    const { redactar } = redactorQueRecibe(
      respuesta({ content: [bloqueDeTexto('Dale, te anoto el vier')], stop_reason: 'max_tokens' }),
    );

    expect(await redactar(PEDIDO)).toBeNull();
  });

  // No puede pasar —el pedido no lleva herramientas— y el guardia está igual:
  // de acá no sale nada que el ciclo pueda confundir con una decisión (DT-1).
  it('una respuesta que pide una función devuelve null, aunque traiga texto', async () => {
    const { redactar } = redactorQueRecibe(
      respuesta({
        content: [
          bloqueDeTexto('Te busco un horario.'),
          { type: 'tool_use', id: 'toolu_1', name: 'buscar_disponibilidad', input: {} },
        ],
      }),
    );

    expect(await redactar(PEDIDO)).toBeNull();
  });

  // `aMensajesDeClaude` tira cuando el historial no tiene ni un mensaje del
  // cliente. En la primera vuelta eso corta el ciclo; acá no puede.
  it('un historial sin mensajes del cliente devuelve null y no tira', async () => {
    const { redactar } = redactorQueRecibe(respuesta({ content: [bloqueDeTexto('hola')] }));
    const aviso = mirandoElAviso();

    await expect(
      redactar({
        ...PEDIDO,
        mensajes: [{ rol: 'agente', texto: 'Buenas, ¿cómo va?', en: 1_760_000_000_000 }],
      }),
    ).resolves.toBeNull();

    expect(aviso.veces()).toBe(1);
    aviso.listo();
  });
});

describe('el cliente se llama una sola vez (RF-7.2)', () => {
  it('en el caso feliz', async () => {
    const { redactar, llamadas } = redactorQueRecibe(
      respuesta({ content: [bloqueDeTexto('Dale.')] }),
    );

    await redactar(PEDIDO);

    expect(llamadas()).toBe(1);
  });

  // El mutante (d) del plan: la segunda vuelta reintenta. Los cero reintentos
  // del SDK los pone quien arma el cliente (R18); lo que este test fija es que
  // acá no hay un bucle propio que los esquive.
  it('y también cuando falla: no se reintenta', async () => {
    const { redactar, llamadas } = redactorQueFalla(new Error('500 api_error'));
    const aviso = mirandoElAviso();

    expect(await redactar(PEDIDO)).toBeNull();
    expect(llamadas()).toBe(1);

    aviso.listo();
  });

  it('ni cuando el modelo rechaza', async () => {
    const { redactar, llamadas } = redactorQueRecibe(
      respuesta({ content: [bloqueDeTexto('No puedo ayudarte con eso.')], stop_reason: 'refusal' }),
    );

    await redactar(PEDIDO);

    expect(llamadas()).toBe(1);
  });
});

describe('lo que se le manda al modelo', () => {
  it('no viaja ni una herramienta: esta vuelta no decide nada (DT-1)', async () => {
    const { redactar, pedido } = redactorQueRecibe(
      respuesta({ content: [bloqueDeTexto('Dale.')] }),
    );

    await redactar(PEDIDO);

    expect(pedido().tools).toBeUndefined();
    expect(pedido().tool_choice).toBeUndefined();
  });

  it('el techo de tokens es el chico, y no los 16.000 de la primera vuelta', async () => {
    const { redactar, pedido } = redactorQueRecibe(
      respuesta({ content: [bloqueDeTexto('Dale.')] }),
    );

    await redactar(PEDIDO);

    expect(pedido().max_tokens).toBe(MAXIMO_DE_TOKENS_DE_LA_REDACCION);
    expect(MAXIMO_DE_TOKENS_DE_LA_REDACCION).toBeLessThan(MAXIMO_DE_TOKENS);
  });

  it('el modelo es el que se le pasó, no uno de acá', async () => {
    const { redactar, pedido } = redactorQueRecibe(
      respuesta({ content: [bloqueDeTexto('Dale.')] }),
      'claude-sonnet-5-5',
    );

    await redactar(PEDIDO);

    expect(pedido().model).toBe('claude-sonnet-5-5');
  });

  // Tres bloques y en este orden, porque es lo que le deja a R22 poner el
  // caché adelante: lo que no cambia primero, lo que cambia en cada llamada
  // último.
  it('el system son tres bloques: el prompt base, la instrucción y los hechos', async () => {
    const { redactar, pedido } = redactorQueRecibe(
      respuesta({ content: [bloqueDeTexto('Dale.')] }),
    );

    await redactar(PEDIDO);
    const bloques = bloquesDelSistema(pedido());

    expect(bloques).toHaveLength(3);
    expect(bloques[0]).toBe(PEDIDO.promptBase);
    expect(bloques[1]).toBe(INSTRUCCION_DE_LA_REDACCION);
    expect(bloques[2]).toContain(ENCABEZADO_DE_LOS_HECHOS);
  });

  it('el historial viaja convertido, y termina en el mensaje del cliente', async () => {
    const { redactar, pedido } = redactorQueRecibe(
      respuesta({ content: [bloqueDeTexto('Dale.')] }),
    );

    await redactar(PEDIDO);
    const mensajes = pedido().messages;
    const ultimo = mensajes[mensajes.length - 1];

    expect(ultimo.role).toBe('user');
    expect(ultimo.content).toBe('dale, a las 16 me va bien');
  });
});

/**
 * El cuarto *Hecho cuando* de R19: **los hechos que se mandan son los del
 * `tool_result` y nada más**.
 *
 * Se prueba contra `elResultadoParaElModelo`, que es la función con la que el
 * historial arma el `tool_result` de la primera vuelta. No es comodidad: es lo
 * que hace que las dos vueltas no puedan ver cosas distintas. Si alguien le
 * agrega un campo al `tool_result`, acá viaja solo; si alguien se lo agrega
 * **solo acá**, este test lo encuentra.
 */
describe('los hechos que viajan (RF-4.3)', () => {
  it('son exactamente el `tool_result`, con el código adentro', async () => {
    const { redactar, pedido } = redactorQueRecibe(
      respuesta({ content: [bloqueDeTexto('Dale.')] }),
    );

    await redactar(PEDIDO);
    const bloqueDeLosHechos = bloquesDelSistema(pedido())[2];

    expect(bloqueDeLosHechos).toContain(
      elResultadoParaElModelo({ resultado: 'ok', datos: HECHOS }),
    );
  });

  it('llevan el precio y la duración ya escritos, que es con lo que se redacta', async () => {
    const { redactar, pedido } = redactorQueRecibe(
      respuesta({ content: [bloqueDeTexto('Dale.')] }),
    );

    await redactar(PEDIDO);
    const todo = todoElPedido(pedido());

    expect(todo).toContain('$17.000');
    expect(todo).toContain('40 min');
  });

  it('no llevan nada que no esté en los hechos de este mensaje', async () => {
    const { redactar, pedido } = redactorQueRecibe(
      respuesta({ content: [bloqueDeTexto('Dale.')] }),
    );

    await redactar({ ...PEDIDO, hechos: { escrituraConfirmada: false }, mensajes: [HISTORIAL[0]] });
    const bloqueDeLosHechos = bloquesDelSistema(pedido())[2];

    expect(bloqueDeLosHechos).not.toContain('penalidad');
    expect(bloqueDeLosHechos).not.toContain('17000');
    expect(bloqueDeLosHechos).not.toContain('horarios');
  });

  it.each([
    ['un id de la base', 'srv-corte'],
    ['un instante UTC', '2026-12-11T19:00:00'],
    ['un teléfono', '543415550000'],
  ])('no lleva %s en ninguna parte del pedido', async (_caso, prohibido) => {
    const { redactar, pedido } = redactorQueRecibe(
      respuesta({ content: [bloqueDeTexto('Dale.')] }),
    );

    await redactar(PEDIDO);

    expect(todoElPedido(pedido())).not.toContain(prohibido);
  });
});

/**
 * La instrucción de la segunda vuelta.
 *
 * Son renglones de prompt, así que por **RF-1.6** ninguno cuenta como hecho
 * hasta que el juez lo mida: lo que estos tests fijan no es que el modelo
 * obedezca, es que el renglón no se borre sin que nadie se entere.
 */
/**
 * El renglón de la concisión (R23), que entró **después de medir**.
 *
 * La corrida del 2026-12-09 bajó dos casos de concisión 5 a 3 con el mismo
 * motivo del juez: *"repite todos los datos del turno que el cliente ya
 * conoce"*. Como todo renglón de prompt, **no cuenta como hecho hasta que el
 * juez lo mida** (RF-1.6); lo que estos tests fijan es que no se borre y que
 * siga **acá y no en el prompt compartido**, porque el defecto es solo de la
 * segunda vuelta: los moldes de la primera no repiten nada.
 */
describe('el renglón de la concisión (R23)', () => {
  it('le pide no repetir lo que el cliente ya leyó', () => {
    expect(INSTRUCCION_DE_LA_REDACCION).toContain('No le repitas lo que ya sabe');
  });

  it('y aclara que los datos se dicen cuando hacen falta, no todos', () => {
    expect(INSTRUCCION_DE_LA_REDACCION).toContain('**cuando hacen falta**');
  });

  it('vive en la instrucción y no en el prompt base, que es de las dos vueltas', () => {
    // El prompt compartido gobierna también la primera vuelta, que decide
    // funciones: un renglón de redacción ahí le cambia el comportamiento a
    // algo que no tiene el defecto.
    // `elPromptDeLaVuelta` es la función que arma el prompt de las **dos**
    // vueltas desde R20: si el renglón estuviera ahí, estaría en las dos.
    expect(elPromptDeLaVuelta(DATOS_DE_LA_BARBERIA, CONTEXTO)).not.toContain(
      'No le repitas lo que ya sabe',
    );
  });
});

describe('la instrucción de la segunda vuelta', () => {
  // La deuda que R15 le dejó a esta tarea: el prefijo llega al modelo por el
  // historial, en su propia boca, y puede copiarlo. Acá queda nombrado, y con
  // la constante de `compose.ts` y no con una copia.
  it('le avisa del prefijo de la repetición, que R15 le dejó anotado', () => {
    expect(INSTRUCCION_DE_LA_REDACCION).toContain(PREFIJO_DE_LA_REPETICION);
  });

  it('no repite el tono, que ya viene en el prompt base', () => {
    expect(INSTRUCCION_DE_LA_REDACCION).not.toContain('rioplatense');
  });
});

/**
 * El adaptador que el ciclo usa (R20).
 *
 * Es lo que convierte el puerto `Redaccion` de `orchestrator.ts` en una llamada
 * al redactor de arriba, y lo único que agrega es **el prompt**. Por eso el test
 * que importa es el primero: que ese prompt sea **el mismo** que manda la
 * primera vuelta, atado a `elPromptDeLaVuelta` y no a un literal copiado.
 */
const DATOS_DE_LA_BARBERIA: DatosDeLaBarberia = {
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
  cliente: { id: 'cli-1', nombre: 'Mateo' },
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
  mensajes: HISTORIAL,
  idRespuesta: null,
  ahora: new Date('2026-12-09T17:30:00Z'),
};

function redaccionQueRecibe(mensaje: Anthropic.Message) {
  const create = vi.fn(async (_parametros: Anthropic.MessageCreateParamsNonStreaming) => mensaje);
  const leerDatos = vi.fn(async (_barberiaId: string) => DATOS_DE_LA_BARBERIA);

  return {
    redaccion: crearRedaccionDeClaude({
      mensajes: { create } as unknown as MensajesDeClaude,
      leerDatos,
      modelo: MODELO,
    }),
    leerDatos,
    pedido: () => create.mock.calls[0][0],
  };
}

describe('crearRedaccionDeClaude: el adaptador del ciclo', () => {
  it('manda el mismo prompt que la primera vuelta', async () => {
    const { redaccion, pedido } = redaccionQueRecibe(
      respuesta({ content: [bloqueDeTexto('Dale.')] }),
    );

    await redaccion({ resultado: 'ok', hechos: HECHOS }, CONTEXTO);

    expect(bloquesDelSistema(pedido())[0]).toBe(elPromptDeLaVuelta(DATOS_DE_LA_BARBERIA, CONTEXTO));
  });

  it('lee los datos de la barbería del contexto, una sola vez', async () => {
    const { redaccion, leerDatos } = redaccionQueRecibe(
      respuesta({ content: [bloqueDeTexto('Dale.')] }),
    );

    await redaccion({ resultado: 'ok', hechos: HECHOS }, CONTEXTO);

    expect(leerDatos).toHaveBeenCalledTimes(1);
    expect(leerDatos).toHaveBeenCalledWith('barb-1');
  });

  it('le pasa al redactor el código, los hechos y el historial del ciclo', async () => {
    const { redaccion, pedido } = redaccionQueRecibe(
      respuesta({ content: [bloqueDeTexto('Dale.')] }),
    );

    await redaccion({ resultado: 'SLOT_OCUPADO', hechos: HECHOS }, CONTEXTO);
    const bloques = bloquesDelSistema(pedido());

    expect(bloques[2]).toContain(
      elResultadoParaElModelo({ resultado: 'SLOT_OCUPADO', datos: HECHOS }),
    );
    expect(pedido().messages.at(-1)?.content).toBe('dale, a las 16 me va bien');
  });

  it('devuelve el borrador que escribió el modelo', async () => {
    const { redaccion } = redaccionQueRecibe(
      respuesta({ content: [bloqueDeTexto('Dale, te anoto a las 16:00.')] }),
    );

    expect(await redaccion({ resultado: 'ok', hechos: HECHOS }, CONTEXTO)).toBe(
      'Dale, te anoto a las 16:00.',
    );
  });

  // La guarda la pone el ciclo y no este archivo: `segundaVuelta` en
  // `orchestrator.ts` agarra esto y manda el molde (RF-3.3). Acá se deja tirar a
  // propósito, porque tapar un error de base en dos lugares es tenerlo tapado en
  // ninguno: el que sabe que hay un molde listo es el ciclo.
  it('si la base no contesta, tira: la guarda es del ciclo', async () => {
    const create = vi.fn(async (_p: Anthropic.MessageCreateParamsNonStreaming) =>
      respuesta({ content: [bloqueDeTexto('Dale.')] }),
    );
    const redaccion = crearRedaccionDeClaude({
      mensajes: { create } as unknown as MensajesDeClaude,
      leerDatos: async () => {
        throw new Error('se cayó Postgres');
      },
      modelo: MODELO,
    });

    await expect(redaccion({ resultado: 'ok', hechos: HECHOS }, CONTEXTO)).rejects.toThrow(
      'se cayó Postgres',
    );
    expect(create).not.toHaveBeenCalled();
  });
});
