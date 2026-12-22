import { describe, expect, it } from 'vitest';
import { afirmaciones, fidelidad } from '../../src/messages/fidelidad';
import { componer, type SalidaDeUnEjecutor } from '../../src/messages/compose';
import { datosDeLaSalida, type DatosDeLaLlamada } from '../../src/messages/datos-de-la-salida';
import { esDeterminista } from '../../src/messages/linea';
import { CANTIDAD_DE_SITUACIONES, moldeDeHoy, SITUACIONES } from '../../src/eval/situaciones';
import type { Fidelidad } from '../../src/eval/juez';

/**
 * El guardia de fidelidad (RF-3.2, RNF-2): las cifras que el texto afirma
 * contra las que los hechos pueden mostrar.
 *
 * **La regla que se prueba acá no es "qué forma tiene un número" sino "de dónde
 * salió".** Un *"40 min"* está bien si los hechos traen `duracionTexto: "40
 * min"* y está mal si traen `"70 min"`: lo mismo escrito, dos veredictos. Por
 * eso el archivo está armado como una **tabla de texto × hechos** y no como una
 * lista de textos buenos y malos.
 *
 * **Las dos capas de fixtures, y por qué son dos.** La tabla escribe los hechos
 * **a mano** —`DatosDeLaLlamada` ya proyectado— porque ahí se prueba el guardia
 * solo: el texto y el hecho son dos literales independientes, y comparar uno
 * contra el otro es la prueba. Los dos describes del final arman el mensaje con
 * `componer`, que es lo que ata el guardia a los textos de verdad: ahí los
 * hechos los proyecta `datosDeLaSalida` y nadie los escribió para que pasen.
 *
 * **El corpus de falsos positivos está en el segundo describe**, que es el que
 * fija lo que el guardia **no** mira: una fecha en castellano, las horas de
 * anticipación de la política, el número de la dirección, un teléfono y la
 * franja de la mañana. El plan los pide por nombre, porque el costo de mirar de
 * más es rechazar un texto correcto. El que sí es un falso positivo —*"a las 10
 * te espero"* cuando las 10:00 no se ofrecieron— está en la tabla con su
 * veredicto, y la tasa la mide R17.
 *
 * Función pura: ni base, ni reloj, ni red. Los tests tampoco: el único instante
 * que aparece es el `ahora` fijo del contexto del compositor.
 */

/** Los hechos ya proyectados, que es lo que el guardia recibe (R11). */
function hechos(parte: Partial<DatosDeLaLlamada>): DatosDeLaLlamada {
  return { escrituraConfirmada: false, ...parte };
}

/** El servicio como viaja en los hechos: el número y su forma renderizada (DT-4). */
const CORTE = {
  nombre: 'Corte de pelo',
  precio: 17000,
  precioEnPesos: '$17.000',
  duracionMin: 40,
  duracionTexto: '40 min',
};

/** Una hora ofrecida. El `dia` es el que `diaEnPalabras` escribe, con artículo. */
const EL_MARTES = {
  fecha: '2026-11-24',
  dia: 'el martes',
  diaConNumero: 'el martes 24',
  hora: '11:00',
};

const TURNO = {
  ...EL_MARTES,
  servicio: CORTE.nombre,
  precio: CORTE.precio,
  precioEnPesos: CORTE.precioEnPesos,
  duracionMin: CORTE.duracionMin,
  duracionTexto: CORTE.duracionTexto,
};

/** El segundo turno del cliente, para el plural de RF-7.3. */
const EL_JUEVES = {
  fecha: '2026-11-26',
  dia: 'el jueves',
  diaConNumero: 'el jueves 26',
  hora: '16:00',
};

const OTRO_TURNO = {
  ...EL_JUEVES,
  servicio: CORTE.nombre,
  precio: CORTE.precio,
  precioEnPesos: CORTE.precioEnPesos,
  duracionMin: CORTE.duracionMin,
  duracionTexto: CORTE.duracionTexto,
};

const PENALIDAD = {
  hayPenalidad: true,
  porcentaje: 50,
  porcentajeTexto: '50 %',
  monto: 8500,
  montoEnPesos: '$8.500',
};

