import { describe, expect, it } from 'vitest';
import { type Politica, calcularPenalidad, textoPolitica } from '../../src/domain/policy';

/**
 * Los valores del piloto salen de datos-barberia.md y viven en `Barberia`, no acá
 * (RNF-3, principio 5). Esta constante es el dato de prueba, y varios tests pasan
 * otra configuración a propósito para verificar que nada esté fijo en el código.
 */
const PILOTO: Politica = {
  horasCancelacionSinCargo: 4,
  pctPenalidadCancelacion: 50,
  pctPenalidadNoShow: 100,
};

const TURNO = new Date('2026-10-06T15:00:00.000Z'); // martes 12:00 en Funes

/** `ahora` tantos minutos antes del turno. */
function faltando(minutos: number): Date {
  return new Date(TURNO.getTime() - minutos * 60 * 1000);
}

describe('calcularPenalidad: el límite de las 4 horas', () => {
  // RF-5.1 dice "anticipación igual o mayor a la configurada", así que las 4 h
  // justas caen del lado de sin cargo. Es el borde exacto y conviene fijarlo.
  it('a exactamente 4 horas no hay cargo', () => {
    const p = calcularPenalidad({
      inicio: TURNO,
      ahora: faltando(240),
      precio: 17000,
      politica: PILOTO,
    });
    expect(p.hayPenalidad).toBe(false);
    expect(p.monto).toBe(0);
    expect(p.porcentaje).toBe(0);
  });

  it('a 4 horas y 1 minuto no hay cargo', () => {
    const p = calcularPenalidad({
      inicio: TURNO,
      ahora: faltando(241),
      precio: 17000,
      politica: PILOTO,
    });
    expect(p.hayPenalidad).toBe(false);
    expect(p.monto).toBe(0);
  });

  it('a 3 horas y 59 minutos corresponde el 50 %', () => {
    const p = calcularPenalidad({
      inicio: TURNO,
      ahora: faltando(239),
      precio: 17000,
      politica: PILOTO,
    });
    expect(p.hayPenalidad).toBe(true);
    expect(p.porcentaje).toBe(50);
    expect(p.monto).toBe(8500);
  });

  it('a 1 minuto del turno corresponde el 50 %', () => {
    const p = calcularPenalidad({
      inicio: TURNO,
      ahora: faltando(1),
      precio: 17000,
      politica: PILOTO,
    });
    expect(p.hayPenalidad).toBe(true);
    expect(p.monto).toBe(8500);
  });

  it('informa cuántas horas de anticipación hubo', () => {
    expect(
      calcularPenalidad({ inicio: TURNO, ahora: faltando(240), precio: 17000, politica: PILOTO })
        .horasDeAnticipacion,
    ).toBe(4);
    expect(
      calcularPenalidad({ inicio: TURNO, ahora: faltando(90), precio: 17000, politica: PILOTO })
        .horasDeAnticipacion,
    ).toBe(1.5);
  });

  // El ejecutor de cancelar_turno corta antes con TURNO_YA_PASO, pero si llegara
  // hasta acá la respuesta coherente es que hay penalidad: la anticipación es
  // negativa, que es todo lo que esta función mira.
  it('un turno que ya pasó cuenta como cancelación tardía', () => {
    const p = calcularPenalidad({
      inicio: TURNO,
      ahora: new Date(TURNO.getTime() + 60 * 60 * 1000),
      precio: 17000,
      politica: PILOTO,
    });
    expect(p.hayPenalidad).toBe(true);
    expect(p.horasDeAnticipacion).toBeLessThan(0);
  });
});

describe('calcularPenalidad: el monto sobre los ocho precios del piloto', () => {
  // El 50 % de cada precio de datos-barberia.md. Si un precio cambia allá, este
  // test dice exactamente cuál se movió.
  const precios: Array<[string, number, number]> = [
    ['Corte de pelo', 17000, 8500],
    ['Corte de pelo a tijera', 17000, 8500],
    ['Corte de pelo + barba', 19000, 9500],
    ['Perfilado y arreglo de barba', 11000, 5500],
    ['Afeitado de barba', 8000, 4000],
    ['Global', 75000, 37500],
    ['Mechas blancas/grises', 60000, 30000],
    ['Mechas rubias', 60000, 30000],
  ];

  it.each(precios)('%s: $%i deja una penalidad de $%i', (_nombre, precio, esperado) => {
    const p = calcularPenalidad({ inicio: TURNO, ahora: faltando(60), precio, politica: PILOTO });
    expect(p.monto).toBe(esperado);
  });
});

describe('calcularPenalidad: nada está fijo en el código', () => {
  it('usa el porcentaje que le pasan', () => {
    const p = calcularPenalidad({
      inicio: TURNO,
      ahora: faltando(60),
      precio: 17000,
      politica: { ...PILOTO, pctPenalidadCancelacion: 30 },
    });
    expect(p.porcentaje).toBe(30);
    expect(p.monto).toBe(5100);
  });

  it('usa las horas de anticipación que le pasan', () => {
    // Con un límite de 24 h, cancelar 5 h antes ya es tarde.
    const p = calcularPenalidad({
      inicio: TURNO,
      ahora: faltando(300),
      precio: 17000,
      politica: { ...PILOTO, horasCancelacionSinCargo: 24 },
    });
    expect(p.hayPenalidad).toBe(true);
  });

  // La aclaración pendiente de datos-barberia.md: si el barbero dice que nunca
  // cobra el 50 %, el porcentaje queda en 0 y entonces no hay nada que advertir.
  it('con el porcentaje en 0 no hay penalidad aunque se cancele tarde', () => {
    const p = calcularPenalidad({
      inicio: TURNO,
      ahora: faltando(1),
      precio: 17000,
      politica: { ...PILOTO, pctPenalidadCancelacion: 0 },
    });
    expect(p.hayPenalidad).toBe(false);
    expect(p.monto).toBe(0);
  });
});

