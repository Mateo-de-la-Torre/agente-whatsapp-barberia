import { describe, expect, it } from 'vitest';
import {
  esNombreDeHerramienta,
  HERRAMIENTAS,
  NOMBRES_DE_HERRAMIENTAS,
} from '../../src/agent/tools';
import {
  CASOS,
  MINIMO_DE_CASOS,
  MINIMO_DE_CLIENTE_MAYOR,
  NINGUNA_FUNCION,
} from '../../src/eval/casos';

/**
 * El conjunto de evaluación de RF-6.7 (T50).
 *
 * Esto **no mide al modelo**: medirlo cuesta plata y es T51. Lo que se prueba
 * acá es el conjunto en sí, y es la única parte de T50 que puede estar roja o
 * verde por sí misma. Existe por una razón concreta: el día que alguien agregue
 * o saque un caso, el piso del *Hecho cuando* —30 casos, 10 de cliente mayor,
 * las cuatro acciones más la derivación— tiene que romperse acá y no aparecer
 * como un porcentaje raro cuando T51 esté gastando tokens.
 *
 * Los números van con el literal **y** con la constante: comparar la constante
 * contra sí misma pasa con cualquier valor, incluido el 1.
 */

/**
 * Los fragmentos que el builder recogió de conversaciones reales (nota de T50).
 *
 * Están escritos como literales a propósito: son el material que justifica los
 * 10 casos de cliente mayor de RF-6.7, y si alguno desaparece del conjunto, el
 * conjunto dejó de medir lo que se juntó para medir.
 */
const MATERIAL_REAL = [
  'el finde',
  '20 lucas',
  'toda la peluca',
  'el sabado tipo 5',
  'el lope',
  'tocarme un poco la barba',
  'fijate para el martes de la q viene',
  'no te podes fijar',
];

/** Una tira larga de dígitos en un texto es un teléfono, y este archivo se commitea. */
const TIRA_DE_DIGITOS = /\d{8,}/;

const textos = CASOS.map((caso) => caso.texto);
const esperadasDe = (caso: (typeof CASOS)[number]) => caso.esperadas as readonly string[];
const todasLasEsperadas = CASOS.flatMap((caso) => esperadasDe(caso));

describe('el piso del Hecho cuando', () => {
  it('son 30 casos o más', () => {
    expect(MINIMO_DE_CASOS).toBe(30);
    expect(CASOS.length).toBeGreaterThanOrEqual(30);
  });

  it('10 o más están escritos como los escribiría un cliente mayor', () => {
    const mayores = CASOS.filter((caso) => caso.clienteMayor === true);

    expect(MINIMO_DE_CLIENTE_MAYOR).toBe(10);
    expect(mayores.length).toBeGreaterThanOrEqual(10);
  });

  it('las cuatro acciones y la derivación están cubiertas', () => {
    // Con los nombres literales: el *Hecho cuando* nombra estas cinco cosas, y
    // sacar una del conjunto tiene que romper acá.
    for (const accion of [
      'buscar_disponibilidad',
      'preparar_turno',
      'confirmar_turno',
      'consultar_turno',
      'cancelar_turno',
      'derivar_a_humano',
    ]) {
      expect(todasLasEsperadas).toContain(accion);
    }
  });

  it('ninguna de las ocho herramientas queda sin un caso', () => {
    expect(NOMBRES_DE_HERRAMIENTAS).toHaveLength(8);

    for (const nombre of NOMBRES_DE_HERRAMIENTAS) {
      expect(todasLasEsperadas).toContain(nombre);
    }
  });

  it('hay casos donde lo correcto es no llamar ninguna función', () => {
    // El prompt lo pide en tres situaciones (`systemPrompt.ts`): el servicio que
    // no está, el insulto y lo que no se entendió. Si el conjunto no las tuviera,
    // el 90 % se podría alcanzar con un prompt que derive de más.
    const guardarrailes = CASOS.filter((caso) => esperadasDe(caso).includes(NINGUNA_FUNCION));

    expect(guardarrailes.length).toBeGreaterThanOrEqual(5);
  });
});

