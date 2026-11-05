import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { abrirConversacion } from '../../src/conversation/state';
import { contarYDecidir, motivoPorInsistencia } from '../../src/conversation/repreguntas';

/**
 * El único camino automático de derivación (RF-6.2).
 *
 * Lo que se prueba acá es la política: cuántos intercambios sin avanzar se
 * toleran —que es un dato de la barbería y no una constante— y qué sale cuando
 * se llega al tope. Quién llama a esto y qué cuenta como repregunta es del
 * ciclo, y se prueba en `orchestrator.test.ts`.
 *
 * Va contra Postgres de verdad: el incremento es atómico y el tope se lee de la
 * fila de la barbería, así que un Prisma falso probaría el falso.
 */
const prisma = new PrismaClient();
let hayBase = false;

const PREFIJO = 'test-repreguntas-';
const marca = `${PREFIJO}${Date.now()}`;
const ids = { barberia: '', cliente: '' };

/** Un martes de 2027 a las 10:00 de Funes: lejos de cualquier dato real. */
const AHORA = new Date('2027-05-04T13:00:00.000Z');

async function borrarBarberias(barberias: string[]) {
  if (barberias.length === 0) return;
  const where = { barberiaId: { in: barberias } };
  await prisma.conversacion.deleteMany({ where });
  await prisma.cliente.deleteMany({ where });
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
  await borrarBarberias(viejas.map((b) => b.id));

  ids.barberia = (
    await prisma.barberia.create({
      data: {
        nombre: 'repreguntas',
        telefono: `${marca}-negocio`,
        whatsappPhoneNumberId: `${marca}-negocio`,
        telefonoAdmin: `${marca}-admin`,
        direccion: 'Funes',
      },
    })
  ).id;

  ids.cliente = (
    await prisma.cliente.create({
      data: { barberiaId: ids.barberia, telefono: `${marca}-cliente` },
    })
  ).id;
}, 30000);

beforeEach(async () => {
  if (hayBase) await prisma.conversacion.deleteMany({ where: { barberiaId: ids.barberia } });
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (hayBase) await borrarBarberias([ids.barberia]);
  await prisma.$disconnect();
});

function pruebaConBase(nombre: string, fn: () => Promise<void>, timeout?: number) {
  it(
    nombre,
    async (ctx) => {
      if (!hayBase) ctx.skip('no hay Postgres: levantalo con `docker compose up -d`');
      await fn();
    },
    timeout,
  );
}

async function conversacionNueva(): Promise<string> {
  const { id } = await abrirConversacion(
    prisma,
    { barberiaId: ids.barberia, clienteId: ids.cliente },
    { sesionNueva: false, ahora: AHORA },
  );
  return id;
}

const topeEn = (maxRepreguntas: number) =>
  prisma.barberia.update({ where: { id: ids.barberia }, data: { maxRepreguntas } });

const insistir = (conversacionId: string) =>
  contarYDecidir(prisma, { barberiaId: ids.barberia, conversacionId, origen: 'claude' });

async function contador(conversacionId: string): Promise<number> {
  const { repreguntas } = await prisma.conversacion.findUniqueOrThrow({
    where: { id: conversacionId },
    select: { repreguntas: true },
  });
  return repreguntas;
}

describe('repreguntas.ts', () => {
  pruebaConBase('cuenta sin derivar mientras no se llegue al tope', async () => {
    await topeEn(3);
    const id = await conversacionNueva();

    expect(await insistir(id)).toEqual({ repreguntas: 1, derivacion: null });
    expect(await insistir(id)).toEqual({ repreguntas: 2, derivacion: null });

    // Contó las dos en la base: lo que falta para derivar es una más, no
    // empezar de nuevo. El total vuelve porque el ciclo lo necesita para saber
    // si hay racha que reiniciar cuando la conversación sí avanza.
    expect(await contador(id)).toBe(2);
  });

  pruebaConBase('al llegar al tope devuelve la derivación, con su motivo', async () => {
    await topeEn(2);
    const id = await conversacionNueva();

    await insistir(id);
    const { derivacion } = await insistir(id);

    expect(derivacion).toEqual({
      tipo: 'funcion',
      // El literal y no la constante: compararla contra sí misma pasaría con
      // cualquier valor. Que el ejecutor atienda ese nombre lo fija el test de
      // `executors/index.test.ts`.
      funcion: 'derivar_a_humano',
      // El de la decisión que se reemplaza: lo que cambia es el contenido, no
      // quién la esperó.
      origen: 'claude',
      argumentos: { motivo: motivoPorInsistencia(2) },
    });
  });

  pruebaConBase('la derivación no se hace pasar por una decisión del modelo', async () => {
    // `origen` existe para que el promedio de latencia de RNF-1 no mienta: una
    // fila dejada por el maniquí no tiene que poder confundirse con una real.
    await topeEn(1);
    const id = await conversacionNueva();

    const { derivacion } = await contarYDecidir(prisma, {
      barberiaId: ids.barberia,
      conversacionId: id,
      origen: 'falso',
    });

    expect(derivacion?.origen).toBe('falso');
  });

  pruebaConBase('el tope sale de la base, no de una constante', async () => {
    // El mismo contador, dos topes: lo que decide es la fila de la barbería en
    // el momento de mirar. Si el 10 estuviera escrito en `src/`, el primer
    // tramo derivaría y este test no podría distinguirlo.
    await topeEn(10);
    const id = await conversacionNueva();

    expect((await insistir(id)).derivacion).toBeNull();
    expect((await insistir(id)).derivacion).toBeNull();

    await topeEn(2);

    expect((await insistir(id)).derivacion).not.toBeNull();
  });

  pruebaConBase('un tope mal cargado no deriva a nadie, y avisa', async () => {
    // Un `maxRepreguntas` en cero o negativo es configuración mal cargada de esa
    // barbería, y la salida segura es la de adentro: equivocarse derivando le
    // cuesta el turno al cliente y además deja muda a la barbería entera, que es
    // mucho peor que un mensaje de más. Mismo criterio que `esAdministrador`.
    const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await topeEn(0);
    const id = await conversacionNueva();

    expect((await insistir(id)).derivacion).toBeNull();

    // Igual cuenta: el día que la configuración se arregle, el contador no
    // arranca de cero como si no hubiera pasado nada.
    expect(await contador(id)).toBe(1);
    expect(avisos).toHaveBeenCalled();
  });

  it('el motivo dice cuántos mensajes fueron y no pone palabras en la boca del cliente', () => {
    const motivo = motivoPorInsistencia(10);

    expect(motivo).toContain('10');
    // Lo que el cliente escribió va en el aviso, con sus palabras y desde T47.
    // Acá no se interpreta qué quería: justamente no se pudo.
    expect(motivo.length).toBeLessThanOrEqual(300);
  });
});
