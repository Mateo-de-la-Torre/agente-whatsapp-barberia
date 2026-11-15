import { describe, expect, it } from 'vitest';
import {
  type HorarioDeclarado,
  type ParametrosAgenda,
  type ServicioAgenda,
  evaluarDisponibilidad,
  horarioAlQueApuntaba,
  horarioVigente,
  horariosOfrecibles,
  rangoDeOcupacion,
  revisarInicio,
} from '../../src/domain/availability';
import { bloquesQueOcupa } from '../../src/domain/blocks';
import { aLocal, aUtc } from '../../src/domain/time';

/**
 * Los datos son los del piloto (`datos-barberia.md`), expandidos acá igual que en
 * `prisma/seed.ts`: rangos de la grilla de 40 minutos desde las 09:20. Se escriben
 * como rangos y no como lista para que se puedan cotejar de un vistazo contra el
 * documento, que es lo que declaró el barbero.
 *
 * Todo lo que se espera se lee en hora local de Funes, nunca en UTC: "el martes a
 * las 09:20" se compara contra el documento, su instante en UTC no.
 */
const FUNES = 'America/Argentina/Cordoba';

const PARAMETROS: ParametrosAgenda = {
  zonaHoraria: FUNES,
  bloqueMinutos: 40,
  ventanaReservaDias: 14,
  anticipacionMinimaMin: 60,
  maxOfrecidos: 3,
};

/** Lunes 09:00 en Funes. La ventana arranca a las 10:00 de ese lunes, que está cerrado. */
const AHORA = new Date('2026-10-05T12:00:00.000Z');
/** Martes 09:00 en Funes: el día ya empezó y la anticipación mínima muerde. */
const AHORA_MARTES = new Date('2026-10-06T12:00:00.000Z');

const MARTES = '2026-10-06';
const JUEVES = '2026-10-08';
const DOMINGO = '2026-10-11';

function aMinutos(hora: string): number {
  const [h, m] = hora.split(':');
  return Number(h) * 60 + Number(m);
}

function aHora(minutos: number): string {
  const h = Math.floor(minutos / 60);
  const m = minutos % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Los horarios de la grilla de 40 minutos entre dos extremos, los dos incluidos. */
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

/** Corte de pelo: 40 min, 1 bloque, AGENDA_ESTANDAR. */
const CORTE: ServicioAgenda = {
  bloques: 1,
  horarios: [
    ...dias(MAR_MIE_VIE, [...grilla('09:20', '12:00'), ...grilla('14:00', '19:20')]),
    ...dias([4], [...grilla('09:20', '11:20'), ...grilla('14:00', '18:40')]),
    ...dias([6], grilla('09:20', '14:40')),
  ],
};

/** Global y mechas: 75 min, 2 bloques, AGENDA_TINTURA. */
const TINTURA: ServicioAgenda = {
  bloques: 2,
  horarios: [
    ...dias(MAR_MIE_VIE, [...grilla('09:20', '11:20'), ...grilla('14:00', '18:40')]),
    ...dias([4], [...grilla('09:20', '10:40'), ...grilla('14:00', '18:00')]),
    ...dias([6], grilla('09:20', '14:00')),
  ],
};

/** Los horarios devueltos como horas locales, para poder leer las expectativas. */
function horasDe(horarios: Date[]): string[] {
  return horarios.map((h) => aLocal(h, FUNES).hora);
}

function fechasDe(horarios: Date[]): string[] {
  return horarios.map((h) => aLocal(h, FUNES).fecha);
}

describe('horariosOfrecibles: el caso feliz (RF-2.3)', () => {
  it('pedir un corte para un martes devuelve 3 horarios de la lista declarada', () => {
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: MARTES },
    });

    // El pedido no fija hora, así que se reparten a lo largo del martes
    // (RF-2.16) en vez de ser los tres primeros de la grilla.
    expect(horasDe(horarios)).toEqual(['09:20', '14:00', '19:20']);
    expect(fechasDe(horarios)).toEqual([MARTES, MARTES, MARTES]);
  });

  it('devuelve instantes en UTC, no horas locales disfrazadas', () => {
    const [primero] = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: MARTES },
    });

    // Funes es UTC−3 todo el año: las 09:20 locales son las 12:20 Z.
    expect(primero.toISOString()).toBe('2026-10-06T12:20:00.000Z');
  });

  it('sin preferencia reparte el día más próximo con lugar', () => {
    // El lunes está cerrado, así que el día más próximo es el martes.
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
    });

    expect(horasDe(horarios)).toEqual(['09:20', '14:00', '19:20']);
    expect(fechasDe(horarios)).toEqual([MARTES, MARTES, MARTES]);
  });

  it('no devuelve más de lo que se le pide', () => {
    for (const maxOfrecidos of [1, 2, 3]) {
      const horarios = horariosOfrecibles({
        servicio: CORTE,
        ocupados: [],
        parametros: { ...PARAMETROS, maxOfrecidos },
        ahora: AHORA,
      });
      expect(horarios).toHaveLength(maxOfrecidos);
    }
  });

  it('los devuelve en orden cronológico', () => {
    // Se eligen por cercanía a lo que pidió el cliente, pero se devuelven en
    // orden: se leen dentro de un mensaje, y "16:40 · 17:20 · 16:00" se lee mal.
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: MARTES, hora: '17:00' },
    });

    const instantes = horarios.map((h) => h.getTime());
    expect([...instantes].sort((a, b) => a - b)).toEqual(instantes);
  });

  it('no toca lo que recibe', () => {
    const ocupados = [aUtc(MARTES, '10:00', FUNES)];
    const horariosDeclarados = [...CORTE.horarios];

    horariosOfrecibles({
      servicio: CORTE,
      ocupados,
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: MARTES },
    });

    expect(ocupados).toHaveLength(1);
    expect(CORTE.horarios).toEqual(horariosDeclarados);
  });
});

describe('RF-2.5 y RF-2.8: los horarios salen de la lista declarada', () => {
  /** Todo lo ofrecible de la ventana, sin recortar a tres. */
  function todos(servicio: ServicioAgenda, ahora = AHORA): Date[] {
    return horariosOfrecibles({
      servicio,
      ocupados: [],
      parametros: { ...PARAMETROS, maxOfrecidos: 500 },
      ahora,
    });
  }

  it('cada horario ofrecido figura en la lista declarada de su día', () => {
    const declarados = new Set(CORTE.horarios.map((h) => `${h.diaSemana} ${h.hora}`));

    for (const horario of todos(CORTE)) {
      const local = aLocal(horario, FUNES);
      expect(declarados, `${local.fecha} ${local.hora} no está declarado`).toContain(
        `${local.diaSemana} ${local.hora}`,
      );
    }
  });

  it('un día sin renglones no aporta nada: el domingo y el lunes están cerrados', () => {
    const diasOfrecidos = new Set(todos(CORTE).map((h) => aLocal(h, FUNES).diaSemana));
    expect(diasOfrecidos.has(0)).toBe(false);
    expect(diasOfrecidos.has(1)).toBe(false);
    expect(diasOfrecidos.size).toBeGreaterThan(0);
  });

  it('la pausa del mediodía es la ausencia de renglones, no una regla', () => {
    // El martes no tiene 12:40 ni 13:20 declarados; el sábado sí, porque cierra
    // a las 14:40 y no corta al mediodía. Nada de eso se calcula acá.
    const delMartes = todos(CORTE).filter((h) => aLocal(h, FUNES).fecha === MARTES);
    expect(horasDe(delMartes)).not.toContain('12:40');
    expect(horasDe(delMartes)).not.toContain('13:20');

    const delSabado = todos(CORTE).filter((h) => aLocal(h, FUNES).diaSemana === 6);
    expect(horasDe(delSabado)).toContain('12:40');
  });

  it('cada servicio usa su propia lista: la tintura cierra antes', () => {
    const corte = todos(CORTE).filter((h) => aLocal(h, FUNES).fecha === MARTES);
    const tintura = todos(TINTURA).filter((h) => aLocal(h, FUNES).fecha === MARTES);

    expect(horasDe(corte)).toContain('19:20');
    expect(horasDe(tintura)).not.toContain('19:20');
    expect(horasDe(tintura)).toContain('18:40');
  });

  it('sin horarios declarados no hay nada que ofrecer', () => {
    // El negocio sin configurar y la agenda llena son dos mensajes distintos, y
    // de eso se encarga el ejecutor (T15): acá los dos casos son una lista vacía.
    expect(todos({ bloques: 1, horarios: [] })).toEqual([]);
  });
});

