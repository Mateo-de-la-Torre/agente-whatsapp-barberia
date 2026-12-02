import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import type { calendar_v3 } from 'googleapis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClienteDeCalendario } from '../../src/calendar/google.client';
import { ErrorDeGoogleCalendar } from '../../src/calendar/google.client';
import { CLAVE_DE_LA_MARCA_PROPIA } from '../../src/calendar/evento';
import { ORIGEN_CALENDARIO, sincronizarCalendario } from '../../src/calendar/sincronizar';
import { crearTurno } from '../../src/domain/booking';
import type { HorarioDeclarado } from '../../src/domain/availability';
import { aLocal, aUtc } from '../../src/domain/time';

/**
 * El ciclo de sincronización completo (RF-3.1, RF-3.5, RF-3.6, RF-3.7, RF-6.4,
 * RF-7.1, D9).
 *
 * Va contra Postgres de verdad y no contra un doble, porque lo que se prueba es
 * el `DELETE` acotado por `origen`, la transacción y el índice único: un Prisma
 * falso probaría el falso. Google, en cambio, **es** un doble: ningún test de la
 * suite habla con la API.
 *
 * Los datos son propios —tres barberías de prueba con prefijo, que se borran al
 * final— y la grilla es la del piloto (`datos-barberia.md`), con el mismo
 * reparto que `availability.test.ts` y `ocupacion-externa.test.ts`: lo que se
 * espera se lee en hora local de Funes, porque un instante en UTC no se puede
 * cotejar contra el documento.
 */
const prisma = new PrismaClient();
let hayBase = false;

const FUNES = 'America/Argentina/Cordoba';
const BLOQUE_MINUTOS = 40;
const DIA_MS = 24 * 60 * 60 * 1000;
const VENTANA_DIAS = 15;

/** Un lunes de 2027 a las 09:00 de Funes: lejos de cualquier dato real. */
const AHORA = new Date('2027-05-03T12:00:00.000Z');
const MARTES = '2027-05-04';
const SABADO = '2027-05-08';
/** Afuera de la ventana de 15 días, a propósito. */
const LEJOS = '2027-06-20';

const CAL_FRESHA = 'fresha@group.calendar.google.com';
const CAL_BARBERO = 'barbero@gmail.com';
const CAL_VECINA = 'vecina@group.calendar.google.com';

const PREFIJO = 'test-sincronizar-';
const marca = `${PREFIJO}${Date.now()}`;
const ids = { barberia: '', vecina: '', sinCalendario: '', cliente: '', corte: '', tintura: '' };

function aMinutos(hora: string): number {
  const [h, m] = hora.split(':');
  return Number(h) * 60 + Number(m);
}

