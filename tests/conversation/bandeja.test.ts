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
  enviadoEn: null,
};

/** Un mensaje de texto, que es el caso normal. */
function texto(sobre: Partial<MensajeEntranteNormalizado> = {}): MensajeEntranteNormalizado {
  return { ...base, tipo: 'texto', texto: 'hola', ...sobre } as MensajeEntranteNormalizado;
}

/** Una respuesta de botón: lo que T45 tiene que poder resolver. */
function boton(idRespuesta: string, titulo: string): MensajeEntranteNormalizado {
  return { ...base, tipo: 'boton', idRespuesta, titulo };
}

/** Una fila de la lista de servicios, con el prefijo que pone `compose.ts`. */
function fila(idRespuesta: string, titulo: string): MensajeEntranteNormalizado {
  return { ...base, tipo: 'lista', idRespuesta, titulo };
}

async function limpiar() {
  const claves = await redis.keys(`*${PREFIJO}*`);
  // Las dos reservas: la del historial y la de la llegada (RF-5.1). Sin la
  // segunda, los ids fijos de este archivo quedan reservados y la corrida que
  // viene los ve como duplicados.
  const mensajes = [
    ...(await redis.keys('msg:wamid.*')),
    ...(await redis.keys('recibido:wamid.*')),
  ];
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
    prueba('deja el mensaje pendiente, con su texto, y no escribe el historial', async () => {
      // **Esto cambió en RF-5.1 de la 007.** El historial lo escribe el ciclo
      // (`anotarEnElHistorial`, desde `procesarBandeja`), adentro del lock:
      // acá el texto solo queda guardado en el pendiente hasta que se atienda.
      // Con el webhook escribiendo también, un mensaje que entraba mientras el
      // ciclo corría quedaba delante de la respuesta al anterior (R7).
      const alta = await anotarEnBandeja(clave(), texto({ texto: 'hola' }));

      expect(alta).toEqual({ duplicado: false });
      expect((await leerHistorial(clave())).mensajes).toEqual([]);
      expect(await leerPendientes(clave())).toEqual([
        {
          waMessageId: 'wamid.1',
          texto: 'hola',
          idRespuesta: null,
          enviadoEn: null,
          recibidoEn: expect.any(Number),
        },
      ]);
    });

    prueba('dos mensajes seguidos quedan los dos, en orden', async () => {
      // **La señal de sesión nueva ya no sale de acá** (RF-5.1): la sabe el alta
      // en el historial, que ahora pasa en el ciclo. Quien la prueba es
      // `inbox.worker.test.ts`, que es donde se calcula.
      await anotarEnBandeja(clave(), texto({ waMessageId: 'wamid.1' }));
      await anotarEnBandeja(clave(), texto({ waMessageId: 'wamid.2', texto: 'che' }));

      expect(await leerPendientes(clave())).toEqual([
        {
          waMessageId: 'wamid.1',
          texto: 'hola',
          idRespuesta: null,
          enviadoEn: null,
          recibidoEn: expect.any(Number),
        },
        {
          waMessageId: 'wamid.2',
          texto: 'che',
          idRespuesta: null,
          enviadoEn: null,
          recibidoEn: expect.any(Number),
        },
      ]);
    });

    prueba('la hora de Meta viaja al pendiente, y la nuestra aparte', async () => {
      // Las dos horas que T52c necesita, y cada una mide lo que la otra no
      // puede: con solo la nuestra, el mensaje que Meta retuvo cinco días se
      // ve igual que el que acaba de entrar.
      const enviadoEn = new Date('2026-11-12T17:24:40.000Z');
      const antes = Date.now();

      await anotarEnBandeja(clave(), texto({ enviadoEn }));

      const [pendiente] = await leerPendientes(clave());
      expect(pendiente?.enviadoEn).toBe(enviadoEn.getTime());
      expect(pendiente?.recibidoEn).toBeGreaterThanOrEqual(antes);
      expect(pendiente?.recibidoEn).toBeLessThanOrEqual(Date.now());
    });

    prueba('un mensaje sin la hora de Meta igual se anota, y queda pendiente', async () => {
      // El parser deja `enviadoEn` en `null` cuando el payload no lo trae, y ese
      // mensaje se tiene que contestar igual (RNF-2): descartarlo acá sería
      // dejar sin respuesta a un cliente por un campo que no mandó Meta.
      await anotarEnBandeja(clave(), texto({ enviadoEn: null }));

      const [pendiente] = await leerPendientes(clave());
      expect(pendiente?.enviadoEn).toBeNull();
      expect(pendiente?.recibidoEn).toEqual(expect.any(Number));
    });

    prueba('un reintento de Meta no deja un segundo pendiente', async () => {
      // Es el agujero que T26 dejó anotado: sin esto, un reintento encola dos
      // veces y el cliente recibe dos respuestas por un mensaje.
      await anotarEnBandeja(clave(), texto());

      const segunda = await anotarEnBandeja(clave(), texto());

      expect(segunda).toEqual({ duplicado: true });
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
        {
          waMessageId: 'wamid.3',
          texto: 'hola',
          idRespuesta: null,
          enviadoEn: null,
          recibidoEn: expect.any(Number),
        },
      ]);
    });

    prueba('de un botón el pendiente lleva el id y el título, los dos', async () => {
      // **Las dos mitades del mismo toque, y desde RF-5.1 viajan juntas.** El
      // `texto` es el título, porque es lo que va al historial y lo lee el
      // modelo —`confirmar` no significa nada en una conversación (T24)—; el
      // `idRespuesta` es el `id`, porque es lo que el atajo entiende (T45).
      await anotarEnBandeja(clave(), boton('confirmar', 'Confirmar'));

      expect(await leerPendientes(clave())).toEqual([
        {
          waMessageId: 'wamid.1',
          texto: 'Confirmar',
          idRespuesta: 'confirmar',
          enviadoEn: null,
          recibidoEn: expect.any(Number),
        },
      ]);
    });

    prueba('de una fila de la lista guarda el id con su prefijo', async () => {
      await anotarEnBandeja(clave(), fila('srv:abc', 'Corte de pelo'));

      expect(await leerPendientes(clave())).toEqual([
        {
          waMessageId: 'wamid.1',
          texto: 'Corte de pelo',
          idRespuesta: 'srv:abc',
          enviadoEn: null,
          recibidoEn: expect.any(Number),
        },
      ]);
    });

    prueba('un pendiente de antes del despliegue se sigue leyendo', async () => {
      // **Esto no es cosmético.** `leerPendientes` descarta lo que no valida, y
      // en Redis hay pendientes escritos antes de que los campos existieran, que
      // viven 48 h más. Si el esquema los rechazara, esos clientes no recibirían
      // respuesta nunca (RNF-2). Se escribe a mano porque es la única forma de
      // tener la forma vieja: `anotarEnBandeja` ya escribe la nueva.
      //
      // Guarda tres campos y no uno: `idRespuesta` desde T45, y `enviadoEn` y
      // `recibidoEn` desde T52c. Cada uno se agregó con un despliegue encima de
      // una cola que ya tenía mensajes adentro.
      await redis.rpush(
        `pend:${clave().barberiaId}:${clave().telefono}`,
        JSON.stringify({ waMessageId: 'wamid.viejo', sesionNueva: true }),
      );

      expect(await leerPendientes(clave())).toEqual([
        { waMessageId: 'wamid.viejo', sesionNueva: true },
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
