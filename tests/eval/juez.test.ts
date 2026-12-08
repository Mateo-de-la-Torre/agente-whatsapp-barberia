import { describe, expect, it, vi } from 'vitest';
import { ErrorDeClaude } from '../../src/agent/claude.client';
import {
  juzgar,
  MINIMO_ACEPTABLE,
  parsearVeredicto,
  promptDelJuez,
  type EntradaDelJuez,
  type PuertosDelJuez,
} from '../../src/eval/juez';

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
  servicios: [{ nombre: 'Corte de pelo + barba', precio: 19000, duracionMin: 40 }],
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
