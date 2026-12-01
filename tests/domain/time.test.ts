import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { Settings } from 'luxon';
import { afterEach, describe, expect, it } from 'vitest';
import { aLocal, aUtc, comienzoDelDia, diaSemanaLocal, fechasEntre } from '../../src/domain/time';

/**
 * Único lugar del proyecto donde se hace aritmética de fechas con zona nombrada
 * (plan, sección 2). Las fechas de los casos no son inventadas: 2026-10-03 es un
 * sábado y 15:20 es la excepción del afeitado de datos-barberia.md, así que si
 * alguna de estas conversiones se mueve, el turno real se mueve con ella.
 */
const FUNES = 'America/Argentina/Cordoba'; // UTC-3 todo el año
const NUEVA_YORK = 'America/New_York'; // con horario de verano: prueba que el offset no esté fijo
const SANTIAGO = 'America/Santiago'; // salta el horario de verano A la medianoche: ese día no tiene 00:00
const LA_HABANA = 'America/Havana'; // vuelve A la medianoche: ese día tiene dos 00:00

describe('aUtc', () => {
  it('convierte un horario de la grilla al instante en UTC', () => {
    // Sábado 15:20 en Funes, la excepción del afeitado.
    expect(aUtc('2026-10-03', '15:20', FUNES).toISOString()).toBe('2026-10-03T18:20:00.000Z');
  });

  it('convierte el primer turno del día', () => {
    expect(aUtc('2026-10-06', '09:20', FUNES).toISOString()).toBe('2026-10-06T12:20:00.000Z');
  });

  it('rechaza una zona que no existe', () => {
    expect(() => aUtc('2026-10-03', '15:20', 'Nada/Nada')).toThrow(/zona/i);
  });

  it('rechaza una fecha imposible', () => {
    expect(() => aUtc('2026-13-45', '15:20', FUNES)).toThrow();
  });

  it('rechaza una hora imposible', () => {
    expect(() => aUtc('2026-10-03', '99:99', FUNES)).toThrow();
  });

  // Si entrara un formato distinto, luxon lo interpretaría a su manera y
  // devolvería un instante plausible pero equivocado, que es peor que un error.
  it('rechaza formatos que no sean YYYY-MM-DD y HH:mm', () => {
    expect(() => aUtc('3/10/2026', '15:20', FUNES)).toThrow(/YYYY-MM-DD/);
    expect(() => aUtc('2026-10-03', '9:20', FUNES)).toThrow(/HH:mm/);
    expect(() => aUtc('2026-10-03', '15:20:00', FUNES)).toThrow(/HH:mm/);
  });
});

describe('aLocal', () => {
  it('devuelve fecha, hora y día de la semana en la zona de la barbería', () => {
    expect(aLocal(new Date('2026-10-03T18:20:00.000Z'), FUNES)).toEqual({
      fecha: '2026-10-03',
      hora: '15:20',
      diaSemana: 6,
    });
  });

  it('escribe la hora con dos dígitos', () => {
    // '9:20' no entra en la grilla ni se compara contra HorarioServicio.hora.
    expect(aLocal(new Date('2026-10-06T12:20:00.000Z'), FUNES).hora).toBe('09:20');
  });

  it('rechaza una fecha inválida', () => {
    expect(() => aLocal(new Date('no es una fecha'), FUNES)).toThrow();
  });

  it('rechaza una zona que no existe', () => {
    expect(() => aLocal(new Date('2026-10-03T18:20:00.000Z'), 'Nada/Nada')).toThrow(/zona/i);
  });
});

describe('ida y vuelta local-UTC', () => {
  // Horarios reales de la grilla de 40 minutos desde las 09:20.
  const horarios: Array<[string, string]> = [
    ['2026-10-03', '09:20'],
    ['2026-10-03', '12:00'],
    ['2026-10-03', '14:00'],
    ['2026-10-03', '15:20'],
    ['2026-10-07', '10:00'],
    ['2026-01-15', '11:20'], // verano del hemisferio sur
    ['2026-07-15', '11:20'], // invierno
  ];

  it.each(horarios)('%s %s vuelve igual después de ir y volver', (fecha, hora) => {
    const local = aLocal(aUtc(fecha, hora, FUNES), FUNES);
    expect(local.fecha).toBe(fecha);
    expect(local.hora).toBe(hora);
  });

  it('un instante vuelve al mismo instante', () => {
    const instante = new Date('2026-10-03T18:20:00.000Z');
    const local = aLocal(instante, FUNES);
    expect(aUtc(local.fecha, local.hora, FUNES).toISOString()).toBe(instante.toISOString());
  });
});

