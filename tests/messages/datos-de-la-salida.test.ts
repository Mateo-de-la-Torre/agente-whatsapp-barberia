import { describe, expect, it } from 'vitest';
import { datosDeLaSalida, datosDelAtajo } from '../../src/messages/datos-de-la-salida';
import { componer, type SalidaDeUnEjecutor } from '../../src/messages/compose';

/**
 * La regla que fija este archivo, **invertida en R12 de la 007** (RF-4.1):
 * **los hechos tienen que alcanzar para escribir el texto**. Antes decía que
 * los datos respaldan lo que el texto afirma y no agregan nada que el texto no
 * diga.
 *
 * De ahí salen las dos mitades de cada prueba, y la inversión cambia solo la
 * primera. Que esté **todo lo que hace falta para escribir el mensaje** —la
 * fecha, la hora, el servicio con su precio, la dirección— y no solo lo que el
 * texto de hoy nombra; ahí entran los campos de R9, R10 y R11, que viajan sin
 * que ningún molde los diga. Y que **no** esté lo que no viaja nunca: los
 * `id`, el `inicio` en UTC, el `expiraEn`, ni un teléfono. Esa segunda mitad
 * **no se movió un milímetro** (RF-4.3), y el describe del final es el que la
 * cuida sobre las dos puertas de entrada del archivo.
 */

const CORTE = { id: 'srv-1', nombre: 'Corte de pelo', precio: 17000, duracionMin: 40 };

/** Los dos como los devuelve `listar_servicios`, que pide dos campos más. */
const EN_EL_CATALOGO = [
  {
    id: 'srv-1',
    nombre: 'Corte de pelo',
    nombreCorto: 'Corte',
    categoria: 'Pelo',
    precio: 17000,
    duracionMin: 40,
  },
  {
    id: 'srv-2',
    nombre: 'Corte + barba',
    nombreCorto: 'Corte + barba',
    categoria: 'Pelo',
    precio: 19000,
    duracionMin: 70,
  },
];

const TURNO = {
  id: 'turno-1',
  inicio: new Date('2026-11-21T12:20:00.000Z'),
  fecha: '2026-11-21',
  hora: '09:20',
  servicio: CORTE,
  direccion: 'Guayacán 2271, S2132 Funes, Santa Fe',
  nombreTercero: null,
};

/**
 * El instante del ciclo, que desde R9 entra por parámetro: es lo que le deja a
 * `diaEnPalabras` escribir el día sin leer ningún reloj. Es el sábado del turno
 * de arriba, así que su fecha sale "hoy".
 */
const EL_SABADO = {
  ahora: new Date('2026-11-21T15:00:00.000Z'),
  zonaHoraria: 'America/Argentina/Cordoba',
  yaHuboOferta: false,
};

/** Una hora de la grilla del martes, para los tests de `pedidaEstaLibre`. */
const LAS_ONCE = {
  inicio: new Date('2026-11-24T14:00:00.000Z'),
  fecha: '2026-11-24',
  hora: '11:00',
};

const LA_POLITICA = {
  horasCancelacionSinCargo: 4,
  pctPenalidadCancelacion: 50,
  pctPenalidadNoShow: 100,
};

/** `buscar_disponibilidad` con dos horarios y sin hora pedida. */
const CON_HORARIOS = {
  resultado: 'ok',
  servicio: CORTE,
  horarios: [LAS_ONCE, { ...LAS_ONCE, hora: '11:40' }],
  pedida: null,
  sinNadaMasTarde: false,
  franjaVacia: null,
  diaSinLugar: null,
} as unknown as SalidaDeUnEjecutor;

/** El mismo, con la hora que el cliente nombró. */
function conPedida(hora: string | null): SalidaDeUnEjecutor {
  return { ...CON_HORARIOS, pedida: hora } as unknown as SalidaDeUnEjecutor;
}

/** `confirmar_turno` ok: lo que ya se escribió en Postgres. */
const CONFIRMADO = {
  resultado: 'ok',
  turno: { ...TURNO, politica: LA_POLITICA },
  pedirNombre: false,
} as unknown as SalidaDeUnEjecutor;

/** `preparar_turno` ok: lo que todavía no se escribió. */
const PROPUESTA = {
  resultado: 'ok',
  propuesta: {
    servicio: CORTE,
    inicio: new Date('2026-11-21T12:20:00.000Z'),
    fecha: '2026-11-21',
    hora: '09:20',
    direccion: 'Guayacán 2271',
    politica: LA_POLITICA,
    nombreTercero: null,
    expiraEn: new Date('2026-11-21T18:20:00.000Z'),
  },
} as unknown as SalidaDeUnEjecutor;

/** El contexto entero del compositor, para los tests que comparan con el texto. */
const CONTEXTO = {
  ...EL_SABADO,
  yaHuboOferta: false,
  ultimoMensajeDelCliente: null,
  ultimoQueLeyoElCliente: null,
};

/** La penalidad aplicada, que la comparten el describe de R10 y el candado de R12. */
const PENALIDAD = {
  hayPenalidad: true,
  porcentaje: 50,
  monto: 8500,
  horasDeAnticipacion: 2.5,
};

/** Lo que el modelo no tiene que ver nunca, mire la salida que mire. */
const PROHIBIDAS = ['id', 'inicio', 'expiraEn', 'telefono', 'conversacionId'];

function textoDeLosDatos(salida: SalidaDeUnEjecutor): string {
  return JSON.stringify(datosDeLaSalida(salida, EL_SABADO));
}

describe('datosDeLaSalida: el caso que motivó la tarea', () => {
  // El 2026-11-19 el modelo desmintió este mismo turno: el texto decía "el
  // sábado a las 09:20" y el `tool_result` solo decía TURNO_ACTIVO.
  it('TURNO_ACTIVO lleva la fecha, la hora y el servicio que el texto dice', () => {
    const datos = datosDeLaSalida(
      { resultado: 'TURNO_ACTIVO', turno: TURNO, turnos: [TURNO] },
      EL_SABADO,
    );

    expect(datos?.turno).toMatchObject({
      fecha: '2026-11-21',
      hora: '09:20',
      servicio: 'Corte de pelo',
      precio: 17000,
      duracionMin: 40,
    });
  });

  it('y no lleva el id ni el instante en UTC', () => {
    const texto = textoDeLosDatos({ resultado: 'TURNO_ACTIVO', turno: TURNO, turnos: [TURNO] });

    for (const prohibida of PROHIBIDAS) {
      expect(texto).not.toContain(prohibida);
    }
    expect(texto).not.toContain('turno-1');
    expect(texto).not.toContain('srv-1');
    expect(texto).not.toContain('12:20');
  });

  it('la dirección sí, porque el texto la dice', () => {
    const datos = datosDeLaSalida(
      { resultado: 'TURNO_ACTIVO', turno: TURNO, turnos: [TURNO] },
      EL_SABADO,
    );

    expect(datos?.turno?.direccion).toBe('Guayacán 2271, S2132 Funes, Santa Fe');
  });

  // RF-3.7: el turno puede ser para otro, y el mensaje lo nombra.
  it('para quién es, cuando el turno es de un tercero', () => {
    const deJoaquin = { ...TURNO, nombreTercero: 'Joaquín' };
    const datos = datosDeLaSalida(
      { resultado: 'TURNO_ACTIVO', turno: deJoaquin, turnos: [deJoaquin] },
      EL_SABADO,
    );

    expect(datos?.turno?.para).toBe('Joaquín');
  });

  it('y no aparece el campo cuando el turno es suyo', () => {
    const datos = datosDeLaSalida(
      { resultado: 'TURNO_ACTIVO', turno: TURNO, turnos: [TURNO] },
      EL_SABADO,
    );

    expect(datos?.turno).not.toHaveProperty('para');
  });
});

/**
 * Los tres valores renderizados (R9, RF-4.2 y DT-4).
 *
 * **Por qué un precio viaja dos veces.** El guardia de R16 **compara cadenas**:
 * lee el texto que el modelo escribió, saca lo que parece un precio y pregunta
 * si los hechos pueden mostrar de dónde salió. Con solo `17000`, un *"$17.000"*
 * correcto no coincidiría con nada y el guardia sería inútil o rechazaría todo.
 * Por eso al lado de cada número va la forma en que el cliente lo lee, y por eso
 * **sale de la misma función que la escribe en el texto** y no de un formateo
 * nuevo: con dos formas de escribir un precio, el guardia fallaría contra una de
 * las dos.
 *
 * De paso es RF-4.2: el modelo recibe los hechos ya resueltos en lenguaje
 * humano y no calcula fechas ni convierte zonas, que es de `domain/time.ts`
 * (D8 de la 001).
 */
