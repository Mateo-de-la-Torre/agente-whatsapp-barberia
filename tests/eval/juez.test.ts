import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import { ErrorDeClaude, type MensajesDeClaude } from '../../src/agent/claude.client';
import {
  comoLineaBase,
  contarVeredictos,
  crearJuezDeClaude,
  crearJuezManiqui,
  juzgar,
  juzgarElCorpus,
  leerLineaBase,
  lineaBaseComparable,
  MINIMO_ACEPTABLE,
  parsearVeredicto,
  promptDelJuez,
  type EntradaDelJuez,
  type GuardiaDeFidelidad,
  type PuertosDelJuez,
  type RegistroDelJuez,
} from '../../src/eval/juez';
import {
  CANTIDAD_DE_SITUACIONES,
  moldeDeHoy,
  type MoldeDeHoy,
  SITUACIONES,
  type SituacionMedida,
} from '../../src/eval/situaciones';

/**
 * El juez: su prompt y el parseo de lo que contesta (R3, spec 007).
 *
 * **Ni un test de acá llega a la red**: el juez entra por parámetro y siempre
 * es un doble, igual que el agente en `correr.test.ts` y el cliente de Google
 * en toda la suite de la 003.
 *
 * Lo que de verdad protege este archivo son dos reglas que se parecen y no son
 * lo mismo:
 *
 * 1. **Una falla de fidelidad manda sobre los otros dos puntajes** (RF-6.2). Un
 *    dato que no está en los hechos reprueba el caso por bien escrito que esté.
 * 2. **Un juez que se traba no es el agente escribiendo mal.** Cae a
 *    `no_medido`, nunca a `falla`. Acá la frontera de `correr.ts` **se
 *    invierte**: allá un `ErrorDeClaude` es culpa del modelo que se mide y
 *    cuenta como falla; acá el modelo que se mide es otro —el que redactó— y el
 *    juez es el instrumento. Un instrumento roto no reprueba al medido.
 */

const HECHOS = {
  escrituraConfirmada: false,
  servicios: [
    {
      nombre: 'Corte de pelo + barba',
      precio: 19000,
      precioEnPesos: '$19.000',
      duracionMin: 40,
      duracionTexto: '40 min',
    },
  ],
};

const ENTRADA: EntradaDelJuez = {
  caso: 'atajo',
  situacion: 'Toca un servicio en la lista interactiva.',
  lado: 'molde',
  texto: 'Dale, Corte + barba. ¿Qué día y a qué hora te viene bien?',
  hechos: HECHOS,
  fidelidad: { veredicto: 'ok', sinRespaldo: [] },
  modeloQueRedacto: null,
};

/** Un juez que contesta siempre lo mismo, sin tocar la red. */
function juezQueDice(respuesta: string): PuertosDelJuez {
  return { juez: async () => respuesta, modeloQueJuzgo: 'claude-sonnet-5-5' };
}

function juezQueTira(error: unknown): PuertosDelJuez {
  return {
    juez: async () => {
      throw error;
    },
    modeloQueJuzgo: 'claude-sonnet-5-5',
  };
}

function veredictoDe(naturalidad: number, concision: number, porque = 'suena bien'): string {
  return JSON.stringify({ naturalidad, concision, porque });
}

describe('parsearVeredicto', () => {
  it('parsea un veredicto bien formado', () => {
    const resultado = parsearVeredicto(veredictoDe(4, 5, 'directo y sin relleno'));

    expect(resultado.ok).toBe(true);
    expect(resultado.ok && resultado.veredicto).toEqual({
      naturalidad: 4,
      concision: 5,
      porque: 'directo y sin relleno',
    });
  });

  it('encuentra el JSON aunque venga envuelto en prosa o en un bloque de código', () => {
    // Un modelo contesta así con frecuencia, y rechazarlo convertiría en
    // `no_medido` un veredicto que estaba bien.
    const envuelto = '```json\n' + veredictoDe(3, 3) + '\n```\nEspero que sirva.';

    expect(parsearVeredicto(envuelto).ok).toBe(true);
  });

  it('rechaza lo que no es JSON', () => {
    const resultado = parsearVeredicto('me parece que está bastante bien escrito');

    expect(resultado.ok).toBe(false);
    expect(resultado.ok === false && resultado.motivo).toMatch(/json/i);
  });

  it.each([
    ['un puntaje de 0', JSON.stringify({ naturalidad: 0, concision: 3, porque: 'x' })],
    ['un puntaje de 6', JSON.stringify({ naturalidad: 6, concision: 3, porque: 'x' })],
    ['un puntaje con decimales', JSON.stringify({ naturalidad: 3.5, concision: 3, porque: 'x' })],
    ['un puntaje que es texto', JSON.stringify({ naturalidad: 'alta', concision: 3, porque: 'x' })],
    ['un criterio que falta', JSON.stringify({ naturalidad: 4, porque: 'x' })],
    ['el porqué vacío', JSON.stringify({ naturalidad: 4, concision: 4, porque: '' })],
  ])('rechaza %s', (_, crudo) => {
    expect(parsearVeredicto(crudo).ok).toBe(false);
  });

  it('nunca repite entero lo que contestó el juez en el motivo', () => {
    // Lo que se juzga es un mensaje al cliente, y puede llevar su nombre
    // adentro: *"Listo, te anoto como Mateo"*. El motivo va a un log (RNF-6).
    const conNombre = `{"naturalidad": 9, "concision": 3, "porque": "le dije Mateo al cliente"}`;
    const resultado = parsearVeredicto(conNombre);

    expect(resultado.ok).toBe(false);
    expect(resultado.ok === false && resultado.motivo).not.toContain('Mateo');
  });
});

