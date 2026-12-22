import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { consultarTurno } from '../../../src/agent/executors/consultar-turno';
import { aUtc } from '../../../src/domain/time';

/**
 * `consultar_turno` (T38): qué turno tiene el cliente por delante (RF-4.1), y
 * qué se le contesta cuando no tiene ninguno (RF-4.2).
 *
 * La consulta de fondo —`turnosFuturosActivos`— es del dominio y ya está
 * probada en T37 y A15. Lo que se prueba acá es lo que agrega el ejecutor: que el turno salga
 * **en la zona de la barbería** y no en UTC, que la dirección venga de la base,
 * que el tercero se nombre, y sobre todo los cuatro casos en que un turno **no
 * tiene que aparecer**: el que ya pasó, el cancelado, el de otro cliente y el
 * de otro inquilino.
 *
 * Desde A17 el ejecutor contesta **dos preguntas distintas** con una sola
 * lectura: `turno` es el que viene —de cuál habla el mensaje— y `turnos` son
 * todos los que tiene (RF-7.3). El segundo describe es el de la lista, y los
 * cuatro casos de arriba se vuelven a probar ahí: una lista es más fácil de
 * sobre-leer que un `findFirst`.
 *
 * Va contra Postgres porque eso último es un filtro de consulta: con dobles no
 * se prueba nada.
 *
 * Reloj fijo: **martes 2026-10-20, 08:00 en Funes.**
 */

const prisma = new PrismaClient();
let hayBase = false;

const PREFIJO = 'test-consultar-';
const marca = `${PREFIJO}${Date.now()}`;

const FUNES = 'America/Argentina/Cordoba';
const MADRID = 'Europe/Madrid';
const AHORA = new Date('2026-10-20T11:00:00.000Z'); // martes 08:00 en Funes
const MARTES = '2026-10-20';
const MIERCOLES = '2026-10-21';

const ids = {
  barberia: '',
  cliente: '',
  otroCliente: '',
  conversacion: '',
  corte: '',
  otra: '',
  clienteDeLaOtra: '',
  corteDeLaOtra: '',
};

async function borrarBarberias(barberias: string[]) {
  if (barberias.length === 0) return;
  const where = { barberiaId: { in: barberias } };
  await prisma.bloqueOcupado.deleteMany({ where });
  await prisma.turno.deleteMany({ where });
  await prisma.eventoAgente.deleteMany({ where });
  await prisma.conversacion.deleteMany({ where });
  await prisma.cliente.deleteMany({ where });
  await prisma.servicio.deleteMany({ where });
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
        telefonoAdmin: `${marca}-admin`,
        direccion: 'Guayacán 2271, Funes',
        zonaHoraria: FUNES,
      },
    })
  ).id;

  // La segunda, en otra zona y con otra dirección: es lo que distingue "salió
  // de la base" de "quedó escrito en el código".
  ids.otra = (
    await prisma.barberia.create({
      data: {
        nombre: 'La de Madrid',
        telefono: `${marca}-otra`,
        whatsappPhoneNumberId: `${marca}-otra`,
        telefonoAdmin: `${marca}-admin-otra`,
        direccion: 'Gran Vía 1, Madrid',
        zonaHoraria: MADRID,
      },
    })
  ).id;

  ids.cliente = (
    await prisma.cliente.create({ data: { barberiaId: ids.barberia, telefono: `${marca}-c1` } })
  ).id;
  ids.otroCliente = (
    await prisma.cliente.create({ data: { barberiaId: ids.barberia, telefono: `${marca}-c2` } })
  ).id;
  ids.clienteDeLaOtra = (
    await prisma.cliente.create({ data: { barberiaId: ids.otra, telefono: `${marca}-c3` } })
  ).id;

  ids.conversacion = (
    await prisma.conversacion.create({
      data: { barberiaId: ids.barberia, clienteId: ids.cliente },
    })
  ).id;

  const servicio = (barberiaId: string, nombre: string, precio: number) =>
    prisma.servicio.create({
      data: {
        barberiaId,
        nombre,
        nombreCorto: nombre.slice(0, 24),
        categoria: 'Cortes de pelo',
        precio,
        duracionMin: 40,
        bloques: 1,
      },
    });

  ids.corte = (await servicio(ids.barberia, 'Corte de pelo', 17000)).id;
  ids.corteDeLaOtra = (await servicio(ids.otra, 'Corte de la otra', 25000)).id;
}, 30000);

