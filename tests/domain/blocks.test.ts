import { describe, expect, it } from 'vitest';
import { bloquesNecesarios, bloquesQueOcupa } from '../../src/domain/blocks';
import { aLocal, aUtc } from '../../src/domain/time';

/**
 * `blocks.ts` es aritmética de instantes y no sabe nada de zonas. Los casos se
 * escriben con `aUtc`/`aLocal` igual, porque "11:20 del martes" se lee y se
 * compara contra datos-barberia.md, mientras que su instante en UTC no.
 */
const FUNES = 'America/Argentina/Cordoba';
const MARTES = '2026-10-06';
const TAMANO = 40; // Barberia.bloqueMinutos del piloto

/** Los bloques devueltos, como horas locales, para poder leer las expectativas. */
function horasDe(bloques: Date[]): string[] {
  return bloques.map((b) => aLocal(b, FUNES).hora);
}

describe('bloquesQueOcupa', () => {
  it('un servicio de un bloque ocupa solo su horario', () => {
    // Corte de pelo: 40 min, 1 bloque.
    const bloques = bloquesQueOcupa(aUtc(MARTES, '10:00', FUNES), 1, TAMANO);
    expect(horasDe(bloques)).toEqual(['10:00']);
  });

  it('un servicio de dos bloques ocupa el suyo y el siguiente', () => {
    // Tintura: 75 min, 2 bloques. Arranca en el primer horario del día.
    const bloques = bloquesQueOcupa(aUtc(MARTES, '09:20', FUNES), 2, TAMANO);
    expect(horasDe(bloques)).toEqual(['09:20', '10:00']);
  });

  // El "Hecho cuando" de T11 pide este caso, y lo que hay que verificar es que la
  // función NO haga nada especial. Si salteara la pausa y devolviera 14:00, un
  // servicio que de verdad corre de 12:00 a 13:15 dejaría las 12:40 libres para
  // otro cliente y bloquearía unas 14:00 que están disponibles: doble reserva y
  // un hueco perdido de una sola vez.
  //
  // La pausa del mediodía no se defiende acá, sino aguas arriba: es la ausencia
  // de renglones en HorarioServicio entre las 12:40 y las 14:00 (RF-2.5). De
  // hecho, con los datos del piloto este caso no se da nunca, porque
  // AGENDA_TINTURA corta en 11:20 justamente para que los dos bloques entren
  // antes del corte. El test existe para que la aritmética siga siendo ciega.
  it('dos bloques desde las 12:00 toman las 12:40, sin saltear la pausa', () => {
    const bloques = bloquesQueOcupa(aUtc(MARTES, '12:00', FUNES), 2, TAMANO);
    expect(horasDe(bloques)).toEqual(['12:00', '12:40']);
    expect(horasDe(bloques)).not.toContain('14:00');
  });

  it('devuelve los bloques en orden y separados por el tamaño exacto', () => {
    const bloques = bloquesQueOcupa(aUtc(MARTES, '14:00', FUNES), 3, TAMANO);
    expect(horasDe(bloques)).toEqual(['14:00', '14:40', '15:20']);
    for (let i = 1; i < bloques.length; i++) {
      expect(bloques[i].getTime() - bloques[i - 1].getTime()).toBe(TAMANO * 60 * 1000);
    }
  });

  it('usa el tamaño de bloque que se le pasa y no uno fijo', () => {
    // RNF-3: bloqueMinutos es configurable por barbería.
    const bloques = bloquesQueOcupa(aUtc(MARTES, '10:00', FUNES), 2, 30);
    expect(horasDe(bloques)).toEqual(['10:00', '10:30']);
  });

  it('el primer bloque es exactamente el inicio que se pidió', () => {
    const inicio = aUtc(MARTES, '10:40', FUNES);
    expect(bloquesQueOcupa(inicio, 2, TAMANO)[0].toISOString()).toBe(inicio.toISOString());
  });

  it('no modifica la fecha que recibe', () => {
    const inicio = aUtc(MARTES, '10:00', FUNES);
    const antes = inicio.toISOString();
    bloquesQueOcupa(inicio, 2, TAMANO);
    expect(inicio.toISOString()).toBe(antes);
  });

  it('cruza el cambio de día en UTC sin inmutarse', () => {
    // Aritmética de instantes pelada: no hay calendario de por medio.
    const bloques = bloquesQueOcupa(new Date('2026-10-06T23:40:00.000Z'), 2, TAMANO);
    expect(bloques.map((b) => b.toISOString())).toEqual([
      '2026-10-06T23:40:00.000Z',
      '2026-10-07T00:20:00.000Z',
    ]);
  });
});

