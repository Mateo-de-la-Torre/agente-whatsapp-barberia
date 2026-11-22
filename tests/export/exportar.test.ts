import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cerrarTurnosVencidos } from '../../src/domain/booking';
import { SEPARADOR } from '../../src/export/csv';
import { ARCHIVO_CLIENTES, ARCHIVO_TURNOS, exportarBarberia } from '../../src/export/exportar';

/**
 * El volcado de los datos de una barbería (RNF-7, principio 6).
 *
 * Va contra Postgres porque lo que más importa acá es un **filtro de consulta**:
 * exportarle a un barbero los clientes del vecino sería la peor falla posible de
 * esta tarea, y con dobles no se prueba. Por eso hay dos barberías cargadas, en
 * zonas distintas, cada una con su cliente y su turno.
 *
 * Reloj de los datos: **martes 2026-10-20, 17:00 en Funes** —20:00 UTC—, que es
 * lo que hace visible si la hora salió en la zona de la barbería o en UTC.
 */
const prisma = new PrismaClient();
let hayBase = false;

const PREFIJO = 'test-export-';
const marca = `${PREFIJO}${Date.now()}`;

const FUNES = 'America/Argentina/Cordoba';
const MADRID = 'Europe/Madrid';
/** Martes 17:00 en Funes, 22:00 en Madrid. */
const INICIO = new Date('2026-10-20T20:00:00.000Z');

const ids = {
  barberia: '',
  otra: '',
  cliente: '',
  sinTurnos: '',
  clienteDeLaOtra: '',
  corte: '',
  corteDeLaOtra: '',
};

async function borrarBarberias(barberias: string[]) {
  if (barberias.length === 0) return;
  const where = { barberiaId: { in: barberias } };
  await prisma.bloqueOcupado.deleteMany({ where });
  await prisma.turno.deleteMany({ where });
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
    return; // Sin base: cada test se saltea solo.
  }

  const viejas = await prisma.barberia.findMany({
    where: { telefono: { startsWith: PREFIJO } },
    select: { id: true },
  });
  await borrarBarberias(viejas.map((barberia) => barberia.id));

  const barberia = (nombre: string, zonaHoraria: string) =>
    prisma.barberia.create({
      data: {
        nombre,
        telefono: `${marca}-${nombre}`,
        whatsappPhoneNumberId: `${marca}-${nombre}`,
        telefonoAdmin: `${marca}-admin-${nombre}`,
        direccion: 'Funes',
        zonaHoraria,
      },
    });

  ids.barberia = (await barberia('propia', FUNES)).id;
  ids.otra = (await barberia('vecina', MADRID)).id;

  const cliente = (barberiaId: string, telefono: string, nombre: string | null) =>
    prisma.cliente.create({ data: { barberiaId, telefono: `${marca}-${telefono}`, nombre } });

  ids.cliente = (await cliente(ids.barberia, 'c1', 'Mateo')).id;
  // Sin nombre y sin turnos: es el cliente que un único archivo con el join
  // adentro haría desaparecer, y sus datos son del barbero igual (RF-1.2).
  ids.sinTurnos = (await cliente(ids.barberia, 'c2', null)).id;
  ids.clienteDeLaOtra = (await cliente(ids.otra, 'c3', 'Vecino')).id;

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
  ids.corteDeLaOtra = (await servicio(ids.otra, 'Corte de la vecina', 25000)).id;
}, 30000);

beforeEach(async () => {
  if (!hayBase) return;
  const where = { barberiaId: { in: [ids.barberia, ids.otra] } };
  await prisma.bloqueOcupado.deleteMany({ where });
  await prisma.turno.deleteMany({ where });
});

afterAll(async () => {
  if (hayBase) await borrarBarberias([ids.barberia, ids.otra]);
  await prisma.$disconnect();
});

function prueba(nombre: string, fn: () => Promise<void>, timeout?: number) {
  it(
    nombre,
    async (ctx) => {
      if (!hayBase) ctx.skip('no hay Postgres: levantalo con `docker compose up -d`');
      await fn();
    },
    timeout,
  );
}

interface TurnoDelTest {
  barberiaId?: string;
  clienteId?: string;
  servicioId?: string;
  inicio?: Date;
  fin?: Date;
  precio?: number;
  estado?: 'confirmado' | 'cancelado' | 'completado' | 'no_asistido';
  nombreTercero?: string;
  canceladoEn?: Date;
  penalidadAplicada?: boolean;
  montoPenalidad?: number;
  googleEventId?: string;
  recordatorioJobId?: string;
}

