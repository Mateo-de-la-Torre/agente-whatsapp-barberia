import { describe, expect, it } from 'vitest';
import {
  diaConNumeroEnPalabras,
  diaEnPalabras,
  duracionTexto,
  enPesos,
  porcentajeTexto,
} from '../../src/messages/en-palabras';
import { textoPolitica } from '../../src/domain/policy';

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

describe('porcentajeTexto', () => {
  it('el número, un espacio y el signo', () => {
    // El espacio no es cosmético: es la forma que ya escriben los cuatro
    // lugares que dicen un porcentaje, y el guardia de R16 compara cadenas.
    expect(porcentajeTexto(50)).toBe('50 %');
  });

  it('el cien, que es el de no presentarse', () => {
    expect(porcentajeTexto(100)).toBe('100 %');
  });

  it('el cero se escribe, aunque el texto normalmente no lo diga', () => {
    // `calcularPenalidad` devuelve `porcentaje: 0` cuando no hay cargo, así que
    // el campo se renderiza igual: el texto es el que decide no nombrarlo.
    expect(porcentajeTexto(0)).toBe('0 %');
  });

  it('sin el espacio no es la misma cadena', () => {
    expect(porcentajeTexto(50)).not.toBe('50%');
  });
});

/**
 * **La otra forma que escribe un porcentaje, y que no pasa por acá.**
 * `textoPolitica` vive en `src/domain/policy.ts` y arma las dos líneas de la
 * política con su propia plantilla. No se la hizo pasar por `porcentajeTexto`
 * porque sería `domain/` importando de `messages/`, que es al revés de como van
 * las capas. Entonces hay dos implementaciones de la misma forma, y esto las
 * ata: si alguna de las dos deriva, cae acá y no en el guardia.
 */
describe('porcentajeTexto y la política, que escriben lo mismo por caminos distintos', () => {
  it('la política escribe el porcentaje con la misma forma', () => {
    const texto = textoPolitica({
      horasCancelacionSinCargo: 4,
      pctPenalidadCancelacion: 50,
      pctPenalidadNoShow: 100,
    });

    expect(texto).toContain(`el ${porcentajeTexto(50)} del servicio`);
  });

  it('y el de no presentarse también, cuando no es el 100', () => {
    const texto = textoPolitica({
      horasCancelacionSinCargo: 4,
      pctPenalidadCancelacion: 50,
      pctPenalidadNoShow: 80,
    });

    expect(texto).toContain(`el ${porcentajeTexto(80)} del servicio`);
  });
});

/**
 * **La segunda forma del dia** (R27, D16).
 *
 * `diaEnPalabras` elige: dice "manana" cuando alcanza y "el sábado 28" cuando
 * el nombre solo ya no ubica. Esta no elige: **siempre** pone el numero. Los
 * hechos llevan las dos, y por eso un borrador que escribe el numero -correcto,
 * sacado del reloj que el prompt le da- queda respaldado sin que el guardia
 * tenga que perdonarle nada.
 */
describe('diaConNumeroEnPalabras (R27)', () => {
  it('hoy tambien lleva su nombre y su numero', () => {
    expect(diaConNumeroEnPalabras('2026-11-21', SABADO)).toBe('el sábado 21');
  });

  it('y manana, que es el caso que R24 midio', () => {
    // Los hechos decian `dia: "manana"` y el borrador escribio "el viernes":
    // correcto, sin respaldo, descartado. Esta es la forma que lo respalda.
    expect(diaConNumeroEnPalabras('2026-11-22', SABADO)).toBe('el domingo 22');
  });

  it('dentro de la semana, donde la forma corta no dice el numero', () => {
    expect(diaEnPalabras('2026-11-24', SABADO)).toBe('el martes');
    expect(diaConNumeroEnPalabras('2026-11-24', SABADO)).toBe('el martes 24');
  });

  it('y cuando la forma corta ya lleva el numero, las dos dicen lo mismo', () => {
    // No es casualidad: las dos salen de la misma linea. Si alguna vez dejan de
    // coincidir, el respaldo tendria dos dias distintos para la misma fecha.
    expect(diaConNumeroEnPalabras('2026-11-28', SABADO)).toBe(diaEnPalabras('2026-11-28', SABADO));
    expect(diaConNumeroEnPalabras('2026-11-19', SABADO)).toBe(diaEnPalabras('2026-11-19', SABADO));
  });

  it('el dia se cuenta en la zona del barbero y no en UTC', () => {
    const casiMedianoche = { ahora: new Date('2026-11-22T02:00:00.000Z'), zonaHoraria: CORDOBA };

    expect(diaConNumeroEnPalabras('2026-11-21', casiMedianoche)).toBe('el sábado 21');
  });

  it('no deja de ser pura: el mismo par de argumentos da el mismo texto', () => {
    expect(diaConNumeroEnPalabras('2026-11-24', SABADO)).toBe(
      diaConNumeroEnPalabras('2026-11-24', SABADO),
    );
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