describe('la ventana de reserva (RF-2.3)', () => {
  it('no ofrece nada antes de la anticipación mínima', () => {
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA_MARTES, // 09:00 local, así que la ventana abre 10:00
      preferencia: { fecha: MARTES },
    });

    // El reparto arranca en el primer horario que entra en la ventana.
    expect(horasDe(horarios)).toEqual(['10:00', '14:40', '19:20']);
  });

  it('el borde de la anticipación es inclusivo', () => {
    // A las 09:00 con 60 minutos de anticipación, las 10:00 entran justo. Si
    // fuera exclusivo, el cliente perdería un turno real cada vez.
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: new Date('2026-10-06T12:00:00.000Z'),
      preferencia: { fecha: MARTES },
    });
    expect(horasDe(horarios)[0]).toBe('10:00');
  });

  it('usa la anticipación configurada y no una fija', () => {
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: { ...PARAMETROS, anticipacionMinimaMin: 0 },
      ahora: AHORA_MARTES,
      preferencia: { fecha: MARTES },
    });
    expect(horasDe(horarios)[0]).toBe('09:20');
  });

  it('no ofrece más allá de la ventana configurada', () => {
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: { ...PARAMETROS, ventanaReservaDias: 2, maxOfrecidos: 500 },
      ahora: AHORA,
    });

    // Del lunes 10:00 al miércoles 09:00: entra el martes entero y nada más.
    expect(new Set(fechasDe(horarios))).toEqual(new Set([MARTES]));
    expect(horarios).toHaveLength(14);
  });

  it('con la ventana del piloto llega bastante más lejos', () => {
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: { ...PARAMETROS, maxOfrecidos: 500 },
      ahora: AHORA,
    });
    expect(new Set(fechasDe(horarios)).size).toBeGreaterThan(1);
    expect(fechasDe(horarios).at(-1)).toBe('2026-10-17'); // el sábado de la segunda semana
  });

  it('una ventana que termina antes de empezar no ofrece nada', () => {
    expect(
      horariosOfrecibles({
        servicio: CORTE,
        ocupados: [],
        parametros: { ...PARAMETROS, ventanaReservaDias: 0 },
        ahora: AHORA,
      }),
    ).toEqual([]);
  });
});

describe('la preferencia del cliente', () => {
  it('el día pedido va primero, aunque haya horarios antes', () => {
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: JUEVES },
    });

    expect(fechasDe(horarios)).toEqual([JUEVES, JUEVES, JUEVES]);
    // El jueves cierra a las 18:40, y el reparto se adapta a ese día.
    expect(horasDe(horarios)).toEqual(['09:20', '14:00', '18:40']);
  });

  it('el día pedido pesa más que una hora más cercana de otro día', () => {
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: JUEVES, hora: '09:20' },
    });

    // El martes también tiene un 09:20 exacto, y queda afuera igual.
    expect(fechasDe(horarios)).toEqual([JUEVES, JUEVES, JUEVES]);
  });

  it('si el día pedido no tiene nada, sigue con el resto en orden', () => {
    // RF-2.10: pedir un domingo no es un error, es ofrecer alternativas. El
    // mensaje con el horario vigente lo arma el ejecutor.
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: DOMINGO },
    });

    expect(horarios).toHaveLength(3);
    expect(fechasDe(horarios)).toEqual([MARTES, MARTES, MARTES]);
  });

  it('la hora pedida acerca los horarios más cercanos de la grilla', () => {
    // RF-2.11: "tipo 5 de la tarde" no cae en la grilla, y el bloque más cercano
    // es el que se ofrece, en vez de rechazar el pedido.
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: MARTES, hora: '17:00' },
    });

    // El tercero sale por cercanía y no por alternar: las 16:00 están a 60
    // minutos y las 18:00 a 80, así que entran las 16:00 aunque ya haya un
    // horario anterior en la lista.
    expect(horasDe(horarios)).toEqual(['16:00', '16:40', '17:20']);
  });

  it('con un hueco de un lado, igual ofrece de los dos (RF-2.11)', () => {
    // El jueves es el único día sin las 12:00, y la pausa del mediodía deja dos
    // horas sin nada. Por distancia sola, las 10:00 empatan exactamente con las
    // 14:00 —120 minutos las dos— y ganaba la más temprana, así que al que pedía
    // las 12 se le ofrecían tres horarios anteriores y ninguno después: no podía
    // elegir entre adelantarse o esperar, que es la decisión que está tomando.
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: JUEVES, hora: '12:00' },
    });

    expect(horasDe(horarios)).toEqual(['10:40', '11:20', '14:00']);
  });

  it('y también cuando el otro lado está más lejos', () => {
    // Acá no hay empate: las 14:00 están a 150 minutos de las 11:30 y las 10:00
    // a 90. Entran igual, porque el lugar reservado es para el otro lado y no
    // para el que esté más cerca.
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: JUEVES, hora: '11:30' },
    });

    expect(horasDe(horarios)).toEqual(['10:40', '11:20', '14:00']);
  });

  it('si no hay nada del otro lado, ofrece lo que hay', () => {
    // Las 21:00 de un martes: el día cerró a las 19:20, así que no existe ningún
    // horario después y los tres salen de antes, por cercanía.
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: MARTES, hora: '21:00' },
    });

    expect(horasDe(horarios)).toEqual(['18:00', '18:40', '19:20']);
  });

  it('con una hora que sí está en la grilla, esa es la más cercana', () => {
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: { ...PARAMETROS, maxOfrecidos: 1 },
      ahora: AHORA,
      preferencia: { fecha: MARTES, hora: '15:20' },
    });

    expect(horasDe(horarios)).toEqual(['15:20']);
  });

  it('a igual distancia, primero el más temprano', () => {
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: { ...PARAMETROS, maxOfrecidos: 1 },
      ahora: AHORA,
      preferencia: { fecha: MARTES, hora: '17:00' },
    });

    // 16:40 y 17:20 están a 20 minutos los dos.
    expect(horasDe(horarios)).toEqual(['16:40']);
  });

  it('la hora pedida sin día ordena en todos los días', () => {
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: { ...PARAMETROS, maxOfrecidos: 2 },
      ahora: AHORA,
      preferencia: { hora: '19:20' },
    });

    // Las 19:20 existen exactas varios días; entre empates gana el más próximo
    // en el calendario, así que son el martes y el miércoles.
    expect(horasDe(horarios)).toEqual(['19:20', '19:20']);
    expect(fechasDe(horarios)).toEqual([MARTES, '2026-10-07']);
  });

  it('una preferencia vacía es como no tener preferencia', () => {
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: {},
    });
    expect(horasDe(horarios)).toEqual(['09:20', '14:00', '19:20']);
  });
});

describe('ocupación: el descarte, horario por horario', () => {
  it('descarta el horario cuyo bloque está tomado', () => {
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [aUtc(MARTES, '10:00', FUNES)],
      parametros: PARAMETROS,
      ahora: AHORA,
      // Se pide la hora tomada: lo que se mira acá es el descarte, no el
      // reparto de RF-2.16, y así este test no depende de esa política.
      preferencia: { fecha: MARTES, hora: '10:00' },
    });

    expect(horasDe(horarios)).toEqual(['09:20', '10:40', '11:20']);
  });

  // Sin un servicio de dos bloques nada obliga a que `servicio.bloques` llegue
  // a `bloquesQueOcupa`: con uno solo, pasar un 1 fijo daría el mismo resultado.
  it('un servicio de dos bloques se cae si el segundo está tomado', () => {
    const horarios = horariosOfrecibles({
      servicio: TINTURA,
      ocupados: [aUtc(MARTES, '10:00', FUNES)],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: MARTES, hora: '10:00' },
    });

    // Las 09:20 necesitan 09:20 y 10:00; las 10:00, 10:00 y 10:40.
    expect(horasDe(horarios)).toEqual(['10:40', '11:20', '14:00']);
  });

  it('usa el tamaño de bloque configurado y no uno fijo', () => {
    const horarios = horariosOfrecibles({
      servicio: TINTURA,
      ocupados: [aUtc(MARTES, '10:00', FUNES)],
      parametros: { ...PARAMETROS, bloqueMinutos: 30 },
      ahora: AHORA,
      preferencia: { fecha: MARTES, hora: '10:00' },
    });

    // Con bloques de 30, las 09:20 necesitan 09:20 y 09:50, así que sobreviven.
    expect(horasDe(horarios)).toEqual(['09:20', '10:40', '11:20']);
  });

  it('un bloque ocupado de otro día no molesta', () => {
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [aUtc(JUEVES, '10:00', FUNES)],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: MARTES, hora: '10:00' },
    });

    expect(horasDe(horarios)).toEqual(['09:20', '10:00', '10:40']);
  });
});

