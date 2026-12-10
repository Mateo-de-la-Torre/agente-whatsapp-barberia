import { describe, expect, it } from 'vitest';
import type { UsoDeTokens } from '../../src/eval/correr';
import {
  ahorroDelCache,
  comoSalioElCache,
  costoEnDolares,
  FACTOR_DE_ESCRIBIR,
  FACTOR_DE_LEER,
  lecturasParaEmpatar,
  PRECIOS_POR_MILLON,
} from '../../src/eval/precios';

/**
 * Qué cuesta el caché, y cuándo se paga (R25, RNF-4).
 *
 * **El caché no es gratis**: escribir cuesta 1,25 veces la entrada y leer
 * cuesta 0,1. Una corrida que escribe y nunca lee **sale más caro** que no
 * cachear, y eso pasa de verdad —la entrada vive 5 minutos— así que el número
 * que esta tarea tiene que escribir puede ser negativo. Por eso el ahorro se
 * calcula y se imprime con su signo, en vez de suponerse.
 */

const HAIKU = 'claude-haiku-5-5';

/** Mil de entrada y cien de salida, sin caché: la cuenta de siempre. */
const SIN_CACHE: UsoDeTokens = {
  entrada: 1_000_000,
  salida: 0,
  cacheEscrito: 0,
  cacheLeido: 0,
};

describe('los dos factores', () => {
  it('escribir cuesta 1,25 y leer cuesta 0,1 de la entrada', () => {
    expect(FACTOR_DE_ESCRIBIR).toBe(1.25);
    expect(FACTOR_DE_LEER).toBe(0.1);
  });

  it('una escritura se paga con 0,28 lecturas', () => {
    // La cuenta que decide si el caché conviene: escribir cuesta 0,25 **de
    // más** y leer ahorra 0,9. Con poco más de una lectura cada cuatro
    // escrituras ya se empata, así que el umbral es bajísimo: lo que puede
    // hacerlo perder no es el precio, es que la entrada venza sin leerse.
    expect(lecturasParaEmpatar()).toBeCloseTo(0.2778, 4);
  });
});

describe('costoEnDolares con el caché adentro', () => {
  it('un millón de entrada sin caché sale el precio de lista', () => {
    expect(costoEnDolares(SIN_CACHE, HAIKU)).toBeCloseTo(PRECIOS_POR_MILLON[HAIKU].entrada, 10);
  });

  it('un millón escrito en el caché sale 1,25 veces eso', () => {
    const escribiendo: UsoDeTokens = { ...SIN_CACHE, entrada: 0, cacheEscrito: 1_000_000 };

    expect(costoEnDolares(escribiendo, HAIKU)).toBeCloseTo(0.1 * 1.25, 10);
  });

  it('y un millón leído, la décima parte', () => {
    const leyendo: UsoDeTokens = { ...SIN_CACHE, entrada: 0, cacheLeido: 1_000_000 };

    expect(costoEnDolares(leyendo, HAIKU)).toBeCloseTo(0.1 * 0.1, 10);
  });

  it('los tokens de caché entran en el total y ya no se informan aparte', () => {
    // Era la deuda que el reporte llevaba escrita: *"el total de arriba no los
    // incluye"*. Un total que no incluye lo que se gastó no sirve para decidir.
    const mezcla: UsoDeTokens = {
      entrada: 1_000_000,
      salida: 0,
      cacheEscrito: 1_000_000,
      cacheLeido: 1_000_000,
    };

    expect(costoEnDolares(mezcla, HAIKU)).toBeCloseTo(0.1 + 0.125 + 0.01, 10);
  });

  it('un modelo sin precio sigue sin cobrarse a ojo', () => {
    expect(costoEnDolares(SIN_CACHE, 'claude-el-que-venga-en-2027')).toBeNull();
  });
});

describe('ahorroDelCache', () => {
  it('leer un millón ahorra 0,9 veces el precio de entrada', () => {
    // Contra el mundo sin caché, donde ese millón se habría cobrado entero.
    const leyendo: UsoDeTokens = { ...SIN_CACHE, entrada: 0, cacheLeido: 1_000_000 };

    expect(ahorroDelCache(leyendo, HAIKU)).toBeCloseTo(0.1 * 0.9, 10);
  });

  it('escribir sin leer da un ahorro negativo, y es el caso que hay que ver', () => {
    // La conversación de un solo mensaje: se paga el 25 % de más y nadie lee esa
    // entrada antes de que venza. Si esto se imprimiera como cero, el caché
    // parecería gratis.
    const escribiendo: UsoDeTokens = { ...SIN_CACHE, entrada: 0, cacheEscrito: 1_000_000 };

    expect(ahorroDelCache(escribiendo, HAIKU)).toBeCloseTo(-0.1 * 0.25, 10);
  });

  it('sin tokens de caché no hay ahorro ni sobreprecio', () => {
    expect(ahorroDelCache(SIN_CACHE, HAIKU)).toBe(0);
  });

  it('una escritura con cuatro lecturas ya está en ganancia', () => {
    const rindiendo: UsoDeTokens = {
      entrada: 0,
      salida: 0,
      cacheEscrito: 1_000_000,
      cacheLeido: 4_000_000,
    };

    expect(ahorroDelCache(rindiendo, HAIKU)).toBeGreaterThan(0);
  });

  it('y sin precio conocido no se estima', () => {
    const leyendo: UsoDeTokens = { ...SIN_CACHE, cacheLeido: 1_000_000 };

    expect(ahorroDelCache(leyendo, 'claude-el-que-venga-en-2027')).toBeNull();
  });
});

describe('comoSalioElCache', () => {
  it('los dos en cero quiere decir que no se activó', () => {
    // Y es el único modo de enterarse: si el prefijo no llega al mínimo, la API
    // procesa el pedido **sin cachear y sin devolver ningún error**. Sin esta
    // lectura, una corrida sin caché se vería igual que una con caché.
    expect(comoSalioElCache(SIN_CACHE)).toBe('no_se_activo');
  });

  it('escribir y no leer tiene nombre propio', () => {
    expect(comoSalioElCache({ ...SIN_CACHE, cacheEscrito: 2_000 })).toBe('escribio_sin_leer');
  });

  it('y cuando se leyó, rindió', () => {
    expect(comoSalioElCache({ ...SIN_CACHE, cacheEscrito: 2_000, cacheLeido: 6_000 })).toBe(
      'rindio',
    );
  });
});