beforeEach(async () => {
  if (!hayBase) return;
  const where = { barberiaId: { in: [ids.barberia, ids.otra] } };
  await prisma.bloqueOcupado.deleteMany({ where });
  await prisma.turno.deleteMany({ where });
});

afterAll(async () => {
  if (hayBase) await borrarBarberias([ids.barberia, ids.otra]);
  await prisma.$disconnect().catch(() => undefined);
});

function prueba(nombre: string, fn: () => Promise<void>) {
  it(nombre, async (ctx) => {
    if (!hayBase) ctx.skip('falta Postgres: levantalo con `docker compose up -d`');
    await fn();
  });
}

function enFunes(fecha: string, hora: string): Date {
  return aUtc(fecha, hora, FUNES);
}

/** Un turno confirmado en la base, como lo dejaría `confirmar_turno`. */
async function agendar(
  sobre: {
    clienteId?: string;
    barberiaId?: string;
    servicioId?: string;
    inicio?: Date;
    estado?: 'confirmado' | 'cancelado';
    nombreTercero?: string | null;
    precio?: number;
  } = {},
) {
  const inicio = sobre.inicio ?? enFunes(MARTES, '14:00');

  return prisma.turno.create({
    data: {
      barberiaId: sobre.barberiaId ?? ids.barberia,
      clienteId: sobre.clienteId ?? ids.cliente,
      servicioId: sobre.servicioId ?? ids.corte,
      inicio,
      fin: new Date(inicio.getTime() + 40 * 60 * 1000),
      precio: sobre.precio ?? 17000, // el del corte de este archivo
      estado: sobre.estado ?? 'confirmado',
      nombreTercero: sobre.nombreTercero ?? null,
    },
  });
}

async function consultar(sobre: Record<string, unknown> = {}) {
  return consultarTurno(prisma, {
    barberiaId: ids.barberia,
    clienteId: ids.cliente,
    ahora: AHORA,
    ...sobre,
  });
}