// Es el ejemplo textual de RF-2.7, y la razón por la que la función devuelve
// TODOS los bloques y no solo el primero: la colisión se descubre comparando
// conjuntos, sin ninguna lógica de "hacia atrás".
describe('RF-2.7: la ocupación hacia atrás sale de comparar todos los bloques', () => {
  it('un corte a las 10:00 colisiona con una tintura que empieza 09:20', () => {
    const tintura = bloquesQueOcupa(aUtc(MARTES, '09:20', FUNES), 2, TAMANO);
    const corte = bloquesQueOcupa(aUtc(MARTES, '10:00', FUNES), 1, TAMANO);

    const ocupados = new Set(corte.map((b) => b.getTime()));
    const choca = tintura.some((b) => ocupados.has(b.getTime()));

    expect(choca, 'la tintura de 09:20 necesita las 10:00, que el corte ya tomó').toBe(true);
  });

  it('la misma tintura no colisiona con un corte a las 10:40', () => {
    const tintura = bloquesQueOcupa(aUtc(MARTES, '09:20', FUNES), 2, TAMANO);
    const corte = bloquesQueOcupa(aUtc(MARTES, '10:40', FUNES), 1, TAMANO);

    const ocupados = new Set(corte.map((b) => b.getTime()));
    expect(tintura.some((b) => ocupados.has(b.getTime()))).toBe(false);
  });
});

describe('bloquesQueOcupa: entradas que no pueden pasar', () => {
  const inicio = aUtc(MARTES, '10:00', FUNES);

  it('rechaza menos de un bloque', () => {
    expect(() => bloquesQueOcupa(inicio, 0, TAMANO)).toThrow(/bloque/i);
    expect(() => bloquesQueOcupa(inicio, -1, TAMANO)).toThrow(/bloque/i);
  });

  it('rechaza una cantidad de bloques que no sea entera', () => {
    expect(() => bloquesQueOcupa(inicio, 1.5, TAMANO)).toThrow(/bloque/i);
  });

  it('rechaza un tamaño de bloque que no sea un entero positivo', () => {
    expect(() => bloquesQueOcupa(inicio, 1, 0)).toThrow(/tamaño/i);
    expect(() => bloquesQueOcupa(inicio, 1, -40)).toThrow(/tamaño/i);
    expect(() => bloquesQueOcupa(inicio, 1, 40.5)).toThrow(/tamaño/i);
  });

  it('rechaza una fecha inválida', () => {
    expect(() => bloquesQueOcupa(new Date('no es una fecha'), 1, TAMANO)).toThrow();
  });

  // De esto depende el índice único de BloqueOcupado (D1): si un inicio entra con
  // segundos o milisegundos, la fila se inserta igual pero deja de ser igual a
  // cualquier otro bloque de la grilla, así que el índice no detecta nada y dos
  // turnos comparten tiempo. `new Date()` trae milisegundos, así que es un
  // descuido de una línea.
  it('rechaza un inicio con segundos o milisegundos', () => {
    expect(() => bloquesQueOcupa(new Date('2026-10-06T13:00:30.000Z'), 1, TAMANO)).toThrow(
      /segundo/i,
    );
    expect(() => bloquesQueOcupa(new Date('2026-10-06T13:00:00.500Z'), 1, TAMANO)).toThrow(
      /segundo/i,
    );
  });
});

describe('bloquesNecesarios', () => {
  // RF-2.6: "los bloques enteros que necesite, redondeando hacia arriba".
  it('redondea hacia arriba', () => {
    expect(bloquesNecesarios(10, TAMANO)).toBe(1); // afeitado
    expect(bloquesNecesarios(30, TAMANO)).toBe(1); // perfilado
    expect(bloquesNecesarios(40, TAMANO)).toBe(1); // corte: justo
    expect(bloquesNecesarios(41, TAMANO)).toBe(2); // un minuto de más ya pide otro bloque
    expect(bloquesNecesarios(75, TAMANO)).toBe(2); // tintura
    expect(bloquesNecesarios(80, TAMANO)).toBe(2); // justo
    expect(bloquesNecesarios(81, TAMANO)).toBe(3);
  });

  // Si el barbero carga un servicio de 90 minutos con bloques = 2, la agenda
  // sobrevende: el turno corre 90 minutos y la base solo reserva 80.
  it('coincide con el campo bloques de los ocho servicios del piloto', () => {
    const servicios: Array<[string, number, number]> = [
      ['Corte de pelo', 40, 1],
      ['Corte de pelo a tijera', 40, 1],
      ['Corte de pelo + barba', 40, 1],
      ['Perfilado y arreglo de barba', 30, 1],
      ['Afeitado de barba', 10, 1],
      ['Global', 75, 2],
      ['Mechas blancas/grises', 75, 2],
      ['Mechas rubias', 75, 2],
    ];

    for (const [nombre, duracionMin, bloques] of servicios) {
      expect(bloquesNecesarios(duracionMin, TAMANO), `${nombre} no cierra`).toBe(bloques);
    }
  });

  it('rechaza una duración o un tamaño que no sean enteros positivos', () => {
    expect(() => bloquesNecesarios(0, TAMANO)).toThrow(/duración/i);
    expect(() => bloquesNecesarios(-10, TAMANO)).toThrow(/duración/i);
    expect(() => bloquesNecesarios(40.5, TAMANO)).toThrow(/duración/i);
    expect(() => bloquesNecesarios(40, 0)).toThrow(/tamaño/i);
  });
});
