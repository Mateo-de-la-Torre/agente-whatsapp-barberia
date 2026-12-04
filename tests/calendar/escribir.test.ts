import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import type { calendar_v3 } from 'googleapis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { CLAVE_DE_LA_MARCA_PROPIA } from '../../src/calendar/evento';
import {
  MARGEN_DE_BUSQUEDA_DIAS,
  actualizarEventoDelTurno,
  borrarEventoDelTurno,
  crearEventoDelTurno,
} from '../../src/calendar/escribir';
import { ErrorDeGoogleCalendar, type ClienteDeCalendario } from '../../src/calendar/google.client';

/**
 * El job `crear`: de un turno confirmado a un evento en el calendario del
 * barbero (RF-2.1, RF-2.6, D10).
 *
 * Va contra Postgres de verdad y no contra un doble, por lo mismo que
 * `sincronizar.test.ts`: lo que se prueba es que el `select` traiga **todo lo
 * que el cuerpo del evento necesita** y que la columna `googleEventId` quede
 * escrita. Un Prisma falso probaría el falso: un nombre de campo equivocado en
 * el `select` pasaría los tests y fallaría en producción. Google, en cambio, es
 * un doble: ningún test de la suite habla con la API.
 *
 * Los datos son propios —dos barberías de prueba con prefijo, que se borran al
 * final— y no se toca ninguna fila del piloto.
 */
const prisma = new PrismaClient();
let hayBase = false;

const FUNES = 'America/Argentina/Cordoba';
const DIA_MS = 24 * 60 * 60 * 1000;

/** Un martes de 2027 a las 10:00 de Funes: lejos de cualquier dato real. */
const INICIO = new Date('2027-05-04T13:00:00.000Z');
/** Cincuenta minutos: el fin real del servicio, que no es inicio + 40. */
const FIN = new Date('2027-05-04T13:50:00.000Z');

const CAL_ESCRITURA = 'barbero@gmail.com';
const EVENTO_NUEVO = 'evt-recien-creado';

const PREFIJO = 'test-escribir-';
const marca = `${PREFIJO}${Date.now()}`;
const ids = {
  barberia: '',
  sinCalendario: '',
  cliente: '',
  servicio: '',
  servicioSin: '',
  servicioConColor: '',
};

/** Uno de los once de la paleta de eventos de Google. */
const COLOR = '4';

type Listar = ClienteDeCalendario['listarEventos'];
type Crear = ClienteDeCalendario['crearEvento'];
type Actualizar = ClienteDeCalendario['actualizarEvento'];
type Borrar = ClienteDeCalendario['borrarEvento'];

/** El doble, con el tipo de cada mock conservado: hay tests que miran sus llamadas. */
interface CalendarioFalso extends ClienteDeCalendario {
  listarEventos: Mock<Listar>;
  crearEvento: Mock<Crear>;
  actualizarEvento: Mock<Actualizar>;
  borrarEvento: Mock<Borrar>;
}

function calendarioFalso(
  opciones: {
    encontrados?: calendar_v3.Schema$Event[];
    alCrear?: Crear;
    alActualizar?: Actualizar;
    alBorrar?: Borrar;
  } = {},
): CalendarioFalso {
  return {
    listarEventos: vi.fn<Listar>(async () => opciones.encontrados ?? []),
    crearEvento: vi.fn<Crear>(opciones.alCrear ?? (async () => EVENTO_NUEVO)),
    actualizarEvento: vi.fn<Actualizar>(opciones.alActualizar ?? (async () => undefined)),
    borrarEvento: vi.fn<Borrar>(opciones.alBorrar ?? (async () => undefined)),
  };
}

async function nuevoTurno(
  cambios: {
    barberiaId?: string;
    servicioId?: string;
    estado?: 'confirmado' | 'cancelado';
    googleEventId?: string | null;
    nombreTercero?: string | null;
  } = {},
): Promise<string> {
  const turno = await prisma.turno.create({
    data: {
      barberiaId: cambios.barberiaId ?? ids.barberia,
      clienteId: ids.cliente,
      servicioId: cambios.servicioId ?? ids.servicio,
      inicio: INICIO,
      fin: FIN,
      precio: 12000,
      estado: cambios.estado ?? 'confirmado',
      googleEventId: cambios.googleEventId ?? null,
      nombreTercero: cambios.nombreTercero ?? null,
    },
    select: { id: true },
  });

  return turno.id;
}