describe('zona horaria: nada está fijo en UTC−3', () => {
  it('saltea la hora local que no existe por el cambio de horario', () => {
    // El 14 de marzo de 2027 el reloj de Nueva York salta de 02:00 a 03:00, así
    // que las 02:20 de ese domingo no existen: ofrecerlas agendaría un turno a
    // una hora que el barbero no declaró, y hacer fallar la búsqueda entera
    // dejaría a esa barbería sin disponibilidad por dos semanas. Se saltea ese
    // horario de ese día y nada más.
    const horarios = horariosOfrecibles({
      servicio: { bloques: 1, horarios: [{ diaSemana: 0, hora: '02:20' }] },
      ocupados: [],
      parametros: { ...PARAMETROS, zonaHoraria: 'America/New_York', maxOfrecidos: 500 },
      ahora: new Date('2027-03-10T12:00:00.000Z'),
    });

    expect(horarios.map((h) => h.toISOString())).toEqual(['2027-03-21T06:20:00.000Z']);
  });
});

describe('entradas que no pueden pasar', () => {
  const base = { servicio: CORTE, ocupados: [], parametros: PARAMETROS, ahora: AHORA };

  it('rechaza un máximo de horarios que no sea un entero positivo', () => {
    for (const maxOfrecidos of [0, -1, 2.5]) {
      expect(() =>
        horariosOfrecibles({ ...base, parametros: { ...PARAMETROS, maxOfrecidos } }),
      ).toThrow(/máximo/i);
    }
  });

  it('rechaza una ventana o una anticipación negativas', () => {
    expect(() =>
      horariosOfrecibles({ ...base, parametros: { ...PARAMETROS, ventanaReservaDias: -1 } }),
    ).toThrow(/ventana/i);
    expect(() =>
      horariosOfrecibles({ ...base, parametros: { ...PARAMETROS, anticipacionMinimaMin: -1 } }),
    ).toThrow(/anticipación/i);
  });

  it('rechaza un tamaño de bloque o una cantidad de bloques inválidos', () => {
    expect(() =>
      horariosOfrecibles({ ...base, parametros: { ...PARAMETROS, bloqueMinutos: 0 } }),
    ).toThrow(/bloque/i);
    expect(() => horariosOfrecibles({ ...base, servicio: { ...CORTE, bloques: 0 } })).toThrow(
      /bloque/i,
    );
  });

  it('rechaza un ahora inválido', () => {
    expect(() => horariosOfrecibles({ ...base, ahora: new Date('no es una fecha') })).toThrow();
  });

  it('rechaza una zona inexistente', () => {
    expect(() =>
      horariosOfrecibles({ ...base, parametros: { ...PARAMETROS, zonaHoraria: 'Marte/Olympus' } }),
    ).toThrow(/Marte\/Olympus/);
  });

  // De esto depende que saltear el salto de horario sea seguro: con la hora
  // declarada ya validada, lo único que puede fallar al convertirla es el salto.
  // Sin esta validación, un '25:00' mal cargado se saltearía en silencio todos
  // los días y el barbero vería un horario que nunca se ofrece.
  it('rechaza un horario declarado mal cargado', () => {
    for (const hora of ['9:20', '25:00', '09:70', '09:20:00', '']) {
      expect(() =>
        horariosOfrecibles({
          ...base,
          servicio: { bloques: 1, horarios: [{ diaSemana: 2, hora }] },
        }),
      ).toThrow(/hora/i);
    }
  });

  it('rechaza un día de la semana que no exista', () => {
    for (const diaSemana of [-1, 7, 1.5]) {
      expect(() =>
        horariosOfrecibles({
          ...base,
          servicio: { bloques: 1, horarios: [{ diaSemana, hora: '09:20' }] },
        }),
      ).toThrow(/día/i);
    }
  });

  it('rechaza una preferencia mal formada', () => {
    expect(() => horariosOfrecibles({ ...base, preferencia: { fecha: '6 de octubre' } })).toThrow(
      /fecha/i,
    );
    // Bien formada pero inexistente: el 31 de febrero no es un día.
    expect(() => horariosOfrecibles({ ...base, preferencia: { fecha: '2026-02-31' } })).toThrow();
    expect(() => horariosOfrecibles({ ...base, preferencia: { hora: '5 de la tarde' } })).toThrow(
      /hora/i,
    );
  });

  it('rechaza un bloque ocupado que no sea una fecha válida', () => {
    expect(() => horariosOfrecibles({ ...base, ocupados: [new Date('no es una fecha')] })).toThrow(
      /ocupado/i,
    );
  });
});

/**
 * De acá para abajo, el descarte por ocupación mirado de verdad (RF-2.7, RF-2.9).
 * La aritmética de los bloques ya está probada en `tests/domain/blocks.test.ts`:
 * lo que se verifica acá es que la búsqueda la use, en los dos sentidos, y con
 * qué rango de bloques hay que alimentarla.
 */

/** Todo lo ofrecible del martes, sin recortar a tres, con esos bloques tomados. */
function horasDelMartes(servicio: ServicioAgenda, ocupados: Date[]): string[] {
  return horariosOfrecibles({
    servicio,
    ocupados,
    parametros: { ...PARAMETROS, maxOfrecidos: 500 },
    ahora: AHORA,
  })
    .filter((h) => aLocal(h, FUNES).fecha === MARTES)
    .map((h) => aLocal(h, FUNES).hora);
}

/** Los bloques que ocuparía un turno de ese servicio a esa hora del martes. */
function turnoDelMartes(hora: string, servicio: ServicioAgenda): Date[] {
  return bloquesQueOcupa(aUtc(MARTES, hora, FUNES), servicio.bloques, PARAMETROS.bloqueMinutos);
}

describe('RF-2.7: la ocupación corre en los dos sentidos', () => {
  it('un corte a las 10:00 elimina las 09:20 de las opciones de tintura', () => {
    // El ejemplo textual de RF-2.7 y el "Hecho cuando" de esta tarea. Es el
    // sentido "hacia atrás": lo ocupado son las 10:00, y lo que se cae es un
    // horario anterior, porque la tintura necesita 09:20 y 10:00.
    expect(horasDelMartes(TINTURA, [])).toContain('09:20');

    const conCorte = horasDelMartes(TINTURA, turnoDelMartes('10:00', CORTE));
    expect(conCorte).not.toContain('09:20');
    expect(conCorte).not.toContain('10:00');
    expect(conCorte[0]).toBe('10:40');
  });

  it('y en el sentido de siempre: una tintura de 09:20 tapa las 10:00 de un corte', () => {
    const conTintura = horasDelMartes(CORTE, turnoDelMartes('09:20', TINTURA));
    expect(conTintura).not.toContain('09:20');
    expect(conTintura).not.toContain('10:00');
    expect(conTintura[0]).toBe('10:40');
  });

  it('un corte no tapa más que su propio bloque', () => {
    // El contraste del caso anterior: si el descarte se pasara de largo, acá
    // también desaparecerían las 09:20, que son un horario real que se perdería.
    const conCorte = horasDelMartes(CORTE, turnoDelMartes('10:00', CORTE));
    expect(conCorte).toContain('09:20');
    expect(conCorte).not.toContain('10:00');
    expect(conCorte).toContain('10:40');
  });

  it('no importa de quién sea el bloque tomado', () => {
    // Un `BloqueOcupado` con `turnoId` en null es ocupación externa: un evento
    // de Fresha o un rato personal del barbero, que la 003 escribe leyendo el
    // calendario. Acá no hay diferencia, es un instante tomado.
    expect(horasDelMartes(TINTURA, [aUtc(MARTES, '10:40', FUNES)])).not.toContain('10:00');
  });
});