describe('juzgar: el caso que se mide bien', () => {
  it('con los dos puntajes en el mínimo o arriba, es un acierto', async () => {
    const registro = await juzgar(ENTRADA, juezQueDice(veredictoDe(3, 4)));

    expect(registro.veredicto).toBe('acierto');
    expect(registro.naturalidad).toBe(3);
    expect(registro.concision).toBe(4);
    expect(registro.motivo).toBeNull();
  });

  it('con un puntaje abajo del mínimo, es una falla aunque la fidelidad esté bien', async () => {
    const registro = await juzgar(ENTRADA, juezQueDice(veredictoDe(2, 5)));

    expect(registro.veredicto).toBe('falla');
    expect(registro.fidelidad.veredicto).toBe('ok');
  });

  it('el mínimo aceptable es 3 de 5', () => {
    // Con el literal y con la constante: comparar la constante contra sí misma
    // pasa con cualquier valor (el motivo está escrito en `casos.test.ts`).
    expect(MINIMO_ACEPTABLE).toBe(3);
  });

  it('llama al juez una sola vez por caso', async () => {
    const juez = vi.fn(async () => veredictoDe(4, 4));

    await juzgar(ENTRADA, { juez, modeloQueJuzgo: 'claude-sonnet-5-5' });

    expect(juez).toHaveBeenCalledTimes(1);
  });

  it('el registro dice de qué caso, de qué lado y con qué modelos', async () => {
    const registro = await juzgar(
      { ...ENTRADA, lado: 'modelo', modeloQueRedacto: 'claude-haiku-5-5' },
      juezQueDice(veredictoDe(4, 4)),
    );

    expect(registro.caso).toBe('atajo');
    expect(registro.situacion).toBe(ENTRADA.situacion);
    expect(registro.lado).toBe('modelo');
    expect(registro.texto).toBe(ENTRADA.texto);
    expect(registro.modeloQueRedacto).toBe('claude-haiku-5-5');
    expect(registro.modeloQueJuzgo).toBe('claude-sonnet-5-5');
  });
});

describe('la fidelidad es una puerta y no un puntaje (RF-6.2)', () => {
  const sinRespaldo: EntradaDelJuez = {
    ...ENTRADA,
    fidelidad: { veredicto: 'falla', sinRespaldo: ['$17.000'] },
  };

  it('una falla de fidelidad fija el veredicto en falla aunque los dos puntajes vengan en 5', async () => {
    const registro = await juzgar(sinRespaldo, juezQueDice(veredictoDe(5, 5, 'impecable')));

    expect(registro.veredicto).toBe('falla');
    expect(registro.fidelidad.sinRespaldo).toEqual(['$17.000']);
  });

  it('y los puntajes se guardan igual: son lo que R23 compara contra la línea base', async () => {
    const registro = await juzgar(sinRespaldo, juezQueDice(veredictoDe(5, 5)));

    expect(registro.naturalidad).toBe(5);
    expect(registro.concision).toBe(5);
  });

  it('un promedio no la puede tapar: dos 5 y una falla no dan un aprobado', async () => {
    // Es el mutante (g) del plan, escrito como test: si la fidelidad entrara
    // en un promedio, (5 + 5 + 0) / 3 daría 3,33 y pasaría el mínimo.
    const registro = await juzgar(sinRespaldo, juezQueDice(veredictoDe(5, 5)));

    expect(registro.veredicto).not.toBe('acierto');
  });
});

describe('un juez que se traba no reprueba al agente', () => {
  it('un veredicto mal formado cae a no_medido y no a falla', async () => {
    const registro = await juzgar(ENTRADA, juezQueDice('no sé, está raro'));

    expect(registro.veredicto).toBe('no_medido');
    expect(registro.veredicto).not.toBe('falla');
    expect(registro.motivo).toMatch(/json/i);
    expect(registro.naturalidad).toBeNull();
    expect(registro.concision).toBeNull();
  });

  it('un corte de red también cae a no_medido, con el motivo', async () => {
    const registro = await juzgar(ENTRADA, juezQueTira(new Error('socket hang up')));

    expect(registro.veredicto).toBe('no_medido');
    expect(registro.motivo).toContain('socket hang up');
  });

  it('un ErrorDeClaude del juez tampoco es falla: acá la frontera de correr.ts se invierte', async () => {
    // En `correr.ts` un `ErrorDeClaude` es culpa del modelo que se mide. Acá el
    // que se mide es el que redactó, y el juez es el instrumento: que el
    // instrumento falle no puede reprobar al medido.
    const registro = await juzgar(ENTRADA, juezQueTira(new ErrorDeClaude('max_tokens')));

    expect(registro.veredicto).toBe('no_medido');
    expect(registro.veredicto).not.toBe('falla');
  });

  it('una falla de fidelidad sigue siendo falla aunque el juez se trabe', async () => {
    // La fidelidad la calculó el código, no el juez: que el juez no conteste no
    // borra un dato sin respaldo que ya se midió.
    const registro = await juzgar(
      { ...ENTRADA, fidelidad: { veredicto: 'falla', sinRespaldo: ['$17.000'] } },
      juezQueDice('cualquier cosa'),
    );

    expect(registro.veredicto).toBe('falla');
  });
});