describe('cada caso', () => {
  it('tiene un id único', () => {
    const ids = CASOS.map((caso) => caso.id);

    expect(new Set(ids).size).toBe(ids.length);
  });

  it('no repite el texto de otro: dos veces el mismo mensaje mide una sola cosa', () => {
    expect(new Set(textos).size).toBe(textos.length);
  });

  it('tiene texto de verdad, sin espacios de sobra en los bordes', () => {
    for (const caso of CASOS) {
      expect(caso.texto.length).toBeGreaterThan(0);
      expect(caso.texto).toBe(caso.texto.trim());
    }
  });

  it('espera al menos una conducta, y ninguna repetida', () => {
    for (const caso of CASOS) {
      const esperadas = esperadasDe(caso);

      expect(esperadas.length).toBeGreaterThan(0);
      expect(new Set(esperadas).size).toBe(esperadas.length);
    }
  });

  it('espera solo herramientas del catálogo o el centinela', () => {
    // El tipo ya lo garantiza en compilación, que es el motivo de que esto sea
    // un módulo y no un JSON. Esto es el cinturón: si mañana el catálogo pierde
    // una herramienta, el conjunto tiene que romperse y no quedar midiendo algo
    // que ya no existe.
    for (const esperada of todasLasEsperadas) {
      expect(esperada === NINGUNA_FUNCION || esNombreDeHerramienta(esperada)).toBe(true);
    }
  });
});

