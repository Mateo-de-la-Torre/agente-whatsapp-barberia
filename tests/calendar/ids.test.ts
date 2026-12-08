import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cargarLosCalendarios } from '../../src/calendar/ids';

/**
 * Cargar los dos ids de calendario de una barbería (C22a).
 *
 * Es la única pieza de la spec 003 que escribe en una columna de configuración
 * en vez de en la agenda, y hasta acá se hacía a mano contra la base. Lo que se
 * prueba es que **escriba solo lo que se nombró** —el que carga la lista de
 * lectura no quiere perder el de escritura— y que una barbería que no existe no
 * deje nada a medias.
 *
 * Va contra Postgres: lo que importa es qué quedó en la fila.
 */
const prisma = new PrismaClient();
let hayBase = false;

const UNO = 'prueba@group.calendar.google.com';
const OTRO = 'fresha@group.calendar.google.com';
const TERCERO = 'barbero@gmail.com';

const PREFIJO = 'test-ids-';
const marca = `${PREFIJO}${Date.now()}`;
const ids = { barberia: '', vecina: '' };

async function fila(barberiaId: string) {
  return prisma.barberia.findUniqueOrThrow({
    where: { id: barberiaId },
    select: { googleCalendarEscritura: true, googleCalendariosLectura: true },
  });
}

async function borrarBarberias(barberias: string[]) {
  if (barberias.length === 0) return;
  await prisma.barberia.deleteMany({ where: { id: { in: barberias } } });
}

describe('cargarLosCalendarios', () => {
  beforeAll(async () => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      hayBase = true;
    } catch {
      return; // Sin base: cada test se saltea solo.
    }

    const viejas = await prisma.barberia.findMany({
      where: { telefono: { startsWith: PREFIJO } },
      select: { id: true },
    });
    await borrarBarberias(viejas.map((vieja) => vieja.id));

    const nueva = (nombre: string) =>
      prisma.barberia.create({
        data: {
          nombre,
          telefono: `${marca}-${nombre}`,
          whatsappPhoneNumberId: `${marca}-${nombre}`,
          telefonoAdmin: `${marca}-admin`,
          direccion: 'Funes',
        },
      });

    ids.barberia = (await nueva('la-del-ensayo')).id;
    ids.vecina = (await nueva('la-vecina')).id;
  });

  beforeEach(async () => {
    if (!hayBase) return;
    await prisma.barberia.updateMany({
      where: { id: { in: [ids.barberia, ids.vecina] } },
      data: { googleCalendarEscritura: null, googleCalendariosLectura: [] },
    });
  });

  afterAll(async () => {
    if (hayBase) await borrarBarberias([ids.barberia, ids.vecina].filter((id) => id !== ''));
    await prisma.$disconnect().catch(() => undefined);
  });

  function prueba(nombre: string, fn: () => Promise<void>) {
    it(nombre, async (ctx) => {
      if (!hayBase) ctx.skip('no hay base: levantala con `docker compose up -d`');
      await fn();
    });
  }

  prueba('carga los dos, y devuelve cómo estaba y cómo quedó', async () => {
    const hecho = await cargarLosCalendarios(prisma, {
      barberiaId: ids.barberia,
      cambio: { escritura: UNO, lectura: [UNO, OTRO] },
    });

    if (!hecho.ok) throw new Error(hecho.error);
    expect(hecho.carga.barberia.id).toBe(ids.barberia);
    expect(hecho.carga.antes).toEqual({ escritura: null, lectura: [] });
    expect(hecho.carga.despues).toEqual({ escritura: UNO, lectura: [UNO, OTRO] });
    expect(await fila(ids.barberia)).toEqual({
      googleCalendarEscritura: UNO,
      googleCalendariosLectura: [UNO, OTRO],
    });
  });

  prueba('cargar solo la escritura no toca la lista de lectura', async () => {
    await cargarLosCalendarios(prisma, {
      barberiaId: ids.barberia,
      cambio: { lectura: [UNO, OTRO] },
    });

    const hecho = await cargarLosCalendarios(prisma, {
      barberiaId: ids.barberia,
      cambio: { escritura: TERCERO },
    });

    if (!hecho.ok) throw new Error(hecho.error);
    expect(hecho.carga.despues).toEqual({ escritura: TERCERO, lectura: [UNO, OTRO] });
  });

  prueba('cargar solo la lectura no toca el de escritura', async () => {
    await cargarLosCalendarios(prisma, {
      barberiaId: ids.barberia,
      cambio: { escritura: UNO },
    });

    const hecho = await cargarLosCalendarios(prisma, {
      barberiaId: ids.barberia,
      cambio: { lectura: [OTRO] },
    });

    if (!hecho.ok) throw new Error(hecho.error);
    expect(hecho.carga.despues).toEqual({ escritura: UNO, lectura: [OTRO] });
  });

  prueba('la lista de lectura reemplaza y no acumula', async () => {
    await cargarLosCalendarios(prisma, {
      barberiaId: ids.barberia,
      cambio: { lectura: [UNO, OTRO] },
    });

    const hecho = await cargarLosCalendarios(prisma, {
      barberiaId: ids.barberia,
      cambio: { lectura: [TERCERO] },
    });

    if (!hecho.ok) throw new Error(hecho.error);
    expect(hecho.carga.antes.lectura).toEqual([UNO, OTRO]);
    expect(hecho.carga.despues.lectura).toEqual([TERCERO]);
  });

  prueba('una barbería que no existe no escribe nada, y el error nombra el id', async () => {
    const hecho = await cargarLosCalendarios(prisma, {
      barberiaId: 'la-que-no-esta',
      cambio: { escritura: UNO },
    });

    expect(hecho.ok).toBe(false);
    expect(!hecho.ok && hecho.error).toContain('la-que-no-esta');
    expect((await fila(ids.barberia)).googleCalendarEscritura).toBeNull();
  });

  prueba('no toca a ninguna otra barbería', async () => {
    await cargarLosCalendarios(prisma, {
      barberiaId: ids.barberia,
      cambio: { escritura: UNO, lectura: [UNO] },
    });

    expect(await fila(ids.vecina)).toEqual({
      googleCalendarEscritura: null,
      googleCalendariosLectura: [],
    });
  });

  prueba('sin nada que cambiar no escribe: eso lo decide quien llama', async () => {
    const hecho = await cargarLosCalendarios(prisma, {
      barberiaId: ids.barberia,
      cambio: {},
    });

    expect(hecho.ok).toBe(false);
    expect(!hecho.ok && hecho.error).toMatch(/nada que cargar/i);
  });
});