function turno(sobre: TurnoDelTest = {}) {
  const inicio = sobre.inicio ?? INICIO;

  return prisma.turno.create({
    data: {
      barberiaId: ids.barberia,
      clienteId: ids.cliente,
      servicioId: ids.corte,
      precio: 17000,
      ...sobre,
      inicio,
      fin: sobre.fin ?? new Date(inicio.getTime() + 40 * 60 * 1000),
    },
  });
}

/** Los dos archivos de la barbería propia, por nombre. */
async function exportar(barberiaId = ids.barberia, zonaHoraria = FUNES) {
  const archivos = await exportarBarberia(prisma, { barberiaId, zonaHoraria });
  const buscar = (nombre: string) => {
    const archivo = archivos.find((candidato) => candidato.nombre === nombre);
    if (archivo === undefined) throw new Error(`no salió el archivo ${nombre}`);
    return archivo;
  };

  return { archivos, clientes: buscar(ARCHIVO_CLIENTES), turnos: buscar(ARCHIVO_TURNOS) };
}

describe('exportar.ts', () => {
  prueba('son dos archivos, clientes y turnos', async () => {
    const { archivos } = await exportar();

    expect(archivos.map((archivo) => archivo.nombre)).toEqual([ARCHIVO_CLIENTES, ARCHIVO_TURNOS]);
  });

  prueba('los clientes van con nombre y teléfono (RNF-7)', async () => {
    const { clientes } = await exportar();

    expect(clientes.contenido).toContain('Mateo');
    expect(clientes.contenido).toContain(`${marca}-c1`);
    expect(clientes.filas).toBe(2);
  });

  prueba('un cliente que se llama `=1+1` no se abre como fórmula', async () => {
    // El nombre lo escribe el cliente (RF-1.2), así que la defensa de `csv.ts`
    // tiene que estar enganchada justo en esa columna y no en otra. Es el
    // único lugar donde se puede ver que el pegamento usa la función correcta.
    await prisma.cliente.update({ where: { id: ids.cliente }, data: { nombre: '=1+1' } });
    await turno();

    const { clientes, turnos } = await exportar();

    // En los **dos** archivos: el nombre del cliente viaja en los dos, y la
    // defensa tiene que estar enganchada en las dos columnas.
    expect(clientes.contenido).toContain("'=1+1");
    expect(turnos.contenido).toContain("'=1+1");

    await prisma.cliente.update({ where: { id: ids.cliente }, data: { nombre: 'Mateo' } });
  });

  prueba('el cliente sin turnos también se exporta', async () => {
    const { clientes } = await exportar();

    expect(clientes.contenido).toContain(`${marca}-c2`);
  });

  prueba('no se filtra ni una fila de la barbería vecina (principio 6)', async () => {
    await turno();
    await turno({
      barberiaId: ids.otra,
      clienteId: ids.clienteDeLaOtra,
      servicioId: ids.corteDeLaOtra,
      precio: 25000,
    });

    const { clientes, turnos } = await exportar();

    expect(clientes.contenido).not.toContain('Vecino');
    expect(clientes.contenido).not.toContain(`${marca}-c3`);
    expect(turnos.contenido).not.toContain('Corte de la vecina');
    expect(turnos.contenido).not.toContain('25000');
    expect(turnos.filas).toBe(1);
  });

  prueba('cada barbería exporta lo suyo, con su propia zona', async () => {
    // El mismo instante en las dos: 17:00 en Funes es 22:00 en Madrid. Si la
    // hora saliera en UTC, las dos dirían 20:00 y este test no lo notaría.
    await turno();
    await turno({
      barberiaId: ids.otra,
      clienteId: ids.clienteDeLaOtra,
      servicioId: ids.corteDeLaOtra,
      precio: 25000,
    });

    const propia = await exportar();
    const vecina = await exportar(ids.otra, MADRID);

    expect(propia.turnos.contenido).toContain('17:00');
    expect(vecina.turnos.contenido).toContain('22:00');
    expect(propia.turnos.contenido).not.toContain('20:00');
  });

  prueba('el turno lleva la fecha, el servicio, el cliente y el precio congelado', async () => {
    // El precio del turno y no el del servicio: es el que el cliente aceptó, y
    // es lo que hace que un aumento de precios no reescriba el pasado.
    await prisma.servicio.update({ where: { id: ids.corte }, data: { precio: 20000 } });
    await turno({ precio: 17000 });

    const { turnos } = await exportar();

    expect(turnos.contenido).toContain('2026-10-20');
    expect(turnos.contenido).toContain('Corte de pelo');
    expect(turnos.contenido).toContain('Mateo');
    expect(turnos.contenido).toContain('17000,00');
    expect(turnos.contenido).not.toContain('20000');

    await prisma.servicio.update({ where: { id: ids.corte }, data: { precio: 17000 } });
  });

  prueba('el turno para un tercero dice para quién es (RF-3.7)', async () => {
    await turno({ nombreTercero: 'Joaquín' });

    const { turnos } = await exportar();

    expect(turnos.contenido).toContain('Joaquín');
  });

  prueba('el cancelado lleva su estado, cuándo y la penalidad', async () => {
    await turno({
      estado: 'cancelado',
      canceladoEn: new Date('2026-10-20T19:00:00.000Z'),
      penalidadAplicada: true,
      montoPenalidad: 8500,
    });

    const { turnos } = await exportar();

    expect(turnos.contenido).toContain('cancelado');
    expect(turnos.contenido).toContain('2026-10-20 16:00');
    expect(turnos.contenido).toContain('8500,00');
  });

  prueba('los turnos salen ordenados por fecha', async () => {
    const despues = new Date(INICIO.getTime() + 24 * 60 * 60 * 1000);
    await turno({ inicio: despues, fin: new Date(despues.getTime() + 40 * 60 * 1000) });
    await turno();

    const { turnos } = await exportar();

    expect(turnos.contenido.indexOf('2026-10-20')).toBeLessThan(
      turnos.contenido.indexOf('2026-10-21'),
    );
  });

  prueba('no lleva los uuid ni las columnas de las otras specs', async () => {
    // Los ids no significan nada para quien se lleva los datos, y
    // `googleEventId` y los de recordatorios son de las specs 003 y 006.
    await turno({ googleEventId: 'evt-123', recordatorioJobId: 'job-123' });

    const { clientes, turnos } = await exportar();

    expect(turnos.contenido).not.toContain(ids.cliente);
    expect(turnos.contenido).not.toContain(ids.corte);
    expect(turnos.contenido).not.toContain('evt-123');
    expect(turnos.contenido).not.toContain('job-123');
    expect(clientes.contenido).not.toContain(ids.cliente);
  });

  prueba('una barbería sin nada exporta los dos archivos vacíos, no un error', async () => {
    const vacia = await exportar(ids.otra, MADRID);

    expect(vacia.turnos.filas).toBe(0);
    expect(vacia.turnos.contenido).toContain('fecha');
    expect(vacia.clientes.filas).toBe(1);
  });

  describe('el turno vencido no se exporta como confirmado (T52q)', () => {
    /**
     * `exportarBarberia` sigue siendo de **solo lectura**: el barrido lo corre
     * `cli.ts` justo antes, y lo que se prueba acá es esa composición, que es
     * la que el barbero recibe. La línea del `cli.ts` no tiene test propio
     * —ese archivo es cableado y no tiene ninguno—, así que esto es lo más
     * cerca que se llega sin inventarle un test a un punto de entrada.
     */
    const DESPUES = new Date(INICIO.getTime() + 2 * 60 * 60 * 1000);

    /**
     * La columna `estado` de cada fila de turnos, sin el encabezado. El índice
     * sale del encabezado del propio archivo y no de una constante: si alguien
     * mete una columna en el medio, esto sigue leyendo la que dice `estado`.
     */
    function estadosDelCsv(contenido: string): string[] {
      const filas = contenido.trim().split('\r\n');
      const columna = (filas[0] ?? '').split(SEPARADOR).indexOf('estado');
      if (columna === -1) throw new Error('el CSV de turnos no tiene columna `estado`');

      return filas.slice(1).map((fila) => fila.split(SEPARADOR)[columna] ?? '');
    }

    prueba('el que ya terminó sale completado y el que viene, confirmado', async () => {
      await turno();
      await turno({ inicio: new Date(DESPUES.getTime() + 24 * 60 * 60 * 1000) });

      await cerrarTurnosVencidos(prisma, { barberiaId: ids.barberia, ahora: DESPUES });
      const { turnos } = await exportar();

      expect(estadosDelCsv(turnos.contenido)).toEqual(['completado', 'confirmado']);
    });

    prueba('el barrido de una barbería no toca los turnos de la otra', async () => {
      // El filtro por barbería es la razón de ser de este archivo, y acá hay una
      // escritura: un barrido sin `barberiaId` le cambiaría los datos al vecino.
      await turno();
      await turno({
        barberiaId: ids.otra,
        clienteId: ids.clienteDeLaOtra,
        servicioId: ids.corteDeLaOtra,
      });

      await cerrarTurnosVencidos(prisma, { barberiaId: ids.barberia, ahora: DESPUES });

      const propia = await exportar();
      const vecina = await exportar(ids.otra, MADRID);

      expect(estadosDelCsv(propia.turnos.contenido)).toEqual(['completado']);
      expect(estadosDelCsv(vecina.turnos.contenido)).toEqual(['confirmado']);
    });
  });
});
