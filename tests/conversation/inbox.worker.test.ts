import 'dotenv/config';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { anotarEnBandeja, leerPendientes } from '../../src/conversation/bandeja';
import {
  cerrarWorkerBandeja,
  crearWorkerBandeja,
  hayQueEsperar,
  manejarJob,
  procesarBandeja,
  TOPE_JUNTAR_MS,
  type PuertosDeLaBandeja,
} from '../../src/conversation/inbox.worker';
import { cerrarColaBandeja, encolar, VENTANA_JUNTAR_MS } from '../../src/conversation/inbox.queue';
import {
  agregarDelCliente,
  agregarLlamada,
  leerHistorial,
  type EntradaDelHistorial,
} from '../../src/conversation/historial';
import { liberarLock, tomarLock } from '../../src/conversation/lock';
import { redis } from '../../src/db/redis';
import type { ClaveConversacion, MensajeEntranteNormalizado } from '../../src/types';

/**
 * El worker de la bandeja (caso límite de los mensajes seguidos).
 *
 * Es el que cierra el circuito: toma el lock de la conversación, junta lo que
 * quedó pendiente y dispara **un** ciclo. Lo que se prueba acá es justamente lo
 * que ningún módulo suelto podía probar: que tres mensajes seguidos no produzcan
 * tres respuestas.
 *
 * Contra un Redis de verdad, con el lock y la cola de verdad. El ciclo es un
 * doble: qué contesta el agente no es asunto de este archivo.
 */
let hayRedis = false;

const PREFIJO = 'test-worker-';
const BARBERIA = `${PREFIJO}brb`;
const TELEFONO = '543415556001';
const clave = (telefono = TELEFONO): ClaveConversacion => ({ barberiaId: BARBERIA, telefono });

const base = { phoneNumberId: '111', telefono: TELEFONO, enviadoEn: null };

function texto(waMessageId: string, cuerpo = 'hola'): MensajeEntranteNormalizado {
  return { ...base, waMessageId, tipo: 'texto', texto: cuerpo } as MensajeEntranteNormalizado;
}

/** Una respuesta de botón, que es la que trae el `id` que resuelve T45. */
function boton(waMessageId: string, idRespuesta: string): MensajeEntranteNormalizado {
  return { ...base, waMessageId, tipo: 'boton', idRespuesta, titulo: 'lo que vio' };
}

/**
 * Corre el reloj de lo pendiente para atrás, como si el job recién despertara.
 *
 * En producción el job siempre llega **después** de la ventana, porque sale a la
 * cola con cuatro segundos de `delay`. Acá los mensajes se anotan y se atiende
 * en el mismo milisegundo, así que sin esto todos los tests cazarían la ventana
 * abierta. Envejecer el pendiente es más fiel que apagar la espera: lo que se
 * prueba sigue siendo el código de producción.
 */
async function comoSiYaHubieraEsperado(c: ClaveConversacion = clave()): Promise<void> {
  const k = `pend:${c.barberiaId}:${c.telefono}`;
  const crudos = await redis.lrange(k, 0, -1);
  if (crudos.length === 0) return;

  const viejos = crudos.map((crudo) => {
    const pendiente = JSON.parse(crudo) as Record<string, unknown>;
    return JSON.stringify({ ...pendiente, recibidoEn: Date.now() - VENTANA_JUNTAR_MS });
  });
  await redis.del(k);
  await redis.rpush(k, ...viejos);
}

/** Un ciclo que no hace nada, y anota con qué lo llamaron. */
function cicloFalso() {
  return vi.fn<PuertosDeLaBandeja['correrCiclo']>(async () => {});
}

function puertos(correrCiclo = cicloFalso()): PuertosDeLaBandeja {
  return { correrCiclo };
}

async function limpiar() {
  const claves = await redis.keys(`*${PREFIJO}*`);
  const mensajes = [
    ...(await redis.keys('msg:wamid.w*')),
    ...(await redis.keys('recibido:wamid.w*')),
  ];
  const cola = await redis.keys('bull:bandeja:*');
  if (claves.length > 0) await redis.del(...claves);
  if (mensajes.length > 0) await redis.del(...mensajes);
  if (cola.length > 0) await redis.del(...cola);
}

beforeAll(async () => {
  try {
    await redis.ping();
    hayRedis = true;
  } catch {
    /* sin Redis: cada test se saltea solo */
  }
});

beforeEach(async () => {
  if (hayRedis) await limpiar();
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (hayRedis) await cerrarWorkerBandeja();
});

afterAll(async () => {
  if (hayRedis) {
    await cerrarColaBandeja();
    await limpiar();
    redis.disconnect();
  }
});

function prueba(nombre: string, fn: () => Promise<void>, timeout?: number) {
  it(
    nombre,
    async (ctx) => {
      if (!hayRedis) ctx.skip('no hay Redis: levantalo con `docker compose up -d`');
      await fn();
    },
    timeout,
  );
}

