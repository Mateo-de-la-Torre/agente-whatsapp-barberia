import { describe, expect, it } from 'vitest';
import { normalizarFranja, tramoDeLaFranja } from '../../src/domain/franja';

/**
 * El límite entre la mañana y la tarde (T36).
 *
 * Lo que se prueba acá es que el límite **se deduce de los horarios declarados**
 * y no de una constante: ni las 12:00, ni las 13:00, ni ninguna hora escrita en
 * el código. Un barbero que corta de 9 a 9:40 y de 17 a 17:40 tiene su propio
 * mediodía, y el sábado del piloto no tiene ninguno.
 */

// La grilla real del piloto, de `docs/datos-barberia.md`.
const CORTE_MARTES = [
  '09:20',
  '10:00',
  '10:40',
  '11:20',
  '12:00',
  '14:00',
  '14:40',
  '15:20',
  '16:00',
  '16:40',
  '17:20',
  '18:00',
  '18:40',
  '19:20',
];

const CORTE_SABADO = [
  '09:20',
  '10:00',
  '10:40',
  '11:20',
  '12:00',
  '12:40',
  '13:20',
  '14:00',
  '14:40',
];

const CORTE_JUEVES = [
  '09:20',
  '10:00',
  '10:40',
  '11:20',
  '14:00',
  '14:40',
  '15:20',
  '16:00',
  '16:40',
  '17:20',
  '18:00',
  '18:40',
];

describe('un día con pausa: el límite es el borde del hueco', () => {
  it('el martes del piloto parte a las 14:00, que es donde vuelve de comer', () => {
    // La pausa no está declarada en ninguna parte: es la ausencia de renglones
    // entre las 12:00 y las 14:00 (RF-2.5). El límite es el primer horario que
    // vuelve, no el último que se fue: "a la tarde" arranca cuando abre.
    expect(tramoDeLaFranja(CORTE_MARTES, 'tarde')?.desde).toBe('14:00');
  });

  it('la mañana termina en el último horario antes del hueco', () => {
    expect(tramoDeLaFranja(CORTE_MARTES, 'mañana')).toEqual({
      desde: '09:20',
      hasta: '12:00',
      centro: '10:40',
    });
  });

  it('la tarde llega hasta el último horario del día', () => {
    expect(tramoDeLaFranja(CORTE_MARTES, 'tarde')).toEqual({
      desde: '14:00',
      hasta: '19:20',
      centro: '16:40',
    });
  });

  it('el jueves tiene otra pausa y por lo tanto otro límite', () => {
    // El jueves cierra la mañana a las 11:20 y la tarde a las 18:40: si el
    // límite fuera una constante, los dos días darían el mismo centro.
    expect(tramoDeLaFranja(CORTE_JUEVES, 'mañana')?.hasta).toBe('11:20');
    expect(tramoDeLaFranja(CORTE_JUEVES, 'tarde')?.centro).toBe('16:20');
  });

  it('el límite no es el mediodía: un día de dos tandas al atardecer parte ahí', () => {
    // El caso que prueba que no hay ninguna hora escrita en el código. Este
    // barbero atiende temprano y a la tardecita, y su "tarde" empieza a las 17.
    const raro = ['09:00', '09:40', '17:00', '17:40'];

    expect(tramoDeLaFranja(raro, 'tarde')).toEqual({
      desde: '17:00',
      hasta: '17:40',
      centro: '17:20',
    });
    expect(tramoDeLaFranja(raro, 'mañana')?.centro).toBe('09:20');
  });

  it('con varios huecos gana el más grande, que es la pausa de comer', () => {
    // Un hueco de un solo bloque es un turno ya tomado o un horario que el
    // barbero no declaró, no la pausa del mediodía.
    const conBache = ['09:20', '10:40', '11:20', '14:00', '14:40'];

    expect(tramoDeLaFranja(conBache, 'tarde')?.desde).toBe('14:00');
  });
});

describe('un día corrido: el límite es el punto medio', () => {
  it('el sábado del piloto no tiene pausa, así que se parte al medio', () => {
    // 09:20 a 14:40 sin ningún hueco: no hay nada de dónde deducir un límite, y
    // el medio del día declarado es la única respuesta que sigue saliendo de los
    // datos. Son las 12:00, pero porque el sábado cierra a las 14:40: si cerrara
    // a las 20:00 serían otras.
    expect(tramoDeLaFranja(CORTE_SABADO, 'mañana')).toEqual({
      desde: '09:20',
      hasta: '11:20',
      centro: '10:20',
    });
    expect(tramoDeLaFranja(CORTE_SABADO, 'tarde')).toEqual({
      desde: '12:00',
      hasta: '14:40',
      centro: '13:20',
    });
  });

  it('el centro del sábado se mueve si se mueve el cierre', () => {
    // Lo mismo que arriba pero cerrando a las 19:20: si el 12:00 estuviera
    // escrito en el código, este test daría igual que el anterior.
    const largo = [...CORTE_SABADO, '15:20', '16:00', '16:40', '17:20', '18:00', '18:40', '19:20'];

    expect(tramoDeLaFranja(largo, 'tarde')?.desde).toBe('14:40');
  });
});

