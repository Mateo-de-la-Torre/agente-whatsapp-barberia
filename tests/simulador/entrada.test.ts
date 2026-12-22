import { describe, expect, it } from 'vitest';
import {
  elegirBarberia,
  generadorDeIds,
  interpretarArgumentos,
  interpretarLinea,
  lectorDeLineas,
  PHONE_NUMBER_ID_SIMULADO,
  PREFIJO_ID_SIMULADO,
  TELEFONO_POR_DEFECTO,
  TEXTO_AYUDA,
} from '../../src/simulador/entrada';
import { telefonoCanonico } from '../../src/webhook/telefono';

/**
 * Lo que entra al simulador: los argumentos del arranque y cada línea que se
 * teclea.
 *
 * Es el lado del borde que en producción hace Meta. Todo acá es puro: no hay
 * base, no hay Redis y no hay consola, porque lo que se prueba es la traducción
 * de "lo que escribió una persona" a `MensajeEntranteNormalizado`, que es el
 * único tipo que el resto del sistema conoce (D16).
 */

const contexto = { telefono: '543415551234', waMessageId: 'sim-1-1' };

describe('interpretarArgumentos', () => {
  it('sin argumentos arranca con el teléfono de prueba y la barbería sin elegir', () => {
    const leido = interpretarArgumentos([]);

    expect(leido).toEqual({
      ok: true,
      opciones: {
        barberiaId: null,
        telefono: TELEFONO_POR_DEFECTO,
        claude: false,
        lote: false,
        corpus: 'mapeo',
      },
    });
  });

  it('el teléfono por defecto ya está en forma canónica', () => {
    // Si no lo estuviera, el simulador abriría una conversación con una clave
    // que ningún otro camino del sistema puede volver a encontrar (D12).
    expect(telefonoCanonico(TELEFONO_POR_DEFECTO)).toBe(TELEFONO_POR_DEFECTO);
  });

  it('normaliza el teléfono que recibe, como lo hace el parser de Meta', () => {
    const leido = interpretarArgumentos(['--telefono', '+54 9 341 555-1234']);

    expect(leido).toEqual({
      ok: true,
      opciones: {
        barberiaId: null,
        telefono: '543415551234',
        claude: false,
        lote: false,
        corpus: 'mapeo',
      },
    });
  });

  it('acepta los alias cortos', () => {
    const leido = interpretarArgumentos(['-t', '543415551234', '-b', 'brb-1']);

    expect(leido).toEqual({
      ok: true,
      opciones: {
        barberiaId: 'brb-1',
        telefono: '543415551234',
        claude: false,
        lote: false,
        corpus: 'mapeo',
      },
    });
  });

  it('toma la barbería que se le pide', () => {
    const leido = interpretarArgumentos(['--barberia', 'brb-1']);

    expect(leido).toEqual({
      ok: true,
      opciones: {
        barberiaId: 'brb-1',
        telefono: TELEFONO_POR_DEFECTO,
        claude: false,
        lote: false,
        corpus: 'mapeo',
      },
    });
  });

  it('el modelo real hay que pedirlo: por omisión se usa el maniquí', () => {
    // Es la decisión de T34: una corrida distraída no gasta tokens. Si el valor
    // por omisión fuera `true`, cada `npm run simular` sería plata.
    expect(interpretarArgumentos([])).toMatchObject({ opciones: { claude: false } });
    expect(interpretarArgumentos(['--claude'])).toMatchObject({ opciones: { claude: true } });
  });

  it('el lote también hay que pedirlo, y no implica gastar', () => {
    // `--lote` solo no llama a la API: corre el conjunto contra el maniquí, que
    // es como se prueba la plomería sin que cueste un peso (T51).
    expect(interpretarArgumentos([])).toMatchObject({ opciones: { lote: false } });
    expect(interpretarArgumentos(['--lote'])).toMatchObject({
      opciones: { lote: true, claude: false },
    });
    expect(interpretarArgumentos(['--lote', '--claude'])).toMatchObject({
      opciones: { lote: true, claude: true },
    });
  });

  it('el corpus por omisión es el de T50, que es el que ya se medía (A7)', () => {
    expect(interpretarArgumentos(['--lote'])).toMatchObject({ opciones: { corpus: 'mapeo' } });
  });

  it('`--corpus no-voy-a-poder` elige el de RF-1.1', () => {
    expect(interpretarArgumentos(['--lote', '--corpus', 'no-voy-a-poder'])).toMatchObject({
      opciones: { lote: true, corpus: 'no-voy-a-poder' },
    });
  });

  it('un corpus que no existe se rechaza y dice cuáles hay', () => {
    // Un nombre mal escrito tiene que frenar antes de la primera llamada: si
    // cayera al de siempre, la corrida gastaría tokens midiendo otra cosa.
    const leido = interpretarArgumentos(['--lote', '--corpus', 'elquesea']);

    expect(leido.ok).toBe(false);
    expect(leido.ok === false ? leido.error : '').toMatch(/mapeo/);
    expect(leido.ok === false ? leido.error : '').toMatch(/no-voy-a-poder/);
  });

  it('`--corpus` sin valor se rechaza', () => {
    expect(interpretarArgumentos(['--lote', '--corpus']).ok).toBe(false);
  });

  it('`--claude` no se come el argumento que viene después', () => {
    const leido = interpretarArgumentos(['--claude', '--telefono', '543415551234']);

    expect(leido).toEqual({
      ok: true,
      opciones: {
        barberiaId: null,
        telefono: '543415551234',
        claude: true,
        lote: false,
        corpus: 'mapeo',
      },
    });
  });

  it('una opción sin valor es un error que la nombra', () => {
    const leido = interpretarArgumentos(['--telefono']);

    expect(leido.ok).toBe(false);
    if (leido.ok) return;
    expect(leido.error).toContain('--telefono');
  });

  it('la opción siguiente no se toma como valor de la anterior', () => {
    // `--telefono --barberia x`: lo que falta es el número, y decirlo así es
    // mejor que intentar canonizar `--barberia` y quejarse de los dígitos.
    const leido = interpretarArgumentos(['--telefono', '--barberia', 'brb-1']);

    expect(leido.ok).toBe(false);
    if (leido.ok) return;
    expect(leido.error).toContain('--telefono');
  });

  it('un teléfono que no se puede leer no explota: vuelve como error', () => {
    const leido = interpretarArgumentos(['--telefono', '123']);

    expect(leido.ok).toBe(false);
    if (leido.ok) return;
    // El motivo de `telefonoCanonico`, que ya dice cuántos dígitos tenía.
    expect(leido.error).toContain('dígitos');
  });

  it('una opción desconocida es un error que la nombra y dice las que hay', () => {
    const leido = interpretarArgumentos(['--barbero', 'x']);

    expect(leido.ok).toBe(false);
    if (leido.ok) return;
    expect(leido.error).toContain('--barbero');
    expect(leido.error).toContain('--telefono');
  });

  it('un argumento suelto no se adivina', () => {
    const leido = interpretarArgumentos(['543415551234']);

    expect(leido.ok).toBe(false);
    if (leido.ok) return;
    expect(leido.error).toContain('543415551234');
  });
});

