import type { calendar_v3 } from 'googleapis';
import { describe, expect, it } from 'vitest';
import {
  CLAVE_DE_LA_MARCA_PROPIA,
  ErrorDeEventoIlegible,
  LARGO_MAXIMO_DE_CLAVE,
  TIPOS_QUE_OCUPAN_POR_OMISION,
  intervalosQueOcupan,
  leerEvento,
} from '../../src/calendar/evento';

const ZONA = 'America/Argentina/Cordoba';

const contexto = { zona: ZONA, tiposQueOcupan: TIPOS_QUE_OCUPAN_POR_OMISION };

function conHora(inicio: string, fin: string): calendar_v3.Schema$Event {
  return { id: 'con-hora', summary: 'Corte', start: { dateTime: inicio }, end: { dateTime: fin } };
}

function diaCompleto(inicio: string, fin: string): calendar_v3.Schema$Event {
  return { id: 'dia-completo', summary: 'Cerrado', start: { date: inicio }, end: { date: fin } };
}

function propio(turnoId: string): calendar_v3.Schema$Event {
  return {
    ...conHora('2026-12-02T14:00:00-03:00', '2026-12-02T14:40:00-03:00'),
    extendedProperties: { private: { [CLAVE_DE_LA_MARCA_PROPIA]: turnoId } },
  };
}

describe('leerEvento — el cumpleaños que cerraba la barbería', () => {
  it('un evento de día completo con eventType birthday no ocupa nada', () => {
    const cumpleanios: calendar_v3.Schema$Event = {
      ...diaCompleto('2026-12-02', '2026-12-03'),
      summary: 'Cumpleaños de Juan',
      eventType: 'birthday',
    };

    const lectura = leerEvento(cumpleanios, contexto);

    expect(lectura).toEqual({ ocupa: false, motivo: 'tipo-que-no-ocupa' });
  });

  it('el mismo evento sin el eventType sí cerraría el día: el tipo es lo único que lo salva', () => {
    const lectura = leerEvento(diaCompleto('2026-12-02', '2026-12-03'), contexto);

    expect(lectura.ocupa).toBe(true);
  });
});

describe('leerEvento — transparency (RF-3.8)', () => {
  it('transparent no ocupa: es un rato que el barbero marcó disponible a propósito', () => {
    const evento = {
      ...conHora('2026-12-02T14:00:00-03:00', '2026-12-02T15:00:00-03:00'),
      transparency: 'transparent',
    };

    expect(leerEvento(evento, contexto)).toEqual({ ocupa: false, motivo: 'no-bloquea' });
  });

  it('ausente SÍ ocupa, que es lo que devuelve la API cuando nadie lo fijó', () => {
    const evento = conHora('2026-12-02T14:00:00-03:00', '2026-12-02T15:00:00-03:00');

    expect(evento.transparency).toBeUndefined();
    expect(leerEvento(evento, contexto).ocupa).toBe(true);
  });

  it('opaque explícito ocupa', () => {
    const evento = {
      ...conHora('2026-12-02T14:00:00-03:00', '2026-12-02T15:00:00-03:00'),
      transparency: 'opaque',
    };

    expect(leerEvento(evento, contexto).ocupa).toBe(true);
  });
});

