import 'dotenv/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancelarTurnoDelCliente,
  type BaseDeCancelacion,
} from '../../../src/agent/executors/cancelar-turno';
import type { PuertosDelEspejo } from '../../../src/agent/executors/espejo';
import { crearTurno } from '../../../src/domain/booking';
import { aUtc } from '../../../src/domain/time';

/**
 * `cancelar_turno` (T38): el aviso primero, la cancelación después.
 *
 * Son **dos llamadas y no una**, y eso es lo primero que se prueba: con
 * `confirmado: false` el turno tiene que quedar intacto —estado, bloques, todo—
 * y lo único que vuelve es cuánto costaría. RF-5.1 pide esa confirmación aunque
 * no haya cargo, así que el paso existe siempre.
 *
 * La cancelación de fondo es `cancelarTurno` del dominio (T17), probada ahí con
 * 17 mutantes. Lo que se prueba acá es lo que agrega el ejecutor: que el aviso
 * no escriba, que el monto que se avisa sea el mismo que después se cobra —la
 * regla es la misma función pura en los dos lados—, y la decisión del builder
 * para el caso en que el cargo **cambia entre el aviso y el sí**: se cancela
 * igual y se informa el monto real.
 *
 * Reloj fijo: **martes 2026-10-20, 08:00 en Funes.** El turno de las 14:00 está
 * a 6 horas (sin cargo) y el de las 11:00 a 3 (con cargo).
 */

const prisma = new PrismaClient();
let hayBase = false;

const PREFIJO = 'test-cancelar-';
const marca = `${PREFIJO}${Date.now()}`;

const FUNES = 'America/Argentina/Cordoba';
const AHORA = new Date('2026-10-20T11:00:00.000Z'); // martes 08:00 en Funes
const MARTES = '2026-10-20';
const MINUTO_MS = 60 * 1000;

const PRECIO_CORTE = 17000;
const PRECIO_TINTURA = 25000;