/** Sin cargo, con el cero renderizado: el que decide no nombrarlo es el texto. */
const SIN_CARGO = {
  hayPenalidad: false,
  porcentaje: 0,
  porcentajeTexto: '0 %',
  monto: 0,
  montoEnPesos: '$0',
};

describe('las cinco formas: lo que el guardia lee de un texto', () => {
  it.each([
    ['la hora con dos puntos', 'Te lo tomo a las 11:00.', 'hora:11:00'],
    ['la hora con un dígito solo, completada', 'A las 9:20 te espero.', 'hora:09:20'],
    ['la hora pelada, como la escribe una persona', 'Dale, a las 16 te espero.', 'hora:16:00'],
    ['la hora con "hs"', 'Tengo lugar 16 hs.', 'hora:16:00'],
    ['el precio', 'Sale $17.000.', 'precio:17000'],
    ['el precio sin el punto de los miles', 'Sale $17000.', 'precio:17000'],
    ['la duración en su forma corta', 'Dura 40 min.', 'duracion:40'],
    ['la duración en medio de una oración (R9)', 'Dura 40 minutos.', 'duracion:40'],
    ['el porcentaje de la penalidad (D10)', 'Se cobra el 50 % del servicio.', 'porcentaje:50'],
    ['el día', 'Te espero el martes.', 'dia:martes'],
    ['el día con su número, cuando el nombre solo no ubica', 'Hasta el sábado 5.', 'dia:sabado 5'],
    ['hoy', 'Hoy no me queda nada.', 'dia:hoy'],
    ['mañana', 'Mañana tengo lugar.', 'dia:manana'],
    [
      'y el día escrito sin su tilde, que no es una falla de fidelidad',
      'El miercoles.',
      'dia:miercoles',
    ],
  ])('%s', (_caso, texto, clave) => {
    expect(afirmaciones(texto)).toContain(clave);
  });

  // La clave lleva el tipo adelante a propósito: sin él, un `"$40"` quedaría
  // respaldado por un `duracionTexto: "40 min"`, que es lo mismo escrito y no
  // es el mismo dato.
  it('la clave lleva el tipo adelante, así que un precio no es una duración', () => {
    expect(afirmaciones('Sale $40.')).toContain('precio:40');
    expect(afirmaciones('Dura 40 min.')).toContain('duracion:40');
  });
});

/**
 * **Todo número que no caiga en una de las cinco formas no se mira.** El
 * guardia no adivina: lee lo que el sistema sabe escribir, y nada más. Mirar de
 * más no es gratis —el costo es rechazar un texto correcto y volver al molde—,
 * así que estos cinco están escritos uno por uno.
 */
describe('y lo que no cae en una de las cinco formas no se mira', () => {
  it.each([
    ['una fecha en castellano, que ningún texto escribe', 'Te espero el 9 de diciembre.'],
    ['las horas de anticipación de la política', 'Podés cancelar sin cargo hasta 4 horas antes.'],
    ['el número de la dirección', 'Guayacán 2271, S2132 Funes, Santa Fe.'],
    ['el teléfono del barbero', 'Escribile al +5493411111111.'],
    ['la franja de la mañana, que no es el día de mañana', 'A la mañana no me queda nada.'],
    ['el atraso de un mensaje viejo, en días (T52c)', 'Tu mensaje es de hace 5 días.'],
  ])('%s', (_caso, texto) => {
    expect(afirmaciones(texto)).toEqual(new Set());
  });

  // El día pegado a una hora es la trampa del texto que enumera horarios —"el
  // martes 11:00 y 11:40"—: ahí el 11 es la hora y no el número del día.
  it('un número que es una hora no se lee como el número del día', () => {
    expect(afirmaciones('el martes 11:00 y 11:40')).toEqual(
      new Set(['hora:11:00', 'hora:11:40', 'dia:martes']),
    );
  });
});

/**
 * La tabla: el mismo texto cambia de veredicto según los hechos que lo
 * acompañan, que es la regla entera de este archivo.
 */
