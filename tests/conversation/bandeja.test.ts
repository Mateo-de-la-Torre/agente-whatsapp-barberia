import 'dotenv/config';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  anotarEnBandeja,
  leerPendientes,
  quitarPendientes,
  textoParaHistorial,
} from '../../src/conversation/bandeja';
import { leerHistorial } from '../../src/conversation/historial';
import { redis } from '../../src/db/redis';
import type { MensajeEntranteNormalizado } from '../../src/types';

/**
 * La bandeja: qué entra y qué queda esperando (caso límite de los mensajes
 * seguidos, y el del duplicado).
 *
 * Son dos cosas que el webhook hace antes de encolar y que el worker deshace
 * después: el mensaje se guarda en el historial —y acá se decide **con qué
 * texto**, que es lo que quedó pendiente desde T24— y queda anotado como
 * pendiente. La lista de pendientes es lo que distingue "hay algo nuevo que
 * atender" de "esto ya lo contestó otro job", y sin ella una ráfaga de tres
 * mensajes produce tres respuestas.
 *
 * Contra un Redis de verdad: lo que hay que ver es que el pendiente quede, que
 * el vencimiento esté puesto y que quitar lo leído no se lleve lo que llegó
 * mientras tanto.
 */
let hayRedis = false;

const PREFIJO = 'test-bandeja-';
const clave = (telefono = '543415557001') => ({ barberiaId: `${PREFIJO}brb`, telefono });

const base = {
  phoneNumberId: '111',
  telefono: '543415557001',
  waMessageId: 'wamid.1',
};

/** Un mensaje de texto, que es el caso normal. */
function texto(sobre: Partial<MensajeEntranteNormalizado> = {}): MensajeEntranteNormalizado {
  return { ...base, tipo: 'texto', texto: 'hola', ...sobre } as MensajeEntranteNormalizado;
}

async function limpiar() {
  const claves = await redis.keys(`*${PREFIJO}*`);
  const mensajes = await redis.keys('msg:wamid.*');
  if (claves.length > 0) await redis.del(...claves);
  if (mensajes.length > 0) await redis.del(...mensajes);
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

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (hayRedis) {
    await limpiar();
    redis.disconnect();
  }
});

function prueba(nombre: string, fn: () => Promise<void>) {
  it(nombre, async (ctx) => {
    if (!hayRedis) ctx.skip('no hay Redis: levantalo con `docker compose up -d`');
    await fn();
  });
}

