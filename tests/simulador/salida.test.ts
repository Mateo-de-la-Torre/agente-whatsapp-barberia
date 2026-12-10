import { describe, expect, it } from 'vitest';
import type { LatenciasDelCiclo } from '../../src/conversation/orchestrator';
import type { MensajeParaMandar } from '../../src/messages/mensaje';
import {
  formatearBienvenida,
  formatearEnviado,
  formatearGastoDeLaConversacion,
  formatearLatencias,
  formatearResultado,
  largoEnCaracteres,
} from '../../src/simulador/salida';

/**
 * Lo que el simulador imprime: el mensaje que habría salido por WhatsApp y en
 * qué rama terminó el ciclo.
 *
 * Las dos cosas son el motivo de existir del simulador (D16). La primera porque
 * hay límites de caracteres que en el teléfono no se pueden medir; la segunda
 * porque en WhatsApp un "no contestó" se ve igual sea una conversación derivada,
 * el barbero escribiendo o un error interno, y acá se distinguen.
 *
 * Todo puro: lo que se prueba es el texto que se arma, no que la consola lo
 * muestre.
 */

/** Una lista como la que arma `componer` para el catálogo (T42). */
const CON_LISTA: MensajeParaMandar = {
  texto: 'Estos son los servicios, con su precio.',
  lista: {
    boton: 'Ver servicios',
    secciones: [
      {
        titulo: 'Cortes de pelo',
        filas: [{ id: 'srv:srv-a1', titulo: 'Corte de pelo', descripcion: '40 min · $17.000' }],
      },
    ],
  },
};

describe('largoEnCaracteres', () => {
  it('cuenta lo que una persona llamaría un carácter', () => {
    expect(largoEnCaracteres('hola')).toBe(4);
  });

  it('un acento es un carácter', () => {
    expect(largoEnCaracteres('ñandú')).toBe(5);
  });

  it('un emoji también, y no dos', () => {
    // `'👋'.length` da 2, porque JavaScript cuenta unidades UTF-16. Si el
    // simulador contara así, diría que un mensaje se pasa del límite de Meta
    // cuando todavía entra.
    expect(largoEnCaracteres('hola 👋')).toBe(6);
  });
});

