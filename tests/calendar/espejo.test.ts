import { describe, expect, it, vi } from 'vitest';
import {
  type TurnoDelEspejo,
  COLORES_DE_EVENTO,
  SEPARADOR_DEL_TITULO,
  cuerpoDelEvento,
  tituloDelEvento,
} from '../../src/calendar/espejo';
import {
  CLAVE_DE_LA_MARCA_PROPIA,
  LARGO_MAXIMO_DE_CLAVE,
  esPropio,
} from '../../src/calendar/evento';

const INICIO = new Date('2026-12-05T16:00:00.000Z');

// Cincuenta minutos a propósito: el fin real del servicio no es inicio + 40, así
// que un `end` calculado con los bloques de la agenda se nota.
const FIN = new Date('2026-12-05T16:50:00.000Z');

const TURNO_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TELEFONO = '+5493515551234';

function turno(cambios: Partial<TurnoDelEspejo> = {}): TurnoDelEspejo {
  return {
    id: TURNO_ID,
    inicio: INICIO,
    fin: FIN,
    nombreTercero: null,
    cliente: { nombre: 'Mateo', telefono: TELEFONO },
    servicio: { nombre: 'Corte de pelo', colorId: null },
    ...cambios,
  };
}

describe('tituloDelEvento — lo que Fresha no escribe', () => {
  it('lleva el servicio y el nombre del cliente (RF-2.1, RF-2.2)', () => {
    expect(tituloDelEvento(turno())).toBe('Corte de pelo — Mateo');
  });

  it('con el servicio solo cuando el cliente todavía no dio el nombre', () => {
    expect(tituloDelEvento(turno({ cliente: { nombre: null, telefono: TELEFONO } }))).toBe(
      'Corte de pelo',
    );
  });

  it('un nombre vacío o de espacios vale lo mismo que no haberlo dado', () => {
    for (const nombre of ['', '   ']) {
      const titulo = tituloDelEvento(turno({ cliente: { nombre, telefono: TELEFONO } }));

      expect(titulo).toBe('Corte de pelo');
      expect(titulo).not.toContain(SEPARADOR_DEL_TITULO);
    }
  });

  it('cuando el turno es para un tercero, el título nombra al que se sienta', () => {
    expect(tituloDelEvento(turno({ nombreTercero: 'Juan' }))).toBe('Corte de pelo — Juan');
  });

  it('el tercero sale igual aunque el titular todavía no haya dado su nombre', () => {
    const titulo = tituloDelEvento(
      turno({ nombreTercero: 'Juan', cliente: { nombre: null, telefono: TELEFONO } }),
    );

    expect(titulo).toBe('Corte de pelo — Juan');
  });

  it('un tercero en blanco no tapa el nombre del titular', () => {
    expect(tituloDelEvento(turno({ nombreTercero: '   ' }))).toBe('Corte de pelo — Mateo');
  });

  it('los nombres se recortan de espacios al borde', () => {
    const titulo = tituloDelEvento(turno({ nombreTercero: '  Juan  ' }));

    expect(titulo).toBe('Corte de pelo — Juan');
  });

  it('el nombre del servicio entra entero, sin recortar', () => {
    const largo = 'Perfilado y arreglo de barba';

    expect(largo.length).toBeGreaterThan(24);
    expect(tituloDelEvento(turno({ servicio: { nombre: largo, colorId: null } }))).toBe(
      'Perfilado y arreglo de barba — Mateo',
    );
  });
});

