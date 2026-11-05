import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { derivarAHumano } from '../../../src/agent/executors/derivar';

/**
 * `derivar_a_humano` (T39, RF-6.1): el mensaje que no mapea a ninguna acción
 * —una queja, un insulto, un pedido de hablar con una persona, un servicio que
 * no existe— no toca la agenda y deja la conversación derivada.
 *
 * Son dos afirmaciones y las dos se prueban acá. La primera es la que el RF
 * pone primero y es la que importa: **no se ejecuta nada sobre la agenda.** Un
 * turno confirmado con sus bloques tiene que seguir exactamente igual después
 * de derivar, y lo mismo el resto del estado: derivar no es empezar de nuevo.
 *
 * Lo que hace que el agente deje de responder (RF-6.5) ya está escrito y
 * probado: `derivar` en `conversation/state.ts` (T27) pone el plazo, y el ciclo
 * corta con `if (estado.derivada)` (T29). Lo nuevo de esta tarea es que el
 * plazo salga de **la barbería** y no del código, y que el teléfono al que se
 * manda al cliente salga de la misma fila (RF-6.3).
 *
 * Va contra Postgres porque todo lo que se afirma acá es una escritura o la
 * ausencia de una escritura.
 *
 * Reloj fijo: **martes 2026-10-20, 08:00 en Funes.**
 */

const prisma = new PrismaClient();
let hayBase = false;

const PREFIJO = 'test-derivar-';
const marca = `${PREFIJO}${Date.now()}`;

const AHORA = new Date('2026-10-20T11:00:00.000Z'); // martes 08:00 en Funes

const ids = {
  barberia: '',
  cliente: '',
  conversacion: '',
  otraConversacion: '',
  corte: '',
  /** Otra barbería, con otro plazo y otro teléfono: distingue base de código. */
  apurada: '',
  conversacionApurada: '',
  /** Una con el plazo en cero, que es una barbería mal cargada. */
  rota: '',
  conversacionRota: '',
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

/** Una barbería con su cliente y su conversación, que es lo mínimo para derivar. */
async function armarBarberia(
  sufijo: string,
  datos: { telefonoAdmin: string; horasDerivacion: number; nombreBarbero?: string },
) {
  const barberia = await prisma.barberia.create({
    data: {
      nombre: `La del test ${sufijo}`,
      telefono: `${marca}-${sufijo}`,
      whatsappPhoneNumberId: `${marca}-${sufijo}`,
      direccion: 'Guayacán 2271, Funes',
      zonaHoraria: 'America/Argentina/Cordoba',
      ...datos,
    },
  });

  const cliente = await prisma.cliente.create({
    data: { barberiaId: barberia.id, telefono: `${marca}-${sufijo}-c` },
  });

  const conversacion = await prisma.conversacion.create({
    data: { barberiaId: barberia.id, clienteId: cliente.id },
  });

  return { barberiaId: barberia.id, clienteId: cliente.id, conversacionId: conversacion.id };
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

  const principal = await armarBarberia('negocio', {
    telefonoAdmin: '543415559301',
    nombreBarbero: 'Nico',
    // El plazo por omisión del schema son 12 horas; que acá sean 12 es para que
    // el test diga el número en vez de leerlo del default.
    horasDerivacion: 12,
  });
  ids.barberia = principal.barberiaId;
  ids.cliente = principal.clienteId;
  ids.conversacion = principal.conversacionId;

  // Con nombre, que es lo que el aviso al barbero lleva adelante (RF-6.4).
  // El de la otra conversación se queda sin nombre a propósito: es el caso
  // normal de quien no llegó a confirmar un turno (RF-1.2).
  await prisma.cliente.update({
    where: { id: ids.cliente },
    data: { nombre: 'Carlos Pérez' },
  });

  // Un segundo cliente de la misma barbería: derivar a uno no puede derivar al
  // resto de la clientela.
  const otroCliente = await prisma.cliente.create({
    data: { barberiaId: ids.barberia, telefono: `${marca}-c2` },
  });
  ids.otraConversacion = (
    await prisma.conversacion.create({
      data: { barberiaId: ids.barberia, clienteId: otroCliente.id },
    })
  ).id;

  ids.corte = (
    await prisma.servicio.create({
      data: {
        barberiaId: ids.barberia,
        nombre: 'Corte de pelo',
        nombreCorto: 'Corte de pelo',
        categoria: 'Cortes de pelo',
        precio: 17000,
        duracionMin: 40,
        bloques: 1,
      },
    })
  ).id;

  // Sin `nombreBarbero`: es una barbería cargada sin ese dato, y la tarjeta
  // tiene que salir igual.
  const apurada = await armarBarberia('apurada', {
    telefonoAdmin: '543415550000',
    horasDerivacion: 3,
  });
  ids.apurada = apurada.barberiaId;
  ids.conversacionApurada = apurada.conversacionId;

  const rota = await armarBarberia('rota', {
    telefonoAdmin: '543415551111',
    horasDerivacion: 0,
  });
  ids.rota = rota.barberiaId;
  ids.conversacionRota = rota.conversacionId;
}, 30000);