describe('el turno que tiene por delante (RF-4.1)', () => {
  prueba('lo cuenta con servicio, día y hora', async () => {
    await agendar({ inicio: enFunes(MARTES, '14:00') });

    const salida = await consultar();

    if (salida.resultado !== 'TURNO_ACTIVO') throw new Error('se esperaba TURNO_ACTIVO');
    expect(salida.turno.servicio.nombre).toBe('Corte de pelo');
    expect(salida.turno.fecha).toBe(MARTES);
    expect(salida.turno.hora).toBe('14:00');
  });

  prueba('la hora sale en la zona de la barbería, no en UTC', async () => {
    // Las 14:00 de Funes son las 17:00 UTC. Si la conversión no se hiciera, o
    // se hiciera con la zona del servidor, este test lo dice.
    const turno = await agendar({ inicio: enFunes(MARTES, '14:00') });
    expect(turno.inicio.toISOString()).toBe('2026-10-20T17:00:00.000Z');

    const salida = await consultar();

    if (salida.resultado !== 'TURNO_ACTIVO') throw new Error('se esperaba TURNO_ACTIVO');
    expect(salida.turno.hora).toBe('14:00');
  });

  prueba('y en la zona de la otra barbería, que es otra', async () => {
    // El mismo instante, contado por una barbería en Madrid: 19:00, no 14:00.
    await agendar({
      barberiaId: ids.otra,
      clienteId: ids.clienteDeLaOtra,
      servicioId: ids.corteDeLaOtra,
      inicio: enFunes(MARTES, '14:00'),
    });

    const salida = await consultar({
      barberiaId: ids.otra,
      clienteId: ids.clienteDeLaOtra,
    });

    if (salida.resultado !== 'TURNO_ACTIVO') throw new Error('se esperaba TURNO_ACTIVO');
    expect(salida.turno.hora).toBe('19:00');
    expect(salida.turno.direccion).toBe('Gran Vía 1, Madrid');
  });

  prueba('la dirección sale de la base', async () => {
    await agendar();

    const salida = await consultar();

    if (salida.resultado !== 'TURNO_ACTIVO') throw new Error('se esperaba TURNO_ACTIVO');
    expect(salida.turno.direccion).toBe('Guayacán 2271, Funes');
  });

  prueba('y dice para quién es cuando el turno es para otro (RF-3.7)', async () => {
    await agendar({ nombreTercero: 'Benja' });

    const salida = await consultar();

    if (salida.resultado !== 'TURNO_ACTIVO') throw new Error('se esperaba TURNO_ACTIVO');
    expect(salida.turno.nombreTercero).toBe('Benja');
  });

  prueba('con dos por delante, `turno` sigue siendo el más próximo', async () => {
    // El campo que ya existía no cambia de significado en A17: de los dos que
    // el cliente tiene, `turno` es **de cuál habla este mensaje**, y hasta que
    // RF-7.4 traiga el turno del que se viene hablando ése es el que viene.
    // Los dos los trae `turnos`, que es el describe de abajo.
    await agendar({ inicio: enFunes(MIERCOLES, '10:00') });
    await agendar({ inicio: enFunes(MARTES, '18:00') });

    const salida = await consultar();

    if (salida.resultado !== 'TURNO_ACTIVO') throw new Error('se esperaba TURNO_ACTIVO');
    expect(salida.turno.fecha).toBe(MARTES);
    expect(salida.turno.hora).toBe('18:00');
  });
});