describe('RF-2.9: dos turnos nunca comparten tiempo', () => {
  it('un martes entero tomado no ofrece nada de ese martes, y el resto de la ventana sigue', () => {
    const todoElMartes = CORTE.horarios
      .filter((h) => h.diaSemana === 2)
      .map((h) => aUtc(MARTES, h.hora, FUNES));

    expect(horasDelMartes(CORTE, todoElMartes)).toEqual([]);

    // El martes siguiente no se toca: se ocuparon instantes, no un día de la semana.
    const ofrecidos = horariosOfrecibles({
      servicio: CORTE,
      ocupados: todoElMartes,
      parametros: PARAMETROS,
      ahora: AHORA,
    });
    expect(fechasDe(ofrecidos)).toEqual(['2026-10-07', '2026-10-07', '2026-10-07']);
  });

  it('con la ventana entera tomada no queda ningún horario', () => {
    const todos = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: { ...PARAMETROS, maxOfrecidos: 500 },
      ahora: AHORA,
    });
    expect(todos).toHaveLength(126);

    expect(
      horariosOfrecibles({
        servicio: CORTE,
        ocupados: todos,
        parametros: PARAMETROS,
        ahora: AHORA,
      }),
    ).toEqual([]);
  });

  it('un bloque repetido no cambia nada', () => {
    const unaVez = [aUtc(MARTES, '10:00', FUNES)];
    const tresVeces = [...unaVez, ...unaVez, ...unaVez];
    expect(horasDelMartes(CORTE, tresVeces)).toEqual(horasDelMartes(CORTE, unaVez));
  });

  it('rechaza un bloque ocupado que no caiga en un minuto exacto', () => {
    // Con segundos o milisegundos deja de ser igual a cualquier bloque de la
    // grilla: el horario parecería libre y se ofrecería un turno encima de otro.
    // Es la misma trampa que corta `bloquesQueOcupa` del lado de la escritura.
    for (const sucio of ['2026-10-06T13:00:30.000Z', '2026-10-06T13:00:00.500Z']) {
      expect(() =>
        horariosOfrecibles({
          servicio: CORTE,
          ocupados: [new Date(sucio)],
          parametros: PARAMETROS,
          ahora: AHORA,
        }),
      ).toThrow(/segundo/i);
    }
  });
});

describe('rangoDeOcupacion: qué bloques hay que traer de la base', () => {
  it('va de la anticipación mínima al final de la ventana', () => {
    const rango = rangoDeOcupacion({ servicio: CORTE, parametros: PARAMETROS, ahora: AHORA });
    expect(rango.desde.toISOString()).toBe('2026-10-05T13:00:00.000Z');
    expect(rango.hasta.toISOString()).toBe('2026-10-19T12:00:00.000Z');
  });

  it('un servicio de dos bloques pide un bloque más, y solo por arriba', () => {
    const rango = rangoDeOcupacion({ servicio: TINTURA, parametros: PARAMETROS, ahora: AHORA });
    // Por abajo no hace falta margen: los bloques de un candidato corren hacia
    // adelante, y cada bloque ocupado es una fila propia de BloqueOcupado, así
    // que un turno que arrancó antes aparece con la fila del bloque que pisa.
    expect(rango.desde.toISOString()).toBe('2026-10-05T13:00:00.000Z');
    expect(rango.hasta.toISOString()).toBe('2026-10-19T12:40:00.000Z');
  });

  it('el margen usa el tamaño de bloque configurado', () => {
    const rango = rangoDeOcupacion({
      servicio: TINTURA,
      parametros: { ...PARAMETROS, bloqueMinutos: 30 },
      ahora: AHORA,
    });
    expect(rango.hasta.toISOString()).toBe('2026-10-19T12:30:00.000Z');
  });

  it('sin ese margen se ofrecería el último horario con el bloque siguiente tomado', () => {
    // Domingo 09:20 de Funes y una ventana de 2 días: el único horario ofrecible
    // de tintura es el martes 09:20, y su segundo bloque —las 10:00— cae fuera
    // de la ventana. Si la consulta se cortara ahí, un turno existente a las
    // 10:00 no se vería y el horario se ofrecería igual.
    const ahora = new Date('2026-10-04T12:20:00.000Z');
    const parametros = { ...PARAMETROS, ventanaReservaDias: 2 };
    const finDeVentana = ahora.getTime() + 2 * 24 * 60 * 60 * 1000;
    const segundoBloque = aUtc(MARTES, '10:00', FUNES);

    expect(
      horasDe(horariosOfrecibles({ servicio: TINTURA, ocupados: [], parametros, ahora })),
    ).toEqual(['09:20']);
    expect(segundoBloque.getTime()).toBeGreaterThan(finDeVentana);

    const rango = rangoDeOcupacion({ servicio: TINTURA, parametros, ahora });
    expect(rango.hasta.getTime()).toBeGreaterThanOrEqual(segundoBloque.getTime());

    expect(
      horariosOfrecibles({ servicio: TINTURA, ocupados: [segundoBloque], parametros, ahora }),
    ).toEqual([]);
  });

  it('un rango invertido avisa que no hay nada que consultar', () => {
    const rango = rangoDeOcupacion({
      servicio: CORTE,
      parametros: { ...PARAMETROS, ventanaReservaDias: 0 },
      ahora: AHORA,
    });
    expect(rango.hasta.getTime()).toBeLessThan(rango.desde.getTime());
  });

  it('valida lo mismo que la búsqueda', () => {
    expect(() =>
      rangoDeOcupacion({
        servicio: { ...CORTE, bloques: 0 },
        parametros: PARAMETROS,
        ahora: AHORA,
      }),
    ).toThrow(/bloque/i);
    expect(() =>
      rangoDeOcupacion({
        servicio: CORTE,
        parametros: { ...PARAMETROS, ventanaReservaDias: -1 },
        ahora: AHORA,
      }),
    ).toThrow(/ventana/i);
    expect(() =>
      rangoDeOcupacion({
        servicio: CORTE,
        parametros: PARAMETROS,
        ahora: new Date('no es una fecha'),
      }),
    ).toThrow();
  });
});

/**
 * De acá para abajo, los casos límite de RF-2.10 a RF-2.14, y la parte que T13
 * dejó pendiente a propósito: una lista vacía no alcanza, porque "no abre ese
 * día", "está todo tomado" y "el servicio no tiene horarios cargados" son tres
 * mensajes distintos. `evaluarDisponibilidad` devuelve lo mismo que
 * `horariosOfrecibles` más el motivo, para que el ejecutor pueda elegir.
 */

/** Afeitado de barba: 10 min, 1 bloque, AGENDA_AFEITADO. El sábado llega a las 15:20. */
const AFEITADO: ServicioAgenda = {
  bloques: 1,
  horarios: [
    ...dias(MAR_MIE_VIE, [...grilla('09:20', '12:00'), ...grilla('14:00', '19:20')]),
    ...dias([4], [...grilla('09:20', '11:20'), ...grilla('14:00', '18:40')]),
    ...dias([6], grilla('09:20', '15:20')),
  ],
};

const SABADO = '2026-10-10';

describe('RF-2.10: el día o la hora que pidió no se atienden', () => {
  it('pedir un domingo avisa que no se atiende y ofrece alternativas igual', () => {
    const r = evaluarDisponibilidad({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: DOMINGO },
    });

    // Las dos cosas a la vez: el mensaje dice el horario vigente y propone otro día.
    expect(r.diaPedidoSinAtencion).toBe(true);
    expect(r.motivo).toBeNull();
    expect(fechasDe(r.horarios)).toEqual([MARTES, MARTES, MARTES]);
  });

  it('el lunes tampoco, que es el otro día cerrado', () => {
    const r = evaluarDisponibilidad({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: '2026-10-12' },
    });
    expect(r.diaPedidoSinAtencion).toBe(true);
  });

  it('un día que la barbería abre pero ese servicio no se hace cuenta igual', () => {
    // No es lo mismo "cerrado" que "ese día no hago tinturas", pero para el
    // cliente el resultado es el mismo: ese día, ese servicio, no.
    const soloSabados: ServicioAgenda = { bloques: 1, horarios: dias([6], ['09:20']) };
    const r = evaluarDisponibilidad({
      servicio: soloSabados,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: MARTES },
    });
    expect(r.diaPedidoSinAtencion).toBe(true);
    expect(horasDe(r.horarios)).toEqual(['09:20', '09:20']);
    expect(fechasDe(r.horarios)).toEqual([SABADO, '2026-10-17']);
  });

  it('un día que sí se atiende no levanta la bandera', () => {
    const r = evaluarDisponibilidad({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: MARTES },
    });
    expect(r.diaPedidoSinAtencion).toBe(false);
    expect(r.motivo).toBeNull();
  });

  it('sin fecha pedida no hay día que avisar', () => {
    const r = evaluarDisponibilidad({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
    });
    expect(r.diaPedidoSinAtencion).toBe(false);
  });

  it('pedir una hora de cuando ya cerró devuelve el día siguiente', () => {
    // Martes 19:00 en Funes: el último turno del martes es 19:20 y la
    // anticipación mínima lo deja afuera, así que lo primero es el miércoles.
    const r = evaluarDisponibilidad({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: new Date('2026-10-06T22:00:00.000Z'),
      preferencia: { fecha: MARTES },
    });

    expect(r.diaPedidoSinAtencion).toBe(false); // el martes se atiende, ya pasó
    expect(fechasDe(r.horarios)).toEqual(['2026-10-07', '2026-10-07', '2026-10-07']);
    expect(horasDe(r.horarios)).toEqual(['09:20', '14:00', '19:20']);
  });
});