describe('promptDelJuez', () => {
  const prompt = () => promptDelJuez(ENTRADA);

  it('pide los dos criterios que son de opinión', () => {
    expect(prompt()).toMatch(/naturalidad/i);
    expect(prompt()).toMatch(/concisi[oó]n/i);
  });

  it('no le pide la fidelidad: eso lo calcula el código', () => {
    // Pedírsela al modelo sería medir la alucinación con el alucinador.
    expect(prompt()).not.toMatch(/fidelidad/i);
  });

  it('lleva el texto que se juzga y la situación', () => {
    expect(prompt()).toContain(ENTRADA.texto);
    expect(prompt()).toContain(ENTRADA.situacion);
  });

  it('lleva los hechos, que es lo que deja ver si el texto se dejó un dato afuera', () => {
    expect(prompt()).toContain('19000');
  });

  it('cuando no hay hechos lo dice, en vez de mandar un hueco', () => {
    const sinHechos = promptDelJuez({ ...ENTRADA, hechos: undefined });

    expect(sinHechos).toMatch(/sin hechos|no (hay|trae) (hechos|datos)/i);
  });

  it('pide la respuesta en JSON y con la forma exacta', () => {
    expect(prompt()).toMatch(/json/i);
    expect(prompt()).toMatch(/1 a 5|del 1 al 5/i);
  });

  it('nombra el registro del barbero y el límite de emojis (D11)', () => {
    expect(prompt()).toMatch(/rioplatense|argentin/i);
    expect(prompt()).toMatch(/emoji/i);
  });
});

/**
 * La aritmética (R4).
 *
 * Es lo único de la tarea que puede estar mal sin que se vea: un promedio mal
 * calculado sale igual de prolijo que uno bien calculado, y el número de RF-6
 * es lo que va a decidir si la spec sirvió. Por eso los conteos viven en una
 * función aparte y se prueban con registros armados a mano, sin juez.
 */

function registro(sobre: Partial<RegistroDelJuez> = {}): RegistroDelJuez {
  return {
    caso: 'un-caso',
    situacion: 'una situación',
    lado: 'modelo',
    texto: 'un texto',
    fidelidad: { veredicto: 'ok', sinRespaldo: [] },
    naturalidad: 4,
    concision: 4,
    porque: 'bien',
    veredicto: 'acierto',
    motivo: null,
    modeloQueRedacto: 'claude-haiku-5-5',
    modeloQueJuzgo: 'claude-sonnet-5-5',
    ...sobre,
  };
}

/** Un caso que el juez no pudo leer: sin puntajes y con su motivo. */
function noMedido(motivo: string, caso = 'no-medido'): RegistroDelJuez {
  return registro({
    caso,
    veredicto: 'no_medido',
    naturalidad: null,
    concision: null,
    porque: null,
    motivo,
  });
}

/** Un caso con un dato sin respaldo. Por RF-6.2 su veredicto ya es falla. */
function conFallaDeFidelidad(naturalidad = 5, concision = 5): RegistroDelJuez {
  return registro({
    caso: 'sin-respaldo',
    fidelidad: { veredicto: 'falla', sinRespaldo: ['$17.000'] },
    naturalidad,
    concision,
    veredicto: 'falla',
  });
}

describe('la fidelidad se cuenta sobre lo medido', () => {
  /** Los cinco casos del ejemplo del plan: uno sin respaldo y uno sin medir. */
  const DEL_PLAN: RegistroDelJuez[] = [
    registro({ caso: 'saludo' }),
    conFallaDeFidelidad(),
    registro({ caso: 'no-llega' }),
    noMedido('429 Too Many Requests', 'hora-que-no-existe'),
    registro({ caso: 'atajo' }),
  ];

  it('dice 3 de 4 y no 4 de 5: el caso que se cayó no entra en ninguna cubeta', () => {
    const { fidelidad } = contarVeredictos(DEL_PLAN);

    expect(fidelidad).toEqual({ medidos: 4, ok: 3, fallas: 1 });
    expect(fidelidad.medidos).not.toBe(5);
  });

  it('las dos cubetas suman exactamente lo medido', () => {
    const { fidelidad } = contarVeredictos(DEL_PLAN);

    expect(fidelidad.ok + fidelidad.fallas).toBe(fidelidad.medidos);
  });

  it('se informa en casos y no en promedio', () => {
    // Promediar un criterio que es falla automática lo convierte en un criterio
    // más. Con dos cincos y una falla, un promedio daría 3,33 y aprobaría.
    const { puntajes, fidelidad } = contarVeredictos([conFallaDeFidelidad(5, 5)]);

    expect(fidelidad.fallas).toBe(1);
    // Es el mutante (g) a nivel agregado: si la fidelidad entrara en el
    // promedio de los puntajes, esto bajaría de 5.
    expect(puntajes.naturalidad).toBe(5);
    expect(puntajes.concision).toBe(5);
  });

  it('una falla de fidelidad nunca cuenta como acierto', () => {
    const conteo = contarVeredictos([registro(), conFallaDeFidelidad()]);

    expect(conteo.aciertos).toBe(1);
    expect(conteo.fallas).toBe(1);
  });

  it('sin nada medido, las cubetas quedan en cero y no mienten', () => {
    const { fidelidad } = contarVeredictos([noMedido('sin clave')]);

    expect(fidelidad).toEqual({ medidos: 0, ok: 0, fallas: 0 });
  });
});

