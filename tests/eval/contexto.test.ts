import { describe, expect, it } from 'vitest';
import { aMensajesDeClaude } from '../../src/agent/claude.client';
import type { PropuestaPendiente } from '../../src/conversation/state';
import { CASOS, type CasoDeEvaluacion } from '../../src/eval/casos';
import { armarContexto, servicioDeLaPropuesta } from '../../src/eval/contexto';

/**
 * De un caso de T50 al `ContextoDelAgente` que recibe el modelo.
 *
 * Lo que se prueba acá es que el caso llegue entero: el contexto previo, la
 * propuesta cuando el caso la pide y solo entonces, y que nada se caiga en el
 * camino hacia la API. Un caso que llega recortado no falla —el modelo
 * contesta igual— y ensucia el porcentaje sin que nadie se entere.
 */

const BARBERIA = {
  id: 'barberia-de-prueba',
  telefonoAdmin: '5493410000001',
  zonaHoraria: 'America/Argentina/Buenos_Aires',
};

const AHORA = new Date('2026-11-07T15:00:00.000Z');

const PROPUESTA: PropuestaPendiente = {
  servicioId: 'servicio-de-prueba',
  inicio: new Date('2026-11-08T13:40:00.000Z'),
  expiraEn: new Date('2026-11-07T21:00:00.000Z'),
};

const DATOS = { barberia: BARBERIA, ahora: AHORA, propuesta: PROPUESTA };

const caso = (parcial: Partial<CasoDeEvaluacion>): CasoDeEvaluacion => ({
  id: 'un-caso',
  texto: 'hola',
  esperadas: ['listar_servicios'],
  origen: 'inventado',
  ...parcial,
});

describe('el mensaje que se mide', () => {
  it('va último y como mensaje del cliente', () => {
    const contexto = armarContexto(
      caso({
        texto: 'las 10',
        previos: [
          { rol: 'cliente', texto: 'queria un corte' },
          { rol: 'agente', texto: 'tengo 10:00, 10:40 y 11:20' },
        ],
      }),
      DATOS,
    );

    expect(contexto.mensajes).toHaveLength(3);
    expect(contexto.mensajes[2]).toMatchObject({ rol: 'cliente', texto: 'las 10' });
  });

  it('es lo único que hay cuando el caso no trae contexto', () => {
    const contexto = armarContexto(caso({ texto: 'que servicios tienen?' }), DATOS);

    expect(contexto.mensajes).toHaveLength(1);
    expect(contexto.mensajes[0]).toMatchObject({ rol: 'cliente', texto: 'que servicios tienen?' });
  });

  it('respeta el orden del intercambio, del más viejo al más nuevo', () => {
    const contexto = armarContexto(
      caso({
        texto: 'tercero',
        previos: [
          { rol: 'cliente', texto: 'primero' },
          { rol: 'agente', texto: 'segundo' },
        ],
      }),
      DATOS,
    );

    expect(contexto.mensajes.map((mensaje) => mensaje.texto)).toEqual([
      'primero',
      'segundo',
      'tercero',
    ]);
  });

  it('les pone momentos crecientes y enteros, como los que guarda el historial', () => {
    const contexto = armarContexto(
      caso({
        previos: [
          { rol: 'cliente', texto: 'primero' },
          { rol: 'agente', texto: 'segundo' },
        ],
      }),
      DATOS,
    );

    const momentos = contexto.mensajes.map((mensaje) => mensaje.en);

    expect(momentos).toEqual([...momentos].sort((a, b) => a - b));
    for (const momento of momentos) {
      expect(Number.isInteger(momento)).toBe(true);
      expect(momento).toBeGreaterThan(0);
    }
  });
});

describe('la propuesta pendiente', () => {
  it('solo llega al caso que la declara', () => {
    const contexto = armarContexto(
      caso({ texto: 'dale, confirmalo', requiere: 'propuesta' }),
      DATOS,
    );

    expect(contexto.estado.propuesta).toEqual(PROPUESTA);
  });

  it('no se le cuela a un caso que no la pidió', () => {
    // Dársela a quien no la pidió sería medir otra cosa: el prompt le diría al
    // modelo que hay un turno esperando el sí cuando el caso no lo supone.
    const contexto = armarContexto(caso({ texto: 'que servicios tienen?' }), DATOS);

    expect(contexto.estado.propuesta).toBeNull();
  });

  it('queda en nada cuando no se pudo armar, sin inventarla', () => {
    const contexto = armarContexto(caso({ requiere: 'propuesta' }), { ...DATOS, propuesta: null });

    expect(contexto.estado.propuesta).toBeNull();
  });
});