describe('horarioVigente: la grilla resumida (RF-2.10)', () => {
  it('agrupa los días que abren a la misma hora y los deja en un tramo', () => {
    // El corte del piloto son tres grillas distintas: martes, miércoles y
    // viernes hasta las 19:20, el jueves hasta las 18:40 y el sábado hasta las
    // 14:40. Es el horario que RF-2.10 pide decirle al cliente.
    expect(horarioVigente(CORTE.horarios)).toEqual([
      { dias: [2, 3, 5], desde: '09:20', hasta: '19:20' },
      { dias: [4], desde: '09:20', hasta: '18:40' },
      { dias: [6], desde: '09:20', hasta: '14:40' },
    ]);
  });

  it('el extremo es el primer y el último inicio declarado, no la grilla entera', () => {
    // Un solo día y dos horas: lo que se dice es de cuándo a cuándo se puede
    // pedir, y eso son los renglones de la base y nada más.
    const dos = dias([3], ['11:20', '15:20']);

    expect(horarioVigente(dos)).toEqual([{ dias: [3], desde: '11:20', hasta: '15:20' }]);
  });

  it('la pausa del mediodía no parte el tramo', () => {
    // El martes del corte tiene el hueco de 12:40 y 13:20 sin declarar. El
    // tramo sigue siendo uno: el cliente lee de cuándo a cuándo se atiende, y
    // los horarios libres los dice la oferta, que es la otra mitad de RF-2.10.
    const martes = dias([2], [...grilla('09:20', '12:00'), ...grilla('14:00', '19:20')]);

    expect(horarioVigente(martes)).toEqual([{ dias: [2], desde: '09:20', hasta: '19:20' }]);
  });

  it('los extremos no dependen del orden en que vengan los renglones', () => {
    // El ejecutor los lee con un `select` sin `orderBy`, así que el orden es el
    // que quiera Postgres. Escrito al revés a propósito: sin ordenar, el primero
    // y el último que se dicen serían los que vinieron primero y último.
    const desordenado = [
      { diaSemana: 2, hora: '14:00' as const },
      { diaSemana: 2, hora: '09:20' as const },
      { diaSemana: 2, hora: '19:20' as const },
      { diaSemana: 2, hora: '11:20' as const },
    ];

    expect(horarioVigente(desordenado)).toEqual([{ dias: [2], desde: '09:20', hasta: '19:20' }]);
  });

  it('los días se leen de lunes a domingo y no desde el cero del schema', () => {
    // En la base el domingo es el 0, así que ordenado por número un negocio de
    // fin de semana se leería "domingo y sábado".
    const finde = dias([0, 6], grilla('09:20', '14:40'));

    expect(horarioVigente(finde)).toEqual([{ dias: [6, 0], desde: '09:20', hasta: '14:40' }]);
  });

  it('el tramo que arranca antes en la semana va primero', () => {
    const alReves = [
      ...dias([6], grilla('09:20', '14:40')),
      ...dias([2], grilla('09:20', '19:20')),
    ];

    expect(horarioVigente(alReves).map((tramo) => tramo.dias)).toEqual([[2], [6]]);
  });

  it('sin renglones declarados no hay ningún tramo', () => {
    expect(horarioVigente([])).toEqual([]);
  });
});

describe('RF-2.11 y RF-2.5: la pausa del mediodía', () => {
  it('pedir las 13:00 un martes ofrece los dos bordes de la pausa, nunca el hueco', () => {
    // El martes declara hasta 12:00 y retoma 14:00: 12:40 y 13:20 no existen.
    // La pausa no se programa en ningún lado, es la ausencia de renglones.
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: { ...PARAMETROS, maxOfrecidos: 2 },
      ahora: AHORA,
      preferencia: { fecha: MARTES, hora: '13:00' },
    });

    expect(horasDe(horarios)).toEqual(['12:00', '14:00']);
  });

  it('el sábado no tiene pausa, así que el mediodía se ofrece', () => {
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: { ...PARAMETROS, maxOfrecidos: 2 },
      ahora: AHORA,
      preferencia: { fecha: SABADO, hora: '13:00' },
    });

    expect(horasDe(horarios)).toEqual(['12:40', '13:20']);
  });
});

describe('RF-2.12: el horario que pidió está ocupado', () => {
  it('ofrece los libres más cercanos a lo que pidió', () => {
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [aUtc(MARTES, '16:00', FUNES)],
      parametros: { ...PARAMETROS, maxOfrecidos: 2 },
      ahora: AHORA,
      preferencia: { fecha: MARTES, hora: '16:00' },
    });

    // Las 16:00 no están; lo que queda alrededor sí, a 40 minutos para cada lado.
    expect(horasDe(horarios)).toEqual(['15:20', '16:40']);
  });
});

describe('RF-2.13: no queda ningún horario en toda la ventana', () => {
  it('con todo tomado el motivo es la agenda llena', () => {
    const todos = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: { ...PARAMETROS, maxOfrecidos: 500 },
      ahora: AHORA,
    });

    const r = evaluarDisponibilidad({
      servicio: CORTE,
      ocupados: todos,
      parametros: PARAMETROS,
      ahora: AHORA,
    });

    expect(r.horarios).toEqual([]);
    expect(r.motivo).toBe('AGENDA_LLENA');
  });

  it('una ventana que no alcanza ningún renglón declarado también es agenda llena', () => {
    // RF-2.13 habla de que no haya nada disponible en la ventana, sin importar
    // por qué. Acá el servicio solo se hace los sábados y la ventana llega al
    // miércoles: no hay nada que ofrecer y el mensaje es el mismo.
    const soloSabados: ServicioAgenda = { bloques: 1, horarios: dias([6], ['09:20']) };
    const r = evaluarDisponibilidad({
      servicio: soloSabados,
      ocupados: [],
      parametros: { ...PARAMETROS, ventanaReservaDias: 2 },
      ahora: AHORA,
    });

    expect(r.motivo).toBe('AGENDA_LLENA');
  });

  it('una ventana invertida es el mismo caso: no hay nada en toda la ventana', () => {
    // `ventanaReservaDias: 0` con una anticipación de una hora deja la ventana
    // al revés. Es una barbería que no toma reservas, y el cliente tiene que
    // enterarse de que no hay turno, no quedarse esperando.
    const r = evaluarDisponibilidad({
      servicio: CORTE,
      ocupados: [],
      parametros: { ...PARAMETROS, ventanaReservaDias: 0 },
      ahora: AHORA,
    });

    expect(r.horarios).toEqual([]);
    expect(r.motivo).toBe('AGENDA_LLENA');
  });

  it('con un solo horario libre todavía no hay nada que avisar', () => {
    const todos = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: { ...PARAMETROS, maxOfrecidos: 500 },
      ahora: AHORA,
    });

    const r = evaluarDisponibilidad({
      servicio: CORTE,
      ocupados: todos.slice(1),
      parametros: PARAMETROS,
      ahora: AHORA,
    });

    expect(r.horarios).toHaveLength(1);
    expect(r.motivo).toBeNull();
  });
});

describe('RF-2.14: el servicio no tiene horarios cargados', () => {
  it('se distingue de la agenda llena', () => {
    const r = evaluarDisponibilidad({
      servicio: { bloques: 1, horarios: [] },
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
    });

    expect(r.horarios).toEqual([]);
    expect(r.motivo).toBe('SIN_HORARIOS_DECLARADOS');
  });

  it('no se confunde con el día pedido: lo que falta es la configuración', () => {
    const r = evaluarDisponibilidad({
      servicio: { bloques: 1, horarios: [] },
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: DOMINGO },
    });

    expect(r.motivo).toBe('SIN_HORARIOS_DECLARADOS');
    expect(r.diaPedidoSinAtencion).toBe(false);
  });
});

