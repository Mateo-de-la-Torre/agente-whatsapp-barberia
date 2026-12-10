import 'dotenv/config';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { leerPendientes } from '../../src/conversation/bandeja';
import { leerHistorial } from '../../src/conversation/historial';
import { liberarLock, tomarLock } from '../../src/conversation/lock';
import type { ResultadoDelCiclo } from '../../src/conversation/orchestrator';
import { procesarMensaje, type PuertosDeLaSesion } from '../../src/simulador/sesion';
import { redis } from '../../src/db/redis';
import type { MensajeEntranteNormalizado } from '../../src/types';

/**
 * El borde del simulador: lo que en producción está repartido entre el webhook
 * (anotar el mensaje) y el worker (juntar lo pendiente y disparar el ciclo).
 *
 * Lo que se prueba acá es que el simulador **no tenga su propia versión** de esa
 * mecánica. Si la tuviera, el día que cambie la de producción el simulador
 * seguiría andando y mentiría: es el único motivo por el que D16 dice que no
 * duplica nada.
 *
 * Contra un Redis de verdad, porque lo que hay que verificar es qué quedó en el
 * historial y qué quedó pendiente. El ciclo es un doble: qué contesta el agente
 * no es asunto de este archivo.
 */
let hayRedis = false;

const PREFIJO = 'test-simulador-';
const BARBERIA = `${PREFIJO}brb`;
const TELEFONO = '543415557001';

/** El reparto de R24 no es asunto de este archivo: viaja y nada más. */
const LATENCIAS = {
  decisionMs: 1200,
  redaccionMs: 800,
  redaccion: 'usada',
  cicloMs: 2100,
} as const;

const respondido: ResultadoDelCiclo = {
  tipo: 'respondido',
  texto: 'listo',
  eventoId: 'evt-1',
  latencias: LATENCIAS,
};

function texto(waMessageId: string, cuerpo = 'hola'): MensajeEntranteNormalizado {
  return {
    phoneNumberId: 'simulador',
    waMessageId: `${PREFIJO}${waMessageId}`,
    telefono: TELEFONO,
    enviadoEn: null,
    tipo: 'texto',
    texto: cuerpo,
  };
}

/** Un ciclo que no hace nada y anota con qué lo llamaron. */
function cicloFalso(resultado: ResultadoDelCiclo = respondido) {
  return vi.fn<PuertosDeLaSesion['correrCiclo']>(async () => resultado);
}

async function limpiar() {
  const claves = await redis.keys(`*${PREFIJO}*`);
  if (claves.length > 0) await redis.del(...claves);
}

beforeAll(async () => {
  try {
    await redis.ping();
    hayRedis = true;
  } catch {
    /* sin Redis: cada test se saltea solo */
  }
});

beforeEach(async (ctx) => {
  if (!hayRedis) ctx.skip('no hay Redis: levantalo con `docker compose up -d`');
  await limpiar();
});

afterAll(async () => {
  if (hayRedis) await limpiar();
});