describe('el resto del contexto', () => {
  it('arranca limpio: sin derivar, sin repreguntas y sin turno ofrecido', () => {
    const contexto = armarContexto(caso({}), DATOS);

    expect(contexto.estado.derivada).toBe(false);
    expect(contexto.estado.derivadaHasta).toBeNull();
    expect(contexto.estado.repreguntas).toBe(0);
    expect(contexto.estado.turnoOfrecido).toBe(false);
  });

  it('no trae ninguna respuesta tocada, para que el atajo no conteste por el modelo', () => {
    // Con un `idRespuesta`, `crearAgenteConAtajos` resuelve sin llamar a la
    // API y el caso mediría el atajo y no el mapeo.
    expect(armarContexto(caso({}), DATOS).idRespuesta).toBeNull();
  });

  it('lleva la barbería y el instante que le pasaron', () => {
    const contexto = armarContexto(caso({}), DATOS);

    expect(contexto.barberia).toEqual(BARBERIA);
    expect(contexto.ahora).toEqual(AHORA);
  });

  it('va sin nombre: el cliente de evaluación no está registrado', () => {
    // Importa para los casos de `registrar_nombre`: con un nombre ya puesto, el
    // modelo podría no volver a guardarlo.
    expect(armarContexto(caso({}), DATOS).cliente.nombre).toBeNull();
  });
});

describe('para qué servicio es la propuesta', () => {
  const SERVICIOS = [
    { id: 'srv-barba', nombre: 'Barba' },
    { id: 'srv-corte', nombre: 'Corte de pelo' },
  ];

  it('sale de la tarjeta que el caso le muestra al cliente', () => {
    const uno = caso({
      requiere: 'propuesta',
      previos: [
        { rol: 'cliente', texto: 'dale' },
        { rol: 'agente', texto: 'Corte de pelo, mañana a las 10:40. Todavía NO te lo reservé.' },
      ],
    });

    expect(servicioDeLaPropuesta([uno], SERVICIOS)).toEqual({
      id: 'srv-corte',
      nombre: 'Corte de pelo',
    });
  });

  it('no mira los casos que no piden propuesta', () => {
    const otro = caso({
      previos: [
        { rol: 'cliente', texto: 'hola' },
        { rol: 'agente', texto: 'Para Barba tengo mañana 10:00.' },
      ],
    });

    expect(servicioDeLaPropuesta([otro], SERVICIOS)).toBeNull();
  });

  it('da nada cuando el servicio de la tarjeta ya no está en la lista', () => {
    // Con un servicio que no está, `textoPropuesta` devuelve `null` y el bloque
    // se cae del prompt sin avisar: mejor no medir esos casos que medir humo.
    const uno = caso({
      requiere: 'propuesta',
      previos: [
        { rol: 'cliente', texto: 'dale' },
        { rol: 'agente', texto: 'Alisado japonés, mañana a las 10:40.' },
      ],
    });

    expect(servicioDeLaPropuesta([uno], SERVICIOS)).toBeNull();
  });

  it('con el conjunto de verdad y los servicios del piloto, encuentra el corte', () => {
    expect(servicioDeLaPropuesta(CASOS, SERVICIOS)?.nombre).toBe('Corte de pelo');
  });
});

describe('el viaje hasta la API', () => {
  it('no pierde ningún mensaje del contexto al convertirlo', () => {
    // `aMensajesDeClaude` recorta desde el primer mensaje del cliente. Este es
    // el test que le faltaba a T50: con un contexto que arranca en el agente,
    // la oferta se caía y el caso medía "las 10" a secas.
    const contexto = armarContexto(
      caso({
        texto: 'la primera',
        previos: [
          { rol: 'cliente', texto: 'queria un corte' },
          { rol: 'agente', texto: 'tengo 10:00, 10:40 y 11:20' },
        ],
      }),
      DATOS,
    );

    expect(aMensajesDeClaude(contexto.mensajes)).toEqual([
      { role: 'user', content: 'queria un corte' },
      { role: 'assistant', content: 'tengo 10:00, 10:40 y 11:20' },
      { role: 'user', content: 'la primera' },
    ]);
  });

  it('ninguno de los 38 casos de verdad llega recortado', () => {
    for (const real of CASOS) {
      const contexto = armarContexto(real, DATOS);
      const esperados = (real.previos?.length ?? 0) + 1;

      expect(contexto.mensajes, `el contexto de "${real.id}"`).toHaveLength(esperados);
      expect(
        aMensajesDeClaude(contexto.mensajes),
        `lo que recibe el modelo en "${real.id}"`,
      ).toHaveLength(esperados);
    }
  });
});
