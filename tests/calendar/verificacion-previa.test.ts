import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import type { calendar_v3 } from 'googleapis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLAVE_DE_LA_MARCA_PROPIA } from '../../src/calendar/evento';
import { ErrorDeGoogleCalendar, type ClienteDeCalendario } from '../../src/calendar/google.client';
import { ORIGEN_CALENDARIO } from '../../src/calendar/sincronizar';
import {
  TIMEOUT_DE_LA_VERIFICACION_MS,
  verificacionApagada,
  verificarQueSigaLibre,
  type BaseDeVerificacion,
} from '../../src/calendar/verificacion-previa';
import { aLocal, aUtc } from '../../src/domain/time';

/**
 * La verificación previa a confirmar (RF-6.2, RF-6.3, RNF-1): la **única**
 * llamada sincrónica a Google de todo el sistema.
 *
 * Lo que se prueba acá es el reparto de RF-6.3: si el calendario dice que el
 * horario está ocupado, no se confirma; si la consulta **falla o tarda**, se
 * confirma igual, porque negarle el turno a un cliente porque Google no
 * contesta es el peor de los dos errores. Por eso casi la mitad de este archivo
 * son caminos que no se pudieron verificar.
 *
 * Va contra Postgres de verdad porque el veredicto `ocupado` **escribe**: anota
 * los bloques que se pisan como ocupación externa, para que las alternativas
 * que el cliente recibe en el mismo mensaje no incluyan el horario que se le
 * acaba de negar. Google, como en toda la suite, es un doble.
 *
 * El turno de prueba es el martes a las 14:00 de Funes, de uno o de dos bloques
 * de 40 minutos: un bloque llega hasta las 14:40 y dos hasta las 15:20.
 */
const prisma = new PrismaClient();
let hayBase = false;

const FUNES = 'America/Argentina/Cordoba';
const BLOQUE_MINUTOS = 40;
const MARTES = '2027-05-04';

const CAL_FRESHA = 'fresha@group.calendar.google.com';
const CAL_BARBERO = 'barbero@gmail.com';

const PREFIJO = 'test-verificacion-';
const marca = `${PREFIJO}${Date.now()}`;
const ids = { barberia: '', sinCalendario: '' };

const INICIO = aUtc(MARTES, '14:00', FUNES);

let eventos = 0;

function conHora(
  desde: string,
  hasta: string,
  sobre: calendar_v3.Schema$Event = {},
): calendar_v3.Schema$Event {
  eventos += 1;

  return {
    id: `evento-${eventos}`,
    start: { dateTime: aUtc(MARTES, desde, FUNES).toISOString() },
    end: { dateTime: aUtc(MARTES, hasta, FUNES).toISOString() },
    ...sobre,
  };
}

function diaCompleto(desde: string, hasta: string): calendar_v3.Schema$Event {
  eventos += 1;

  return { id: `dia-${eventos}`, start: { date: desde }, end: { date: hasta } };
}

/** Lo que devuelve un calendario del guion: eventos, un error, o nunca nada. */
type Guionado = calendar_v3.Schema$Event[] | Error | 'nunca' | 'falla-tarde';

interface Llamada {
  calendarId: string;
  desde: Date;
  hasta: Date;
}

/**
 * Un `ClienteDeCalendario` guionado por `calendarId`.
 *
 * `'nunca'` es Google sin contestar y `'falla-tarde'` es Google contestando mal
 * después del timeout: los dos caminos existen porque el que decide no es la
 * respuesta sino el reloj. Las tres operaciones de escritura rechazan: esta
 * tarea **solo lee**.
 */
