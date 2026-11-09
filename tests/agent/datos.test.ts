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

  // Horarios declarados, que es de donde salen los días que atiende (T51d). El
  // desactivado tiene el lunes a propósito: un servicio que no se ofrece no
  // puede sumar un día de atención.
  const creados = await prisma.servicio.findMany({
    where: { barberiaId: ids.barberia },
    select: { id: true, nombre: true },
  });
  const idDe = (nombre: string) => creados.find((servicio) => servicio.nombre === nombre)?.id ?? '';

  await prisma.horarioServicio.createMany({
    data: [
      { servicioId: idDe('Corte de pelo'), diaSemana: 2, hora: '09:20' },
      { servicioId: idDe('Corte de pelo'), diaSemana: 6, hora: '09:20' },
      { servicioId: idDe('Afeitado de barba'), diaSemana: 6, hora: '10:00' },
      { servicioId: idDe('El que ya no se hace'), diaSemana: 1, hora: '09:20' },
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
      diasQueAtiende: [2, 6],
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

  prueba('no trae precios ni duraciones: lo que no se lee no se copia', async () => {
    // El mismo motivo que el teléfono del barbero, de arriba. El precio sale de
    // su herramienta, que lo lee aparte; traerlo acá es ponerlo en el prompt y
    // darle al modelo de dónde copiarlo (T51b, principio 3). Con esto se fue
    // también la conversión del `Decimal` de Prisma, que existía solo para que
    // el prompt lo pudiera imprimir.
    const datos = await leerDatosDeLaBarberia(prisma)(ids.barberia);

    expect(JSON.stringify(datos)).not.toContain('17000');

    for (const servicio of datos.servicios) {
      expect(servicio).not.toHaveProperty('precio');
      expect(servicio).not.toHaveProperty('duracionMin');
    }
    expect(datos.servicios[0]).toEqual({
      id: expect.any(String),
      nombre: 'Corte de pelo',
      categoria: 'Cortes de pelo',
    });
  });

  prueba('los días que atiende salen de los horarios declarados', async () => {
    // El prompt los necesita para no ofrecerle al cliente un día cerrado
    // (RF-2.10, T51d). Salen de `HorarioServicio`, que es por servicio y por
    // día (RF-2.5), así que son la unión de los días de los servicios activos:
    // el desactivado tiene cargado el lunes y el lunes no aparece.
    const datos = await leerDatosDeLaBarberia(prisma)(ids.barberia);

    expect(datos.barberia.diasQueAtiende).toEqual([2, 6]);
  });

  prueba('una barbería sin horarios cargados no atiende ningún día', async () => {
    const datos = await leerDatosDeLaBarberia(prisma)(ids.otra);

    expect(datos.barberia.diasQueAtiende).toEqual([]);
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