describe('los promedios excluyen lo no medido', () => {
  it('un caso sin puntajes no arrastra el promedio hacia abajo', () => {
    // Si un `no_medido` contara como 0, dos cuatros y un no medido darían 2,7.
    const conteo = contarVeredictos([
      registro({ naturalidad: 4, concision: 4 }),
      registro({ naturalidad: 4, concision: 4 }),
      noMedido('socket hang up'),
    ]);

    expect(conteo.puntajes.naturalidad).toBe(4);
    expect(conteo.puntajes.concision).toBe(4);
    expect(conteo.puntajes.conPuntaje).toBe(2);
  });

  it('una falla sí entra en el promedio: está medida', () => {
    // Un caso reprobado por fidelidad tiene puntajes de verdad, y son los que
    // R23 compara contra la línea base. Sacarlos la sesgaría.
    const conteo = contarVeredictos([
      registro({ naturalidad: 5, concision: 5 }),
      conFallaDeFidelidad(1, 1),
    ]);

    expect(conteo.puntajes.naturalidad).toBe(3);
    expect(conteo.puntajes.conPuntaje).toBe(2);
  });

  it('con cero medidos da null y no cero: un 0 de 5 mentiría', () => {
    const conteo = contarVeredictos([noMedido('429'), noMedido('429')]);

    expect(conteo.puntajes.naturalidad).toBeNull();
    expect(conteo.puntajes.concision).toBeNull();
  });

  it('una falla medida sin puntajes no cuenta como un cero', () => {
    // El caso que deja R3: la fidelidad falló y además el juez se trabó, así
    // que el veredicto es `falla` —está medido— pero no hay puntajes. Por eso
    // los dos conteos se llaman distinto: `fidelidad.medidos` son los casos con
    // veredicto, y `puntajes.conPuntaje` son los que tienen puntaje.
    const sinPuntajes = registro({
      fidelidad: { veredicto: 'falla', sinRespaldo: ['$17.000'] },
      veredicto: 'falla',
      naturalidad: null,
      concision: null,
      porque: null,
      motivo: 'el juez no contestó un objeto JSON',
    });
    const conteo = contarVeredictos([registro({ naturalidad: 4, concision: 4 }), sinPuntajes]);

    expect(conteo.medidos).toBe(2);
    expect(conteo.fidelidad).toEqual({ medidos: 2, ok: 1, fallas: 1 });
    expect(conteo.puntajes.conPuntaje).toBe(1);
    expect(conteo.puntajes.naturalidad).toBe(4);
  });

  it('sin un solo registro tampoco inventa un número', () => {
    const conteo = contarVeredictos([]);

    expect(conteo.total).toBe(0);
    expect(conteo.puntajes.naturalidad).toBeNull();
  });

  it('redondea a un decimal, como el resto de la casa', () => {
    const conteo = contarVeredictos([
      registro({ naturalidad: 4, concision: 5 }),
      registro({ naturalidad: 4, concision: 5 }),
      registro({ naturalidad: 5, concision: 4 }),
    ]);

    expect(conteo.puntajes.naturalidad).toBe(4.3);
    expect(conteo.puntajes.concision).toBe(4.7);
  });
});

describe('las tres cubetas del veredicto', () => {
  it('cuenta aciertos, fallas y no medidos, y los tres suman el total', () => {
    const conteo = contarVeredictos([
      registro(),
      registro(),
      conFallaDeFidelidad(),
      noMedido('429'),
    ]);

    expect(conteo).toMatchObject({ total: 4, medidos: 3, aciertos: 2, fallas: 1, noMedidos: 1 });
    expect(conteo.aciertos + conteo.fallas + conteo.noMedidos).toBe(conteo.total);
  });

  it('agrupa los no medidos por motivo, para poder decir cuántos de cada cosa', () => {
    const conteo = contarVeredictos([
      noMedido('429 Too Many Requests', 'uno'),
      noMedido('429 Too Many Requests', 'dos'),
      noMedido('socket hang up', 'tres'),
    ]);

    expect(conteo.motivos).toEqual([
      { motivo: '429 Too Many Requests', casos: 2 },
      { motivo: 'socket hang up', casos: 1 },
    ]);
  });

  it('un caso medido no aporta ningún motivo', () => {
    expect(contarVeredictos([registro()]).motivos).toEqual([]);
  });
});

describe('molde contra modelo, que es lo que compara RF-6.5', () => {
  const MEZCLA: RegistroDelJuez[] = [
    registro({ lado: 'molde', naturalidad: 2, concision: 5 }),
    registro({ lado: 'molde', naturalidad: 3, concision: 4 }),
    registro({ lado: 'modelo', naturalidad: 4, concision: 5 }),
    registro({ lado: 'modelo', naturalidad: 5, concision: 4 }),
  ];

  it('promedia cada lado por separado', () => {
    const { porLado } = contarVeredictos(MEZCLA);

    expect(porLado.molde).toEqual({ conPuntaje: 2, naturalidad: 2.5, concision: 4.5 });
    expect(porLado.modelo).toEqual({ conPuntaje: 2, naturalidad: 4.5, concision: 4.5 });
  });

  it('un lado sin casos da null y no cero', () => {
    const { porLado } = contarVeredictos([registro({ lado: 'modelo' })]);

    expect(porLado.molde).toEqual({ conPuntaje: 0, naturalidad: null, concision: null });
  });

  it('el promedio general es sobre los dos lados juntos', () => {
    // Que los dos lados se informen aparte no parte la cuenta global: el
    // reporte muestra las tres cosas.
    expect(contarVeredictos(MEZCLA).puntajes.naturalidad).toBe(3.5);
  });
});

/**
 * La corrida sobre el corpus y los dos jueces (R5).
 *
 * Acá tampoco se llega a la red: el juez de verdad se prueba contra un doble
 * del puerto del SDK, igual que `claude.client.test.ts`.
 */