describe('datosDeLaSalida: los valores renderizados', () => {
  it('el turno lleva el precio en pesos, la duración en palabras y el día', () => {
    const datos = datosDeLaSalida(
      { resultado: 'TURNO_ACTIVO', turno: TURNO, turnos: [TURNO] },
      EL_SABADO,
    );

    expect(datos?.turno).toMatchObject({
      precio: 17000,
      precioEnPesos: '$17.000',
      duracionMin: 40,
      duracionTexto: '40 min',
      fecha: '2026-11-21',
      dia: 'hoy',
    });
  });

  it('cada servicio del catálogo lleva los suyos', () => {
    const datos = datosDeLaSalida(
      { resultado: 'ok', servicios: EN_EL_CATALOGO, ofrecerDia: true },
      EL_SABADO,
    );

    expect(datos?.servicios).toEqual([
      {
        nombre: 'Corte de pelo',
        precio: 17000,
        precioEnPesos: '$17.000',
        duracionMin: 40,
        duracionTexto: '40 min',
      },
      {
        nombre: 'Corte + barba',
        precio: 19000,
        precioEnPesos: '$19.000',
        duracionMin: 70,
        duracionTexto: '70 min',
      },
    ]);
  });

  it('cada hora ofrecida lleva su día en palabras', () => {
    // RF-2.3: el día en números no se lee, y hay registro de que confunde hasta
    // al modelo. Si el día no viaja resuelto, el modelo lo calcula —o lo
    // inventa— y el guardia no tiene con qué respaldar "el martes".
    const datos = datosDeLaSalida(
      {
        resultado: 'ok',
        servicio: CORTE,
        horarios: [
          { fecha: '2026-11-21', hora: '16:00', inicio: new Date('2026-11-21T19:00:00.000Z') },
          { fecha: '2026-11-22', hora: '10:00', inicio: new Date('2026-11-22T13:00:00.000Z') },
          { fecha: '2026-11-24', hora: '11:00', inicio: new Date('2026-11-24T14:00:00.000Z') },
        ],
        pedida: null,
        sinNadaMasTarde: false,
        franjaVacia: null,
        diaSinLugar: null,
      },
      EL_SABADO,
    );

    expect(datos?.horarios).toEqual([
      { fecha: '2026-11-21', hora: '16:00', dia: 'hoy', diaConNumero: 'el sábado 21' },
      { fecha: '2026-11-22', hora: '10:00', dia: 'mañana', diaConNumero: 'el domingo 22' },
      { fecha: '2026-11-24', hora: '11:00', dia: 'el martes', diaConNumero: 'el martes 24' },
    ]);
  });

  it('la alternativa de T52d también lo lleva', () => {
    const datos = datosDeLaSalida(
      {
        resultado: 'SLOT_NO_VALIDO',
        porque: 'fuera_de_la_grilla',
        servicio: CORTE,
        horarios: [],
        alQueApuntaba: {
          pedida: '19:00',
          horario: { fecha: '2026-11-24', hora: '18:40', inicio: new Date() },
        },
      },
      EL_SABADO,
    );

    expect(datos?.alternativa).toEqual({
      fecha: '2026-11-24',
      hora: '18:40',
      dia: 'el martes',
      diaConNumero: 'el martes 24',
    });
  });

  it('la última fecha que se puede pedir lleva la suya', () => {
    // El texto la escribe con `diaEnPalabras` (`compose.ts`, el caso de
    // FUERA_DE_VENTANA), así que sin esto el guardia rechazaría un "el sábado
    // 28" correcto.
    const datos = datosDeLaSalida(
      { resultado: 'FECHA_FUERA_DE_VENTANA', cuando: 'muy_lejana', ultimaFecha: '2026-11-28' },
      EL_SABADO,
    );

    expect(datos?.ultimaFecha).toBe('2026-11-28');
    expect(datos?.ultimaFechaDia).toBe('el sábado 28');
  });

  /**
   * **Este es el test que el *Hecho cuando* pide**, y lo que prueba es que no
   * hay dos formas de escribir un precio: el texto que lee el cliente y los
   * hechos que lee el modelo salen de la misma función.
   *
   * Se verifica contra `componer`, que es el único punto que ve las dos cosas a
   * la vez, y no contra un literal: un literal pasaría igual si mañana alguien
   * escribe el formateo a mano de los dos lados con el mismo resultado, y lo que
   * importa es que haya **una** fuente.
   */
  it('el precio de los hechos es el mismo que el del texto, carácter por carácter', () => {
    const contexto = {
      ...EL_SABADO,
      yaHuboOferta: false,
      ultimoMensajeDelCliente: null,
      ultimoQueLeyoElCliente: null,
    };

    const mensaje = componer(
      { resultado: 'ok', servicios: EN_EL_CATALOGO, ofrecerDia: true },
      contexto,
    );

    const delTexto = mensaje.texto.match(/\$[\d.]+/g);
    const deLosHechos = mensaje.datos?.servicios?.map((servicio) => servicio.precioEnPesos);

    expect(delTexto).toEqual(['$17.000', '$19.000']);
    expect(deLosHechos).toEqual(delTexto);
  });

  it('la duración de los hechos es la que el texto escribe en la enumeración', () => {
    const contexto = {
      ...EL_SABADO,
      yaHuboOferta: false,
      ultimoMensajeDelCliente: null,
      ultimoQueLeyoElCliente: null,
    };

    const mensaje = componer(
      { resultado: 'ok', servicios: EN_EL_CATALOGO, ofrecerDia: true },
      contexto,
    );

    expect(mensaje.texto).toContain('40 min');
    expect(mensaje.datos?.servicios?.[0]?.duracionTexto).toBe('40 min');
  });

  /**
   * **La divergencia que R9 encontró y no arregló, anotada donde se ve.** El
   * catálogo de un servicio solo —que es la situación `precio` del corpus— dice
   * *"dura 40 minutos"* en medio de una oración, y los hechos dicen *"40 min"*.
   * Unificarlo era cambiarle el texto a un caso **medido**, y el test que lo
   * reproduce carácter por carácter se pondría rojo. Así que la divergencia
   * queda, y **R16 tiene que aceptar las dos formas** o va a rechazar este
   * texto, que es correcto.
   */
  it('en la oración el texto dice "minutos" y los hechos dicen "min": R16 lo tiene que saber', () => {
    const contexto = {
      ...EL_SABADO,
      yaHuboOferta: false,
      ultimoMensajeDelCliente: null,
      ultimoQueLeyoElCliente: null,
    };

    const mensaje = componer(
      { resultado: 'ok', servicios: [EN_EL_CATALOGO[0]!], ofrecerDia: true },
      contexto,
    );

    expect(mensaje.texto).toContain('dura 40 minutos');
    expect(mensaje.texto).not.toContain('40 min.');
    expect(mensaje.datos?.servicios?.[0]?.duracionTexto).toBe('40 min');
  });

  it('un día lejano lleva el número, como en el texto', () => {
    const lejano = { ...TURNO, fecha: '2026-12-05', hora: '09:20' };
    const datos = datosDeLaSalida(
      { resultado: 'TURNO_ACTIVO', turno: lejano, turnos: [lejano] },
      EL_SABADO,
    );

    expect(datos?.turno?.dia).toBe('el sábado 5');
  });

  it('el día se cuenta en la zona del barbero y no en UTC', () => {
    // 2026-11-22T02:00Z es todavía el 21 en Córdoba. Si el día se contara en
    // UTC, los hechos dirían "mañana" y el modelo escribiría el día equivocado
    // con respaldo del sistema, que es lo peor de los dos mundos.
    const casiMedianoche = {
      ahora: new Date('2026-11-22T02:00:00.000Z'),
      zonaHoraria: 'America/Argentina/Cordoba',
      yaHuboOferta: false,
    };

    const datos = datosDeLaSalida(
      { resultado: 'TURNO_ACTIVO', turno: TURNO, turnos: [TURNO] },
      casiMedianoche,
    );

    expect(datos?.turno?.dia).toBe('hoy');
  });
});