describe('formatearEnviado', () => {
  it('dice a qué número habría salido', () => {
    expect(formatearEnviado('543415551234', { texto: 'hola' })).toContain('543415551234');
  });

  it('muestra el texto', () => {
    expect(formatearEnviado('543415551234', { texto: 'hola, ¿cómo andás?' })).toContain(
      'hola, ¿cómo andás?',
    );
  });

  it('muestra el largo en caracteres', () => {
    // Lo que la tarea pide ver: es lo que no se puede medir en el teléfono.
    const salida = formatearEnviado('543415551234', { texto: 'hola' });

    expect(salida).toContain('4');
    expect(salida).toMatch(/caracteres|carácter/);
  });

  it('cuenta el largo del texto, no del teléfono ni del adorno', () => {
    const salida = formatearEnviado('543415551234', { texto: 'ñandú' });

    expect(salida).toContain('5 caracteres');
  });

  it('un mensaje de varias líneas sale todo indentado', () => {
    // Para que se distinga de lo que tecleó el usuario cuando se lee el
    // historial de la consola.
    const salida = formatearEnviado('543415551234', { texto: 'primera\nsegunda' });
    const cuerpo = salida.split('\n').slice(1);

    expect(cuerpo).toHaveLength(2);
    for (const linea of cuerpo) expect(linea.startsWith('  ')).toBe(true);
  });

  it('un mensaje de texto no agrega ni una línea', () => {
    // La mayoría son texto (D18): si cada uno arrastrara su cuadro de límites,
    // el simulador dejaría de leerse de corrido.
    const salida = formatearEnviado('543415551234', { texto: 'hola' });

    expect(salida.split('\n')).toHaveLength(2);
  });

  describe('las piezas interactivas, que en el teléfono no se pueden medir', () => {
    it('la lista sale con su botón, sus secciones y sus filas', () => {
      const salida = formatearEnviado('543415551234', CON_LISTA);

      expect(salida).toContain('Ver servicios');
      expect(salida).toContain('Cortes de pelo');
      expect(salida).toContain('srv:srv-a1');
      expect(salida).toContain('Corte de pelo');
      expect(salida).toContain('40 min · $17.000');
    });

    it('cada título sale con su largo', () => {
      // Es para lo que existe el simulador: 'Corte de pelo' mide 13 de los 24
      // que permite una fila, y en el teléfono eso no se ve.
      const salida = formatearEnviado('543415551234', CON_LISTA);

      expect(salida).toContain('"Corte de pelo" (13)');
      expect(salida).toContain('"Ver servicios" (13)');
    });

    it('marca el título que se pasa del límite', () => {
      // Lo que D16 dice que el teléfono no muestra: un título de 25 no se ve
      // largo, no se ve. Meta rechaza el mensaje entero.
      const largo = 'Corte de pelo con barba y bigote';
      const salida = formatearEnviado('543415551234', {
        ...CON_LISTA,
        lista: {
          boton: 'Ver servicios',
          secciones: [
            {
              titulo: 'Cortes de pelo',
              filas: [{ id: 'srv:x', titulo: largo, descripcion: '40 min' }],
            },
          ],
        },
      });

      expect(salida).toContain('se pasa del límite de 24');
    });

    it('los botones salen con su id y su título', () => {
      // El id es lo que T45 va a resolver sin pasar por Claude: verlo acá es lo
      // que permite probar el atajo escribiéndolo.
      const salida = formatearEnviado('543415551234', {
        texto: '¿Confirmo?',
        botones: [
          { id: 'confirmar', titulo: 'Confirmar' },
          { id: 'cambiar', titulo: 'Ver otros horarios' },
        ],
      });

      expect(salida).toContain('confirmar');
      expect(salida).toContain('"Ver otros horarios" (18)');
      expect(salida).toContain('2 de 3 como máximo');
    });

    it('mide el cuerpo contra el tope de un mensaje interactivo', () => {
      // El cuerpo de la lista lleva los ocho servicios con precio (T42). Si se
      // pasa de 1024, Meta rechaza el mensaje entero y no solo la lista.
      const salida = formatearEnviado('543415551234', { ...CON_LISTA, texto: 'x'.repeat(1025) });

      expect(salida).toContain('se pasa del límite de 1024');
    });

    it('el cuerpo se mide y no se repite', () => {
      // Esto lo encontró correr el simulador y leer la salida, no un test: la
      // línea del cuerpo imprimía los 375 caracteres del catálogo **otra vez**,
      // debajo del mensaje que ya estaba impreso, y tapaba la lista entera. El
      // arreglo fue primero y este test vino después.
      const salida = formatearEnviado('543415551234', CON_LISTA);
      const veces = salida.split(CON_LISTA.texto).length - 1;

      expect(veces, 'el cuerpo tiene que aparecer una sola vez').toBe(1);
      expect(salida).toContain(`el cuerpo mide ${[...CON_LISTA.texto].length} de 1024`);
    });
  });
});

describe('la tarjeta de contacto de la derivación (T47)', () => {
  const CON_TARJETA: MensajeParaMandar = {
    texto: 'Esto te lo resuelve mejor el barbero: escribile al 543415559001.',
    contacto: { nombre: 'Nico', telefono: '543415559001' },
  };

  it('se dibuja, con el nombre y el teléfono que van en la tarjeta', () => {
    const salida = formatearEnviado('543415558002', CON_TARJETA);

    expect(salida).toContain('tarjeta');
    expect(salida).toContain('Nico');
    expect(salida).toContain('543415559001');
  });

  it('dice que sale como un segundo mensaje', () => {
    // Es la única forma de verlo: el payload `contacts` no tiene cuerpo, así
    // que el texto y la tarjeta son dos envíos y en el teléfono se leen como
    // dos globos.
    expect(formatearEnviado('543415558002', CON_TARJETA)).toMatch(/segundo mensaje/i);
  });

  it('no mide el cuerpo contra el tope de un interactivo', () => {
    // Una tarjeta no es un mensaje interactivo: el tope de 1024 del cuerpo no
    // le aplica, y medirlo ahí diría que hay un límite donde no hay ninguno.
    expect(formatearEnviado('543415558002', CON_TARJETA)).not.toContain('el cuerpo');
  });
});

/** Un reparto con las dos vueltas medidas, que es el caso normal con `--claude`. */
const LATENCIAS: LatenciasDelCiclo = {
  decisionMs: 1200,
  redaccionMs: 800,
  redaccion: 'usada',
  cicloMs: 2100,
};