describe('inbox.worker.ts', () => {
  describe('lo que la tarea pide', () => {
    prueba(
      'tres mensajes seguidos producen dos respuestas, no tres, y el tercer job no hace nada',
      async () => {
        // La ráfaga: tres mensajes y tres jobs (T26: un job por mensaje, porque
        // colapsarlos por conversación perdería el que llega con el job activo).
        // El tercero entra mientras el primer ciclo está contestando, que es el
        // caso que produce la segunda respuesta.
        const correrCiclo = vi.fn<PuertosDeLaBandeja['correrCiclo']>(async () => {
          if (correrCiclo.mock.calls.length === 1)
            await anotarEnBandeja(clave(), texto('wamid.w3'));
        });

        await anotarEnBandeja(clave(), texto('wamid.w1'));
        await anotarEnBandeja(clave(), texto('wamid.w2'));

        const uno = await procesarBandeja(clave(), puertos(correrCiclo));
        const dos = await procesarBandeja(clave(), puertos(correrCiclo));
        const tres = await procesarBandeja(clave(), puertos(correrCiclo));

        expect(correrCiclo).toHaveBeenCalledTimes(2);
        expect(uno).toEqual({ estado: 'procesado', mensajes: 2 });
        expect(dos).toEqual({ estado: 'procesado', mensajes: 1 });
        expect(tres).toEqual({ estado: 'sin_pendientes' });
      },
    );

    prueba('si los tres llegaron antes del primer job, se contesta una sola vez', async () => {
      // Es lo que pide la spec para el caso límite: "se procesan en orden y se
      // responde una sola vez con el contexto completo".
      const correrCiclo = cicloFalso();
      await anotarEnBandeja(clave(), texto('wamid.w1', 'hola'));
      await anotarEnBandeja(clave(), texto('wamid.w2', 'quiero un corte'));
      await anotarEnBandeja(clave(), texto('wamid.w3', 'el sábado'));

      const uno = await procesarBandeja(clave(), puertos(correrCiclo));
      const dos = await procesarBandeja(clave(), puertos(correrCiclo));
      const tres = await procesarBandeja(clave(), puertos(correrCiclo));

      expect(correrCiclo).toHaveBeenCalledTimes(1);
      expect(uno).toEqual({ estado: 'procesado', mensajes: 3 });
      expect([dos, tres]).toEqual([{ estado: 'sin_pendientes' }, { estado: 'sin_pendientes' }]);
      // Y el ciclo tiene los tres mensajes para contestar, en orden.
      const { mensajes } = await leerHistorial(clave());
      expect(mensajes.map((m) => m.texto)).toEqual(['hola', 'quiero un corte', 'el sábado']);
    });
  });

  describe('procesarBandeja', () => {
    prueba('un job sin nada pendiente no dispara ciclo', async () => {
      const correrCiclo = cicloFalso();

      expect(await procesarBandeja(clave(), puertos(correrCiclo))).toEqual({
        estado: 'sin_pendientes',
      });
      expect(correrCiclo).not.toHaveBeenCalled();
    });

    prueba('el ciclo recibe la conversación del job', async () => {
      const correrCiclo = cicloFalso();
      await anotarEnBandeja(clave(), texto('wamid.w1'));

      await procesarBandeja(clave(), puertos(correrCiclo));

      expect(correrCiclo).toHaveBeenCalledWith(
        { barberiaId: BARBERIA, telefono: TELEFONO },
        expect.objectContaining({ sesionNueva: true, ahora: expect.any(Date) }),
      );
    });

    prueba('la sesión es nueva si lo era para alguno de los mensajes juntados', async () => {
      // El primero de una ráfaga arranca la sesión y los otros no: si el ciclo
      // mirara solo el último, los contadores no se resetearían nunca.
      const correrCiclo = cicloFalso();
      await anotarEnBandeja(clave(), texto('wamid.w1'));
      await anotarEnBandeja(clave(), texto('wamid.w2'));

      await procesarBandeja(clave(), puertos(correrCiclo));

      expect(correrCiclo.mock.calls[0]?.[1].sesionNueva).toBe(true);
    });

    prueba('la sesión no es nueva si ninguno lo era', async () => {
      const correrCiclo = cicloFalso();
      await anotarEnBandeja(clave(), texto('wamid.w1'));
      await procesarBandeja(clave(), puertos(correrCiclo));
      await anotarEnBandeja(clave(), texto('wamid.w2'));

      await procesarBandeja(clave(), puertos(correrCiclo));

      expect(correrCiclo.mock.calls[1]?.[1].sesionNueva).toBe(false);
    });

    prueba('el id del botón llega al ciclo', async () => {
      const correrCiclo = cicloFalso();
      await anotarEnBandeja(clave(), boton('wamid.w1', 'confirmar'));

      await procesarBandeja(clave(), puertos(correrCiclo));

      expect(correrCiclo.mock.calls[0]?.[1].idRespuesta).toBe('confirmar');
    });

    prueba('de lo que se juntó vale el id del último', async () => {
      // Dos botones seguidos: el cliente cambió de idea antes de que el ciclo
      // llegara. Vale el segundo, que es lo último que hizo.
      const correrCiclo = cicloFalso();
      await anotarEnBandeja(clave(), boton('wamid.w1', 'confirmar'));
      await anotarEnBandeja(clave(), boton('wamid.w2', 'cambiar'));

      await procesarBandeja(clave(), puertos(correrCiclo));

      expect(correrCiclo.mock.calls[0]?.[1].idRespuesta).toBe('cambiar');
    });

    prueba('un botón y después texto no es un atajo', async () => {
      // **El caso que importa**, y cae del lado seguro. Si tocó "Confirmar" y
      // después escribió algo, lo que escribió puede cambiar lo que el botón
      // significaba, así que no se atajea: decide Claude, que ve las dos cosas
      // en el historial. Al revés de `sesionNueva`, que mira si **alguno** la
      // tenía, acá mira solo el último, y por eso son dos líneas distintas.
      const correrCiclo = cicloFalso();
      await anotarEnBandeja(clave(), boton('wamid.w1', 'confirmar'));
      await anotarEnBandeja(clave(), texto('wamid.w2', 'pero mejor a la tarde'));

      await procesarBandeja(clave(), puertos(correrCiclo));

      expect(correrCiclo.mock.calls[0]?.[1].idRespuesta).toBeNull();
      // Y la señal de sesión sigue mirando a todos: no se contagiaron.
      expect(correrCiclo.mock.calls[0]?.[1].sesionNueva).toBe(true);
    });

    prueba('un texto solo deja el id en null', async () => {
      const correrCiclo = cicloFalso();
      await anotarEnBandeja(clave(), texto('wamid.w1'));

      await procesarBandeja(clave(), puertos(correrCiclo));

      expect(correrCiclo.mock.calls[0]?.[1].idRespuesta).toBeNull();
    });

    prueba('mientras otro worker atiende esa conversación, el job vuelve más tarde', async () => {
      const correrCiclo = cicloFalso();
      await anotarEnBandeja(clave(), texto('wamid.w1'));
      const token = await tomarLock(clave());

      const resultado = await procesarBandeja(clave(), puertos(correrCiclo));

      expect(resultado).toEqual({ estado: 'ocupado' });
      expect(correrCiclo).not.toHaveBeenCalled();
      // Y lo pendiente sigue ahí, esperando al reintento.
      expect(await leerPendientes(clave())).toHaveLength(1);
      await liberarLock(clave(), token as string);
    });

    prueba('dos jobs a la vez: uno atiende y el otro vuelve más tarde', async () => {
      const correrCiclo = cicloFalso();
      await anotarEnBandeja(clave(), texto('wamid.w1'));

      const [uno, dos] = await Promise.all([
        procesarBandeja(clave(), puertos(correrCiclo)),
        procesarBandeja(clave(), puertos(correrCiclo)),
      ]);

      expect(correrCiclo).toHaveBeenCalledTimes(1);
      expect([uno.estado, dos.estado].sort()).toEqual(['ocupado', 'procesado']);
    });

    prueba('dos clientes de la misma barbería se atienden a la vez', async () => {
      // El lock es por conversación y no global (D9): si no, una barbería con
      // dos clientes escribiendo se atiende de a uno.
      const correrCiclo = cicloFalso();
      await anotarEnBandeja(clave('543415556001'), texto('wamid.w1'));
      await anotarEnBandeja(clave('543415556002'), {
        ...texto('wamid.w2'),
        telefono: '543415556002',
      } as MensajeEntranteNormalizado);

      const [uno, dos] = await Promise.all([
        procesarBandeja(clave('543415556001'), puertos(correrCiclo)),
        procesarBandeja(clave('543415556002'), puertos(correrCiclo)),
      ]);

      expect(correrCiclo).toHaveBeenCalledTimes(2);
      expect([uno.estado, dos.estado]).toEqual(['procesado', 'procesado']);
    });

    prueba('el lock se suelta al terminar: el job siguiente puede atender', async () => {
      const correrCiclo = cicloFalso();
      await anotarEnBandeja(clave(), texto('wamid.w1'));
      await procesarBandeja(clave(), puertos(correrCiclo));
      await anotarEnBandeja(clave(), texto('wamid.w2'));

      expect(await procesarBandeja(clave(), puertos(correrCiclo))).toEqual({
        estado: 'procesado',
        mensajes: 1,
      });
    });

    prueba('si el ciclo explota, lo pendiente queda y el lock se suelta', async () => {
      // El job se reintenta (T26: cinco intentos con espera creciente), y para
      // que el reintento sirva el mensaje tiene que seguir estando.
      const correrCiclo = vi.fn<PuertosDeLaBandeja['correrCiclo']>(async () => {
        throw new Error('se cayó el ciclo');
      });
      await anotarEnBandeja(clave(), texto('wamid.w1'));

      await expect(procesarBandeja(clave(), puertos(correrCiclo))).rejects.toThrow(
        'se cayó el ciclo',
      );

      expect(await leerPendientes(clave())).toHaveLength(1);
      // El lock quedó libre: lo prueba que otro job pueda tomarlo enseguida.
      const token = await tomarLock(clave());
      expect(token).not.toBeNull();
      await liberarLock(clave(), token as string);
    });

    prueba('lo pendiente se da por atendido recién cuando el ciclo terminó', async () => {
      // Si se borrara antes y el proceso se cayera a mitad del ciclo, ese
      // mensaje no se contestaría nunca (RNF-2).
      let habiaAlCorrer = 0;
      const correrCiclo = vi.fn<PuertosDeLaBandeja['correrCiclo']>(async () => {
        habiaAlCorrer = (await leerPendientes(clave())).length;
      });
      await anotarEnBandeja(clave(), texto('wamid.w1'));

      await procesarBandeja(clave(), puertos(correrCiclo));

      expect(habiaAlCorrer).toBe(1);
      expect(await leerPendientes(clave())).toHaveLength(0);
    });
  });

  describe('hayQueEsperar: la ventana que junta los mensajes seguidos', () => {
    const AHORA = 1_700_000_000_000;

    /** Un pendiente recibido tantos milisegundos antes de `AHORA`. */
    function recibidoHace(ms: number) {
      return { waMessageId: `wamid.${ms}`, sesionNueva: false, recibidoEn: AHORA - ms };
    }

    it('sin pendientes no hay nada que esperar', () => {
      expect(hayQueEsperar([], AHORA)).toBe(false);
    });

    it('con un mensaje de hace un segundo, espera', () => {
      expect(hayQueEsperar([recibidoHace(1_000)], AHORA)).toBe(true);
    });

    // El borde exacto: cumplida la ventana justa, ya no se espera. Es el momento
    // en que despierta el job de ese mismo mensaje, así que un `>` en vez de un
    // `>=` acá lo haría dormirse para siempre. El caso va contra la constante y
    // no contra un número: la ventana ya se movió una vez (4 s → 10 s → 7 s) y
    // un literal acá lo volvería a dejar mintiendo.
    it('cumplida la ventana justa ya no espera', () => {
      expect(hayQueEsperar([recibidoHace(VENTANA_JUNTAR_MS)], AHORA)).toBe(false);
    });

    it('con uno viejo y uno de hace un segundo, espera: el cliente sigue escribiendo', () => {
      expect(hayQueEsperar([recibidoHace(3_000), recibidoHace(1_000)], AHORA)).toBe(true);
    });

    it('el orden de la lista no cambia la decisión', () => {
      expect(hayQueEsperar([recibidoHace(1_000), recibidoHace(3_000)], AHORA)).toBe(true);
    });

    // El tope, que es lo único que protege al que escribe sin parar: cada
    // mensaje nuevo corre la ventana, y sin esto no recibiría respuesta nunca.
    it('pasado el tope contesta igual, aunque siga escribiendo', () => {
      const pendientes = [recibidoHace(TOPE_JUNTAR_MS + 1), recibidoHace(500)];
      expect(hayQueEsperar(pendientes, AHORA)).toBe(false);
    });

    it('en el tope justo también contesta', () => {
      const pendientes = [recibidoHace(TOPE_JUNTAR_MS), recibidoHace(500)];
      expect(hayQueEsperar(pendientes, AHORA)).toBe(false);
    });

    // Los dos números se mueven juntos, y hasta acá eso vivía solo en un
    // comentario. Con el tope **igual** a la ventana el reinicio deja de existir
    // (el caso de abajo lo demuestra) y con el tope por debajo nunca se espera a
    // nadie. El 2026-12-18 la ventana bajó de 10 s a 7 s y el tope tuvo que
    // bajar con ella: esto es lo que falla si la próxima vez se mueve uno solo.
    it('el tope es exactamente el doble de la ventana', () => {
      expect(TOPE_JUNTAR_MS).toBe(2 * VENTANA_JUNTAR_MS);
    });

    // La prueba de que el tope está **arriba** de la ventana, y no es un detalle:
    // con los dos números iguales este caso contesta en vez de esperar y el
    // reinicio de la decisión (a) deja de existir, porque el primer job se
    // despierta justo cuando el más viejo cumple el tope. Lo que queda ahí es
    // una espera fija desde el primer mensaje, que es lo que se descartó.
    it('un mensaje nuevo encima de uno que ya cumplió la ventana sigue esperando', () => {
      const pendientes = [recibidoHace(VENTANA_JUNTAR_MS), recibidoHace(1_000)];
      expect(hayQueEsperar(pendientes, AHORA)).toBe(true);
    });

    it('un milisegundo antes del tope todavía espera', () => {
      const pendientes = [recibidoHace(TOPE_JUNTAR_MS - 1), recibidoHace(500)];
      expect(hayQueEsperar(pendientes, AHORA)).toBe(true);
    });

    // Los pendientes que quedaron en Redis de antes del despliegue no tienen
    // hora, y por algo que no se puede medir no se espera: un mensaje sin
    // respuesta rompe RNF-2.
    it('un pendiente sin hora no se espera', () => {
      expect(hayQueEsperar([{ waMessageId: 'wamid.viejo', sesionNueva: true }], AHORA)).toBe(false);
    });

    it('con uno sin hora y uno reciente, deciden los que tienen hora', () => {
      const pendientes = [{ waMessageId: 'wamid.viejo', sesionNueva: true }, recibidoHace(1_000)];
      expect(hayQueEsperar(pendientes, AHORA)).toBe(true);
    });
  });

  describe('el job de BullMQ', () => {
    prueba('un job que llega con la ventana abierta no corre el ciclo todavía', async () => {
      // El mensaje recién entró, así que el cliente puede estar escribiendo otro.
      // El job vuelve **sin tirar**: no hay nada que reintentar, porque el job
      // del último mensaje es el que va a atender el lote entero.
      const correrCiclo = cicloFalso();
      await anotarEnBandeja(clave(), texto('wamid.w1'));

      await expect(manejarJob(clave(), puertos(correrCiclo))).resolves.toBeUndefined();

      expect(correrCiclo).not.toHaveBeenCalled();
      // Y el mensaje sigue pendiente: no se perdió, lo atiende el que viene.
      expect(await leerPendientes(clave())).toHaveLength(1);
    });

    prueba('con la ventana cumplida, el mismo job corre el ciclo', async () => {
      const correrCiclo = cicloFalso();
      await anotarEnBandeja(clave(), texto('wamid.w1'));
      await comoSiYaHubieraEsperado();

      await manejarJob(clave(), puertos(correrCiclo));

      expect(correrCiclo).toHaveBeenCalledTimes(1);
      expect(await leerPendientes(clave())).toHaveLength(0);
    });

    prueba('al ciclo le llega la hora del último mensaje, no la del primero', async () => {
      // La misma regla que el `idRespuesta`: lo que vale es lo último que el
      // cliente hizo. Con la del primero, un lote que arranca con un mensaje
      // viejo y termina con uno fresco se contestaría como atrasado —y al
      // revés, que es peor: el cliente está acá ahora.
      const viejo = new Date('2026-11-12T17:24:40.000Z');
      const fresco = new Date('2026-11-17T17:24:40.000Z');
      const correrCiclo = cicloFalso();
      await anotarEnBandeja(clave(), { ...texto('wamid.w1'), enviadoEn: viejo });
      await anotarEnBandeja(clave(), { ...texto('wamid.w2'), enviadoEn: fresco });
      await comoSiYaHubieraEsperado();

      await manejarJob(clave(), puertos(correrCiclo));

      expect(correrCiclo).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ enviadoEn: fresco }),
      );
    });

    prueba('un mensaje sin la hora de Meta le llega al ciclo como `null`', async () => {
      const correrCiclo = cicloFalso();
      await anotarEnBandeja(clave(), texto('wamid.w1'));
      await comoSiYaHubieraEsperado();

      await manejarJob(clave(), puertos(correrCiclo));

      expect(correrCiclo).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ enviadoEn: null }),
      );
    });

    prueba('dos mensajes seguidos terminan en una sola respuesta', async () => {
      // El caso que T52c vino a arreglar, con la ventana puesta: el 2026-11-12
      // *"a okey"* y *"entonces para el de las 14:00 del sábado"* recibieron dos
      // respuestas, la primera a medias.
      const correrCiclo = cicloFalso();
      await anotarEnBandeja(clave(), texto('wamid.w1', 'a okey'));
      await anotarEnBandeja(clave(), texto('wamid.w2', 'entonces para el de las 14:00'));
      await comoSiYaHubieraEsperado();

      await manejarJob(clave(), puertos(correrCiclo));
      await manejarJob(clave(), puertos(correrCiclo));

      expect(correrCiclo).toHaveBeenCalledTimes(1);
    });

    prueba('un job ocupado se rechaza, para que la cola lo reintente', async () => {
      // Es lo único que hace que el mensaje del segundo no se pierda: BullMQ
      // reintenta lo que falla, y para entonces el otro ciclo ya terminó.
      const correrCiclo = cicloFalso();
      await anotarEnBandeja(clave(), texto('wamid.w1'));
      await comoSiYaHubieraEsperado();
      const token = await tomarLock(clave());

      await expect(manejarJob(clave(), puertos(correrCiclo))).rejects.toThrow(/ocupada/i);

      await liberarLock(clave(), token as string);
    });

    prueba('un job sin pendientes termina bien, sin reintentar', async () => {
      await expect(manejarJob(clave(), puertos())).resolves.toBeUndefined();
    });

    prueba(
      'el worker toma lo que el webhook encoló y corre el ciclo',
      async () => {
        // El circuito completo: encolar de verdad, un Worker de verdad, y el ciclo
        // ejecutándose del otro lado.
        const correrCiclo = cicloFalso();
        crearWorkerBandeja(puertos(correrCiclo));
        await anotarEnBandeja(clave(), texto('wamid.w1'));

        await encolar(clave());

        await vi.waitFor(() => expect(correrCiclo).toHaveBeenCalledTimes(1), {
          // Arriba de la ventana de T52c, o el job todavía no se despertó. Sale de
          // la constante y no de un número a mano: el día que la ventana cambie,
          // estos tres tienen que seguirla. Medido, el job despierta a los
          // 10,16 s: el aire de más es para que un worker ocupado no lo vuelva
          // intermitente.
          timeout: VENTANA_JUNTAR_MS + 10_000,
          interval: 50,
        });
        expect(correrCiclo).toHaveBeenCalledWith(
          { barberiaId: BARBERIA, telefono: TELEFONO },
          expect.objectContaining({ sesionNueva: true }),
        );
      },
      20000,
    );

    prueba(
      'dos conversaciones se atienden a la vez: una lenta no tapa a la otra',
      async () => {
        // Un ciclo es casi todo espera —Claude, Postgres, la API de Meta—, así
        // que de a uno una conversación lenta haría esperar a todas las demás.
        let soltar = () => {};
        const trabando = new Promise<void>((listo) => {
          soltar = listo;
        });
        const correrCiclo = vi.fn<PuertosDeLaBandeja['correrCiclo']>(async (clave) => {
          if (clave.telefono === '543415556001') await trabando;
        });
        crearWorkerBandeja(puertos(correrCiclo));

        await anotarEnBandeja(clave('543415556001'), texto('wamid.w1'));
        await anotarEnBandeja(clave('543415556002'), {
          ...texto('wamid.w2'),
          telefono: '543415556002',
        } as MensajeEntranteNormalizado);
        await encolar(clave('543415556001'));
        await encolar(clave('543415556002'));

        // El segundo ciclo arranca con el primero todavía trabado.
        await vi.waitFor(() => expect(correrCiclo).toHaveBeenCalledTimes(2), {
          // Arriba de la ventana de T52c, o el job todavía no se despertó. Sale de
          // la constante y no de un número a mano: el día que la ventana cambie,
          // estos tres tienen que seguirla. Medido, el job despierta a los
          // 10,16 s: el aire de más es para que un worker ocupado no lo vuelva
          // intermitente.
          timeout: VENTANA_JUNTAR_MS + 10_000,
          interval: 50,
        });
        soltar();
      },
      20000,
    );

    prueba(
      'cerrar el worker cierra también su conexión',
      async () => {
        // `close()` de BullMQ no cierra la conexión que recibió, porque no es
        // suya (medido en T26 con la cola). Se cuenta contra Redis y no con el
        // `status` de ioredis, que pasa a `end` recién cuando el socket cierra.
        const clientes = async () =>
          String(await redis.client('LIST'))
            .trim()
            .split('\n').length;
        const base = await clientes();
        const worker = crearWorkerBandeja(puertos());
        await worker.waitUntilReady();
        await vi.waitFor(async () => expect(await clientes()).toBeGreaterThan(base));

        await cerrarWorkerBandeja();

        await vi.waitFor(async () => expect(await clientes()).toBe(base), {
          // Arriba de la ventana de T52c, o el job todavía no se despertó. Sale de
          // la constante y no de un número a mano: el día que la ventana cambie,
          // estos tres tienen que seguirla. Medido, el job despierta a los
          // 10,16 s: el aire de más es para que un worker ocupado no lo vuelva
          // intermitente.
          timeout: VENTANA_JUNTAR_MS + 10_000,
          interval: 50,
        });
      },
      20000,
    );

    prueba(
      'cerrar el worker dos veces no revienta, y deja volver a crearlo',
      async () => {
        crearWorkerBandeja(puertos());

        await cerrarWorkerBandeja();
        await cerrarWorkerBandeja();

        expect(() => crearWorkerBandeja(puertos())).not.toThrow();
      },
      20000,
    );
  });

  /**
   * El orden del historial (R8, RF-5.1). El arreglo del caso que R7 reprodujo.
   *
   * **Qué se movió, de los dos lados posibles:** el mensaje del cliente lo
   * escribe **el ciclo** y no el webhook. El webhook se queda con lo que no
   * puede esperar —reservar el `waMessageId` contra el reintento de Meta, y
   * anotar el pendiente, porque a Meta hay que contestarle 200 antes de
   * trabajar (D4)— y el texto viaja **en el pendiente** hasta que
   * `procesarBandeja` lo anota, adentro del lock y justo antes del ciclo.
   *
   * **Por qué ahí y no ordenando al leer:** R7 dejó medido que la lista ya está
   * en orden cronológico, así que ordenar por `en` es un no-op. El desorden era
   * **conversacional**, y lo producía que el historial tuviera **dos
   * escritores** —el webhook y el ciclo— sin nada que los coordinara. Ahora hay
   * uno solo y escribe adentro del lock: RF-5.1 no se mantiene con cuidado, se
   * cumple por construcción.
   *
   * El ciclo es un doble, pero **no un doble cualquiera**: hace las dos cosas
   * que el orquestador hace de verdad y en el mismo orden —lee el historial al
   * empezar, anota la llamada al terminar—. Lo que se prueba es el código de
   * producción de `bandeja.ts`, `historial.ts` y `procesarBandeja`.
   */
  describe('el orden del historial: RF-5.1 de la 007', () => {
    const PRIMERO = 'a las 5';
    const SEGUNDO = 'mejor a las 6';
    const RESPUESTA_AL_PRIMERO = 'herramienta: buscar_disponibilidad (sobre las 17:00)';

    /** Una línea del historial, como la leería alguien. */
    function describir(entrada: EntradaDelHistorial): string {
      return entrada.rol === 'herramienta'
        ? `herramienta: ${entrada.funcion} (${entrada.texto})`
        : `${entrada.rol}: ${entrada.texto}`;
    }

    /**
     * Un ciclo con la forma del de verdad: lee el historial al empezar, tarda, y
     * anota su llamada al terminar. Lo que pase en el medio lo pone cada test.
     */
    function cicloQueTarda(mientrasTanto: () => Promise<void>, texto = 'sobre las 17:00') {
      return vi.fn<PuertosDeLaBandeja['correrCiclo']>(async (c) => {
        await leerHistorial(c);
        await mientrasTanto();
        await agregarLlamada(c, {
          funcion: 'buscar_disponibilidad',
          argumentos: { fecha: '2026-12-10' },
          resultado: 'ok',
          texto,
        });
      });
    }

    /** Atiende una vez y devuelve el ciclo, para poder ver con qué lo llamaron. */
    async function atender(mientrasTanto: () => Promise<void>, texto?: string) {
      const ciclo = cicloQueTarda(mientrasTanto, texto);
      await comoSiYaHubieraEsperado();
      await procesarBandeja(clave(), puertos(ciclo));
      return ciclo;
    }

    async function nadie(): Promise<void> {
      /* nadie escribe mientras el ciclo corre */
    }

    /** El historial tal como quedó, una línea por entrada. */
    async function comoQuedo(): Promise<string[]> {
      return (await leerHistorial(clave())).mensajes.map(describir);
    }

    prueba('la respuesta al primer mensaje no queda detrás del segundo', async () => {
      await anotarEnBandeja(clave(), texto('wamid.wrf5a', PRIMERO));

      await atender(async () => {
        // El cliente escribe mientras el ciclo corre. Esto es la carrera que R7
        // reprodujo, y la que acá ya no desordena nada.
        await anotarEnBandeja(clave(), texto('wamid.wrf5b', SEGUNDO));
      });

      // **Este es RF-5.1**, y sale más fuerte de lo que el requisito pedía: el
      // "mejor a las 6" no está **todavía**. Entró al pendiente y entra al
      // historial recién cuando lo atiende su propio ciclo, que es el test que
      // sigue. O sea que no hay un instante en el que una respuesta nuestra
      // figure detrás de un pedido que no contestó, porque el pedido que no
      // contestó ni siquiera está escrito.
      expect(await comoQuedo()).toEqual([`cliente: ${PRIMERO}`, RESPUESTA_AL_PRIMERO]);
      expect((await leerPendientes(clave())).map((p) => p.texto)).toEqual([SEGUNDO]);
    });

    prueba('y el orden que RF-5.1 exige es el que termina quedando', async () => {
      await anotarEnBandeja(clave(), texto('wamid.wrf5s', PRIMERO));
      await atender(async () => {
        await anotarEnBandeja(clave(), texto('wamid.wrf5t', SEGUNDO));
      });

      // El job del segundo mensaje. Esta es la afirmación que R7 dejó escrita
      // como negación —`not.toEqual`— para que se diera vuelta acá.
      await atender(nadie, 'sobre las 18:00');

      // Un bloque por ciclo: pedido, respuesta, pedido, respuesta. Cada
      // respuesta está detrás del pedido que contestó y ninguna figura detrás
      // de un pedido que no contestó, que es el requisito palabra por palabra.
      expect(await comoQuedo()).toEqual([
        `cliente: ${PRIMERO}`,
        RESPUESTA_AL_PRIMERO,
        `cliente: ${SEGUNDO}`,
        'herramienta: buscar_disponibilidad (sobre las 18:00)',
      ]);
    });

    prueba('una ráfaga de tres queda junta y la respuesta detrás de las tres', async () => {
      // La ráfaga y la carrera son el mismo requisito mirado de dos lados: tres
      // mensajes seguidos son **un** bloque, porque un solo ciclo los atiende.
      await anotarEnBandeja(clave(), texto('wamid.wrf5j', 'hola'));
      await anotarEnBandeja(clave(), texto('wamid.wrf5k', 'quería un turno'));
      await anotarEnBandeja(clave(), texto('wamid.wrf5l', PRIMERO));

      await atender(nadie);

      expect(await comoQuedo()).toEqual([
        'cliente: hola',
        'cliente: quería un turno',
        `cliente: ${PRIMERO}`,
        RESPUESTA_AL_PRIMERO,
      ]);
    });

    prueba('el ciclo ve el mensaje que lo despertó', async () => {
      // **Lo que no se puede perder al mover el lado que escribe.** El ciclo
      // lee el historial para armar el contexto: si el mensaje se anotara
      // después, el agente contestaría sin saber qué le dijeron.
      await anotarEnBandeja(clave(), texto('wamid.wrf5m', PRIMERO));

      let loQueVioElCiclo: string[] = [];
      await comoSiYaHubieraEsperado();
      await procesarBandeja(
        clave(),
        puertos(
          vi.fn<PuertosDeLaBandeja['correrCiclo']>(async (c) => {
            loQueVioElCiclo = (await leerHistorial(c)).mensajes.map(describir);
          }),
        ),
      );

      expect(loQueVioElCiclo).toEqual([`cliente: ${PRIMERO}`]);
    });

    prueba('el ciclo siguiente lee el historial en orden: es lo que ve el modelo', async () => {
      await anotarEnBandeja(clave(), texto('wamid.wrf5h', PRIMERO));
      await atender(async () => {
        await anotarEnBandeja(clave(), texto('wamid.wrf5i', SEGUNDO));
      });

      // Lo que su ciclo lee es lo que se le manda a Claude como contexto
      // (`orchestrator.ts` llama a `leerHistorial` y lo pasa tal cual), así que
      // esto es el historial **a la vista**: es RF-5.1 donde importa.
      let loQueVioElModelo: string[] = [];
      await comoSiYaHubieraEsperado();
      await procesarBandeja(
        clave(),
        puertos(
          vi.fn<PuertosDeLaBandeja['correrCiclo']>(async (c) => {
            loQueVioElModelo = (await leerHistorial(c)).mensajes.map(describir);
          }),
        ),
      );

      expect(loQueVioElModelo).toEqual([
        `cliente: ${PRIMERO}`,
        RESPUESTA_AL_PRIMERO,
        `cliente: ${SEGUNDO}`,
      ]);
    });

    prueba('sin nadie escribiendo en el medio también sale en orden', async () => {
      await anotarEnBandeja(clave(), texto('wamid.wrf5e', PRIMERO));

      await atender(nadie);

      expect(await comoQuedo()).toEqual([`cliente: ${PRIMERO}`, RESPUESTA_AL_PRIMERO]);
    });

    prueba('las horas siguen en orden: el arreglo no rompió la cronología', async () => {
      await anotarEnBandeja(clave(), texto('wamid.wrf5f', PRIMERO));

      await atender(async () => {
        await anotarEnBandeja(clave(), texto('wamid.wrf5g', SEGUNDO));
      });

      const horas = (await leerHistorial(clave())).mensajes.map((entrada) => entrada.en);

      // R7 midió que la lista **ya estaba** en orden cronológico, y de ahí salió
      // que ordenar por `en` era un no-op. Mover el lado que escribe podría
      // haberla dado vuelta —ahora el `cliente` se anota más tarde que antes—,
      // así que esto es la contracara de ese hallazgo y no una copia.
      expect([...horas].sort((a, b) => a - b)).toEqual(horas);
    });

    prueba('un ciclo que explota no deja el mensaje anotado dos veces', async () => {
      // **El riesgo que trae mover la escritura.** Lo pendiente se borra recién
      // cuando el ciclo terminó (RNF-2), así que un ciclo que explota deja su
      // pendiente para el job siguiente. Si la anotación no fuera idempotente,
      // ese mensaje quedaría dos veces en el historial, y lo que el modelo lee
      // diría que el cliente escribió dos veces.
      await anotarEnBandeja(clave(), texto('wamid.wrf5n', PRIMERO));
      await comoSiYaHubieraEsperado();
      await expect(
        procesarBandeja(
          clave(),
          puertos(
            vi.fn<PuertosDeLaBandeja['correrCiclo']>(async () => {
              throw new Error('el ciclo se cayó');
            }),
          ),
        ),
      ).rejects.toThrow('el ciclo se cayó');

      // El pendiente sobrevivió, que es lo que RNF-2 pide.
      expect(await leerPendientes(clave())).toHaveLength(1);

      await atender(nadie);

      expect(await comoQuedo()).toEqual([`cliente: ${PRIMERO}`, RESPUESTA_AL_PRIMERO]);
    });

    prueba('un pendiente de la versión anterior no se vuelve a anotar', async () => {
      // **La migración.** Al desplegar esto, los pendientes que ya están en
      // Redis vienen sin `texto` y sus mensajes **ya están** en el historial,
      // escritos por el webhook de la versión anterior. Volver a anotarlos los
      // duplicaría; saltearlos y no contestarlos dejaría a esos clientes
      // esperando (RNF-2). Se los saltea al anotar y se los atiende igual.
      const comoEraAntes = {
        waMessageId: 'wamid.wrf5o',
        sesionNueva: true,
        idRespuesta: null,
        enviadoEn: null,
        recibidoEn: Date.now() - VENTANA_JUNTAR_MS,
      };
      await redis.rpush(`pend:${BARBERIA}:${TELEFONO}`, JSON.stringify(comoEraAntes));
      await agregarDelCliente(clave(), { texto: PRIMERO, waMessageId: 'wamid.wrf5o' });

      const ciclo = await atender(nadie);

      expect(ciclo).toHaveBeenCalledTimes(1);
      expect(await comoQuedo()).toEqual([`cliente: ${PRIMERO}`, RESPUESTA_AL_PRIMERO]);
    });

    prueba('la señal de sesión nueva sobrevive a la mudanza', async () => {
      // `sesionNueva` salía del alta en el historial, que antes pasaba en el
      // webhook. Ahora pasa en el ciclo, así que la señal se calcula más tarde
      // pero mide lo mismo: la conversación no existía antes de este mensaje.
      // Sin esto, los contadores de RF-6.10 no se resetean nunca.
      await anotarEnBandeja(clave(), texto('wamid.wrf5p', 'hola'));
      const primero = await atender(nadie);

      expect(primero.mock.calls[0]?.[1].sesionNueva).toBe(true);

      await anotarEnBandeja(clave(), texto('wamid.wrf5q', PRIMERO));
      const segundo = await atender(nadie);

      expect(segundo.mock.calls[0]?.[1].sesionNueva).toBe(false);
    });

    prueba('un pendiente sin texto no inventa una entrada en el historial', async () => {
      // **El caso que el mutante encontró.** El pendiente de la versión
      // anterior normalmente queda cubierto por la deduplicación del historial,
      // porque el código viejo guardaba la entrada y la reserva juntas. Pero el
      // vencimiento del pendiente **se renueva con cada mensaje nuevo** de la
      // conversación y el de la reserva no, así que una conversación movida
      // puede tener un pendiente vivo cuya reserva ya venció. Ahí lo único que
      // queda es no tener texto: sin eso, se anotaría una entrada del cliente
      // con un relleno adentro, y el modelo la leería como algo que dijo.
      await redis.rpush(
        `pend:${BARBERIA}:${TELEFONO}`,
        JSON.stringify({
          waMessageId: 'wamid.wrf5u',
          sesionNueva: false,
          idRespuesta: null,
          enviadoEn: null,
          recibidoEn: Date.now() - VENTANA_JUNTAR_MS,
        }),
      );

      const ciclo = await atender(nadie);

      // Se lo atiende igual —RNF-2: ningún mensaje queda sin respuesta— y del
      // cliente no queda nada escrito, porque no hay nada que escribir.
      expect(ciclo).toHaveBeenCalledTimes(1);
      expect(await comoQuedo()).toEqual([RESPUESTA_AL_PRIMERO]);
    });

    prueba('la sesión nueva de un pendiente viejo se respeta', async () => {
      // El otro lado de la migración: un pendiente de la versión anterior no se
      // anota de nuevo, así que la señal no puede salir del alta. Sale del
      // campo que ese pendiente trae, que es para lo que viajaba.
      await redis.rpush(
        `pend:${BARBERIA}:${TELEFONO}`,
        JSON.stringify({
          waMessageId: 'wamid.wrf5r',
          sesionNueva: true,
          idRespuesta: null,
          enviadoEn: null,
          recibidoEn: Date.now() - VENTANA_JUNTAR_MS,
        }),
      );
      await agregarDelCliente(clave(), { texto: 'hola', waMessageId: 'wamid.wrf5r' });

      const ciclo = await atender(nadie);

      expect(ciclo.mock.calls[0]?.[1].sesionNueva).toBe(true);
    });
  });
});
