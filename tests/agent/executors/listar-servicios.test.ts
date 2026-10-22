import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listarServicios } from '../../../src/agent/executors/listar-servicios';

/**
 * El catálogo, que es la única fuente de precios (RF-6.11).
 *
 * Va contra Postgres de verdad por lo mismo que `datos.test.ts`: lo que hay que
 * ver es que los campos existan con ese nombre, que `precio` llegue como número
 * y no como el `Decimal` de Prisma, que un servicio desactivado no aparezca y
 * —sobre todo— que el `servicio_id` de otra barbería no devuelva nada. Eso
 * último un doble no lo muestra: muestra lo que uno programó que muestre.
 */

const prisma = new PrismaClient();
let hayBase = false;

const PREFIJO = 'test-listar-';
const marca = `${PREFIJO}${Date.now()}`;
const ids = { barberia: '', otra: '', corte: '', afeitado: '', viejo: '', deLaOtra: '' };

async function borrarBarberias(barberias: string[]) {
  if (barberias.length === 0) return;
  await prisma.servicio.deleteMany({ where: { barberiaId: { in: barberias } } });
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
        nombre: 'La del test',
        telefono: `${marca}-negocio`,
        whatsappPhoneNumberId: `${marca}-negocio`,
        telefonoAdmin: '543415559101',
        direccion: 'San Martín 1234, Funes',
      },
    })
  ).id;

  ids.otra = (
    await prisma.barberia.create({
      data: {
        nombre: 'La otra',
        telefono: `${marca}-otra`,
        whatsappPhoneNumberId: `${marca}-otra`,
        telefonoAdmin: '543415559102',
        direccion: 'Otra calle 1',
      },
    })
  ).id;

  // Se insertan **al revés** del `orden` configurado, y eso no es un detalle:
  // insertados en el mismo orden, un ejecutor sin `orderBy` pasa igual porque
  // Postgres los devuelve como entraron, y el test no prueba nada. Se descubrió
  // con un mutante que quitaba el `orderBy` y nadie notaba.
  ids.corte = (
    await prisma.servicio.create({
      data: {
        barberiaId: ids.barberia,
        nombre: 'Corte de pelo',
        nombreCorto: 'Corte',
        categoria: 'Cortes de pelo',
        precio: 17000.5,
        duracionMin: 40,
        bloques: 1,
        orden: 2,
      },
    })
  ).id;

  ids.afeitado = (
    await prisma.servicio.create({
      data: {
        barberiaId: ids.barberia,
        nombre: 'Afeitado de barba',
        nombreCorto: 'Afeitado',
        categoria: 'Emprolijamiento de barba',
        precio: 8000,
        duracionMin: 10,
        bloques: 1,
        orden: 1,
      },
    })
  ).id;

  ids.viejo = (
    await prisma.servicio.create({
      data: {
        barberiaId: ids.barberia,
        nombre: 'El que ya no se hace',
        nombreCorto: 'Viejo',
        categoria: 'Cortes de pelo',
        precio: 1,
        duracionMin: 5,
        bloques: 1,
        orden: 3,
        activo: false,
      },
    })
  ).id;

  ids.deLaOtra = (
    await prisma.servicio.create({
      data: {
        barberiaId: ids.otra,
        nombre: 'Corte de la otra',
        nombreCorto: 'Otro',
        categoria: 'Cortes de pelo',
        precio: 99000,
        duracionMin: 40,
        bloques: 1,
        orden: 1,
      },
    })
  ).id;
}, 30000);

afterAll(async () => {
  if (hayBase) await borrarBarberias([ids.barberia, ids.otra]);
  await prisma.$disconnect();
});

function prueba(nombre: string, fn: () => Promise<void>) {
  it(nombre, async (ctx) => {
    if (!hayBase) ctx.skip('falta Postgres: levantalo con `docker compose up -d`');
    await fn();
  });
}