function aHora(minutos: number): string {
  const h = Math.floor(minutos / 60);
  const m = minutos % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function grilla(desde: string, hasta: string): string[] {
  const horas: string[] = [];
  for (let m = aMinutos(desde); m <= aMinutos(hasta); m += BLOQUE_MINUTOS) horas.push(aHora(m));
  return horas;
}

function dias(diasSemana: number[], horas: string[]): HorarioDeclarado[] {
  return diasSemana.flatMap((diaSemana) => horas.map((hora) => ({ diaSemana, hora })));
}

const MAR_MIE_VIE = [2, 3, 5];

/** Corte de pelo: 1 bloque. El sábado va corrido, sin la pausa del mediodía. */
const HORARIOS_CORTE: HorarioDeclarado[] = [
  ...dias(MAR_MIE_VIE, [...grilla('09:20', '12:00'), ...grilla('14:00', '19:20')]),
  ...dias([6], grilla('09:20', '14:40')),
];

/** Global y mechas: 2 bloques, y por eso su grilla de inicios termina antes. */
const HORARIOS_TINTURA: HorarioDeclarado[] = [
  ...dias(MAR_MIE_VIE, [...grilla('09:20', '11:20'), ...grilla('14:00', '18:40')]),
  ...dias([6], grilla('09:20', '14:00')),
];

/** El sábado entero, que es lo que ocupa un evento de día completo. */
const SABADO_COMPLETO = grilla('09:20', '14:40');

let eventos = 0;

function conHora(
  fecha: string,
  desde: string,
  hasta: string,
  sobre: calendar_v3.Schema$Event = {},
): calendar_v3.Schema$Event {
  eventos += 1;
  return {
    id: `evento-${eventos}`,
    start: { dateTime: aUtc(fecha, desde, FUNES).toISOString() },
    end: { dateTime: aUtc(fecha, hasta, FUNES).toISOString() },
    ...sobre,
  };
}

function diaCompleto(
  desde: string,
  hasta: string,
  sobre: calendar_v3.Schema$Event = {},
): calendar_v3.Schema$Event {
  eventos += 1;
  return { id: `dia-${eventos}`, start: { date: desde }, end: { date: hasta }, ...sobre };
}

/** El bloqueo de Fresha tal como se midió el 2026-12-01: 55 minutos a las 13:00. */
function bloqueoDeFresha(fecha: string): calendar_v3.Schema$Event {
  return conHora(fecha, '13:00', '13:55', { summary: 'Blocked time' });
}

interface Llamada {
  calendarId: string;
  desde: Date;
  hasta: Date;
}

interface CalendarioFalso {
  cliente: ClienteDeCalendario;
  llamadas: Llamada[];
}

/**
 * Un `ClienteDeCalendario` guionado por `calendarId`. Un `Error` en vez de una
 * lista es un calendario que falla. Las otras tres operaciones existen para que
 * el test falle si alguien las llama: esta tarea no escribe en Google.
 */
function calendarioFalso(
  guion: Record<string, calendar_v3.Schema$Event[] | Error>,
): CalendarioFalso {
  const llamadas: Llamada[] = [];
  const noDeberia = (que: string) => () => Promise.reject(new Error(`no se llama a ${que}`));

  return {
    llamadas,
    cliente: {
      listarEventos: ({ calendarId, desde, hasta }) => {
        llamadas.push({ calendarId, desde, hasta });
        const guionado = guion[calendarId];
        if (guionado === undefined) return Promise.resolve([]);
        if (guionado instanceof Error) return Promise.reject(guionado);
        return Promise.resolve(guionado);
      },
      crearEvento: vi.fn(noDeberia('crearEvento')),
      actualizarEvento: vi.fn(noDeberia('actualizarEvento')),
      borrarEvento: vi.fn(noDeberia('borrarEvento')),
    },
  };
}

function sincronizar(
  guion: Record<string, calendar_v3.Schema$Event[] | Error>,
  sobre: { barberiaId?: string; ahora?: Date } = {},
) {
  const falso = calendarioFalso(guion);

  return {
    falso,
    corrida: sincronizarCalendario(
      { db: prisma, calendario: falso.cliente },
      { barberiaId: sobre.barberiaId ?? ids.barberia, ahora: sobre.ahora ?? AHORA },
    ),
  };
}

async function correr(
  guion: Record<string, calendar_v3.Schema$Event[] | Error>,
  sobre: { barberiaId?: string; ahora?: Date } = {},
) {
  const { falso, corrida } = sincronizar(guion, sobre);
  const resultado = await corrida;
  return { resultado, llamadas: falso.llamadas };
}

async function filas(barberiaId: string) {
  return prisma.bloqueOcupado.findMany({
    where: { barberiaId },
    orderBy: { inicio: 'asc' },
    select: { id: true, inicio: true, origen: true, turnoId: true },
  });
}

/** Las horas locales de las filas de ocupación externa, en orden. */
async function horasExternas(barberiaId = ids.barberia): Promise<string[]> {
  const puestas = await filas(barberiaId);
  return puestas
    .filter((fila) => fila.origen === ORIGEN_CALENDARIO)
    .map((fila) => aLocal(fila.inicio, FUNES).hora);
}

async function turnoDe(
  hora: string,
  sobre: { servicioId?: string; duracionMin?: number; bloques?: number } = {},
) {
  const creado = await crearTurno(prisma, {
    barberiaId: ids.barberia,
    clienteId: ids.cliente,
    servicioId: sobre.servicioId ?? ids.corte,
    inicio: aUtc(SABADO, hora, FUNES),
    duracionMin: sobre.duracionMin ?? 40,
    bloques: sobre.bloques ?? 1,
    bloqueMinutos: BLOQUE_MINUTOS,
    precio: 10000,
  });

  if (!creado.ok) throw new Error(`el turno de prueba de las ${hora} no se pudo crear`);

  return creado.turno;
}

async function colisionesDe(barberiaId = ids.barberia) {
  return prisma.colisionCalendario.findMany({
    where: { barberiaId },
    orderBy: { inicio: 'asc' },
    select: { id: true, turnoId: true, inicio: true, detectadaEn: true, avisadaEn: true },
  });
}

async function borrarBarberias(barberias: string[]) {
  if (barberias.length === 0) return;
  const where = { barberiaId: { in: barberias } };
  await prisma.colisionCalendario.deleteMany({ where });
  await prisma.bloqueOcupado.deleteMany({ where });
  await prisma.turno.deleteMany({ where });
  await prisma.cliente.deleteMany({ where });
  await prisma.horarioServicio.deleteMany({ where: { servicio: where } });
  await prisma.servicio.deleteMany({ where });
  await prisma.barberia.deleteMany({ where: { id: { in: barberias } } });
}

describe('sincronizarCalendario', () => {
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

    const nueva = (nombre: string, calendarios: string[]) =>
      prisma.barberia.create({
        data: {
          nombre,
          telefono: `${marca}-${nombre}`,
          whatsappPhoneNumberId: `${marca}-${nombre}`,
          telefonoAdmin: `${marca}-admin`,
          direccion: 'Funes',
          zonaHoraria: FUNES,
          bloqueMinutos: BLOQUE_MINUTOS,
          ventanaSincronizacionDias: VENTANA_DIAS,
          googleCalendariosLectura: calendarios,
        },
      });

    ids.barberia = (await nueva('principal', [CAL_FRESHA, CAL_BARBERO])).id;
    ids.vecina = (await nueva('vecina', [CAL_VECINA])).id;
    ids.sinCalendario = (await nueva('sin-calendario', [])).id;

    ids.cliente = (
      await prisma.cliente.create({
        data: { barberiaId: ids.barberia, telefono: `${marca}-cliente`, nombre: 'Mateo' },
      })
    ).id;

    const servicio = (
      barberiaId: string,
      nombre: string,
      duracionMin: number,
      bloques: number,
      horarios: HorarioDeclarado[],
      activo = true,
    ) =>
      prisma.servicio.create({
        data: {
          barberiaId,
          nombre,
          nombreCorto: nombre,
          categoria: 'Cortes de pelo',
          precio: 10000,
          duracionMin,
          bloques,
          activo,
          horarios: { create: horarios },
        },
      });

    ids.corte = (await servicio(ids.barberia, 'Corte', 40, 1, HORARIOS_CORTE)).id;
    ids.tintura = (await servicio(ids.barberia, 'Tintura', 75, 2, HORARIOS_TINTURA)).id;

    await servicio(ids.vecina, 'Corte', 40, 1, HORARIOS_CORTE);
    // Apagado y con un horario que ningún servicio activo declara: es la única
    // forma de ver que un servicio desactivado no cierra sus instantes.
    await servicio(ids.vecina, 'Corte nocturno', 40, 1, dias([6], ['20:00']), false);

    await servicio(ids.sinCalendario, 'Corte', 40, 1, HORARIOS_CORTE);
  });

  beforeEach(async () => {
    if (!hayBase) return;
    const where = { barberiaId: { in: [ids.barberia, ids.vecina, ids.sinCalendario] } };
    await prisma.colisionCalendario.deleteMany({ where });
    await prisma.bloqueOcupado.deleteMany({ where });
    await prisma.turno.deleteMany({ where });
  });

  afterAll(async () => {
    if (hayBase) {
      await borrarBarberias(
        [ids.barberia, ids.vecina, ids.sinCalendario].filter((id) => id !== ''),
      );
    }
    await prisma.$disconnect().catch(() => undefined);
  });

  function pruebaConBase(nombre: string, fn: () => Promise<void>) {
    it(nombre, async (ctx) => {
      if (!hayBase) ctx.skip('no hay base: levantala con `docker compose up -d`');
      await fn();
    });
  }

  pruebaConBase(
    'un evento externo deja una fila por cada bloque que toca (RF-3.1, RF-3.2)',
    async () => {
      await correr({ [CAL_FRESHA]: [bloqueoDeFresha(SABADO)] });

      expect(await horasExternas()).toEqual(['12:40', '13:20']);
    },
  );

  pruebaConBase('las filas que escribe son ocupación externa y de nadie más', async () => {
    await correr({ [CAL_FRESHA]: [bloqueoDeFresha(SABADO)] });

    const puestas = await filas(ids.barberia);
    expect(puestas).toHaveLength(2);
    for (const fila of puestas) {
      expect(fila.origen).toBe(ORIGEN_CALENDARIO);
      expect(fila.turnoId).toBeNull();
    }
  });

  pruebaConBase('el mismo bloqueo un martes no deja ninguna fila: cae en la pausa', async () => {
    await correr({ [CAL_FRESHA]: [bloqueoDeFresha(MARTES)] });

    expect(await horasExternas()).toEqual([]);
  });

  pruebaConBase('un día completo cierra todos los bloques de ese día (RF-3.3)', async () => {
    await correr({ [CAL_BARBERO]: [diaCompleto(SABADO, '2027-05-09')] });

    expect(await horasExternas()).toEqual(SABADO_COMPLETO);
  });

  pruebaConBase('el cumpleaños de día completo no cierra nada (RF-3.9)', async () => {
    await correr({
      [CAL_BARBERO]: [diaCompleto(SABADO, '2027-05-09', { eventType: 'birthday' })],
    });

    expect(await horasExternas()).toEqual([]);
  });

  pruebaConBase('un evento propio no se cuenta como ocupación externa (RF-3.4)', async () => {
    const propio = bloqueoDeFresha(SABADO);
    propio.extendedProperties = { private: { [CLAVE_DE_LA_MARCA_PROPIA]: 'turno-abc' } };

    await correr({ [CAL_FRESHA]: [propio] });

    expect(await horasExternas()).toEqual([]);
  });

  pruebaConBase('se lee cada calendario de lectura, una vez, con la ventana entera', async () => {
    const { llamadas } = await correr({});

    expect(llamadas.map((llamada) => llamada.calendarId)).toEqual([CAL_FRESHA, CAL_BARBERO]);
    for (const llamada of llamadas) {
      expect(llamada.desde).toEqual(AHORA);
      expect(llamada.hasta).toEqual(new Date(AHORA.getTime() + VENTANA_DIAS * DIA_MS));
    }
  });

  pruebaConBase('los eventos de los dos calendarios se cruzan juntos', async () => {
    await correr({
      [CAL_FRESHA]: [bloqueoDeFresha(SABADO)],
      [CAL_BARBERO]: [conHora(SABADO, '10:00', '10:40')],
    });

    expect(await horasExternas()).toEqual(['10:00', '12:40', '13:20']);
  });

  pruebaConBase(
    'un evento que arrancó antes de la ventana y termina adentro ocupa lo que toca',
    async () => {
      // El filtro de Google es asimétrico a propósito: `timeMin` compara contra el
      // **fin**, así que este evento entra. Lo que queda afuera son sus bloques
      // anteriores a `desde`, que ya no se pueden vender.
      const ahora = aUtc(SABADO, '10:00', FUNES);

      await correr({ [CAL_BARBERO]: [conHora(SABADO, '09:00', '11:00')] }, { ahora });

      expect(await horasExternas()).toEqual(['10:00', '10:40']);
    },
  );

  pruebaConBase('un evento afuera de la ventana no deja ninguna fila (RF-3.1)', async () => {
    await correr({ [CAL_BARBERO]: [bloqueoDeFresha(LEJOS)] });

    expect(await horasExternas()).toEqual([]);
  });

  pruebaConBase('dos ciclos seguidos dejan exactamente las mismas filas (RF-6.4)', async () => {
    const guion = { [CAL_FRESHA]: [bloqueoDeFresha(SABADO)] };

    await correr(guion);
    const primera = (await filas(ids.barberia)).map((fila) => fila.inicio.toISOString());

    const { resultado } = await correr(guion);
    const segunda = (await filas(ids.barberia)).map((fila) => fila.inicio.toISOString());

    expect(segunda).toEqual(primera);
    expect(resultado.borrados).toBe(2);
    expect(resultado.insertados).toBe(2);
  });

  pruebaConBase('un evento que desaparece del calendario libera sus bloques (RF-3.5)', async () => {
    await correr({ [CAL_FRESHA]: [bloqueoDeFresha(SABADO)] });
    expect(await horasExternas()).toHaveLength(2);

    await correr({ [CAL_FRESHA]: [] });

    expect(await horasExternas()).toEqual([]);
  });

  pruebaConBase(
    'un evento que se movió libera los bloques de antes y ocupa los de ahora (RF-3.5)',
    async () => {
      await correr({ [CAL_FRESHA]: [bloqueoDeFresha(SABADO)] });
      expect(await horasExternas()).toEqual(['12:40', '13:20']);

      await correr({ [CAL_FRESHA]: [conHora(SABADO, '10:00', '10:40')] });

      expect(await horasExternas()).toEqual(['10:00']);
    },
  );

  pruebaConBase('una fila de calendario afuera de la ventana sobrevive al ciclo', async () => {
    // El borde que la spec deja anotado: la sincronización administra **su**
    // ventana y nada más. Una fila más allá de `hasta` es inofensiva —ningún
    // candidato de la ventana de reserva la mira— y queda fija acá para que sea
    // una decisión y no un accidente.
    const lejana = aUtc(LEJOS, '13:20', FUNES);
    await prisma.bloqueOcupado.create({
      data: { barberiaId: ids.barberia, inicio: lejana, origen: ORIGEN_CALENDARIO },
    });

    await correr({ [CAL_FRESHA]: [bloqueoDeFresha(SABADO)] });

    expect(await horasExternas()).toEqual(['12:40', '13:20', '13:20']);
    const puestas = await filas(ids.barberia);
    expect(puestas.map((fila) => fila.inicio.toISOString())).toContain(lejana.toISOString());
  });

  pruebaConBase('un servicio desactivado no cierra sus instantes', async () => {
    await correr({ [CAL_VECINA]: [conHora(SABADO, '20:00', '20:40')] }, { barberiaId: ids.vecina });

    expect(await horasExternas(ids.vecina)).toEqual([]);
  });

  pruebaConBase('el ciclo nunca borra una fila de un turno (RF-3.6)', async () => {
    const creado = await crearTurno(prisma, {
      barberiaId: ids.barberia,
      clienteId: ids.cliente,
      servicioId: ids.corte,
      inicio: aUtc(SABADO, '11:20', FUNES),
      duracionMin: 40,
      bloques: 1,
      bloqueMinutos: BLOQUE_MINUTOS,
      precio: 10000,
    });
    expect(creado.ok).toBe(true);

    await correr({ [CAL_FRESHA]: [bloqueoDeFresha(SABADO)] });

    const puestas = await filas(ids.barberia);
    const delTurno = puestas.filter((fila) => fila.turnoId !== null);
    expect(delTurno).toHaveLength(1);
    expect(delTurno[0].origen).toBe('turno');
    expect(aLocal(delTurno[0].inicio, FUNES).hora).toBe('11:20');
    expect(await horasExternas()).toEqual(['12:40', '13:20']);
  });

  pruebaConBase(
    'un evento externo encima de un turno vendido no lo toca ni voltea el ciclo (RF-3.6)',
    async () => {
      const creado = await crearTurno(prisma, {
        barberiaId: ids.barberia,
        clienteId: ids.cliente,
        servicioId: ids.corte,
        inicio: aUtc(SABADO, '13:20', FUNES),
        duracionMin: 40,
        bloques: 1,
        bloqueMinutos: BLOQUE_MINUTOS,
        precio: 10000,
      });
      expect(creado.ok).toBe(true);

      const { resultado } = await correr({ [CAL_FRESHA]: [bloqueoDeFresha(SABADO)] });

      // El instante estaba en los deseados, pero la fila del turno le ganó: el
      // `skipDuplicates` absorbe el choque. Registrarlo es C12.
      expect(resultado.instantes).toBe(2);
      expect(resultado.insertados).toBe(1);

      const puestas = await filas(ids.barberia);
      expect(puestas).toHaveLength(2);
      const delTurno = puestas.filter((fila) => fila.turnoId !== null);
      expect(delTurno).toHaveLength(1);
      expect(aLocal(delTurno[0].inicio, FUNES).hora).toBe('13:20');
      expect(await horasExternas()).toEqual(['12:40']);

      const turno = await prisma.turno.findUniqueOrThrow({
        where: { id: creado.ok ? creado.turno.id : '' },
        select: { estado: true },
      });
      expect(turno.estado).toBe('confirmado');
    },
  );

  pruebaConBase('el ciclo de una barbería no toca los bloques de la otra (RF-7.1)', async () => {
    await correr({ [CAL_VECINA]: [bloqueoDeFresha(SABADO)] }, { barberiaId: ids.vecina });
    expect(await horasExternas(ids.vecina)).toEqual(['12:40', '13:20']);

    const { resultado } = await correr({ [CAL_FRESHA]: [] });

    expect(resultado.borrados).toBe(0);
    expect(await horasExternas()).toEqual([]);
    expect(await horasExternas(ids.vecina)).toEqual(['12:40', '13:20']);
  });

  pruebaConBase('los instantes de otra barbería no se escriben en esta (RF-7.1)', async () => {
    await correr({ [CAL_FRESHA]: [bloqueoDeFresha(SABADO)] });

    expect(await horasExternas(ids.vecina)).toEqual([]);
  });

  pruebaConBase('si un calendario falla, tira y no toca ninguna fila (RF-3.7)', async () => {
    await correr({ [CAL_FRESHA]: [bloqueoDeFresha(SABADO)] });
    const antes = await filas(ids.barberia);

    const { corrida } = sincronizar({
      [CAL_FRESHA]: [conHora(SABADO, '10:00', '10:40')],
      [CAL_BARBERO]: new ErrorDeGoogleCalendar('no se pudo leer el calendario [403]', {
        codigo: 403,
      }),
    });

    await expect(corrida).rejects.toThrow(ErrorDeGoogleCalendar);
    // Los mismos ids y no solo los mismos instantes: si la transacción se
    // hubiera abierto, el `DELETE` y el `INSERT` los habrían cambiado.
    expect(await filas(ids.barberia)).toEqual(antes);
  });

  pruebaConBase('un evento ilegible aborta el ciclo sin tocar ninguna fila (RF-3.7)', async () => {
    await correr({ [CAL_FRESHA]: [bloqueoDeFresha(SABADO)] });
    const antes = await filas(ids.barberia);

    const { corrida } = sincronizar({
      [CAL_FRESHA]: [
        { id: 'roto', start: { dateTime: aUtc(SABADO, '10:00', FUNES).toISOString() } },
      ],
    });

    await expect(corrida).rejects.toThrow(/No se pudo leer el evento roto/);
    expect(await filas(ids.barberia)).toEqual(antes);
  });

  pruebaConBase('sin calendarios de lectura no se llama a Google ni se toca la base', async () => {
    const puesta = await prisma.bloqueOcupado.create({
      data: {
        barberiaId: ids.sinCalendario,
        inicio: aUtc(SABADO, '13:20', FUNES),
        origen: ORIGEN_CALENDARIO,
      },
    });

    const { resultado, llamadas } = await correr(
      { [CAL_FRESHA]: [bloqueoDeFresha(SABADO)] },
      { barberiaId: ids.sinCalendario },
    );

    expect(llamadas).toEqual([]);
    expect(resultado.calendarios).toBe(0);
    expect(resultado.borrados).toBe(0);
    expect(resultado.insertados).toBe(0);
    expect(await filas(ids.sinCalendario)).toHaveLength(1);
    expect((await filas(ids.sinCalendario))[0].id).toBe(puesta.id);
  });

  pruebaConBase('el resultado cuenta lo que pasó en el ciclo', async () => {
    const { resultado } = await correr({
      [CAL_FRESHA]: [
        bloqueoDeFresha(SABADO),
        diaCompleto(SABADO, '2027-05-09', { eventType: 'birthday' }),
      ],
      [CAL_BARBERO]: [conHora(SABADO, '10:00', '10:40')],
    });

    expect(resultado.desde).toEqual(AHORA);
    expect(resultado.hasta).toEqual(new Date(AHORA.getTime() + VENTANA_DIAS * DIA_MS));
    expect(resultado.calendarios).toBe(2);
    expect(resultado.eventos).toBe(3);
    expect(resultado.intervalos).toBe(2);
    expect(resultado.instantes).toBe(3);
    expect(resultado.borrados).toBe(0);
    expect(resultado.insertados).toBe(3);
  });
  describe('las colisiones', () => {
    pruebaConBase('un evento externo sobre un bloque vendido deja una fila (RF-5.1)', async () => {
      const turno = await turnoDe('13:20');

      const { resultado } = await correr({ [CAL_FRESHA]: [bloqueoDeFresha(SABADO)] });

      expect(resultado.colisiones).toBe(1);
      const anotadas = await colisionesDe();
      expect(anotadas).toHaveLength(1);
      expect(anotadas[0].turnoId).toBe(turno.id);
      expect(aLocal(anotadas[0].inicio, FUNES).hora).toBe('13:20');
      expect(anotadas[0].avisadaEn).toBeNull();
    });

    pruebaConBase('la colisión no toca el turno ni su bloque (RF-5.2)', async () => {
      const turno = await turnoDe('13:20');

      await correr({ [CAL_FRESHA]: [bloqueoDeFresha(SABADO)] });

      const sigue = await prisma.turno.findUniqueOrThrow({
        where: { id: turno.id },
        select: { estado: true, inicio: true },
      });
      expect(sigue.estado).toBe('confirmado');
      expect(sigue.inicio).toEqual(turno.inicio);

      const puestas = await filas(ids.barberia);
      const delTurno = puestas.filter((fila) => fila.turnoId === turno.id);
      expect(delTurno).toHaveLength(1);
      expect(delTurno[0].origen).toBe('turno');
    });

    pruebaConBase('un evento externo sobre un bloque libre no anota ninguna colisión', async () => {
      const { resultado } = await correr({ [CAL_FRESHA]: [bloqueoDeFresha(SABADO)] });

      expect(resultado.colisiones).toBe(0);
      expect(await colisionesDe()).toEqual([]);
    });

    pruebaConBase(
      'un turno de dos bloques tapado entero deja dos filas, las dos del mismo turno',
      async () => {
        const turno = await turnoDe('12:40', {
          servicioId: ids.tintura,
          duracionMin: 75,
          bloques: 2,
        });

        const { resultado } = await correr({ [CAL_FRESHA]: [bloqueoDeFresha(SABADO)] });

        expect(resultado.colisiones).toBe(2);
        const anotadas = await colisionesDe();
        expect(anotadas.map((fila) => aLocal(fila.inicio, FUNES).hora)).toEqual(['12:40', '13:20']);
        for (const fila of anotadas) expect(fila.turnoId).toBe(turno.id);
        expect(await horasExternas()).toEqual([]);
      },
    );

    pruebaConBase(
      'veinte ciclos después sigue habiendo una, con su avisadaEn original (RF-6.4)',
      async () => {
        const turno = await turnoDe('13:20');
        const guion = { [CAL_FRESHA]: [bloqueoDeFresha(SABADO)] };

        await correr(guion);
        const [primera] = await colisionesDe();

        // Se marca como avisada a mano: quien entregue el aviso es la 001b, y lo
        // que esta tarea garantiza es que el ciclo no le pise la marca.
        const avisada = new Date('2027-05-08T16:45:00.000Z');
        await prisma.colisionCalendario.update({
          where: { id: primera.id },
          data: { avisadaEn: avisada },
        });

        for (let i = 0; i < 20; i += 1) await correr(guion);

        const quedaron = await colisionesDe();
        expect(quedaron).toHaveLength(1);
        expect(quedaron[0].id).toBe(primera.id);
        expect(quedaron[0].turnoId).toBe(turno.id);
        expect(quedaron[0].detectadaEn).toEqual(primera.detectadaEn);
        expect(quedaron[0].avisadaEn).toEqual(avisada);
      },
    );

    pruebaConBase(
      'la colisión resuelta deja su fila: es el registro de que la convivencia falló',
      async () => {
        await turnoDe('13:20');

        await correr({ [CAL_FRESHA]: [bloqueoDeFresha(SABADO)] });
        const [anotada] = await colisionesDe();

        const { resultado } = await correr({ [CAL_FRESHA]: [] });

        expect(resultado.colisiones).toBe(0);
        const quedaron = await colisionesDe();
        expect(quedaron).toHaveLength(1);
        expect(quedaron[0].id).toBe(anotada.id);
        expect(quedaron[0].detectadaEn).toEqual(anotada.detectadaEn);
        expect(await horasExternas()).toEqual([]);
      },
    );

    pruebaConBase(
      'una fila sin turno en un instante deseado no anota colisión ni voltea el ciclo',
      async () => {
        // No debería existir, y por eso está el test: lo que hace de esto una
        // colisión es que haya un turno del otro lado.
        await prisma.bloqueOcupado.create({
          data: {
            barberiaId: ids.barberia,
            inicio: aUtc(SABADO, '12:40', FUNES),
            origen: 'manual',
          },
        });

        const { resultado } = await correr({ [CAL_FRESHA]: [bloqueoDeFresha(SABADO)] });

        expect(resultado.colisiones).toBe(0);
        expect(resultado.insertados).toBe(1);
        expect(await colisionesDe()).toEqual([]);
        expect(await horasExternas()).toEqual(['13:20']);
      },
    );

    pruebaConBase(
      'la colisión cuelga de la barbería del turno, y el ciclo de la otra no la toca (RF-7.1)',
      async () => {
        await turnoDe('13:20');
        await correr({ [CAL_FRESHA]: [bloqueoDeFresha(SABADO)] });
        const [anotada] = await colisionesDe();

        await correr({ [CAL_VECINA]: [bloqueoDeFresha(SABADO)] }, { barberiaId: ids.vecina });

        expect(await colisionesDe(ids.vecina)).toEqual([]);
        const quedaron = await colisionesDe();
        expect(quedaron).toHaveLength(1);
        expect(quedaron[0].id).toBe(anotada.id);
      },
    );

    pruebaConBase('si la lectura falla no se anota ninguna colisión (RF-3.7)', async () => {
      await turnoDe('13:20');
      await correr({ [CAL_FRESHA]: [bloqueoDeFresha(SABADO)] });
      const antes = await colisionesDe();

      const { corrida } = sincronizar({
        [CAL_FRESHA]: [bloqueoDeFresha(SABADO)],
        [CAL_BARBERO]: new ErrorDeGoogleCalendar('no se pudo leer el calendario [403]', {
          codigo: 403,
        }),
      });

      await expect(corrida).rejects.toThrow(ErrorDeGoogleCalendar);
      expect(await colisionesDe()).toEqual(antes);
    });
  });
});