describe('leerEvento — eventType (RF-3.9)', () => {
  it.each(['birthday', 'workingLocation', 'fromGmail'])('%s no ocupa', (tipo) => {
    const evento = {
      ...conHora('2026-12-02T14:00:00-03:00', '2026-12-02T15:00:00-03:00'),
      eventType: tipo,
    };

    expect(leerEvento(evento, contexto)).toEqual({ ocupa: false, motivo: 'tipo-que-no-ocupa' });
  });

  it.each(['default', 'outOfOffice', 'focusTime'])('%s ocupa con la lista por omisión', (tipo) => {
    const evento = {
      ...conHora('2026-12-02T14:00:00-03:00', '2026-12-02T15:00:00-03:00'),
      eventType: tipo,
    };

    expect(leerEvento(evento, contexto).ocupa).toBe(true);
  });

  it('un eventType ausente se trata como default y ocupa', () => {
    const evento = conHora('2026-12-02T14:00:00-03:00', '2026-12-02T15:00:00-03:00');

    expect(evento.eventType).toBeUndefined();
    expect(leerEvento(evento, contexto).ocupa).toBe(true);
  });

  it('un eventType que Google todavía no inventó ocupa: ante la duda, no vender', () => {
    const evento = {
      ...conHora('2026-12-02T14:00:00-03:00', '2026-12-02T15:00:00-03:00'),
      eventType: 'loQueGoogleAgregueElAnioQueViene',
    };

    expect(leerEvento(evento, contexto).ocupa).toBe(true);
  });

  it('la lista es un dato de la barbería y no una constante nuestra (RNF-3)', () => {
    const evento = {
      ...conHora('2026-12-02T14:00:00-03:00', '2026-12-02T15:00:00-03:00'),
      eventType: 'outOfOffice',
    };

    expect(leerEvento(evento, contexto).ocupa).toBe(true);
    expect(leerEvento(evento, { zona: ZONA, tiposQueOcupan: ['default'] })).toEqual({
      ocupa: false,
      motivo: 'tipo-que-no-ocupa',
    });
  });

  it('con una lista vacía no ocupa nada, porque la barbería lo pidió así', () => {
    const evento = conHora('2026-12-02T14:00:00-03:00', '2026-12-02T15:00:00-03:00');

    expect(leerEvento(evento, { zona: ZONA, tiposQueOcupan: [] }).ocupa).toBe(false);
  });
});

describe('leerEvento — los eventos propios (RF-3.4)', () => {
  it('un evento con nuestra marca no cuenta como ocupación externa', () => {
    expect(leerEvento(propio('5f1c9e6a-0000-4000-8000-000000000001'), contexto)).toEqual({
      ocupa: false,
      motivo: 'propio',
    });
  });

  it('una propiedad privada ajena no lo vuelve propio: Fresha también usa propiedades privadas', () => {
    const deFresha: calendar_v3.Schema$Event = {
      ...conHora('2026-12-04T13:00:00-03:00', '2026-12-04T13:55:00-03:00'),
      summary: 'Fresha Blocked Time',
      extendedProperties: { private: { fresha_origin: 'true' } },
    };

    expect(leerEvento(deFresha, contexto).ocupa).toBe(true);
  });

  it('una marca vacía no alcanza', () => {
    expect(leerEvento(propio(''), contexto).ocupa).toBe(true);
  });

  it('propio gana sobre los otros tres descartes, que es el orden del plan', () => {
    const todoJunto: calendar_v3.Schema$Event = {
      ...propio('5f1c9e6a-0000-4000-8000-000000000002'),
      transparency: 'transparent',
      eventType: 'birthday',
      status: 'cancelled',
    };

    expect(leerEvento(todoJunto, contexto)).toEqual({ ocupa: false, motivo: 'propio' });
  });

  it('la clave de la marca es corta, porque una clave larga no falla: desaparece', () => {
    expect(CLAVE_DE_LA_MARCA_PROPIA.length).toBeLessThan(LARGO_MAXIMO_DE_CLAVE);
  });
});

describe('leerEvento — cancelados', () => {
  it('un cancelado no ocupa, aunque por omisión Google no los manda', () => {
    const evento = {
      ...conHora('2026-12-02T14:00:00-03:00', '2026-12-02T15:00:00-03:00'),
      status: 'cancelled',
    };

    expect(leerEvento(evento, contexto)).toEqual({ ocupa: false, motivo: 'cancelado' });
  });

  it.each(['confirmed', 'tentative'])(
    '%s ocupa: un turno a confirmar igual tapa la silla',
    (status) => {
      const evento = {
        ...conHora('2026-12-02T14:00:00-03:00', '2026-12-02T15:00:00-03:00'),
        status,
      };

      expect(leerEvento(evento, contexto).ocupa).toBe(true);
    },
  );
});