describe('RF-2.5: las excepciones del barbero entran sin lógica especial', () => {
  it('el sábado del afeitado incluye las 15:20 y el del corte no', () => {
    const delSabado = (servicio: ServicioAgenda) =>
      horariosOfrecibles({
        servicio,
        ocupados: [],
        parametros: { ...PARAMETROS, maxOfrecidos: 500 },
        ahora: AHORA,
      })
        .filter((h) => aLocal(h, FUNES).fecha === SABADO)
        .map((h) => aLocal(h, FUNES).hora);

    expect(delSabado(AFEITADO)).toContain('15:20');
    expect(delSabado(CORTE)).not.toContain('15:20');
    expect(delSabado(CORTE).at(-1)).toBe('14:40');
  });

  it('pedir un afeitado el sábado a esa hora lo devuelve', () => {
    const horarios = horariosOfrecibles({
      servicio: AFEITADO,
      ocupados: [],
      parametros: { ...PARAMETROS, maxOfrecidos: 1 },
      ahora: AHORA,
      preferencia: { fecha: SABADO, hora: '15:20' },
    });
    expect(horasDe(horarios)).toEqual(['15:20']);
  });

  it('el mismo pedido para un corte cae en el último turno real de ese día', () => {
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: { ...PARAMETROS, maxOfrecidos: 1 },
      ahora: AHORA,
      preferencia: { fecha: SABADO, hora: '15:20' },
    });
    expect(horasDe(horarios)).toEqual(['14:40']);
  });
});

describe('la ventana de 14 días, pedida de frente', () => {
  it('una fecha más allá de la ventana no se ofrece', () => {
    // El ejecutor es el que tiene que decir "no tomo reservas con tanta
    // anticipación" (validación previa del contrato); acá lo que importa es que
    // esa fecha no aparezca entre lo ofrecido.
    const r = evaluarDisponibilidad({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: '2026-10-20' },
    });

    expect(fechasDe(r.horarios)).not.toContain('2026-10-20');
    expect(fechasDe(r.horarios)).toEqual([MARTES, MARTES, MARTES]);
  });
});

/**
 * El reparto a lo largo del día (RF-2.16), que entró con D18: los horarios ya no
 * van en botones sino en texto, y el cliente que pregunta "¿tienen turno esta
 * semana?" no quiere los tres primeros de la mañana, quiere ver cómo viene el día
 * para elegir. Lo que decide cuál de las dos cosas se hace es **la hora**: si la
 * pidió, se ofrecen los más cercanos a esa hora; si no la pidió, se reparten.
 */
describe('RF-2.16: el reparto a lo largo del día', () => {
  /** Todo lo libre de un día, sin recortar, para contrastar contra lo ofrecido. */
  function libresDelDia(fecha: string, servicio = CORTE, ocupados: Date[] = []): string[] {
    return horariosOfrecibles({
      servicio,
      ocupados,
      parametros: { ...PARAMETROS, maxOfrecidos: 500 },
      ahora: AHORA,
    })
      .filter((h) => aLocal(h, FUNES).fecha === fecha)
      .map((h) => aLocal(h, FUNES).hora);
  }

  it('un pedido sin hora no devuelve los primeros de la grilla', () => {
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
    });

    expect(horasDe(horarios)).toEqual(['09:20', '14:00', '19:20']);
    // El contraste, que es lo que devolvía antes de esta tarea.
    expect(libresDelDia(MARTES).slice(0, 3)).toEqual(['09:20', '10:00', '10:40']);
  });

  it('en un día sin pausa cae uno temprano, uno del mediodía y uno de la tarde', () => {
    // El sábado va de 09:20 a 14:40 sin cortar, así que el del medio es del
    // mediodía de verdad. Es el "Hecho cuando" de la tarea, textual.
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: SABADO },
    });

    expect(horasDe(horarios)).toEqual(['09:20', '12:00', '14:40']);
  });

  it('pedir un día sin decir hora reparte ese día', () => {
    // El jueves es el día corto: abre menos a la mañana y cierra a las 18:40.
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: JUEVES },
    });

    expect(horasDe(horarios)).toEqual(['09:20', '14:00', '18:40']);
    expect(fechasDe(horarios)).toEqual([JUEVES, JUEVES, JUEVES]);
  });

  it('con cinco horarios el reparto es más fino, no más temprano', () => {
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: { ...PARAMETROS, maxOfrecidos: 5 },
      ahora: AHORA,
    });

    expect(horasDe(horarios)).toEqual(['09:20', '12:00', '14:00', '16:40', '19:20']);
  });

  it('pedir una hora sigue devolviendo los más cercanos y no el reparto', () => {
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: MARTES, hora: '17:00' },
    });

    expect(horasDe(horarios)).toEqual(['16:00', '16:40', '17:20']);
  });

  it('si solo queda la tarde, reparte la tarde y no inventa huecos', () => {
    // Toda la mañana del martes tomada, y la ventana llega solo hasta el martes.
    const mananaTomada = grilla('09:20', '12:00').map((h) => aUtc(MARTES, h, FUNES));
    const parametros = { ...PARAMETROS, ventanaReservaDias: 2 };

    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: mananaTomada,
      parametros,
      ahora: AHORA,
    });

    expect(horasDe(horarios)).toEqual(['14:00', '16:40', '19:20']);
    for (const hora of horasDe(horarios)) {
      expect(libresDelDia(MARTES, CORTE, mananaTomada)).toContain(hora);
    }
  });

  it('con menos horarios libres que el máximo devuelve todos los que hay', () => {
    const libres = ['10:40', '18:00'];
    const tomados = CORTE.horarios
      .filter((h) => h.diaSemana === 2 && !libres.includes(h.hora))
      .map((h) => aUtc(MARTES, h.hora, FUNES));

    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: tomados,
      parametros: { ...PARAMETROS, ventanaReservaDias: 2 },
      ahora: AHORA,
    });

    expect(horasDe(horarios)).toEqual(libres);
  });

  it('si el día más próximo no alcanza, completa con el siguiente', () => {
    // Del martes queda solo el primer turno: se ofrece, y los otros dos salen
    // repartidos del miércoles.
    const casiTodoElMartes = CORTE.horarios
      .filter((h) => h.diaSemana === 2 && h.hora !== '09:20')
      .map((h) => aUtc(MARTES, h.hora, FUNES));

    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: casiTodoElMartes,
      parametros: PARAMETROS,
      ahora: AHORA,
    });

    expect(fechasDe(horarios)).toEqual([MARTES, '2026-10-07', '2026-10-07']);
    expect(horasDe(horarios)).toEqual(['09:20', '09:20', '19:20']);
  });

  it('el horario más próximo está siempre entre los ofrecidos', () => {
    // El que pregunta "¿tienen turno?" muchas veces quiere el primero que haya,
    // así que el reparto incluye los dos extremos de lo que quedó libre.
    for (const maxOfrecidos of [1, 2, 3, 5]) {
      const horarios = horariosOfrecibles({
        servicio: CORTE,
        ocupados: [],
        parametros: { ...PARAMETROS, maxOfrecidos },
        ahora: AHORA,
      });

      expect(horarios).toHaveLength(maxOfrecidos);
      expect(horasDe(horarios)[0]).toBe('09:20');
      if (maxOfrecidos > 1) {
        expect(horasDe(horarios).at(-1)).toBe('19:20');
      }
    }
  });

  it('los días se agrupan en hora local, no en UTC', () => {
    // Las 21:00 y las 22:00 de Funes ya son del día siguiente en UTC. Si los
    // días se agruparan por el instante, el martes quedaría partido en dos y el
    // reparto daría 20:00 y 21:00.
    const nocturno: ServicioAgenda = {
      bloques: 1,
      horarios: dias([2], ['20:00', '21:00', '22:00']),
    };

    const horarios = horariosOfrecibles({
      servicio: nocturno,
      ocupados: [],
      parametros: { ...PARAMETROS, maxOfrecidos: 2 },
      ahora: AHORA,
    });

    expect(horasDe(horarios)).toEqual(['20:00', '22:00']);
    expect(fechasDe(horarios)).toEqual([MARTES, MARTES]);
  });

  it('los reparte en orden cronológico', () => {
    const horarios = horariosOfrecibles({
      servicio: CORTE,
      ocupados: [],
      parametros: { ...PARAMETROS, maxOfrecidos: 5 },
      ahora: AHORA,
    });

    const instantes = horarios.map((h) => h.getTime());
    expect([...instantes].sort((a, b) => a - b)).toEqual(instantes);
  });
});