describe('datosDeLaSalida: las otras funciones que dicen una fecha', () => {
  // La misma enfermedad después de confirmar: "tu turno quedó el sábado a las
  // 09:20" es un dato de la base que el modelo también podría desmentir.
  it('confirmar_turno lleva el turno agendado', () => {
    const datos = datosDeLaSalida(
      {
        resultado: 'ok',
        turno: {
          ...TURNO,
          politica: {
            horasCancelacionSinCargo: 4,
            pctPenalidadCancelacion: 50,
            pctPenalidadNoShow: 100,
          },
        },
        pedirNombre: false,
      },
      EL_SABADO,
    );

    expect(datos?.turno).toMatchObject({ fecha: '2026-11-21', hora: '09:20' });
  });

  it('preparar_turno lleva la propuesta, que el texto nombra igual', () => {
    const datos = datosDeLaSalida(
      {
        resultado: 'ok',
        propuesta: {
          servicio: CORTE,
          inicio: new Date('2026-11-21T12:20:00.000Z'),
          fecha: '2026-11-21',
          hora: '09:20',
          direccion: 'Guayacán 2271',
          politica: {
            horasCancelacionSinCargo: 4,
            pctPenalidadCancelacion: 50,
            pctPenalidadNoShow: 100,
          },
          nombreTercero: null,
          expiraEn: new Date('2026-11-21T18:20:00.000Z'),
        },
      },
      EL_SABADO,
    );

    expect(datos?.turno).toMatchObject({ fecha: '2026-11-21', hora: '09:20' });
  });

  it('y no se le escapa el `expiraEn`, que el cliente nunca leyó', () => {
    const texto = textoDeLosDatos({
      resultado: 'ok',
      propuesta: {
        servicio: CORTE,
        inicio: new Date('2026-11-21T12:20:00.000Z'),
        fecha: '2026-11-21',
        hora: '09:20',
        direccion: 'Guayacán 2271',
        politica: {
          horasCancelacionSinCargo: 4,
          pctPenalidadCancelacion: 50,
          pctPenalidadNoShow: 100,
        },
        nombreTercero: null,
        expiraEn: new Date('2026-11-21T18:20:00.000Z'),
      },
    });

    expect(texto).not.toContain('18:20');
    expect(texto).not.toContain('expiraEn');
  });

  it('cancelar lleva el turno y lo que se cobra', () => {
    const datos = datosDeLaSalida(
      {
        resultado: 'CANCELADO',
        turno: TURNO,
        penalidad: { hayPenalidad: true, porcentaje: 50, monto: 8500, horasDeAnticipacion: 2.5 },
      },
      EL_SABADO,
    );

    expect(datos?.turno?.hora).toBe('09:20');
    expect(datos?.penalidad).toEqual({
      hayPenalidad: true,
      porcentaje: 50,
      // Los dos que R10 agregó, por D10.
      porcentajeTexto: '50 %',
      monto: 8500,
      montoEnPesos: '$8.500',
    });
  });

  it('los horarios ofrecidos van con su fecha y su hora', () => {
    const datos = datosDeLaSalida(
      {
        resultado: 'ok',
        servicio: CORTE,
        horarios: [
          { inicio: new Date('2026-11-21T12:20:00.000Z'), fecha: '2026-11-21', hora: '09:20' },
          { inicio: new Date('2026-11-21T13:00:00.000Z'), fecha: '2026-11-21', hora: '10:00' },
        ],
        pedida: null,
        sinNadaMasTarde: false,
        franjaVacia: null,
        diaSinLugar: null,
      },
      EL_SABADO,
    );

    expect(datos?.horarios).toEqual([
      { fecha: '2026-11-21', dia: 'hoy', diaConNumero: 'el sábado 21', hora: '09:20' },
      { fecha: '2026-11-21', dia: 'hoy', diaConNumero: 'el sábado 21', hora: '10:00' },
    ]);
    expect(datos?.servicio?.nombre).toBe('Corte de pelo');
  });

  it('el catálogo lleva los precios que el texto lista', () => {
    const datos = datosDeLaSalida(
      {
        resultado: 'ok',
        servicios: [
          {
            id: 'a',
            nombre: 'Corte de pelo',
            nombreCorto: 'Corte',
            categoria: 'Pelo',
            precio: 17000,
            duracionMin: 40,
          },
          {
            id: 'b',
            nombre: 'Afeitado',
            nombreCorto: 'Afeitado',
            categoria: 'Barba',
            precio: 9000,
            duracionMin: 30,
          },
        ],
        ofrecerDia: false,
      },
      EL_SABADO,
    );

    expect(datos?.servicios).toEqual([
      {
        nombre: 'Corte de pelo',
        precio: 17000,
        precioEnPesos: '$17.000',
        duracionMin: 40,
        duracionTexto: '40 min',
      },
      {
        nombre: 'Afeitado',
        precio: 9000,
        precioEnPesos: '$9.000',
        duracionMin: 30,
        duracionTexto: '30 min',
      },
    ]);
  });

  // T52d: el mensaje nombra las dos horas, la que pidió y la de al lado.
  it('la hora de al lado va con la que el cliente había pedido', () => {
    const datos = datosDeLaSalida(
      {
        resultado: 'SLOT_NO_VALIDO',
        porque: 'fuera_de_la_grilla',
        servicio: CORTE,
        horarios: [],
        alQueApuntaba: {
          pedida: '09:30',
          horario: {
            inicio: new Date('2026-11-21T12:20:00.000Z'),
            fecha: '2026-11-21',
            hora: '09:20',
          },
        },
      },
      EL_SABADO,
    );

    expect(datos?.pedida).toBe('09:30');
    expect(datos?.alternativa).toEqual({
      fecha: '2026-11-21',
      dia: 'hoy',
      diaConNumero: 'el sábado 21',
      hora: '09:20',
    });
  });

  it('el último día que se puede pedir, que el texto dice', () => {
    const datos = datosDeLaSalida(
      {
        resultado: 'FECHA_FUERA_DE_VENTANA',
        cuando: 'muy_lejana',
        ultimaFecha: '2026-12-19',
      },
      EL_SABADO,
    );

    expect(datos?.ultimaFecha).toBe('2026-12-19');
  });

  it('el nombre que quedó registrado', () => {
    const datos = datosDeLaSalida({ resultado: 'ok', nombre: 'Mateo de la Torre' }, EL_SABADO);

    expect(datos?.nombre).toBe('Mateo de la Torre');
  });
});

/**
 * Los tres indicadores (R11), y el servicio que pasó a viajar entero.
 *
 * **`escrituraConfirmada` es el único que viaja siempre**, y es a propósito: es
 * el término 2 de la línea de R13, y la línea lo lee sin preguntar si está. Los
 * otros dos viajan **solo donde significan algo** —`pedidaEstaLibre` cuando el
 * cliente nombró una hora, `primeraOfertaDeLaSesion` cuando el mensaje ofrece
 * horarios—, porque un booleano que no aplica son tokens que el modelo tiene
 * que leer igual.
 *
 * **El criterio de `escrituraConfirmada`, que es lo delicado de la tarea:** la
 * escritura ocurrió **en este ciclo** y el mensaje le dice al cliente que algo
 * quedó hecho. No alcanza con que el dato exista en Postgres: `TURNO_ACTIVO`
 * nombra un turno que está escrito y es `false`, porque consultar no escribe
 * nada —y porque ese es justamente el mensaje que el modelo tiene que poder
 * redactar: es el del 2026-11-19 que motivó la spec entera—.
 */
/**
 * Los turnos que el cliente tiene, en plural (RF-7.3, A16).
 *
 * **Acá se cumple o se incumple RF-7.3**, y no en `compose.ts`. El requisito
 * pide que, teniendo más de un turno, todo lo que el sistema diga nombre **de
 * cuál** está hablando. La segunda vuelta escribe desde los hechos y el guardia
 * de fidelidad le bloquea toda cifra que los hechos no nombren, así que un
 * segundo turno que no viaje por acá es un turno que el modelo **no puede**
 * nombrar aunque quiera: la regla invertida de R12, otra vez.
 *
 * Ningún ejecutor llena `turnos` todavía —`consultar_turno` lo hace en A17—,
 * así que la salida se arma a mano, que es como se prueba esta capa desde R11.
 */