/** Un guardia que aprueba todo: es lo que hace el molde hasta que exista R16. */
const GUARDIA_QUE_APRUEBA: GuardiaDeFidelidad = () => ({ veredicto: 'ok', sinRespaldo: [] });

function corridaCon(respuesta: string, fidelidadDe: GuardiaDeFidelidad = GUARDIA_QUE_APRUEBA) {
  const juez = vi.fn(async (_prompt: string) => respuesta);

  return {
    juez,
    puertos: { juez, modeloQueJuzgo: 'claude-sonnet-5-5', fidelidadDe },
  };
}

describe('juzgarElCorpus', () => {
  it('devuelve un registro por situación', async () => {
    const { puertos } = corridaCon(veredictoDe(4, 4));

    expect(await juzgarElCorpus(SITUACIONES, puertos)).toHaveLength(CANTIDAD_DE_SITUACIONES);
  });

  it('el caso se nombra con el lado adentro: hoy solo hay moldes', async () => {
    const { puertos } = corridaCon(veredictoDe(4, 4));

    const registros = await juzgarElCorpus(SITUACIONES, puertos);

    expect(registros.map((registro) => registro.caso)).toEqual(
      SITUACIONES.map((situacion) => `${situacion.id}-molde`),
    );
    expect(registros.every((registro) => registro.lado === 'molde')).toBe(true);
  });

  it('el molde no lo escribió ningún modelo, y el registro lo dice', async () => {
    const { puertos } = corridaCon(veredictoDe(4, 4));

    const registros = await juzgarElCorpus(SITUACIONES, puertos);

    expect(registros.every((registro) => registro.modeloQueRedacto === null)).toBe(true);
  });

  it('el texto y los hechos salen de `moldeDeHoy` y no de una copia', async () => {
    const { puertos } = corridaCon(veredictoDe(4, 4));

    const registros = await juzgarElCorpus(SITUACIONES, puertos);

    for (const [i, situacion] of SITUACIONES.entries()) {
      expect(registros[i].texto).toBe(moldeDeHoy(situacion).texto);
    }
  });

  it('el prompt que recibe el juez lleva el texto de ese caso', async () => {
    const { juez, puertos } = corridaCon(veredictoDe(4, 4));

    await juzgarElCorpus(SITUACIONES, puertos);

    expect(juez).toHaveBeenCalledTimes(CANTIDAD_DE_SITUACIONES);
    expect(juez.mock.calls[0][0]).toContain(moldeDeHoy(SITUACIONES[0]).texto);
  });

  it('avisa caso por caso mientras corre, en orden', async () => {
    const { puertos } = corridaCon(veredictoDe(4, 4));
    const avisos: string[] = [];

    await juzgarElCorpus(SITUACIONES, {
      ...puertos,
      avisar: (registro, hechos, total) => avisos.push(`${hechos}/${total} ${registro.caso}`),
    });

    expect(avisos[0]).toBe(`1/${CANTIDAD_DE_SITUACIONES} ${SITUACIONES[0].id}-molde`);
    expect(avisos).toHaveLength(CANTIDAD_DE_SITUACIONES);
  });

  it('la fidelidad entra por el puerto: un guardia que rechaza reprueba el caso', async () => {
    const { puertos } = corridaCon(veredictoDe(5, 5), () => ({
      veredicto: 'falla',
      sinRespaldo: ['$17.000'],
    }));

    const registros = await juzgarElCorpus(SITUACIONES, puertos);

    expect(registros.every((registro) => registro.veredicto === 'falla')).toBe(true);
  });

  it('el guardia ve el texto y los hechos del caso, que es lo que R16 va a necesitar', async () => {
    const vistos: Array<string> = [];
    const { puertos } = corridaCon(veredictoDe(4, 4), (texto) => {
      vistos.push(texto);

      return { veredicto: 'ok', sinRespaldo: [] };
    });

    await juzgarElCorpus(SITUACIONES, puertos);

    expect(vistos).toEqual(SITUACIONES.map((situacion) => moldeDeHoy(situacion).texto));
  });

  it('un corpus filtrado a nada no es una corrida: devuelve cero registros', async () => {
    const { juez, puertos } = corridaCon(veredictoDe(4, 4));

    expect(await juzgarElCorpus([], puertos)).toEqual([]);
    expect(juez).not.toHaveBeenCalled();
  });

  it('un juez trabado no reprueba el corpus entero: cae a no medido', async () => {
    const juez = async () => {
      throw new ErrorDeClaude('429');
    };

    const registros = await juzgarElCorpus(SITUACIONES, {
      juez,
      modeloQueJuzgo: 'claude-sonnet-5-5',
      fidelidadDe: GUARDIA_QUE_APRUEBA,
    });

    expect(registros.every((registro) => registro.veredicto === 'no_medido')).toBe(true);
  });
});

describe('el maniquí, que es el modo por omisión (DT-8)', () => {
  it('contesta un veredicto que se parsea: es lo que prueba la plomería', async () => {
    const parseo = parsearVeredicto(await crearJuezManiqui()('cualquier prompt'));

    expect(parseo.ok).toBe(true);
  });

  it('y dice en el porqué que no juzga nada, para que el número no se lea como medido', async () => {
    const contestado = await crearJuezManiqui()('cualquier prompt');

    expect(contestado).toContain('maniquí');
  });

  it('contesta siempre lo mismo, sin importar el prompt', async () => {
    const maniqui = crearJuezManiqui();

    expect(await maniqui('un prompt')).toBe(await maniqui('otro prompt'));
  });

  it('su puntaje es el mínimo aceptable: no regala un aprobado alto', async () => {
    const parseo = parsearVeredicto(await crearJuezManiqui()('un prompt'));

    expect(parseo.ok && parseo.veredicto.naturalidad).toBe(MINIMO_ACEPTABLE);
  });
});