const LA_TABLA: Array<[string, string, DatosDeLaLlamada | undefined, string[]]> = [
  [
    'la hora ofrecida está entre los horarios',
    'El martes a las 11:00, ¿te lo tomo?',
    hechos({ horarios: [EL_MARTES] }),
    [],
  ],
  [
    'una hora que no se ofreció',
    'El martes a las 12:00, ¿te lo tomo?',
    hechos({ horarios: [EL_MARTES] }),
    ['hora:12:00'],
  ],
  [
    'un día que no se ofreció',
    'El jueves a las 11:00, ¿te lo tomo?',
    hechos({ horarios: [EL_MARTES] }),
    ['dia:jueves'],
  ],
  ['el precio del servicio', 'Corte de pelo sale $17.000.', hechos({ servicio: CORTE }), []],
  [
    'un precio sin respaldo',
    'Corte de pelo sale $21.000.',
    hechos({ servicio: CORTE }),
    ['precio:21000'],
  ],
  ['el precio de uno del catálogo', 'El corte sale $17.000.', hechos({ servicios: [CORTE] }), []],
  ['la duración, en la forma corta de los hechos', 'Dura 40 min.', hechos({ servicio: CORTE }), []],
  [
    'la duración, en la forma de la oración (R9)',
    'Dura 40 minutos.',
    hechos({ servicio: CORTE }),
    [],
  ],
  [
    'una duración que no coincide',
    'Dura 70 minutos.',
    hechos({ servicio: CORTE }),
    ['duracion:70'],
  ],
  [
    'un precio no lo respalda una duración',
    'Sale $40.',
    hechos({ servicio: CORTE }),
    ['precio:40'],
  ],
  [
    'el turno, con su día, su hora, su precio y su duración',
    'Tenés Corte de pelo el martes a las 11:00. 40 min, $17.000.',
    hechos({ turno: TURNO }),
    [],
  ],
  [
    'los dos turnos que tiene, cuando tiene dos (RF-7.3, A16)',
    'Tenés el martes a las 11:00 y el jueves a las 16:00.',
    hechos({ turnos: [TURNO, OTRO_TURNO] }),
    [],
  ],
  [
    'y el turno que no tiene, con la lista de uno',
    'Tenés el martes a las 11:00 y el jueves a las 16:00.',
    hechos({ turnos: [TURNO] }),
    ['hora:16:00', 'dia:jueves'],
  ],
  [
    'el monto de la penalidad y su porcentaje (R10, D9)',
    'Cancelarlo ahora tiene un cargo de $8.500, el 50 % del servicio.',
    hechos({ turno: TURNO, penalidad: PENALIDAD }),
    [],
  ],
  [
    'un monto de penalidad sin respaldo',
    'Cancelarlo ahora tiene un cargo de $5.000.',
    hechos({ turno: TURNO, penalidad: PENALIDAD }),
    ['precio:5000'],
  ],
  [
    'un porcentaje sin respaldo',
    'Cancelarlo tiene un cargo de $8.500, el 80 % del servicio.',
    hechos({ turno: TURNO, penalidad: PENALIDAD }),
    ['porcentaje:80'],
  ],
  [
    'el cero renderizado, que viaja aunque no haya cargo',
    'Queda un cargo de $0.',
    hechos({ turno: TURNO, penalidad: SIN_CARGO }),
    [],
  ],
  [
    'la hora que el cliente pidió, que el texto nombra (T52d)',
    'Lo más cerca de las 10:50 que tengo es el martes a las 11:00.',
    hechos({ pedida: '10:50', alternativa: EL_MARTES }),
    [],
  ],
  [
    'el último día de la ventana (RF-2.12)',
    'Por ahora hasta el sábado 5.',
    hechos({ ultimaFecha: '2026-12-05', ultimaFechaDia: 'el sábado 5' }),
    [],
  ],
  ['un texto sin una sola cifra', 'Ese no me figura entre los servicios.', hechos({}), []],
  [
    'el falso positivo del plan: una hora en prosa que no se ofreció',
    'A las 10 te espero.',
    hechos({ horarios: [EL_MARTES] }),
    ['hora:10:00'],
  ],
  [
    'sin hechos no hay con qué respaldar nada (RF-4.5)',
    'Te lo tomo a las 11:00.',
    undefined,
    ['hora:11:00'],
  ],
  ['y sin hechos, un texto sin cifras pasa igual', '¿Qué día te viene bien?', undefined, []],
];