describe('cuerpoDelEvento — el turno traducido a evento', () => {
  it('la descripción lleva el teléfono del cliente (RF-2.2)', () => {
    expect(cuerpoDelEvento(turno()).description).toContain(TELEFONO);
  });

  it('con un tercero, la descripción dice quién reservó', () => {
    const cuerpo = cuerpoDelEvento(turno({ nombreTercero: 'Juan' }));

    expect(cuerpo.description).toContain('Reservó: Mateo');
    expect(cuerpo.description).toContain(TELEFONO);
  });

  it('sin tercero no hay renglón de quién reservó: el título ya lo dice', () => {
    expect(cuerpoDelEvento(turno()).description).not.toContain('Reservó');
  });

  it('con tercero y sin nombre del titular tampoco, porque el teléfono ya está', () => {
    const cuerpo = cuerpoDelEvento(
      turno({ nombreTercero: 'Juan', cliente: { nombre: null, telefono: TELEFONO } }),
    );

    expect(cuerpo.description).toBe(`Tel: ${TELEFONO}`);
  });

  it('start y end son el inicio y el fin real del servicio (RF-2.1)', () => {
    const cuerpo = cuerpoDelEvento(turno());

    expect(cuerpo.start?.dateTime).toBe(INICIO.toISOString());
    expect(cuerpo.end?.dateTime).toBe(FIN.toISOString());
    // El fin real y no inicio + bloques × 40, que es el otro número que anda dando
    // vueltas y el que le diría al barbero que la silla se libera diez minutos antes.
    expect(cuerpo.end?.dateTime).not.toBe(new Date(INICIO.getTime() + 40 * 60_000).toISOString());
  });

  it('la marca propia lleva el id del turno, y la lectura la reconoce (RF-2.5, RF-3.4)', () => {
    const cuerpo = cuerpoDelEvento(turno());

    expect(cuerpo.extendedProperties?.private?.[CLAVE_DE_LA_MARCA_PROPIA]).toBe(TURNO_ID);
    expect(esPropio(cuerpo)).toBe(true);
  });

  it('la clave de la marca mide menos de 44 caracteres, que es el tope silencioso', () => {
    const claves = Object.keys(cuerpoDelEvento(turno()).extendedProperties?.private ?? {});

    expect(claves).toHaveLength(1);
    for (const clave of claves) {
      expect(clave.length).toBeLessThan(44);
      expect(clave.length).toBeLessThanOrEqual(LARGO_MAXIMO_DE_CLAVE);
    }
  });

  it('el valor de la marca queda bien abajo del tope de 1024', () => {
    const valor = cuerpoDelEvento(turno()).extendedProperties?.private?.[CLAVE_DE_LA_MARCA_PROPIA];

    expect(valor).toHaveLength(36);
    expect((valor ?? '').length).toBeLessThan(1024);
  });

  it('no hay attendees ni sendUpdates (RF-2.7)', () => {
    const cuerpo = cuerpoDelEvento(turno());

    expect('attendees' in cuerpo).toBe(false);
    expect('sendUpdates' in cuerpo).toBe(false);
    expect(Object.keys(cuerpo)).not.toContain('attendees');
    expect(Object.keys(cuerpo)).not.toContain('sendUpdates');
  });

  it('no manda los campos cuyo valor por omisión ya es el que queremos', () => {
    const cuerpo = cuerpoDelEvento(turno());

    expect('transparency' in cuerpo).toBe(false);
    expect('status' in cuerpo).toBe(false);
    expect('timeZone' in (cuerpo.start ?? {})).toBe(false);
    expect('timeZone' in (cuerpo.end ?? {})).toBe(false);
  });

  it('es pura: dos llamadas dan lo mismo y el turno recibido no se toca', () => {
    const original = turno({ nombreTercero: 'Juan' });
    const copia = structuredClone(original);

    expect(cuerpoDelEvento(original)).toEqual(cuerpoDelEvento(original));
    expect(original).toEqual(copia);
  });
});

describe('el color por servicio (RF-2.8)', () => {
  const conColor = (colorId: string | null) =>
    cuerpoDelEvento(turno({ servicio: { nombre: 'Corte de pelo', colorId } }));

  it('el color del servicio va en el cuerpo', () => {
    expect(conColor('4').colorId).toBe('4');
  });

  it('sin color el campo no existe, en vez de ir en null', () => {
    // Un `colorId: null` explícito es otra cosa que un campo ausente, y lo que
    // queremos es que el evento salga con el color por omisión del calendario,
    // que es exactamente lo que pasa hoy.
    const cuerpo = conColor(null);

    expect('colorId' in cuerpo).toBe(false);
    expect(Object.keys(cuerpo)).not.toContain('colorId');
  });

  it('una cadena vacía o de espacios vale lo mismo que no tener color', () => {
    const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect('colorId' in conColor('')).toBe(false);
    expect('colorId' in conColor('   ')).toBe(false);
    // Y no avisa: vacío no es un valor mal cargado, es la ausencia.
    expect(avisos).not.toHaveBeenCalled();
    avisos.mockRestore();
  });

  it('los espacios al borde no cuentan: el color sigue valiendo', () => {
    expect(conColor(' 7 ').colorId).toBe('7');
  });

  it('los once colores de la paleta valen todos', () => {
    expect(COLORES_DE_EVENTO).toHaveLength(11);

    for (const color of COLORES_DE_EVENTO) {
      expect(conColor(color).colorId).toBe(color);
    }
  });

  it('un color que Google no acepta se descarta, y el evento se escribe igual', () => {
    // Si fuera, el `insert` devolvería 400, el job fallaría tres veces y **ese
    // turno se quedaría sin evento**: un color mal cargado no puede costar el
    // evento, que es lo que el barbero necesita ver.
    const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const cuerpo = conColor('99');

    expect('colorId' in cuerpo).toBe(false);
    expect(cuerpo.summary).toBe('Corte de pelo — Mateo');
    expect(avisos).toHaveBeenCalledTimes(1);
    avisos.mockRestore();
  });

  it('el aviso dice qué servicio y qué valor, para poder arreglar la fila', () => {
    const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {});

    conColor('rojo');

    const linea = String(avisos.mock.calls[0]?.[0]);
    expect(linea).toContain('Corte de pelo');
    expect(linea).toContain('rojo');
    avisos.mockRestore();
  });

  it('los bordes de la paleta: el 0 y el 12 no existen', () => {
    const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect('colorId' in conColor('0')).toBe(false);
    expect('colorId' in conColor('12')).toBe(false);
    expect(avisos).toHaveBeenCalledTimes(2);
    avisos.mockRestore();
  });

  it('el color no cambia el título ni la descripción', () => {
    // Importa porque C18 reescribe **solo** esos dos campos: si el color se
    // colara ahí, un cambio de nombre repintaría eventos sin que nadie lo pida.
    const conUno = conColor('4');
    const sinNinguno = conColor(null);

    expect(conUno.summary).toBe(sinNinguno.summary);
    expect(conUno.description).toBe(sinNinguno.description);
  });
});
