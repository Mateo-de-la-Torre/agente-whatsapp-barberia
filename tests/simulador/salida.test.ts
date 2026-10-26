import { describe, expect, it } from 'vitest';
import {
  formatearBienvenida,
  formatearEnviado,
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
    expect(formatearEnviado('543415551234', 'hola')).toContain('543415551234');
  });

  it('muestra el texto', () => {
    expect(formatearEnviado('543415551234', 'hola, ¿cómo andás?')).toContain('hola, ¿cómo andás?');
  });

  it('muestra el largo en caracteres', () => {
    // Lo que la tarea pide ver: es lo que no se puede medir en el teléfono.
    const salida = formatearEnviado('543415551234', 'hola');

    expect(salida).toContain('4');
    expect(salida).toMatch(/caracteres|carácter/);
  });

  it('cuenta el largo del texto, no del teléfono ni del adorno', () => {
    const salida = formatearEnviado('543415551234', 'ñandú');

    expect(salida).toContain('5 caracteres');
  });

  it('un mensaje de varias líneas sale todo indentado', () => {
    // Para que se distinga de lo que tecleó el usuario cuando se lee el
    // historial de la consola.
    const salida = formatearEnviado('543415551234', 'primera\nsegunda');
    const cuerpo = salida.split('\n').slice(1);

    expect(cuerpo).toHaveLength(2);
    for (const linea of cuerpo) expect(linea.startsWith('  ')).toBe(true);
  });
});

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
      resultado: { tipo: 'respondido', texto: 'hola', eventoId: 'evt-1' },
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
      resultado: { tipo: 'respondido', texto: 'hola', eventoId: 'evt-1' },
    });

    expect(salida).toContain('3');
  });

  it('con un solo mensaje no habla de haber juntado nada', () => {
    // El complemento del anterior: un ciclo de un mensaje es el caso normal, y
    // anunciarlo como una ráfaga de uno sería ruido.
    const salida = formatearResultado({
      tipo: 'ciclo',
      mensajes: 1,
      resultado: { tipo: 'respondido', texto: 'hola', eventoId: 'evt-1' },
    });

    expect(salida).not.toMatch(/juntaron/);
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