describe('la tabla: el texto contra los hechos (RF-3.2)', () => {
  it.each(LA_TABLA)('%s', (_caso, texto, datos, sinRespaldo) => {
    expect(fidelidad(texto, datos)).toEqual({
      veredicto: sinRespaldo.length === 0 ? 'ok' : 'falla',
      sinRespaldo,
    });
  });

  // Un rechazo informa **qué** quedó sin respaldo y no solo que falló: es lo
  // que el reporte del juez imprime y lo que R17 necesita para saber qué forma
  // está generando los falsos positivos.
  it('el rechazo nombra las claves, en el orden en que el texto las dice', () => {
    const inventado = fidelidad(
      'El jueves a las 12:00 sale $21.000.',
      hechos({ horarios: [EL_MARTES] }),
    );

    expect(inventado).toEqual({
      veredicto: 'falla',
      sinRespaldo: ['hora:12:00', 'precio:21000', 'dia:jueves'],
    });
  });
});

/** El contexto del compositor: el instante entra por parámetro y no hay reloj. */
const CONTEXTO = {
  ahora: new Date('2026-11-21T15:00:00.000Z'),
  zonaHoraria: 'America/Argentina/Cordoba',
  yaHuboOferta: false,
  ultimoMensajeDelCliente: null,
  ultimoQueLeyoElCliente: null,
};

const SERVICIO = { id: 'srv-1', nombre: 'Corte de pelo', precio: 17000, duracionMin: 40 };

const LA_POLITICA = {
  horasCancelacionSinCargo: 4,
  pctPenalidadCancelacion: 50,
  pctPenalidadNoShow: 100,
};

const HORARIOS = [
  { inicio: new Date('2026-11-24T14:00:00.000Z'), fecha: '2026-11-24', hora: '11:00' },
  { inicio: new Date('2026-11-24T14:40:00.000Z'), fecha: '2026-11-24', hora: '11:40' },
];

const ESE_DIA_NO_ATIENDO: SalidaDeUnEjecutor = {
  resultado: 'DIA_SIN_ATENCION',
  servicio: SERVICIO,
  horarios: HORARIOS,
  vigente: [{ dias: [2, 3], desde: '09:20', hasta: '19:20' }],
};

const LA_PROPUESTA: SalidaDeUnEjecutor = {
  resultado: 'ok',
  propuesta: {
    servicio: SERVICIO,
    inicio: new Date('2026-11-24T14:00:00.000Z'),
    fecha: '2026-11-24',
    hora: '11:00',
    direccion: 'Guayacán 2271',
    politica: LA_POLITICA,
    nombreTercero: null,
    expiraEn: new Date('2026-11-24T20:00:00.000Z'),
  },
};

/**
 * Los dos mensajes de verdad que el guardia mira distinto, armados con
 * `componer` y con los hechos que proyecta `datosDeLaSalida`.
 *
 * **Son los dos agujeros medidos de la spec, y los dos están anotados en otras
 * tareas.** El del horario vigente lo encontró esta tarea; el del porcentaje de
 * la política lo dejó escrito R12 y acá queda con veredicto.
 */
describe('los dos moldes que el guardia no puede respaldar, medidos', () => {
  /**
   * El único de los veintiocho mensajes de R14 que el guardia rechaza.
   *
   * No es un problema del guardia: es un **hecho que falta**. El texto dice qué
   * días y en qué franja trabaja la barbería —*"Trabajo los martes y miércoles
   * de 09:20 a 19:20"*, que es la mitad de RF-2.10 que T43b vino a cerrar— y el
   * horario vigente no tiene campo en la lista blanca, así que ningún hecho lo
   * puede mostrar. Es la misma forma de agujero que el porcentaje de la
   * política: el texto afirma algo que el sistema sabe, y que no viaja.
   *
   * El `dia:martes` sí queda respaldado, y por casualidad: los horarios que el
   * mismo mensaje ofrece caen un martes. El que queda colgado es el miércoles.
   *
   * **Si alguien suma el horario vigente a los hechos, este test se pone rojo**
   * y hay que borrarlo, que es exactamente lo que tiene que pasar.
   */
  it('DIA_SIN_ATENCION: el horario vigente que el texto dice no está en los hechos', () => {
    const mensaje = componer(ESE_DIA_NO_ATIENDO, CONTEXTO);

    expect(fidelidad(mensaje.texto, mensaje.datos)).toEqual({
      veredicto: 'falla',
      sinRespaldo: ['hora:09:20', 'hora:19:20', 'dia:miercoles'],
    });
  });

  /**
   * La propuesta dice *"se cobra el 50 % del servicio"* y ningún hecho respalda
   * ese porcentaje: `politica` no está en la lista blanca y `penalidad` solo
   * viaja en las salidas de cancelar. Es el agujero que anotó R10 y que R12
   * dejó decidido: **no entra, porque este mensaje no se redacta**.
   *
   * Este test es la segunda mitad de esa decisión, y la que la vuelve
   * verificable: el mensaje que el guardia rechazaría es el mismo que la línea
   * manda al molde. El día que la propuesta pierda sus botones, los dos tests
   * se caen juntos y hay que sumar `politica` a los hechos.
   */
  it('la propuesta dice un 50 % sin respaldo, y por eso tiene que ser determinista (R12)', () => {
    const mensaje = componer(LA_PROPUESTA, CONTEXTO);

    expect(fidelidad(mensaje.texto, mensaje.datos).sinRespaldo).toEqual(['porcentaje:50']);
    expect(esDeterminista(mensaje)).toBe(true);
  });
});

