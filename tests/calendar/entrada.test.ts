import { describe, expect, it } from 'vitest';
import {
  DIAS_POR_OMISION,
  OPCION_DEL_CALENDARIO_DE_PRUEBA,
  interpretarArgumentosDeEspionaje,
  interpretarArgumentosDeVerificacion,
} from '../../src/calendar/entrada';

const ID = 'prueba@group.calendar.google.com';

describe('interpretarArgumentosDeVerificacion', () => {
  it('se niega a correr sin calendario, porque escribe y borra eventos', () => {
    const leido = interpretarArgumentosDeVerificacion([]);

    expect(leido.ok).toBe(false);
    expect(leido.ok === false && leido.error).toContain(OPCION_DEL_CALENDARIO_DE_PRUEBA);
  });

  it('acepta el calendario de prueba', () => {
    const leido = interpretarArgumentosDeVerificacion([OPCION_DEL_CALENDARIO_DE_PRUEBA, ID]);

    expect(leido).toEqual({ ok: true, opciones: { calendarId: ID } });
  });

  it('no acepta --calendario a secas: el nombre largo es la barrera', () => {
    const leido = interpretarArgumentosDeVerificacion(['--calendario', ID]);

    expect(leido.ok).toBe(false);
    expect(leido.ok === false && leido.error).toContain(OPCION_DEL_CALENDARIO_DE_PRUEBA);
  });

  it('avisa si a la opción le falta el valor', () => {
    const leido = interpretarArgumentosDeVerificacion([OPCION_DEL_CALENDARIO_DE_PRUEBA]);

    expect(leido.ok).toBe(false);
    expect(leido.ok === false && leido.error).toMatch(/falta el valor/i);
  });

  it('no toma la opción siguiente como valor', () => {
    const leido = interpretarArgumentosDeVerificacion([
      OPCION_DEL_CALENDARIO_DE_PRUEBA,
      '--otra-cosa',
    ]);

    expect(leido.ok).toBe(false);
  });

  it('rechaza un argumento que no entiende', () => {
    const leido = interpretarArgumentosDeVerificacion([
      OPCION_DEL_CALENDARIO_DE_PRUEBA,
      ID,
      '--borrar-todo',
    ]);

    expect(leido.ok).toBe(false);
    expect(leido.ok === false && leido.error).toContain('--borrar-todo');
  });
});

describe('interpretarArgumentosDeEspionaje', () => {
  it('exige un calendario', () => {
    const leido = interpretarArgumentosDeEspionaje([]);

    expect(leido.ok).toBe(false);
    expect(leido.ok === false && leido.error).toContain('--calendario');
  });

  it('con --calendario alcanza, porque solo lee', () => {
    const leido = interpretarArgumentosDeEspionaje(['--calendario', ID]);

    expect(leido).toEqual({ ok: true, opciones: { calendarId: ID, dias: DIAS_POR_OMISION } });
  });

  it('acepta cuántos días mirar', () => {
    const leido = interpretarArgumentosDeEspionaje(['--calendario', ID, '--dias', '3']);

    expect(leido).toEqual({ ok: true, opciones: { calendarId: ID, dias: 3 } });
  });

  it('rechaza unos días que no son un número entero positivo', () => {
    for (const valor of ['cero', '0', '-2', '1.5']) {
      const leido = interpretarArgumentosDeEspionaje(['--calendario', ID, '--dias', valor]);

      expect(leido.ok, `--dias ${valor} debería rechazarse`).toBe(false);
    }
  });

  it('rechaza un argumento que no entiende', () => {
    const leido = interpretarArgumentosDeEspionaje(['--calendario', ID, '--escribir']);

    expect(leido.ok).toBe(false);
    expect(leido.ok === false && leido.error).toContain('--escribir');
  });
});