describe('horariosOfrecibles y evaluarDisponibilidad no pueden separarse', () => {
  it('devuelven los mismos horarios', () => {
    const args = {
      servicio: TINTURA,
      ocupados: [aUtc(MARTES, '10:00', FUNES)],
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: MARTES, hora: '15:00' },
    };

    expect(horariosOfrecibles(args)).toEqual(evaluarDisponibilidad(args).horarios);
  });

  it('también en el camino del reparto', () => {
    const args = { servicio: CORTE, ocupados: [], parametros: PARAMETROS, ahora: AHORA };

    expect(horariosOfrecibles(args)).toEqual(evaluarDisponibilidad(args).horarios);
  });

  it('valida igual que la búsqueda', () => {
    expect(() =>
      evaluarDisponibilidad({
        servicio: CORTE,
        ocupados: [],
        parametros: { ...PARAMETROS, maxOfrecidos: 0 },
        ahora: AHORA,
      }),
    ).toThrow(/máximo/i);
  });
});

/**
 * Revisar un inicio puntual (T37): la pregunta que hace `preparar_turno` antes
 * de dejar un turno listo para confirmar.
 *
 * Es la vuelta de `horariosOfrecibles`: en vez de "¿qué le puedo ofrecer?", es
 * "¿esto que me pidió se puede?". Tiene que contestar lo mismo que la búsqueda,
 * porque si las dos no coincidieran se podría preparar un horario que el
 * buscador nunca ofrecería, o rechazar uno que acaba de ofrecer.
 */
describe('revisarInicio: un horario puntual se puede o no (T37)', () => {
  const base = { servicio: CORTE, ocupados: [], parametros: PARAMETROS, ahora: AHORA };

  it('un horario declarado, libre y dentro de la ventana se puede', () => {
    expect(revisarInicio({ ...base, inicio: aUtc(MARTES, '09:20', FUNES) })).toEqual({
      ofrecible: true,
    });
  });

  it('una hora que el barbero no declaró, no', () => {
    // Las 13:00 de un martes caen en la pausa del mediodía: no hay renglón.
    expect(revisarInicio({ ...base, inicio: aUtc(MARTES, '13:00', FUNES) })).toEqual({
      ofrecible: false,
      motivo: 'FUERA_DE_LA_GRILLA',
    });
  });

  it('un día en que no se atiende, tampoco', () => {
    expect(revisarInicio({ ...base, inicio: aUtc(DOMINGO, '10:00', FUNES) })).toEqual({
      ofrecible: false,
      motivo: 'FUERA_DE_LA_GRILLA',
    });
  });

  it('una hora que existe en otro día pero no en el pedido, tampoco', () => {
    // El jueves el corte corta a las 11:20 por la mañana: las 12:00 son martes,
    // miércoles y viernes. Es el caso que una validación por hora sola dejaría
    // pasar.
    expect(revisarInicio({ ...base, inicio: aUtc(JUEVES, '12:00', FUNES) })).toEqual({
      ofrecible: false,
      motivo: 'FUERA_DE_LA_GRILLA',
    });
  });

  it('un instante con segundos no se puede, y no hace explotar nada', () => {
    // `bloquesQueOcupa` lanza con un inicio desalineado, y con razón: el índice
    // único no vería la colisión. Acá eso tiene que ser una respuesta, no una
    // excepción, porque el valor lo manda el modelo.
    const conSegundos = new Date(aUtc(MARTES, '09:20', FUNES).getTime() + 30 * 1000);

    expect(revisarInicio({ ...base, inicio: conSegundos })).toEqual({
      ofrecible: false,
      motivo: 'FUERA_DE_LA_GRILLA',
    });
  });

  it('una fecha que no es una fecha tampoco explota', () => {
    // `aLocal` lanza con un instante inválido, así que sin la guarda esto sale
    // como un error interno en vez de una respuesta. Mismo principio que el
    // instante con segundos: lo que manda el modelo se contesta.
    expect(revisarInicio({ ...base, inicio: new Date('el martes a la tarde') })).toEqual({
      ofrecible: false,
      motivo: 'FUERA_DE_LA_GRILLA',
    });
  });

  it('un horario que ya pasó, no', () => {
    const martesPasado = '2026-09-29';

    expect(revisarInicio({ ...base, inicio: aUtc(martesPasado, '09:20', FUNES) })).toEqual({
      ofrecible: false,
      motivo: 'FUERA_DE_LA_VENTANA',
    });
  });

  it('un horario que no respeta la anticipación mínima, no', () => {
    // Son las 09:00 del martes y el turno es a las 09:20: faltan 20 minutos y la
    // anticipación configurada es de 60.
    expect(
      revisarInicio({ ...base, ahora: AHORA_MARTES, inicio: aUtc(MARTES, '09:20', FUNES) }),
    ).toEqual({ ofrecible: false, motivo: 'FUERA_DE_LA_VENTANA' });
  });

  it('el borde exacto de la anticipación sí se puede', () => {
    // A las 09:00 del martes, las 10:00 son exactamente los 60 minutos: la
    // ventana es inclusiva de los dos lados, igual que en la búsqueda.
    expect(
      revisarInicio({ ...base, ahora: AHORA_MARTES, inicio: aUtc(MARTES, '10:00', FUNES) }),
    ).toEqual({ ofrecible: true });
  });

  it('un horario más allá de la ventana de reserva, no', () => {
    // Tres martes más adelante: declarado, libre, y fuera de los 14 días.
    expect(revisarInicio({ ...base, inicio: aUtc('2026-10-27', '09:20', FUNES) })).toEqual({
      ofrecible: false,
      motivo: 'FUERA_DE_LA_VENTANA',
    });
  });

  it('un horario con su bloque tomado, no', () => {
    const inicio = aUtc(MARTES, '09:20', FUNES);

    expect(revisarInicio({ ...base, ocupados: [inicio], inicio })).toEqual({
      ofrecible: false,
      motivo: 'OCUPADO',
    });
  });

  it('mira todos los bloques del servicio y no solo el primero (RF-2.7)', () => {
    // La tintura de las 09:20 necesita también las 10:00. Con las 10:00 tomadas
    // por un corte, su primer bloque está libre y el turno no entra igual.
    expect(
      revisarInicio({
        ...base,
        servicio: TINTURA,
        ocupados: [aUtc(MARTES, '10:00', FUNES)],
        inicio: aUtc(MARTES, '09:20', FUNES),
      }),
    ).toEqual({ ofrecible: false, motivo: 'OCUPADO' });
  });

  it('la ocupación de otro horario no lo afecta', () => {
    expect(
      revisarInicio({
        ...base,
        ocupados: [aUtc(MARTES, '10:00', FUNES)],
        inicio: aUtc(MARTES, '09:20', FUNES),
      }),
    ).toEqual({ ofrecible: true });
  });

  it('todo lo que la búsqueda ofrece se puede preparar', () => {
    // El test que impide que las dos respuestas se separen: si un día
    // `revisarInicio` dejara de aceptar algo que `horariosOfrecibles` ofrece, el
    // cliente elegiría un horario de la lista y el sistema le diría que no
    // existe. Se prueba sobre los dos servicios y con la agenda sucia.
    const ocupados = [
      aUtc(MARTES, '10:00', FUNES),
      aUtc(MARTES, '14:40', FUNES),
      aUtc(JUEVES, '09:20', FUNES),
    ];

    for (const servicio of [CORTE, TINTURA]) {
      for (const preferencia of [{}, { fecha: MARTES }, { fecha: JUEVES, hora: '17:00' }]) {
        const args = { servicio, ocupados, parametros: PARAMETROS, ahora: AHORA, preferencia };

        for (const inicio of horariosOfrecibles(args)) {
          expect(revisarInicio({ ...args, inicio })).toEqual({ ofrecible: true });
        }
      }
    }
  });

  it('valida los parámetros igual que la búsqueda', () => {
    expect(() =>
      revisarInicio({
        ...base,
        parametros: { ...PARAMETROS, bloqueMinutos: 0 },
        inicio: aUtc(MARTES, '09:20', FUNES),
      }),
    ).toThrow(/bloque/i);
  });

  it('un horario declarado mal cargado se nota acá también', () => {
    expect(() =>
      revisarInicio({
        ...base,
        servicio: { bloques: 1, horarios: [{ diaSemana: 2, hora: '25:00' }] },
        inicio: aUtc(MARTES, '09:20', FUNES),
      }),
    ).toThrow(/25:00/);
  });
});