function calendarioFalso(guion: Record<string, Guionado>) {
  const llamadas: Llamada[] = [];
  let fallarTarde: ((error: Error) => void) | null = null;
  const noDeberia = (que: string) => () => Promise.reject(new Error(`no se llama a ${que}`));

  const cliente: ClienteDeCalendario = {
    listarEventos: ({ calendarId, desde, hasta }) => {
      llamadas.push({ calendarId, desde, hasta });
      const guionado = guion[calendarId];

      if (guionado === undefined) return Promise.resolve([]);
      if (guionado === 'nunca') return new Promise(() => undefined);
      if (guionado === 'falla-tarde') {
        return new Promise((_, falla) => {
          fallarTarde = falla;
        });
      }
      if (guionado instanceof Error) return Promise.reject(guionado);

      return Promise.resolve(guionado);
    },
    crearEvento: vi.fn(noDeberia('crearEvento')),
    actualizarEvento: vi.fn(noDeberia('actualizarEvento')),
    borrarEvento: vi.fn(noDeberia('borrarEvento')),
  };

  return {
    cliente,
    llamadas,
    fallarAhora: (error: Error) => {
      if (fallarTarde === null) throw new Error('nadie estaba esperando a Google');
      fallarTarde(error);
    },
  };
}

/**
 * La espera por omisión en los tests **nunca se cumple**: así el timeout no
 * depende de cuánto tarde la máquina, y el único test que lo ejercita es el que
 * pide una espera que se cumple sola.
 */
function nuncaSeCumple(): Promise<void> {
  return new Promise(() => undefined);
}

function verificar(
  guion: Record<string, Guionado>,
  sobre: {
    barberiaId?: string;
    inicio?: Date;
    bloques?: number;
    bloqueMinutos?: number;
    db?: BaseDeVerificacion;
    esperaQueSeCumple?: boolean;
  } = {},
) {
  const falso = calendarioFalso(guion);
  const esperas: number[] = [];

  const corrida = verificarQueSigaLibre(
    {
      db: sobre.db ?? prisma,
      calendario: falso.cliente,
      esperar: async (ms) => {
        esperas.push(ms);
        if (sobre.esperaQueSeCumple !== true) await nuncaSeCumple();
      },
    },
    {
      barberiaId: sobre.barberiaId ?? ids.barberia,
      inicio: sobre.inicio ?? INICIO,
      bloques: sobre.bloques ?? 1,
      bloqueMinutos: sobre.bloqueMinutos ?? BLOQUE_MINUTOS,
    },
  );

  return { falso, esperas, corrida };
}

async function correr(
  guion: Record<string, Guionado>,
  sobre: Parameters<typeof verificar>[1] = {},
) {
  const { falso, esperas, corrida } = verificar(guion, sobre);

  return { resultado: await corrida, llamadas: falso.llamadas, esperas };
}

async function filas(barberiaId = ids.barberia) {
  return prisma.bloqueOcupado.findMany({
    where: { barberiaId },
    orderBy: { inicio: 'asc' },
    select: { inicio: true, origen: true, turnoId: true },
  });
}

/** Las horas locales de los bloques anotados, que es como se leen en la grilla. */
async function horasAnotadas(barberiaId = ids.barberia): Promise<string[]> {
  return (await filas(barberiaId)).map((fila) => aLocal(fila.inicio, FUNES).hora);
}

/** La misma base, pero sin poder anotar nada. */
function baseQueNoAnota(): BaseDeVerificacion {
  return {
    barberia: prisma.barberia,
    bloqueOcupado: {
      ...prisma.bloqueOcupado,
      createMany: (() =>
        Promise.reject(
          new Error('Postgres no contesta'),
        )) as PrismaClient['bloqueOcupado']['createMany'],
    },
  };
}

async function borrarBarberias(barberias: string[]) {
  if (barberias.length === 0) return;
  await prisma.bloqueOcupado.deleteMany({ where: { barberiaId: { in: barberias } } });
  await prisma.barberia.deleteMany({ where: { id: { in: barberias } } });
}

