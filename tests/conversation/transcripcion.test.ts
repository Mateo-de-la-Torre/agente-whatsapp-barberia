import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MOTIVO_DERIVACION, volcarTranscripcion } from '../../src/conversation/transcripcion';
import type { EntradaDelHistorial } from '../../src/conversation/historial';

/**
 * El volcado del intercambio a `TranscripcionConversacion` (T47).
 *
 * La tabla existe desde la primera migración y **nunca nadie la escribió**:
 * `historial.ts` la dejó anotada para T29 y T47. Es lo único duradero que queda
 * de lo que se charló —el historial vive en Redis y vence a las 48 h (RNF-6)—,
 * y es lo que el barbero va a poder leer en la 001b cuando le avisen de una
 * derivación.
 *
 * Nada de la spec 001 la lee, y eso es a propósito: lo que la justifica es el
 * *Hecho cuando* de T47 y el barbero de la 001b, no un mensaje de hoy.
 *
 * Va contra Postgres porque lo único que se afirma acá es qué fila quedó.
 */
const prisma = new PrismaClient();
let hayBase = false;

const PREFIJO = 'test-transcripcion-';
const marca = `${PREFIJO}${Date.now()}`;

const ids = { barberia: '', conversacion: '', otraConversacion: '' };

const EN = 1762300000000;

const INTERCAMBIO: EntradaDelHistorial[] = [
  { rol: 'cliente', texto: 'la ultima vez me cobraron 20 lucas de mas', en: EN },
  { rol: 'agente', texto: 'Perdón, eso lo tiene que ver el barbero.', en: EN + 1000 },
];

async function borrarBarberias(barberias: string[]) {
  if (barberias.length === 0) return;
  const where = { barberiaId: { in: barberias } };
  await prisma.transcripcionConversacion.deleteMany({ where });
  await prisma.conversacion.deleteMany({ where });
  await prisma.cliente.deleteMany({ where });
  await prisma.barberia.deleteMany({ where: { id: { in: barberias } } });
}

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    hayBase = true;
  } catch {
    /* sin base: cada test se saltea solo */
  }
  if (!hayBase) return;

  const viejas = await prisma.barberia.findMany({
    where: { telefono: { startsWith: PREFIJO } },
    select: { id: true },
  });
  await borrarBarberias(viejas.map((barberia) => barberia.id));

  ids.barberia = (
    await prisma.barberia.create({
      data: {
        nombre: 'La del volcado',
        telefono: `${marca}-negocio`,
        whatsappPhoneNumberId: `${marca}-negocio`,
        telefonoAdmin: '543415559501',
        direccion: 'Funes',
      },
    })
  ).id;

  for (const [cual, sufijo] of [
    ['conversacion', 'c1'],
    ['otraConversacion', 'c2'],
  ] as const) {
    const cliente = await prisma.cliente.create({
      data: { barberiaId: ids.barberia, telefono: `${marca}-${sufijo}` },
    });
    ids[cual] = (
      await prisma.conversacion.create({
        data: { barberiaId: ids.barberia, clienteId: cliente.id },
      })
    ).id;
  }
}, 30000);

beforeEach(async () => {
  if (!hayBase) return;
  await prisma.transcripcionConversacion.deleteMany({ where: { barberiaId: ids.barberia } });
});

afterAll(async () => {
  if (hayBase) await borrarBarberias([ids.barberia]);
  await prisma.$disconnect().catch(() => undefined);
});

function prueba(nombre: string, fn: () => Promise<void>) {
  it(nombre, async (ctx) => {
    if (!hayBase) ctx.skip('falta Postgres: levantalo con `docker compose up -d`');
    await fn();
  });
}

const volcar = (sobre: { conversacionId?: string; mensajes?: EntradaDelHistorial[] } = {}) =>
  volcarTranscripcion(prisma, {
    barberiaId: ids.barberia,
    conversacionId: sobre.conversacionId ?? ids.conversacion,
    motivo: MOTIVO_DERIVACION,
    mensajes: sobre.mensajes ?? INTERCAMBIO,
  });

const filas = () =>
  prisma.transcripcionConversacion.findMany({ where: { barberiaId: ids.barberia } });

describe('el intercambio queda guardado', () => {
  prueba('deja una fila con el motivo y con lo que se dijo', async () => {
    await volcar();

    const [fila] = await filas();
    expect(fila?.motivo).toBe('derivacion');
    expect(fila?.conversacionId).toBe(ids.conversacion);
    expect(fila?.mensajes).toEqual(INTERCAMBIO);
  });

  prueba('guarda las llamadas a herramientas tal como vienen del historial', async () => {
    // El historial mezcla mensajes y llamadas (T40). Si el volcado se quedara
    // solo con los mensajes, el barbero leería la conversación con agujeros
    // justo donde el agente hizo algo.
    const conLlamada: EntradaDelHistorial[] = [
      ...INTERCAMBIO,
      {
        rol: 'herramienta',
        funcion: 'buscar_disponibilidad',
        argumentos: { servicio_id: 'srv-corte' },
        resultado: 'ok',
        texto: 'Para mañana tengo 10:40.',
        en: EN + 2000,
      },
    ];

    await volcar({ mensajes: conLlamada });

    expect((await filas())[0]?.mensajes).toEqual(conLlamada);
  });

  prueba('un intercambio vacío se vuelca igual', async () => {
    // Puede pasar: `interpretar` saltea las entradas ilegibles, así que el
    // historial se puede leer vacío. Que quede la fila es lo que deja ver que
    // la derivación ocurrió, aunque no se pueda leer qué se dijo.
    await volcar({ mensajes: [] });

    expect((await filas())[0]?.mensajes).toEqual([]);
  });

  prueba('cada volcado deja una fila, y cuelga de su conversación', async () => {
    // Dos derivaciones de clientes distintos son dos filas, cada una con lo
    // suyo: la transcripción de uno no puede aparecer en la del otro.
    await volcar();
    await volcar({ conversacionId: ids.otraConversacion, mensajes: [] });

    const todas = await filas();
    expect(todas).toHaveLength(2);
    expect(todas.find((f) => f.conversacionId === ids.otraConversacion)?.mensajes).toEqual([]);
  });
});

describe('lo que no se puede guardar, tira', () => {
  prueba('una conversación que no existe', async () => {
    // La clave ajena es la que lo garantiza: una transcripción colgada de una
    // conversación inventada no la podría leer nadie.
    await expect(
      volcar({ conversacionId: '00000000-0000-0000-0000-000000000000' }),
    ).rejects.toThrow();
  });
});