describe('generadorDeIds', () => {
  it('dos mensajes de la misma corrida no comparten id', () => {
    const nuevoId = generadorDeIds(1000);

    expect(nuevoId()).not.toBe(nuevoId());
  });

  it('dos corridas distintas tampoco', () => {
    // El que importa de verdad: el id es la clave de deduplicación (T24), así
    // que un contador que arranca de cero en cada `npm run simular` haría que
    // el primer mensaje del segundo arranque se descarte como duplicado y el
    // simulador se quedara callado sin motivo visible.
    const primera = generadorDeIds(1000);
    const segunda = generadorDeIds(2000);

    expect(primera()).not.toBe(segunda());
  });

  it('el id se distingue de uno de Meta', () => {
    // Para poder barrer lo que dejó el simulador en Redis sin tocar lo real.
    // Contra el literal y no contra la constante: `toContain(PREFIJO)` lo pasa
    // cualquier cosa si el prefijo queda vacío.
    expect(generadorDeIds(1000)().startsWith('sim-')).toBe(true);
    expect(PREFIJO_ID_SIMULADO).toBe('sim-');
  });
});

describe('interpretarLinea', () => {
  it('una línea escrita es un mensaje de texto', () => {
    const accion = interpretarLinea('hola, quiero un turno', contexto);

    expect(accion).toEqual({
      tipo: 'mensaje',
      mensaje: {
        phoneNumberId: PHONE_NUMBER_ID_SIMULADO,
        waMessageId: 'sim-1-1',
        telefono: '543415551234',
        enviadoEn: expect.any(Date),
        tipo: 'texto',
        texto: 'hola, quiero un turno',
      },
    });
  });

  it('recorta los extremos, como el parser', () => {
    // La invariante de T21: el texto de un mensaje nunca viene con espacios
    // alrededor ni vacío.
    const accion = interpretarLinea('   hola   ', contexto);

    expect(accion).toEqual({
      tipo: 'mensaje',
      mensaje: expect.objectContaining({ tipo: 'texto', texto: 'hola' }),
    });
  });

  it('una línea vacía no es un mensaje', () => {
    expect(interpretarLinea('', contexto)).toEqual({ tipo: 'nada' });
  });

  it('una línea de solo espacios tampoco', () => {
    expect(interpretarLinea('    ', contexto)).toEqual({ tipo: 'nada' });
  });

  it('`/salir` corta', () => {
    expect(interpretarLinea('/salir', contexto)).toEqual({ tipo: 'salir' });
  });

  it('`/ayuda` pide la ayuda', () => {
    expect(interpretarLinea('/ayuda', contexto)).toEqual({ tipo: 'ayuda' });
  });

  it('los comandos no distinguen mayúsculas', () => {
    expect(interpretarLinea('/SALIR', contexto)).toEqual({ tipo: 'salir' });
  });

  it('`/audio` es un mensaje que no se puede leer', () => {
    const accion = interpretarLinea('/audio', contexto);

    expect(accion).toEqual({
      tipo: 'mensaje',
      mensaje: expect.objectContaining({ tipo: 'no_soportado', tipoOriginal: 'audio' }),
    });
  });

  it('`/imagen` llega con el nombre que usa Meta, no con el del comando', () => {
    // El `tipoOriginal` termina en un log y en el mensaje de "solo por texto":
    // tiene que ser el mismo que llegaría del webhook de verdad.
    const accion = interpretarLinea('/imagen', contexto);

    expect(accion).toEqual({
      tipo: 'mensaje',
      mensaje: expect.objectContaining({ tipo: 'no_soportado', tipoOriginal: 'image' }),
    });
  });

  it('`/sticker` también', () => {
    const accion = interpretarLinea('/sticker', contexto);

    expect(accion).toEqual({
      tipo: 'mensaje',
      mensaje: expect.objectContaining({ tipo: 'no_soportado', tipoOriginal: 'sticker' }),
    });
  });

  it('`/boton` sin título usa el id como título', () => {
    const accion = interpretarLinea('/boton confirmar', contexto);

    expect(accion).toEqual({
      tipo: 'mensaje',
      mensaje: expect.objectContaining({
        tipo: 'boton',
        idRespuesta: 'confirmar',
        titulo: 'confirmar',
      }),
    });
  });

  it('`/boton` con título se queda con todo lo que sigue', () => {
    const accion = interpretarLinea('/boton confirmar Sí, dale', contexto);

    expect(accion).toEqual({
      tipo: 'mensaje',
      mensaje: expect.objectContaining({
        tipo: 'boton',
        idRespuesta: 'confirmar',
        titulo: 'Sí, dale',
      }),
    });
  });

  it('`/lista` arma una respuesta de fila', () => {
    const accion = interpretarLinea('/lista srv:abc Corte de pelo', contexto);

    expect(accion).toEqual({
      tipo: 'mensaje',
      mensaje: expect.objectContaining({
        tipo: 'lista',
        idRespuesta: 'srv:abc',
        titulo: 'Corte de pelo',
      }),
    });
  });

  it('`/boton` sin id es un error, no un botón vacío', () => {
    const accion = interpretarLinea('/boton', contexto);

    expect(accion.tipo).toBe('error');
    if (accion.tipo !== 'error') return;
    expect(accion.texto).toContain('/boton');
  });

  it('un comando que no existe lo dice y manda a la ayuda', () => {
    const accion = interpretarLinea('/turno', contexto);

    expect(accion.tipo).toBe('error');
    if (accion.tipo !== 'error') return;
    expect(accion.texto).toContain('/turno');
    expect(accion.texto).toContain('/ayuda');
  });

  it('`//` manda una barra literal', () => {
    // Sin esto no habría forma de escribirle al agente un texto que empiece
    // con barra.
    const accion = interpretarLinea('//ayuda', contexto);

    expect(accion).toEqual({
      tipo: 'mensaje',
      mensaje: expect.objectContaining({ tipo: 'texto', texto: '/ayuda' }),
    });
  });

  it('cada mensaje sale con el id que le dieron', () => {
    const accion = interpretarLinea('hola', { ...contexto, waMessageId: 'sim-1-7' });

    expect(accion).toEqual({
      tipo: 'mensaje',
      mensaje: expect.objectContaining({ waMessageId: 'sim-1-7' }),
    });
  });
});

