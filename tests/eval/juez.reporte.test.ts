import { describe, expect, it } from 'vitest';
import type { UsoDeTokens } from '../../src/eval/correr';
import { contarVeredictos, type RegistroDelJuez } from '../../src/eval/juez';
import {
  acortarMotivo,
  codigoDeSalida,
  elLadoQueSeMide,
  encabezado,
  formatearReporteDelJuez,
  laVara,
  lineaDeProgreso,
} from '../../src/eval/juez.reporte';
import { costoEnDolares, FECHA_DE_LA_LISTA, PRECIOS_POR_MILLON } from '../../src/eval/precios';

/**
 * La salida humana del juez y los tres códigos de salida (R5, spec 007 §7 y
 * DT-9).
 *
 * Dos cosas de este archivo valen la pena:
 *
 * 1. **La fidelidad se informa en casos y nunca en promedio.** Es la misma
 *    regla que la aritmética de R4, pero acá se puede violar sin tocar ni una
 *    cuenta: alcanza con imprimirla como un número más al lado de los otros
 *    dos. Hay un test que lo fija.
 * 2. **Tres códigos y no dos** (DT-9). Un script que no distingue *"la API no
 *    contestó"* de *"el agente inventó un precio"* o bloquea por flakiness o
 *    deja pasar una falla de fidelidad. Los tres se prueban acá, porque en el
 *    `.cli.ts` no los prueba nadie.
 */

function registro(sobre: Partial<RegistroDelJuez> = {}): RegistroDelJuez {
  return {
    caso: 'precio-molde',
    situacion: 'Pregunta el precio.',
    lado: 'molde',
    texto: 'Corte de pelo + barba sale $19.000 y dura 40 minutos.',
    fidelidad: { veredicto: 'ok', sinRespaldo: [] },
    naturalidad: 4,
    concision: 5,
    porque: 'suena a alguien del local',
    veredicto: 'acierto',
    motivo: null,
    modeloQueRedacto: null,
    modeloQueJuzgo: 'claude-sonnet-5-5',
    ...sobre,
  };
}

const SIN_RESPALDO = registro({
  caso: 'atajo-molde',
  fidelidad: { veredicto: 'falla', sinRespaldo: ['$17.000'] },
  veredicto: 'falla',
});

const NO_MEDIDO = registro({
  caso: 'saludo-molde',
  naturalidad: null,
  concision: null,
  porque: null,
  veredicto: 'no_medido',
  motivo: '429 Too Many Requests',
});

const reporte = (
  registros: RegistroDelJuez[],
  contra: Parameters<typeof formatearReporteDelJuez>[1] = null,
) => formatearReporteDelJuez(registros, contra);

const codigo = (
  registros: RegistroDelJuez[],
  contra: Parameters<typeof codigoDeSalida>[1] = null,
) => codigoDeSalida(contarVeredictos(registros), contra);

describe('el encabezado avisa antes de gastar (RNF-5)', () => {
  it('con Claude dice que gasta tokens, y lo dice antes de la corrida', () => {
    const texto = encabezado({
      casos: 5,
      modeloQueRedacto: 'claude-haiku-5-5',
      modeloQueJuzgo: 'claude-sonnet-5-5',
    });

    expect(texto).toMatch(/gasta tokens/);
  });

  it('y nombra los dos modelos, para que no se confunda quién juzga a quién', () => {
    const texto = encabezado({
      casos: 5,
      modeloQueRedacto: 'claude-haiku-5-5',
      modeloQueJuzgo: 'claude-sonnet-5-5',
    });

    expect(texto).toContain('claude-haiku-5-5');
    expect(texto).toContain('claude-sonnet-5-5');
  });

  it('con el maniquí no promete ningún gasto', () => {
    const texto = encabezado({ casos: 5, modeloQueRedacto: null, modeloQueJuzgo: null });

    expect(texto).not.toMatch(/gasta tokens/);
    expect(texto).toMatch(/maniquí/);
  });

  it('dice cuántos casos va a correr', () => {
    expect(encabezado({ casos: 5, modeloQueRedacto: null, modeloQueJuzgo: null })).toContain('5');
  });
});