const ids = {
  barberia: '',
  cliente: '',
  otroCliente: '',
  corte: '',
  tintura: '',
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

  // Otra política: 24 horas para cancelar sin cargo y 30 %. Es lo que distingue
  // "salió de la barbería del turno" de "quedó escrito en el código" (RNF-3).
  ids.otra = (
    await prisma.barberia.create({
      data: {
        nombre: 'La exigente',
        telefono: `${marca}-otra`,
        whatsappPhoneNumberId: `${marca}-otra`,
        telefonoAdmin: `${marca}-admin-otra`,
        direccion: 'Otra calle 1',
        zonaHoraria: FUNES,
        horasCancelacionSinCargo: 24,
        pctPenalidadCancelacion: 30,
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

  const servicio = (barberiaId: string, nombre: string, precio: number, bloques: number) =>
    prisma.servicio.create({
      data: {
        barberiaId,
        nombre,
        nombreCorto: nombre.slice(0, 24),
        categoria: 'Cortes de pelo',
        precio,
        duracionMin: bloques * 40,
        bloques,
      },
    });

  ids.corte = (await servicio(ids.barberia, 'Corte de pelo', PRECIO_CORTE, 1)).id;
  ids.tintura = (await servicio(ids.barberia, 'Tintura', PRECIO_TINTURA, 2)).id;
  ids.corteDeLaOtra = (await servicio(ids.otra, 'Corte de la otra', PRECIO_CORTE, 1)).id;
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

/**
 * Un turno como lo deja `confirmar_turno`: por el dominio, así los
 * `BloqueOcupado` existen de verdad y se puede ver si la cancelación los
 * libera.
 */
async function agendar(
  sobre: {
    clienteId?: string;
    barberiaId?: string;
    servicioId?: string;
    inicio?: Date;
    bloques?: number;
    precio?: number;
  } = {},
) {
  const servicioId = sobre.servicioId ?? ids.corte;

  // El precio sale del servicio que se está agendando, como hace
  // `confirmar_turno`. Escribir `PRECIO_CORTE` por omisión haría que un turno
  // de tintura quede guardado con el precio del corte, y entonces el test de
  // "el monto sale del precio de ese turno" pasaría por el motivo equivocado.
  const precio =
    sobre.precio ??
    (await prisma.servicio.findUniqueOrThrow({ where: { id: servicioId } })).precio.toNumber();

  const creado = await crearTurno(prisma, {
    barberiaId: sobre.barberiaId ?? ids.barberia,
    clienteId: sobre.clienteId ?? ids.cliente,
    servicioId,
    inicio: sobre.inicio ?? enFunes(MARTES, '14:00'),
    duracionMin: 40,
    bloques: sobre.bloques ?? 1,
    bloqueMinutos: 40,
    precio,
  });

  if (!creado.ok) throw new Error('el fixture no pudo agendar');

  return creado.turno;
}

/**
 * El espejo del calendario (C19), que anota lo que le pidieron encolar.
 *
 * Es un doble: qué hace el job `borrar` lo prueba `escribir.test.ts`. Lo que se
 * verifica acá es **cuándo** se encola, que es la mitad que vive en el ejecutor.
 */
function espejoQueAnota(opciones: { alEncolar?: () => Promise<void> } = {}) {
  const encolados: string[] = [];
  const puertos: PuertosDelEspejo = {
    encolarCreacion: async () => undefined,
    encolarActualizacion: async () => undefined,
    encolarBorrado: async (turnoId) => {
      encolados.push(turnoId);
      if (opciones.alEncolar !== undefined) await opciones.alEncolar();
    },
  };

  return { puertos, encolados };
}

async function cancelar(
  confirmado: boolean,
  sobre: Record<string, unknown> = {},
  puertos: PuertosDelEspejo = espejoQueAnota().puertos,
) {
  return cancelarTurnoDelCliente(
    prisma,
    { barberiaId: ids.barberia, clienteId: ids.cliente, ahora: AHORA, ...sobre },
    { confirmado },
    puertos,
  );
}

async function estadoDe(turnoId: string) {
  return prisma.turno.findUniqueOrThrow({
    where: { id: turnoId },
    select: { estado: true, penalidadAplicada: true, montoPenalidad: true, canceladoEn: true },
  });
}

async function bloquesEnPie() {
  return prisma.bloqueOcupado.count({ where: { barberiaId: ids.barberia } });
}

describe('el aviso: con `confirmado: false` no se cancela nada (RF-5.1)', () => {
  prueba('el turno queda intacto, con sus bloques puestos', async () => {
    // Es el corazón de los dos pasos: preguntar cuánto sale no puede costar el
    // turno. Si esto se rompe, el cliente que pregunta "¿me cobran?" se queda
    // sin turno por preguntar.
    const turno = await agendar();
    expect(await bloquesEnPie()).toBe(1);

    await cancelar(false);

    expect((await estadoDe(turno.id)).estado).toBe('confirmado');
    expect(await bloquesEnPie()).toBe(1);
  });

  prueba('con tiempo de sobra, avisa que no hay cargo', async () => {
    await agendar({ inicio: enFunes(MARTES, '14:00') }); // a 6 horas

    const salida = await cancelar(false);

    if (salida.resultado !== 'AVISO_DE_CANCELACION') throw new Error('se esperaba el aviso');
    expect(salida.penalidad.hayPenalidad).toBe(false);
    expect(salida.turno.hora).toBe('14:00');
  });

  prueba('cerca del turno, avisa el monto y el porcentaje (RF-5.2)', async () => {
    await agendar({ inicio: enFunes(MARTES, '11:00') }); // a 3 horas

    const salida = await cancelar(false);

    if (salida.resultado !== 'AVISO_DE_CANCELACION') throw new Error('se esperaba el aviso');
    expect(salida.penalidad.hayPenalidad).toBe(true);
    expect(salida.penalidad.porcentaje).toBe(50);
    expect(salida.penalidad.monto).toBe(PRECIO_CORTE * 0.5);
  });

  prueba('el aviso usa el precio del turno aunque el servicio ya valga otra cosa', async () => {
    // El aviso es lo único que el cliente lee antes de decidir, así que el
    // monto tiene que salir de lo que él aceptó y no del precio de hoy. El
    // dominio lo prueba del lado de la escritura; esto es del lado del aviso.
    await agendar({ inicio: enFunes(MARTES, '11:00'), precio: PRECIO_CORTE });
    await prisma.servicio.update({
      where: { id: ids.corte },
      data: { precio: PRECIO_CORTE * 2 },
    });

    try {
      const salida = await cancelar(false);

      if (salida.resultado !== 'AVISO_DE_CANCELACION') throw new Error('se esperaba el aviso');
      expect(salida.penalidad.monto).toBe(PRECIO_CORTE * 0.5);
    } finally {
      // El servicio se crea una vez para todo el archivo: queda como estaba.
      await prisma.servicio.update({ where: { id: ids.corte }, data: { precio: PRECIO_CORTE } });
    }
  });

  prueba('el borde: a las 4 horas justas todavía no hay cargo', async () => {
    // RF-5.1 dice "igual o mayor": el que llega justo no paga.
    await agendar({ inicio: enFunes(MARTES, '12:00') });

    const salida = await cancelar(false);

    if (salida.resultado !== 'AVISO_DE_CANCELACION') throw new Error('se esperaba el aviso');
    expect(salida.penalidad.hayPenalidad).toBe(false);
  });

  prueba('y un minuto más tarde sí', async () => {
    await agendar({ inicio: enFunes(MARTES, '12:00') });

    const salida = await cancelar(false, { ahora: new Date(AHORA.getTime() + MINUTO_MS) });

    if (salida.resultado !== 'AVISO_DE_CANCELACION') throw new Error('se esperaba el aviso');
    expect(salida.penalidad.hayPenalidad).toBe(true);
  });

  prueba('el monto sale del precio del servicio de ese turno', async () => {
    // Con un precio fijo en el código, este test y el de arriba no podrían dar
    // los dos.
    await agendar({ servicioId: ids.tintura, inicio: enFunes(MARTES, '11:00'), bloques: 2 });

    const salida = await cancelar(false);

    if (salida.resultado !== 'AVISO_DE_CANCELACION') throw new Error('se esperaba el aviso');
    expect(salida.penalidad.monto).toBe(PRECIO_TINTURA * 0.5);
    expect(salida.turno.servicio.nombre).toBe('Tintura');
  });

  prueba('y la política, de la barbería del turno (RNF-3)', async () => {
    // 24 horas y 30 %: un turno a 6 horas, que acá no tenía cargo, allá sí.
    await agendar({
      barberiaId: ids.otra,
      clienteId: ids.clienteDeLaOtra,
      servicioId: ids.corteDeLaOtra,
      inicio: enFunes(MARTES, '14:00'),
    });

    const salida = await cancelar(false, {
      barberiaId: ids.otra,
      clienteId: ids.clienteDeLaOtra,
    });

    if (salida.resultado !== 'AVISO_DE_CANCELACION') throw new Error('se esperaba el aviso');
    expect(salida.penalidad.hayPenalidad).toBe(true);
    expect(salida.penalidad.porcentaje).toBe(30);
    expect(salida.penalidad.monto).toBe(PRECIO_CORTE * 0.3);
  });

  prueba('sin ningún turno por delante, lo dice', async () => {
    const salida = await cancelar(false);

    expect(salida.resultado).toBe('SIN_TURNO');
  });
});

describe('la cancelación: con `confirmado: true` (RF-5.1, RF-5.3)', () => {
  prueba('cancela, libera los bloques y deja el turno como historia', async () => {
    const turno = await agendar({ servicioId: ids.tintura, bloques: 2 });
    expect(await bloquesEnPie()).toBe(2);

    const salida = await cancelar(true);

    expect(salida.resultado).toBe('CANCELADO');
    // El turno no se borra: queda para la historia, sin bloques.
    expect((await estadoDe(turno.id)).estado).toBe('cancelado');
    expect(await bloquesEnPie()).toBe(0);
  });

  prueba('a tiempo no deja deuda: el monto queda en null y no en 0', async () => {
    const turno = await agendar({ inicio: enFunes(MARTES, '14:00') });

    const salida = await cancelar(true);

    if (salida.resultado !== 'CANCELADO') throw new Error('se esperaba CANCELADO');
    expect(salida.penalidad.hayPenalidad).toBe(false);

    const guardado = await estadoDe(turno.id);
    expect(guardado.penalidadAplicada).toBe(false);
    expect(guardado.montoPenalidad).toBeNull();
  });

  prueba('tarde queda marcada con el monto, sin que el barbero haga nada (RF-5.3)', async () => {
    const turno = await agendar({ inicio: enFunes(MARTES, '11:00') });

    const salida = await cancelar(true);

    if (salida.resultado !== 'CANCELADO') throw new Error('se esperaba CANCELADO');
    expect(salida.penalidad.monto).toBe(PRECIO_CORTE * 0.5);

    const guardado = await estadoDe(turno.id);
    expect(guardado.penalidadAplicada).toBe(true);
    expect(guardado.montoPenalidad?.toNumber()).toBe(PRECIO_CORTE * 0.5);
    expect(guardado.canceladoEn?.toISOString()).toBe(AHORA.toISOString());
  });

  prueba('sin turno no cancela nada', async () => {
    const salida = await cancelar(true);

    expect(salida.resultado).toBe('SIN_TURNO');
  });

  prueba('y no cancela el turno de otro cliente', async () => {
    const ajeno = await agendar({ clienteId: ids.otroCliente });

    const salida = await cancelar(true);

    expect(salida.resultado).toBe('SIN_TURNO');
    expect((await estadoDe(ajeno.id)).estado).toBe('confirmado');
    expect(await bloquesEnPie()).toBe(1);
  });

  prueba('si el cargo cambió entre el aviso y el sí, cancela igual y dice el real', async () => {
    // Decisión del builder (2026-10-26). El turno está a 4 horas justas cuando
    // pregunta —sin cargo— y el sí llega un minuto después, ya dentro de las 4.
    // Se cancela y el monto que vuelve es el que de verdad quedó aplicado, no
    // el que se había avisado: lo que no puede pasar es que la respuesta diga
    // una cosa y la base guarde otra.
    const turno = await agendar({ inicio: enFunes(MARTES, '12:00') });

    const aviso = await cancelar(false);
    if (aviso.resultado !== 'AVISO_DE_CANCELACION') throw new Error('se esperaba el aviso');
    expect(aviso.penalidad.hayPenalidad).toBe(false);

    const salida = await cancelar(true, { ahora: new Date(AHORA.getTime() + MINUTO_MS) });

    if (salida.resultado !== 'CANCELADO') throw new Error('se esperaba CANCELADO');
    expect(salida.penalidad.hayPenalidad).toBe(true);
    expect(salida.penalidad.monto).toBe(PRECIO_CORTE * 0.5);
    expect((await estadoDe(turno.id)).montoPenalidad?.toNumber()).toBe(PRECIO_CORTE * 0.5);
  });

  prueba('encola el borrado del evento del turno que canceló (RF-2.4)', async () => {
    const turno = await agendar();
    const espejo = espejoQueAnota();

    const salida = await cancelar(true, {}, espejo.puertos);

    expect(salida.resultado).toBe('CANCELADO');
    expect(espejo.encolados).toEqual([turno.id]);
  });

  prueba('el aviso no encola nada: todavía no se canceló', async () => {
    await agendar();
    const espejo = espejoQueAnota();

    const salida = await cancelar(false, {}, espejo.puertos);

    expect(salida.resultado).toBe('AVISO_DE_CANCELACION');
    expect(espejo.encolados).toEqual([]);
  });

  prueba('sin turno tampoco', async () => {
    const espejo = espejoQueAnota();

    await cancelar(true, {}, espejo.puertos);

    expect(espejo.encolados).toEqual([]);
  });

  prueba('si el encolado falla, el turno sigue cancelado y la salida no cambia', async () => {
    // D10, igual que en C17 y C18: el turno **ya está cancelado en la base**, y
    // contestarle "no se pudo" a un cliente que ya perdió su turno es el peor de
    // los dos errores. Lo que se pierde es el evento en la pantalla del barbero.
    const turno = await agendar();
    const espejo = espejoQueAnota({
      alEncolar: async () => {
        throw new Error('Redis no contesta');
      },
    });
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});

    const salida = await cancelar(true, {}, espejo.puertos);

    expect(salida.resultado).toBe('CANCELADO');
    expect((await estadoDe(turno.id)).estado).toBe('cancelado');
    expect(String(registro.mock.calls[0]?.[0])).toContain(turno.id);
    registro.mockRestore();
  });
});

describe('la carrera contra el reloj', () => {
  /**
   * La misma base, pero con un turno futuro que ya no es futuro.
   *
   * `turnoFuturoActivo` filtra por `inicio >= ahora`, así que por el camino
   * normal un turno pasado sale como `SIN_TURNO` antes de llegar al dominio.
   * La rama `TURNO_YA_PASO` existe para la carrera: lo leyó cuando todavía
   * faltaba y para cuando la transacción corre, ya empezó. Se arma porque el
   * ejecutor pide un `Pick` de Prisma y no el cliente entero.
   */
  function conUnTurnoQueYaEmpezo(inicio: Date, id: string): BaseDeCancelacion {
    const turno: PrismaClient['turno'] = {
      ...prisma.turno,
      findFirst: (() =>
        Promise.resolve({
          id,
          inicio,
          fin: new Date(inicio.getTime() + 40 * MINUTO_MS),
          nombreTercero: null,
          // El precio vive en el turno, no en el servicio: es la forma que
          // devuelve el `select` de `turnoFuturoActivo`.
          precio: new Prisma.Decimal(PRECIO_CORTE),
          servicio: {
            id: ids.corte,
            nombre: 'Corte de pelo',
            duracionMin: 40,
          },
          // Doble vuelta por el tipo de Prisma: `findFirst` no devuelve una
          // promesa pelada sino su propio cliente, con los métodos para
          // encadenar relaciones. Lo único que se usa acá es el `await`.
        })) as unknown as PrismaClient['turno']['findFirst'],
    };

    return {
      barberia: prisma.barberia,
      turno,
      // Ligado al cliente: `$transaction` usa su `this` para llegar al motor.
      $transaction: prisma.$transaction.bind(prisma),
    };
  }

  prueba('un turno que arrancó mientras se decidía no se cancela', async () => {
    const inicio = enFunes(MARTES, '07:00');
    const turno = await agendar({ inicio });

    const espejo = espejoQueAnota();

    const salida = await cancelarTurnoDelCliente(
      conUnTurnoQueYaEmpezo(inicio, turno.id),
      { barberiaId: ids.barberia, clienteId: ids.cliente, ahora: AHORA },
      { confirmado: true },
      espejo.puertos,
    );

    expect(salida.resultado).toBe('TURNO_YA_PASO');
    expect((await estadoDe(turno.id)).estado).toBe('confirmado');
    // Nada se canceló, así que no hay ningún evento que sacar del calendario.
    expect(espejo.encolados).toEqual([]);
  });
});
