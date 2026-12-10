import type Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import type { MensajesDeClaude } from '../../src/agent/claude.client';
import {
  crearRedaccionDelCorpus,
  elHistorialDe,
  elPromptDelCorpus,
} from '../../src/eval/redaccion-del-corpus';
import { moldeDeHoy, SITUACIONES, type SituacionMedida } from '../../src/eval/situaciones';

/**
 * La segunda vuelta para el corpus (R23): de una situación medida al pedido que
 * recibe el redactor de R19.
 *
 * **Ni un test de acá llega a la red**: el puerto del SDK es un doble, igual
 * que en `redactor.test.ts`. Lo que se prueba es la traducción —qué prompt,
 * qué historial, qué hechos— porque es lo único que puede estar mal sin que se
 * vea: una corrida con el prompt equivocado sale prolija y no mide RF-1.
 */

const MODELO = 'claude-opus-5-5';

function porId(id: string): SituacionMedida {
  const situacion = SITUACIONES.find((candidata) => candidata.id === id);
  if (situacion === undefined) throw new Error(`no hay situación ${id}`);

  return situacion;
}

/** El doble del SDK, que devuelve un bloque de texto y anota lo que recibió. */
function sdkQueContesta(texto: string) {
  const create = vi.fn(async (_parametros: Anthropic.MessageCreateParamsNonStreaming) => ({
    content: [{ type: 'text' as const, text: texto, citations: null }],
    stop_reason: 'end_turn' as const,
  }));

  return { create, mensajes: { create } as unknown as MensajesDeClaude };
}

describe('el prompt del corpus', () => {
  const prompt = elPromptDelCorpus(porId('atajo'));

  it('es el de la barbería del piloto, con su nombre y su dirección', () => {
    expect(prompt).toContain("Suncho's BarberStudio");
    expect(prompt).toContain('Guayacán 2271');
  });

  it('trae la persona y los ejemplos de R23: es el mismo prompt de las dos vueltas', () => {
    // No es una copia reducida: sale de `armarSystemPrompt`, así que todo lo que
    // R23 escribió viaja. Si el corpus armara un prompt propio, mediría un
    // prompt que no existe en producción.
    expect(prompt).toMatch(/atendés el mostrador/i);
    expect(prompt).toContain('chiflame');
  });

  it('el reloj es el del recorrido medido y no el de ahora', () => {
    // El 2026-11-24 a las 18:23:52 en Córdoba. Con el instante de la corrida,
    // *"el viernes"* de los hechos no cerraría con el día que dice el prompt.
    expect(prompt).toContain('martes 24 de noviembre de 2026');
    expect(prompt).toContain('Son las 18:23');
  });

  it('los servicios van sin precio: el precio viaja en los hechos', () => {
    expect(prompt).toContain('Corte de pelo + barba');
    expect(prompt).not.toContain('$19.000');
  });
});

describe('el historial del corpus', () => {
  it('el mensaje del cliente va último, que es el que se contesta', () => {
    const historial = elHistorialDe(porId('atajo'));
    const ultima = historial[historial.length - 1];

    expect(ultima?.rol).toBe('cliente');
    expect(ultima?.rol === 'cliente' && ultima.texto).toBe('Corte + barba');
  });

  it('y antes va lo último que el cliente leyó, cuando quedó guardado', () => {
    const historial = elHistorialDe(porId('atajo'));

    expect(historial).toHaveLength(2);
    expect(historial[0]?.rol).toBe('agente');
    expect(historial[0]?.rol === 'agente' && historial[0].texto).toContain('No puedo hacerte');
  });

  it('en un primer mensaje el historial es uno solo', () => {
    // El `saludo` abre la sesión: no hay nada que el cliente haya leído, y
    // inventar un turno previo sería inventar la conversación.
    expect(elHistorialDe(porId('saludo'))).toHaveLength(1);
  });

  it('los instantes van en orden y salen del recorrido', () => {
    const historial = elHistorialDe(porId('precio'));
    const [primera, segunda] = historial;

    expect(primera?.en).toBeLessThan(segunda?.en ?? 0);
    expect(segunda?.en).toBe(porId('precio').contexto.ahora.getTime());
  });
});

describe('crearRedaccionDelCorpus', () => {
  it('devuelve el borrador que escribió el modelo', async () => {
    const { mensajes } = sdkQueContesta('Dale, Corte + barba, sale $19.000. ¿Qué día te viene?');
    const redactar = crearRedaccionDelCorpus({ mensajes, modelo: MODELO });
    const situacion = porId('atajo');

    const borrador = await redactar(situacion, moldeDeHoy(situacion));

    expect(borrador).toBe('Dale, Corte + barba, sale $19.000. ¿Qué día te viene?');
  });

  it('le manda los hechos del molde, que son los que el guardia va a verificar', async () => {
    const { create, mensajes } = sdkQueContesta('un borrador');
    const redactar = crearRedaccionDelCorpus({ mensajes, modelo: MODELO });
    const situacion = porId('atajo');

    await redactar(situacion, moldeDeHoy(situacion));

    const sistema = JSON.stringify(create.mock.calls[0]?.[0]);
    expect(sistema).toContain('$19.000');
    expect(sistema).toContain('40 min');
  });

  it('usa el modelo que se le pasó y no el que redacta en producción', async () => {
    const { create, mensajes } = sdkQueContesta('un borrador');
    const redactar = crearRedaccionDelCorpus({ mensajes, modelo: MODELO });
    const situacion = porId('precio');

    await redactar(situacion, moldeDeHoy(situacion));

    expect(create.mock.calls[0]?.[0]).toMatchObject({ model: MODELO });
  });

  it('sin hechos no pide nada: devuelve null sin gastar una llamada', async () => {
    // La línea ya lo impide —sin hechos el mensaje es determinista— y acá queda
    // cerrado por tipo además de por conducta (RF-4.5).
    const { create, mensajes } = sdkQueContesta('un borrador');
    const redactar = crearRedaccionDelCorpus({ mensajes, modelo: MODELO });
    const situacion = porId('atajo');

    const borrador = await redactar(situacion, { ...moldeDeHoy(situacion), hechos: undefined });

    expect(borrador).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });
});