describe('el progreso, caso por caso mientras corre', () => {
  it('un acierto lleva la marca `ok` y el id del caso', () => {
    const linea = lineaDeProgreso(registro(), 1, 5);

    expect(linea).toContain('1/5');
    expect(linea).toContain('ok');
    expect(linea).toContain('precio-molde');
  });

  it('una falla se ve distinta de un acierto a simple vista', () => {
    expect(lineaDeProgreso(SIN_RESPALDO, 2, 5)).toContain('NO');
  });

  it('una falla de fidelidad dice qué afirmación no tenía respaldo', () => {
    expect(lineaDeProgreso(SIN_RESPALDO, 2, 5)).toContain('$17.000');
  });

  it('un caso no medido no se ve como una falla', () => {
    const linea = lineaDeProgreso(NO_MEDIDO, 3, 5);

    expect(linea).not.toContain('NO');
    expect(linea).toContain('no medido');
  });

  it('y dice por qué no se midió, acortado', () => {
    expect(lineaDeProgreso(NO_MEDIDO, 3, 5)).toContain('429');
  });

  it('el id más largo del corpus no se pega con el detalle', () => {
    // Desde R23 el más largo es el del lado del modelo, y es exactamente el
    // ancho de la columna: el caso que se pegaría sin los dos espacios.
    const largo = registro({ ...NO_MEDIDO, caso: 'hora-que-no-existe-modelo' });

    expect(lineaDeProgreso(largo, 7, 9)).toContain('hora-que-no-existe-modelo  no medido');
  });

  it('un caso sin detalle no deja la línea terminada en espacios', () => {
    const linea = lineaDeProgreso(registro(), 1, 5);

    expect(linea).toBe(linea.trimEnd());
  });
});

describe('acortarMotivo', () => {
  it('de un error de la API con cuerpo entero deja el código', () => {
    const largo = '429 {"type":"error","error":{"type":"rate_limit_error","message":"..."}}';

    expect(acortarMotivo(largo)).toBe('429');
  });

  it('un motivo corto queda tal cual', () => {
    expect(acortarMotivo('el juez no contestó un objeto JSON')).toBe(
      'el juez no contestó un objeto JSON',
    );
  });

  it('nunca devuelve más de una línea: el progreso es una línea por caso', () => {
    expect(acortarMotivo('se cortó\nen la segunda línea')).not.toContain('\n');
  });

  it('un motivo larguísimo sin código se recorta', () => {
    const acortado = acortarMotivo('x'.repeat(200));

    expect(acortado.length).toBeLessThan(200);
  });
});

describe('el reporte: la fidelidad en casos y nunca en promedio (RF-6.2)', () => {
  it('se cuenta sobre lo medido: 3 de 4 y no 4 de 5', () => {
    const texto = reporte([registro(), registro(), registro(), SIN_RESPALDO, NO_MEDIDO]);

    expect(texto).toMatch(/Fidelidad\s+3\/4 ok, 1 falla/);
  });

  it('dice que es una puerta, al lado del número', () => {
    expect(reporte([registro()])).toMatch(/puerta/);
  });

  it('y no aparece como un promedio sobre 5', () => {
    expect(reporte([registro(), SIN_RESPALDO])).not.toMatch(/Fidelidad\s+[\d,]+ de 5/);
  });
});

describe('el reporte: los dos puntajes de opinión', () => {
  it('con un decimal siempre, para que se comparen en columna', () => {
    const texto = reporte([registro({ naturalidad: 3, concision: 3 })]);

    expect(texto).toMatch(/Naturalidad\s+3,0 de 5/);
    expect(texto).toMatch(/Concision\s+3,0 de 5/);
  });

  it('sin ningún puntaje dice que no se midió, y no inventa un cero', () => {
    const texto = reporte([NO_MEDIDO]);

    expect(texto).toMatch(/Naturalidad\s+sin medir/);
    expect(texto).not.toMatch(/0,0 de 5/);
  });

  it('con línea base muestra el puntaje del molde al lado', () => {
    const texto = reporte([registro({ lado: 'modelo', naturalidad: 4, concision: 5 })], {
      conPuntaje: 5,
      naturalidad: 2.3,
      concision: 4.8,
    });

    expect(texto).toMatch(/Naturalidad\s+4,0 de 5\s+\(molde: 2,3\)/);
  });

  it('sin línea base no inventa el paréntesis', () => {
    expect(reporte([registro()])).not.toContain('(molde:');
  });
});