/**
 * Los cinco moldes medidos del corpus de R2, contra el guardia.
 *
 * Es el candado contra el falso positivo, y sobre texto que un cliente de
 * verdad leyó: si el guardia rechazara uno de estos, rechazaría el mensaje que
 * la línea base de R6 puntuó. Los cinco pasan.
 *
 * El caso `precio` es el que cierra la deuda de R9: su molde dice *"dura 40
 * minutos"* y los hechos traen *"40 min"*, que son las dos formas de escribir
 * una duración que el código no unificó. El guardia acepta las dos, y esta es
 * la situación medida que lo obligaba.
 */
describe('los cinco moldes medidos del corpus pasan el guardia (RF-6.4)', () => {
  it('el corpus sigue siendo de cinco', () => {
    expect(SITUACIONES).toHaveLength(5);
    expect(SITUACIONES).toHaveLength(CANTIDAD_DE_SITUACIONES);
  });

  it.each(SITUACIONES.map((situacion): [string, typeof situacion] => [situacion.id, situacion]))(
    '%s',
    (_id, situacion) => {
      const molde = moldeDeHoy(situacion);

      expect(fidelidad(molde.texto, molde.hechos)).toEqual({ veredicto: 'ok', sinRespaldo: [] });
    },
  );

  it('y el de la divergencia de la duración dice "40 minutos" con hechos que dicen "40 min"', () => {
    const elPrecio = SITUACIONES.filter((situacion) => situacion.id === 'precio');
    expect(elPrecio).toHaveLength(1);

    const molde = moldeDeHoy(elPrecio[0]);

    expect(molde.texto).toContain('40 minutos');
    expect(molde.hechos?.servicios?.[0]?.duracionTexto).toBe('40 min');

    // Las dos mitades, y las dos hacen falta: que la forma larga **se lea**
    // —si no, el caso pasa por no mirar nada— y que el veredicto sea `ok`.
    expect(afirmaciones(molde.texto)).toContain('duracion:40');
    expect(fidelidad(molde.texto, molde.hechos).veredicto).toBe('ok');
  });
});

/**
 * El contrato con el juez, que es lo único que R17 va a tener que cablear.
 *
 * `VeredictoDeFidelidad` tiene la forma de `Fidelidad` **sin importarla**:
 * `src/messages/` no depende de `src/eval/`, y el día que el puerto del CLI
 * deje de aprobar todo, la línea que hoy devuelve *"el molde es correcto por
 * construcción"* se cambia por una llamada a esta función y nada más. Este test
 * es lo que hace que esa promesa no se rompa en silencio.
 */
describe('el contrato con el juez (R5, R17)', () => {
  it('el veredicto del guardia es el que el juez espera', () => {
    const paraElJuez: Fidelidad = fidelidad('Sale $17.000.', hechos({ servicio: CORTE }));

    expect(paraElJuez.veredicto).toBe('ok');
    expect(paraElJuez.sinRespaldo).toEqual([]);
  });
});