describe('todos los que tiene, y no solo el que viene (RF-7.3, A17)', () => {
  prueba('con dos por delante vienen los dos, el más próximo primero', async () => {
    await agendar({ inicio: enFunes(MIERCOLES, '10:00') });
    await agendar({ inicio: enFunes(MARTES, '18:00') });

    const salida = await consultar();

    if (salida.resultado !== 'TURNO_ACTIVO') throw new Error('se esperaba TURNO_ACTIVO');
    expect(salida.turnos.map((turno) => [turno.fecha, turno.hora])).toEqual([
      [MARTES, '18:00'],
      [MIERCOLES, '10:00'],
    ]);
  });

  prueba('con uno solo la lista lo trae igual, y no queda vacía', async () => {
    // El borde que decide si el resto de la cadena puede confiar en la lista:
    // si con un turno `turnos` viniera vacío, todo lo que lea la lista tendría
    // que acordarse de mirar `turno` también.
    await agendar({ inicio: enFunes(MARTES, '18:00') });

    const salida = await consultar();

    if (salida.resultado !== 'TURNO_ACTIVO') throw new Error('se esperaba TURNO_ACTIVO');
    expect(salida.turnos).toHaveLength(1);
    expect(salida.turnos[0]?.id).toBe(salida.turno.id);
  });

  prueba('cada uno con su hora en la zona de la barbería, no en UTC', async () => {
    // Las 10:00 del miércoles en Funes son las 13:00 UTC. El primero ya lo
    // probaba el describe de arriba; lo que se prueba acá es que la conversión
    // la reciba **cada uno** de la lista y no solamente la cabeza.
    await agendar({ inicio: enFunes(MARTES, '18:00') });
    await agendar({ inicio: enFunes(MIERCOLES, '10:00') });

    const salida = await consultar();

    if (salida.resultado !== 'TURNO_ACTIVO') throw new Error('se esperaba TURNO_ACTIVO');
    expect(salida.turnos.map((turno) => turno.hora)).toEqual(['18:00', '10:00']);
  });

  prueba('y con el precio de ese turno, que es el que su dueño aceptó', async () => {
    // `Turno.precio` y no el del servicio de hoy (ver `TurnoActivo.servicio`).
    // Con dos turnos del mismo servicio a precios distintos, el que copie el
    // del primero en todos se nota acá y en ningún otro lado.
    await agendar({ inicio: enFunes(MARTES, '18:00'), precio: 17000 });
    await agendar({ inicio: enFunes(MIERCOLES, '10:00'), precio: 25000 });

    const salida = await consultar();

    if (salida.resultado !== 'TURNO_ACTIVO') throw new Error('se esperaba TURNO_ACTIVO');
    expect(salida.turnos.map((turno) => turno.servicio.precio)).toEqual([17000, 25000]);
  });

  prueba('el cancelado, el que ya pasó y el de otro no se cuelan en la lista', async () => {
    // Los mismos cuatro casos del `findFirst`, contra la lista: con un turno
    // solo, un filtro de más o de menos se tapaba con el `[0]`.
    await agendar({ inicio: enFunes(MARTES, '18:00') });
    await agendar({ inicio: enFunes(MIERCOLES, '10:00') });
    await agendar({ inicio: enFunes(MARTES, '14:00'), estado: 'cancelado' });
    await agendar({ inicio: enFunes(MARTES, '07:00') });
    await agendar({ inicio: enFunes(MARTES, '20:00'), clienteId: ids.otroCliente });

    const salida = await consultar();

    if (salida.resultado !== 'TURNO_ACTIVO') throw new Error('se esperaba TURNO_ACTIVO');
    expect(salida.turnos.map((turno) => turno.hora)).toEqual(['18:00', '10:00']);
  });

  prueba('y el de otra barbería tampoco entra en la lista', async () => {
    await agendar({ inicio: enFunes(MARTES, '18:00') });
    await agendar({
      barberiaId: ids.otra,
      servicioId: ids.corteDeLaOtra,
      inicio: enFunes(MIERCOLES, '10:00'),
    });

    const salida = await consultar();

    if (salida.resultado !== 'TURNO_ACTIVO') throw new Error('se esperaba TURNO_ACTIVO');
    expect(salida.turnos).toHaveLength(1);
  });

  prueba('sin ningún turno no hay lista: `SIN_TURNO` no la lleva', async () => {
    const salida = await consultar();

    expect(salida.resultado).toBe('SIN_TURNO');
    expect('turnos' in salida).toBe(false);
  });
});

describe('cuando no tiene ninguno (RF-4.2)', () => {
  prueba('lo dice, sin inventar un turno', async () => {
    const salida = await consultar();

    expect(salida.resultado).toBe('SIN_TURNO');
  });

  prueba('un turno que ya pasó no cuenta', async () => {
    // Las 08:00 del martes ya pasaron a las 08:00 del martes... no: el turno
    // que arranca justo ahora todavía cuenta, así que este va una hora antes.
    await agendar({ inicio: enFunes(MARTES, '07:00') });

    const salida = await consultar();

    expect(salida.resultado).toBe('SIN_TURNO');
  });

  prueba('el que arranca en este mismo minuto sí cuenta', async () => {
    await agendar({ inicio: AHORA });

    const salida = await consultar();

    expect(salida.resultado).toBe('TURNO_ACTIVO');
  });

  prueba('un turno cancelado no cuenta', async () => {
    await agendar({ estado: 'cancelado' });

    const salida = await consultar();

    expect(salida.resultado).toBe('SIN_TURNO');
  });
});

describe('nadie ve el turno de otro', () => {
  prueba('el de otro cliente de la misma barbería, no', async () => {
    await agendar({ clienteId: ids.otroCliente });

    const salida = await consultar();

    expect(salida.resultado).toBe('SIN_TURNO');
  });

  prueba('y el de otra barbería tampoco, ni con el mismo cliente', async () => {
    // El filtro lleva las dos cosas: un cliente pertenece a una barbería, pero
    // nada en el schema obliga a que el turno sea del mismo inquilino.
    await agendar({ barberiaId: ids.otra, servicioId: ids.corteDeLaOtra });

    const salida = await consultar();

    expect(salida.resultado).toBe('SIN_TURNO');
  });
});