describe('los turnos que tiene, en plural (RF-7.3, A16)', () => {
  /** El segundo turno: otro día y otra hora, que es lo que hay que distinguir. */
  const EL_LUNES = {
    ...TURNO,
    id: 'turno-2',
    inicio: new Date('2026-11-23T14:00:00.000Z'),
    fecha: '2026-11-23',
    hora: '11:00',
  };

  function conDosTurnos(turnos: unknown[] = [TURNO, EL_LUNES]): SalidaDeUnEjecutor {
    return {
      resultado: 'TURNO_ACTIVO',
      turno: TURNO,
      turnos,
    } as unknown as SalidaDeUnEjecutor;
  }

  it('los dos viajan, cada uno con su día y su hora', () => {
    const datos = datosDeLaSalida(conDosTurnos(), EL_SABADO);

    expect(datos?.turnos?.map((turno) => [turno.fecha, turno.hora])).toEqual([
      ['2026-11-21', '09:20'],
      ['2026-11-23', '11:00'],
    ]);
  });

  it('y cada uno con su día en palabras, que es distinto', () => {
    // Uno dice "hoy" y el otro nombra el día: es lo que le deja al texto decir
    // de cuál habla sin recitar una fecha en números.
    const datos = datosDeLaSalida(conDosTurnos(), EL_SABADO);

    expect(datos?.turnos?.map((turno) => turno.dia)).toEqual(['hoy', 'el lunes']);
    expect(datos?.turnos?.map((turno) => turno.diaConNumero)).toEqual([
      'el sábado 21',
      'el lunes 23',
    ]);
  });

  it('con el precio y la duración de cada uno, que el texto puede nombrar', () => {
    const datos = datosDeLaSalida(conDosTurnos(), EL_SABADO);

    expect(datos?.turnos?.[1]).toMatchObject({
      servicio: 'Corte de pelo',
      precioEnPesos: '$17.000',
      duracionTexto: '40 min',
    });
  });

  it('no los reordena: el orden lo decide quien los junta', () => {
    // El dominio ya los devuelve del más próximo al más lejano (A15). Si esta
    // capa también ordenara, habría dos lugares donde arreglar el orden y uno
    // de los dos quedaría viejo.
    const datos = datosDeLaSalida(conDosTurnos([EL_LUNES, TURNO]), EL_SABADO);

    expect(datos?.turnos?.map((turno) => turno.hora)).toEqual(['11:00', '09:20']);
  });

  it('`turno` y `turnos` conviven, porque contestan preguntas distintas', () => {
    // `turno` es de cuál habla **este** mensaje —y es también por donde sale la
    // propuesta, que el texto nombra igual—; `turnos` es cuáles tiene.
    const datos = datosDeLaSalida(conDosTurnos(), EL_SABADO);

    expect(datos?.turno?.hora).toBe('09:20');
    expect(datos?.turnos).toHaveLength(2);
  });

  it('una salida sin la lista no la inventa a partir del turno', () => {
    // Era `TURNO_ACTIVO` hasta A17, que lo obligó a llevarla siempre. El campo
    // sigue siendo opcional en los hechos, así que el que se prueba acá es
    // `YA_CONFIRMADO`: lleva un turno y ninguna lista, y la proyección no le
    // arma una con ese turno adentro. Cuáles tiene es otra pregunta, y esa
    // salida no la contesta.
    const datos = datosDeLaSalida({ resultado: 'YA_CONFIRMADO', turno: TURNO }, EL_SABADO);

    expect(datos?.turno?.hora).toBe('09:20');
    expect(datos).not.toHaveProperty('turnos');
  });

  it('y la lista vacía no viaja, igual que los horarios', () => {
    // Un `[]` en los hechos no dice nada que el mensaje pueda escribir, y lo
    // que no se usa no se manda: esto viaja en cada llamada.
    const datos = datosDeLaSalida(conDosTurnos([]), EL_SABADO);

    expect(datos).not.toHaveProperty('turnos');
  });

  it('uno ilegible no se lleva puestos a los otros', () => {
    // Un turno sin fecha o sin servicio es un bug nuestro, no un dato del
    // cliente. Entre contarle de menos y no contarle nada, se cuenta lo que se
    // pudo leer: el mensaje queda incompleto, no vacío.
    const datos = datosDeLaSalida(conDosTurnos([TURNO, { fecha: '2026-11-23' }]), EL_SABADO);

    expect(datos?.turnos).toHaveLength(1);
    expect(datos?.turnos?.[0]?.hora).toBe('09:20');
  });

  it('y la lista tampoco lleva ids ni instantes en UTC (RF-4.3)', () => {
    const texto = JSON.stringify(datosDeLaSalida(conDosTurnos(), EL_SABADO));

    for (const prohibida of PROHIBIDAS) {
      expect(texto).not.toContain(prohibida);
    }
    expect(texto).not.toContain('turno-2');
  });
});

