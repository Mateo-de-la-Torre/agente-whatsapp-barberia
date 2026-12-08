import { describe, expect, it } from 'vitest';
import {
  DIAS_POR_OMISION,
  OPCION_DEL_CALENDARIO_DE_PRUEBA,
  interpretarArgumentosDeEspionaje,
  interpretarArgumentosDeIds,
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

describe('interpretarArgumentosDeIds', () => {
  const OTRO = 'fresha@group.calendar.google.com';

  it('se niega a correr sin nada que cargar', () => {
    const leido = interpretarArgumentosDeIds(['--barberia', 'una']);

    expect(leido.ok).toBe(false);
    expect(leido.ok === false && leido.error).toContain('--escritura');
  });

  it('acepta el calendario de escritura solo', () => {
    const leido = interpretarArgumentosDeIds(['--escritura', ID]);

    expect(leido).toEqual({ ok: true, opciones: { barberiaId: null, escritura: ID } });
  });

  it('acepta la lista de lectura separada por comas', () => {
    const leido = interpretarArgumentosDeIds(['--lectura', `${ID},${OTRO}`]);

    expect(leido).toEqual({ ok: true, opciones: { barberiaId: null, lectura: [ID, OTRO] } });
  });

  it('acumula la opción repetida y no repite ids', () => {
    const leido = interpretarArgumentosDeIds(['--lectura', ID, '--lectura', `${OTRO},${ID}`]);

    expect(leido.ok === true && leido.opciones.lectura).toEqual([ID, OTRO]);
  });

  it('recorta los espacios y descarta los huecos de la lista', () => {
    const leido = interpretarArgumentosDeIds(['--lectura', ` ${ID} , , ${OTRO}`]);

    expect(leido.ok === true && leido.opciones.lectura).toEqual([ID, OTRO]);
  });

  it('acepta la barbería por id', () => {
    const leido = interpretarArgumentosDeIds(['--barberia', 'la-del-piloto', '--escritura', ID]);

    expect(leido.ok === true && leido.opciones.barberiaId).toBe('la-del-piloto');
  });

  it('rechaza un id que no parece una dirección de calendario', () => {
    for (const valor of [
      'el calendario del barbero',
      'https://calendar.google.com/calendar/u/0',
      'sin-arroba',
    ]) {
      const leido = interpretarArgumentosDeIds(['--escritura', valor]);

      expect(leido.ok, `--escritura ${valor} debería rechazarse`).toBe(false);
    }
  });

  it('rechaza una lista de lectura que no tiene ningún id', () => {
    const leido = interpretarArgumentosDeIds(['--lectura', ' , ']);

    expect(leido.ok).toBe(false);
  });

  it('avisa si a la opción le falta el valor', () => {
    const leido = interpretarArgumentosDeIds(['--escritura']);

    expect(leido.ok).toBe(false);
    expect(leido.ok === false && leido.error).toMatch(/falta el valor/i);
  });

  it('rechaza un argumento que no entiende', () => {
    const leido = interpretarArgumentosDeIds(['--escritura', ID, '--borrar-todo']);

    expect(leido.ok).toBe(false);
    expect(leido.ok === false && leido.error).toContain('--borrar-todo');
  });
});