describe('cambio de día por el offset', () => {
  it('una hora de la tarde local cae al día siguiente en UTC', () => {
    expect(aUtc('2026-10-03', '21:00', FUNES).toISOString()).toBe('2026-10-04T00:00:00.000Z');
  });

  it('una hora temprana en UTC cae al día anterior en local', () => {
    expect(aLocal(new Date('2026-10-03T02:00:00.000Z'), FUNES)).toEqual({
      fecha: '2026-10-02',
      hora: '23:00',
      diaSemana: 5,
    });
  });

  // Es el caso que rompería la excepción del afeitado: ese instante es sábado en
  // UTC y viernes en Funes, y los horarios se buscan por el día local.
  it('el día de la semana sigue a la fecha local, no a la de UTC', () => {
    const instante = new Date('2026-10-03T02:00:00.000Z'); // sábado en UTC
    expect(aLocal(instante, FUNES).diaSemana).toBe(5); // viernes en Funes
  });
});

describe('diaSemanaLocal', () => {
  // La convención es la de HorarioServicio.diaSemana: 0 domingo, 6 sábado.
  // luxon numera 1 lunes, 7 domingo, así que acá vive la traducción.
  const semana: Array<[string, number]> = [
    ['2026-10-04', 0], // domingo
    ['2026-10-05', 1], // lunes
    ['2026-10-06', 2], // martes
    ['2026-10-07', 3], // miércoles
    ['2026-10-08', 4], // jueves
    ['2026-10-09', 5], // viernes
    ['2026-10-10', 6], // sábado
  ];

  it.each(semana)('%s es el día %i', (fecha, esperado) => {
    expect(diaSemanaLocal(fecha, FUNES)).toBe(esperado);
  });

  it('coincide con el día que devuelve aLocal', () => {
    for (const [fecha, esperado] of semana) {
      expect(aLocal(aUtc(fecha, '12:00', FUNES), FUNES).diaSemana).toBe(esperado);
    }
  });
});

describe('zonas con horario de verano', () => {
  it('la zona del piloto tiene el mismo offset en enero y en julio', () => {
    expect(aUtc('2026-01-15', '12:00', FUNES).toISOString()).toBe('2026-01-15T15:00:00.000Z');
    expect(aUtc('2026-07-15', '12:00', FUNES).toISOString()).toBe('2026-07-15T15:00:00.000Z');
  });

  // Multi-tenant desde el día uno: la segunda barbería puede estar en una zona
  // que sí cambia de offset, y entonces el offset no se puede dar por fijo.
  it('no asume un offset fijo', () => {
    expect(aUtc('2026-03-08', '01:30', NUEVA_YORK).toISOString()).toBe('2026-03-08T06:30:00.000Z');
    expect(aUtc('2026-03-08', '03:30', NUEVA_YORK).toISOString()).toBe('2026-03-08T07:30:00.000Z');
  });

  // luxon, por su cuenta, corre esa hora a las 03:30 y la declara válida. Dejarlo
  // pasar agendaría el turno a una hora que el barbero nunca declaró.
  it('rechaza una hora local que el salto de horario de verano se saltea', () => {
    expect(() => aUtc('2026-03-08', '02:30', NUEVA_YORK)).toThrow(/no existe/i);
  });

  // El reloj del proceso se fija a los dos lados de la transición, y es el
  // punto del caso: `fromISO` resuelve una hora ambigua con el offset que la
  // zona tiene al momento de correr, así que esta misma afirmación pasaba en
  // octubre y fallaba en noviembre —en una barbería de esa zona, el mismo
  // "01:30" se habría guardado una hora corrido según cuándo se lo agendó—.
  it('en una hora ambigua toma la primera de las dos ocurrencias, corra cuando corra', () => {
    for (const hoy of ['2026-10-29T12:00:00.000Z', '2026-11-02T12:00:00.000Z']) {
      Settings.now = () => new Date(hoy).getTime();

      const instante = aUtc('2026-11-01', '01:30', NUEVA_YORK);
      expect(instante.toISOString()).toBe('2026-11-01T05:30:00.000Z');
      expect(aLocal(instante, NUEVA_YORK).hora).toBe('01:30');
    }
  });

  // Un `Settings.now` que quede pisado le cambiaría el "ahora" a cualquier test
  // que corra después en este mismo worker.
  afterEach(() => {
    Settings.now = () => Date.now();
  });
});

