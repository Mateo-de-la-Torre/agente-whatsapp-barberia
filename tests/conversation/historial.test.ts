import 'dotenv/config';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { redis } from '../../src/db/redis';
import {
  MAXIMO_MENSAJES,
  TTL_HISTORIAL_SEGUNDOS,
  agregarDelAgente,
  agregarDelCliente,
  agregarLlamada,
  leerHistorial,
} from '../../src/conversation/historial';

/**
 * El historial de la conversación en Redis (D5, D5b).
 *
 * Tres cosas que no son lo mismo: lo que se le pasa a Claude como contexto, la
 * deduplicación de los reintentos de Meta, y la señal de **sesión nueva** que el
 * plan ata justamente a este vencimiento para no tener dos relojes que
 * sincronizar.
 *
 * Todo contra un Redis de verdad. Un doble de Redis probaría el doble: lo que
 * hay que verificar es que el TTL quede puesto, que el `SET NX` haga lo que dice
 * y que el recorte de la lista no borre el vencimiento, y eso lo contesta Redis.
 */
let hayRedis = false;

/** Todas las claves de este archivo arrancan con esto, para borrarlas al final. */
const PREFIJO = 't24';
let contador = 0;

/** Una conversación distinta por test: así ninguno ve lo que escribió otro. */
function nuevaClave(): { barberiaId: string; telefono: string } {
  contador += 1;
  return { barberiaId: `${PREFIJO}-brb-${contador}`, telefono: '543415551234' };
}

/**
 * La clave de Redis se arma acá a mano y no se importa del módulo: así un cambio
 * en el formato de la clave rompe estos tests, que es lo que tiene que pasar.
 */
function claveDe({ barberiaId, telefono }: { barberiaId: string; telefono: string }): string {
  return `hist:${barberiaId}:${telefono}`;
}

function nuevoWamid(): string {
  contador += 1;
  return `wamid.${PREFIJO}-${contador}`;
}

beforeAll(async () => {
  try {
    await redis.ping();
    hayRedis = true;
  } catch {
    // Sin Redis: cada test se saltea solo.
  }
}, 20000);

afterEach(async () => {
  // Importa que vaya primero: un espía que sobreviva al test se lleva puestos a
  // todos los que vienen después.
  vi.restoreAllMocks();
  if (!hayRedis) return;
  const claves = [
    ...(await redis.keys(`hist:${PREFIJO}-*`)),
    ...(await redis.keys(`msg:wamid.${PREFIJO}-*`)),
  ];
  if (claves.length > 0) await redis.del(...claves);
});

