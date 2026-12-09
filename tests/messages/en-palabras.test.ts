import { describe, expect, it } from 'vitest';
import { diaEnPalabras, duracionTexto, enPesos } from '../../src/messages/en-palabras';

/**
 * Los tres renderizadores, juntos y en un archivo propio (R9 de la 007).
 *
 * **Por qué salieron de `compose.ts`.** Desde RF-4.2 los hechos que viajan al
 * modelo llevan el valor renderizado al lado del número, y el guardia de R16
 * **compara cadenas**: con solo `17000`, un *"$17.000"* correcto nunca
 * coincidiría y el guardia sería inútil o rechazaría todo (DT-4). Para eso el
 * texto y los hechos tienen que escribir el precio **de una sola forma**, o sea
 * con la misma función. `datos-de-la-salida.ts` no podía importarla de
 * `compose.ts` —`compose.ts` lo importa a él, y se cerraría el ciclo que el
 * encabezado de ese archivo ya evitaba a propósito—, así que las tres bajaron a
 * un módulo del que los dos dependen.
 *
 * Función pura las tres: sin base, sin red y sin reloj. `diaEnPalabras` recibe
 * el instante por parámetro, que es lo que la deja decir "hoy" sin leerlo.
 */

const CORDOBA = 'America/Argentina/Cordoba';

/** Un sábado al mediodía, la misma fecha que usa el resto de los tests. */
const SABADO = { ahora: new Date('2026-11-21T15:00:00.000Z'), zonaHoraria: CORDOBA };

describe('enPesos', () => {
  it('pone el signo y el punto de los miles', () => {
    expect(enPesos(17000)).toBe('$17.000');
  });

  it('el precio de cuatro cifras también lleva punto', () => {
    expect(enPesos(8500)).toBe('$8.500');
  });

  it('abajo de mil no inventa separador', () => {
    expect(enPesos(500)).toBe('$500');
  });

  it('el cero se escribe', () => {
    // La penalidad sin cargo pasa por acá: "un cargo de $0" tiene que poder
    // escribirse, aunque el texto normalmente diga que no hay cargo.
    expect(enPesos(0)).toBe('$0');
  });

  it('seis cifras, que es donde el punto podría faltar', () => {
    expect(enPesos(170000)).toBe('$170.000');
  });
});

describe('duracionTexto', () => {
  it('los minutos con su unidad corta', () => {
    expect(duracionTexto(40)).toBe('40 min');
  });

  it('una duración de tres cifras no cambia de forma', () => {
    // 70 y 100 son duraciones reales del piloto (corte + barba, y el combo).
    expect(duracionTexto(70)).toBe('70 min');
    expect(duracionTexto(100)).toBe('100 min');
  });

  /**
   * **La forma es la corta, y es una decisión con consecuencia.** Los cinco
   * lugares de `compose.ts` que escriben una duración en una descripción o en
   * una enumeración dicen *"40 min"*, y la lista de WhatsApp tiene un tope duro
   * de caracteres por descripción. El sexto —el catálogo de un servicio solo,
   * que es la situación `precio` del corpus— dice *"dura 40 minutos"* en medio
   * de una oración, porque ahí "min" se lee mal.
   *
   * O sea que en los textos hay **dos formas** de escribir una duración, y esto
   * fija cuál es la que viaja en los hechos. Lo anota R9 para R16: el guardia
   * tiene que aceptar las dos o va a rechazar un texto correcto. No se unificó
   * acá porque unificar significaba cambiarle el texto a un caso **medido** del
   * corpus, y el test que lo reproduce carácter por carácter se pondría rojo.
   */
  it('es la forma corta, no la de la oración', () => {
    expect(duracionTexto(40)).not.toBe('40 minutos');
  });
});

describe('diaEnPalabras', () => {
  it('el mismo día es "hoy"', () => {
    expect(diaEnPalabras('2026-11-21', SABADO)).toBe('hoy');
  });

  it('el día siguiente es "mañana"', () => {
    expect(diaEnPalabras('2026-11-22', SABADO)).toBe('mañana');
  });

  it('más adelante, el nombre del día con su artículo', () => {
    expect(diaEnPalabras('2026-11-24', SABADO)).toBe('el martes');
  });

  it('a siete días o más, el nombre ya no alcanza y va el número', () => {
    // "el sábado" podría ser dos sábados distintos, así que se dice cuál.
    expect(diaEnPalabras('2026-11-28', SABADO)).toBe('el sábado 28');
  });

  it('una fecha pasada también lleva el número', () => {
    expect(diaEnPalabras('2026-11-19', SABADO)).toBe('el jueves 19');
  });

  it('el día se cuenta en la zona del barbero y no en UTC', () => {
    // 2026-11-22T02:00Z es todavía el 21 en Córdoba (UTC-3). Si se contara en
    // UTC, esto diría "mañana" y el cliente leería el día equivocado.
    const casiMedianoche = { ahora: new Date('2026-11-22T02:00:00.000Z'), zonaHoraria: CORDOBA };

    expect(diaEnPalabras('2026-11-21', casiMedianoche)).toBe('hoy');
  });
});