describe('el juez de verdad, contra un doble del SDK', () => {
  const respuestaDelSdk = (content: unknown[]) =>
    ({
      id: 'msg_de_prueba',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-5-5',
      content,
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 900, output_tokens: 30 },
    }) as unknown as Anthropic.Message;

  const bloque = (texto: string) => ({ type: 'text', text: texto, citations: null });

  function sdkQueContesta(content: unknown[]) {
    const create = vi.fn(async (_parametros: Anthropic.MessageCreateParamsNonStreaming) =>
      respuestaDelSdk(content),
    );

    return {
      mensajes: { create } as unknown as MensajesDeClaude,
      pedido: () => create.mock.calls[0][0],
    };
  }

  it('devuelve el texto que contestó el modelo', async () => {
    const { mensajes } = sdkQueContesta([bloque(veredictoDe(5, 4))]);

    const contestado = await crearJuezDeClaude({ mensajes, modelo: 'claude-sonnet-5-5' })('hola');

    expect(parsearVeredicto(contestado).ok).toBe(true);
  });

  it('junta los bloques de texto: un modelo puede partir la respuesta en dos', async () => {
    const { mensajes } = sdkQueContesta([
      bloque('{"naturalidad": 4,'),
      bloque(' "concision": 4, "porque": "ok"}'),
    ]);

    const contestado = await crearJuezDeClaude({ mensajes, modelo: 'claude-sonnet-5-5' })('hola');

    expect(parsearVeredicto(contestado).ok).toBe(true);
  });

  it('juzga con el modelo que se le dio, que nunca es el que redacta (D12)', async () => {
    const { mensajes, pedido } = sdkQueContesta([bloque(veredictoDe(4, 4))]);

    await crearJuezDeClaude({ mensajes, modelo: 'claude-sonnet-5-5' })('hola');

    expect(pedido().model).toBe('claude-sonnet-5-5');
  });

  it('manda el prompt como un mensaje del usuario y nada más', async () => {
    const { mensajes, pedido } = sdkQueContesta([bloque(veredictoDe(4, 4))]);

    await crearJuezDeClaude({ mensajes, modelo: 'claude-sonnet-5-5' })('el prompt del juez');

    expect(pedido().messages).toEqual([{ role: 'user', content: 'el prompt del juez' }]);
  });

  it('no le pasa ni una herramienta: el juez no ejecuta nada', async () => {
    const { mensajes, pedido } = sdkQueContesta([bloque(veredictoDe(4, 4))]);

    await crearJuezDeClaude({ mensajes, modelo: 'claude-sonnet-5-5' })('hola');

    expect(pedido().tools).toBeUndefined();
  });

  it('una respuesta sin texto tira, y `juzgar` la convierte en no medido', async () => {
    const { mensajes } = sdkQueContesta([]);
    const juez = crearJuezDeClaude({ mensajes, modelo: 'claude-sonnet-5-5' });

    await expect(juez('hola')).rejects.toThrow(ErrorDeClaude);

    const registro = await juzgar(ENTRADA, { juez, modeloQueJuzgo: 'claude-sonnet-5-5' });

    expect(registro.veredicto).toBe('no_medido');
  });
});

describe('la línea base guardada y vuelta a leer', () => {
  const REGISTROS = [registro({ lado: 'molde', naturalidad: 2, concision: 4 })];

  it('lo que se guarda se vuelve a leer igual', () => {
    const leida = leerLineaBase(comoLineaBase(REGISTROS));

    expect(leida.ok && leida.registros).toEqual(REGISTROS);
  });

  it('el archivo termina en salto de línea, como todo lo que escribe este repo', () => {
    expect(comoLineaBase(REGISTROS).endsWith('\n')).toBe(true);
  });

  it('un archivo que no es JSON no se confía', () => {
    expect(leerLineaBase('{no es json')).toEqual({
      ok: false,
      motivo: expect.stringContaining('JSON'),
    });
  });

  it('una lista vacía no es una línea base', () => {
    expect(leerLineaBase('[]').ok).toBe(false);
  });

  it('un registro al que le falta un campo se rechaza con el campo nombrado', () => {
    const sinPuntaje = JSON.stringify([{ ...registro(), naturalidad: undefined }]);
    const leida = leerLineaBase(sinPuntaje);

    expect(leida.ok).toBe(false);
    expect(leida.ok === false && leida.motivo).toContain('naturalidad');
  });

  it('un lado que no existe se rechaza: `molde` y `modelo` son los dos que hay', () => {
    const otroLado = JSON.stringify([{ ...registro(), lado: 'humano' }]);

    expect(leerLineaBase(otroLado).ok).toBe(false);
  });

  it('la línea base sirve para comparar: de ella sale el puntaje del molde', () => {
    const leida = leerLineaBase(comoLineaBase(REGISTROS));
    const puntajes = contarVeredictos(leida.ok ? leida.registros : []).porLado.molde;

    expect(puntajes).toEqual({ conPuntaje: 1, naturalidad: 2, concision: 4 });
  });
});
/**
 * El lado del **modelo** en la corrida del corpus (R23).
 *
 * Hasta R22 la corrida sacó un solo caso por situación, el del molde, y eso era
 * la línea base de R6. Con la segunda vuelta cableada (R20) el corpus puede
 * medir **lo que el cliente leería**, que es lo único contra lo que RF-1 se
 * puede comparar: el prompt no cambia un molde.
 *
 * Tres decisiones que estos tests fijan:
 *
 * 1. **El borrador se juzga crudo.** En producción, un borrador que el guardia
 *    rechaza se descarta y sale el molde (R20); acá **no**: el corpus lo
 *    registra con su falla de fidelidad. Taparlo con el molde haría que la
 *    columna de fidelidad no pudiera dar una falla nunca, y es justo la columna
 *    que el *Hecho cuando* de R23 mira.
 * 2. **Solo se redacta lo que la línea manda al modelo**, y lo contesta
 *    `moldeDeHoy().redactable`. Medir una redacción que producción no haría es
 *    medir otra cosa.
 * 3. **Un borrador que no llega no desaparece**: deja un `no_medido` con su
 *    motivo, como un juez que se traba. Si se salteara, el promedio del lado
 *    del modelo subiría cada vez que al modelo le va mal.
 */