afterAll(async () => {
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

describe('historial.ts', () => {
  describe('lo que la tarea pide', () => {
    pruebaConRedis('el mismo waMessageId dos veces deja un solo mensaje', async () => {
      // El caso límite de la spec: Meta reintenta si no recibió el 200 a tiempo,
      // y el mismo mensaje llega dos veces. Sin esto, el agente le contesta dos
      // veces a quien escribió una.
      const clave = nuevaClave();
      const waMessageId = nuevoWamid();

      const primera = await agregarDelCliente(clave, { texto: 'hola', waMessageId });
      const segunda = await agregarDelCliente(clave, { texto: 'hola', waMessageId });

      expect(primera.duplicado).toBe(false);
      expect(segunda.duplicado).toBe(true);
      const { mensajes } = await leerHistorial(clave);
      expect(mensajes).toHaveLength(1);
    });

    pruebaConRedis('leer una clave que no existe informa que la sesión es nueva', async () => {
      const { mensajes, sesionNueva } = await leerHistorial(nuevaClave());

      expect(mensajes).toEqual([]);
      expect(sesionNueva).toBe(true);
    });

    pruebaConRedis('con un mensaje adentro, la sesión ya no es nueva', async () => {
      const clave = nuevaClave();
      await agregarDelCliente(clave, { texto: 'hola', waMessageId: nuevoWamid() });

      expect((await leerHistorial(clave)).sesionNueva).toBe(false);
    });
  });

  describe('la señal de sesión nueva al escribir', () => {
    pruebaConRedis('el primer mensaje de una conversación la anuncia', async () => {
      // Esta es la señal que vale en producción: el webhook escribe antes de que
      // el worker lea, así que para cuando alguien lee, la clave ya existe. Lo
      // único que sabe que no existía es quien la creó.
      const clave = nuevaClave();

      const alta = await agregarDelCliente(clave, { texto: 'hola', waMessageId: nuevoWamid() });

      expect(alta).toEqual({ duplicado: false, sesionNueva: true });
    });

    pruebaConRedis('el segundo mensaje ya no la anuncia', async () => {
      const clave = nuevaClave();
      await agregarDelCliente(clave, { texto: 'hola', waMessageId: nuevoWamid() });

      const alta = await agregarDelCliente(clave, {
        texto: '¿estás?',
        waMessageId: nuevoWamid(),
      });

      expect(alta).toEqual({ duplicado: false, sesionNueva: false });
    });

    pruebaConRedis('una conversación que venció vuelve a ser nueva', async () => {
      // Es el punto de atar la sesión al historial (plan, "La sesión"): a las
      // 48 h sin mensajes la clave se va, y el próximo mensaje arranca de cero
      // sin que haga falta un reloj aparte.
      const clave = nuevaClave();
      await agregarDelCliente(clave, { texto: 'hola', waMessageId: nuevoWamid() });
      await redis.del(claveDe(clave));

      const alta = await agregarDelCliente(clave, { texto: 'volví', waMessageId: nuevoWamid() });

      expect(alta).toEqual({ duplicado: false, sesionNueva: true });
    });

    pruebaConRedis('una lista con basura adentro no es una sesión nueva', async () => {
      // Si todas las entradas fueran ilegibles, `mensajes` queda vacío pero la
      // conversación existe: la sesión no es nueva. Se mira la clave, no lo que
      // se pudo interpretar.
      const clave = nuevaClave();
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      await redis.rpush(claveDe(clave), 'esto no es json');

      const { mensajes, sesionNueva } = await leerHistorial(clave);

      expect(mensajes).toEqual([]);
      expect(sesionNueva).toBe(false);
    });
  });

  describe('el TTL deslizante de 48 h', () => {
    pruebaConRedis('al crear la conversación queda vencimiento, y es de 48 h', async () => {
      const clave = nuevaClave();
      await agregarDelCliente(clave, { texto: 'hola', waMessageId: nuevoWamid() });

      const ttl = await redis.ttl(claveDe(clave));

      expect(ttl).toBeGreaterThan(TTL_HISTORIAL_SEGUNDOS - 60);
      expect(ttl).toBeLessThanOrEqual(TTL_HISTORIAL_SEGUNDOS);
      expect(TTL_HISTORIAL_SEGUNDOS).toBe(48 * 60 * 60);
    });

    pruebaConRedis('cada mensaje del cliente lo renueva', async () => {
      // Deslizante quiere decir esto: la sesión dura 48 h desde el último
      // mensaje y no desde el primero (D5b).
      const clave = nuevaClave();
      await agregarDelCliente(clave, { texto: 'hola', waMessageId: nuevoWamid() });
      await redis.expire(claveDe(clave), 30);

      await agregarDelCliente(clave, { texto: 'sigo acá', waMessageId: nuevoWamid() });

      expect(await redis.ttl(claveDe(clave))).toBeGreaterThan(TTL_HISTORIAL_SEGUNDOS - 60);
    });

    pruebaConRedis('la respuesta del agente también lo renueva', async () => {
      const clave = nuevaClave();
      await agregarDelCliente(clave, { texto: 'hola', waMessageId: nuevoWamid() });
      await redis.expire(claveDe(clave), 30);

      await agregarDelAgente(clave, 'hola! ¿qué te hacés?');

      expect(await redis.ttl(claveDe(clave))).toBeGreaterThan(TTL_HISTORIAL_SEGUNDOS - 60);
    });

    pruebaConRedis('leer no lo renueva: lo que cuenta es la actividad', async () => {
      // Si una lectura renovara el vencimiento, cualquier cosa que recorra las
      // conversaciones mantendría vivas las que ya terminaron.
      const clave = nuevaClave();
      await agregarDelCliente(clave, { texto: 'hola', waMessageId: nuevoWamid() });
      await redis.expire(claveDe(clave), 120);

      await leerHistorial(clave);

      expect(await redis.ttl(claveDe(clave))).toBeLessThanOrEqual(120);
    });

    pruebaConRedis('la clave de deduplicación también vence', async () => {
      // Sin TTL, las claves de deduplicación se acumulan para siempre: una por
      // mensaje de cada cliente, y nadie las borra nunca.
      const waMessageId = nuevoWamid();
      await agregarDelCliente(nuevaClave(), { texto: 'hola', waMessageId });

      const ttl = await redis.ttl(`msg:${waMessageId}`);

      expect(ttl).toBeGreaterThan(TTL_HISTORIAL_SEGUNDOS - 60);
      expect(ttl).toBeLessThanOrEqual(TTL_HISTORIAL_SEGUNDOS);
    });

    pruebaConRedis('el recorte de la lista no se lleva el vencimiento', async () => {
      const clave = nuevaClave();
      for (let i = 0; i <= MAXIMO_MENSAJES; i += 1) {
        await agregarDelCliente(clave, { texto: `mensaje ${i}`, waMessageId: nuevoWamid() });
      }

      expect(await redis.ttl(claveDe(clave))).toBeGreaterThan(0);
    });
  });

  describe('la deduplicación', () => {
    pruebaConRedis('un duplicado no toca el historial ni el vencimiento', async () => {
      const clave = nuevaClave();
      const waMessageId = nuevoWamid();
      await agregarDelCliente(clave, { texto: 'hola', waMessageId });
      await redis.expire(claveDe(clave), 60);

      const alta = await agregarDelCliente(clave, { texto: 'hola', waMessageId });

      expect(alta.duplicado).toBe(true);
      // Un reintento de Meta no es actividad del cliente: no renueva la sesión.
      expect(await redis.ttl(claveDe(clave))).toBeLessThanOrEqual(60);
    });

    pruebaConRedis('dos mensajes distintos del mismo cliente quedan los dos', async () => {
      const clave = nuevaClave();

      await agregarDelCliente(clave, { texto: 'hola', waMessageId: nuevoWamid() });
      await agregarDelCliente(clave, { texto: 'quería un turno', waMessageId: nuevoWamid() });

      const { mensajes } = await leerHistorial(clave);
      expect(mensajes.map((m) => m.texto)).toEqual(['hola', 'quería un turno']);
    });

    pruebaConRedis('el mismo texto dos veces sí entra dos veces', async () => {
      // Lo que deduplica es el `id` de Meta, no el contenido: un cliente que
      // escribe "hola" dos veces escribió dos mensajes.
      const clave = nuevaClave();

      await agregarDelCliente(clave, { texto: 'hola', waMessageId: nuevoWamid() });
      await agregarDelCliente(clave, { texto: 'hola', waMessageId: nuevoWamid() });

      expect((await leerHistorial(clave)).mensajes).toHaveLength(2);
    });

    pruebaConRedis('la clave de deduplicación no lleva la barbería', async () => {
      // A propósito: el `id` de Meta es único en toda la plataforma, así que un
      // mismo id en dos barberías no puede ser otro mensaje. Si alguna vez
      // dejara de ser único, este es el lugar donde se arregla.
      const waMessageId = nuevoWamid();
      await agregarDelCliente(nuevaClave(), { texto: 'hola', waMessageId });

      const enOtraBarberia = await agregarDelCliente(nuevaClave(), { texto: 'hola', waMessageId });

      expect(enOtraBarberia.duplicado).toBe(true);
    });
  });

  describe('qué se guarda y en qué orden', () => {
    pruebaConRedis('los mensajes salen en el orden en que entraron', async () => {
      const clave = nuevaClave();

      await agregarDelCliente(clave, { texto: 'hola', waMessageId: nuevoWamid() });
      await agregarDelAgente(clave, '¿qué servicio querés?');
      await agregarDelCliente(clave, { texto: 'corte', waMessageId: nuevoWamid() });

      const { mensajes } = await leerHistorial(clave);
      expect(mensajes.map((m) => [m.rol, m.texto])).toEqual([
        ['cliente', 'hola'],
        ['agente', '¿qué servicio querés?'],
        ['cliente', 'corte'],
      ]);
    });

    pruebaConRedis('se guardan los últimos diez y se van los más viejos', async () => {
      // D5: para armar el contexto de Claude alcanzan los últimos diez, y una
      // lista que crece sin techo es una conversación de 48 h que termina
      // mandándole al modelo todo lo que se dijo.
      const clave = nuevaClave();
      for (let i = 1; i <= MAXIMO_MENSAJES + 2; i += 1) {
        await agregarDelCliente(clave, { texto: `mensaje ${i}`, waMessageId: nuevoWamid() });
      }

      const { mensajes } = await leerHistorial(clave);

      expect(MAXIMO_MENSAJES).toBe(10);
      expect(mensajes).toHaveLength(MAXIMO_MENSAJES);
      expect(mensajes[0]?.texto).toBe('mensaje 3');
      expect(mensajes.at(-1)?.texto).toBe(`mensaje ${MAXIMO_MENSAJES + 2}`);
    });

    pruebaConRedis('el mensaje del cliente guarda rol, texto, fecha y el id de Meta', async () => {
      const clave = nuevaClave();
      const waMessageId = nuevoWamid();
      const antes = Date.now();

      await agregarDelCliente(clave, { texto: 'hola', waMessageId });

      const [mensaje] = (await leerHistorial(clave)).mensajes;
      expect(mensaje).toMatchObject({ rol: 'cliente', texto: 'hola', waMessageId });
      expect(mensaje?.en).toBeGreaterThanOrEqual(antes);
      expect(mensaje?.en).toBeLessThanOrEqual(Date.now());
    });

    pruebaConRedis('el del agente no tiene id de Meta: no lo mandó Meta', async () => {
      const clave = nuevaClave();

      await agregarDelAgente(clave, 'listo, te espero');

      const [mensaje] = (await leerHistorial(clave)).mensajes;
      expect(mensaje).toEqual({
        rol: 'agente',
        texto: 'listo, te espero',
        en: expect.any(Number) as number,
      });
    });

    pruebaConRedis('el texto se guarda tal cual: acentos, saltos y emojis', async () => {
      // Lo que se guarda es lo que el cliente escribió. Si se recortara o se
      // escapara algo acá, Claude leería otra conversación.
      const clave = nuevaClave();
      const texto = 'hola 👋 quería un turno\npara el sábado, ¿se puede a las 10?  ';

      await agregarDelCliente(clave, { texto, waMessageId: nuevoWamid() });

      expect((await leerHistorial(clave)).mensajes[0]?.texto).toBe(texto);
    });

    pruebaConRedis('una entrada ilegible se saltea y no voltea la lectura', async () => {
      // Lo que hay en Redis lo escribimos nosotros, pero un despliegue que
      // cambie el formato se encuentra con lo que dejó el anterior. Perder una
      // línea del contexto es molesto; que no se pueda leer el historial deja al
      // cliente sin respuesta.
      const aviso = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const clave = nuevaClave();
      await agregarDelCliente(clave, { texto: 'hola', waMessageId: nuevoWamid() });
      await redis.rpush(claveDe(clave), 'no soy json', JSON.stringify({ rol: 'marciano' }));
      await agregarDelAgente(clave, 'acá estoy');

      const { mensajes } = await leerHistorial(clave);

      expect(mensajes.map((m) => m.texto)).toEqual(['hola', 'acá estoy']);
      expect(aviso).toHaveBeenCalledTimes(2);
      // Y lo que se registra no incluye lo ilegible: puede ser el texto de un cliente.
      const registro = aviso.mock.calls.map((argumentos) => argumentos.join(' ')).join(' ');
      expect(registro).not.toContain('no soy json');
    });
  });

  describe('cuando Redis no contesta lo que dice su contrato', () => {
    pruebaConRedis('si la transacción no responde, tira en vez de dar por guardado', async () => {
      // Esto pasa de verdad cuando la conexión se corta en medio de la
      // transacción: `exec()` devuelve `null`. Con un Redis sano no se puede
      // provocar, así que **acá sí va un doble**: lo que se prueba no es Redis
      // sino qué hacemos cuando Redis no contesta lo que promete. Sin el
      // chequeo, el mensaje se perdería y el alta diría que todo salió bien.
      const falsa = {
        rpush: () => falsa,
        ltrim: () => falsa,
        expire: () => falsa,
        exec: () => Promise.resolve(null),
      };
      vi.spyOn(redis, 'multi').mockReturnValue(falsa as unknown as ReturnType<typeof redis.multi>);

      await expect(
        agregarDelCliente(nuevaClave(), { texto: 'hola', waMessageId: nuevoWamid() }),
      ).rejects.toThrow(/historial/i);
    });
  });

  describe('qué conversación es cuál', () => {
    pruebaConRedis('dos clientes de la misma barbería no se mezclan', async () => {
      const barberiaId = `${PREFIJO}-brb-compartida`;
      const uno = { barberiaId, telefono: '543415551234' };
      const otro = { barberiaId, telefono: '543415559999' };

      await agregarDelCliente(uno, { texto: 'soy uno', waMessageId: nuevoWamid() });
      await agregarDelCliente(otro, { texto: 'soy otro', waMessageId: nuevoWamid() });

      expect((await leerHistorial(uno)).mensajes.map((m) => m.texto)).toEqual(['soy uno']);
      expect((await leerHistorial(otro)).mensajes.map((m) => m.texto)).toEqual(['soy otro']);
    });

    pruebaConRedis('el mismo teléfono en dos barberías son dos conversaciones', async () => {
      // Multi-tenant desde el día uno: el mismo cliente puede escribirle a dos
      // barberías y cada una tiene que ver solo lo suyo.
      const telefono = '543415551234';
      const una = { barberiaId: `${PREFIJO}-brb-a`, telefono };
      const otra = { barberiaId: `${PREFIJO}-brb-b`, telefono };

      await agregarDelCliente(una, { texto: 'turno en la a', waMessageId: nuevoWamid() });

      expect((await leerHistorial(otra)).mensajes).toEqual([]);
      expect((await leerHistorial(otra)).sesionNueva).toBe(true);
      expect((await leerHistorial(una)).mensajes).toHaveLength(1);
    });

    pruebaConRedis('el teléfono tiene que venir canónico: acá no se normaliza', async () => {
      // A propósito, y es la contracara de lo que hace el parser (T21): la
      // normalización se aplica una sola vez, en el borde. Si este módulo
      // normalizara de nuevo, un llamador que pasa el número crudo andaría acá y
      // fallaría al buscar el `Cliente` en Postgres, que es el peor lugar para
      // descubrirlo. El tipo lo dice y este test lo deja fijado.
      const barberiaId = `${PREFIJO}-brb-canonico`;
      const canonico = { barberiaId, telefono: '543415551234' };
      const conElNueve = { barberiaId, telefono: '5493415551234' };

      await agregarDelCliente(canonico, { texto: 'hola', waMessageId: nuevoWamid() });

      expect((await leerHistorial(conElNueve)).mensajes).toEqual([]);
    });
  });

  describe('las llamadas a herramientas, que también son parte del intercambio (T40)', () => {
    pruebaConRedis('se guarda la llamada, su resultado y el texto que vio el cliente', async () => {
      // Sin esto el modelo no tiene cómo saber que una herramienta ya corrió:
      // es lo que hacía que a "sí, confirmame" volviera a pedir preparar_turno.
      const clave = nuevaClave();
      await agregarDelCliente(clave, { texto: 'el martes a las 2', waMessageId: nuevoWamid() });
      await agregarLlamada(clave, {
        funcion: 'preparar_turno',
        argumentos: { servicio_id: 'srv-corte', inicio: '2027-05-04T17:00:00-03:00' },
        resultado: 'PROPUESTA',
        texto: 'Corte de pelo el martes a las 14:00. Confirmame y queda tomado.',
      });

      const { mensajes } = await leerHistorial(clave);

      expect(mensajes).toHaveLength(2);
      const llamada = mensajes[1];
      if (llamada === undefined || llamada.rol !== 'herramienta') {
        throw new Error('se esperaba una entrada de herramienta');
      }
      expect(llamada.funcion).toBe('preparar_turno');
      expect(llamada.argumentos).toEqual({
        servicio_id: 'srv-corte',
        inicio: '2027-05-04T17:00:00-03:00',
      });
      expect(llamada.resultado).toBe('PROPUESTA');
      expect(llamada.texto).toContain('Confirmame');
    });

    pruebaConRedis('ocupa un solo lugar de la ventana, no tres', async () => {
      // Es la razón de guardarla junta: la API exige que cada `tool_use` vaya
      // seguido de su `tool_result`, y con tres entradas el recorte de la lista
      // podría partir el par y hacer fallar la llamada entera con un 400.
      const clave = nuevaClave();
      for (let i = 0; i < MAXIMO_MENSAJES; i++) {
        await agregarDelCliente(clave, { texto: `mensaje ${i}`, waMessageId: nuevoWamid() });
      }
      await agregarLlamada(clave, {
        funcion: 'consultar_turno',
        argumentos: {},
        resultado: 'SIN_TURNO',
        texto: 'No te encuentro ningún turno.',
      });

      const { mensajes } = await leerHistorial(clave);

      expect(mensajes).toHaveLength(MAXIMO_MENSAJES);
      // Se cayó el más viejo y entró la llamada entera, sin partirse.
      expect(mensajes[0]?.texto).toBe('mensaje 1');
      expect(mensajes[MAXIMO_MENSAJES - 1]?.rol).toBe('herramienta');
    });

    pruebaConRedis('las entradas del formato viejo se siguen leyendo', async () => {
      // Al desplegar T40, lo que ya está en Redis tiene la forma de antes y vive
      // 48 h más. Si el esquema nuevo las rechazara, `interpretar` las saltearía
      // como ilegibles y cualquier conversación en curso perdería su contexto.
      const clave = nuevaClave();
      await redis.rpush(
        claveDe(clave),
        JSON.stringify({ rol: 'cliente', texto: 'hola', en: 1, waMessageId: 'wamid.viejo' }),
        JSON.stringify({ rol: 'agente', texto: 'buenas!', en: 2 }),
      );

      const { mensajes } = await leerHistorial(clave);

      expect(mensajes.map((m) => [m.rol, m.texto])).toEqual([
        ['cliente', 'hola'],
        ['agente', 'buenas!'],
      ]);
    });

    pruebaConRedis('una llamada sin función no se puede leer, y se saltea', async () => {
      const clave = nuevaClave();
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      await redis.rpush(
        claveDe(clave),
        JSON.stringify({ rol: 'cliente', texto: 'hola', en: 1, waMessageId: 'wamid.x' }),
        JSON.stringify({ rol: 'herramienta', argumentos: {}, resultado: 'ok', texto: 'x', en: 2 }),
      );

      const { mensajes } = await leerHistorial(clave);

      expect(mensajes.map((m) => m.rol)).toEqual(['cliente']);
    });

    pruebaConRedis('renueva el vencimiento, como cualquier mensaje', async () => {
      const clave = nuevaClave();
      await agregarLlamada(clave, {
        funcion: 'listar_servicios',
        argumentos: {},
        resultado: 'ok',
        texto: 'Tenemos corte de pelo.',
      });

      expect(await redis.ttl(claveDe(clave))).toBeGreaterThan(TTL_HISTORIAL_SEGUNDOS - 60);
    });

    /**
     * T52n: los datos que respaldan el texto ante el modelo. Lo que se prueba
     * acá es sobre todo el **despliegue**: cuando esto salga a producción hay
     * conversaciones en curso con entradas escritas sin el campo, y vencen
     * recién 48 h después.
     */
    pruebaConRedis('los datos dan la vuelta completa', async () => {
      const clave = nuevaClave();
      await agregarDelCliente(clave, { texto: 'tengo turno?', waMessageId: nuevoWamid() });
      await agregarLlamada(clave, {
        funcion: 'consultar_turno',
        argumentos: {},
        resultado: 'TURNO_ACTIVO',
        texto: 'Tenés Corte de pelo el sábado a las 09:20.',
        datos: { turno: { fecha: '2026-11-21', hora: '09:20', servicio: 'Corte de pelo' } },
      });

      const { mensajes } = await leerHistorial(clave);
      const llamada = mensajes[1];
      if (llamada === undefined || llamada.rol !== 'herramienta') {
        throw new Error('se esperaba una entrada de herramienta');
      }

      expect(llamada.datos).toEqual({
        turno: { fecha: '2026-11-21', hora: '09:20', servicio: 'Corte de pelo' },
      });
    });

    pruebaConRedis('una entrada vieja, sin datos, se sigue leyendo igual', async () => {
      // El caso del despliegue, escrito a mano con la forma de antes de T52n.
      // Si el esquema la rechazara, `interpretar` la saltearía por ilegible y
      // esa conversación perdería su contexto en el medio de una charla.
      const clave = nuevaClave();
      await redis.rpush(
        claveDe(clave),
        JSON.stringify({ rol: 'cliente', texto: 'tengo turno?', en: 1, waMessageId: 'wamid.v' }),
        JSON.stringify({
          rol: 'herramienta',
          funcion: 'consultar_turno',
          argumentos: {},
          resultado: 'TURNO_ACTIVO',
          texto: 'Tenés Corte de pelo el sábado a las 09:20.',
          en: 2,
        }),
      );

      const { mensajes } = await leerHistorial(clave);
      const llamada = mensajes[1];
      if (llamada === undefined || llamada.rol !== 'herramienta') {
        throw new Error('la entrada vieja tendría que seguir siendo legible');
      }

      expect(llamada.funcion).toBe('consultar_turno');
      expect(llamada.datos).toBeUndefined();
    });
  });
});
