import { describe, expect, it } from 'vitest';
import { atrasoDelMensaje } from '../../src/domain/atraso';

/**
 * El valor del piloto vive en `Barberia.atrasoMaximoMin` y no acá (RNF-3): esta
 * constante es el dato de prueba, y hay tests que pasan otro límite a propósito
 * para verificar que los 10 minutos no estén fijos en el código.
 */
const LIMITE = 10;

const AHORA = new Date('2026-11-17T17:24:40.000Z');

/** Un mensaje escrito tantos minutos antes de `AHORA`. */
function escritoHace(minutos: number): Date {
  return new Date(AHORA.getTime() - minutos * 60 * 1000);
}

describe('atrasoDelMensaje: el borde del límite', () => {
  it('un mensaje recién escrito no está atrasado', () => {
    expect(atrasoDelMensaje({ enviadoEn: AHORA, ahora: AHORA, limiteMin: LIMITE })).toBeNull();
  });

  it('a 2 minutos todavía no está atrasado', () => {
    expect(
      atrasoDelMensaje({ enviadoEn: escritoHace(2), ahora: AHORA, limiteMin: LIMITE }),
    ).toBeNull();
  });

  // "A partir de los 10 minutos" incluye los 10 justos, así que el borde cae del
  // lado del atraso. Es la decisión del 2026-11-17 y conviene fijarla: un `>` en
  // vez de un `>=` mueve el límite un minuto sin que nada más lo note.
  it('a exactamente 10 minutos ya está atrasado, y devuelve los 10', () => {
    expect(atrasoDelMensaje({ enviadoEn: escritoHace(10), ahora: AHORA, limiteMin: LIMITE })).toBe(
      10,
    );
  });

  // El truncado hacia abajo es lo que hace que el borde se lea igual que lo
  // escribe el barbero: 9 minutos y 59 segundos son 9 minutos y no 10.
  it('a 9 minutos y 59 segundos no está atrasado', () => {
    const enviadoEn = new Date(AHORA.getTime() - (9 * 60 + 59) * 1000);
    expect(atrasoDelMensaje({ enviadoEn, ahora: AHORA, limiteMin: LIMITE })).toBeNull();
  });

  it('a 11 minutos devuelve 11', () => {
    expect(atrasoDelMensaje({ enviadoEn: escritoHace(11), ahora: AHORA, limiteMin: LIMITE })).toBe(
      11,
    );
  });
});

describe('atrasoDelMensaje: los casos medidos en WhatsApp', () => {
  // El caso del 2026-11-13: el túnel estuvo caído diez horas y Meta entregó el
  // mensaje cuando volvió.
  it('el de diez horas devuelve 600 minutos', () => {
    expect(atrasoDelMensaje({ enviadoEn: escritoHace(600), ahora: AHORA, limiteMin: LIMITE })).toBe(
      600,
    );
  });

  // El caso del 2026-11-17 a las 14:24: un `?` de cinco días que cayó encima de
  // una pregunta del agente y pasó por ser su respuesta.
  it('el de cinco días devuelve 7200 minutos', () => {
    const cincoDias = 5 * 24 * 60;
    expect(
      atrasoDelMensaje({ enviadoEn: escritoHace(cincoDias), ahora: AHORA, limiteMin: LIMITE }),
    ).toBe(7200);
  });
});

describe('atrasoDelMensaje: cuando no se puede decidir', () => {
  // Sin `timestamp` no hay con qué medir, y el lado seguro es contestar: un
  // mensaje sin respuesta rompe RNF-2.
  it('sin `enviadoEn` no está atrasado', () => {
    expect(atrasoDelMensaje({ enviadoEn: null, ahora: AHORA, limiteMin: LIMITE })).toBeNull();
  });

  // Un reloj desfasado no es un mensaje del futuro. Cae del lado de recién
  // llegado por la misma comparación, sin necesitar un clamp aparte.
  it('un `enviadoEn` adelantado no está atrasado', () => {
    const enviadoEn = new Date(AHORA.getTime() + 5 * 60 * 1000);
    expect(atrasoDelMensaje({ enviadoEn, ahora: AHORA, limiteMin: LIMITE })).toBeNull();
  });

  // Y uno muy adelantado tampoco: tomar el valor absoluto de la diferencia
  // haría que un mensaje del futuro pase por viejo, que es lo contrario de lo
  // que significa.
  it('un `enviadoEn` dos horas adelantado tampoco', () => {
    const enviadoEn = new Date(AHORA.getTime() + 2 * 60 * 60 * 1000);
    expect(atrasoDelMensaje({ enviadoEn, ahora: AHORA, limiteMin: LIMITE })).toBeNull();
  });
});

describe('atrasoDelMensaje: el límite sale de la barbería', () => {
  // La prueba de que los 10 minutos no están en el código: con otro límite, el
  // mismo mensaje cambia de lado.
  it('con el límite en 60, el de 30 minutos no está atrasado', () => {
    expect(
      atrasoDelMensaje({ enviadoEn: escritoHace(30), ahora: AHORA, limiteMin: 60 }),
    ).toBeNull();
  });

  it('con el límite en 60, el de 90 minutos sí', () => {
    expect(atrasoDelMensaje({ enviadoEn: escritoHace(90), ahora: AHORA, limiteMin: 60 })).toBe(90);
  });

  // En cero el chequeo queda apagado y no marca nada. La otra lectura —que
  // **todo** mensaje esté atrasado, incluido el que acaba de entrar— dejaría a
  // la barbería sin agente.
  it('con el límite en 0, ni el de cinco días está atrasado', () => {
    expect(
      atrasoDelMensaje({ enviadoEn: escritoHace(7200), ahora: AHORA, limiteMin: 0 }),
    ).toBeNull();
  });

  it('con un límite negativo tampoco', () => {
    expect(
      atrasoDelMensaje({ enviadoEn: escritoHace(7200), ahora: AHORA, limiteMin: -5 }),
    ).toBeNull();
  });
});
