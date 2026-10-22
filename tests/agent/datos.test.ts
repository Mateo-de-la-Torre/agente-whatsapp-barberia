import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { leerDatosDeLaBarberia } from '../../src/agent/datos';

/**
 * Lo que el prompt necesita de la base (T34).
 *
 * Va contra Postgres de verdad, porque lo que hay que ver es justamente lo que
 * un doble no mostraría: que los campos existan con ese nombre, que `precio`
 * llegue como número y no como el Decimal de Prisma, y que un servicio
 * desactivado no aparezca.
 */

const prisma = new PrismaClient();
let hayBase = false;

const PREFIJO = 'test-datos-';
const marca = `${PREFIJO}${Date.now()}`;
const ids = { barberia: '', otra: '' };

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
        telefonoAdmin: '543415559001',
        direccion: 'San Martín 1234, Funes',
        zonaHoraria: 'America/Argentina/Cordoba',
        horasCancelacionSinCargo: 4,
        pctPenalidadCancelacion: 50,
        pctPenalidadNoShow: 100,
      },
    })
  ).id;

  ids.otra = (
    await prisma.barberia.create({
      data: {
        nombre: 'La otra',
        telefono: `${marca}-otra`,
        whatsappPhoneNumberId: `${marca}-otra`,
        telefonoAdmin: '543415559002',
        direccion: 'Otra calle 1',
      },
    })
  ).id;

  await prisma.servicio.createMany({
    data: [
      {
        barberiaId: ids.barberia,
        nombre: 'Corte de pelo',
        nombreCorto: 'Corte',
        categoria: 'Cortes de pelo',
        precio: 17000,
        duracionMin: 40,
        bloques: 1,
        orden: 1,
      },
      {
        barberiaId: ids.barberia,
        nombre: 'Afeitado de barba',
        nombreCorto: 'Afeitado',
        categoria: 'Emprolijamiento de barba',
        precio: 8000,
        duracionMin: 10,
        bloques: 1,
        orden: 2,
      },
      {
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
      {
        barberiaId: ids.otra,
        nombre: 'Corte de la otra',
        nombreCorto: 'Otro',
        categoria: 'Cortes de pelo',
        precio: 99000,
        duracionMin: 40,
        bloques: 1,
        orden: 1,
      },
    ],
  });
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

describe('leerDatosDeLaBarberia', () => {
  prueba('trae los datos con los que el prompt arma su texto', async () => {
    const datos = await leerDatosDeLaBarberia(prisma)(ids.barberia);

    expect(datos.barberia).toEqual({
      nombre: 'La del test',
      direccion: 'San Martín 1234, Funes',
      zonaHoraria: 'America/Argentina/Cordoba',
      ventanaReservaDias: 14,
      anticipacionMinimaMin: 60,
      horasCancelacionSinCargo: 4,
      pctPenalidadCancelacion: 50,
      pctPenalidadNoShow: 100,
    });
  });

  prueba('no trae el teléfono del barbero ni el id del número en Meta', async () => {
    // Lo que no se lee no puede terminar en una llamada a la API.
    const datos = await leerDatosDeLaBarberia(prisma)(ids.barberia);

    expect(JSON.stringify(datos)).not.toContain('543415559001');
    expect(datos.barberia).not.toHaveProperty('telefonoAdmin');
    expect(datos.barberia).not.toHaveProperty('whatsappPhoneNumberId');
    expect(datos.barberia).not.toHaveProperty('id');
  });

  prueba('el precio llega como número, no como el Decimal de Prisma', async () => {
    // Si llegara como Decimal, `toLocaleString` del prompt imprimiría algo que
    // no es un precio y nadie lo vería hasta leer un mensaje real.
    const datos = await leerDatosDeLaBarberia(prisma)(ids.barberia);

    for (const servicio of datos.servicios) {
      expect(typeof servicio.precio).toBe('number');
    }
    expect(datos.servicios[0]?.precio).toBe(17000);
  });

  prueba('un servicio desactivado no se ofrece', async () => {
    // Se desactiva y no se borra, porque hay turnos que lo referencian. El
    // prompt no lo tiene que ver.
    const datos = await leerDatosDeLaBarberia(prisma)(ids.barberia);

    expect(datos.servicios.map((servicio) => servicio.nombre)).toEqual([
      'Corte de pelo',
      'Afeitado de barba',
    ]);
  });

  prueba('los servicios respetan el orden configurado', async () => {
    const datos = await leerDatosDeLaBarberia(prisma)(ids.barberia);

    expect(datos.servicios[0]?.nombre).toBe('Corte de pelo');
    expect(datos.servicios[1]?.nombre).toBe('Afeitado de barba');
  });

  prueba('no se cruza con los servicios de otra barbería', async () => {
    const datos = await leerDatosDeLaBarberia(prisma)(ids.otra);

    expect(datos.servicios.map((servicio) => servicio.nombre)).toEqual(['Corte de la otra']);
    expect(datos.barberia.nombre).toBe('La otra');
  });

  prueba('una barbería que no existe falla, no devuelve una barbería vacía', async () => {
    // Un objeto con el nombre vacío llegaría hasta el prompt y el cliente
    // recibiría un mensaje firmado por nadie.
    await expect(
      leerDatosDeLaBarberia(prisma)('00000000-0000-0000-0000-000000000000'),
    ).rejects.toThrow();
  });
});