describe('bandeja.ts', () => {
  describe('textoParaHistorial: qué deja cada tipo de mensaje', () => {
    it('un texto deja su texto', () => {
      expect(textoParaHistorial(texto({ texto: 'quiero un corte' }))).toBe('quiero un corte');
    });

    it('un botón deja el título, que es lo que el cliente vio y tocó', () => {
      // El `id` (`confirmar`, `srv:abc`) es jerga nuestra: en el historial va lo
      // que el cliente diría si lo hubiera escrito, porque esto lo lee el modelo.
      // Resolver el `id` sin pasar por Claude es el atajo de T45.
      const mensaje = {
        ...base,
        tipo: 'boton',
        idRespuesta: 'confirmar',
        titulo: 'Confirmar',
      } as MensajeEntranteNormalizado;

      expect(textoParaHistorial(mensaje)).toBe('Confirmar');
    });

    it('una fila de lista deja el título de la fila', () => {
      const mensaje = {
        ...base,
        tipo: 'lista',
        idRespuesta: 'srv:abc',
        titulo: 'Corte de pelo',
      } as MensajeEntranteNormalizado;

      expect(textoParaHistorial(mensaje)).toBe('Corte de pelo');
    });

    it('un audio deja una marca legible, con el tipo', () => {
      // Algo tiene que quedar: si no, el ciclo no tiene de qué contestar y el
      // cliente se queda esperando. Va entre corchetes para que no se confunda
      // con algo que el cliente escribió.
      const mensaje = {
        ...base,
        tipo: 'no_soportado',
        tipoOriginal: 'audio',
      } as MensajeEntranteNormalizado;

      expect(textoParaHistorial(mensaje)).toBe('[el cliente mandó un mensaje de tipo audio]');
    });

    it('una imagen y un sticker dejan la suya, cada uno con su tipo', () => {
      const de = (tipoOriginal: string) =>
        textoParaHistorial({
          ...base,
          tipo: 'no_soportado',
          tipoOriginal,
        } as MensajeEntranteNormalizado);

      expect(de('image')).toContain('image');
      expect(de('sticker')).toContain('sticker');
      expect(de('image')).not.toBe(de('sticker'));
    });
  });

  describe('anotarEnBandeja', () => {
    prueba('guarda el mensaje en el historial y lo deja pendiente', async () => {
      const alta = await anotarEnBandeja(clave(), texto({ texto: 'hola' }));

      expect(alta).toEqual({ duplicado: false });
      const { mensajes } = await leerHistorial(clave());
      expect(mensajes.map((m) => [m.rol, m.texto])).toEqual([['cliente', 'hola']]);
      expect(await leerPendientes(clave())).toEqual([
        { waMessageId: 'wamid.1', sesionNueva: true },
      ]);
    });

    prueba('el segundo mensaje de la misma charla no arranca sesión', async () => {
      await anotarEnBandeja(clave(), texto({ waMessageId: 'wamid.1' }));
      await anotarEnBandeja(clave(), texto({ waMessageId: 'wamid.2' }));

      expect(await leerPendientes(clave())).toEqual([
        { waMessageId: 'wamid.1', sesionNueva: true },
        { waMessageId: 'wamid.2', sesionNueva: false },
      ]);
    });

    prueba('un reintento de Meta no deja nada: ni historial ni pendiente', async () => {
      // Es el agujero que T26 dejó anotado: sin esto, un reintento encola dos
      // veces y el cliente recibe dos respuestas por un mensaje.
      await anotarEnBandeja(clave(), texto());

      const segunda = await anotarEnBandeja(clave(), texto());

      expect(segunda).toEqual({ duplicado: true });
      expect((await leerHistorial(clave())).mensajes).toHaveLength(1);
      expect(await leerPendientes(clave())).toHaveLength(1);
    });

    prueba('los pendientes vencen, como el historial', async () => {
      await anotarEnBandeja(clave(), texto());

      const ttl = await redis.ttl(`pend:${PREFIJO}brb:543415557001`);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(48 * 60 * 60);
    });

    prueba('cada conversación tiene su propia lista', async () => {
      await anotarEnBandeja(clave('543415557001'), texto({ waMessageId: 'wamid.1' }));
      await anotarEnBandeja(clave('543415557002'), {
        ...texto({ waMessageId: 'wamid.2' }),
        telefono: '543415557002',
      } as MensajeEntranteNormalizado);

      expect(await leerPendientes(clave('543415557001'))).toHaveLength(1);
      expect(await leerPendientes(clave('543415557002'))).toHaveLength(1);
    });
  });

  describe('leerPendientes y quitarPendientes', () => {
    prueba('una conversación sin nada pendiente devuelve la lista vacía', async () => {
      expect(await leerPendientes(clave())).toEqual([]);
    });

    prueba('leer no consume: dos lecturas seguidas ven lo mismo', async () => {
      // Leer y borrar en un paso perdería el mensaje si el ciclo se cae en el
      // medio: se borra recién cuando el ciclo terminó.
      await anotarEnBandeja(clave(), texto());

      expect(await leerPendientes(clave())).toHaveLength(1);
      expect(await leerPendientes(clave())).toHaveLength(1);
    });

    prueba('quitar lo leído deja la lista vacía', async () => {
      await anotarEnBandeja(clave(), texto({ waMessageId: 'wamid.1' }));
      await anotarEnBandeja(clave(), texto({ waMessageId: 'wamid.2' }));

      await quitarPendientes(clave(), 2);

      expect(await leerPendientes(clave())).toEqual([]);
    });

    prueba('quitar no se lleva lo que llegó mientras corría el ciclo', async () => {
      // El caso que importa: se leyeron dos, mientras el ciclo contestaba entró
      // un tercero. Si `quitar` borrara la lista entera, ese mensaje no se
      // contestaría nunca.
      await anotarEnBandeja(clave(), texto({ waMessageId: 'wamid.1' }));
      await anotarEnBandeja(clave(), texto({ waMessageId: 'wamid.2' }));
      const leidos = await leerPendientes(clave());
      await anotarEnBandeja(clave(), texto({ waMessageId: 'wamid.3' }));

      await quitarPendientes(clave(), leidos.length);

      expect(await leerPendientes(clave())).toEqual([
        { waMessageId: 'wamid.3', sesionNueva: false },
      ]);
    });

    prueba('quitar cero no borra nada', async () => {
      await anotarEnBandeja(clave(), texto());

      await quitarPendientes(clave(), 0);

      expect(await leerPendientes(clave())).toHaveLength(1);
    });

    prueba('quitar un número negativo tampoco borra nada', async () => {
      // No es prolijidad: `LTRIM` cuenta los negativos desde el final, así que
      // un -1 que se cuele dejaría la lista con un solo elemento y los demás
      // mensajes no se contestarían nunca. Por eso la guarda es `<= 0`.
      await anotarEnBandeja(clave(), texto({ waMessageId: 'wamid.1' }));
      await anotarEnBandeja(clave(), texto({ waMessageId: 'wamid.2' }));

      await quitarPendientes(clave(), -1);

      expect(await leerPendientes(clave())).toHaveLength(2);
    });

    prueba('un pendiente ilegible se saltea y queda registrado, sin el contenido', async () => {
      // Lo que hay lo escribimos nosotros, pero un despliegue que cambie el
      // formato se encuentra con lo que dejó el anterior. Que no se pueda leer
      // la lista dejaría al cliente sin respuesta.
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await anotarEnBandeja(clave(), texto());
      await redis.rpush(`pend:${PREFIJO}brb:543415557001`, 'esto no es json');

      const pendientes = await leerPendientes(clave());

      expect(pendientes).toHaveLength(1);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).not.toContain('esto no es json');
    });
  });
});