describe('sin argumentos: la lista entera (RF-2.2, RF-6.9)', () => {
  prueba('devuelve los activos de esa barbería', async () => {
    const salida = await listarServicios(prisma, { barberiaId: ids.barberia }, {});

    expect(salida.resultado).toBe('ok');
    if (salida.resultado !== 'ok') return;
    expect(salida.servicios.map((servicio) => servicio.nombre)).toEqual([
      'Afeitado de barba',
      'Corte de pelo',
    ]);
  });

  prueba('el desactivado no está (RF-2.5)', async () => {
    const salida = await listarServicios(prisma, { barberiaId: ids.barberia }, {});

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.servicios.map((servicio) => servicio.id)).not.toContain(ids.viejo);
  });

  prueba('respeta el `orden` configurado, no el alfabético', async () => {
    // Quién va primero en la lista es configuración de la barbería (RF-2.5),
    // no una decisión de este archivo.
    const salida = await listarServicios(prisma, { barberiaId: ids.barberia }, {});

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.servicios[0]?.id).toBe(ids.afeitado);
  });

  prueba('cada uno trae lo que la lista de WhatsApp necesita (T42)', async () => {
    const salida = await listarServicios(prisma, { barberiaId: ids.barberia }, {});

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.servicios[1]).toEqual({
      id: ids.corte,
      nombre: 'Corte de pelo',
      nombreCorto: 'Corte',
      categoria: 'Cortes de pelo',
      precio: 17000.5,
      duracionMin: 40,
    });
  });

  prueba('el precio es un número, no el Decimal de Prisma', async () => {
    // Un Decimal llega al compositor como objeto y se imprime "[object
    // Object]" en el mensaje, o peor, redondeado por otra biblioteca.
    const salida = await listarServicios(prisma, { barberiaId: ids.barberia }, {});

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    for (const servicio of salida.servicios) {
      expect(typeof servicio.precio, servicio.nombre).toBe('number');
    }
  });

  prueba('no filtra los bloques, que son de la agenda y no del cliente', async () => {
    // `bloques` es cuánto ocupa en la grilla; al cliente se le dice
    // `duracionMin`. Que no salga de acá evita que termine en un mensaje.
    const salida = await listarServicios(prisma, { barberiaId: ids.barberia }, {});

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.servicios[0]).not.toHaveProperty('bloques');
    expect(salida.servicios[0]).not.toHaveProperty('barberiaId');
  });
});

describe('con `servicio_id`: uno solo, para un precio puntual (RF-6.8)', () => {
  prueba('devuelve ese y ninguno más', async () => {
    const salida = await listarServicios(
      prisma,
      { barberiaId: ids.barberia },
      { servicio_id: ids.corte },
    );

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.servicios).toHaveLength(1);
    expect(salida.servicios[0]?.nombre).toBe('Corte de pelo');
  });

  prueba('uno que no existe da SERVICIO_INEXISTENTE (RF-6.11)', async () => {
    const salida = await listarServicios(
      prisma,
      { barberiaId: ids.barberia },
      { servicio_id: 'no-existe' },
    );

    expect(salida.resultado).toBe('SERVICIO_INEXISTENTE');
  });

  prueba('uno desactivado tampoco se puede pedir por id', async () => {
    const salida = await listarServicios(
      prisma,
      { barberiaId: ids.barberia },
      { servicio_id: ids.viejo },
    );

    expect(salida.resultado).toBe('SERVICIO_INEXISTENTE');
  });

  prueba('el de OTRA barbería no se puede leer ni con el id exacto', async () => {
    // El aislamiento multi-tenant no puede depender de que el modelo se porte
    // bien: el id podría venir de una conversación anterior o inventado.
    const salida = await listarServicios(
      prisma,
      { barberiaId: ids.barberia },
      { servicio_id: ids.deLaOtra },
    );

    expect(salida.resultado).toBe('SERVICIO_INEXISTENTE');
  });
});

describe('una barbería sin servicios cargados', () => {
  prueba('da NEGOCIO_SIN_CONFIGURAR en vez de una lista vacía', async () => {
    // Una lista vacía invita a inventar un precio (principio 3). Un código
    // propio deja que el compositor diga que no hay nada cargado y derive.
    const vacia = await prisma.barberia.create({
      data: {
        nombre: 'Sin nada',
        telefono: `${marca}-vacia`,
        whatsappPhoneNumberId: `${marca}-vacia`,
        telefonoAdmin: '543415559103',
        direccion: 'Ninguna 0',
      },
    });

    try {
      const salida = await listarServicios(prisma, { barberiaId: vacia.id }, {});

      expect(salida.resultado).toBe('NEGOCIO_SIN_CONFIGURAR');
    } finally {
      await borrarBarberias([vacia.id]);
    }
  });

  prueba('pedir un id puntual ahí tampoco inventa nada', async () => {
    const vacia = await prisma.barberia.create({
      data: {
        nombre: 'Sin nada',
        telefono: `${marca}-vacia2`,
        whatsappPhoneNumberId: `${marca}-vacia2`,
        telefonoAdmin: '543415559104',
        direccion: 'Ninguna 0',
      },
    });

    try {
      const salida = await listarServicios(
        prisma,
        { barberiaId: vacia.id },
        { servicio_id: ids.corte },
      );

      expect(salida.resultado).toBe('NEGOCIO_SIN_CONFIGURAR');
    } finally {
      await borrarBarberias([vacia.id]);
    }
  });
});