describe('calcularPenalidad: redondeo y entradas inválidas', () => {
  it('redondea a dos decimales, sin basura de punto flotante', () => {
    const p = calcularPenalidad({
      inicio: TURNO,
      ahora: faltando(60),
      precio: 1234.57,
      politica: PILOTO,
    });
    expect(p.monto).toBe(617.29);
  });

  it('un precio de 0 da una penalidad de 0', () => {
    const p = calcularPenalidad({
      inicio: TURNO,
      ahora: faltando(60),
      precio: 0,
      politica: PILOTO,
    });
    expect(p.monto).toBe(0);
  });

  it('rechaza un precio negativo', () => {
    expect(() =>
      calcularPenalidad({ inicio: TURNO, ahora: faltando(60), precio: -1, politica: PILOTO }),
    ).toThrow(/precio/i);
  });

  it('rechaza un porcentaje fuera de 0 a 100', () => {
    for (const pct of [-1, 101]) {
      expect(() =>
        calcularPenalidad({
          inicio: TURNO,
          ahora: faltando(60),
          precio: 17000,
          politica: { ...PILOTO, pctPenalidadCancelacion: pct },
        }),
      ).toThrow(/porcentaje/i);
    }
  });

  it('rechaza un límite de horas negativo', () => {
    expect(() =>
      calcularPenalidad({
        inicio: TURNO,
        ahora: faltando(60),
        precio: 17000,
        politica: { ...PILOTO, horasCancelacionSinCargo: -1 },
      }),
    ).toThrow(/horas/i);
  });

  it('rechaza fechas inválidas', () => {
    expect(() =>
      calcularPenalidad({
        inicio: new Date('no es una fecha'),
        ahora: faltando(60),
        precio: 17000,
        politica: PILOTO,
      }),
    ).toThrow();
    expect(() =>
      calcularPenalidad({
        inicio: TURNO,
        ahora: new Date('no es una fecha'),
        precio: 17000,
        politica: PILOTO,
      }),
    ).toThrow();
  });
});

describe('textoPolitica', () => {
  // RF-3.3 pide tres cosas en el aviso: hasta cuándo se cancela sin cargo, qué
  // pasa si se cancela después, y qué pasa si no se presenta.
  it('dice las tres cosas que pide RF-3.3', () => {
    const texto = textoPolitica(PILOTO);
    expect(texto).toMatch(/4 horas/);
    expect(texto).toMatch(/sin cargo/i);
    expect(texto).toMatch(/50 %/);
    expect(texto).toMatch(/completo/i);
  });

  it('toma los valores de la configuración y no los del piloto', () => {
    const texto = textoPolitica({
      horasCancelacionSinCargo: 24,
      pctPenalidadCancelacion: 30,
      pctPenalidadNoShow: 70,
    });
    expect(texto).toMatch(/24 horas/);
    expect(texto).toMatch(/30 %/);
    expect(texto).toMatch(/70 %/);
    // Ni rastro de los valores del piloto. El \b importa: sin él, /4 horas/
    // casaría dentro de "24 horas" y el test pasaría por el motivo equivocado.
    expect(texto).not.toMatch(/\b4 horas/);
    expect(texto).not.toMatch(/50 %/);
  });

  it('con 100 % por no presentarse habla del turno completo, no de un porcentaje', () => {
    // "el 100 % del servicio" se lee peor que "el turno completo", y es lo que
    // pide RF-3.3 textualmente.
    const texto = textoPolitica(PILOTO);
    expect(texto).toMatch(/completo/i);
    expect(texto).not.toMatch(/100 %/);
  });

  it('dice "1 hora" y no "1 horas"', () => {
    const texto = textoPolitica({ ...PILOTO, horasCancelacionSinCargo: 1 });
    expect(texto).toMatch(/1 hora\b/);
    expect(texto).not.toMatch(/1 horas/);
  });

  // La aclaración pendiente del barbero, otra vez: si no cobra la cancelación
  // tardía, el aviso no tiene que anunciarla como regla dura.
  it('con el porcentaje de cancelación en 0 no anuncia ninguna penalidad', () => {
    const texto = textoPolitica({ ...PILOTO, pctPenalidadCancelacion: 0 });
    expect(texto).toMatch(/sin cargo/i);
    expect(texto).not.toMatch(/50 %/);
    // Sin cargo por cancelar tarde, el límite de horas no significa nada y
    // anunciarlo solo confunde.
    expect(texto).not.toMatch(/4 horas/);
  });

  // Mismo caso con el límite en 0: si nunca es tarde, no hay plazo que anunciar.
  it('con el límite de horas en 0 tampoco anuncia un plazo', () => {
    const texto = textoPolitica({ ...PILOTO, horasCancelacionSinCargo: 0 });
    expect(texto).toMatch(/sin cargo/i);
    expect(texto).not.toMatch(/0 horas/);
    expect(texto).not.toMatch(/50 %/);
  });

  it('con el porcentaje de no presentarse en 0 no lo menciona', () => {
    const texto = textoPolitica({ ...PILOTO, pctPenalidadNoShow: 0 });
    expect(texto).not.toMatch(/completo/i);
    expect(texto).not.toMatch(/venís/i);
  });

  it('rechaza una configuración inválida', () => {
    expect(() => textoPolitica({ ...PILOTO, pctPenalidadNoShow: 101 })).toThrow(/porcentaje/i);
    expect(() => textoPolitica({ ...PILOTO, horasCancelacionSinCargo: -1 })).toThrow(/horas/i);
  });
});