describe('los días que casi no tienen horarios', () => {
  it('un día con un solo horario lo pone en la franja que le toca por la hora', () => {
    // El afeitado del sábado a las 15:20 es de la tarde, y no hay mañana ese día.
    expect(tramoDeLaFranja(['15:20'], 'tarde')).toEqual({
      desde: '15:20',
      hasta: '15:20',
      centro: '15:20',
    });
    expect(tramoDeLaFranja(['15:20'], 'mañana')).toBeNull();
  });

  it('un día sin ningún horario no tiene ninguna de las dos franjas', () => {
    // Pasa con un domingo, o con un servicio sin horarios cargados. El ejecutor
    // lo trata como "no pidió franja" y ofrece lo que haya: `null` es una franja
    // que no se puede resolver, no un error.
    expect(tramoDeLaFranja([], 'mañana')).toBeNull();
    expect(tramoDeLaFranja([], 'tarde')).toBeNull();
  });

  it('dos horarios pegados igual se reparten, y la tarde es el más tarde', () => {
    // Un día que abre solo dos turnos a la mañana no tiene tarde de verdad, y la
    // respuesta honesta es el más tarde que hay: un horario real de la grilla,
    // nunca uno inventado para que la franja cierre.
    expect(tramoDeLaFranja(['09:20', '10:00'], 'tarde')?.centro).toBe('10:00');
    expect(tramoDeLaFranja(['09:20', '10:00'], 'mañana')?.centro).toBe('09:20');
  });
});

describe('la lista que llega de la base', () => {
  it('no hace falta que venga ordenada', () => {
    // `HorarioServicio` no tiene un orden propio: se consulta por servicio y día
    // y Postgres devuelve lo que quiera.
    const desordenado = [...CORTE_MARTES].reverse();

    expect(tramoDeLaFranja(desordenado, 'tarde')).toEqual(tramoDeLaFranja(CORTE_MARTES, 'tarde'));
    expect(tramoDeLaFranja(desordenado, 'tarde')?.desde).toBe('14:00');
  });

  it('los repetidos no corren el centro', () => {
    // El `@@unique([servicioId, diaSemana, hora])` los evita en la base, pero
    // acá también puede llegar la unión de varios días.
    const conRepetidos = [...CORTE_MARTES, '09:20', '19:20', '19:20'];

    expect(tramoDeLaFranja(conRepetidos, 'tarde')?.centro).toBe('16:40');
  });

  it('una hora que no existe no se interpreta: corta', () => {
    // Un '25:00' mal cargado correría el centro del día entero en silencio. Es
    // la misma decisión que `availability.ts` toma con los horarios declarados.
    expect(() => tramoDeLaFranja(['09:20', '25:00'], 'tarde')).toThrow(/25:00/);
  });
});

describe('normalizarFranja', () => {
  it('toma los dos valores del contrato', () => {
    expect(normalizarFranja('mañana')).toBe('mañana');
    expect(normalizarFranja('tarde')).toBe('tarde');
  });

  it('acepta "manana" sin eñe', () => {
    // Lo que entra por `tools.ts` ya pasó por el enum de zod, que exige la eñe.
    // Esto es para los atajos de T45, que no pasan por ningún esquema, y es la
    // misma redundancia que `registrarNombre` tiene con el `trim`.
    expect(normalizarFranja('manana')).toBe('mañana');
  });

  it('no se traba con mayúsculas ni espacios', () => {
    expect(normalizarFranja('  Tarde ')).toBe('tarde');
    expect(normalizarFranja('MAÑANA')).toBe('mañana');
  });

  it('lo que no es una franja no se adivina', () => {
    // "mediodía" y "noche" son partes del día que el contrato no tiene, y
    // mapearlas a una de las dos sería inventar lo que el cliente pidió.
    expect(normalizarFranja('mediodia')).toBeNull();
    expect(normalizarFranja('noche')).toBeNull();
    expect(normalizarFranja('')).toBeNull();
  });
});
