import 'dotenv/config';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * A diferencia de schema.test.ts, que lee el archivo, esto consulta la base de
 * verdad. Un `@@unique` declarado en el schema no sirve de nada si la migración
 * no lo aplicó, y eso solo se ve preguntándole a Postgres.
 *
 * Necesita la base levantada (`docker compose up -d`). Si no la encuentra, los
 * tests se saltean con un aviso en vez de fallar: la mayoría de las tareas no
 * la necesitan y `npm test` tiene que poder correr sin infraestructura.
 */
const prisma = new PrismaClient();
let hayBase = false;

describe('migración aplicada', () => {
  beforeAll(async () => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      hayBase = true;
    } catch {
      // Sin base: cada test se saltea solo.
    }
  });

  afterAll(async () => {
    await prisma.$disconnect().catch(() => undefined);
  });

  /** Igual que `it`, pero se saltea si no hay base en vez de fallar. */
  function pruebaConBase(nombre: string, fn: () => Promise<void>) {
    it(nombre, async (ctx) => {
      if (!hayBase) ctx.skip('no hay base: levantala con `docker compose up -d`');
      await fn();
    });
  }

  pruebaConBase('creó las 10 tablas del schema', async () => {
    const filas = await prisma.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    `;
    const tablas = filas.map((f) => f.table_name);

    for (const tabla of [
      'Barberia',
      'Cliente',
      'Servicio',
      'HorarioServicio',
      'Turno',
      'BloqueOcupado',
      'Conversacion',
      'EventoAgente',
      'TranscripcionConversacion',
      'ColisionCalendario',
    ]) {
      expect(tablas, `falta la tabla ${tabla}`).toContain(tabla);
    }
  });

  pruebaConBase('creó el tipo EstadoTurno con sus cuatro valores', async () => {
    const filas = await prisma.$queryRaw<{ enumlabel: string }[]>`
      SELECT e.enumlabel FROM pg_enum e
      JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'EstadoTurno'
    `;
    expect(filas.map((f) => f.enumlabel).sort()).toEqual([
      'cancelado',
      'completado',
      'confirmado',
      'no_asistido',
    ]);
  });

  // D1: es el índice que hace imposible la doble reserva. Si la migración no lo
  // aplicó, el sistema parece correcto y falla un sábado con dos clientes en la
  // misma silla.
  pruebaConBase('aplicó el índice único que impide la doble reserva', async () => {
    const filas = await prisma.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'BloqueOcupado'
    `;
    expect(filas.map((f) => f.indexdef).join('\n')).toMatch(
      /CREATE UNIQUE INDEX.*barberiaId.*inicio/s,
    );
  });

  pruebaConBase('aplicó el índice del borrado por turno', async () => {
    const filas = await prisma.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'BloqueOcupado'
    `;
    expect(filas.map((f) => f.indexdef).join('\n')).toMatch(/turnoId/);
  });

  pruebaConBase('aplicó los dos índices de Turno', async () => {
    const filas = await prisma.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'Turno'
    `;
    const definiciones = filas.map((f) => f.indexdef).join('\n');
    expect(definiciones).toMatch(/barberiaId.*inicio/s);
    expect(definiciones).toMatch(/clienteId.*estado/s);
  });

  pruebaConBase('aplicó las columnas de calendario de la spec 003', async () => {
    const filas = await prisma.$queryRaw<{ table_name: string; column_name: string }[]>`
      SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name IN ('Barberia', 'Servicio')
    `;
    const columnas = filas.map((f) => `${f.table_name}.${f.column_name}`);

    for (const columna of [
      'Barberia.googleCalendarEscritura',
      'Barberia.googleCalendariosLectura',
      'Barberia.sincronizacionSegundos',
      'Barberia.ventanaSincronizacionDias',
      'Barberia.tiposEventoQueOcupan',
      'Servicio.colorId',
    ]) {
      expect(columnas, `falta la columna ${columna}`).toContain(columna);
    }
  });

  pruebaConBase('aplicó el índice que hace que veinte relecturas sean una sola fila', async () => {
    const filas = await prisma.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'ColisionCalendario'
    `;
    expect(filas.map((f) => f.indexdef).join('\n')).toMatch(
      /CREATE UNIQUE INDEX.*turnoId.*inicio/s,
    );
  });

  pruebaConBase('aplicó el índice de lo que le falta contar a cada barbero', async () => {
    const filas = await prisma.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'ColisionCalendario'
    `;
    expect(filas.map((f) => f.indexdef).join('\n')).toMatch(/barberiaId.*avisadaEn/s);
  });

  pruebaConBase('aplicó la unicidad de la que depende el upsert del seed', async () => {
    const filas = await prisma.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'Servicio'
    `;
    expect(filas.map((f) => f.indexdef).join('\n')).toMatch(
      /CREATE UNIQUE INDEX.*barberiaId.*nombre/s,
    );
  });

  // El cliente generado tiene que conocer los modelos nuevos; si no, el seed no
  // compila. Es la otra mitad del criterio de T8.
  pruebaConBase('el cliente generado conoce los modelos nuevos', async () => {
    expect(prisma).toHaveProperty('horarioServicio');
    expect(prisma).toHaveProperty('bloqueOcupado');
    expect(prisma).toHaveProperty('conversacion');
    expect(prisma).toHaveProperty('eventoAgente');
    expect(prisma).toHaveProperty('transcripcionConversacion');
    expect(prisma).toHaveProperty('colisionCalendario');
  });

  // No se verifica contra la base sino contra el SQL: "la base está vacía" solo
  // era cierto en el instante entre migrar y sembrar, así que como aserción
  // caducaba al correr el seed. Lo que importa es que la migración no traiga
  // datos — eso es trabajo del seed, y mezclarlos haría imposible resetear uno
  // sin el otro.
  it('la migración crea estructura, no datos', () => {
    const dir = join(process.cwd(), 'prisma', 'migrations');
    const sql = readdirSync(dir)
      .filter((d) => d !== 'migration_lock.toml')
      .map((d) => readFileSync(join(dir, d, 'migration.sql'), 'utf8'))
      .join('\n');

    expect(sql).toMatch(/CREATE TABLE/);
    expect(sql).not.toMatch(/\bINSERT\s+INTO\b/i);
  });
});
