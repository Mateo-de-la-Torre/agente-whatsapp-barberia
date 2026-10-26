import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { capitalizar, registrarNombre } from '../../../src/agent/executors/registrar-nombre';

/**
 * Guardar cómo se llama el cliente (RF-1.4) y cambiarlo cuando lo pide
 * (RF-1.5).
 *
 * Es el primer ejecutor que **escribe**, así que va contra Postgres: lo que hay
 * que ver es que la fila quede modificada, y que el `clienteId` de otra
 * barbería no se toque aunque llegue hasta acá.
 */

const prisma = new PrismaClient();
let hayBase = false;

const PREFIJO = 'test-nombre-';
const marca = `${PREFIJO}${Date.now()}`;
const ids = { barberia: '', otra: '', sinNombre: '', conNombre: '', deLaOtra: '' };

async function borrarBarberias(barberias: string[]) {
  if (barberias.length === 0) return;
  await prisma.cliente.deleteMany({ where: { barberiaId: { in: barberias } } });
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
        telefonoAdmin: '543415559201',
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
        telefonoAdmin: '543415559202',
        direccion: 'Otra calle 1',
      },
    })
  ).id;

  ids.sinNombre = (
    await prisma.cliente.create({
      data: { barberiaId: ids.barberia, telefono: '543415550001' },
    })
  ).id;

  ids.conNombre = (
    await prisma.cliente.create({
      data: { barberiaId: ids.barberia, telefono: '543415550002', nombre: 'Juan' },
    })
  ).id;

  ids.deLaOtra = (
    await prisma.cliente.create({
      data: { barberiaId: ids.otra, telefono: '543415550003', nombre: 'Intocable' },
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

async function nombreDe(clienteId: string): Promise<string | null> {
  const cliente = await prisma.cliente.findUnique({
    where: { id: clienteId },
    select: { nombre: true },
  });

  return cliente?.nombre ?? null;
}

describe('cómo queda escrito (lo que el barbero lee en el Calendar)', () => {
  // Sin base: es una función pura. Lo que se guarda es lo que el barbero ve en
  // el Calendar y lo que el agente usa para saludar, y en el celular casi nadie
  // arranca con mayúscula.
  it('la primera en mayúscula, que es como nadie escribe en el celular', () => {
    expect(capitalizar('juan')).toBe('Juan');
    expect(capitalizar('juan manuel')).toBe('Juan Manuel');
  });

  it('un nombre entero en mayúsculas se baja', () => {
    // Pasa seguido entre los clientes más grandes, que son los que el barbero
    // nombró como el caso difícil.
    expect(capitalizar('JUAN')).toBe('Juan');
    expect(capitalizar('JUAN CARLOS')).toBe('Juan Carlos');
  });

  it('las partículas de adentro quedan en minúscula', () => {
    expect(capitalizar('juan de la torre')).toBe('Juan de la Torre');
    expect(capitalizar('MARIA DEL CARMEN')).toBe('Maria del Carmen');
  });

  it('lo que vino con forma propia no se toca', () => {
    // Una mayúscula adentro es una decisión de su dueño, no el teclado.
    expect(capitalizar('McCarthy')).toBe('McCarthy');
    expect(capitalizar('JP')).toBe('JP');
    expect(capitalizar('Ana María')).toBe('Ana María');
  });

  it('el acento y la eñe también', () => {
    expect(capitalizar('josé')).toBe('José');
    expect(capitalizar('ñoño')).toBe('Ñoño');
  });
});

describe('guardar el nombre (RF-1.4)', () => {
  prueba('lo deja en la fila del cliente', async () => {
    const salida = await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.sinNombre },
      { nombre: 'Mateo' },
    );

    expect(salida).toEqual({ resultado: 'ok', nombre: 'Mateo' });
    expect(await nombreDe(ids.sinNombre)).toBe('Mateo');
  });

  prueba('se guarda capitalizado, no como vino del teclado', async () => {
    const salida = await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.sinNombre },
      { nombre: 'juan' },
    );

    expect(salida).toEqual({ resultado: 'ok', nombre: 'Juan' });
    expect(await nombreDe(ids.sinNombre)).toBe('Juan');
  });

  prueba('devuelve el nombre guardado, que es lo que el mensaje va a usar', async () => {
    // El compositor (T41) saluda con este valor. Si devolviera el crudo, el
    // cliente leería su nombre escrito distinto a como quedó registrado.
    const salida = await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.sinNombre },
      { nombre: '  Ana   María  ' },
    );

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.nombre).toBe(await nombreDe(ids.sinNombre));
  });

  prueba('junta los espacios de adentro, no solo los de las puntas', async () => {
    // El teclado del celular mete espacios de más. "Ana   María" guardado tal
    // cual se lee mal en el saludo y en la agenda del barbero.
    await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.sinNombre },
      { nombre: '  Ana   María  ' },
    );

    expect(await nombreDe(ids.sinNombre)).toBe('Ana María');
  });
});

describe('lo que no es un nombre', () => {
  prueba('en blanco da NOMBRE_INVALIDO y no pisa el que ya había', async () => {
    // Por el camino de Claude no llega: el esquema de T32 lo rechaza antes.
    // La rama existe porque a este ejecutor también lo van a llamar los atajos
    // de T45, y escribir un nombre vacío dejaría al barbero con un cliente sin
    // identificar en la agenda.
    await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.sinNombre },
      { nombre: 'Valido' },
    );

    const salida = await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.sinNombre },
      { nombre: '   ' },
    );

    expect(salida.resultado).toBe('NOMBRE_INVALIDO');
    expect(await nombreDe(ids.sinNombre)).toBe('Valido');
  });
});

describe('cambiar el nombre (RF-1.5)', () => {
  prueba('pisa el que ya estaba, sin pedir ningún otro dato', async () => {
    const salida = await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.conNombre },
      { nombre: 'Juan Carlos' },
    );

    expect(salida.resultado).toBe('ok');
    expect(await nombreDe(ids.conNombre)).toBe('Juan Carlos');
  });
});

describe('el aislamiento entre barberías', () => {
  prueba('un cliente de otra barbería no se toca', async () => {
    // El `clienteId` lo pone el backend desde la conversación, no el modelo,
    // así que llegar acá con uno ajeno sería un bug nuestro. Que falle fuerte
    // y no escriba es lo que hace que ese bug se vea en vez de corromper datos
    // de otro inquilino en silencio.
    await expect(
      registrarNombre(
        prisma,
        { barberiaId: ids.barberia, clienteId: ids.deLaOtra },
        { nombre: 'Pisado' },
      ),
    ).rejects.toThrow();

    expect(await nombreDe(ids.deLaOtra)).toBe('Intocable');
  });

  prueba('un cliente que no existe tampoco pasa en silencio', async () => {
    await expect(
      registrarNombre(
        prisma,
        { barberiaId: ids.barberia, clienteId: 'no-existe' },
        { nombre: 'Nadie' },
      ),
    ).rejects.toThrow();
  });
});