describe('TEXTO_AYUDA', () => {
  it('nombra todos los comandos que el simulador acepta', () => {
    // Un comando que existe y no está en la ayuda es un comando que nadie usa.
    for (const comando of [
      '/salir',
      '/ayuda',
      '/audio',
      '/imagen',
      '/sticker',
      '/boton',
      '/lista',
    ]) {
      expect(TEXTO_AYUDA).toContain(comando);
    }
  });

  it('no nombra comandos que no existen', () => {
    // El complemento: un comando en la ayuda que el simulador no reconoce es
    // peor que uno que falta, porque manda a escribir algo que no anda. Se
    // acepta que pida argumentos; lo que no se acepta es que no exista.
    const nombrados = TEXTO_AYUDA.match(/\/[a-z]+/g) ?? [];
    expect(nombrados.length).toBeGreaterThan(0);

    for (const comando of new Set(nombrados)) {
      const accion = interpretarLinea(comando, contexto);
      const queja = accion.tipo === 'error' ? accion.texto : '';

      expect(queja).not.toContain('No conozco');
    }
  });
});

describe('lectorDeLineas', () => {
  /** Lo mínimo que hace `readline`: emitir `line` y `close`. */
  function fuenteFalsa() {
    const escuchas = new Map<string, ((linea: string) => void)[]>();

    return {
      on(evento: string, escucha: (linea: string) => void) {
        escuchas.set(evento, [...(escuchas.get(evento) ?? []), escucha]);
        return this;
      },
      emitir(evento: string, linea = '') {
        for (const escucha of escuchas.get(evento) ?? []) escucha(linea);
      },
    };
  }

  it('entrega las líneas en orden', async () => {
    const fuente = fuenteFalsa();
    const proxima = lectorDeLineas(fuente);

    fuente.emitir('line', 'primera');
    fuente.emitir('line', 'segunda');

    expect(await proxima()).toBe('primera');
    expect(await proxima()).toBe('segunda');
  });

  it('no pierde las que llegan mientras se atiende otra', async () => {
    // El motivo de existir de esta función: con `stdin` redirigido llegan todas
    // de golpe, y sin cola se contestaría solo la primera.
    const fuente = fuenteFalsa();
    const proxima = lectorDeLineas(fuente);

    for (const linea of ['una', 'dos', 'tres']) fuente.emitir('line', linea);

    expect([await proxima(), await proxima(), await proxima()]).toEqual(['una', 'dos', 'tres']);
  });

  it('cerrada y sin nada pendiente, se termina', async () => {
    const fuente = fuenteFalsa();
    const proxima = lectorDeLineas(fuente);

    fuente.emitir('close');

    expect(await proxima()).toBeNull();
  });

  it('lo que llegó antes del cierre se entrega igual', async () => {
    // Si no, el último mensaje de un archivo redirigido se perdería.
    const fuente = fuenteFalsa();
    const proxima = lectorDeLineas(fuente);

    fuente.emitir('line', 'última');
    fuente.emitir('close');

    expect(await proxima()).toBe('última');
    expect(await proxima()).toBeNull();
  });

  it('el cierre despierta al que estaba esperando', async () => {
    // El caso de Ctrl+D con el prompt esperando. Sin esto el simulador se
    // quedaría colgado en vez de cerrar las conexiones y salir.
    const fuente = fuenteFalsa();
    const proxima = lectorDeLineas(fuente);

    const esperando = proxima();
    await Promise.resolve();
    fuente.emitir('close');

    expect(await esperando).toBeNull();
  });

  it('si todavía no hay nada, espera', async () => {
    const fuente = fuenteFalsa();
    const proxima = lectorDeLineas(fuente);

    let resuelta = false;
    const esperando = proxima().then((linea) => {
      resuelta = true;
      return linea;
    });
    await Promise.resolve();
    expect(resuelta).toBe(false);

    fuente.emitir('line', 'por fin');

    expect(await esperando).toBe('por fin');
  });
});

