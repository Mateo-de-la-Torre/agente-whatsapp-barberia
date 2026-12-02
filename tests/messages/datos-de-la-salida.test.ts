import { describe, expect, it } from 'vitest';
import { datosDeLaSalida } from '../../src/messages/datos-de-la-salida';
import type { SalidaDeUnEjecutor } from '../../src/messages/compose';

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

const TURNO = {
  id: 'turno-1',
  inicio: new Date('2026-11-21T12:20:00.000Z'),
  fecha: '2026-11-21',
  hora: '09:20',
  servicio: CORTE,
  direccion: 'Guayacán 2271, S2132 Funes, Santa Fe',
  nombreTercero: null,
};

/** Lo que el modelo no tiene que ver nunca, mire la salida que mire. */
const PROHIBIDAS = ['id', 'inicio', 'expiraEn', 'telefono', 'conversacionId'];

function textoDeLosDatos(salida: SalidaDeUnEjecutor): string {
  return JSON.stringify(datosDeLaSalida(salida));
}

describe('datosDeLaSalida: el caso que motivó la tarea', () => {
  // El 2026-11-19 el modelo desmintió este mismo turno: el texto decía "el
  // sábado a las 09:20" y el `tool_result` solo decía TURNO_ACTIVO.
  it('TURNO_ACTIVO lleva la fecha, la hora y el servicio que el texto dice', () => {
    const datos = datosDeLaSalida({ resultado: 'TURNO_ACTIVO', turno: TURNO });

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
    const datos = datosDeLaSalida({ resultado: 'TURNO_ACTIVO', turno: TURNO });

    expect(datos?.turno?.direccion).toBe('Guayacán 2271, S2132 Funes, Santa Fe');
  });

  // RF-3.7: el turno puede ser para otro, y el mensaje lo nombra.
  it('para quién es, cuando el turno es de un tercero', () => {
    const datos = datosDeLaSalida({
      resultado: 'TURNO_ACTIVO',
      turno: { ...TURNO, nombreTercero: 'Joaquín' },
    });

    expect(datos?.turno?.para).toBe('Joaquín');
  });

  it('y no aparece el campo cuando el turno es suyo', () => {
    const datos = datosDeLaSalida({ resultado: 'TURNO_ACTIVO', turno: TURNO });

    expect(datos?.turno).not.toHaveProperty('para');
  });
});