beforeEach(async () => {
  if (!hayBase) return;
  const barberias = [ids.barberia, ids.apurada, ids.rota];
  await prisma.bloqueOcupado.deleteMany({ where: { barberiaId: { in: barberias } } });
  await prisma.turno.deleteMany({ where: { barberiaId: { in: barberias } } });
  await prisma.conversacion.updateMany({
    where: { barberiaId: { in: barberias } },
    data: { derivadaHasta: null, repreguntas: 0, turnoOfrecido: false },
  });
});

afterAll(async () => {
  if (hayBase) await borrarBarberias([ids.barberia, ids.apurada, ids.rota]);
  await prisma.$disconnect().catch(() => undefined);
});

function prueba(nombre: string, fn: () => Promise<void>) {
  it(nombre, async (ctx) => {
    if (!hayBase) ctx.skip('falta Postgres: levantalo con `docker compose up -d`');
    await fn();
  });
}

async function derivar(
  sobre: Partial<Parameters<typeof derivarAHumano>[1]> = {},
  motivo = 'se queja del precio',
) {
  return derivarAHumano(
    prisma,
    {
      barberiaId: ids.barberia,
      conversacionId: ids.conversacion,
      ahora: AHORA,
      ...sobre,
    },
    { motivo },
  );
}

async function leerConversacion(id: string) {
  return prisma.conversacion.findUniqueOrThrow({ where: { id } });
}

const EN_DOCE_HORAS = new Date('2026-10-20T23:00:00.000Z');

describe('la conversación queda derivada (RF-6.1)', () => {
  prueba('deja el plazo en la base y dice hasta cuándo', async () => {
    const salida = await derivar();

    expect(salida.resultado).toBe('DERIVADA');
    expect(salida.hasta).toEqual(EN_DOCE_HORAS);
    expect((await leerConversacion(ids.conversacion)).derivadaHasta).toEqual(EN_DOCE_HORAS);
  });

  prueba('el plazo sale de la barbería y no del código (RNF-3)', async () => {
    // La misma llamada, otra barbería: tres horas en vez de doce. Si el 12
    // estuviera escrito en algún lado, este test lo encuentra.
    const salida = await derivar({
      barberiaId: ids.apurada,
      conversacionId: ids.conversacionApurada,
    });

    expect(salida.hasta).toEqual(new Date('2026-10-20T14:00:00.000Z'));
  });

  prueba('deriva solo a quien escribió, no a la clientela', async () => {
    await derivar();

    expect((await leerConversacion(ids.otraConversacion)).derivadaHasta).toBeNull();
  });

  prueba('el motivo vuelve tal cual, que es lo que va a leer el barbero (RF-6.4)', async () => {
    // Desde T47 ese motivo sale de verdad en el aviso al barbero. El ciclo
    // además lo deja en `EventoAgente.argumentos`.
    const salida = await derivar({}, 'pide hablar con el barbero por un reclamo');

    expect(salida.motivo).toBe('pide hablar con el barbero por un reclamo');
  });

  prueba('vuelve el teléfono del barbero, de la fila de su barbería (RF-6.3)', async () => {
    expect((await derivar()).telefonoDelBarbero).toBe('543415559301');

    const otra = await derivar({
      barberiaId: ids.apurada,
      conversacionId: ids.conversacionApurada,
    });
    expect(otra.telefonoDelBarbero).toBe('543415550000');
  });
});

describe('lo que la tarjeta y el aviso necesitan (RF-6.3, RF-6.4)', () => {
  prueba('vuelve el nombre del barbero, de la fila de su barbería', async () => {
    expect((await derivar()).nombreDelBarbero).toBe('Nico');
  });

  prueba('sin nombre cargado, cae al nombre del local y no a un vacío', async () => {
    // La columna es opcional (T47): una barbería sin el nombre del barbero
    // tiene que poder derivar igual. Una tarjeta con el `formatted_name` en
    // blanco la rechaza Meta, y justo en una derivación el cliente quedaría
    // mudo sin saber a dónde escribir.
    const salida = await derivar({
      barberiaId: ids.apurada,
      conversacionId: ids.conversacionApurada,
    });

    expect(salida.nombreDelBarbero).toBe('La del test apurada');
  });

  prueba('vuelve quién escribió: su nombre y su número (RF-6.4)', async () => {
    const { cliente } = await derivar();

    expect(cliente.nombre).toBe('Carlos Pérez');
    expect(cliente.telefono).toBe(`${marca}-negocio-c`);
  });

  prueba('es el cliente de esa conversación y no otro de la barbería', async () => {
    // Lo lee **a través de la conversación** y no de un dato que le pase el
    // ciclo: así el aviso no puede terminar con el teléfono de un cliente y
    // el chat de otro.
    const { cliente } = await derivar({ conversacionId: ids.otraConversacion });

    expect(cliente.telefono).toBe(`${marca}-c2`);
    expect(cliente.nombre).toBeNull();
  });
});