describe('la verificación previa a confirmar (RF-6.2)', () => {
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
    await borrarBarberias(viejas.map((vieja) => vieja.id));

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
          googleCalendariosLectura: calendarios,
        },
      });

    ids.barberia = (await nueva('principal', [CAL_FRESHA, CAL_BARBERO])).id;
    ids.sinCalendario = (await nueva('sin-calendario', [])).id;
  });

  beforeEach(async () => {
    if (!hayBase) return;
    await prisma.bloqueOcupado.deleteMany({
      where: { barberiaId: { in: [ids.barberia, ids.sinCalendario] } },
    });
  });

  afterAll(async () => {
    if (hayBase) {
      await borrarBarberias([ids.barberia, ids.sinCalendario].filter((id) => id !== ''));
    }
    await prisma.$disconnect().catch(() => undefined);
  });

  function prueba(nombre: string, fn: () => Promise<void>) {
    it(nombre, async (ctx) => {
      if (!hayBase) ctx.skip('no hay base: levantala con `docker compose up -d`');
      await fn();
    });
  }

  describe('la consulta', () => {
    prueba(
      'pregunta por el rango exacto que ocuparía el turno, en todos los calendarios',
      async () => {
        const { llamadas } = await correr({}, { bloques: 2 });

        expect(llamadas.map((llamada) => llamada.calendarId)).toEqual([CAL_FRESHA, CAL_BARBERO]);
        for (const llamada of llamadas) {
          expect(aLocal(llamada.desde, FUNES).hora).toBe('14:00');
          // Dos bloques de 40: el turno termina a las 15:20 y la consulta no mira
          // ni un minuto más allá (RNF-1).
          expect(aLocal(llamada.hasta, FUNES).hora).toBe('15:20');
        }
      },
    );

    prueba('un turno de un bloque pregunta por un bloque', async () => {
      const { llamadas } = await correr({});

      expect(aLocal(llamadas[0].hasta, FUNES).hora).toBe('14:40');
    });

    prueba('la espera que la acota es el timeout propio del módulo', async () => {
      const { esperas } = await correr({});

      expect(esperas).toEqual([TIMEOUT_DE_LA_VERIFICACION_MS]);
      // El camino de confirmación ya arrastra 12 a 13,5 segundos medidos en
      // T52h, y el cliente de Google trae un timeout de 10 que acá es
      // demasiado: este tiene que ser corto o no sirve de nada.
      expect(TIMEOUT_DE_LA_VERIFICACION_MS).toBeGreaterThan(0);
      expect(TIMEOUT_DE_LA_VERIFICACION_MS).toBeLessThanOrEqual(3_000);
    });

    prueba('sin calendarios de lectura no se consulta nada y no se avisa', async () => {
      const aviso = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const { resultado, llamadas } = await correr({}, { barberiaId: ids.sinCalendario });

      expect(resultado).toEqual({ veredicto: 'no-se-pudo', motivo: 'sin-calendarios' });
      expect(llamadas).toEqual([]);
      // Es el estado del piloto hasta que los ids estén cargados (C22): un
      // renglón de aviso por cada confirmación sería ruido, no una señal.
      expect(aviso).not.toHaveBeenCalled();
      expect(await filas(ids.sinCalendario)).toEqual([]);

      aviso.mockRestore();
    });
  });

  describe('el veredicto', () => {
    prueba('el horario libre vuelve libre y no escribe nada', async () => {
      const { resultado } = await correr({ [CAL_FRESHA]: [conHora('09:20', '10:00')] });

      expect(resultado).toEqual({ veredicto: 'libre' });
      expect(await filas()).toEqual([]);
    });

    prueba('un evento ajeno encima del turno lo deja ocupado', async () => {
      const { resultado } = await correr({ [CAL_FRESHA]: [conHora('14:00', '14:40')] });

      expect(resultado.veredicto).toBe('ocupado');
      expect(await horasAnotadas()).toEqual(['14:00']);
    });

    prueba('alcanza con que lo pise a medias', async () => {
      const { resultado } = await correr({ [CAL_FRESHA]: [conHora('14:30', '14:35')] });

      expect(resultado.veredicto).toBe('ocupado');
    });

    prueba('solo se anotan los bloques que de verdad se pisan', async () => {
      // El turno va de 14:00 a 15:20 y el evento ajeno entra recién en el
      // segundo bloque: anotar el primero sería cerrarle un horario que está
      // libre, y la próxima relectura lo iba a borrar.
      const { resultado } = await correr(
        { [CAL_BARBERO]: [conHora('15:00', '15:30')] },
        { bloques: 2 },
      );

      expect(resultado.veredicto).toBe('ocupado');
      expect(await horasAnotadas()).toEqual(['14:40']);
    });

    prueba('un evento que tapa los dos bloques anota los dos', async () => {
      const { resultado } = await correr(
        { [CAL_FRESHA]: [conHora('13:00', '16:00')] },
        { bloques: 2 },
      );

      expect(resultado.veredicto).toBe('ocupado');
      expect(await horasAnotadas()).toEqual(['14:00', '14:40']);
    });

    prueba('el evento que termina justo cuando el turno empieza no lo pisa', async () => {
      const { resultado } = await correr({ [CAL_FRESHA]: [conHora('13:00', '14:00')] });

      expect(resultado).toEqual({ veredicto: 'libre' });
    });

    prueba('el evento que empieza justo cuando el turno termina no lo pisa', async () => {
      const { resultado } = await correr({ [CAL_FRESHA]: [conHora('14:40', '15:20')] });

      expect(resultado).toEqual({ veredicto: 'libre' });
    });

    prueba('un evento del propio espejo no ocupa', async () => {
      // Si el evento de un turno nuestro contara, un horario que la grilla
      // conoce se negaría dos veces: ya está en `BloqueOcupado`.
      const { resultado } = await correr({
        [CAL_FRESHA]: [
          conHora('14:00', '14:40', {
            extendedProperties: { private: { [CLAVE_DE_LA_MARCA_PROPIA]: 'un-turno-nuestro' } },
          }),
        ],
      });

      expect(resultado).toEqual({ veredicto: 'libre' });
    });

    prueba('un evento marcado como libre no ocupa', async () => {
      const { resultado } = await correr({
        [CAL_FRESHA]: [conHora('14:00', '14:40', { transparency: 'transparent' })],
      });

      expect(resultado).toEqual({ veredicto: 'libre' });
    });

    prueba('un tipo de evento que la barbería no cuenta no ocupa', async () => {
      const { resultado } = await correr({
        [CAL_BARBERO]: [conHora('14:00', '14:40', { eventType: 'birthday' })],
      });

      expect(resultado).toEqual({ veredicto: 'libre' });
    });

    prueba('un evento cancelado no ocupa', async () => {
      const { resultado } = await correr({
        [CAL_FRESHA]: [conHora('14:00', '14:40', { status: 'cancelled' })],
      });

      expect(resultado).toEqual({ veredicto: 'libre' });
    });

    prueba('un día completo tapa el turno', async () => {
      const { resultado } = await correr({ [CAL_BARBERO]: [diaCompleto(MARTES, '2027-05-05')] });

      expect(resultado.veredicto).toBe('ocupado');
    });

    prueba('el evento de otro calendario cuenta igual', async () => {
      const { resultado } = await correr({ [CAL_BARBERO]: [conHora('14:00', '14:40')] });

      expect(resultado.veredicto).toBe('ocupado');
    });
  });

  describe('los bloques que se anotan', () => {
    prueba('son ocupación externa y no los de un turno', async () => {
      await correr({ [CAL_FRESHA]: [conHora('14:00', '14:40')] });

      expect(await filas()).toEqual([{ inicio: INICIO, origen: ORIGEN_CALENDARIO, turnoId: null }]);
    });

    prueba('el bloque que ya estaba anotado no se duplica', async () => {
      await prisma.bloqueOcupado.create({
        data: { barberiaId: ids.barberia, inicio: INICIO, origen: ORIGEN_CALENDARIO },
      });

      const { resultado } = await correr({ [CAL_FRESHA]: [conHora('14:00', '14:40')] });

      expect(resultado.veredicto).toBe('ocupado');
      expect(await horasAnotadas()).toEqual(['14:00']);
    });

    prueba('si la anotación falla, el veredicto sigue siendo ocupado', async () => {
      // El horario está ocupado igual: lo que se pierde es que la grilla se
      // entere antes de la próxima relectura, no el veredicto.
      const registro = vi.spyOn(console, 'error').mockImplementation(() => {});

      const { resultado } = await correr(
        { [CAL_FRESHA]: [conHora('14:00', '14:40')] },
        { db: baseQueNoAnota() },
      );

      expect(resultado.veredicto).toBe('ocupado');
      expect(registro).toHaveBeenCalledTimes(1);
      expect(String(registro.mock.calls[0]?.[0])).toContain('[calendario]');

      registro.mockRestore();
    });
  });

  describe('lo que no se pudo verificar se confirma igual (RF-6.3)', () => {
    prueba('si Google falla, no se verifica y se avisa', async () => {
      const aviso = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const { resultado } = await correr({
        [CAL_FRESHA]: new ErrorDeGoogleCalendar(
          'no se pudo leer el calendario [403]: sin permiso',
          {
            codigo: 403,
          },
        ),
      });

      expect(resultado).toEqual({ veredicto: 'no-se-pudo', motivo: 'fallo' });
      expect(await filas()).toEqual([]);
      expect(aviso).toHaveBeenCalledTimes(1);
      expect(String(aviso.mock.calls[0]?.[0])).toContain('[calendario]');

      aviso.mockRestore();
    });

    prueba('si falla uno de los dos calendarios, tampoco se verifica', async () => {
      // Media lectura no alcanza para decir que está libre: el bloqueo podía
      // estar justo en el calendario que no contestó.
      const aviso = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const { resultado } = await correr({
        [CAL_FRESHA]: [],
        [CAL_BARBERO]: new ErrorDeGoogleCalendar('no se pudo leer el calendario [500]: cayó'),
      });

      expect(resultado).toEqual({ veredicto: 'no-se-pudo', motivo: 'fallo' });

      aviso.mockRestore();
    });

    prueba('si la lectura tarda más que el timeout, no se verifica y no se espera', async () => {
      const aviso = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const { resultado } = await correr({ [CAL_FRESHA]: 'nunca' }, { esperaQueSeCumple: true });

      expect(resultado).toEqual({ veredicto: 'no-se-pudo', motivo: 'tardo' });
      expect(await filas()).toEqual([]);
      expect(aviso).toHaveBeenCalledTimes(1);

      aviso.mockRestore();
    });

    prueba('una lectura que falla después del timeout no rompe nada', async () => {
      const aviso = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { falso, corrida } = verificar(
        { [CAL_FRESHA]: 'falla-tarde' },
        { esperaQueSeCumple: true },
      );

      const resultado = await corrida;
      falso.fallarAhora(new ErrorDeGoogleCalendar('llegó tarde y encima mal'));
      await new Promise((listo) => setImmediate(listo));

      expect(resultado).toEqual({ veredicto: 'no-se-pudo', motivo: 'tardo' });
      expect(await filas()).toEqual([]);

      aviso.mockRestore();
    });

    prueba('un evento que no se puede interpretar no se da por libre', async () => {
      const aviso = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const { resultado } = await correr({
        [CAL_FRESHA]: [{ id: 'sin-fin', start: { dateTime: INICIO.toISOString() } }],
      });

      expect(resultado).toEqual({ veredicto: 'no-se-pudo', motivo: 'fallo' });

      aviso.mockRestore();
    });
  });

  it('la verificación apagada no consulta nada (el simulador, D16)', async () => {
    expect(
      await verificacionApagada({
        barberiaId: 'cualquiera',
        inicio: INICIO,
        bloques: 1,
        bloqueMinutos: BLOQUE_MINUTOS,
      }),
    ).toEqual({ veredicto: 'no-se-pudo', motivo: 'apagada' });
  });
});