describe('leerEvento — el intervalo de un evento con hora', () => {
  it('toma los instantes tal cual, con el offset que vinieron', () => {
    const lectura = leerEvento(
      conHora('2026-12-02T14:00:00-03:00', '2026-12-02T14:40:00-03:00'),
      contexto,
    );

    expect(lectura.ocupa && lectura.intervalo).toEqual({
      inicio: new Date('2026-12-02T17:00:00.000Z'),
      fin: new Date('2026-12-02T17:40:00.000Z'),
    });
  });

  it('un bloqueo de Fresha de 55 minutos mide 55 minutos, no el bloque de 40', () => {
    const lectura = leerEvento(conHora('2026-12-04T16:00:00Z', '2026-12-04T16:55:00Z'), contexto);
    const intervalo = lectura.ocupa ? lectura.intervalo : null;

    expect(intervalo).not.toBeNull();
    expect((intervalo!.fin.getTime() - intervalo!.inicio.getTime()) / 60_000).toBe(55);
  });

  it('un evento de duración cero no es ilegible: simplemente no toca ningún bloque', () => {
    const lectura = leerEvento(conHora('2026-12-02T17:00:00Z', '2026-12-02T17:00:00Z'), contexto);

    expect(lectura.ocupa).toBe(true);
  });
});

describe('leerEvento — el intervalo de un día completo (RF-3.3)', () => {
  it('del 2 al 3 ocupa UN día: el fin es exclusivo', () => {
    const lectura = leerEvento(diaCompleto('2026-12-02', '2026-12-03'), contexto);

    expect(lectura.ocupa && lectura.intervalo).toEqual({
      inicio: new Date('2026-12-02T03:00:00.000Z'),
      fin: new Date('2026-12-03T03:00:00.000Z'),
    });
  });

  it('las 24 horas justas, y no 48', () => {
    const lectura = leerEvento(diaCompleto('2026-12-02', '2026-12-03'), contexto);
    const intervalo = lectura.ocupa ? lectura.intervalo : null;

    expect((intervalo!.fin.getTime() - intervalo!.inicio.getTime()) / 3_600_000).toBe(24);
  });

  it('se arma a medianoche en la zona de la barbería y no en UTC', () => {
    const lectura = leerEvento(diaCompleto('2026-12-02', '2026-12-03'), contexto);
    const intervalo = lectura.ocupa ? lectura.intervalo : null;

    expect(intervalo!.inicio.toISOString()).not.toBe('2026-12-02T00:00:00.000Z');
    expect(intervalo!.inicio.toISOString()).toBe('2026-12-02T03:00:00.000Z');
  });

  it('ignora la zona que declara el evento: el calendario de Fresha dice UTC (anexo J)', () => {
    const comoLoManda: calendar_v3.Schema$Event = {
      ...diaCompleto('2026-12-02', '2026-12-03'),
      start: { date: '2026-12-02', timeZone: 'UTC' },
      end: { date: '2026-12-03', timeZone: 'UTC' },
    };

    const lectura = leerEvento(comoLoManda, contexto);

    expect(lectura.ocupa && lectura.intervalo.inicio).toEqual(new Date('2026-12-02T03:00:00.000Z'));
  });

  it('un día cerrado cuya medianoche no existe no voltea la sincronización', () => {
    const enChile = { zona: 'America/Santiago', tiposQueOcupan: TIPOS_QUE_OCUPAN_POR_OMISION };

    const lectura = leerEvento(diaCompleto('2026-09-06', '2026-09-07'), enChile);
    const intervalo = lectura.ocupa ? lectura.intervalo : null;

    expect(intervalo).toEqual({
      inicio: new Date('2026-09-06T04:00:00.000Z'),
      fin: new Date('2026-09-07T03:00:00.000Z'),
    });
    expect((intervalo!.fin.getTime() - intervalo!.inicio.getTime()) / 3_600_000).toBe(23);
  });

  it('unas vacaciones de una semana son un solo intervalo largo', () => {
    const lectura = leerEvento(diaCompleto('2026-12-21', '2026-12-28'), contexto);
    const intervalo = lectura.ocupa ? lectura.intervalo : null;

    expect((intervalo!.fin.getTime() - intervalo!.inicio.getTime()) / 3_600_000).toBe(168);
  });
});