function eventoConMarca(turnoId: string, id: string | null): calendar_v3.Schema$Event {
  return {
    ...(id === null ? {} : { id }),
    summary: 'Corte de pelo — Mateo',
    extendedProperties: { private: { [CLAVE_DE_LA_MARCA_PROPIA]: turnoId } },
  };
}

async function guardado(turnoId: string): Promise<string | null> {
  const turno = await prisma.turno.findUniqueOrThrow({
    where: { id: turnoId },
    select: { googleEventId: true },
  });

  return turno.googleEventId;
}

async function borrarBarberias(barberias: string[]) {
  if (barberias.length === 0) return;
  const where = { barberiaId: { in: barberias } };
  await prisma.bloqueOcupado.deleteMany({ where });
  await prisma.turno.deleteMany({ where });
  await prisma.cliente.deleteMany({ where });
  await prisma.servicio.deleteMany({ where });
  await prisma.barberia.deleteMany({ where: { id: { in: barberias } } });
}

describe('crearEventoDelTurno', () => {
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

    const nueva = (nombre: string, escritura: string | null) =>
      prisma.barberia.create({
        data: {
          nombre,
          telefono: `${marca}-${nombre}`,
          whatsappPhoneNumberId: `${marca}-${nombre}`,
          telefonoAdmin: `${marca}-admin`,
          direccion: 'Funes',
          zonaHoraria: FUNES,
          googleCalendarEscritura: escritura,
        },
        select: { id: true },
      });

    ids.barberia = (await nueva('principal', CAL_ESCRITURA)).id;
    // El piloto hasta C22: la columna en null, que es lo que hace que el job
    // tenga que ser un no-op y no un fallo.
    ids.sinCalendario = (await nueva('sin-calendario', null)).id;

    ids.cliente = (
      await prisma.cliente.create({
        data: { barberiaId: ids.barberia, telefono: '+5493415550001', nombre: 'Mateo' },
        select: { id: true },
      })
    ).id;

    const servicio = (barberiaId: string, sobre: { nombre?: string; colorId?: string } = {}) =>
      prisma.servicio.create({
        data: {
          barberiaId,
          nombre: sobre.nombre ?? 'Corte de pelo',
          nombreCorto: 'Corte',
          categoria: 'Cortes de pelo',
          precio: 12000,
          duracionMin: 50,
          bloques: 2,
          colorId: sobre.colorId ?? null,
        },
        select: { id: true },
      });

    ids.servicio = (await servicio(ids.barberia)).id;
    ids.servicioSin = (await servicio(ids.sinCalendario)).id;
    // El mismo servicio pero con color: así se ve si el `select` lo trae.
    ids.servicioConColor = (
      await servicio(ids.barberia, { nombre: 'Corte de pelo con color', colorId: COLOR })
    ).id;
  });

  beforeEach(async () => {
    if (!hayBase) return;
    await prisma.turno.deleteMany({
      where: { barberiaId: { in: [ids.barberia, ids.sinCalendario] } },
    });
  });

  afterAll(async () => {
    if (hayBase) {
      await borrarBarberias([ids.barberia, ids.sinCalendario].filter((id) => id !== ''));
    }
    await prisma.$disconnect().catch(() => undefined);
  });

  function pruebaConBase(nombre: string, fn: () => Promise<void>) {
    it(nombre, async (ctx) => {
      if (!hayBase) ctx.skip('no hay base: levantala con `docker compose up -d`');
      await fn();
    });
  }

  pruebaConBase('escribe el evento y guarda el id en el turno (RF-2.1)', async () => {
    const turnoId = await nuevoTurno();
    const calendario = calendarioFalso();

    const resultado = await crearEventoDelTurno({ db: prisma, calendario }, { turnoId });

    expect(resultado).toEqual({ escrito: 'nuevo', eventId: EVENTO_NUEVO });
    expect(calendario.crearEvento).toHaveBeenCalledTimes(1);
    expect(calendario.crearEvento.mock.calls[0][0].calendarId).toBe(CAL_ESCRITURA);
    expect(await guardado(turnoId)).toBe(EVENTO_NUEVO);
  });

  pruebaConBase(
    'el cuerpo sale completo: el select trae el teléfono y el nombre del servicio (RF-2.2)',
    async () => {
      const turnoId = await nuevoTurno();
      const calendario = calendarioFalso();

      await crearEventoDelTurno({ db: prisma, calendario }, { turnoId });

      const evento = calendario.crearEvento.mock.calls[0][0].evento;

      expect(evento.summary).toBe('Corte de pelo — Mateo');
      expect(evento.description).toContain('+5493415550001');
      expect(evento.start?.dateTime).toBe(INICIO.toISOString());
      expect(evento.end?.dateTime).toBe(FIN.toISOString());
      expect(evento.extendedProperties?.private?.[CLAVE_DE_LA_MARCA_PROPIA]).toBe(turnoId);
    },
  );

  pruebaConBase('el select trae el colorId y el cuerpo lo lleva (RF-2.8)', async () => {
    // El cuerpo se arma de la fila, así que un `select` sin la columna dejaría
    // el evento sin color y sin que nada falle.
    const turnoId = await nuevoTurno({ servicioId: ids.servicioConColor });
    const calendario = calendarioFalso();

    await crearEventoDelTurno({ db: prisma, calendario }, { turnoId });

    expect(calendario.crearEvento.mock.calls[0][0].evento.colorId).toBe(COLOR);
  });

  pruebaConBase('un servicio sin color no manda el campo', async () => {
    const turnoId = await nuevoTurno();
    const calendario = calendarioFalso();

    await crearEventoDelTurno({ db: prisma, calendario }, { turnoId });

    const evento = calendario.crearEvento.mock.calls[0][0].evento;
    expect('colorId' in evento).toBe(false);
  });

  pruebaConBase('el nombre del tercero llega hasta el título', async () => {
    const turnoId = await nuevoTurno({ nombreTercero: 'Juan' });
    const calendario = calendarioFalso();

    await crearEventoDelTurno({ db: prisma, calendario }, { turnoId });

    const evento = calendario.crearEvento.mock.calls[0][0].evento;

    expect(evento.summary).toBe('Corte de pelo — Juan');
  });

  pruebaConBase('un turno que ya tiene su evento no vuelve a llamar a Google', async () => {
    const turnoId = await nuevoTurno({ googleEventId: 'evt-de-antes' });
    const calendario = calendarioFalso();

    const resultado = await crearEventoDelTurno({ db: prisma, calendario }, { turnoId });

    expect(resultado).toEqual({ escrito: 'no', motivo: 'ya-tenia-el-id' });
    expect(calendario.listarEventos).not.toHaveBeenCalled();
    expect(calendario.crearEvento).not.toHaveBeenCalled();
    expect(await guardado(turnoId)).toBe('evt-de-antes');
  });

  pruebaConBase('un turno cancelado no deja un evento fantasma', async () => {
    const turnoId = await nuevoTurno({ estado: 'cancelado' });
    const calendario = calendarioFalso();

    const resultado = await crearEventoDelTurno({ db: prisma, calendario }, { turnoId });

    expect(resultado).toEqual({ escrito: 'no', motivo: 'turno-no-confirmado' });
    expect(calendario.crearEvento).not.toHaveBeenCalled();
    expect(await guardado(turnoId)).toBeNull();
  });

  pruebaConBase('sin calendario de escritura es un no-op y no toca la base (C22)', async () => {
    const turnoId = await nuevoTurno({
      barberiaId: ids.sinCalendario,
      servicioId: ids.servicioSin,
    });
    const calendario = calendarioFalso();

    const resultado = await crearEventoDelTurno({ db: prisma, calendario }, { turnoId });

    expect(resultado).toEqual({ escrito: 'no', motivo: 'sin-calendario-de-escritura' });
    expect(calendario.listarEventos).not.toHaveBeenCalled();
    expect(calendario.crearEvento).not.toHaveBeenCalled();
    expect(await guardado(turnoId)).toBeNull();
  });

  pruebaConBase('el evento que ya estaba se adopta, no se duplica', async () => {
    const turnoId = await nuevoTurno();
    const calendario = calendarioFalso();
    calendario.listarEventos.mockResolvedValue([
      eventoConMarca(turnoId, 'evt-de-la-vuelta-pasada'),
    ]);

    const resultado = await crearEventoDelTurno({ db: prisma, calendario }, { turnoId });

    expect(resultado).toEqual({ escrito: 'ya-estaba', eventId: 'evt-de-la-vuelta-pasada' });
    expect(calendario.crearEvento).not.toHaveBeenCalled();
    expect(await guardado(turnoId)).toBe('evt-de-la-vuelta-pasada');
  });

  pruebaConBase('la búsqueda va por la marca del turno y con margen de un día', async () => {
    const turnoId = await nuevoTurno();
    const calendario = calendarioFalso();

    await crearEventoDelTurno({ db: prisma, calendario }, { turnoId });

    const pedido = calendario.listarEventos.mock.calls[0][0];

    expect(pedido.calendarId).toBe(CAL_ESCRITURA);
    expect(pedido.propiedadPrivada).toBe(`${CLAVE_DE_LA_MARCA_PROPIA}=${turnoId}`);
    expect(MARGEN_DE_BUSQUEDA_DIAS).toBe(1);
    expect(pedido.desde.getTime()).toBe(INICIO.getTime() - DIA_MS);
    expect(pedido.hasta.getTime()).toBe(FIN.getTime() + DIA_MS);
  });

  pruebaConBase('un evento sin id no se puede adoptar, así que escribe de nuevo', async () => {
    const turnoId = await nuevoTurno();
    const calendario = calendarioFalso({ encontrados: [eventoConMarca(turnoId, null)] });

    const resultado = await crearEventoDelTurno({ db: prisma, calendario }, { turnoId });

    expect(resultado).toEqual({ escrito: 'nuevo', eventId: EVENTO_NUEVO });
    expect(await guardado(turnoId)).toBe(EVENTO_NUEVO);
  });

  pruebaConBase('un turno que ya no existe tira, y el job queda en los fallidos', async () => {
    const calendario = calendarioFalso();

    await expect(
      crearEventoDelTurno({ db: prisma, calendario }, { turnoId: 'no-existe' }),
    ).rejects.toThrow();
    expect(calendario.crearEvento).not.toHaveBeenCalled();
  });

  pruebaConBase('lo que tira Google se propaga y la columna queda en null (RF-2.6)', async () => {
    const turnoId = await nuevoTurno();
    const calendario = calendarioFalso({
      alCrear: async () => {
        throw new ErrorDeGoogleCalendar('no se pudo crear el evento [503]: Service Unavailable');
      },
    });

    await expect(
      crearEventoDelTurno({ db: prisma, calendario }, { turnoId }),
    ).rejects.toBeInstanceOf(ErrorDeGoogleCalendar);
    expect(await guardado(turnoId)).toBeNull();
  });

  describe('actualizarEventoDelTurno', () => {
    pruebaConBase('reescribe el título y la descripción del evento (RF-2.3)', async () => {
      const turnoId = await nuevoTurno({ googleEventId: 'evt-1' });
      const calendario = calendarioFalso();

      const resultado = await actualizarEventoDelTurno({ db: prisma, calendario }, { turnoId });

      expect(resultado).toEqual({ actualizado: true, eventId: 'evt-1' });

      const pedido = calendario.actualizarEvento.mock.calls[0][0];
      expect(pedido.calendarId).toBe(CAL_ESCRITURA);
      expect(pedido.eventId).toBe('evt-1');
      expect(pedido.cambios.summary).toBe('Corte de pelo — Mateo');
      expect(pedido.cambios.description).toContain('+5493415550001');
    });

    pruebaConBase('el patch no manda start ni end: el barbero pudo moverlo', async () => {
      // `patch` mezcla, así que mandar el cuerpo entero le devolvería el evento a
      // la hora de la base y le desharía el cambio al barbero que lo corrió a
      // mano. Dos campos cambian dos campos.
      const turnoId = await nuevoTurno({ googleEventId: 'evt-1' });
      const calendario = calendarioFalso();

      await actualizarEventoDelTurno({ db: prisma, calendario }, { turnoId });

      const cambios = calendario.actualizarEvento.mock.calls[0][0].cambios;
      expect(Object.keys(cambios).sort()).toEqual(['description', 'summary']);
    });

    pruebaConBase('ni el color, aunque el servicio tenga uno (C20)', async () => {
      // El color se escribe al crear y nada más: que un cambio de nombre
      // repintara el evento sería un efecto de costado que nadie pidió.
      const turnoId = await nuevoTurno({
        servicioId: ids.servicioConColor,
        googleEventId: 'evt-1',
      });
      const calendario = calendarioFalso();

      await actualizarEventoDelTurno({ db: prisma, calendario }, { turnoId });

      const cambios = calendario.actualizarEvento.mock.calls[0][0].cambios;
      expect(Object.keys(cambios).sort()).toEqual(['description', 'summary']);
    });

    pruebaConBase('con un tercero el título no cambia, pero la descripción sí', async () => {
      // El título ya nombraba al que se sienta. Lo que aparece recién ahora es
      // quién reservó, que por C16 sale solo si hay tercero **y** el titular dio
      // su nombre.
      const turnoId = await nuevoTurno({ googleEventId: 'evt-1', nombreTercero: 'Juan' });
      const calendario = calendarioFalso();

      await actualizarEventoDelTurno({ db: prisma, calendario }, { turnoId });

      const cambios = calendario.actualizarEvento.mock.calls[0][0].cambios;
      expect(cambios.summary).toBe('Corte de pelo — Juan');
      expect(cambios.description).toContain('Reservó: Mateo');
    });

    pruebaConBase('sin calendario de escritura es un no-op (C22)', async () => {
      const turnoId = await nuevoTurno({
        barberiaId: ids.sinCalendario,
        servicioId: ids.servicioSin,
        googleEventId: 'evt-1',
      });
      const calendario = calendarioFalso();

      const resultado = await actualizarEventoDelTurno({ db: prisma, calendario }, { turnoId });

      expect(resultado).toEqual({ actualizado: false, motivo: 'sin-calendario-de-escritura' });
      expect(calendario.actualizarEvento).not.toHaveBeenCalled();
    });

    pruebaConBase('un turno cancelado no se actualiza: el borrado se lo va a llevar', async () => {
      const turnoId = await nuevoTurno({ googleEventId: 'evt-1', estado: 'cancelado' });
      const calendario = calendarioFalso();

      const resultado = await actualizarEventoDelTurno({ db: prisma, calendario }, { turnoId });

      expect(resultado).toEqual({ actualizado: false, motivo: 'turno-no-confirmado' });
      expect(calendario.actualizarEvento).not.toHaveBeenCalled();
    });

    pruebaConBase('sin id guardado, adopta el evento por la marca y lo patchea', async () => {
      const turnoId = await nuevoTurno();
      const calendario = calendarioFalso();
      calendario.listarEventos.mockResolvedValue([eventoConMarca(turnoId, 'evt-hallado')]);

      const resultado = await actualizarEventoDelTurno({ db: prisma, calendario }, { turnoId });

      expect(resultado).toEqual({ actualizado: true, eventId: 'evt-hallado' });
      expect(await guardado(turnoId)).toBe('evt-hallado');
      expect(calendario.actualizarEvento.mock.calls[0][0].eventId).toBe('evt-hallado');
    });

    pruebaConBase('sin id y sin evento tira, para que el job reintente', async () => {
      // El `crear` puede estar todavía en la cola: dos segundos después el id
      // está, y el título se escribe igual.
      const turnoId = await nuevoTurno();
      const calendario = calendarioFalso();

      await expect(
        actualizarEventoDelTurno({ db: prisma, calendario }, { turnoId }),
      ).rejects.toThrow(new RegExp(turnoId));
      expect(calendario.actualizarEvento).not.toHaveBeenCalled();
    });

    pruebaConBase('un turno que ya no existe tira', async () => {
      const calendario = calendarioFalso();

      await expect(
        actualizarEventoDelTurno({ db: prisma, calendario }, { turnoId: 'no-existe' }),
      ).rejects.toThrow();
    });

    pruebaConBase('lo que tira Google se propaga (RF-2.6)', async () => {
      const turnoId = await nuevoTurno({ googleEventId: 'evt-1' });
      const calendario = calendarioFalso({
        alActualizar: async () => {
          throw new ErrorDeGoogleCalendar('no se pudo actualizar el evento [503]');
        },
      });

      await expect(
        actualizarEventoDelTurno({ db: prisma, calendario }, { turnoId }),
      ).rejects.toBeInstanceOf(ErrorDeGoogleCalendar);
    });

    pruebaConBase('pero un 404 no: el barbero ya lo borró a mano', async () => {
      // El plan lo pide para los dos jobs y C18 lo dejó propagándose: así, cada
      // cambio de nombre de ese cliente dejaba un job rojo. La columna **no** se
      // limpia acá, al revés que en el borrado: limpiarla haría que el próximo
      // `registrar_nombre` caiga en el camino de la adopción, no encuentre nada
      // y falle con un mensaje que miente.
      const turnoId = await nuevoTurno({ googleEventId: 'evt-1' });
      const calendario = calendarioFalso({
        alActualizar: async () => {
          throw new ErrorDeGoogleCalendar('no se pudo actualizar el evento [404]', { codigo: 404 });
        },
      });

      const resultado = await actualizarEventoDelTurno({ db: prisma, calendario }, { turnoId });

      expect(resultado).toEqual({ actualizado: false, motivo: 'el-evento-ya-no-esta' });
      expect(await guardado(turnoId)).toBe('evt-1');
    });
  });

  describe('borrarEventoDelTurno', () => {
    pruebaConBase('borra el evento y deja la columna en null (RF-2.4)', async () => {
      const turnoId = await nuevoTurno({ estado: 'cancelado', googleEventId: 'evt-1' });
      const calendario = calendarioFalso();

      const resultado = await borrarEventoDelTurno({ db: prisma, calendario }, { turnoId });

      expect(resultado).toEqual({ borrado: 'si', eventId: 'evt-1' });
      expect(calendario.borrarEvento).toHaveBeenCalledWith({
        calendarId: CAL_ESCRITURA,
        eventId: 'evt-1',
      });
      // La columna significa "hay un evento allá con este id": después de
      // borrarlo es mentira, y el día que exista el barrido de reconciliación
      // este turno le aparecería como trabajo pendiente.
      expect(await guardado(turnoId)).toBeNull();
    });

    pruebaConBase('un turno confirmado no se toca, y el motivo lo dice', async () => {
      // Es el único de los tres jobs que, equivocado, **le saca al barbero un
      // turno de verdad** de la pantalla que abre. Un `borrar` sobre un turno
      // confirmado es un job viejo o un bug nuestro, y la respuesta es no tocar
      // Google.
      const turnoId = await nuevoTurno({ googleEventId: 'evt-1' });
      const calendario = calendarioFalso();

      const resultado = await borrarEventoDelTurno({ db: prisma, calendario }, { turnoId });

      expect(resultado).toEqual({ borrado: 'no', motivo: 'turno-no-cancelado' });
      expect(calendario.borrarEvento).not.toHaveBeenCalled();
      expect(calendario.listarEventos).not.toHaveBeenCalled();
      expect(await guardado(turnoId)).toBe('evt-1');
    });

    pruebaConBase('sin calendario de escritura es un no-op (C22)', async () => {
      const turnoId = await nuevoTurno({
        barberiaId: ids.sinCalendario,
        servicioId: ids.servicioSin,
        estado: 'cancelado',
        googleEventId: 'evt-1',
      });
      const calendario = calendarioFalso();

      const resultado = await borrarEventoDelTurno({ db: prisma, calendario }, { turnoId });

      expect(resultado).toEqual({ borrado: 'no', motivo: 'sin-calendario-de-escritura' });
      expect(calendario.borrarEvento).not.toHaveBeenCalled();
    });

    pruebaConBase('sin id guardado, lo encuentra por la marca y lo borra', async () => {
      // El evento existe pero la columna quedó en null: el mismo caso que
      // `crear` cura antes de escribir dos veces.
      const turnoId = await nuevoTurno({ estado: 'cancelado' });
      const calendario = calendarioFalso();
      calendario.listarEventos.mockResolvedValue([eventoConMarca(turnoId, 'evt-hallado')]);

      const resultado = await borrarEventoDelTurno({ db: prisma, calendario }, { turnoId });

      expect(resultado).toEqual({ borrado: 'si', eventId: 'evt-hallado' });
      expect(calendario.borrarEvento.mock.calls[0][0].eventId).toBe('evt-hallado');
      expect(await guardado(turnoId)).toBeNull();
    });

    pruebaConBase('sin id y sin evento se da por hecho, sin tirar', async () => {
      // Nunca hubo evento: el `crear` no corrió todavía o falló. No hay nada que
      // borrar, y tirar serían tres reintentos por cada cancelación temprana. Es
      // seguro por el guardia de C17: un `crear` que corra después ve el turno
      // cancelado y no escribe nada.
      const turnoId = await nuevoTurno({ estado: 'cancelado' });
      const calendario = calendarioFalso();

      const resultado = await borrarEventoDelTurno({ db: prisma, calendario }, { turnoId });

      expect(resultado).toEqual({ borrado: 'no', motivo: 'nunca-hubo-evento' });
      expect(calendario.listarEventos).toHaveBeenCalledTimes(1);
      expect(calendario.borrarEvento).not.toHaveBeenCalled();
    });

    pruebaConBase('un 404 es el evento que el barbero borró a mano: cumplido', async () => {
      const turnoId = await nuevoTurno({ estado: 'cancelado', googleEventId: 'evt-1' });
      const calendario = calendarioFalso({
        alBorrar: async () => {
          throw new ErrorDeGoogleCalendar('no se pudo borrar el evento [404]', { codigo: 404 });
        },
      });

      const resultado = await borrarEventoDelTurno({ db: prisma, calendario }, { turnoId });

      expect(resultado).toEqual({ borrado: 'ya-no-estaba', eventId: 'evt-1' });
      expect(await guardado(turnoId)).toBeNull();
    });

    pruebaConBase('y un 410 cuenta igual: el evento ya estaba borrado', async () => {
      // No está medido —D3 midió un borrado, no dos—: se maneja a propósito,
      // porque para nosotros 404 y 410 dicen lo mismo.
      const turnoId = await nuevoTurno({ estado: 'cancelado', googleEventId: 'evt-1' });
      const calendario = calendarioFalso({
        alBorrar: async () => {
          throw new ErrorDeGoogleCalendar('no se pudo borrar el evento [410]', { codigo: 410 });
        },
      });

      const resultado = await borrarEventoDelTurno({ db: prisma, calendario }, { turnoId });

      expect(resultado).toEqual({ borrado: 'ya-no-estaba', eventId: 'evt-1' });
      expect(await guardado(turnoId)).toBeNull();
    });

    pruebaConBase('un 403 propaga: la autorización revocada no es un evento borrado', async () => {
      // RF-1.4: un 403 sobre el calendario es la cara de la autorización que el
      // barbero sacó, y tiene que quedar en los fallidos con el turno adentro.
      const turnoId = await nuevoTurno({ estado: 'cancelado', googleEventId: 'evt-1' });
      const calendario = calendarioFalso({
        alBorrar: async () => {
          throw new ErrorDeGoogleCalendar('no se pudo borrar el evento [403]', { codigo: 403 });
        },
      });

      await expect(
        borrarEventoDelTurno({ db: prisma, calendario }, { turnoId }),
      ).rejects.toBeInstanceOf(ErrorDeGoogleCalendar);
      // No se limpia la columna: el evento sigue allá.
      expect(await guardado(turnoId)).toBe('evt-1');
    });

    pruebaConBase('un turno que ya no existe tira', async () => {
      const calendario = calendarioFalso();

      await expect(
        borrarEventoDelTurno({ db: prisma, calendario }, { turnoId: 'no-existe' }),
      ).rejects.toThrow();
    });
  });
});
