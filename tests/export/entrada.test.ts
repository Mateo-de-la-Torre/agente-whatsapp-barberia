import { describe, expect, it } from 'vitest';
import { carpetaPorOmision, interpretarArgumentos } from '../../src/export/entrada';

/**
 * Los argumentos del export y dónde cae el archivo cuando no se dice.
 *
 * Es el mismo reparto que el simulador: lo que se puede probar vive acá y
 * `cli.ts` es cableado. Las dos opciones son `--barberia` —cuál, cuando hay más
 * de una— y `--salida`, que existe para que la carpeta **no** esté escrita en
 * el código: el archivo lleva nombres y teléfonos de personas y quien lo corre
 * tiene que poder elegir dónde lo deja.
 */
describe('entrada.ts', () => {
  describe('interpretarArgumentos', () => {
    it('sin argumentos no pide nada: una sola barbería y la carpeta por omisión', () => {
      expect(interpretarArgumentos([])).toEqual({
        ok: true,
        opciones: { barberiaId: null, salida: null },
      });
    });

    it.each([
      ['--barberia', 'brb-1'],
      ['-b', 'brb-1'],
    ])('%s elige de qué barbería son los datos', (opcion, valor) => {
      const leido = interpretarArgumentos([opcion, valor]);

      expect(leido).toEqual({ ok: true, opciones: { barberiaId: 'brb-1', salida: null } });
    });

    it.each(['--salida', '-s'])('%s elige dónde cae el archivo', (opcion) => {
      const leido = interpretarArgumentos([opcion, 'C:/tmp/export']);

      expect(leido).toEqual({
        ok: true,
        opciones: { barberiaId: null, salida: 'C:/tmp/export' },
      });
    });

    it('una opción sin su valor no se adivina', () => {
      // Tomar el argumento siguiente sin mirar haría que `--barberia --salida x`
      // exportara la barbería llamada "--salida".
      const leido = interpretarArgumentos(['--barberia']);

      expect(leido.ok).toBe(false);
    });

    it('un argumento que no existe dice cuáles son los que hay', () => {
      const leido = interpretarArgumentos(['--todas']);

      expect(leido.ok).toBe(false);
      if (leido.ok) return;
      expect(leido.error).toContain('--barberia');
      expect(leido.error).toContain('--salida');
    });
  });

  describe('carpetaPorOmision', () => {
    it('lleva la fecha y el nombre del local, para no pisar el export de ayer', () => {
      expect(carpetaPorOmision("Suncho's BarberStudio", '2026-11-05')).toBe(
        'export/2026-11-05-sunchos-barberstudio',
      );
    });

    it('un nombre con acentos y símbolos sigue siendo un nombre de carpeta', () => {
      expect(carpetaPorOmision('Barbería Ñandú & Co.', '2026-11-05')).toBe(
        'export/2026-11-05-barberia-nandu-co',
      );
    });

    it('un nombre que no deja ni una letra usable no deja la carpeta sin nombre', () => {
      expect(carpetaPorOmision('***', '2026-11-05')).toBe('export/2026-11-05-barberia');
    });
  });
});