describe('formatearResultado', () => {
  it('un mensaje repetido dice que no se volvió a procesar', () => {
    const salida = formatearResultado({ tipo: 'duplicado' });

    expect(salida).toMatch(/duplicado|ya/i);
    expect(salida).toContain('waMessageId');
  });

  it('un ciclo respondido muestra el evento que quedó', () => {
    // El `EventoAgente` es lo único duradero del ciclo (RNF-6) y en WhatsApp no
    // se ve.
    const salida = formatearResultado({
      tipo: 'ciclo',
      mensajes: 1,
      resultado: { tipo: 'respondido', texto: 'hola', eventoId: 'evt-1', latencias: LATENCIAS },
    });

    expect(salida).toContain('evt-1');
  });

  it('el corte del administrador se nombra, con su RF', () => {
    const salida = formatearResultado({
      tipo: 'ciclo',
      mensajes: 1,
      resultado: { tipo: 'administrador' },
    });

    expect(salida).toMatch(/administrador|barbero/i);
    expect(salida).toContain('RF-6.12');
  });

  it('una conversación derivada explica por qué no hubo respuesta', () => {
    const salida = formatearResultado({
      tipo: 'ciclo',
      mensajes: 1,
      resultado: { tipo: 'derivada' },
    });

    expect(salida).toMatch(/derivada/i);
    expect(salida).toContain('RF-6.5');
  });

  it('un ciclo que falló lo dice y muestra el evento', () => {
    const salida = formatearResultado({
      tipo: 'ciclo',
      mensajes: 1,
      resultado: { tipo: 'error', eventoId: 'evt-2' },
    });

    expect(salida).toMatch(/falló|error/i);
    expect(salida).toContain('evt-2');
  });

  it('un ciclo que falló antes de tener conversación avisa que no quedó evento', () => {
    const salida = formatearResultado({
      tipo: 'ciclo',
      mensajes: 1,
      resultado: { tipo: 'error', eventoId: null },
    });

    expect(salida).toMatch(/falló|error/i);
    expect(salida).toMatch(/sin evento|ningún evento/i);
  });

  it('cuando se juntaron varios mensajes lo dice', () => {
    const salida = formatearResultado({
      tipo: 'ciclo',
      mensajes: 3,
      resultado: { tipo: 'respondido', texto: 'hola', eventoId: 'evt-1', latencias: LATENCIAS },
    });

    expect(salida).toContain('3');
  });

  it('con un solo mensaje no habla de haber juntado nada', () => {
    // El complemento del anterior: un ciclo de un mensaje es el caso normal, y
    // anunciarlo como una ráfaga de uno sería ruido.
    const salida = formatearResultado({
      tipo: 'ciclo',
      mensajes: 1,
      resultado: { tipo: 'respondido', texto: 'hola', eventoId: 'evt-1', latencias: LATENCIAS },
    });

    expect(salida).not.toMatch(/juntaron/);
  });

  // R24, RF-7.3: el reparto en la base no lo mira nadie entre mensaje y mensaje,
  // y en el teléfono no se ve. Esta línea es lo único que puede mostrar, mientras
  // se conversa, cuál de las dos vueltas se está llevando el tiempo.
  it('un ciclo respondido muestra el reparto de las dos vueltas', () => {
    const salida = formatearResultado({
      tipo: 'ciclo',
      mensajes: 1,
      resultado: { tipo: 'respondido', texto: 'hola', eventoId: 'evt-1', latencias: LATENCIAS },
    });

    expect(salida).toContain('2100');
    expect(salida).toContain('1200');
    expect(salida).toContain('800');
    expect(salida).toContain('usada');
  });

  it('y cuando no hubo segunda vuelta no imprime un cero', () => {
    // El mismo argumento que la columna opcional: un cero se leería como *tardó
    // nada* y no como *no hubo*.
    const salida = formatearResultado({
      tipo: 'ciclo',
      mensajes: 1,
      resultado: {
        tipo: 'respondido',
        texto: 'hola',
        eventoId: 'evt-1',
        latencias: { decisionMs: 912, redaccionMs: null, redaccion: 'determinista', cicloMs: 1234 },
      },
    });

    expect(salida).toContain('determinista');
    expect(salida).not.toMatch(/redacción \d/);
  });

  it('un mensaje que no llegó a tener ciclo dice en qué estado quedó', () => {
    // Pasa si el servidor de verdad está corriendo contra la misma Redis: el
    // lock lo tiene él. Tragárselo haría parecer que el simulador está roto.
    const salida = formatearResultado({ tipo: 'sin_ciclo', estado: 'ocupado' });

    expect(salida).toContain('ocupado');
  });
});

