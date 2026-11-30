import type { calendar_v3 } from 'googleapis';
import { describe, expect, it, vi } from 'vitest';
import {
  ALCANCE,
  ErrorDeGoogleCalendar,
  MAXIMO_POR_PAGINA,
  TIMEOUT_MILISEGUNDOS,
  crearClienteDeCalendario,
  crearEventosDeGoogle,
  type EventosDeGoogle,
} from '../../src/calendar/google.client';

const CALENDARIO = 'prueba@group.calendar.google.com';
const DESDE = new Date('2026-12-01T03:00:00.000Z');
const HASTA = new Date('2026-12-16T03:00:00.000Z');

function evento(id: string): calendar_v3.Schema$Event {
  return { id, summary: `evento ${id}`, status: 'confirmed' };
}

type Respuesta = { data: calendar_v3.Schema$Events };

function listaQueDevuelve(...paginas: (Respuesta | Error)[]) {
  const list = vi.fn(async (_parametros: calendar_v3.Params$Resource$Events$List) => {
    const pagina = paginas.shift();
    if (pagina === undefined) throw new Error('se pidió una página más de las pactadas');
    if (pagina instanceof Error) throw pagina;
    return pagina;
  });

  return {
    list,
    pedidos: () => list.mock.calls.map((llamada) => llamada[0]),
    llamadas: () => list.mock.calls.length,
  };
}

function clienteCon(eventos: Partial<EventosDeGoogle> & { update?: unknown }) {
  return crearClienteDeCalendario({ eventos: eventos as unknown as EventosDeGoogle });
}

function pagina(eventos: calendar_v3.Schema$Event[], siguiente?: string): Respuesta {
  return { data: { items: eventos, nextPageToken: siguiente } };
}

describe('crearClienteDeCalendario — listarEventos', () => {
  it('pide las repeticiones expandidas en instancias', async () => {
    const lista = listaQueDevuelve(pagina([evento('a')]));

    await clienteCon({ list: lista.list }).listarEventos({
      calendarId: CALENDARIO,
      desde: DESDE,
      hasta: HASTA,
    });

    expect(lista.pedidos()[0]).toMatchObject({ singleEvents: true });
  });

  it('manda el rango en ISO y el tope de resultados', async () => {
    const lista = listaQueDevuelve(pagina([]));

    await clienteCon({ list: lista.list }).listarEventos({
      calendarId: CALENDARIO,
      desde: DESDE,
      hasta: HASTA,
    });

    expect(lista.pedidos()[0]).toMatchObject({
      calendarId: CALENDARIO,
      timeMin: DESDE.toISOString(),
      timeMax: HASTA.toISOString(),
      maxResults: MAXIMO_POR_PAGINA,
    });
  });

  it('no pide orden, que no hace falta y ata las manos', async () => {
    const lista = listaQueDevuelve(pagina([]));

    await clienteCon({ list: lista.list }).listarEventos({
      calendarId: CALENDARIO,
      desde: DESDE,
      hasta: HASTA,
    });

    expect(lista.pedidos()[0]).not.toHaveProperty('orderBy');
  });

  it('trae todas las páginas y devuelve los eventos de todas', async () => {
    const lista = listaQueDevuelve(
      pagina([evento('a'), evento('b')], 'token-2'),
      pagina([evento('c')]),
    );

    const eventos = await clienteCon({ list: lista.list }).listarEventos({
      calendarId: CALENDARIO,
      desde: DESDE,
      hasta: HASTA,
    });

    expect(lista.llamadas()).toBe(2);
    expect(lista.pedidos()[0]).not.toHaveProperty('pageToken');
    expect(lista.pedidos()[1]).toMatchObject({ pageToken: 'token-2' });
    expect(eventos.map((e) => e.id)).toEqual(['a', 'b', 'c']);
  });

  it('si una página falla no devuelve las anteriores: tira', async () => {
    const lista = listaQueDevuelve(
      pagina([evento('a')], 'token-2'),
      Object.assign(new Error('timeout'), { code: 500 }),
    );

    await expect(
      clienteCon({ list: lista.list }).listarEventos({
        calendarId: CALENDARIO,
        desde: DESDE,
        hasta: HASTA,
      }),
    ).rejects.toThrow(ErrorDeGoogleCalendar);

    expect(lista.llamadas()).toBe(2);
  });

  it('filtra por la marca propia cuando se le pide', async () => {
    const lista = listaQueDevuelve(pagina([]));

    await clienteCon({ list: lista.list }).listarEventos({
      calendarId: CALENDARIO,
      desde: DESDE,
      hasta: HASTA,
      propiedadPrivada: 'turnoId=abc',
    });

    expect(lista.pedidos()[0]).toMatchObject({ privateExtendedProperty: ['turnoId=abc'] });
  });

  it('con una página vacía devuelve una lista vacía y no tira', async () => {
    const lista = listaQueDevuelve({ data: {} });

    const eventos = await clienteCon({ list: lista.list }).listarEventos({
      calendarId: CALENDARIO,
      desde: DESDE,
      hasta: HASTA,
    });

    expect(eventos).toEqual([]);
  });
});