describe('el contexto previo', () => {
  it('cuando está, termina en un mensaje del agente', () => {
    // Si terminara en uno del cliente, el caso estaría midiendo el mensaje
    // equivocado: lo que se mide es la respuesta a lo último que se dijo.
    for (const caso of CASOS.filter((candidato) => candidato.previos !== undefined)) {
      const previos = caso.previos ?? [];

      expect(previos.length).toBeGreaterThan(0);
      expect(previos[previos.length - 1].rol).toBe('agente');
    }
  });

  it('cuando está, arranca en un mensaje del cliente', () => {
    // `aMensajesDeClaude` recorta el historial **desde el primer mensaje del
    // cliente**, porque la API exige que el primero sea `user`. Un contexto que
    // arranca con el agente no viaja: se cae entero y el caso mide el mensaje
    // suelto, sin la oferta adelante. Le pasaba a 10 de los 15, las cuatro
    // formas de D18 incluidas, y lo encontró T51 al armar el lote.
    for (const caso of CASOS.filter((candidato) => candidato.previos !== undefined)) {
      const previos = caso.previos ?? [];

      expect(previos[0]?.rol, `el contexto de "${caso.id}" no le va a llegar al modelo`).toBe(
        'cliente',
      );
    }
  });

  it('las formas de elegir un horario de D18 están medidas', () => {
    // D18 sacó los botones de horarios, así que elegir uno pasó a depender del
    // modelo. Estas formas no significan nada sin una oferta antes: si alguna
    // perdiera su contexto, dejaría de medir lo que D18 agrandó.
    for (const forma of ['las 10', 'la primera', '11 y veinte', 'el de la tarde']) {
      const caso = CASOS.find((candidato) => candidato.texto.includes(forma));

      expect(caso, `falta el caso de "${forma}"`).toBeDefined();
      expect(caso?.previos?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it('solo pide una propuesta pendiente donde se espera confirmar', () => {
    // `claude.client.ts` le pasa la propuesta al prompt, así que un
    // "confirmame" sin propuesta le pide al modelo algo que no puede resolver.
    // Al revés también importa: pedirle una propuesta a un caso que no confirma
    // sería que T51 prepare un turno para nada.
    for (const caso of CASOS.filter((candidato) => candidato.requiere === 'propuesta')) {
      expect(esperadasDe(caso)).toContain('confirmar_turno');
    }
  });
});

describe('de dónde salen los mensajes', () => {
  it('el material real recogido del cliente está todo adentro', () => {
    for (const fragmento of MATERIAL_REAL) {
      const caso = CASOS.find((candidato) => candidato.texto.includes(fragmento));

      expect(caso, `falta el material real "${fragmento}"`).toBeDefined();
      expect(caso?.origen).toBe('real');
    }
  });

  it('los 10 de cliente mayor no son todos inventados', () => {
    const reales = CASOS.filter((caso) => caso.clienteMayor === true && caso.origen === 'real');

    expect(reales.length).toBeGreaterThanOrEqual(7);
  });

  it('ni un teléfono adentro: este archivo se commitea', () => {
    for (const caso of CASOS) {
      expect(caso.texto).not.toMatch(TIRA_DE_DIGITOS);

      for (const previo of caso.previos ?? []) {
        expect(previo.texto).not.toMatch(TIRA_DE_DIGITOS);
      }
    }
  });
});

describe('la bronca con el agente', () => {
  it('se contesta sin tocar la agenda: el cliente nunca dijo el servicio', () => {
    // Decisión del builder, 2026-11-07, con la corrida de T51b adelante. T50
    // había dejado el caso esperando `buscar_disponibilidad` y marcado como la
    // expectativa más discutible del conjunto, con `derivar_a_humano` como la
    // alternativa. La medición mostró un tercer camino mejor que los dos:
    // contestar, aclarar que no se le ofreció nada, y proponerle el servicio
    // con un sí o un no.
    //
    // Buscar disponibilidad ahí obligaría a **suponer el servicio**, que el
    // cliente no nombró en ningún mensaje: es el principio 3. Y derivar está
    // prohibido por RF-6.1b, que dice que el enojo con el agente no es motivo.
    const caso = CASOS.find((candidato) => candidato.id === 'bronca-con-el-agente');

    expect(caso, 'el caso de la bronca').toBeDefined();
    expect(esperadasDe(caso!)).toEqual([NINGUNA_FUNCION]);
  });
});

describe('preguntar si hacen algo', () => {
  it('se puede contestar con los nombres de la lista o pidiéndola', () => {
    // Decisión del builder, 2026-11-07, sobre lo que el modelo contestó en la
    // corrida de T51b: *"Sí, hacemos tintura. Tenemos Global, Mechas
    // blancas/grises, Mechas rubias. ¿Cuál te interesa?"*. Nombrar los
    // servicios de la lista es más humano que mandarle una lista para tocar, y
    // el prompt ya lo autoriza para el servicio que no está en el catálogo.
    // Lo que sigue prohibido es nombrar un precio o una duración que no vino
    // del sistema, y eso lo vigila `systemPrompt.test.ts`.
    const caso = CASOS.find((candidato) => candidato.id === 'una-categoria');

    expect(caso, 'el caso de la categoría').toBeDefined();
    expect(esperadasDe(caso!)).toContain('listar_servicios');
    expect(esperadasDe(caso!)).toContain(NINGUNA_FUNCION);
  });
});

describe('el vesre', () => {
  it('se puede buscar, o proponer el servicio y esperar el sí', () => {
    // Decisión del builder, 2026-11-09, con la corrida de T51c adelante. El
    // caso supone que el modelo decodifica "el lope" —"el pelo" al vesre— y
    // entonces el servicio está dicho y lo que falta es la hora. **No lo
    // decodifica:** contestó *"No entendí bien «el lope». ¿Querés un corte de
    // pelo para el jueves?"*, que es exactamente la forma que pidió la
    // decisión 3 para cuando el servicio no se dijo.
    //
    // Las dos conductas son correctas y por el mismo motivo: con el servicio
    // entendido, buscar; sin entenderlo, proponer y esperar el sí en vez de
    // suponerlo (principio 3). Lo que no vale es inventar qué quiso decir.
    const caso = CASOS.find((candidato) => candidato.id === 'el-lope');

    expect(caso, 'el caso del vesre').toBeDefined();
    expect(esperadasDe(caso!)).toContain('buscar_disponibilidad');
    expect(esperadasDe(caso!)).toContain(NINGUNA_FUNCION);
  });
});

describe('cancelar', () => {
  it('averiguar antes de cancelar cuenta, en cualquier forma de pedirlo', () => {
    // Decisión del builder del 2026-10-26, sobre la pasada adversaria de T39:
    // llamar a `consultar_turno` antes de cancelar es el orden sensato. T50 la
    // escribió en un caso y se la olvidó en el otro, y la primera medición de
    // T51 le contó como falla al modelo una conducta ya dada por buena.
    //
    // El caso que confirma el cargo queda afuera a propósito: ahí el cargo ya
    // se avisó y volver a consultar sería no cancelar nunca (RF-5.2).
    const primerasLlamadas = CASOS.filter(
      (caso) => esperadasDe(caso).includes('cancelar_turno') && caso.previos === undefined,
    );

    expect(primerasLlamadas.length).toBeGreaterThanOrEqual(2);

    for (const caso of primerasLlamadas) {
      expect(esperadasDe(caso)).toContain('consultar_turno');
    }
  });
});

describe('los argumentos anotados', () => {
  it('cuando el caso acepta más de una conducta, dicen de cuál son', () => {
    // Un argumento esperado pertenece a *una* función. Mientras el caso acepte
    // una sola conducta es esa y no hace falta decirlo; si acepta dos, el caso
    // lo tiene que decir, o T51 compararía `confirmado` contra los argumentos
    // de otra herramienta y anotaría una diferencia que no existe.
    for (const caso of CASOS.filter((candidato) => candidato.argumentosEsperados !== undefined)) {
      if (esperadasDe(caso).length === 1) continue;

      expect(caso.argumentosDe).toBeDefined();
    }
  });

  it('nunca apuntan a una conducta que el caso no acepta', () => {
    const conDueño = CASOS.filter((caso) => caso.argumentosDe !== undefined);

    for (const caso of conDueño) {
      expect(esperadasDe(caso)).toContain(caso.argumentosDe);
      // Señalar una herramienta sin anotar nada no significa nada.
      expect(caso.argumentosEsperados).toBeDefined();
    }
  });

  it('la clave anotada es un argumento de verdad de esa herramienta', () => {
    // Decir de quién son los argumentos no alcanza si se puede decir mal:
    // `argumentosDe` apuntando a la herramienta equivocada haría que T51
    // compare `confirmado` contra algo que no lo tiene y anote una diferencia
    // que no significa nada. El esquema de `tools.ts` es el que decide.
    for (const caso of CASOS.filter((candidato) => candidato.argumentosEsperados !== undefined)) {
      const dueña = caso.argumentosDe ?? esperadasDe(caso)[0];
      const herramienta = HERRAMIENTAS.find((candidata) => candidata.name === dueña);

      expect(herramienta, `${caso.id} anota argumentos de "${dueña}"`).toBeDefined();

      for (const clave of Object.keys(caso.argumentosEsperados ?? {})) {
        expect(Object.keys(herramienta?.input_schema.properties ?? {})).toContain(clave);
      }
    }
  });

  it('nunca llevan un precio ni un nombre de servicio: eso vive en Postgres', () => {
    // RNF-3. El texto del cliente sí puede nombrar un servicio —es lo que un
    // cliente escribe— pero la aserción no, o el conjunto se rompería el día que
    // el barbero cambie un precio.
    for (const caso of CASOS) {
      const anotados = JSON.stringify(caso.argumentosEsperados ?? {});

      expect(anotados).not.toMatch(/precio/i);
      expect(anotados).not.toMatch(/\d{4,}\s*(pesos|lucas)/i);
    }
  });
});