describe('el reporte: lo que no se midió va aparte', () => {
  it('con su motivo agrupado y acortado', () => {
    const texto = reporte([registro(), NO_MEDIDO, NO_MEDIDO]);

    expect(texto).toMatch(/No medidos\s+2/);
    expect(texto).toContain('2 x 429');
  });

  it('cuando se midió todo, la sección no está', () => {
    expect(reporte([registro()])).not.toContain('No medidos');
  });

  it('los no medidos no cuentan como fallas del agente', () => {
    const texto = reporte([registro(), NO_MEDIDO]);

    expect(texto).toMatch(/Fidelidad\s+1\/1 ok, 0 fallas/);
  });
});

describe('el reporte: los casos fallados, que es para lo que se lee', () => {
  it('lista el caso con su lado y lo que no tenía respaldo', () => {
    const texto = reporte([registro(), SIN_RESPALDO]);

    expect(texto).toContain('atajo-molde');
    expect(texto).toContain('$17.000');
  });

  it('de una falla de puntaje muestra los dos números y el porqué', () => {
    const texto = reporte([
      registro({ naturalidad: 2, concision: 5, porque: 'suena a formulario', veredicto: 'falla' }),
    ]);

    expect(texto).toContain('suena a formulario');
    expect(texto).toMatch(/naturalidad 2/);
  });

  it('sin fallas no hay sección de fallas', () => {
    expect(reporte([registro()])).not.toMatch(/que fallaron/);
  });
});

describe('los tres códigos de salida (DT-9)', () => {
  it('0 cuando corrió y pasó', () => {
    expect(codigo([registro(), registro()])).toBe(0);
  });

  it('1 con una sola falla de fidelidad, aunque todo lo demás esté bien', () => {
    expect(codigo([registro(), registro(), SIN_RESPALDO])).toBe(1);
  });

  it('2 sin corpus: un corpus vacío no es una corrida que pasó', () => {
    expect(codigo([])).toBe(2);
  });

  it('2 cuando no se pudo medir ni un caso', () => {
    expect(codigo([NO_MEDIDO, NO_MEDIDO])).toBe(2);
  });

  it('0 con algunos no medidos, si lo que se midió pasó', () => {
    expect(codigo([registro(), NO_MEDIDO])).toBe(0);
  });

  it('1 cuando el tono bajó de la línea base', () => {
    const contra = { conPuntaje: 5, naturalidad: 4.5, concision: 5 };

    expect(codigo([registro({ naturalidad: 4, concision: 5 })], contra)).toBe(1);
  });

  it('0 cuando empató con la línea base', () => {
    const contra = { conPuntaje: 5, naturalidad: 4, concision: 5 };

    expect(codigo([registro({ naturalidad: 4, concision: 5 })], contra)).toBe(0);
  });

  it('0 cuando la superó', () => {
    const contra = { conPuntaje: 5, naturalidad: 2.3, concision: 4.8 };

    expect(codigo([registro({ naturalidad: 5, concision: 5 })], contra)).toBe(0);
  });

  it('la concisión sola también alcanza para bajar', () => {
    const contra = { conPuntaje: 5, naturalidad: 4, concision: 5 };

    expect(codigo([registro({ naturalidad: 4, concision: 4 })], contra)).toBe(1);
  });

  it('una falla de fidelidad manda sobre la comparación: 1 aunque el tono haya subido', () => {
    const contra = { conPuntaje: 5, naturalidad: 1, concision: 1 };

    expect(codigo([SIN_RESPALDO], contra)).toBe(1);
  });

  it('2 cuando hay línea base pero la corrida no dejó ni un puntaje con que comparar', () => {
    const sinPuntaje = registro({
      naturalidad: null,
      concision: null,
      veredicto: 'falla',
      porque: null,
    });
    const contra = { conPuntaje: 5, naturalidad: 4, concision: 5 };

    expect(codigo([sinPuntaje], contra)).toBe(2);
  });

  it('un código que no sea 0, 1 o 2 no existe', () => {
    expect([0, 1, 2]).toContain(codigo([registro()]));
  });
});

/**
 * El costo de la corrida (R6, spec 007 RNF-6 y D12).
 *
 * Lo que de verdad protege esta parte es que el número **no se invente**: un
 * modelo cuyo precio no está en la tabla no se cobra a ojo, y el reporte lo
 * dice. El costo de esta spec es lo que decide si el juez se puede correr en
 * cada tarea o una sola vez por spec (D12), así que un peso de más o de menos
 * no es cosmético: cambia una decisión.
 */