describe('datosDeLaSalida: los tres indicadores', () => {
  describe('escrituraConfirmada', () => {
    it('confirmar_turno ok: el turno se escribió en este ciclo', () => {
      const datos = datosDeLaSalida(CONFIRMADO, EL_SABADO);

      expect(datos?.escrituraConfirmada).toBe(true);
    });

    it('CANCELADO: el turno dejó de existir, cualquiera sea la penalidad', () => {
      // Es el caso que obliga a que la línea sea una pregunta y no una lista:
      // entra por acá con cargo y sin cargo, y el motivo es el mismo.
      const conCargo = datosDeLaSalida(
        {
          resultado: 'CANCELADO',
          turno: TURNO,
          penalidad: { hayPenalidad: true, porcentaje: 50, monto: 8500, horasDeAnticipacion: 2 },
        },
        EL_SABADO,
      );
      const sinCargo = datosDeLaSalida(
        {
          resultado: 'CANCELADO',
          turno: TURNO,
          penalidad: { hayPenalidad: false, porcentaje: 0, monto: 0, horasDeAnticipacion: 30 },
        },
        EL_SABADO,
      );

      expect(conCargo?.escrituraConfirmada).toBe(true);
      expect(sinCargo?.escrituraConfirmada).toBe(true);
    });

    it('registrar_nombre ok: el nombre quedó en la ficha del cliente', () => {
      const datos = datosDeLaSalida({ resultado: 'ok', nombre: 'Mateo' }, EL_SABADO);

      expect(datos?.escrituraConfirmada).toBe(true);
    });

    it('el aviso previo a cancelar es false: todavía no se canceló nada', () => {
      // **El que importa de los false**, y el motivo es la 002, RF-1.2: ese
      // aviso sale **sin botones** cuando es el primer mensaje de la
      // conversación, así que si entrara por el término 2 no se redactaría
      // nunca y la penalidad seguiría contándose como la cuenta un molde.
      const datos = datosDeLaSalida(
        {
          resultado: 'AVISO_DE_CANCELACION',
          turno: TURNO,
          penalidad: { hayPenalidad: true, porcentaje: 50, monto: 8500, horasDeAnticipacion: 2 },
        },
        EL_SABADO,
      );

      expect(datos?.escrituraConfirmada).toBe(false);
    });

    it('TURNO_ACTIVO es false: consultar no escribe, y es el mensaje del 2026-11-19', () => {
      const datos = datosDeLaSalida(
        { resultado: 'TURNO_ACTIVO', turno: TURNO, turnos: [TURNO] },
        EL_SABADO,
      );

      expect(datos?.escrituraConfirmada).toBe(false);
    });

    it('la propuesta es false: le pregunta si lo confirma, no le dice que está hecho', () => {
      const datos = datosDeLaSalida(PROPUESTA, EL_SABADO);

      expect(datos?.escrituraConfirmada).toBe(false);
    });

    it('viaja siempre que haya hechos, para que la línea no lea un indefinido', () => {
      const conHorarios = datosDeLaSalida(CON_HORARIOS, EL_SABADO);

      expect(conHorarios?.escrituraConfirmada).toBe(false);
      expect(Object.keys(conHorarios ?? {})).toContain('escrituraConfirmada');
    });

    it('pero no inventa hechos donde no había ninguno', () => {
      // Si este booleano se agregara siempre, el término 4 de la línea —"sin
      // hechos no hay nada que redactar"— no se cumpliría nunca.
      expect(datosDeLaSalida({ resultado: 'SIN_TURNO' }, EL_SABADO)).toBeUndefined();
    });
  });

  describe('pedidaEstaLibre', () => {
    it('true cuando la hora que el cliente nombró está entre las ofrecidas', () => {
      // Es el dato que le permite contestar "sí, el martes a las 11:00 lo
      // tengo" en vez de volver a tirar la grilla (RF-3.4).
      const datos = datosDeLaSalida(conPedida('11:00'), EL_SABADO);

      expect(datos?.pedida).toBe('11:00');
      expect(datos?.pedidaEstaLibre).toBe(true);
    });

    it('false cuando no está, aunque haya horarios de sobra', () => {
      const datos = datosDeLaSalida(conPedida('11:20'), EL_SABADO);

      expect(datos?.pedidaEstaLibre).toBe(false);
    });

    it('no viaja cuando el cliente no nombró ninguna hora', () => {
      const datos = datosDeLaSalida(conPedida(null), EL_SABADO);

      expect(datos?.pedida).toBeUndefined();
      expect(datos?.pedidaEstaLibre).toBeUndefined();
    });

    it('en la hora que no existe es false, que es de donde salió el requisito', () => {
      // T52d: el cliente pidió una hora fuera de la grilla y el mensaje nombra
      // la de al lado. La pedida no está entre las ofrecidas **por
      // definición** del código, y el indicador lo dice.
      const datos = datosDeLaSalida(
        {
          resultado: 'SLOT_NO_VALIDO',
          porque: 'fuera_de_la_grilla',
          servicio: CORTE,
          horarios: [LAS_ONCE],
          alQueApuntaba: { pedida: '19:00', horario: LAS_ONCE },
        },
        EL_SABADO,
      );

      expect(datos?.pedida).toBe('19:00');
      expect(datos?.pedidaEstaLibre).toBe(false);
    });

    it('cuando el ejecutor decidió, el hecho es su decisión y no una búsqueda (A14)', () => {
      // **La hora sola no alcanza, y acá se ve por qué.** Buscarla entre las
      // ofrecidas da `true` aunque la que esté libre sea la de **otro día**:
      // el que preguntó por el sábado leería "sí, a las 11:00 lo tengo" sobre
      // un martes. Quién sabe de qué día hablaba es `buscar_disponibilidad`,
      // que es el único que vio la fecha pedida, y desde A14 lo deja dicho.
      const datos = datosDeLaSalida(
        { ...conPedida('11:00'), pedidaLibre: null } as unknown as SalidaDeUnEjecutor,
        EL_SABADO,
      );

      expect(datos?.horarios?.[0]?.hora).toBe('11:00');
      expect(datos?.pedidaEstaLibre).toBe(false);
    });

    it('y true cuando dice que esa es la que le está ofreciendo (A14)', () => {
      const datos = datosDeLaSalida(
        { ...conPedida('11:00'), pedidaLibre: LAS_ONCE } as unknown as SalidaDeUnEjecutor,
        EL_SABADO,
      );

      expect(datos?.pedidaEstaLibre).toBe(true);
    });
  });

  describe('primeraOfertaDeLaSesion', () => {
    it('true la primera vez que se le ofrecen horarios en la sesión', () => {
      const datos = datosDeLaSalida(CON_HORARIOS, { ...EL_SABADO, yaHuboOferta: false });

      expect(datos?.primeraOfertaDeLaSesion).toBe(true);
    });

    it('false de la segunda en adelante', () => {
      // Sale de `Conversacion.horariosOfrecidos`, el mismo dato que T52b usa
      // para no cerrar cuatro ofertas seguidas con las mismas catorce
      // palabras. Acá sirve para que la redacción salude en el primer mensaje
      // y no en el quinto (RF-1.3).
      const datos = datosDeLaSalida(CON_HORARIOS, { ...EL_SABADO, yaHuboOferta: true });

      expect(datos?.primeraOfertaDeLaSesion).toBe(false);
    });

    it('no viaja en un mensaje que no ofrece horarios', () => {
      const datos = datosDeLaSalida(
        { resultado: 'TURNO_ACTIVO', turno: TURNO, turnos: [TURNO] },
        EL_SABADO,
      );

      expect(datos?.primeraOfertaDeLaSesion).toBeUndefined();
    });
  });

  /**
   * **El servicio pasó a viajar entero**, y no por capricho: el atajo necesita
   * su precio y su duración (RF-4.4), y el nombre pelado no tenía dónde
   * ponerlos. Es la forma que el plan documenta en los dos ejemplos de §2.1.
   */
  describe('el servicio, que antes era solo el nombre', () => {
    it('viaja con el precio y la duración renderizados', () => {
      const datos = datosDeLaSalida(CON_HORARIOS, EL_SABADO);

      expect(datos?.servicio).toEqual({
        nombre: 'Corte de pelo',
        precio: 17000,
        precioEnPesos: '$17.000',
        duracionMin: 40,
        duracionTexto: '40 min',
      });
    });

    it('y no se le escapa el id, que el cliente nunca leyó', () => {
      const texto = textoDeLosDatos(CON_HORARIOS);

      expect(texto).not.toContain('srv-1');
      expect(texto).not.toContain('"id"');
    });
  });
});

/**
 * Los hechos del atajo (R11, RF-4.4). **El agujero medido del Anexo 3.**
 *
 * El atajo de la lista no pasa por `componer`: `textoPedirCuando` devuelve una
 * cadena pelada, así que ese mensaje viajaba **sin un solo hecho**. El
 * 2026-11-24 a las 18:23:52 el cliente tocó *"Corte + barba"* y leyó *"Dale,
 * Corte + barba. ¿Qué día y a qué hora te viene bien?"*: el precio, que era el
 * único dato que importaba en ese mensaje, no estaba ni en el texto ni en los
 * hechos. Con esto el precio **está disponible para la oración** y es
 * verificable después. El texto no cambia: cambiarlo es de la redacción.
 */
describe('datosDelAtajo: el servicio que el cliente tocó', () => {
  it('trae el precio y la duración, renderizados', () => {
    const datos = datosDelAtajo({ nombre: 'Corte + barba', precio: 19000, duracionMin: 70 });

    expect(datos).toEqual({
      servicio: {
        nombre: 'Corte + barba',
        precio: 19000,
        precioEnPesos: '$19.000',
        duracionMin: 70,
        duracionTexto: '70 min',
      },
      escrituraConfirmada: false,
    });
  });

  it('el precio es el del Anexo 3, que es el que el molde se comió', () => {
    const datos = datosDelAtajo({ nombre: 'Corte + barba', precio: 19000, duracionMin: 70 });

    expect(datos?.servicio?.precioEnPesos).toBe('$19.000');
  });

  it('tocar una fila no afirma ninguna escritura', () => {
    // Elegir un servicio no agenda nada: el mensaje pregunta el día. Si entrara
    // por el término 2 de la línea, este mensaje no se redactaría nunca y el
    // precio seguiría sin decirse.
    const datos = datosDelAtajo({ nombre: 'Corte de pelo', precio: 17000, duracionMin: 40 });

    expect(datos?.escrituraConfirmada).toBe(false);
  });

  it('sin servicio no hay hechos, y el mensaje queda del lado determinista', () => {
    // Es RF-4.5 literal: si no se puede entregar el hecho que el mensaje
    // necesita, ese mensaje no se redacta. Pasa cuando el `id` es de otro
    // inquilino, cuando el servicio se desactivó, o cuando la consulta falla.
    expect(datosDelAtajo(null)).toBeUndefined();
  });

  it('no se le escapa el id del servicio', () => {
    const datos = datosDelAtajo({ nombre: 'Corte de pelo', precio: 17000, duracionMin: 40 });

    expect(JSON.stringify(datos)).not.toContain('"id"');
  });
});

/**
 * Los dos campos de la penalidad (R10, D10).
 *
 * **Por qué hicieron falta, y por qué ahora.** Mientras la línea de decisión
 * tenía un término para el monto, un mensaje con penalidad era determinista por
 * definición y el guardia no tenía que mirarlo. Anulado ese término (D9), los
 * mensajes con penalidad siguen siendo deterministas **por sus botones** —y eso
 * alcanza hoy—, pero no va a alcanzar en la **002, RF-1.2**: ahí el aviso de
 * *"no voy a poder ir"* informa la penalidad y sale **sin botones** si es el
 * primer mensaje de la conversación. Con el término anulado, el guardia es lo
 * único que cuida ese dato, y el guardia compara cadenas.
 */