describe('juzgarElCorpus con redacción (R23)', () => {
  const BORRADOR = 'Dale, Corte + barba, que sale $19.000. ¿Qué día te viene bien?';

  const REDACTABLES = SITUACIONES.filter((situacion) => moldeDeHoy(situacion).redactable).length;

  function conRedactor(
    borrador: string | null = BORRADOR,
    fidelidadDe: GuardiaDeFidelidad = GUARDIA_QUE_APRUEBA,
  ) {
    const { juez, puertos } = corridaCon(veredictoDe(4, 4), fidelidadDe);
    // Los parámetros declarados a propósito: sin ellos `mock.calls` queda
    // tipado como una tupla vacía y el test no puede mirar lo que recibió.
    const redactar = vi.fn(async (_situacion: SituacionMedida, _molde: MoldeDeHoy) => borrador);

    return {
      juez,
      redactar,
      puertos: { ...puertos, redactar, modeloQueRedacto: 'claude-opus-5-5' },
    };
  }

  it('son nueve casos: cinco moldes y cuatro borradores', async () => {
    const { puertos } = conRedactor();

    const registros = await juzgarElCorpus(SITUACIONES, puertos);

    expect(registros).toHaveLength(CANTIDAD_DE_SITUACIONES + REDACTABLES);
    expect(registros.filter((registro) => registro.lado === 'molde')).toHaveLength(
      CANTIDAD_DE_SITUACIONES,
    );
    expect(registros.filter((registro) => registro.lado === 'modelo')).toHaveLength(REDACTABLES);
  });

  it('el molde de una situación va antes que su borrador', async () => {
    const { puertos } = conRedactor();

    const casos = (await juzgarElCorpus(SITUACIONES, puertos)).map((registro) => registro.caso);
    const atajo = casos.indexOf('atajo-molde');

    expect(casos[atajo + 1]).toBe('atajo-modelo');
  });

  it('el determinista no se redacta: el saludo da un caso y no dos', async () => {
    const { puertos, redactar } = conRedactor();

    const casos = (await juzgarElCorpus(SITUACIONES, puertos)).map((registro) => registro.caso);

    expect(casos).toContain('saludo-molde');
    expect(casos).not.toContain('saludo-modelo');
    expect(redactar).toHaveBeenCalledTimes(REDACTABLES);
  });

  it('el registro del modelo dice quién redactó', async () => {
    const { puertos } = conRedactor();

    const registros = await juzgarElCorpus(SITUACIONES, puertos);
    const delModelo = registros.filter((registro) => registro.lado === 'modelo');

    expect(delModelo.every((registro) => registro.modeloQueRedacto === 'claude-opus-5-5')).toBe(
      true,
    );
    expect(delModelo.every((registro) => registro.texto === BORRADOR)).toBe(true);
  });

  it('el redactor recibe la situación y el molde con sus hechos', async () => {
    const { puertos, redactar } = conRedactor();

    await juzgarElCorpus(SITUACIONES, puertos);

    const [situacion, molde] = redactar.mock.calls[0];
    expect(situacion.id).toBe('atajo');
    expect(molde.hechos).toEqual(moldeDeHoy(situacion).hechos);
    expect(molde.texto).toBe(moldeDeHoy(situacion).texto);
  });

  it('el guardia corre sobre el borrador, y una falla reprueba el caso', async () => {
    // El borrador se juzga crudo: producción lo descartaría y mandaría el molde,
    // y si el corpus hiciera lo mismo la fidelidad del lado del modelo sería
    // siempre perfecta por construcción.
    const { puertos } = conRedactor(BORRADOR, (texto) =>
      texto === BORRADOR
        ? { veredicto: 'falla', sinRespaldo: ['$19.000'] }
        : { veredicto: 'ok', sinRespaldo: [] },
    );

    const registros = await juzgarElCorpus(SITUACIONES, puertos);
    const delModelo = registros.filter((registro) => registro.lado === 'modelo');

    expect(delModelo.every((registro) => registro.veredicto === 'falla')).toBe(true);
    expect(delModelo.every((registro) => registro.fidelidad.sinRespaldo[0] === '$19.000')).toBe(
      true,
    );
    // Y los moldes de la misma corrida siguen aprobando: el guardia es uno.
    expect(
      registros
        .filter((registro) => registro.lado === 'molde')
        .every((registro) => registro.fidelidad.veredicto === 'ok'),
    ).toBe(true);
  });

  it('un borrador que no llega queda como no medido, con su motivo', async () => {
    const { puertos, juez } = conRedactor(null);

    const registros = await juzgarElCorpus(SITUACIONES, puertos);
    const delModelo = registros.filter((registro) => registro.lado === 'modelo');

    expect(delModelo).toHaveLength(REDACTABLES);
    expect(delModelo.every((registro) => registro.veredicto === 'no_medido')).toBe(true);
    expect(delModelo[0].motivo).toMatch(/segunda vuelta/i);
    expect(delModelo[0].naturalidad).toBeNull();
    // Y no se le gastó una llamada al juez: no hay texto que juzgar.
    expect(juez).toHaveBeenCalledTimes(CANTIDAD_DE_SITUACIONES);
  });

  it('el aviso cuenta los casos y no las situaciones', async () => {
    // Con dos casos por situación, un total de cinco dejaba la consola
    // imprimiendo 7/5.
    const { puertos } = conRedactor();
    const avisos: string[] = [];

    await juzgarElCorpus(SITUACIONES, {
      ...puertos,
      avisar: (registro, hechos, total) => avisos.push(`${hechos}/${total} ${registro.caso}`),
    });

    const total = CANTIDAD_DE_SITUACIONES + REDACTABLES;
    expect(avisos).toHaveLength(total);

    // El último caso de la última situación, **derivado** y no escrito: desde
    // A10 `no-llega` sale con botones y ya no tiene lado del modelo, así que el
    // último aviso es su molde. Lo que este test cuida es que el contador llegue
    // justo al final, no cuál es el último caso.
    const ultima = SITUACIONES.at(-1);
    if (ultima === undefined) throw new Error('el corpus quedo vacio');
    const lado = moldeDeHoy(ultima).redactable ? 'modelo' : 'molde';
    expect(avisos[avisos.length - 1]).toBe(`${total}/${total} ${ultima.id}-${lado}`);
  });
});