describe('hayMasTardeEseDia: el borde del día (T52b)', () => {
  /**
   * El cliente que pide "algo más tarde" merece que se le diga que llegó al
   * final del día, y no otra tanda de horarios. El dato no lo puede inventar el
   * modelo: sale de los candidatos, que es lo único que sabe qué quedó libre.
   *
   * Se mira contra el **último ofrecido** y su propio día local, porque es el
   * día del que habla el mensaje: *"el sábado el último que tengo es a las
   * 14:40"*.
   */
  const SABADO_DEL_CORTE = '2026-10-10';

  /** Los sábados el corte va de 09:20 a 14:40, que es el último declarado. */
  function delSabado(ocupados: Date[] = [], hora?: string) {
    return evaluarDisponibilidad({
      servicio: CORTE,
      ocupados,
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: { fecha: SABADO_DEL_CORTE, hora },
    });
  }

  it('con el último del día libre y ofrecido, no queda nada más tarde', () => {
    const evaluado = delSabado([], '14:40');

    expect(horasDe(evaluado.horarios).at(-1)).toBe('14:40');
    expect(evaluado.hayMasTardeEseDia).toBe(false);
  });

  it('pidiendo temprano, sí queda', () => {
    const evaluado = delSabado([], '09:20');

    expect(horasDe(evaluado.horarios).at(-1)).toBe('10:40');
    expect(evaluado.hayMasTardeEseDia).toBe(true);
  });

  it('con el último del día tomado, lo último **libre** también cierra el día', () => {
    // El que engaña: 14:40 está declarado y ocupado, así que lo último que se
    // puede ofrecer es 14:00. Mirar la grilla diría que todavía queda algo más
    // tarde, y al cliente se le estaría prometiendo un horario que no existe.
    const evaluado = delSabado([aUtc(SABADO_DEL_CORTE, '14:40', FUNES)], '14:40');

    expect(horasDe(evaluado.horarios).at(-1)).toBe('14:00');
    expect(evaluado.hayMasTardeEseDia).toBe(false);
  });

  it('cuando la oferta cruza días, el día que cuenta es el del último', () => {
    // Del martes quedan libres solo las puntas, así que la oferta se lleva las
    // dos y completa con el miércoles temprano: `['09:20', '19:20']` del martes
    // y `09:20` del miércoles.
    //
    // El miércoles recién empieza, así que la respuesta es `true`. Mirar el
    // **día** del primer ofrecido daría `false` —después del miércoles 09:20 no
    // hay ningún martes—, que es el error que este test existe para cazar.
    const libresDelMartes = ['09:20', '19:20'];
    const ocupados = [...grilla('09:20', '12:00'), ...grilla('14:00', '19:20')]
      .filter((hora) => !libresDelMartes.includes(hora))
      .map((hora) => aUtc(MARTES, hora, FUNES));

    const evaluado = evaluarDisponibilidad({
      servicio: CORTE,
      ocupados,
      parametros: PARAMETROS,
      ahora: AHORA,
      preferencia: {},
    });

    expect(horasDe(evaluado.horarios)).toEqual(['09:20', '19:20', '09:20']);
    expect(fechasDe(evaluado.horarios)).toEqual([MARTES, MARTES, '2026-10-07']);
    expect(evaluado.hayMasTardeEseDia).toBe(true);
  });

  it('sin ningún horario para ofrecer no afirma nada', () => {
    // Agenda llena: no hay "ese día" del que hablar, así que la respuesta es
    // `false` y el compositor no tiene nada que decir.
    const todoElSabado = grilla('09:20', '14:40').map((hora) =>
      aUtc(SABADO_DEL_CORTE, hora, FUNES),
    );
    const evaluado = evaluarDisponibilidad({
      servicio: { bloques: 1, horarios: dias([6], grilla('09:20', '14:40')) },
      ocupados: todoElSabado,
      parametros: { ...PARAMETROS, ventanaReservaDias: 6 },
      ahora: AHORA,
      preferencia: { fecha: SABADO_DEL_CORTE, hora: '14:40' },
    });

    expect(evaluado.horarios).toEqual([]);
    expect(evaluado.hayMasTardeEseDia).toBe(false);
  });
});

describe('horarioAlQueApuntaba: la hora que no cae en la grilla (RF-2.9, T52d)', () => {
  /**
   * De la segunda conversación real por WhatsApp (2026-11-13): el cliente
   * escribió *"9:30"* y el evento quedó `preparar_turno {inicio: 09:30} →
   * SLOT_NO_VALIDO`. El mensaje le contestó *"Ese horario no lo tengo"* y le
   * volvió a listar los tres, y recién cuando el cliente insistió con *"es lo
   * mismo"* el modelo **improvisó** la propuesta de las 09:20. Esa cuenta sale
   * de acá, que es el único que sabe qué hay libre (principio 3).
   *
   * Las 09:20 están a diez minutos de lo que pidió; la grilla salta de 40 en 40.
   */
  const CANDIDATOS = ['09:20', '10:00', '10:40'].map((hora) => aUtc(MARTES, hora, FUNES));

  function apuntaba(hora: string, candidatos: Date[] = CANDIDATOS): string | null {
    const elegido = horarioAlQueApuntaba({
      pedido: aUtc(MARTES, hora, FUNES),
      candidatos,
      parametros: PARAMETROS,
    });

    return elegido === null ? null : aLocal(elegido, FUNES).hora;
  }

  it('le erró por diez minutos: devuelve el de al lado', () => {
    expect(apuntaba('09:30')).toBe('09:20');
  });

  it('el más cercano puede ser el de después, no el primero de la lista', () => {
    // Las 10:30 están a 10 minutos de las 10:40 y a 30 de las 10:00. Si esto
    // devolviera el primero del arreglo, al cliente se le propondría un horario
    // más lejano que el que tenía al lado.
    expect(apuntaba('10:30')).toBe('10:40');
  });

  it('empatados gana el más temprano', () => {
    // Las 09:40 están a 20 minutos de las 09:20 y a 20 de las 10:00: de los dos,
    // el que lo atiende antes. La regla tiene que ser una sola o el mensaje
    // cambia según el orden en que vengan los candidatos.
    expect(apuntaba('09:40')).toBe('09:20');
  });

  it('no devuelve nada si el de al lado está tomado y lo libre queda lejos', () => {
    // Las 13:00 de un martes caen en la pausa del mediodía: lo declarado más
    // cerca son las 12:00 y las 14:00, a una hora de distancia. Nadie que pide
    // las 13:00 le estaba apuntando a las 14:00, y empujarle ese horario es
    // justo lo que esta tarea no tiene que hacer.
    const lejos = ['12:00', '14:00'].map((hora) => aUtc(MARTES, hora, FUNES));

    expect(apuntaba('13:00', lejos)).toBeNull();
  });

  it('a exactamente un bloque de distancia ya no le apuntaba', () => {
    // El límite es estricto y sale de `bloqueMinutos`, que vive en la base: a 40
    // minutos justos de las 10:00, lo que pidió es **otro** horario de la
    // grilla, no un error de tipeo.
    expect(apuntaba('09:20', [aUtc(MARTES, '10:00', FUNES)])).toBeNull();
  });

  it('no cruza de día', () => {
    // Las 23:50 del martes están a diez minutos de la medianoche, pero el
    // horario de al lado sería del miércoles: proponerle otro día no es
    // acercarle la hora, y el mensaje diría una fecha que el cliente no pidió.
    const temprano = [aUtc('2026-10-07', '00:00', FUNES)];

    expect(apuntaba('23:50', temprano)).toBeNull();
  });

  it('sin candidatos no hay ninguno', () => {
    expect(apuntaba('09:30', [])).toBeNull();
  });

  it('un instante ilegible no le apunta a nada', () => {
    expect(
      horarioAlQueApuntaba({
        pedido: new Date('el martes a la tarde'),
        candidatos: CANDIDATOS,
        parametros: PARAMETROS,
      }),
    ).toBeNull();
  });
});
