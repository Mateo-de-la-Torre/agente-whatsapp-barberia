import 'dotenv/config';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ResultadoDeSincronizacion } from '../../src/calendar/sincronizar';
import {
  NOMBRE_JOB_ACTUALIZAR,
  NOMBRE_JOB_BORRAR,
  NOMBRE_JOB_CREAR,
  NOMBRE_JOB_SINCRONIZAR,
  cerrarColaCalendario,
  colaCalendario,
  encolarActualizacion,
  encolarBorrado,
  encolarCreacion,
  encolarSincronizacion,
  registrarRepetibles,
} from '../../src/calendar/cola';
import {
  cerrarWorkerCalendario,
  crearWorkerCalendario,
  manejarActualizacion,
  manejarBorrado,
  manejarCreacion,
  manejarSincronizacion,
  type PuertosDelCalendario,
} from '../../src/calendar/worker';
import { redis } from '../../src/db/redis';

/**
 * El worker del calendario (C14, D12).
 *
 * Es el que convierte un job de la cola en un ciclo de relectura. Corre en el
 * proceso del servidor por ahora, como `crearWorkerBandeja`.
 *
 * El ciclo es un **doble**: qué hace la sincronización no es asunto de este
 * archivo —lo prueba `sincronizar.test.ts` contra Postgres—, y entra por
 * parámetro justamente para que acá no haga falta ni una variable de entorno de
 * Google puesta.
 */
let hayRedis = false;

const BARBERIA = 'c14w-brb';
const TURNO = 'c17w-trn-0001';
const EVENTO = 'evt-escrito';
const DIEZ_MINUTOS_MS = 10 * 60 * 1000;

/**
 * El nombre que esta cola **no** tiene.
 *
 * Antes acá iba el nombre del próximo job sin implementar —`crear` hasta C17,
 * `actualizar` hasta C18, `borrar` hasta C19— y cada vez que ese job se
 * implementaba el test pasaba a ejercitar la rama nueva con el `data`
 * equivocado, verde por otro motivo. Con los cuatro nombres puestos ya no
 * quedaba ninguno, así que va uno inventado **y la afirmación que lo mantiene
 * inventado**: el día que alguien implemente un job con este nombre, el test
 * falla en el momento en vez de seguir pasando por otra cosa.
 */
const NOMBRE_QUE_NO_EXISTE = 'un-nombre-que-esta-cola-no-tiene';

function resumen(cuentas: Partial<ResultadoDeSincronizacion> = {}): ResultadoDeSincronizacion {
  return {
    desde: new Date('2027-01-01T00:00:00.000Z'),
    hasta: new Date('2027-01-16T00:00:00.000Z'),
    calendarios: 2,
    eventos: 12,
    intervalos: 5,
    instantes: 40,
    borrados: 18,
    insertados: 40,
    colisiones: 3,
    ...cuentas,
  };
}

type Sincronizar = PuertosDelCalendario['sincronizar'];
type CrearEvento = PuertosDelCalendario['crearEvento'];
type ActualizarEvento = PuertosDelCalendario['actualizarEvento'];
type BorrarEvento = PuertosDelCalendario['borrarEvento'];

/** El doble, con el tipo del mock conservado: hay tests que miran sus llamadas. */
function sincronizacionFalsa() {
  return vi.fn<Sincronizar>(async () => resumen());
}

/** El otro doble: la escritura del espejo, que tampoco es asunto de este archivo. */
function creacionFalsa() {
  return vi.fn<CrearEvento>(async () => ({ escrito: 'nuevo', eventId: EVENTO }));
}

function actualizacionFalsa() {
  return vi.fn<ActualizarEvento>(async () => ({ actualizado: true, eventId: EVENTO }));
}

function borradoFalso() {
  return vi.fn<BorrarEvento>(async () => ({ borrado: 'si', eventId: EVENTO }));
}

function puertos(
  sincronizar: Sincronizar = sincronizacionFalsa(),
  crearEvento: CrearEvento = creacionFalsa(),
  actualizarEvento: ActualizarEvento = actualizacionFalsa(),
  borrarEvento: BorrarEvento = borradoFalso(),
): PuertosDelCalendario {
  return { sincronizar, crearEvento, actualizarEvento, borrarEvento };
}

/** El instante con el que se llamó al ciclo, que es lo que varios tests afirman. */
function instanteRecibido(sincronizar: ReturnType<typeof sincronizacionFalsa>): Date {
  const args = sincronizar.mock.calls[0]?.[0];
  if (args === undefined) throw new Error('El ciclo no se llamó ni una vez.');
  return args.ahora;
}