describe('comienzoDelDia', () => {
  it('es la medianoche local, que en la zona del piloto son las 03:00 UTC', () => {
    expect(comienzoDelDia('2026-12-02', FUNES).toISOString()).toBe('2026-12-02T03:00:00.000Z');
  });

  it('dos días seguidos miden 24 horas en una zona sin horario de verano', () => {
    const horas =
      (comienzoDelDia('2026-12-03', FUNES).getTime() -
        comienzoDelDia('2026-12-02', FUNES).getTime()) /
      3_600_000;

    expect(horas).toBe(24);
  });

  // Acá está la diferencia con `aUtc`, y es a propósito. En Santiago el reloj
  // salta de 00:00 a 01:00 el 2026-09-06, así que esa medianoche no existe:
  // `aUtc` lanza, porque una hora declarada que no existe es un turno mal
  // agendado. Un día cerrado, en cambio, empieza cuando empieza, y lanzar acá
  // voltearía el ciclo de sincronización entero por un feriado.
  it('cuando la medianoche no existe toma el primer instante que sí', () => {
    expect(() => aUtc('2026-09-06', '00:00', SANTIAGO)).toThrow(/no existe/i);

    expect(comienzoDelDia('2026-09-06', SANTIAGO).toISOString()).toBe('2026-09-06T04:00:00.000Z');
    expect(aLocal(comienzoDelDia('2026-09-06', SANTIAGO), SANTIAGO).hora).toBe('01:00');
  });

  it('ese día mide 23 horas, que es lo que de verdad mide', () => {
    const horas =
      (comienzoDelDia('2026-09-07', SANTIAGO).getTime() -
        comienzoDelDia('2026-09-06', SANTIAGO).getTime()) /
      3_600_000;

    expect(horas).toBe(23);
  });

  // En La Habana el reloj vuelve de 01:00 a 00:00 el 2026-11-01, así que esa
  // medianoche ocurre dos veces. `startOf('day')` de luxon devuelve la segunda,
  // y con esa quedaría una hora del día cerrado contando como libre.
  it('cuando la medianoche ocurre dos veces toma la primera', () => {
    expect(comienzoDelDia('2026-11-01', LA_HABANA).toISOString()).toBe('2026-11-01T04:00:00.000Z');
  });

  it('ese día mide 25 horas', () => {
    const horas =
      (comienzoDelDia('2026-11-02', LA_HABANA).getTime() -
        comienzoDelDia('2026-11-01', LA_HABANA).getTime()) /
      3_600_000;

    expect(horas).toBe(25);
  });

  it('exige el formato de fecha, igual que el resto del módulo', () => {
    expect(() => comienzoDelDia('2026-12-2', FUNES)).toThrow(/YYYY-MM-DD/);
  });

  it('avisa si la zona no existe', () => {
    expect(() => comienzoDelDia('2026-12-02', 'America/Ninguna_Parte')).toThrow(/Ninguna_Parte/);
  });
});

