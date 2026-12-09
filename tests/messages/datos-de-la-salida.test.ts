import { describe, expect, it } from 'vitest';
import { datosDeLaSalida } from '../../src/messages/datos-de-la-salida';
import { componer, type SalidaDeUnEjecutor } from '../../src/messages/compose';

/**
 * La regla que fija este archivo (T52n): **los datos respaldan lo que el texto
 * afirma, y no agregan nada que el texto no diga**.
 *
 * De ahí salen las dos mitades de cada prueba: que la fecha, la hora y el
 * precio que el cliente leyó estén —son los que el modelo desmintió el
 * 2026-11-19— y que no esté nada que el texto no dice: los `id`, el `inicio`
 * en UTC, el `expiraEn`, ni un teléfono.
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
};

/** El contexto entero del compositor, para los tests que comparan con el texto. */
const CONTEXTO = {
  ...EL_SABADO,
  yaHuboOferta: false,
  ultimoMensajeDelCliente: null,
  ultimoQueLeyoElCliente: null,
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
    const datos = datosDeLaSalida({ resultado: 'TURNO_ACTIVO', turno: TURNO }, EL_SABADO);

    expect(datos?.turno).toMatchObject({
      fecha: '2026-11-21',
      hora: '09:20',
      servicio: 'Corte de pelo',
      precio: 17000,
      duracionMin: 40,
    });
  });

  it('y no lleva el id ni el instante en UTC', () => {
    const texto = textoDeLosDatos({ resultado: 'TURNO_ACTIVO', turno: TURNO });

    for (const prohibida of PROHIBIDAS) {
      expect(texto).not.toContain(prohibida);
    }
    expect(texto).not.toContain('turno-1');
    expect(texto).not.toContain('srv-1');
    expect(texto).not.toContain('12:20');
  });

  it('la dirección sí, porque el texto la dice', () => {
    const datos = datosDeLaSalida({ resultado: 'TURNO_ACTIVO', turno: TURNO }, EL_SABADO);

    expect(datos?.turno?.direccion).toBe('Guayacán 2271, S2132 Funes, Santa Fe');
  });

  // RF-3.7: el turno puede ser para otro, y el mensaje lo nombra.
  it('para quién es, cuando el turno es de un tercero', () => {
    const datos = datosDeLaSalida(
      {
        resultado: 'TURNO_ACTIVO',
        turno: { ...TURNO, nombreTercero: 'Joaquín' },
      },
      EL_SABADO,
    );

    expect(datos?.turno?.para).toBe('Joaquín');
  });

  it('y no aparece el campo cuando el turno es suyo', () => {
    const datos = datosDeLaSalida({ resultado: 'TURNO_ACTIVO', turno: TURNO }, EL_SABADO);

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
    const datos = datosDeLaSalida({ resultado: 'TURNO_ACTIVO', turno: TURNO }, EL_SABADO);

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
        sinNadaMasTarde: false,
        franjaVacia: null,
        diaSinLugar: null,
      },
      EL_SABADO,
    );

    expect(datos?.horarios).toEqual([
      { fecha: '2026-11-21', hora: '16:00', dia: 'hoy' },
      { fecha: '2026-11-22', hora: '10:00', dia: 'mañana' },
      { fecha: '2026-11-24', hora: '11:00', dia: 'el martes' },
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

    expect(datos?.alternativa).toEqual({ fecha: '2026-11-24', hora: '18:40', dia: 'el martes' });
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
    const datos = datosDeLaSalida(
      {
        resultado: 'TURNO_ACTIVO',
        turno: { ...TURNO, fecha: '2026-12-05', hora: '09:20' },
      },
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
    };

    const datos = datosDeLaSalida({ resultado: 'TURNO_ACTIVO', turno: TURNO }, casiMedianoche);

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
        servicio: { id: 'srv-1', nombre: 'Corte de pelo' },
        horarios: [
          { inicio: new Date('2026-11-21T12:20:00.000Z'), fecha: '2026-11-21', hora: '09:20' },
          { inicio: new Date('2026-11-21T13:00:00.000Z'), fecha: '2026-11-21', hora: '10:00' },
        ],
        sinNadaMasTarde: false,
        franjaVacia: null,
        diaSinLugar: null,
      },
      EL_SABADO,
    );

    expect(datos?.horarios).toEqual([
      { fecha: '2026-11-21', dia: 'hoy', hora: '09:20' },
      { fecha: '2026-11-21', dia: 'hoy', hora: '10:00' },
    ]);
    expect(datos?.servicio).toBe('Corte de pelo');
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
    expect(datos?.alternativa).toEqual({ fecha: '2026-11-21', dia: 'hoy', hora: '09:20' });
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
  const PENALIDAD = {
    hayPenalidad: true,
    porcentaje: 50,
    monto: 8500,
    horasDeAnticipacion: 2.5,
  };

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
        cliente: { nombre: 'Mateo', telefono: '+5493415899028' },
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
        cliente: { nombre: 'Mateo', telefono: '+5493415899028' },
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
    const datos = datosDeLaSalida({ resultado: 'TURNO_ACTIVO', turno: TURNO }, EL_SABADO);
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