describe('datosDeLaSalida: la penalidad renderizada', () => {
  it('CANCELADO lleva el monto en pesos y el porcentaje en palabras', () => {
    const datos = datosDeLaSalida(
      { resultado: 'CANCELADO', turno: TURNO, penalidad: PENALIDAD },
      EL_SABADO,
    );

    expect(datos?.penalidad).toEqual({
      hayPenalidad: true,
      porcentaje: 50,
      porcentajeTexto: '50 %',
      monto: 8500,
      montoEnPesos: '$8.500',
    });
  });

  it('el aviso previo, que es el que la 002 va a mandar sin botones', () => {
    const datos = datosDeLaSalida(
      { resultado: 'AVISO_DE_CANCELACION', turno: TURNO, penalidad: PENALIDAD },
      EL_SABADO,
    );

    expect(datos?.penalidad?.montoEnPesos).toBe('$8.500');
    expect(datos?.penalidad?.porcentajeTexto).toBe('50 %');
  });

  it('sin cargo, los dos se renderizan igual y el que decide es el texto', () => {
    // `calcularPenalidad` devuelve el porcentaje y el monto en 0 cuando está a
    // tiempo. Los campos viajan igual: omitirlos obligaría al guardia a
    // distinguir "no hay dato" de "el dato es cero".
    const datos = datosDeLaSalida(
      {
        resultado: 'CANCELADO',
        turno: TURNO,
        penalidad: { hayPenalidad: false, porcentaje: 0, monto: 0, horasDeAnticipacion: 30 },
      },
      EL_SABADO,
    );

    expect(datos?.penalidad).toEqual({
      hayPenalidad: false,
      porcentaje: 0,
      porcentajeTexto: '0 %',
      monto: 0,
      montoEnPesos: '$0',
    });
  });

  it('un monto con centavos se escribe igual que en el texto', () => {
    // `montoDe` redondea a dos decimales, así que el monto **puede** tener
    // centavos: 12345 al 33 % da 4073,85. El renderizador es el mismo que el
    // del texto, así que las dos cadenas tienen que salir iguales.
    const datos = datosDeLaSalida(
      {
        resultado: 'CANCELADO',
        turno: TURNO,
        penalidad: { hayPenalidad: true, porcentaje: 33, monto: 4073.85, horasDeAnticipacion: 1 },
      },
      EL_SABADO,
    );

    expect(datos?.penalidad?.montoEnPesos).toBe('$4.073,85');
  });

  /**
   * **El test que cierra D10**, y es el mismo criterio que R9 usó con el
   * precio: no se compara contra un literal sino contra el texto que lee el
   * cliente, porque lo que importa es que haya **una sola** forma de escribir
   * un monto.
   */
  it('el monto y el porcentaje de los hechos son los del texto, carácter por carácter', () => {
    const mensaje = componer(
      { resultado: 'CANCELADO', turno: TURNO, penalidad: PENALIDAD },
      CONTEXTO,
    );

    expect(mensaje.texto).toContain(mensaje.datos?.penalidad?.montoEnPesos);
    expect(mensaje.texto).toContain(mensaje.datos?.penalidad?.porcentajeTexto);
  });

  it('y lo mismo en el aviso previo, que es otro texto', () => {
    const mensaje = componer(
      { resultado: 'AVISO_DE_CANCELACION', turno: TURNO, penalidad: PENALIDAD },
      CONTEXTO,
    );

    expect(mensaje.texto).toContain('Cancelarlo ahora tiene un cargo de $8.500, el 50 %');
    expect(mensaje.texto).toContain(mensaje.datos?.penalidad?.montoEnPesos);
    expect(mensaje.texto).toContain(mensaje.datos?.penalidad?.porcentajeTexto);
  });

  it('la penalidad no arrastra las horas de anticipación, que el texto no dice', () => {
    // `Penalidad` trae `horasDeAnticipacion`, que es de la aritmética y no de
    // la conversación: la lista blanca lo deja afuera y esto lo fija.
    const texto = textoDeLosDatos({
      resultado: 'CANCELADO',
      turno: TURNO,
      penalidad: PENALIDAD,
    });

    expect(texto).not.toContain('horasDeAnticipacion');
    expect(texto).not.toContain('2.5');
  });
});

describe('datosDeLaSalida: cuando no hay nada que respaldar', () => {
  // El texto de estos no afirma ningún dato de la base, así que mandar un
  // objeto vacío sería pagar tokens por nada.
  it.each([
    ['SIN_TURNO'],
    ['TURNO_YA_PASO'],
    ['NOMBRE_INVALIDO'],
    ['SIN_PROPUESTA'],
    ['NEGOCIO_SIN_CONFIGURAR'],
    ['SERVICIO_INEXISTENTE'],
  ])('%s no lleva datos', (resultado) => {
    expect(datosDeLaSalida({ resultado } as SalidaDeUnEjecutor, EL_SABADO)).toBeUndefined();
  });

  /**
   * La derivación es la única que se excluye **teniendo** datos, y es a
   * propósito: lleva el teléfono personal del barbero y el del cliente. Es la
   * misma regla que ya está escrita en `src/agent/datos.ts` sobre el prompt
   * —un dato personal no viaja en cada llamada a la API— y acá pesa más que la
   * de respaldar el texto: la conversación derivada deja de recibir respuestas
   * por 12 h, así que no hay un mensaje siguiente al que respaldar.
   */
  /**
   * Y el candado aparte, que es lo que este fija.
   *
   * Hoy ninguna clave de `SalidaDerivar` está en la lista blanca, así que la
   * derivación ya saldría sin datos aunque no se la excluyera: son **dos
   * cerraduras independientes** y la de arriba sola no distingue cuál actuó.
   * Esta prueba el `return` temprano con una derivación que además trae un
   * campo que la lista blanca **sí** mira —el caso del día que alguien sume
   * uno— y por eso pasa una forma que hoy no existe.
   */
  it('y no los llevaría ni aunque la derivación trajera un campo conocido', () => {
    const datos = datosDeLaSalida(
      {
        resultado: 'DERIVADA',
        hasta: new Date('2026-11-20T00:00:00.000Z'),
        motivo: 'se quejó del precio',
        telefonoDelBarbero: '+5493415550000',
        nombreDelBarbero: 'Suncho',
        cliente: { nombre: 'Mateo', telefono: '+5493415550028' },
        turno: TURNO,
      } as unknown as SalidaDeUnEjecutor,
      EL_SABADO,
    );

    expect(datos).toBeUndefined();
  });

  it('la derivación no lleva ningún teléfono', () => {
    const datos = datosDeLaSalida(
      {
        resultado: 'DERIVADA',
        hasta: new Date('2026-11-20T00:00:00.000Z'),
        motivo: 'se quejó del precio',
        telefonoDelBarbero: '+5493415550000',
        nombreDelBarbero: 'Suncho',
        cliente: { nombre: 'Mateo', telefono: '+5493415550028' },
      },
      EL_SABADO,
    );

    expect(datos).toBeUndefined();
  });
});

describe('datosDeLaSalida: lo que llega a medias', () => {
  // Un turno sin servicio no se puede contar —el texto lo nombra siempre—, y
  // lo que importa es que **no reviente**: esta función corre en el camino de
  // todos los mensajes, y una excepción acá le costaría la respuesta a alguien
  // (RNF-2) por un dato que ni siquiera se le muestra.
  it('un turno sin servicio no viaja, y no tira', () => {
    const datos = datosDeLaSalida(
      {
        resultado: 'TURNO_ACTIVO',
        turno: { fecha: '2026-11-21', hora: '09:20' },
      } as unknown as SalidaDeUnEjecutor,
      EL_SABADO,
    );

    expect(datos).toBeUndefined();
  });

  it('un turno sin fecha tampoco', () => {
    const datos = datosDeLaSalida(
      {
        resultado: 'TURNO_ACTIVO',
        turno: { hora: '09:20', servicio: CORTE },
      } as unknown as SalidaDeUnEjecutor,
      EL_SABADO,
    );

    expect(datos).toBeUndefined();
  });
});