describe('formatearBienvenida', () => {
  const barberia = { id: 'brb-1', nombre: 'Barbería del piloto' };

  it('dice con qué barbería y con qué número se está hablando', () => {
    const salida = formatearBienvenida({ barberia, telefono: '543415551234' });

    expect(salida).toContain('Barbería del piloto');
    expect(salida).toContain('543415551234');
  });

  it('avisa que el agente es un maniquí, y cómo pedir el de verdad', () => {
    // Si no lo dijera, la primera respuesta siempre igual parecería un bug.
    const salida = formatearBienvenida({ barberia, telefono: '543415551234' });

    expect(salida).toMatch(/prueba|maniquí/i);
    expect(salida).toContain('--claude');
  });

  it('con el modelo real dice cuál es, porque a partir de ahí cuesta plata', () => {
    const salida = formatearBienvenida({
      barberia,
      telefono: '543415551234',
      modelo: 'claude-haiku-5-5',
    });

    expect(salida).toContain('claude-haiku-5-5');
    expect(salida).toContain('llamada a la API');
    // Y hasta dónde llega lo que está conectado: desde T35 una parte se
    // ejecuta de verdad contra la base y otra todavía no, y sin decirlo las
    // dos respuestas se parecen demasiado.
    expect(salida).toContain('T36');
    expect(salida).toContain('T37');
    expect(salida).toContain('T38');
    expect(salida).toContain('T39');
    expect(salida).not.toContain('--claude');
  });

  it('nombra cómo pedir ayuda y cómo salir', () => {
    const salida = formatearBienvenida({ barberia, telefono: '543415551234' });

    expect(salida).toContain('/ayuda');
    expect(salida).toContain('/salir');
  });

  it('si el número es el del barbero, lo avisa de entrada', () => {
    // Si no, el simulador parecería no funcionar: el ciclo corta antes de
    // crear cliente y conversación (RF-6.12).
    const salida = formatearBienvenida({
      barberia,
      telefono: '543415551234',
      esAdministrador: true,
    });

    expect(salida).toMatch(/administrador|barbero/i);
  });

  it('si no lo es, no lo menciona', () => {
    // Contra las dos palabras con las que se puede nombrar al barbero: con una
    // sola, un aviso que sale siempre pasaría igual por decirlo con la otra.
    const salida = formatearBienvenida({ barberia, telefono: '543415551234' });

    expect(salida).not.toMatch(/administrador|barbero/i);
  });
});

describe('formatearLatencias', () => {
  it('el ciclo entero y, entre paréntesis, en qué se fue', () => {
    expect(formatearLatencias(LATENCIAS)).toBe(
      '2100 ms (decisión 1200 ms · redacción 800 ms · usada)',
    );
  });

  it('sin redactor no nombra una segunda vuelta que no existió', () => {
    // El despliegue de antes de esta spec, y el simulador con el maniquí.
    const salida = formatearLatencias({
      decisionMs: 900,
      redaccionMs: null,
      redaccion: null,
      cicloMs: 950,
    });

    expect(salida).toBe('950 ms (decisión 900 ms)');
  });

  it('y un ciclo que no le preguntó a nadie es solo el total', () => {
    // El corte del mensaje atrasado (T52c): no decidió nadie, no hay reparto.
    const salida = formatearLatencias({
      decisionMs: null,
      redaccionMs: null,
      redaccion: null,
      cicloMs: 12,
    });

    expect(salida).toBe('12 ms');
  });
});

/**
 * El costo por conversación, con la línea base al lado (R24, RF-7.1).
 *
 * La línea base no es una corrida de ayer: es **la primera vuelta de esta misma
 * conversación**, que es lo que se habría gastado sin la spec 007. Por eso se
 * puede poner al lado sin pagar dos veces.
 */