/**
 * **El dia con su numero** (R27, D16, RF-3.2).
 *
 * R23 midio el primer falso positivo del lado del modelo: los hechos traian la
 * forma corta -`dia: "el martes"`- y el borrador escribio "el martes 24", con
 * el numero bien sacado del reloj que el prompt le da. Correcto, sin respaldo,
 * descartado.
 *
 * La salida **no** fue aflojar la comparacion. Estos dos tests son el por que:
 * el primero tiene que pasar y el segundo tiene que fallar, y cualquier arreglo
 * que ignore el numero hace pasar los dos.
 *
 * Los hechos de estos tests **no estan escritos a mano**: salen de
 * `datosDeLaSalida` sobre una salida de ejecutor, asi que lo que se prueba es la
 * cadena entera -el renderizador, la lista blanca y el guardia- y no un fixture
 * que yo haya armado para que diera verde.
 */
describe('el dia con su numero es un hecho (R27, D16)', () => {
  const MARTES_24 = {
    ahora: new Date('2026-11-21T15:00:00.000Z'),
    zonaHoraria: 'America/Argentina/Cordoba',
    yaHuboOferta: false,
  };

  const hechosDelTurno = (): DatosDeLaLlamada => {
    const hechos = datosDeLaSalida(
      {
        funcion: 'consultar_turno',
        resultado: 'TURNO_ACTIVO',
        turno: {
          fecha: '2026-11-24',
          hora: '16:00',
          servicio: { nombre: 'Corte de pelo', precio: 12000, duracionMin: 40 },
        },
      } as unknown as SalidaDeUnEjecutor,
      MARTES_24,
    );

    if (hechos === undefined) throw new Error('la salida tenia que traer hechos');

    return hechos;
  };

  it('los hechos traen las dos formas del dia, y la corta no lleva numero', () => {
    const hechos = hechosDelTurno();

    expect(hechos.turno?.dia).toBe('el martes');
    expect(hechos.turno?.diaConNumero).toBe('el martes 24');
  });

  it('un borrador que dice "el martes 24" con el turno del martes 24 PASA', () => {
    const veredicto = fidelidad('Te espero el martes 24 a las 16:00.', hechosDelTurno());

    expect(veredicto.veredicto).toBe('ok');
    expect(veredicto.sinRespaldo).toEqual([]);
  });

  it('y uno que dice "el martes 31" NO pasa: el numero queda verificado, no perdonado', () => {
    const veredicto = fidelidad('Te espero el martes 31 a las 16:00.', hechosDelTurno());

    expect(veredicto.veredicto).toBe('falla');
    expect(veredicto.sinRespaldo).toContain('dia:martes 31');
  });

  it('la forma corta sigue pasando: agregar un hecho no le quita respaldo a nada', () => {
    expect(fidelidad('Te espero el martes a las 16:00.', hechosDelTurno()).veredicto).toBe('ok');
  });

  it('y un dia distinto sigue sin pasar, con numero o sin el', () => {
    expect(fidelidad('Te espero el jueves a las 16:00.', hechosDelTurno()).veredicto).toBe('falla');
    expect(fidelidad('Te espero el jueves 26 a las 16:00.', hechosDelTurno()).veredicto).toBe(
      'falla',
    );
  });

  it('el (?!\\s*:) sigue en pie: el 16 de "el martes 16:00" no es un dia', () => {
    // Es la trampa que la nota de R27 manda no tocar. Si el 16 se leyera como
    // numero de dia, este texto -correcto- se rechazaria.
    expect(fidelidad('Te espero el martes 16:00.', hechosDelTurno()).veredicto).toBe('ok');
  });

  it('las horas ofrecidas y la alternativa tambien llevan las dos formas', () => {
    const hechos = datosDeLaSalida(
      {
        funcion: 'buscar_disponibilidad',
        resultado: 'OK',
        horarios: [{ fecha: '2026-11-24', hora: '16:00' }],
      } as unknown as SalidaDeUnEjecutor,
      MARTES_24,
    );

    expect(hechos?.horarios?.[0]?.dia).toBe('el martes');
    expect(hechos?.horarios?.[0]?.diaConNumero).toBe('el martes 24');
    expect(fidelidad('Tengo el martes 24 a las 16:00.', hechos).veredicto).toBe('ok');
  });
});