/**
 * La línea base recortada a lo que la corrida mide (R23).
 *
 * El problema que esto arregla, encontrado mirando los números de R6 antes de
 * pagar la corrida: la línea base promedia **cinco** moldes y el lado del
 * modelo solo puede tener **cuatro**, porque el `saludo` es determinista y no
 * se redacta. Y el `saludo` es justo el peor caso de la línea base —naturalidad
 * **2**—, así que dejarlo en el promedio baja la vara: la redacción se compara
 * contra 3,6 cuando los cuatro casos que sí le toca mejorar promedian **4,0**.
 *
 * Con esa vara, *"la naturalidad subió"* podría ser cierto y no significar
 * nada —la tesis de la spec es justamente el `saludo`, el único que esta spec
 * no puede tocar—. Comparar lo mismo contra lo mismo es lo que vuelve la
 * medición una medición.
 */
describe('lineaBaseComparable (R23)', () => {
  const molde = (caso: string, naturalidad: number, concision: number): RegistroDelJuez =>
    registro({ caso, lado: 'molde', naturalidad, concision });

  /** Los cinco de R6, con sus puntajes de verdad. */
  const LA_DE_R6 = [
    molde('saludo-molde', 2, 4),
    molde('atajo-molde', 5, 5),
    molde('precio-molde', 5, 5),
    molde('hora-que-no-existe-molde', 2, 4),
    molde('no-llega-molde', 4, 4),
  ];

  it('con redacción deja afuera los deterministas, que son los que bajan la vara', () => {
    // **Eran cuatro y son tres desde A10 de la 002**: el aviso de `no-llega`
    // sale con botones —ese recorrido es de media conversación— y el término 1
    // de la línea lo manda al lado del código, igual que al `saludo`. El
    // criterio no cambió en nada: se promedia **lo que el modelo puede
    // redactar**, y eso lo contesta la línea y no una lista escrita acá.
    const comparable = lineaBaseComparable(LA_DE_R6, SITUACIONES, { conRedaccion: true });

    expect(comparable.conPuntaje).toBe(3);
    // (5 + 5 + 2) / 3 y no (2 + 5 + 5 + 2 + 4) / 5.
    expect(comparable.naturalidad).toBe(4);
    expect(comparable.concision).toBe(4.7);
  });

  it('sin redacción es la de siempre: los cinco moldes', () => {
    const comparable = lineaBaseComparable(LA_DE_R6, SITUACIONES, { conRedaccion: false });

    expect(comparable.conPuntaje).toBe(CANTIDAD_DE_SITUACIONES);
    expect(comparable.naturalidad).toBe(3.6);
    expect(comparable.concision).toBe(4.4);
  });

  it('con una sola situación se compara contra esa sola', () => {
    // `--situacion precio` contra el promedio de las cinco era comparar un caso
    // contra otros cuatro que no corrieron.
    const una = SITUACIONES.filter((situacion) => situacion.id === 'precio');

    const comparable = lineaBaseComparable(LA_DE_R6, una, { conRedaccion: true });

    expect(comparable.conPuntaje).toBe(1);
    expect(comparable.naturalidad).toBe(5);
  });

  it('una línea base de otro corpus se usa entera, y no vacía', () => {
    // Si el recorte no deja nada, el archivo es de otra época: se compara
    // contra todo —que es lo que hacía antes— en vez de dividir por cero.
    const deOtraEpoca = [molde('un-caso-que-ya-no-existe-molde', 1, 1)];

    const comparable = lineaBaseComparable(deOtraEpoca, SITUACIONES, { conRedaccion: true });

    expect(comparable.naturalidad).toBe(1);
  });
});