const SIN_GASTO: UsoDeTokens = { entrada: 0, salida: 0, cacheEscrito: 0, cacheLeido: 0 };

const GASTO: UsoDeTokens = { ...SIN_GASTO, entrada: 2_151, salida: 1_000 };

describe('costoEnDolares', () => {
  it('cobra la entrada y la salida a su precio, que no es el mismo', () => {
    // 2.151 / 1e6 * 2 + 1.000 / 1e6 * 10 = 0,004302 + 0,01
    expect(costoEnDolares(GASTO, 'claude-sonnet-5-5')).toBeCloseTo(0.014302, 6);
  });

  it('un modelo más barato sale más barato, con la misma cuenta', () => {
    expect(costoEnDolares(GASTO, 'claude-haiku-5-5')).toBeCloseTo(0.0007151, 7);
  });

  it('el maniquí no cuesta nada, y eso es un cero y no un desconocido', () => {
    expect(costoEnDolares(SIN_GASTO, null)).toBe(0);
  });

  it('un modelo sin precio en la tabla devuelve `null`: no se cobra a ojo', () => {
    expect(costoEnDolares(GASTO, 'claude-el-que-venga-en-2027')).toBeNull();
  });

  it('cero tokens con un modelo de verdad es cero y no `null`', () => {
    expect(costoEnDolares(SIN_GASTO, 'claude-sonnet-5-5')).toBe(0);
  });

  it('los precios de la tabla son los dos que se verificaron, y están fechados', () => {
    expect(Object.keys(PRECIOS_POR_MILLON).sort()).toEqual([
      'claude-haiku-5-5',
      'claude-sonnet-5-5',
    ]);
    expect(PRECIOS_POR_MILLON['claude-sonnet-5-5']).toEqual({ entrada: 2, salida: 10 });
  });
});

describe('el reporte: el costo de la corrida', () => {
  const conGasto = (tokens: UsoDeTokens, modelo: string | null) =>
    formatearReporteDelJuez([registro()], null, [{ rol: 'juez', modelo, tokens }]);

  it('con un juez de verdad dice cuánto salió', () => {
    expect(conGasto(GASTO, 'claude-sonnet-5-5')).toMatch(/Costo\s+US\$ 0,0143/);
  });

  it('y con cuántos tokens, porque es lo que se puede volver a calcular', () => {
    const texto = conGasto(GASTO, 'claude-sonnet-5-5');

    expect(texto).toContain('2.151 de entrada');
    expect(texto).toContain('1.000 de salida');
  });

  it('nombra el modelo y la fecha de la lista de precios', () => {
    const texto = conGasto(GASTO, 'claude-sonnet-5-5');

    expect(texto).toContain('claude-sonnet-5-5');
    expect(texto).toContain(FECHA_DE_LA_LISTA);
  });

  it('con el maniquí no hay sección de costo: no hubo gasto', () => {
    expect(conGasto(SIN_GASTO, null)).not.toContain('Costo');
  });

  it('sin el dato del gasto tampoco: el reporte de R5 sigue saliendo igual', () => {
    expect(formatearReporteDelJuez([registro()], null)).not.toContain('Costo');
  });

  it('un modelo sin precio muestra los tokens y dice que no sabe cuánto costó', () => {
    const texto = conGasto(GASTO, 'claude-el-que-venga-en-2027');

    expect(texto).toContain('2.151 de entrada');
    expect(texto).toMatch(/sin precio conocido/);
    expect(texto).not.toContain('US$ 0,0000');
  });

  it('si aparecieran tokens de caché lo avisa, porque se cobran distinto', () => {
    const conCache: UsoDeTokens = { ...GASTO, cacheLeido: 900 };

    expect(conGasto(conCache, 'claude-sonnet-5-5')).toMatch(/caché/);
  });

  it('sin caché no mete el renglón del caché', () => {
    expect(conGasto(GASTO, 'claude-sonnet-5-5')).not.toMatch(/caché/);
  });

  // R24, la deuda que R23 dejó anotada. Desde que la corrida redacta con un
  // modelo y juzga con otro (R23), un solo precio para todo el gasto está mal
  // en los dos sentidos: con haiku redactando sobreestima, con opus
  // subestima. Y es un número con el que se decide algo (D12).
  it('con dos modelos cobra cada uno a su precio', () => {
    const texto = formatearReporteDelJuez([registro()], null, [
      { rol: 'redacción', modelo: 'claude-haiku-5-5', tokens: GASTO },
      { rol: 'juez', modelo: 'claude-sonnet-5-5', tokens: GASTO },
    ]);

    expect(texto).toContain('redacción');
    expect(texto).toContain('claude-haiku-5-5');
    expect(texto).toContain('claude-sonnet-5-5');
    // 0,0007151 de haiku más 0,014302 de sonnet.
    expect(texto).toMatch(/US\$ 0,0150/);
    // Y lo que **no** puede decir: los mismos tokens cobrados dos veces al
    // precio del juez, que es lo que imprimió la corrida de R23.
    expect(texto).not.toContain('0,0286');
  });

  it('y si a uno de los dos le falta el precio, no inventa un total', () => {
    const texto = formatearReporteDelJuez([registro()], null, [
      { rol: 'redacción', modelo: 'claude-el-que-venga-en-2027', tokens: GASTO },
      { rol: 'juez', modelo: 'claude-sonnet-5-5', tokens: GASTO },
    ]);

    expect(texto).toMatch(/sin precio conocido/);
    // El gasto conocido se sigue viendo: lo que falta es el total.
    expect(texto).toContain('0,0143');
    expect(texto).not.toMatch(/en total/);
  });

  it('cada modelo con su rol, para saber qué parte de la plata se fue en qué', () => {
    // Es la mitad útil del reparto: si el juez cuesta diez veces la redacción,
    // lo que conviene bajar no es el prompt que se está midiendo.
    const texto = formatearReporteDelJuez([registro()], null, [
      { rol: 'redacción', modelo: 'claude-haiku-5-5', tokens: GASTO },
      { rol: 'juez', modelo: 'claude-sonnet-5-5', tokens: GASTO },
    ]);

    expect(texto).toMatch(/redacción[^\n]*0,0007/);
    expect(texto).toMatch(/juez[^\n]*0,0143/);
  });
});