describe('datosDeLaSalida: lo que tiene que cumplir para viajar', () => {
  it('lo que sale es JSON de ida y vuelta, sin Date ni Decimal', () => {
    const datos = datosDeLaSalida(
      { resultado: 'TURNO_ACTIVO', turno: TURNO, turnos: [TURNO] },
      EL_SABADO,
    );
    const vuelta: unknown = JSON.parse(JSON.stringify(datos));

    expect(vuelta).toEqual(datos);
  });

  // Una clave nueva en una salida no se filtra sola: la proyección es una
  // lista blanca, así que lo que no está nombrado acá no viaja. Es el candado
  // que hace que agregar un campo a un ejecutor no mande datos sin querer.
  it('una clave que la proyección no conoce no viaja', () => {
    const datos = datosDeLaSalida(
      {
        resultado: 'TURNO_ACTIVO',
        turno: TURNO,
        secretoInterno: 'no debería salir',
      } as unknown as SalidaDeUnEjecutor,
      EL_SABADO,
    );

    expect(JSON.stringify(datos)).not.toContain('secretoInterno');
    expect(JSON.stringify(datos)).not.toContain('no debería salir');
  });
});

/**
 * **La segunda salida del aviso** (002, RF-1.2, A9).
 *
 * Son dos booleanos y el motivo de que vivan acá y no en el prompt es la regla
 * invertida de R12: el modelo escribe **desde los hechos**, así que una salida
 * que los hechos no nombran es una salida que la redacción no puede ofrecer.
 * Con el aviso saliendo **sin botones** —y sigue así después de A9—, los
 * hechos son lo único que tiene.
 *
 * **El segundo es el que importa.** Que se pueda mover lo adivina cualquiera;
 * que mover **pague el mismo cargo** no, y ahí es donde un mensaje inventado
 * pasa sin que nadie lo vea: el guardia de fidelidad compara cifras, y
 * *"cambiarlo no te cuesta nada"* no tiene ninguna. Mover es cancelar y volver
 * a reservar (001, RF-5.4), así que pasa por la misma `cancelarTurno` y por la
 * misma `calcularPenalidad`.
 */
describe('datosDeLaSalida: cancelar o mover (002, RF-1.2, A9)', () => {
  /** El aviso con cargo, que es el caso donde el segundo booleano decide algo. */
  const CON_CARGO = {
    resultado: 'AVISO_DE_CANCELACION',
    turno: TURNO,
    penalidad: PENALIDAD,
  } as unknown as SalidaDeUnEjecutor;

  const SIN_CARGO = {
    resultado: 'AVISO_DE_CANCELACION',
    turno: TURNO,
    penalidad: { hayPenalidad: false, porcentaje: 0, monto: 0, horasDeAnticipacion: 30 },
  } as unknown as SalidaDeUnEjecutor;

  it('el aviso lleva las dos salidas y lo que cuesta cada una', () => {
    const datos = datosDeLaSalida(CON_CARGO, EL_SABADO);

    expect(datos?.sePuedeMover).toBe(true);
    expect(datos?.moverCuestaLoMismo).toBe(true);
  });

  it('también sin cargo, donde *lo mismo* es cero', () => {
    // Mismo criterio que los dos campos renderizados de la penalidad: viajan
    // igual y el que decide no nombrarlos es el texto. Omitirlos acá obligaría
    // a la redacción a distinguir "no hay dato" de "el dato es que no cuesta".
    const datos = datosDeLaSalida(SIN_CARGO, EL_SABADO);

    expect(datos?.sePuedeMover).toBe(true);
    expect(datos?.moverCuestaLoMismo).toBe(true);
  });

  it('CANCELADO no las lleva: ya no hay turno que mover', () => {
    const datos = datosDeLaSalida(
      {
        resultado: 'CANCELADO',
        turno: TURNO,
        penalidad: PENALIDAD,
      } as unknown as SalidaDeUnEjecutor,
      EL_SABADO,
    );

    expect(datos?.sePuedeMover).toBeUndefined();
    expect(datos?.moverCuestaLoMismo).toBeUndefined();
  });

  it('TURNO_ACTIVO tampoco: preguntar qué turno tiene no abre ninguna salida', () => {
    // El borde de A8 visto desde los hechos: avisar que no va a poder ir y
    // preguntar qué turno tiene son dos mensajes distintos, y este es el otro.
    const datos = datosDeLaSalida(
      { resultado: 'TURNO_ACTIVO', turno: TURNO, turnos: [TURNO] } as unknown as SalidaDeUnEjecutor,
      EL_SABADO,
    );

    expect(datos?.sePuedeMover).toBeUndefined();
  });

  it('ni la propuesta, ni la oferta de horarios, ni el nombre registrado', () => {
    for (const salida of [PROPUESTA, CON_HORARIOS, { resultado: 'ok', nombre: 'Mateo' }]) {
      const datos = datosDeLaSalida(salida as SalidaDeUnEjecutor, EL_SABADO);

      expect(JSON.stringify(datos)).not.toContain('sePuedeMover');
      expect(JSON.stringify(datos)).not.toContain('moverCuestaLoMismo');
    }
  });

  it('y no alcanzan para que una salida sin hechos pase a tenerlos', () => {
    // El término 4 de la línea de R13 —*"sin hechos no hay nada que
    // redactar"*— depende de que esta función devuelva `undefined` cuando no
    // hay un solo campo que dar. Por eso los dos booleanos se agregan **con los
    // otros indicadores**, después de esa pregunta: un código que llegara sin
    // turno y sin penalidad no se vuelve redactable por traer dos banderas.
    const datos = datosDeLaSalida(
      { resultado: 'AVISO_DE_CANCELACION' } as unknown as SalidaDeUnEjecutor,
      EL_SABADO,
    );

    expect(datos).toBeUndefined();
  });
});

/**
 * **La lista blanca sigue cerrada** (RF-4.3), y este describe es el que lo
 * cuida después de que R12 invirtiera la regla del archivo.
 *
 * Es el test que la spec llama *"el más delicado"*: el mismo archivo que
 * existe para que no viaje un dato personal pasó a ser la fuente del mensaje.
 * La lista blanca es lo que hace que las dos cosas convivan, así que la
 * presión de RF-4.1 es para **agregar de a uno y a propósito** —R9, R10 y R11
 * agregaron nueve campos, cada uno con su motivo escrito— y nunca para abrir
 * la puerta.
 *
 * **Las dos cosas que lo hacen distinto de los tests de arriba.** Una: recorre
 * **todas** las salidas y no la que se esté probando, porque un campo se cuela
 * por la salida en la que nadie estaba mirando. Dos: cubre **las dos puertas de
 * entrada**, que desde R11 son dos —`datosDeLaSalida` proyecta la salida de un
 * ejecutor y `datosDelAtajo` arma los hechos del servicio que el cliente tocó,
 * que no pasa por `componer`—; con una sola, la segunda quedaba sin candado.
 */