beforeAll(async () => {
  try {
    await redis.ping();
    hayRedis = true;
  } catch {
    // Sin Redis: los tests que lo necesitan se saltean solos.
  }
}, 20000);

afterEach(async () => {
  vi.restoreAllMocks();
  if (!hayRedis) return;
  // El worker primero: obliterar una cola con un worker encima falla.
  await cerrarWorkerCalendario();
  await colaCalendario().obliterate({ force: true });
});

afterAll(async () => {
  await cerrarColaCalendario();
  await redis.quit().catch(() => redis.disconnect());
});

function pruebaConRedis(nombre: string, fn: () => Promise<void>, timeout?: number) {
  it(
    nombre,
    async (ctx) => {
      if (!hayRedis) ctx.skip('no hay Redis: levantalo con `docker compose up -d`');
      await fn();
    },
    timeout,
  );
}

describe('worker.ts', () => {
  describe('un ciclo', () => {
    it('corre la sincronización de la barbería del job', async () => {
      const sincronizar = sincronizacionFalsa();

      await manejarSincronizacion(BARBERIA, puertos(sincronizar));

      expect(sincronizar).toHaveBeenCalledTimes(1);
      expect(sincronizar).toHaveBeenCalledWith(expect.objectContaining({ barberiaId: BARBERIA }));
    });

    it('el instante sale del reloj, no del job', async () => {
      // La ventana es `[ahora, ahora + ventanaSincronizacionDias)` y el `ahora`
      // que vale es el de **cuando el ciclo corre**. El job no lo lleva, así que
      // acá solo queda afirmar que el que llega es de ahora.
      const sincronizar = sincronizacionFalsa();

      await manejarSincronizacion(BARBERIA, puertos(sincronizar));

      expect(Math.abs(instanteRecibido(sincronizar).getTime() - Date.now())).toBeLessThan(1000);
    });

    it('registra el resumen: es lo único que dice si el ciclo está corriendo', async () => {
      // `sincronizarCalendario` devuelve las cuentas y **no loguea** a propósito
      // (C11): el que las registra es este worker.
      const registro = vi.spyOn(console, 'log').mockImplementation(() => {});

      await manejarSincronizacion(BARBERIA, puertos());

      expect(registro).toHaveBeenCalledTimes(1);
      const linea = String(registro.mock.calls[0]?.[0]);
      expect(linea).toContain(BARBERIA);
      expect(linea).toContain('12 eventos');
      expect(linea).toContain('40 instantes');
      expect(linea).toContain('3 colisiones');
    });

    it('lo que tira la sincronización se propaga', async () => {
      // Nada se atrapa: así el job queda en los fallidos, que es donde se ve, y
      // BullMQ lo reintenta. Atraparlo acá sería un ciclo que falla en silencio
      // y una ventana de bloques vieja sin que nada lo diga.
      const sincronizar = vi.fn<PuertosDelCalendario['sincronizar']>(async () => {
        throw new Error('Google contestó 503.');
      });

      await expect(manejarSincronizacion(BARBERIA, puertos(sincronizar))).rejects.toThrow(/503/);
    });
  });

  describe('contra la cola de verdad', () => {
    pruebaConRedis(
      'el worker toma lo que se encoló y corre el ciclo',
      async () => {
        const sincronizar = sincronizacionFalsa();
        crearWorkerCalendario(puertos(sincronizar));

        await encolarSincronizacion(BARBERIA);

        await vi.waitFor(() => expect(sincronizar).toHaveBeenCalledTimes(1), {
          timeout: 10_000,
          interval: 50,
        });
        expect(sincronizar).toHaveBeenCalledWith(expect.objectContaining({ barberiaId: BARBERIA }));
      },
      20_000,
    );

    pruebaConRedis(
      'el repetible hace correr el ciclo solo, sin que nadie encole (RF-6.1)',
      async () => {
        // El circuito que la tarea viene a cerrar: nadie llama a `encolar`. Lo
        // único que hay es la frecuencia de la columna, y el ciclo corre igual
        // —"de forma periódica, y no una sola vez al arrancar"—. Va con un
        // segundo porque los 120 del piloto no caben en un test; que el número
        // salga de la columna lo fija `cola.test.ts`.
        const sincronizar = sincronizacionFalsa();
        crearWorkerCalendario(puertos(sincronizar));

        await registrarRepetibles([{ id: BARBERIA, sincronizacionSegundos: 1 }]);

        await vi.waitFor(() => expect(sincronizar).toHaveBeenCalledTimes(1), {
          timeout: 10_000,
          interval: 50,
        });
        expect(sincronizar).toHaveBeenCalledWith(expect.objectContaining({ barberiaId: BARBERIA }));
      },
      20_000,
    );

    pruebaConRedis(
      'un job programado hace rato sincroniza desde ahora y no desde entonces',
      async () => {
        // El caso que el job sin instante resuelve: un repetible que se programó
        // y esperó —worker ocupado, proceso que recién levanta, un reintento—.
        // Si el ciclo tomara la hora del job, la ventana saldría corrida hacia
        // atrás y el final del rango quedaría sin cerrar.
        const programado = Date.now() - DIEZ_MINUTOS_MS;
        const sincronizar = sincronizacionFalsa();
        crearWorkerCalendario(puertos(sincronizar));

        await colaCalendario().add(
          NOMBRE_JOB_SINCRONIZAR,
          { barberiaId: BARBERIA },
          { timestamp: programado },
        );

        await vi.waitFor(() => expect(sincronizar).toHaveBeenCalledTimes(1), {
          timeout: 10_000,
          interval: 50,
        });
        const recibido = instanteRecibido(sincronizar);
        expect(recibido.getTime()).toBeGreaterThan(programado + DIEZ_MINUTOS_MS / 2);
        expect(Math.abs(recibido.getTime() - Date.now())).toBeLessThan(1000);
      },
      20_000,
    );

    pruebaConRedis(
      'un nombre de job que el worker no conoce falla, y el mensaje lo nombra',
      async () => {
        // Quedan `actualizar` y `borrar` (C18 y C19). Un worker que ignorara en
        // silencio el nombre que no conoce haría que esos jobs no corran nunca y
        // nada lo diría: tirar los deja en los fallidos.
        const sincronizar = sincronizacionFalsa();
        const crearEvento = creacionFalsa();
        const actualizarEvento = actualizacionFalsa();
        const borrarEvento = borradoFalso();
        const worker = crearWorkerCalendario(
          puertos(sincronizar, crearEvento, actualizarEvento, borrarEvento),
        );
        // Se esperan los **dos** desenlaces y no solo el fallo: un worker que
        // ignore el nombre desconocido termina el job bien, y así este test se
        // cae enseguida en vez de agotar su tiempo.
        const desenlace = new Promise<{ estado: string; mensaje: string }>((resolver) => {
          worker.on('failed', (_job, error) =>
            resolver({ estado: 'fallo', mensaje: error.message }),
          );
          worker.on('completed', () => resolver({ estado: 'listo', mensaje: '' }));
        });

        // El nombre inventado, y la afirmación que lo mantiene inventado: los
        // cuatro nombres de la cola están implementados, así que ya no se puede
        // tomar prestado el del próximo job (ver NOMBRE_QUE_NO_EXISTE).
        expect([
          NOMBRE_JOB_SINCRONIZAR,
          NOMBRE_JOB_CREAR,
          NOMBRE_JOB_ACTUALIZAR,
          NOMBRE_JOB_BORRAR,
        ]).not.toContain(NOMBRE_QUE_NO_EXISTE);

        await colaCalendario().add(NOMBRE_QUE_NO_EXISTE, { turnoId: TURNO });

        const { estado, mensaje } = await desenlace;
        expect(estado).toBe('fallo');
        expect(mensaje).toContain(NOMBRE_QUE_NO_EXISTE);
        expect(sincronizar).not.toHaveBeenCalled();
        expect(crearEvento).not.toHaveBeenCalled();
        expect(actualizarEvento).not.toHaveBeenCalled();
        expect(borrarEvento).not.toHaveBeenCalled();
      },
      20_000,
    );

    pruebaConRedis(
      'dos barberías se atienden a la vez: una lenta no tapa a la otra',
      async () => {
        // Un ciclo es casi todo espera —Google, Postgres—, así que de a uno una
        // barbería lenta haría esperar a todas las demás.
        let soltar = () => {};
        const trabando = new Promise<void>((listo) => {
          soltar = listo;
        });
        const sincronizar = vi.fn<PuertosDelCalendario['sincronizar']>(async ({ barberiaId }) => {
          if (barberiaId === BARBERIA) await trabando;
          return resumen();
        });
        crearWorkerCalendario(puertos(sincronizar));

        await encolarSincronizacion(BARBERIA);
        await encolarSincronizacion('c14w-otra');

        await vi.waitFor(() => expect(sincronizar).toHaveBeenCalledTimes(2), {
          timeout: 10_000,
          interval: 50,
        });
        soltar();
      },
      20_000,
    );
  });

  describe('el worker', () => {
    pruebaConRedis('es uno solo para todo el proceso', async () => {
      // `new Worker()` abre el socket en el constructor y se pone a consumir: uno
      // por llamada serían dos workers peleando por la misma cola.
      expect(crearWorkerCalendario(puertos())).toBe(crearWorkerCalendario(puertos()));
    });

    pruebaConRedis(
      'cerrarlo cierra también su conexión',
      async () => {
        // `close()` de BullMQ no cierra la conexión que recibió, porque no es
        // suya (medido en T26 con la cola). Se cuenta contra Redis y no con el
        // `status` de ioredis, que pasa a `end` recién cuando el socket cierra.
        const clientes = async () =>
          String(await redis.client('LIST'))
            .trim()
            .split('\n').length;
        const base = await clientes();
        const worker = crearWorkerCalendario(puertos());
        await worker.waitUntilReady();
        await vi.waitFor(async () => expect(await clientes()).toBeGreaterThan(base));

        await cerrarWorkerCalendario();

        await vi.waitFor(async () => expect(await clientes()).toBe(base), {
          timeout: 10_000,
          interval: 50,
        });
      },
      20_000,
    );

    pruebaConRedis(
      'cerrarlo dos veces no revienta, y deja volver a crearlo',
      async () => {
        crearWorkerCalendario(puertos());

        await cerrarWorkerCalendario();
        await cerrarWorkerCalendario();

        expect(() => crearWorkerCalendario(puertos())).not.toThrow();
      },
      20_000,
    );

    it('cerrar un worker que nunca se creó no es un error', async () => {
      // Pasa en el apagado de un proceso que levantó y se cayó enseguida.
      await cerrarWorkerCalendario();

      await expect(cerrarWorkerCalendario()).resolves.toBeUndefined();
    });
  });

  describe('un evento del espejo (C17)', () => {
    it('escribe el evento del turno del job', async () => {
      const crearEvento = creacionFalsa();

      await manejarCreacion(TURNO, puertos(sincronizacionFalsa(), crearEvento));

      expect(crearEvento).toHaveBeenCalledTimes(1);
      expect(crearEvento).toHaveBeenCalledWith({ turnoId: TURNO });
    });

    it('registra lo que pasó: es lo único que dice si el espejo funciona', async () => {
      const registro = vi.spyOn(console, 'log').mockImplementation(() => {});

      await manejarCreacion(TURNO, puertos());

      expect(registro).toHaveBeenCalledTimes(1);
      const linea = String(registro.mock.calls[0]?.[0]);
      expect(linea).toContain(TURNO);
      expect(linea).toContain(EVENTO);
    });

    it('y también cuando no escribió nada, con el motivo adentro', async () => {
      // El piloto hasta C22: sin calendario de escritura el job es un no-op, y
      // un no-op callado sería indistinguible de un espejo que funciona.
      const registro = vi.spyOn(console, 'log').mockImplementation(() => {});
      const crearEvento = vi.fn<CrearEvento>(async () => ({
        escrito: 'no',
        motivo: 'sin-calendario-de-escritura',
      }));

      await manejarCreacion(TURNO, puertos(sincronizacionFalsa(), crearEvento));

      const linea = String(registro.mock.calls[0]?.[0]);
      expect(linea).toContain('sin-calendario-de-escritura');
    });

    it('lo que tira la escritura se propaga: el job tiene que quedar en los fallidos', async () => {
      const crearEvento = vi.fn<CrearEvento>(async () => {
        throw new Error('Google no contesta');
      });

      await expect(
        manejarCreacion(TURNO, puertos(sincronizacionFalsa(), crearEvento)),
      ).rejects.toThrow('Google no contesta');
    });

    pruebaConRedis(
      'el circuito completo: encolarCreacion lo hace correr (RF-2.1)',
      async () => {
        const crearEvento = creacionFalsa();
        vi.spyOn(console, 'log').mockImplementation(() => {});
        crearWorkerCalendario(puertos(sincronizacionFalsa(), crearEvento));

        await encolarCreacion(TURNO);

        await vi.waitFor(() => expect(crearEvento).toHaveBeenCalledWith({ turnoId: TURNO }), {
          timeout: 10_000,
          interval: 50,
        });
      },
      20_000,
    );
  });

  describe('el título que se reescribe (C18)', () => {
    it('actualiza el evento del turno del job', async () => {
      const actualizarEvento = actualizacionFalsa();

      await manejarActualizacion(
        TURNO,
        puertos(sincronizacionFalsa(), creacionFalsa(), actualizarEvento),
      );

      expect(actualizarEvento).toHaveBeenCalledTimes(1);
      expect(actualizarEvento).toHaveBeenCalledWith({ turnoId: TURNO });
    });

    it('registra lo que pasó, con el evento adentro', async () => {
      const registro = vi.spyOn(console, 'log').mockImplementation(() => {});

      await manejarActualizacion(TURNO, puertos());

      expect(registro).toHaveBeenCalledTimes(1);
      const linea = String(registro.mock.calls[0]?.[0]);
      expect(linea).toContain(TURNO);
      expect(linea).toContain(EVENTO);
    });

    it('y también cuando no actualizó nada, con el motivo', async () => {
      const registro = vi.spyOn(console, 'log').mockImplementation(() => {});
      const actualizarEvento = vi.fn<ActualizarEvento>(async () => ({
        actualizado: false,
        motivo: 'turno-no-confirmado',
      }));

      await manejarActualizacion(
        TURNO,
        puertos(sincronizacionFalsa(), creacionFalsa(), actualizarEvento),
      );

      expect(String(registro.mock.calls[0]?.[0])).toContain('turno-no-confirmado');
    });

    pruebaConRedis(
      'el circuito completo: encolarActualizacion lo hace correr (RF-2.3)',
      async () => {
        const actualizarEvento = actualizacionFalsa();
        vi.spyOn(console, 'log').mockImplementation(() => {});
        crearWorkerCalendario(puertos(sincronizacionFalsa(), creacionFalsa(), actualizarEvento));

        await encolarActualizacion(TURNO);

        await vi.waitFor(() => expect(actualizarEvento).toHaveBeenCalledWith({ turnoId: TURNO }), {
          timeout: 10_000,
          interval: 50,
        });
      },
      20_000,
    );
  });

  describe('el evento que desaparece (C19)', () => {
    it('borra el evento del turno del job', async () => {
      const borrarEvento = borradoFalso();

      await manejarBorrado(
        TURNO,
        puertos(sincronizacionFalsa(), creacionFalsa(), actualizacionFalsa(), borrarEvento),
      );

      expect(borrarEvento).toHaveBeenCalledTimes(1);
      expect(borrarEvento).toHaveBeenCalledWith({ turnoId: TURNO });
    });

    it('registra lo que pasó, con el evento adentro', async () => {
      const registro = vi.spyOn(console, 'log').mockImplementation(() => {});

      await manejarBorrado(TURNO, puertos());

      expect(registro).toHaveBeenCalledTimes(1);
      const linea = String(registro.mock.calls[0]?.[0]);
      expect(linea).toContain(TURNO);
      expect(linea).toContain(EVENTO);
    });

    it('y también cuando no borró nada, con el motivo', async () => {
      const registro = vi.spyOn(console, 'log').mockImplementation(() => {});
      const borrarEvento = vi.fn<BorrarEvento>(async () => ({
        borrado: 'no',
        motivo: 'nunca-hubo-evento',
      }));

      await manejarBorrado(
        TURNO,
        puertos(sincronizacionFalsa(), creacionFalsa(), actualizacionFalsa(), borrarEvento),
      );

      expect(String(registro.mock.calls[0]?.[0])).toContain('nunca-hubo-evento');
    });

    it('lo que tira el borrado se propaga: el job queda en los fallidos', async () => {
      const borrarEvento = vi.fn<BorrarEvento>(async () => {
        throw new Error('Google no contesta');
      });

      await expect(
        manejarBorrado(
          TURNO,
          puertos(sincronizacionFalsa(), creacionFalsa(), actualizacionFalsa(), borrarEvento),
        ),
      ).rejects.toThrow('Google no contesta');
    });

    pruebaConRedis(
      'el circuito completo: encolarBorrado lo hace correr (RF-2.4)',
      async () => {
        const borrarEvento = borradoFalso();
        vi.spyOn(console, 'log').mockImplementation(() => {});
        crearWorkerCalendario(
          puertos(sincronizacionFalsa(), creacionFalsa(), actualizacionFalsa(), borrarEvento),
        );

        await encolarBorrado(TURNO);

        await vi.waitFor(() => expect(borrarEvento).toHaveBeenCalledWith({ turnoId: TURNO }), {
          timeout: 10_000,
          interval: 50,
        });
      },
      20_000,
    );
  });
});