describe('el reporte: el puntaje por situación, que es lo que es la línea base', () => {
  it('lista cada caso con sus dos puntajes', () => {
    const texto = formatearReporteDelJuez(
      [
        registro({ caso: 'saludo-molde', naturalidad: 2, concision: 4 }),
        registro({ caso: 'atajo-molde', naturalidad: 3, concision: 5 }),
      ],
      null,
    );

    expect(texto).toMatch(/saludo-molde\s+naturalidad 2 · concision 4/);
    expect(texto).toMatch(/atajo-molde\s+naturalidad 3 · concision 5/);
  });

  it('un caso que no se midió lo dice en vez de poner un cero', () => {
    const texto = formatearReporteDelJuez([NO_MEDIDO], null);

    expect(texto).toMatch(/saludo-molde\s+sin medir/);
  });

  it('con el corpus vacío la sección no está', () => {
    expect(formatearReporteDelJuez([], null)).not.toContain('Por situación');
  });
});

/**
 * Qué lado se compara contra la línea base (R23).
 *
 * La línea base de R6 son **moldes**, y lo que R23 cambia es **lo que el
 * cliente leería**: el lado del modelo. Comparar el promedio de los dos lados
 * juntos contra esa línea base sería mezclar lo que no cambió con lo que sí, y
 * el ruido taparía el resultado en los dos sentidos —una redacción peor
 * quedaría disimulada por los moldes, y una mejor se vería más chica—.
 *
 * Una corrida **sin** redacción sigue comparándose como en R6: es la que arma
 * la línea base, y ahí el lado del modelo no existe.
 */