describe('fechasEntre', () => {
  it('enumera las fechas locales que cubre el intervalo, con los extremos', () => {
    expect(
      fechasEntre(
        new Date('2026-10-06T12:20:00.000Z'), // martes 09:20 local
        new Date('2026-10-08T12:20:00.000Z'), // jueves 09:20 local
        FUNES,
      ),
    ).toEqual(['2026-10-06', '2026-10-07', '2026-10-08']);
  });

  it('un intervalo dentro del mismo día local devuelve una sola fecha', () => {
    expect(
      fechasEntre(
        new Date('2026-10-06T12:20:00.000Z'),
        new Date('2026-10-06T20:00:00.000Z'),
        FUNES,
      ),
    ).toEqual(['2026-10-06']);
  });

  // Los dos instantes son del 4 de octubre en UTC y del 3 en Funes. Contar por la
  // fecha de UTC daría el día equivocado, y con él los horarios de otro día.
  it('cuenta los días por la fecha local, no por la de UTC', () => {
    expect(
      fechasEntre(
        new Date('2026-10-04T00:30:00.000Z'), // sábado 21:30 local
        new Date('2026-10-04T02:00:00.000Z'), // sábado 23:00 local
        FUNES,
      ),
    ).toEqual(['2026-10-03']);
  });

  it('la ventana de reserva de 14 días del piloto cubre 15 fechas', () => {
    const desde = aUtc('2026-10-06', '10:00', FUNES);
    const hasta = new Date(desde.getTime() + 14 * 24 * 60 * 60 * 1000);
    const fechas = fechasEntre(desde, hasta, FUNES);
    expect(fechas).toHaveLength(15);
    expect(fechas[0]).toBe('2026-10-06');
    expect(fechas[14]).toBe('2026-10-20');
  });

  it('devuelve vacío si el final es anterior al principio', () => {
    expect(
      fechasEntre(
        new Date('2026-10-08T12:00:00.000Z'),
        new Date('2026-10-06T12:00:00.000Z'),
        FUNES,
      ),
    ).toEqual([]);
  });

  it('rechaza una zona que no existe', () => {
    expect(() =>
      fechasEntre(
        new Date('2026-10-06T12:00:00.000Z'),
        new Date('2026-10-08T12:00:00.000Z'),
        'Nada/Nada',
      ),
    ).toThrow(/zona/i);
  });
});

/**
 * El riesgo que deja la traducción de arriba no es la traducción en sí, que está
 * cubierta: es que alguien más adelante calcule el día de la semana en otro
 * archivo y lo compare contra `HorarioServicio.diaSemana` sin traducir. Eso no
 * explota: deja la agenda corrida un día, con clientes citados un domingo.
 *
 * Esto convierte en algo exigible la regla de AGENTS.md de que time.ts es el
 * único lugar donde se hace aritmética de fechas con zona.
 *
 * Si una tarea futura necesita el día de la semana, la salida no es agregar una
 * excepción acá sino exponer lo que falte desde time.ts.
 */
describe('nadie calcula el día de la semana fuera de time.ts', () => {
  /** `.weekday` es la numeración de luxon (1 lunes … 7 domingo), que no es la del schema. */
  const NUMERACION_DE_LUXON = /\.weekday\b/;

  /** `getDay()` usa la zona del servidor, que en producción es UTC y no la de la barbería. */
  const DIA_DEL_SERVIDOR = /\.getDay\s*\(/;

  function archivosTs(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entrada) => {
      const ruta = join(dir, entrada.name);
      if (entrada.isDirectory()) return archivosTs(ruta);
      return entrada.name.endsWith('.ts') ? [ruta] : [];
    });
  }

  const raiz = join(process.cwd(), 'src');
  const permitido = join(raiz, 'domain', 'time.ts');

  it.each([
    ['la numeración de luxon', NUMERACION_DE_LUXON],
    ['el día de la semana del servidor', DIA_DEL_SERVIDOR],
  ])('ningún archivo de src/ usa %s', (_que, patron) => {
    const culpables: string[] = [];

    for (const ruta of archivosTs(raiz)) {
      if (ruta === permitido) continue;
      const lineas = readFileSync(ruta, 'utf8').split(/\r?\n/);
      lineas.forEach((linea, i) => {
        if (patron.test(linea)) culpables.push(`${relative(process.cwd(), ruta)}:${i + 1}`);
      });
    }

    expect(
      culpables,
      'el día de la semana se calcula solo en src/domain/time.ts: usá diaSemanaLocal o aLocal',
    ).toEqual([]);
  });
});