describe('no toca la agenda, que es lo primero que pide RF-6.1', () => {
  prueba('un turno confirmado sigue confirmado, con sus bloques puestos', async () => {
    const inicio = new Date('2026-10-21T13:00:00.000Z');
    const turno = await prisma.turno.create({
      data: {
        barberiaId: ids.barberia,
        clienteId: (await leerConversacion(ids.conversacion)).clienteId,
        servicioId: ids.corte,
        inicio,
        fin: new Date(inicio.getTime() + 40 * 60 * 1000),
        precio: 17000, // el del corte de este archivo
        estado: 'confirmado',
      },
    });
    await prisma.bloqueOcupado.create({
      data: { barberiaId: ids.barberia, inicio, turnoId: turno.id },
    });

    await derivar({}, 'insulta');

    const despues = await prisma.turno.findUniqueOrThrow({ where: { id: turno.id } });
    expect(despues.estado).toBe('confirmado');
    expect(despues.penalidadAplicada).toBe(false);
    expect(await prisma.bloqueOcupado.count({ where: { turnoId: turno.id } })).toBe(1);
  });

  prueba('no agenda nada: ni un turno nuevo ni un bloque', async () => {
    await derivar({}, 'quiere un servicio que no existe');

    expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(0);
    expect(await prisma.bloqueOcupado.count({ where: { barberiaId: ids.barberia } })).toBe(0);
  });
});

describe('derivar no es empezar de nuevo', () => {
  prueba('la propuesta pendiente y los contadores quedan donde estaban', async () => {
    // Si derivar limpiara el estado, la derivación que se levanta a las 12 h
    // dejaría al cliente sin el turno que estaba por confirmar y con los
    // contadores en cero. El reseteo tiene su propio momento: la sesión nueva.
    const propuesta = {
      servicioId: ids.corte,
      inicio: '2026-10-21T13:00:00.000Z',
      expiraEn: '2026-10-20T11:10:00.000Z',
    };
    await prisma.conversacion.update({
      where: { id: ids.conversacion },
      data: { propuesta, repreguntas: 2, turnoOfrecido: true },
    });

    await derivar();

    const despues = await leerConversacion(ids.conversacion);
    expect(despues.propuesta).toEqual(propuesta);
    expect(despues.repreguntas).toBe(2);
    expect(despues.turnoOfrecido).toBe(true);
  });

  prueba('sobre una ya derivada, corre el reloj de nuevo', async () => {
    // Por el camino normal es inalcanzable: el ciclo corta antes de llamar al
    // agente (orchestrator.ts). Queda para un atajo de T45 o un bug nuestro, y
    // el plazo más largo es el lado seguro: nadie vuelve a hablarle antes.
    await prisma.conversacion.update({
      where: { id: ids.conversacion },
      data: { derivadaHasta: new Date('2026-10-20T12:00:00.000Z') },
    });

    const salida = await derivar();

    expect(salida.hasta).toEqual(EN_DOCE_HORAS);
    expect((await leerConversacion(ids.conversacion)).derivadaHasta).toEqual(EN_DOCE_HORAS);
  });
});

describe('lo que es un bug nuestro corta el ciclo, no devuelve un código', () => {
  prueba('una barbería con el plazo en cero tira, y no deriva', async () => {
    // Una derivación que nace vencida no deriva nada: el cliente pide un humano
    // y el agente le sigue contestando. Que tire deja ERROR_INTERNO en
    // `EventoAgente` (RNF-6) y el aviso de RNF-2, que es lo que se mira.
    await expect(
      derivar({ barberiaId: ids.rota, conversacionId: ids.conversacionRota }),
    ).rejects.toThrow(/mayor que cero/);

    expect((await leerConversacion(ids.conversacionRota)).derivadaHasta).toBeNull();
  });

  prueba('una conversación que no existe tira', async () => {
    await expect(
      derivar({ conversacionId: '00000000-0000-0000-0000-000000000000' }),
    ).rejects.toThrow();
  });

  prueba('una barbería que no existe tira', async () => {
    await expect(derivar({ barberiaId: '00000000-0000-0000-0000-000000000000' })).rejects.toThrow();
  });
});