describe('elegirBarberia', () => {
  const unica = [{ id: 'brb-1', nombre: 'Barbería del piloto' }];
  const varias = [...unica, { id: 'brb-2', nombre: 'La otra' }];

  it('con una sola barbería no hace falta elegir', () => {
    expect(elegirBarberia(unica, null)).toEqual({ ok: true, barberia: unica[0] });
  });

  it('con varias pide cuál, y las lista', () => {
    const elegida = elegirBarberia(varias, null);

    expect(elegida.ok).toBe(false);
    if (elegida.ok) return;
    expect(elegida.error).toContain('--barberia');
    expect(elegida.error).toContain('brb-1');
    expect(elegida.error).toContain('brb-2');
  });

  it('con el id pedido devuelve esa, aunque haya varias', () => {
    expect(elegirBarberia(varias, 'brb-2')).toEqual({ ok: true, barberia: varias[1] });
  });

  it('un id que no existe lo dice', () => {
    const elegida = elegirBarberia(varias, 'brb-9');

    expect(elegida.ok).toBe(false);
    if (elegida.ok) return;
    expect(elegida.error).toContain('brb-9');
  });

  it('sin ninguna barbería manda a correr el seed', () => {
    const elegida = elegirBarberia([], null);

    expect(elegida.ok).toBe(false);
    if (elegida.ok) return;
    expect(elegida.error).toContain('prisma:seed');
  });
});
