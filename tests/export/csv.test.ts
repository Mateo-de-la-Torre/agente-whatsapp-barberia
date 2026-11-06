import { describe, expect, it } from 'vitest';
import {
  armarCsv,
  BOM,
  celdaDeDato,
  celdaDeTexto,
  numeroParaPlanilla,
  SEPARADOR,
} from '../../src/export/csv';

/**
 * El idioma del archivo que se abre en una planilla (RNF-7, principio 6).
 *
 * Todo puro: lo que se prueba es el texto que se arma, no que se escriba en
 * disco. Las decisiones de formato no son de gusto —salen de la configuración
 * regional de la máquina que lo abre, `es-AR`: separador `;` y coma decimal— y
 * las dos trampas que hay acá adentro arruinan el archivo sin dar error: sin
 * BOM los acentos salen roto, y un nombre que arranca con `=` se abre como
 * fórmula.
 */
describe('csv.ts', () => {
  describe('las celdas que escribió una persona', () => {
    it('deja el texto común tal cual', () => {
      expect(celdaDeTexto('Mateo')).toBe('Mateo');
    });

    it('la celda vacía es vacía: un "(sin nombre)" se reimportaría como nombre', () => {
      // `Cliente.nombre` es `String?` hasta que el cliente lo dice (RF-1.2).
      expect(celdaDeTexto(null)).toBe('');
    });

    it.each(['=1+1', '+5', '-5', '@SUM(A1)', '\tcorte'])(
      'desactiva la fórmula de %j, que el cliente eligió como nombre',
      (nombre) => {
        // Una planilla evalúa la celda que arranca con esos signos: un
        // `=HYPERLINK(...)` en el nombre de un cliente se abre como link. El
        // apóstrofo es lo que la hace mostrar como texto.
        expect(celdaDeTexto(nombre)).toBe(`'${nombre}`);
      },
    );

    it('el retorno al principio se desactiva y además se entrecomilla', () => {
      // Los dos tratamientos a la vez, y en este orden: el apóstrofo va contra
      // la fórmula y las comillas contra la fila partida.
      expect(celdaDeTexto('\rcorte')).toBe('"\'\rcorte"');
    });

    it('entrecomilla y duplica la comilla que venga adentro', () => {
      expect(celdaDeTexto('El "Pelado"')).toBe('"El ""Pelado"""');
    });

    it('entrecomilla el salto de línea, que si no parte la fila', () => {
      expect(celdaDeTexto('Mateo\nde la Torre')).toBe('"Mateo\nde la Torre"');
    });

    it('entrecomilla el separador, que si no corre todas las columnas', () => {
      expect(celdaDeTexto(`Corte${SEPARADOR} barba`)).toBe(`"Corte${SEPARADOR} barba"`);
    });
  });

  describe('las celdas que generamos nosotros', () => {
    it('no les pone apóstrofo: un monto negativo tiene que seguir siendo número', () => {
      // La defensa contra fórmulas es para el texto que escribe una persona. Si
      // se aplicara a todo, `-500` entraría a la planilla como texto y no
      // sumaría en ninguna cuenta.
      expect(celdaDeDato('-500')).toBe('-500');
    });

    it('igual escapa el separador y las comillas, por si el dato los trae', () => {
      expect(celdaDeDato(`a${SEPARADOR}b`)).toBe(`"a${SEPARADOR}b"`);
    });

    it('la celda sin dato queda vacía', () => {
      expect(celdaDeDato(null)).toBe('');
    });
  });

  describe('los números', () => {
    it('usan coma decimal, que es lo que esta planilla lee como número', () => {
      // Con punto, Excel en es-AR lo toma como texto o como 1700000: el total
      // de una columna de precios dejaría de dar.
      expect(numeroParaPlanilla('17000.00')).toBe('17000,00');
    });

    it('siempre con dos decimales, aunque el precio sea redondo', () => {
      expect(numeroParaPlanilla('8500')).toBe('8500,00');
    });

    it('sin dato, celda vacía y no un cero: no es lo mismo no cobrar que no haber cobro', () => {
      expect(numeroParaPlanilla(null)).toBe('');
    });
  });

  describe('el archivo entero', () => {
    const archivo = armarCsv(['nombre', 'precio'], [['Mateo', '17000,00']]);

    it('arranca con el BOM, sin el que los acentos se abren roto', () => {
      expect(archivo.startsWith(BOM)).toBe(true);
    });

    it('separa las columnas con punto y coma, que es lo que lee esta planilla', () => {
      // El literal y no `SEPARADOR`: comparar la constante contra sí misma es
      // una tautología que pasa con cualquier valor, incluida la coma —que es
      // justo la que mete toda la fila en una sola columna—.
      expect(archivo).toContain('nombre;precio');
      expect(SEPARADOR).toBe(';');
    });

    it('termina las filas con CRLF, como pide RFC 4180', () => {
      expect(archivo).toBe(`${BOM}nombre${SEPARADOR}precio\r\nMateo${SEPARADOR}17000,00\r\n`);
    });

    it('un archivo sin filas igual lleva el encabezado', () => {
      // Una barbería sin un solo cliente tiene que poder exportar: lo que
      // importa es que el archivo se abra y diga qué columnas hay.
      expect(armarCsv(['nombre'], [])).toBe(`${BOM}nombre\r\n`);
    });
  });
});