describe('procesarMensaje', () => {
  it('corre un ciclo y devuelve en qué terminó', async () => {
    const correrCiclo = cicloFalso();

    const resultado = await procesarMensaje(BARBERIA, texto('1'), { correrCiclo });

    expect(correrCiclo).toHaveBeenCalledTimes(1);
    expect(resultado).toEqual({ tipo: 'ciclo', mensajes: 1, resultado: respondido });
  });

  it('el ciclo recibe la conversación del mensaje', async () => {
    const correrCiclo = cicloFalso();

    await procesarMensaje(BARBERIA, texto('1'), { correrCiclo });

    expect(correrCiclo).toHaveBeenCalledWith(
      { barberiaId: BARBERIA, telefono: TELEFONO },
      expect.anything(),
    );
  });

  it('el primer mensaje de una conversación llega con la sesión nueva', async () => {
    const correrCiclo = cicloFalso();

    await procesarMensaje(BARBERIA, texto('1'), { correrCiclo });

    expect(correrCiclo).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ sesionNueva: true }),
    );
  });

  it('el segundo, no', async () => {
    // El complemento del anterior: sin esto, un simulador que dijera "nueva"
    // siempre pasaría la primera prueba y resetearía los contadores de la
    // conversación en cada mensaje (RF-6.10).
    const correrCiclo = cicloFalso();
    await procesarMensaje(BARBERIA, texto('1'), { correrCiclo });

    await procesarMensaje(BARBERIA, texto('2'), { correrCiclo });

    expect(correrCiclo).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ sesionNueva: false }),
    );
  });

  it('el mensaje queda en el historial antes de que el ciclo corra', async () => {
    // El orden del webhook (T30): el ciclo lee el historial, así que un mensaje
    // anotado después dejaría al agente contestando sin saber qué le dijeron.
    const visto: string[][] = [];
    const correrCiclo = vi.fn<PuertosDeLaSesion['correrCiclo']>(async (clave) => {
      const { mensajes } = await leerHistorial(clave);
      visto.push(mensajes.map((m) => m.texto));
      return respondido;
    });

    await procesarMensaje(BARBERIA, texto('1', 'quiero un corte'), { correrCiclo });

    expect(visto).toEqual([['quiero un corte']]);
  });

  it('de un botón guarda el título, no el id', async () => {
    // No tiene traducción propia: usa la de la bandeja (T30).
    const correrCiclo = cicloFalso();
    const boton: MensajeEntranteNormalizado = {
      phoneNumberId: 'simulador',
      waMessageId: `${PREFIJO}3`,
      telefono: TELEFONO,
      enviadoEn: null,
      tipo: 'boton',
      idRespuesta: 'confirmar',
      titulo: 'Sí, dale',
    };

    await procesarMensaje(BARBERIA, boton, { correrCiclo });

    const { mensajes } = await leerHistorial({ barberiaId: BARBERIA, telefono: TELEFONO });
    expect(mensajes.map((m) => m.texto)).toEqual(['Sí, dale']);
  });

  it('y el id del botón llega al ciclo, igual que en producción', async () => {
    // La otra mitad del toque: el título al historial, el `id` al ciclo. Y
    // llega por la misma pieza que en producción, porque el simulador reusa
    // `procesarBandeja` y no tiene su propia versión (D16). Esto es lo que hace
    // que `/boton confirmar` se pueda probar sin Meta y sin túnel.
    const correrCiclo = cicloFalso();
    const boton: MensajeEntranteNormalizado = {
      phoneNumberId: 'simulador',
      waMessageId: `${PREFIJO}4`,
      telefono: TELEFONO,
      enviadoEn: null,
      tipo: 'boton',
      idRespuesta: 'confirmar',
      titulo: 'Confirmar',
    };

    await procesarMensaje(BARBERIA, boton, { correrCiclo });

    expect(correrCiclo.mock.calls[0]?.[1].idRespuesta).toBe('confirmar');
  });

  it('el mismo id dos veces no corre un segundo ciclo', async () => {
    // La deduplicación de T24, por el mismo camino que la usa el webhook.
    const correrCiclo = cicloFalso();
    await procesarMensaje(BARBERIA, texto('1'), { correrCiclo });

    const resultado = await procesarMensaje(BARBERIA, texto('1'), { correrCiclo });

    expect(resultado).toEqual({ tipo: 'duplicado' });
    expect(correrCiclo).toHaveBeenCalledTimes(1);
  });

  it('después del ciclo no queda nada pendiente', async () => {
    const correrCiclo = cicloFalso();

    await procesarMensaje(BARBERIA, texto('1'), { correrCiclo });

    expect(await leerPendientes({ barberiaId: BARBERIA, telefono: TELEFONO })).toEqual([]);
  });

  it('si el lock de la conversación está tomado, lo dice en vez de responder', async () => {
    // Pasa de verdad: el servidor corriendo contra la misma Redis. Tragárselo
    // haría parecer que el simulador no anda.
    const clave = { barberiaId: BARBERIA, telefono: TELEFONO };
    const token = await tomarLock(clave);
    expect(token).not.toBeNull();
    const correrCiclo = cicloFalso();

    const resultado = await procesarMensaje(BARBERIA, texto('1'), { correrCiclo });

    expect(resultado).toEqual({ tipo: 'sin_ciclo', estado: 'ocupado' });
    expect(correrCiclo).not.toHaveBeenCalled();
    if (token !== null) await liberarLock(clave, token);
  });

  it('un mensaje que quedó sin atender sigue pendiente para el próximo', async () => {
    // Consecuencia del anterior, y la razón por la que el pendiente se quita
    // recién cuando el ciclo terminó (RNF-2).
    const clave = { barberiaId: BARBERIA, telefono: TELEFONO };
    const token = await tomarLock(clave);
    await procesarMensaje(BARBERIA, texto('1'), { correrCiclo: cicloFalso() });
    if (token !== null) await liberarLock(clave, token);

    const correrCiclo = cicloFalso();
    const resultado = await procesarMensaje(BARBERIA, texto('2'), { correrCiclo });

    expect(resultado).toEqual({ tipo: 'ciclo', mensajes: 2, resultado: respondido });
    expect(correrCiclo).toHaveBeenCalledTimes(1);
  });

  it('devuelve el resultado del ciclo tal cual, sea cual sea', async () => {
    // Las ramas que no son `respondido` son justamente las que en WhatsApp se
    // ven todas igual: sin respuesta.
    const correrCiclo = cicloFalso({ tipo: 'derivada' });

    const resultado = await procesarMensaje(BARBERIA, texto('1'), { correrCiclo });

    expect(resultado).toEqual({
      tipo: 'ciclo',
      mensajes: 1,
      resultado: { tipo: 'derivada' },
    });
  });

  it('si el ciclo explota, el mensaje queda pendiente y el error sale a la vista', async () => {
    // Igual que en el worker: el que falla no se da por atendido.
    const correrCiclo = vi.fn<PuertosDeLaSesion['correrCiclo']>(async () => {
      throw new Error('se cayó el ciclo');
    });

    await expect(procesarMensaje(BARBERIA, texto('1'), { correrCiclo })).rejects.toThrow(
      'se cayó el ciclo',
    );

    expect(await leerPendientes({ barberiaId: BARBERIA, telefono: TELEFONO })).toHaveLength(1);
  });
});