describe('formatearGastoDeLaConversacion', () => {
  const DECISION = { entrada: 50_000, salida: 2_000, cacheEscrito: 0, cacheLeido: 0 };
  const REDACCION = { entrada: 10_000, salida: 1_000, cacheEscrito: 0, cacheLeido: 0 };

  it('cobra las dos vueltas y dice cuánto puso cada una', () => {
    const salida = formatearGastoDeLaConversacion({
      decision: DECISION,
      redaccion: REDACCION,
      modelo: 'claude-haiku-5-5',
      cacheando: false,
    });

    // 60.000 de entrada a US$ 0,1 y 3.000 de salida a US$ 0,5 el millón.
    expect(salida).toContain('0,0075');
    expect(salida).toMatch(/decisión[^\n]*0,0060/);
    expect(salida).toMatch(/redacción[^\n]*0,0015/);
  });

  it('pone la línea base al lado: lo que habría salido sin la segunda vuelta', () => {
    // Es la comparación que RF-7.1 pide, y la única que no cuesta otra corrida.
    const salida = formatearGastoDeLaConversacion({
      decision: DECISION,
      redaccion: REDACCION,
      modelo: 'claude-haiku-5-5',
      cacheando: false,
    });

    expect(salida).toMatch(/sin la segunda vuelta/);
    expect(salida).toContain('25 %');
  });

  it('con la segunda vuelta sin gastar nada no promete un aumento', () => {
    // Pasa de verdad: una conversación de puros mensajes deterministas —botones
    // y listas— no manda ni un borrador a redactar.
    const salida = formatearGastoDeLaConversacion({
      decision: DECISION,
      redaccion: { entrada: 0, salida: 0, cacheEscrito: 0, cacheLeido: 0 },
      modelo: 'claude-haiku-5-5',
      cacheando: false,
    });

    expect(salida).not.toMatch(/%/);
    expect(salida).toContain('0,0060');
  });

  it('un modelo sin precio muestra los tokens y no inventa el costo', () => {
    const salida = formatearGastoDeLaConversacion({
      decision: DECISION,
      redaccion: REDACCION,
      modelo: 'claude-el-que-venga-en-2027',
      cacheando: false,
    });

    expect(salida).toMatch(/sin precio conocido/);
    expect(salida).toContain('60.000');
    expect(salida).not.toContain('US$ 0,0000');
  });
});

/**
 * El caché en el gasto de la conversación (R25, RNF-4).
 *
 * Lo que esta sección tiene que poder decir son **tres** cosas distintas, y
 * confundirlas es lo que hace que un caché se dé por bueno sin medirlo: que
 * rindió, que se escribió y no se llegó a leer —y entonces salió más caro—, y
 * que estaba puesto y **nunca se activó**, que es el caso que la API no avisa.
 */
describe('formatearGastoDeLaConversacion y el caché', () => {
  const VUELTA = { entrada: 10_000, salida: 500, cacheEscrito: 0, cacheLeido: 0 };

  it('cuando se leyó, dice cuánto ahorró contra no cachear', () => {
    const salida = formatearGastoDeLaConversacion({
      decision: { ...VUELTA, cacheEscrito: 2_000, cacheLeido: 10_000 },
      redaccion: VUELTA,
      modelo: 'claude-haiku-5-5',
      cacheando: true,
    });

    expect(salida).toMatch(/caché/);
    expect(salida).toContain('2.000');
    expect(salida).toContain('10.000');
    expect(salida).toMatch(/ahorr/);
    // 10.000 leídos ahorran 0,0009 —el 0,9 de lo que habrían costado— y las
    // 2.000 escrituras se comen 0,00005 de eso.
    expect(salida).toContain('0,0009');
  });

  it('y cuando se escribió sin leer, que salió más caro', () => {
    // El caso que importa: la conversación de un solo mensaje paga el 25 % de
    // más y nadie lee esa entrada antes de que venza a los 5 minutos. Si esto
    // dijera “ahorró US$ 0,0000”, el caché parecería gratis.
    const salida = formatearGastoDeLaConversacion({
      decision: { ...VUELTA, cacheEscrito: 2_000 },
      redaccion: VUELTA,
      modelo: 'claude-haiku-5-5',
      cacheando: true,
    });

    expect(salida).toMatch(/de más/);
    expect(salida).not.toMatch(/ahorr/);
  });

  it('el caché puesto que no se activó lo dice, porque la API no lo avisa', () => {
    // Los dos contadores en cero con el caché puesto quiere decir que el
    // prefijo no llegó al mínimo del modelo. Sin este renglón, esa corrida se
    // lee igual que una sin caché y la medición de RNF-4 compararía dos
    // corridas idénticas.
    const salida = formatearGastoDeLaConversacion({
      decision: VUELTA,
      redaccion: VUELTA,
      modelo: 'claude-haiku-5-5',
      cacheando: true,
    });

    expect(salida).toMatch(/no se activó/);
  });

  it('y con el caché apagado no se nombra el caché en ninguna parte', () => {
    const salida = formatearGastoDeLaConversacion({
      decision: VUELTA,
      redaccion: VUELTA,
      modelo: 'claude-haiku-5-5',
      cacheando: false,
    });

    expect(salida).not.toMatch(/caché/);
  });
});