describe('crearClienteDeCalendario — escrituras', () => {
  it('crea el evento con la versión de etiquetas que respeta el color', async () => {
    const insert = vi.fn(async (_p: calendar_v3.Params$Resource$Events$Insert) => ({
      data: { id: 'evento-nuevo' },
    }));

    const id = await clienteCon({ insert }).crearEvento({
      calendarId: CALENDARIO,
      evento: { summary: 'Corte — Carlos' },
    });

    expect(id).toBe('evento-nuevo');
    expect(insert.mock.calls[0][0]).toMatchObject({
      calendarId: CALENDARIO,
      eventLabelVersion: 0,
      requestBody: { summary: 'Corte — Carlos' },
    });
  });

  it('tira si Google no devuelve el id del evento creado', async () => {
    const insert = vi.fn(async (_p: calendar_v3.Params$Resource$Events$Insert) => ({ data: {} }));

    await expect(
      clienteCon({ insert }).crearEvento({ calendarId: CALENDARIO, evento: {} }),
    ).rejects.toThrow(ErrorDeGoogleCalendar);
  });

  it('actualiza con patch y no con update, para no pisar lo que no manda', async () => {
    const patch = vi.fn(async (_p: calendar_v3.Params$Resource$Events$Patch) => ({
      data: { id: 'evento-1' },
    }));
    const update = vi.fn(async () => ({ data: { id: 'evento-1' } }));

    await clienteCon({ patch, update }).actualizarEvento({
      calendarId: CALENDARIO,
      eventId: 'evento-1',
      cambios: { summary: 'Corte — Carlos Pérez' },
    });

    expect(patch).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
    expect(patch.mock.calls[0][0]).toMatchObject({
      calendarId: CALENDARIO,
      eventId: 'evento-1',
      eventLabelVersion: 0,
      requestBody: { summary: 'Corte — Carlos Pérez' },
    });
  });

  it('borra por id', async () => {
    const borrar = vi.fn(async (_p: calendar_v3.Params$Resource$Events$Delete) => ({ data: {} }));

    await clienteCon({ delete: borrar }).borrarEvento({
      calendarId: CALENDARIO,
      eventId: 'evento-1',
    });

    expect(borrar.mock.calls[0][0]).toMatchObject({
      calendarId: CALENDARIO,
      eventId: 'evento-1',
    });
  });
});

describe('ErrorDeGoogleCalendar', () => {
  it('lleva el código, que es la cara de la autorización perdida', async () => {
    for (const codigo of [403, 404]) {
      const borrar = vi.fn(async () => {
        throw Object.assign(new Error('no'), { code: codigo });
      });

      const error = await clienteCon({ delete: borrar })
        .borrarEvento({ calendarId: CALENDARIO, eventId: 'evento-1' })
        .then(() => null)
        .catch((e: unknown) => e as ErrorDeGoogleCalendar);

      expect(error).toBeInstanceOf(ErrorDeGoogleCalendar);
      expect(error?.codigo).toBe(codigo);
      expect(error?.calendarId).toBe(CALENDARIO);
    }
  });

  it('no decide que un 404 sea éxito: eso es del job que lo llama', async () => {
    const borrar = vi.fn(async () => {
      throw Object.assign(new Error('Not Found'), { code: 404 });
    });

    await expect(
      clienteCon({ delete: borrar }).borrarEvento({
        calendarId: CALENDARIO,
        eventId: 'evento-1',
      }),
    ).rejects.toThrow(ErrorDeGoogleCalendar);
  });

  it('no deja material de la credencial en el mensaje', async () => {
    const CLAVE = '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANfalsa\n-----END PRIVATE KEY-----\n';
    const list = vi.fn(async () => {
      throw Object.assign(new Error(`fallo con la clave ${CLAVE}`), { code: 401 });
    });

    const error = await clienteCon({ list })
      .listarEventos({ calendarId: CALENDARIO, desde: DESDE, hasta: HASTA })
      .then(() => null)
      .catch((e: unknown) => e as ErrorDeGoogleCalendar);

    expect(error).toBeInstanceOf(ErrorDeGoogleCalendar);
    expect(error?.message).not.toContain('MIIEvQIBADANfalsa');
    expect(error?.message).not.toContain('BEGIN PRIVATE KEY');
  });
});

describe('crearEventosDeGoogle', () => {
  it('se construye sin ninguna variable de entorno puesta', () => {
    const eventos = crearEventosDeGoogle({
      email: 'cuenta@proyecto.iam.gserviceaccount.com',
      clavePrivada: '-----BEGIN PRIVATE KEY-----\nfalsa\n-----END PRIVATE KEY-----\n',
    });

    expect(typeof eventos.list).toBe('function');
    expect(typeof eventos.insert).toBe('function');
    expect(typeof eventos.patch).toBe('function');
    expect(typeof eventos.delete).toBe('function');
  });

  it('pide el alcance de calendario y nada más', () => {
    expect(ALCANCE).toEqual(['https://www.googleapis.com/auth/calendar']);
  });

  it('tiene un tiempo máximo de espera propio', () => {
    expect(TIMEOUT_MILISEGUNDOS).toBeGreaterThan(0);
  });
});