describe('datosDeLaSalida: las otras funciones que dicen una fecha', () => {
  // La misma enfermedad después de confirmar: "tu turno quedó el sábado a las
  // 09:20" es un dato de la base que el modelo también podría desmentir.
  it('confirmar_turno lleva el turno agendado', () => {
    const datos = datosDeLaSalida({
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
    });

    expect(datos?.turno).toMatchObject({ fecha: '2026-11-21', hora: '09:20' });
  });

  it('preparar_turno lleva la propuesta, que el texto nombra igual', () => {
    const datos = datosDeLaSalida({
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
    const datos = datosDeLaSalida({
      resultado: 'CANCELADO',
      turno: TURNO,
      penalidad: { hayPenalidad: true, porcentaje: 50, monto: 8500, horasDeAnticipacion: 2.5 },
    });

    expect(datos?.turno?.hora).toBe('09:20');
    expect(datos?.penalidad).toEqual({ hayPenalidad: true, porcentaje: 50, monto: 8500 });
  });

  it('los horarios ofrecidos van con su fecha y su hora', () => {
    const datos = datosDeLaSalida({
      resultado: 'ok',
      servicio: { id: 'srv-1', nombre: 'Corte de pelo' },
      horarios: [
        { inicio: new Date('2026-11-21T12:20:00.000Z'), fecha: '2026-11-21', hora: '09:20' },
        { inicio: new Date('2026-11-21T13:00:00.000Z'), fecha: '2026-11-21', hora: '10:00' },
      ],
      sinNadaMasTarde: false,
      franjaVacia: null,
      diaSinLugar: null,
    });

    expect(datos?.horarios).toEqual([
      { fecha: '2026-11-21', hora: '09:20' },
      { fecha: '2026-11-21', hora: '10:00' },
    ]);
    expect(datos?.servicio).toBe('Corte de pelo');
  });

  it('el catálogo lleva los precios que el texto lista', () => {
    const datos = datosDeLaSalida({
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
    });

    expect(datos?.servicios).toEqual([
      { nombre: 'Corte de pelo', precio: 17000, duracionMin: 40 },
      { nombre: 'Afeitado', precio: 9000, duracionMin: 30 },
    ]);
  });

  // T52d: el mensaje nombra las dos horas, la que pidió y la de al lado.
  it('la hora de al lado va con la que el cliente había pedido', () => {
    const datos = datosDeLaSalida({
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
    });

    expect(datos?.pedida).toBe('09:30');
    expect(datos?.alternativa).toEqual({ fecha: '2026-11-21', hora: '09:20' });
  });

  it('el último día que se puede pedir, que el texto dice', () => {
    const datos = datosDeLaSalida({
      resultado: 'FECHA_FUERA_DE_VENTANA',
      cuando: 'muy_lejana',
      ultimaFecha: '2026-12-19',
    });

    expect(datos?.ultimaFecha).toBe('2026-12-19');
  });

  it('el nombre que quedó registrado', () => {
    const datos = datosDeLaSalida({ resultado: 'ok', nombre: 'Mateo de la Torre' });

    expect(datos?.nombre).toBe('Mateo de la Torre');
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
    expect(datosDeLaSalida({ resultado } as SalidaDeUnEjecutor)).toBeUndefined();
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
    const datos = datosDeLaSalida({
      resultado: 'DERIVADA',
      hasta: new Date('2026-11-20T00:00:00.000Z'),
      motivo: 'se quejó del precio',
      telefonoDelBarbero: '+5493415550000',
      nombreDelBarbero: 'Suncho',
      cliente: { nombre: 'Mateo', telefono: '+5493415899028' },
      turno: TURNO,
    } as unknown as SalidaDeUnEjecutor);

    expect(datos).toBeUndefined();
  });

  it('la derivación no lleva ningún teléfono', () => {
    const datos = datosDeLaSalida({
      resultado: 'DERIVADA',
      hasta: new Date('2026-11-20T00:00:00.000Z'),
      motivo: 'se quejó del precio',
      telefonoDelBarbero: '+5493415550000',
      nombreDelBarbero: 'Suncho',
      cliente: { nombre: 'Mateo', telefono: '+5493415899028' },
    });

    expect(datos).toBeUndefined();
  });
});

describe('datosDeLaSalida: lo que llega a medias', () => {
  // Un turno sin servicio no se puede contar —el texto lo nombra siempre—, y
  // lo que importa es que **no reviente**: esta función corre en el camino de
  // todos los mensajes, y una excepción acá le costaría la respuesta a alguien
  // (RNF-2) por un dato que ni siquiera se le muestra.
  it('un turno sin servicio no viaja, y no tira', () => {
    const datos = datosDeLaSalida({
      resultado: 'TURNO_ACTIVO',
      turno: { fecha: '2026-11-21', hora: '09:20' },
    } as unknown as SalidaDeUnEjecutor);

    expect(datos).toBeUndefined();
  });

  it('un turno sin fecha tampoco', () => {
    const datos = datosDeLaSalida({
      resultado: 'TURNO_ACTIVO',
      turno: { hora: '09:20', servicio: CORTE },
    } as unknown as SalidaDeUnEjecutor);

    expect(datos).toBeUndefined();
  });
});

describe('datosDeLaSalida: lo que tiene que cumplir para viajar', () => {
  it('lo que sale es JSON de ida y vuelta, sin Date ni Decimal', () => {
    const datos = datosDeLaSalida({ resultado: 'TURNO_ACTIVO', turno: TURNO });
    const vuelta: unknown = JSON.parse(JSON.stringify(datos));

    expect(vuelta).toEqual(datos);
  });

  // Una clave nueva en una salida no se filtra sola: la proyección es una
  // lista blanca, así que lo que no está nombrado acá no viaja. Es el candado
  // que hace que agregar un campo a un ejecutor no mande datos sin querer.
  it('una clave que la proyección no conoce no viaja', () => {
    const datos = datosDeLaSalida({
      resultado: 'TURNO_ACTIVO',
      turno: TURNO,
      secretoInterno: 'no debería salir',
    } as unknown as SalidaDeUnEjecutor);

    expect(JSON.stringify(datos)).not.toContain('secretoInterno');
    expect(JSON.stringify(datos)).not.toContain('no debería salir');
  });
});