describe('qué lado se mide (R23)', () => {
  const delMolde = (naturalidad: number, concision: number): RegistroDelJuez =>
    registro({ caso: 'precio-molde', lado: 'molde', naturalidad, concision });

  const delModelo = (naturalidad: number, concision: number): RegistroDelJuez =>
    registro({
      caso: 'precio-modelo',
      lado: 'modelo',
      naturalidad,
      concision,
      modeloQueRedacto: 'claude-opus-5-5',
    });

  it('con los dos lados se mide el del modelo', () => {
    const conteo = contarVeredictos([delMolde(3, 4), delModelo(5, 5)]);

    expect(elLadoQueSeMide(conteo).naturalidad).toBe(5);
  });

  it('sin lado del modelo se mide el promedio de siempre', () => {
    const conteo = contarVeredictos([delMolde(3, 4), delMolde(4, 4)]);

    expect(elLadoQueSeMide(conteo).naturalidad).toBe(3.5);
  });

  it('un lado del modelo sin puntajes no cuenta como lado', () => {
    // Cuatro borradores que no llegaron son cuatro `no_medido` sin puntaje: ahí
    // no hay nada que comparar y la corrida vuelve a su promedio.
    const conteo = contarVeredictos([
      delMolde(4, 4),
      { ...NO_MEDIDO, caso: 'precio-modelo', lado: 'modelo' },
    ]);

    expect(elLadoQueSeMide(conteo).naturalidad).toBe(4);
  });

  it('el código mira el modelo y no el promedio: una redacción peor no se disimula', () => {
    // El caso que justifica todo esto. La línea base de R6 es 3,6 · 4,4; los
    // moldes de esta corrida salen igual y el borrador sale **peor**. El
    // promedio de los dos lados (3,8) pasaría por arriba de 3,6 y el código
    // daría 0: *"mejoró"*, con el cliente leyendo algo peor.
    const corrida = [delMolde(4, 5), delModelo(3, 4)];
    const lineaBase = { conPuntaje: 5, naturalidad: 3.6, concision: 4.4 };

    expect(contarVeredictos(corrida).puntajes.naturalidad).toBe(3.5);
    expect(codigo(corrida, lineaBase)).toBe(1);
  });

  it('y da 0 cuando el borrador sube de verdad', () => {
    const corrida = [delMolde(3, 4), delModelo(5, 5)];

    expect(codigo(corrida, { conPuntaje: 5, naturalidad: 3.6, concision: 4.4 })).toBe(0);
  });

  it('la fidelidad sigue mandando sobre la comparación', () => {
    const corrida = [
      delMolde(5, 5),
      registro({
        caso: 'precio-modelo',
        lado: 'modelo',
        naturalidad: 5,
        concision: 5,
        fidelidad: { veredicto: 'falla', sinRespaldo: ['$25.000'] },
        veredicto: 'falla',
      }),
    ];

    expect(codigo(corrida, { conPuntaje: 5, naturalidad: 3.6, concision: 4.4 })).toBe(1);
  });
});

describe('el reporte con los dos lados (R23)', () => {
  it('muestra el molde de la misma corrida como control', () => {
    // Sin el control no se puede distinguir *"el prompt mejoró"* de *"el juez
    // hoy está generoso"*: los moldes son los mismos de R6, así que su puntaje
    // en esta corrida dice cuánto se mueve el instrumento.
    const texto = reporte(
      [
        registro({ caso: 'precio-molde', lado: 'molde', naturalidad: 3, concision: 4 }),
        registro({
          caso: 'precio-modelo',
          lado: 'modelo',
          naturalidad: 5,
          concision: 5,
          modeloQueRedacto: 'claude-opus-5-5',
        }),
      ],
      { conPuntaje: 5, naturalidad: 3.6, concision: 4.4 },
    );

    expect(texto).toMatch(/Control/);
    expect(texto).toContain('3,0');
    expect(texto).toContain('5,0');
  });

  it('y sin lado del modelo no inventa el renglón', () => {
    const texto = reporte([registro({ naturalidad: 4, concision: 4 })], null);

    expect(texto).not.toMatch(/Control/);
  });
});

/**
 * **La vara de la puerta** (R26, D15): el lado del modelo se compara contra los
 * moldes de **su propia corrida** y no contra el archivo de R6.
 *
 * El motivo es una medición, no una preferencia: los mismos cuatro moldes que
 * en R6 sacaron naturalidad 4,0 sacaron **3,2, 3,2 y 3,4** en tres corridas del
 * mismo dia de R23. Con esa deriva, comparar contra el archivo mide el humor
 * del juez tanto como el prompt.
 *
 * Los dos tests que importan son los dos primeros: son el mismo par de numeros
 * dando **codigos distintos** segun contra que se los compare. Si alguien
 * vuelve la puerta al archivo, uno de los dos se pone rojo.
 */
