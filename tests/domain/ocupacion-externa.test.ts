import { describe, expect, it } from 'vitest';
import type { HorarioDeclarado } from '../../src/domain/availability';
import {
  type Intervalo,
  type ParametrosDeGrilla,
  type ServicioDeLaGrilla,
  construirGrilla,
  instantesOcupados,
  sePisan,
} from '../../src/domain/ocupacion-externa';
import { aLocal, aUtc } from '../../src/domain/time';

/**
 * Los datos son los del piloto (`datos-barberia.md`), con el mismo reparto que
 * `availability.test.ts`: la grilla se escribe como rangos para poder cotejarla
 * de un vistazo contra lo que declaró el barbero.
 *
 * Todo lo que se espera se lee en hora local de Funes. Un instante en UTC no se
 * puede comparar contra el documento.
 */
const FUNES = 'America/Argentina/Cordoba';

const PARAMETROS: ParametrosDeGrilla = { zonaHoraria: FUNES, bloqueMinutos: 40 };

const MARTES = '2026-10-06';
const SABADO = '2026-10-10';

function aMinutos(hora: string): number {
  const [h, m] = hora.split(':');
  return Number(h) * 60 + Number(m);
}

function aHora(minutos: number): string {
  const h = Math.floor(minutos / 60);
  const m = minutos % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function grilla(desde: string, hasta: string): string[] {
  const horas: string[] = [];
  for (let m = aMinutos(desde); m <= aMinutos(hasta); m += PARAMETROS.bloqueMinutos) {
    horas.push(aHora(m));
  }
  return horas;
}

function dias(diasSemana: number[], horas: string[]): HorarioDeclarado[] {
  return diasSemana.flatMap((diaSemana) => horas.map((hora) => ({ diaSemana, hora })));
}

const MAR_MIE_VIE = [2, 3, 5];

/** Corte de pelo: 1 bloque. El sábado va corrido, sin la pausa del mediodía. */
const CORTE: ServicioDeLaGrilla = {
  bloques: 1,
  horarios: [
    ...dias(MAR_MIE_VIE, [...grilla('09:20', '12:00'), ...grilla('14:00', '19:20')]),
    ...dias([6], grilla('09:20', '14:40')),
  ],
};

/** Global y mechas: 2 bloques, y por eso su grilla de inicios termina antes. */
const TINTURA: ServicioDeLaGrilla = {
  bloques: 2,
  horarios: [
    ...dias(MAR_MIE_VIE, [...grilla('09:20', '11:20'), ...grilla('14:00', '18:40')]),
    ...dias([6], grilla('09:20', '14:00')),
  ],
};

/** La ventana que cubre un día local entero, de medianoche a medianoche. */
function elDia(fecha: string): { desde: Date; hasta: Date } {
  const desde = aUtc(fecha, '00:00', FUNES);

  return { desde, hasta: new Date(desde.getTime() + 24 * 3_600_000) };
}

function intervaloLocal(fecha: string, desde: string, hasta: string): Intervalo {
  return { inicio: aUtc(fecha, desde, FUNES), fin: aUtc(fecha, hasta, FUNES) };
}

function horasDe(instantes: Date[]): string[] {
  return instantes.map((instante) => aLocal(instante, FUNES).hora);
}

function ocupados(args: {
  intervalos: Intervalo[];
  servicios?: ServicioDeLaGrilla[];
  fecha?: string;
}): string[] {
  const { intervalos, servicios = [CORTE], fecha = MARTES } = args;

  return horasDe(
    instantesOcupados({ intervalos, servicios, parametros: PARAMETROS, ...elDia(fecha) }),
  );
}

describe('construirGrilla: G, el conjunto de instantes que pueden ser inicio de un bloque', () => {
  it('son los horarios declarados del día, y ninguno de otro día', () => {
    const instantes = construirGrilla({
      servicios: [CORTE],
      parametros: PARAMETROS,
      ...elDia(MARTES),
    });

    expect(horasDe(instantes)).toEqual([...grilla('09:20', '12:00'), ...grilla('14:00', '19:20')]);
  });

  it('el sábado es otra grilla, porque los horarios son un dato por día', () => {
    const instantes = construirGrilla({
      servicios: [CORTE],
      parametros: PARAMETROS,
      ...elDia(SABADO),
    });

    expect(horasDe(instantes)).toEqual(grilla('09:20', '14:40'));
  });

  it('incluye los bloques de continuación de un servicio de más de uno', () => {
    const instantes = construirGrilla({
      servicios: [TINTURA],
      parametros: PARAMETROS,
      ...elDia(MARTES),
    });

    // La tintura no empieza a las 12:00 —su último inicio de la mañana es
    // 11:20— pero su segundo bloque cae ahí, y ese instante hay que poder tapar.
    expect(horasDe(instantes)).toContain('12:00');
    expect(horasDe(instantes)).toEqual([...grilla('09:20', '12:00'), ...grilla('14:00', '19:20')]);
  });

  it('junta los servicios sin repetir un instante', () => {
    const instantes = construirGrilla({
      servicios: [CORTE, TINTURA],
      parametros: PARAMETROS,
      ...elDia(MARTES),
    });

    expect(new Set(horasDe(instantes)).size).toBe(instantes.length);
  });

  it('viene en orden cronológico', () => {
    const instantes = construirGrilla({
      servicios: [CORTE, TINTURA],
      parametros: PARAMETROS,
      ...elDia(MARTES),
    });
    const tiempos = instantes.map((i) => i.getTime());

    expect(tiempos).toEqual([...tiempos].sort((a, b) => a - b));
  });

  it('sin servicios no hay grilla, y sin horarios declarados tampoco', () => {
    expect(construirGrilla({ servicios: [], parametros: PARAMETROS, ...elDia(MARTES) })).toEqual(
      [],
    );
    expect(
      construirGrilla({
        servicios: [{ bloques: 1, horarios: [] }],
        parametros: PARAMETROS,
        ...elDia(MARTES),
      }),
    ).toEqual([]);
  });

  it('un domingo cerrado no tiene ni un instante', () => {
    expect(
      construirGrilla({ servicios: [CORTE], parametros: PARAMETROS, ...elDia('2026-10-11') }),
    ).toEqual([]);
  });
});

describe('instantesOcupados: lo que toca el evento, aunque lo toque a medias (RF-3.2)', () => {
  it('un evento de 11:15 a 12:00 tapa los dos bloques que toca y ninguno más', () => {
    expect(ocupados({ intervalos: [intervaloLocal(MARTES, '11:15', '12:00')] })).toEqual([
      '10:40',
      '11:20',
    ]);
  });

  it('el bloque que arranca cuando el evento termina queda libre: el intervalo es semiabierto', () => {
    const horas = ocupados({ intervalos: [intervaloLocal(MARTES, '11:15', '12:00')] });

    expect(horas).not.toContain('12:00');
  });

  it('el bloque anterior al que arranca el evento también queda libre', () => {
    expect(ocupados({ intervalos: [intervaloLocal(MARTES, '12:00', '12:40')] })).toEqual(['12:00']);
  });

  it('un evento que arranca antes de abrir tapa lo de la jornada y nada de lo que no existe', () => {
    expect(ocupados({ intervalos: [intervaloLocal(MARTES, '07:00', '09:40')] })).toEqual(['09:20']);
  });

  it('un evento de duración cero no tapa nada', () => {
    expect(ocupados({ intervalos: [intervaloLocal(MARTES, '11:00', '11:00')] })).toEqual([]);
  });

  it('sin eventos no hay nada ocupado', () => {
    expect(ocupados({ intervalos: [] })).toEqual([]);
  });

  it('dos eventos se suman sin repetir el bloque que comparten', () => {
    const horas = ocupados({
      intervalos: [
        intervaloLocal(MARTES, '09:30', '10:10'),
        intervaloLocal(MARTES, '10:05', '10:30'),
      ],
    });

    expect(horas).toEqual(['09:20', '10:00']);
  });

  it('el resultado viene ordenado', () => {
    const horas = ocupados({
      intervalos: [
        intervaloLocal(MARTES, '18:00', '18:20'),
        intervaloLocal(MARTES, '09:30', '09:40'),
        intervaloLocal(MARTES, '14:10', '14:20'),
      ],
    });

    expect(horas).toEqual(['09:20', '14:00', '18:00']);
  });
});

describe('instantesOcupados: el bloqueo de Fresha, medido el 2026-12-01', () => {
  it('los 55 minutos de las 13:00 tapan los dos bloques del sábado que toca', () => {
    expect(
      ocupados({ intervalos: [intervaloLocal(SABADO, '13:00', '13:55')], fecha: SABADO }),
    ).toEqual(['12:40', '13:20']);
  });

  it('el mismo bloqueo un martes no tapa nada, porque cae en la pausa del mediodía', () => {
    expect(ocupados({ intervalos: [intervaloLocal(MARTES, '13:00', '13:55')] })).toEqual([]);
  });
});

describe('instantesOcupados: un día completo tapa el día entero (RF-3.3)', () => {
  it('sin un solo caso especial: es un intervalo largo y el mismo cruce lo resuelve', () => {
    const { desde, hasta } = elDia(MARTES);

    expect(
      ocupados({ intervalos: [{ inicio: desde, fin: hasta }], servicios: [CORTE, TINTURA] }),
    ).toEqual([...grilla('09:20', '12:00'), ...grilla('14:00', '19:20')]);
  });

  it('unas vacaciones que empiezan antes de la ventana igual tapan el día', () => {
    const { desde, hasta } = elDia(MARTES);
    const vacaciones = {
      inicio: new Date(desde.getTime() - 5 * 24 * 3_600_000),
      fin: new Date(hasta.getTime() + 5 * 24 * 3_600_000),
    };

    expect(ocupados({ intervalos: [vacaciones] })).toEqual([
      ...grilla('09:20', '12:00'),
      ...grilla('14:00', '19:20'),
    ]);
  });
});

describe('instantesOcupados: la propiedad que hace que esto sirva para todos los servicios', () => {
  /**
   * Es el punto del plan §4.3 y el motivo por el que G no es una red de 40
   * minutos: los horarios son un dato por servicio, y dos servicios pueden no
   * compartir ninguna red. El piloto hoy los comparte, así que este caso se
   * construye a mano: si alguien "simplifica" G a una progresión única, estos
   * dos tests se caen.
   */
  const A_LAS_NUEVE: ServicioDeLaGrilla = { bloques: 1, horarios: dias([2], ['09:00']) };
  const A_LAS_NUEVE_Y_VEINTE: ServicioDeLaGrilla = { bloques: 1, horarios: dias([2], ['09:20']) };

  it('un evento tapa los candidatos de los dos servicios aunque no compartan red', () => {
    expect(
      ocupados({
        intervalos: [intervaloLocal(MARTES, '09:30', '09:40')],
        servicios: [A_LAS_NUEVE, A_LAS_NUEVE_Y_VEINTE],
      }),
    ).toEqual(['09:00', '09:20']);
  });

  it('y tapa solo al que toca cuando toca a uno solo', () => {
    expect(
      ocupados({
        intervalos: [intervaloLocal(MARTES, '09:05', '09:10')],
        servicios: [A_LAS_NUEVE, A_LAS_NUEVE_Y_VEINTE],
      }),
    ).toEqual(['09:00']);
  });

  it('el segundo bloque de un servicio largo se puede tapar sin que ningún turno arranque ahí', () => {
    // 12:00 no es un inicio declarado de la tintura: es su segundo bloque
    // cuando empieza a las 11:20. Si no estuviera en G, un evento de las 12:10
    // dejaría esa tintura ofrecible con el bloque de atrás tomado.
    expect(
      ocupados({ intervalos: [intervaloLocal(MARTES, '12:10', '12:20')], servicios: [TINTURA] }),
    ).toEqual(['12:00']);
  });
});

describe('construirGrilla: una hora declarada que ese día no existe', () => {
  /**
   * Multi-tenant: la segunda barbería puede estar en una zona que salta el
   * horario de verano. `availability.ts` ya saltea ese horario de ese día
   * —`instanteDe`, y el comentario dice por qué— así que ese candidato no
   * existe ese día y acá no hay nada que tapar. Si este módulo lanzara, un
   * domingo al año voltearía el ciclo de sincronización entero.
   */
  const NUEVA_YORK = 'America/New_York';
  const EL_DOMINGO_DEL_SALTO = '2026-03-08'; // el reloj pasa de 02:00 a 03:00

  const DOS_Y_MEDIA_Y_CUATRO: ServicioDeLaGrilla = {
    bloques: 1,
    horarios: [
      { diaSemana: 0, hora: '02:30' },
      { diaSemana: 0, hora: '04:00' },
    ],
  };

  it('se saltea en vez de voltear la sincronización, y el resto del día sigue', () => {
    const desde = new Date('2026-03-08T05:00:00.000Z');
    const hasta = new Date('2026-03-09T04:00:00.000Z');

    const instantes = construirGrilla({
      servicios: [DOS_Y_MEDIA_Y_CUATRO],
      parametros: { zonaHoraria: NUEVA_YORK, bloqueMinutos: 40 },
      desde,
      hasta,
    });

    expect(instantes.map((i) => aLocal(i, NUEVA_YORK).hora)).toEqual(['04:00']);
    expect(aLocal(instantes[0], NUEVA_YORK).fecha).toBe(EL_DOMINGO_DEL_SALTO);
  });
});

describe('instantesOcupados: la ventana acota lo que se devuelve', () => {
  it('no devuelve un instante de antes de la ventana, porque nadie lo borraría después', () => {
    const { hasta } = elDia(MARTES);
    const desdeElMediodia = aUtc(MARTES, '12:00', FUNES);

    const horas = horasDe(
      instantesOcupados({
        intervalos: [{ inicio: aUtc(MARTES, '00:00', FUNES), fin: hasta }],
        servicios: [CORTE],
        parametros: PARAMETROS,
        desde: desdeElMediodia,
        hasta,
      }),
    );

    expect(horas).toEqual(['12:00', ...grilla('14:00', '19:20')]);
  });

  it('un evento de otro día no entra por la ventana', () => {
    expect(ocupados({ intervalos: [intervaloLocal(SABADO, '10:00', '11:00')] })).toEqual([]);
  });

  it('una ventana invertida no devuelve nada', () => {
    const { desde, hasta } = elDia(MARTES);

    expect(
      instantesOcupados({
        intervalos: [{ inicio: desde, fin: hasta }],
        servicios: [CORTE],
        parametros: PARAMETROS,
        desde: hasta,
        hasta: desde,
      }),
    ).toEqual([]);
  });

  it('la ventana cubre varios días y cada uno trae su grilla', () => {
    const viernes = aUtc('2026-10-09', '00:00', FUNES);
    const horas = horasDe(
      instantesOcupados({
        intervalos: [{ inicio: viernes, fin: new Date(viernes.getTime() + 48 * 3_600_000) }],
        servicios: [CORTE],
        parametros: PARAMETROS,
        desde: viernes,
        hasta: new Date(viernes.getTime() + 48 * 3_600_000),
      }),
    );

    // Viernes con pausa y sábado corrido: 14 + 9 instantes.
    expect(horas.length).toBe(23);
  });
});

describe('instantesOcupados: devuelve instantes de bloque de verdad', () => {
  it('cada uno cae en un minuto exacto, que es lo que exige BloqueOcupado', () => {
    const instantes = instantesOcupados({
      intervalos: [intervaloLocal(MARTES, '09:30', '19:00')],
      servicios: [CORTE, TINTURA],
      parametros: PARAMETROS,
      ...elDia(MARTES),
    });

    expect(instantes.length).toBeGreaterThan(0);
    for (const instante of instantes) {
      expect(instante.getUTCSeconds()).toBe(0);
      expect(instante.getUTCMilliseconds()).toBe(0);
    }
  });

  it('no devuelve dos veces el mismo instante, que rompería el índice único', () => {
    const instantes = instantesOcupados({
      intervalos: [intervaloLocal(MARTES, '09:00', '20:00')],
      servicios: [CORTE, TINTURA],
      parametros: PARAMETROS,
      ...elDia(MARTES),
    });
    const tiempos = instantes.map((i) => i.getTime());

    expect(new Set(tiempos).size).toBe(tiempos.length);
  });

  it('no toca las listas que recibe', () => {
    const intervalos = [intervaloLocal(MARTES, '09:30', '10:10')];
    const servicios = [CORTE];

    instantesOcupados({ intervalos, servicios, parametros: PARAMETROS, ...elDia(MARTES) });

    expect(intervalos).toHaveLength(1);
    expect(servicios[0].horarios).toBe(CORTE.horarios);
  });
});

describe('instantesOcupados: lo que no se acepta', () => {
  const { desde, hasta } = elDia(MARTES);
  const unEvento = [intervaloLocal(MARTES, '09:30', '10:10')];

  it.each([0, -40, 40.5, Number.NaN])(
    'un bloque de %s minutos no es un bloque',
    (bloqueMinutos) => {
      expect(() =>
        instantesOcupados({
          intervalos: unEvento,
          servicios: [CORTE],
          parametros: { zonaHoraria: FUNES, bloqueMinutos },
          desde,
          hasta,
        }),
      ).toThrow(/bloque/i);
    },
  );

  it('un servicio de cero bloques', () => {
    expect(() =>
      instantesOcupados({
        intervalos: unEvento,
        servicios: [{ bloques: 0, horarios: dias([2], ['09:20']) }],
        parametros: PARAMETROS,
        desde,
        hasta,
      }),
    ).toThrow(/al menos un bloque/i);
  });

  it('una hora declarada que no es una hora', () => {
    expect(() =>
      instantesOcupados({
        intervalos: unEvento,
        servicios: [{ bloques: 1, horarios: [{ diaSemana: 2, hora: '9:20' }] }],
        parametros: PARAMETROS,
        desde,
        hasta,
      }),
    ).toThrow(/HH:mm/);
  });

  it('un día de la semana que no existe', () => {
    expect(() =>
      instantesOcupados({
        intervalos: unEvento,
        servicios: [{ bloques: 1, horarios: [{ diaSemana: 7, hora: '09:20' }] }],
        parametros: PARAMETROS,
        desde,
        hasta,
      }),
    ).toThrow(/0 \(domingo\) a 6/);
  });

  it('un intervalo que termina antes de empezar', () => {
    expect(() =>
      instantesOcupados({
        intervalos: [{ inicio: hasta, fin: desde }],
        servicios: [CORTE],
        parametros: PARAMETROS,
        desde,
        hasta,
      }),
    ).toThrow(/termina antes/i);
  });

  it('una fecha que no es una fecha', () => {
    expect(() =>
      instantesOcupados({
        intervalos: [{ inicio: new Date(Number.NaN), fin: hasta }],
        servicios: [CORTE],
        parametros: PARAMETROS,
        desde,
        hasta,
      }),
    ).toThrow(/válida/i);
  });
});

describe('sePisan: la regla de solapamiento, que ahora tiene dos usos (C21)', () => {
  const rato = (desde: string, hasta: string): Intervalo => ({
    inicio: aUtc(MARTES, desde, FUNES),
    fin: aUtc(MARTES, hasta, FUNES),
  });

  it('dos intervalos que se cruzan a medias se pisan', () => {
    expect(sePisan(rato('14:00', '14:40'), rato('14:30', '15:00'))).toBe(true);
    expect(sePisan(rato('14:30', '15:00'), rato('14:00', '14:40'))).toBe(true);
  });

  it('uno adentro del otro se pisa, de los dos lados', () => {
    expect(sePisan(rato('14:00', '14:40'), rato('14:10', '14:20'))).toBe(true);
    expect(sePisan(rato('14:10', '14:20'), rato('14:00', '14:40'))).toBe(true);
  });

  it('pegados no se pisan: el que termina cuando el otro empieza', () => {
    expect(sePisan(rato('13:20', '14:00'), rato('14:00', '14:40'))).toBe(false);
    expect(sePisan(rato('14:00', '14:40'), rato('14:40', '15:20'))).toBe(false);
  });

  it('separados no se pisan', () => {
    expect(sePisan(rato('09:20', '10:00'), rato('14:00', '14:40'))).toBe(false);
  });

  // Es la misma salvedad que ya traia `instantesOcupados`: un evento de
  // duracion cero no ocupa nada, ni siquiera el instante en el que cae.
  it('un intervalo vacío no pisa nada, ni a sí mismo', () => {
    expect(sePisan(rato('14:00', '14:00'), rato('14:00', '14:40'))).toBe(false);
    expect(sePisan(rato('14:00', '14:40'), rato('14:00', '14:00'))).toBe(false);
    expect(sePisan(rato('14:00', '14:00'), rato('14:00', '14:00'))).toBe(false);
  });
});