describe('leerEvento — lo que no se puede leer no se saltea: se avisa', () => {
  it('sin start ni end', () => {
    expect(() => leerEvento({ id: 'pelado' }, contexto)).toThrow(ErrorDeEventoIlegible);
  });

  it('mezcla día completo con hora, que la API dice que no puede pasar', () => {
    const mezclado: calendar_v3.Schema$Event = {
      id: 'mezclado',
      start: { date: '2026-12-02' },
      end: { dateTime: '2026-12-02T15:00:00-03:00' },
    };

    expect(() => leerEvento(mezclado, contexto)).toThrow(ErrorDeEventoIlegible);
  });

  it('un dateTime que no se puede parsear', () => {
    expect(() =>
      leerEvento(conHora('el martes a la tarde', '2026-12-02T15:00:00-03:00'), contexto),
    ).toThrow(ErrorDeEventoIlegible);
  });

  it('un fin anterior al inicio', () => {
    expect(() =>
      leerEvento(conHora('2026-12-02T15:00:00Z', '2026-12-02T14:00:00Z'), contexto),
    ).toThrow(ErrorDeEventoIlegible);
  });

  it('el error lleva el id del evento, que es con lo que se lo busca en Google', () => {
    try {
      leerEvento({ id: 'abc123', start: { date: '2026-12-02' } }, contexto);
      expect.unreachable('tenía que tirar');
    } catch (error) {
      expect(error).toBeInstanceOf(ErrorDeEventoIlegible);
      expect((error as ErrorDeEventoIlegible).eventId).toBe('abc123');
      expect((error as ErrorDeEventoIlegible).message).toContain('abc123');
    }
  });

  it('un descarte no necesita un intervalo legible: el cumpleaños pelado no tira', () => {
    const lectura = leerEvento({ id: 'pelado', eventType: 'birthday' }, contexto);

    expect(lectura).toEqual({ ocupa: false, motivo: 'tipo-que-no-ocupa' });
  });
});

describe('intervalosQueOcupan', () => {
  it('devuelve solo los intervalos de los que ocupan', () => {
    const eventos: calendar_v3.Schema$Event[] = [
      conHora('2026-12-02T17:00:00Z', '2026-12-02T17:40:00Z'),
      { ...conHora('2026-12-02T18:00:00Z', '2026-12-02T19:00:00Z'), eventType: 'birthday' },
      propio('5f1c9e6a-0000-4000-8000-000000000003'),
      conHora('2026-12-03T17:00:00Z', '2026-12-03T17:40:00Z'),
    ];

    expect(intervalosQueOcupan(eventos, contexto)).toEqual([
      { inicio: new Date('2026-12-02T17:00:00Z'), fin: new Date('2026-12-02T17:40:00Z') },
      { inicio: new Date('2026-12-03T17:00:00Z'), fin: new Date('2026-12-03T17:40:00Z') },
    ]);
  });

  it('con una lista vacía devuelve una lista vacía', () => {
    expect(intervalosQueOcupan([], contexto)).toEqual([]);
  });

  it('un evento ilegible corta la lista entera en vez de devolverla a medias', () => {
    const eventos: calendar_v3.Schema$Event[] = [
      conHora('2026-12-02T17:00:00Z', '2026-12-02T17:40:00Z'),
      { id: 'roto', start: { date: '2026-12-02' }, end: { dateTime: '2026-12-02T15:00:00Z' } },
    ];

    expect(() => intervalosQueOcupan(eventos, contexto)).toThrow(ErrorDeEventoIlegible);
  });
});
