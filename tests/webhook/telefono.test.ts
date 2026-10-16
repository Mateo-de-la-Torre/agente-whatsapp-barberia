import { describe, expect, it } from 'vitest';
import { telefonoCanonico } from '../../src/webhook/telefono';

/**
 * La forma canónica de un teléfono (D12). El problema que resuelve: en
 * Argentina el `9` que va después del código de país aparece o no según de
 * dónde salga el número, así que el mismo celular llega escrito de dos maneras.
 * Si se guarda crudo, un cliente conocido entra como nuevo y se le vuelve a
 * pedir el nombre (RF-1.4), o el barbero deja de ser reconocido como
 * administrador (RF-6.12).
 *
 * Los números de los tests son inventados: 341 es Rosario, la zona del piloto.
 */
describe('telefonoCanonico', () => {
  /** El mismo celular, como lo manda Meta y como lo escribiría una persona. */
  const CON_NUEVE = '5493415551234';
  const SIN_NUEVE = '543415551234';

  describe('el 9 de los celulares argentinos', () => {
    it('las dos formas del mismo celular dan la misma forma canónica', () => {
      expect(telefonoCanonico(CON_NUEVE)).toBe(telefonoCanonico(SIN_NUEVE));
    });

    it('la forma canónica es la que no lleva el 9', () => {
      // Se elige sacar el 9 y no agregarlo porque agregarlo es ambiguo: un fijo
      // de 12 dígitos y un celular al que le falta el 9 son la misma cadena, y
      // no hay forma de saber a cuál de los dos había que ponérselo.
      expect(telefonoCanonico(CON_NUEVE)).toBe(SIN_NUEVE);
    });

    it('el barbero se reconoce escrito de cualquiera de las dos maneras', () => {
      // RF-6.12: el teléfono del administrador lo carga una persona en el
      // entorno, en E.164 con el 9; Meta puede mandar el `from` sin él.
      const comoLoCargoElBarbero = '+54 9 341 555-1234';
      const comoLoMandaMeta = SIN_NUEVE;
      expect(telefonoCanonico(comoLoCargoElBarbero)).toBe(telefonoCanonico(comoLoMandaMeta));
    });

    it('no le saca el 9 a un número que no tiene el largo de un celular argentino', () => {
      // 54 + 9 + 10 dígitos es un celular. Con nueve dígitos atrás no lo es, y
      // sacarle el 9 sería inventarle un número a alguien.
      expect(telefonoCanonico('549341555123')).toBe('549341555123');
    });

    it('no le toca el 9 a un número de otro país', () => {
      // En España los fijos empiezan con 9: 34 9... es parte del número.
      expect(telefonoCanonico('34912345678')).toBe('34912345678');
    });

    it('un fijo argentino queda como está', () => {
      expect(telefonoCanonico('+54 341 555-1234')).toBe('543415551234');
    });

    it('no convierte en argentino a un número de otro país que termina en 549 y diez dígitos', () => {
      // El 549 tiene que estar al principio: acá son los dígitos de alguien en
      // otro país, y recortarlos daría justo el número del barbero.
      const otroPais = '495493415551234';
      expect(telefonoCanonico(otroPais)).toBe(otroPais);
    });

    it('no le recorta dígitos a un número más largo que empieza con 549', () => {
      // Con catorce dígitos no es un celular argentino, y quedarse con los diez
      // que siguen al 9 sería inventar un número tirando el último dígito.
      const masLargo = '54934155512345';
      expect(telefonoCanonico(masLargo)).toBe(masLargo);
    });
  });

  describe('la forma del resultado', () => {
    it('devuelve solo dígitos, sin el +', () => {
      expect(telefonoCanonico('+5493415551234')).toBe(SIN_NUEVE);
    });

    it('da lo mismo con espacios, guiones, puntos y paréntesis', () => {
      const formas = [
        '+5493415551234',
        '+54 9 341 555 1234',
        '+54 9 341 555-1234',
        '(+54) 9 341 555.1234',
        '54 9 341 5551234',
        CON_NUEVE,
      ];
      const canonicas = new Set(formas.map(telefonoCanonico));
      expect([...canonicas]).toEqual([SIN_NUEVE]);
    });

    it('saca el 00 con el que se disca desde el exterior', () => {
      expect(telefonoCanonico('005493415551234')).toBe(SIN_NUEVE);
      expect(telefonoCanonico('00 54 9 341 555 1234')).toBe(SIN_NUEVE);
    });

    it('los ceros que son parte del número se quedan', () => {
      // Solo se saca el 00 del principio. Un 00 adentro es el número de
      // alguien: 341 500 0123 existe.
      expect(telefonoCanonico('+54 9 341 500-0123')).toBe('543415000123');
    });

    it('es idempotente: normalizar lo ya normalizado no lo cambia', () => {
      for (const numero of [CON_NUEVE, SIN_NUEVE, '+34 912 345 678']) {
        const una = telefonoCanonico(numero);
        expect(telefonoCanonico(una)).toBe(una);
      }
    });
  });

  describe('entradas que no pueden pasar', () => {
    it('una cadena vacía no es un teléfono', () => {
      expect(() => telefonoCanonico('')).toThrow(/tel[eé]fono/i);
    });

    it('dos entradas sin dígitos no pueden terminar siendo el mismo teléfono', () => {
      // Es el motivo de que esto tire en vez de devolver la cadena vacía: con
      // dos vacíos comparándose iguales, cualquier cliente pasaría a ser el
      // administrador (RF-6.12).
      expect(() => telefonoCanonico('hola')).toThrow();
      expect(() => telefonoCanonico('+')).toThrow();
      expect(() => telefonoCanonico('   ')).toThrow();
    });

    it('un número demasiado corto no es un teléfono', () => {
      expect(() => telefonoCanonico('123')).toThrow();
      expect(() => telefonoCanonico('1234567')).toThrow();
    });

    it('los dos bordes del largo se aceptan', () => {
      // Ocho y quince son el piso y el techo declarados, y los dos entran. No
      // se valida a qué país pertenecen: eso pide un catálogo de prefijos que
      // no tenemos y que cambia solo.
      expect(telefonoCanonico('12345678')).toBe('12345678');
      expect(telefonoCanonico('123456789012345')).toBe('123456789012345');
    });

    it('no puede tener más de 15 dígitos: es el máximo de E.164', () => {
      expect(() => telefonoCanonico('5493415551234567')).toThrow(/15/);
    });

    it('un número local, con el 0 de larga distancia, se rechaza', () => {
      // 0341 15 555-1234 es como se disca dentro del país, no un número
      // internacional. Interpretarlo pide reglas de área y de prefijo 15 que
      // acá no se pueden verificar, y adivinar mal guarda un número que nunca
      // va a coincidir con nada. Mejor que avise.
      expect(() => telefonoCanonico('03415551234')).toThrow();
      expect(() => telefonoCanonico('0341 15 555-1234')).toThrow();
    });
  });

  describe('lo que todavía no hace', () => {
    it('un número mexicano no se toca', () => {
      // México tiene el mismo problema con un `1` después del 52, y D12 lo
      // nombra. No se implementa porque no hay un tenant mexicano contra el que
      // verificarlo y la regla no es la misma que la argentina. Si alguien la
      // agrega, este test tiene que cambiar: está para que ese cambio sea
      // deliberado y no un efecto de costado.
      expect(telefonoCanonico('5215512345678')).toBe('5215512345678');
      expect(telefonoCanonico('525512345678')).toBe('525512345678');
    });
  });
});