describe('la vara de la puerta: el control de la corrida (R26, D15)', () => {
  const ARCHIVO = { conPuntaje: 4, naturalidad: 4, concision: 5 };

  const delMolde = (naturalidad: number, concision: number): RegistroDelJuez =>
    registro({ caso: 'precio-molde', lado: 'molde', naturalidad, concision });

  const delModelo = (naturalidad: number, concision: number): RegistroDelJuez =>
    registro({
      caso: 'precio-modelo',
      lado: 'modelo',
      naturalidad,
      concision,
      modeloQueRedacto: 'claude-haiku-5-5',
    });

  it('da 0 cuando el modelo le gana a su control, aunque pierda contra el archivo', () => {
    // Concision 4 contra el 5 del archivo: con la vara vieja esto era un 1, y
    // ese 1 no decia nada del prompt. Contra el control de la corrida -4- empata
    // y en naturalidad gana, asi que la corrida pasa.
    expect(codigo([delMolde(3, 4), delModelo(4, 4)], ARCHIVO)).toBe(0);
  });

  it('y da 1 cuando pierde contra su control, aunque le gane al archivo', () => {
    // El complemento exacto del anterior: 4 y 5 le ganan al archivo de 4 y 5
    // -empata-, pero el juez de hoy puntuo el molde con un 5 de naturalidad, y
    // el borrador saco 4. Contra lo que se midio hoy, bajo.
    expect(codigo([delMolde(5, 4), delModelo(4, 5)], ARCHIVO)).toBe(1);
  });

  it('la concision sola contra el control tambien alcanza para reprobar', () => {
    expect(codigo([delMolde(3, 5), delModelo(4, 4)], ARCHIVO)).toBe(1);
  });

  it('empatarle al control pasa: la puerta es no bajar, no mejorar', () => {
    expect(codigo([delMolde(4, 4), delModelo(4, 4)], ARCHIVO)).toBe(0);
  });

  it('una corrida sin lado del modelo se sigue comparando contra el archivo', () => {
    // Es la corrida que **arma** la linea base: ahi los moldes son lo medido y
    // no hay control contra el que compararlos. Sin esta rama, una corrida de
    // --linea-base se compararia contra si misma y pasaria siempre.
    expect(codigo([delMolde(3, 4), delMolde(3, 4)], ARCHIVO)).toBe(1);
    expect(codigo([delMolde(4, 5), delMolde(4, 5)], ARCHIVO)).toBe(0);
  });

  it('un control sin puntaje cae al archivo y no deja pasar nada gratis', () => {
    // Los moldes no se midieron -429, por ejemplo-: el control no existe, y
    // tomarlo como un cero haria pasar cualquier cosa.
    expect(codigo([NO_MEDIDO, delModelo(4, 4)], ARCHIVO)).toBe(1);
  });

  it('la fidelidad sigue mandando sobre la vara', () => {
    const conFalla = registro({
      caso: 'atajo-modelo',
      lado: 'modelo',
      fidelidad: { veredicto: 'falla', sinRespaldo: ['$17.000'] },
      veredicto: 'falla',
    });

    expect(codigo([delMolde(1, 1), delModelo(5, 5), conFalla], ARCHIVO)).toBe(1);
  });

  it('sin --comparar sigue dando 0: el tono no es puerta si no se pidio', () => {
    // La vara cambio; cuando la puerta se aplica, no. Una corrida sin archivo
    // mide y no reprueba, que es lo que documenta el comando.
    expect(codigo([delMolde(5, 5), delModelo(1, 1)])).toBe(0);
  });

  it('laVara dice cual se uso, y es lo que el reporte imprime', () => {
    expect(laVara(contarVeredictos([delMolde(3, 4), delModelo(4, 4)]))).toBe('control');
    expect(laVara(contarVeredictos([delMolde(3, 4), delMolde(4, 4)]))).toBe('archivo');
    expect(laVara(contarVeredictos([NO_MEDIDO, delModelo(4, 4)]))).toBe('archivo');
  });

  it('el reporte marca cual fue la vara, para que el (-0,5) del archivo no se lea como un bug', () => {
    const texto = reporte([delMolde(3, 4), delModelo(4, 4)], ARCHIVO);

    expect(texto).toMatch(/Control.*la vara/u);
  });

  it('y la linea base guardada sigue impresa: es lo que detecta que un molde cambio', () => {
    // D15 le saca la puerta al archivo y **no** lo borra. El renglon del
    // control dice como salio el instrumento hoy; el del archivo, contra que
    // salia antes. Los dos se leen juntos o ninguno de los dos dice nada.
    const texto = reporte([delMolde(3, 4), delModelo(4, 4)], ARCHIVO);

    expect(texto).toContain('4,0');
    expect(texto).toMatch(/Naturalidad/u);
    expect(texto).toMatch(/Control\s+los moldes de esta corrida/u);
  });
});