describe('la lista blanca sigue cerrada (RF-4.3)', () => {
  /**
   * Un dato personal y un identificador interno metidos en **cada** salida.
   *
   * No son campos que existan: son el ensayo del día que existan. Es la misma
   * forma del test de `secretoInterno`, llevada a las ocho salidas y con los
   * valores que de verdad importan —el teléfono del cliente es el que la regla
   * de `src/agent/datos.ts` prohibe, y el `conversacionId` es el que un ejecutor
   * nuevo tiene más a mano—.
   */
  const LO_QUE_SE_PODRIA_COLAR = {
    telefono: '+5493415550028',
    cliente: { nombre: 'Mateo', telefono: '+5493415550028' },
    conversacionId: 'conv-1',
    secretoInterno: 'no debería salir',
  };

  /** El turno tal como lo entregan los ejecutores: con su política adentro. */
  const CON_POLITICA = { ...TURNO, politica: LA_POLITICA };

  /** Las ocho salidas, con sus códigos que sí llevan hechos. */
  const TODAS: Array<[string, SalidaDeUnEjecutor]> = [
    ['registrar_nombre ok', { resultado: 'ok', nombre: 'Mateo' } as SalidaDeUnEjecutor],
    [
      'listar_servicios ok',
      { resultado: 'ok', servicios: EN_EL_CATALOGO, ofrecerDia: true } as SalidaDeUnEjecutor,
    ],
    ['buscar_disponibilidad ok', CON_HORARIOS],
    ['buscar_disponibilidad con hora pedida', conPedida('11:00')],
    ['preparar_turno ok', PROPUESTA],
    ['confirmar_turno ok', CONFIRMADO],
    [
      'consultar_turno TURNO_ACTIVO',
      {
        resultado: 'TURNO_ACTIVO',
        turno: CON_POLITICA,
        turnos: [CON_POLITICA],
      } as SalidaDeUnEjecutor,
    ],
    [
      'cancelar_turno CANCELADO',
      { resultado: 'CANCELADO', turno: CON_POLITICA, penalidad: PENALIDAD } as SalidaDeUnEjecutor,
    ],
    [
      'cancelar_turno AVISO_DE_CANCELACION',
      {
        resultado: 'AVISO_DE_CANCELACION',
        turno: CON_POLITICA,
        penalidad: PENALIDAD,
      } as SalidaDeUnEjecutor,
    ],
    [
      'SLOT_NO_VALIDO',
      {
        resultado: 'SLOT_NO_VALIDO',
        porque: 'fuera_de_la_grilla',
        servicio: CORTE,
        horarios: [LAS_ONCE],
        alQueApuntaba: { pedida: '19:00', horario: LAS_ONCE },
      } as unknown as SalidaDeUnEjecutor,
    ],
    [
      'FECHA_FUERA_DE_VENTANA',
      {
        resultado: 'FECHA_FUERA_DE_VENTANA',
        cuando: '2027-01-15',
        ultimaFecha: '2026-12-05',
      } as unknown as SalidaDeUnEjecutor,
    ],
  ];

  /** La salida con la basura adentro, que es la forma en que se cuela un campo. */
  function conLoQueSeCuela(salida: SalidaDeUnEjecutor): string {
    return JSON.stringify(
      datosDeLaSalida(
        { ...salida, ...LO_QUE_SE_PODRIA_COLAR } as unknown as SalidaDeUnEjecutor,
        EL_SABADO,
      ),
    );
  }

  it.each(TODAS)('%s no deja pasar un teléfono ni un id interno', (_nombre, salida) => {
    const texto = conLoQueSeCuela(salida);

    expect(texto).not.toContain('+549');
    expect(texto).not.toContain('conversacionId');
    expect(texto).not.toContain('conv-1');
    expect(texto).not.toContain('secretoInterno');
  });

  it.each(TODAS)('%s no deja pasar la política de la barbería', (_nombre, salida) => {
    // La decisión de R12, cuidada en **todas** las salidas y no solo en las dos
    // que hoy la escriben en el texto: `politica` viaja adentro del turno y de
    // la propuesta, así que es el campo que tiene más a mano colarse. El motivo
    // de que no entre está en el describe de abajo.
    const texto = conLoQueSeCuela(salida);

    expect(texto).not.toContain('politica');
    expect(texto).not.toContain('horasCancelacionSinCargo');
    expect(texto).not.toContain('pctPenalidad');
  });

  it.each(TODAS)('%s no deja pasar ningún `id` de la base', (_nombre, salida) => {
    // Los `id` de los fixtures: `srv-1`, `srv-2` y `turno-1`. El servicio viaja
    // entero desde R11 y el `id` es justo el campo que no entró con él.
    const texto = conLoQueSeCuela(salida);

    expect(texto).not.toContain('"id"');
    expect(texto).not.toContain('srv-1');
    expect(texto).not.toContain('srv-2');
    expect(texto).not.toContain('turno-1');
  });

  it.each(TODAS)('%s no deja pasar un instante en UTC', (_nombre, salida) => {
    // Las salidas traen `inicio` y `expiraEn` como `Date`, y el texto nunca los
    // dice: lo que el cliente lee es la fecha local y la hora, que los
    // ejecutores ya resolvieron con `aLocal`. Un instante en UTC adentro de los
    // hechos le pediría al modelo convertir una zona horaria, que es lo que
    // RF-4.2 saca de su trabajo.
    const texto = conLoQueSeCuela(salida);

    expect(texto).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    expect(texto).not.toContain('Z"');
    expect(texto).not.toContain('expiraEn');
    expect(texto).not.toContain('inicio');
  });

  it.each(TODAS)('%s no deja pasar una `Date` ni un `Decimal`', (_nombre, salida) => {
    // El viaje es `JSON.stringify` hasta Redis y de ahí al `tool_result`: lo que
    // no sobreviva de ida y vuelta llega distinto de como salió.
    const datos = datosDeLaSalida(salida, EL_SABADO);

    expect(JSON.parse(JSON.stringify(datos))).toEqual(datos);
  });

  /**
   * **La segunda puerta de entrada**, que es la que R11 abrió y que hasta acá
   * no tenía candado propio.
   */
  describe('los hechos del atajo pasan por el mismo candado', () => {
    it('no dejan pasar el `id` del servicio ni nada que venga de más', () => {
      const datos = datosDelAtajo({
        nombre: 'Corte + barba',
        precio: 19000,
        duracionMin: 70,
        ...LO_QUE_SE_PODRIA_COLAR,
        id: 'srv-2',
        bloques: 2,
        activo: true,
      } as unknown as Parameters<typeof datosDelAtajo>[0]);
      const texto = JSON.stringify(datos);

      expect(texto).not.toContain('"id"');
      expect(texto).not.toContain('srv-2');
      expect(texto).not.toContain('+549');
      expect(texto).not.toContain('conversacionId');
      expect(texto).not.toContain('bloques');
      expect(texto).not.toContain('activo');
    });

    it('y lo que sí llevan son los cinco campos y nada más', () => {
      const datos = datosDelAtajo({ nombre: 'Corte + barba', precio: 19000, duracionMin: 70 });

      expect(Object.keys(datos ?? {})).toEqual(['servicio', 'escrituraConfirmada']);
      expect(Object.keys(datos?.servicio ?? {})).toEqual([
        'nombre',
        'precio',
        'precioEnPesos',
        'duracionMin',
        'duracionTexto',
      ]);
    });
  });

  /**
   * **La decisión sobre `politica`, que R10 dejó anotada para esta tarea.**
   *
   * `textoPolitica` escribe *"se cobra el 50 % del servicio"* en dos mensajes
   * —la propuesta y el turno confirmado— y **ningún campo de los hechos puede
   * respaldar ese porcentaje**: `politica` no está en la lista blanca y
   * `penalidad` solo viaja en las salidas de cancelar. Con la regla vieja no era
   * un problema; con la nueva, los hechos no alcanzan para escribir esos dos
   * textos.
   *
   * **`politica` no entra, y el motivo es que los dos mensajes no se redactan.**
   * La propuesta cae del lado determinista por el término 1 de la línea —lleva
   * los botones de confirmar/cambiar— y el turno confirmado por el término 2
   * —`escrituraConfirmada`, que R11 dejó en `true`—. Eso es RF-4.5 funcionando:
   * el mensaje que no tiene los hechos que necesita se queda del lado del
   * molde. Sumar `politica` sería pagar tokens en cada llamada por un dato que
   * ningún mensaje redactado va a usar.
   *
   * **Los dos tests de abajo son las premisas de esa decisión**, no un adorno:
   * el día que alguno de los dos mensajes pierda su forma determinista, la
   * decisión deja de valer y hay que volver acá. Es lo único que puede probarse
   * hoy: `linea.ts` es R13.
   */
  describe('`politica` no entra, y estas son las dos premisas', () => {
    it('la propuesta lleva botones, así que el término 1 la saca del modelo', () => {
      const mensaje = componer(PROPUESTA, CONTEXTO);

      expect(mensaje.texto).toContain('50 %');
      expect(mensaje.botones).toBeDefined();
      expect(mensaje.datos?.penalidad).toBeUndefined();
    });

    it('el turno confirmado afirma una escritura, así que lo saca el término 2', () => {
      const mensaje = componer(CONFIRMADO, CONTEXTO);

      expect(mensaje.texto).toContain('50 %');
      expect(mensaje.datos?.escrituraConfirmada).toBe(true);
      expect(mensaje.datos?.penalidad).toBeUndefined();
    });

    it('y la política no viaja en ninguna de las dos', () => {
      for (const salida of [PROPUESTA, CONFIRMADO]) {
        const texto = textoDeLosDatos(salida);

        expect(texto).not.toContain('politica');
        expect(texto).not.toContain('horasCancelacionSinCargo');
        expect(texto).not.toContain('pctPenalidad');
      }
    });
  });
});
