import { createHmac } from 'crypto';
import { createServer } from 'http';
import type { AddressInfo } from 'net';
import express, { type Express } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { crearRouterWhatsapp, type OpcionesWebhook } from '../../src/webhook/whatsapp.routes';
import type { ClaveConversacion, MensajeEntranteNormalizado } from '../../src/types';

/**
 * El GET de verificación del webhook (lo que Meta pega una sola vez, al cargar
 * la URL en el panel).
 *
 * Es un apretón de manos: Meta manda `hub.mode=subscribe`, el token que
 * configuramos en el panel y un `hub.challenge`. Si el token coincide, hay que
 * devolver el challenge **crudo, como texto plano**; envuelto en JSON, Meta
 * rechaza la configuración y el webhook nunca queda activo.
 *
 * Los tests levantan un servidor de verdad en un puerto libre y le pegan con
 * `fetch`, porque lo que se está probando es justamente la respuesta HTTP: el
 * código, el cuerpo y el `content-type`. Llamar al handler a mano no prueba
 * ninguna de las tres.
 *
 * El token del test es inventado. El real llega en T52 y no se parece a este.
 */
const TOKEN = 'un-verify-token-de-prueba-0123456789';
const CHALLENGE = '1158201444';
/** El app secret del POST. Inventado, igual que el de `whatsapp.signature.test.ts`. */
const APP_SECRET = 'un-app-secret-de-prueba-0123456789';
/** El número de WhatsApp de la barbería del test, como lo manda Meta. */
const PHONE_NUMBER_ID = '123456789012345';

/**
 * Las opciones con las que `src/index.ts` arma el router, con todo falso.
 *
 * La barbería se resuelve con una función que entra por parámetro: así el router
 * se prueba sin Postgres, y los tests pueden mirar algo que de otra forma no se
 * ve —cuántas veces se consultó y con qué—, que es justo lo que importa cuando
 * la firma no valida.
 */
function opcionesBase(parcial: Partial<OpcionesWebhook> = {}): OpcionesWebhook {
  return {
    verifyToken: TOKEN,
    appSecret: APP_SECRET,
    buscarBarberia: () => Promise.resolve({ id: 'brb-del-test' }),
    anotar: () => Promise.resolve({ duplicado: false }),
    encolar: () => Promise.resolve(),
    avisarQueEscribe: () => Promise.resolve(),
    ...parcial,
  };
}

async function conServidor<T>(app: Express, fn: (base: string) => Promise<T>): Promise<T> {
  const servidor = createServer(app);
  await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', listo));
  const { port } = servidor.address() as AddressInfo;
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    // Sin esto, el socket que `fetch` deja abierto demora el cierre en cada test.
    servidor.closeAllConnections();
    await new Promise<void>((listo) => servidor.close(() => listo()));
  }
}

interface Respuesta {
  status: number;
  cuerpo: string;
  contentType: string | null;
  nosniff: string | null;
}

/** Un GET al webhook con el router montado donde lo monta `src/index.ts`. */
async function verificar(query: string, tokenConfigurado: string = TOKEN): Promise<Respuesta> {
  const app = express();
  app.use(
    '/webhook/whatsapp',
    crearRouterWhatsapp(opcionesBase({ verifyToken: tokenConfigurado })),
  );

  return conServidor(app, async (base) => {
    const respuesta = await fetch(`${base}/webhook/whatsapp${query}`);
    return {
      status: respuesta.status,
      cuerpo: await respuesta.text(),
      contentType: respuesta.headers.get('content-type'),
      nosniff: respuesta.headers.get('x-content-type-options'),
    };
  });
}

/** El apretón de manos completo, como lo arma Meta. */
function handshake(opciones: { mode?: string; token?: string; challenge?: string } = {}): string {
  const { mode = 'subscribe', token = TOKEN, challenge = CHALLENGE } = opciones;
  const query = new URLSearchParams({
    'hub.mode': mode,
    'hub.verify_token': token,
    'hub.challenge': challenge,
  });
  return `?${query.toString()}`;
}

describe('GET /webhook/whatsapp', () => {
  describe('lo que la tarea pide', () => {
    it('con el token correcto devuelve el challenge como texto plano', async () => {
      const respuesta = await verificar(handshake());

      expect(respuesta.status).toBe(200);
      expect(respuesta.cuerpo).toBe(CHALLENGE);
      expect(respuesta.contentType).toMatch(/^text\/plain/);
    });

    it('con un token incorrecto devuelve 403', async () => {
      const respuesta = await verificar(handshake({ token: 'otro-token' }));

      expect(respuesta.status).toBe(403);
    });
  });

  describe('el cuerpo tiene que ser el challenge y nada más', () => {
    it('no va envuelto en JSON', async () => {
      // Esto es lo que rompe la configuración del webhook y no se nota en
      // ningún test que mire solo el código de estado: `res.json(challenge)`
      // devuelve `"1158201444"`, con comillas, y Meta lo rechaza.
      const { cuerpo } = await verificar(handshake());

      expect(cuerpo).not.toContain('"');
      expect(cuerpo).not.toContain('{');
      expect(() => JSON.parse(cuerpo) as unknown).not.toThrow(); // es un número pelado
      expect(cuerpo).toBe(CHALLENGE);
    });

    it('el challenge se devuelve tal como vino, sin interpretarlo', async () => {
      // Meta manda un número, pero acá no se castea a number ni se valida la
      // forma: lo que se devuelve tiene que ser byte por byte lo que llegó, o
      // el apretón de manos falla por una diferencia que nadie ve.
      const raro = 'no-es-un-numero-0987';
      const { cuerpo, status } = await verificar(handshake({ challenge: raro }));

      expect(status).toBe(200);
      expect(cuerpo).toBe(raro);
    });

    it('un challenge con caracteres que hay que escapar en la URL vuelve entero', async () => {
      const conEspacios = '115 820+1444/á';
      const { cuerpo } = await verificar(handshake({ challenge: conEspacios }));

      expect(cuerpo).toBe(conEspacios);
    });

    it('tampoco se le recortan los espacios de los extremos', async () => {
      // Esto lo encontró un mutante: un `trim()` de más es invisible con el
      // challenge de ejemplo y rompe el apretón de manos con cualquier otro.
      // Devolver "lo mismo que vino" no admite excepciones cómodas.
      const conBordes = '  1158201444  ';
      const { cuerpo } = await verificar(handshake({ challenge: conBordes }));

      expect(cuerpo).toBe(conBordes);
    });

    it('la respuesta pide que el navegador no adivine el tipo', async () => {
      // El cuerpo es texto que mandó el que pegó: un `content-type` que el
      // navegador decida por su cuenta convierte este endpoint en un reflejo de
      // lo que venga. Pasarlo requiere el token, pero la cabecera sale una línea.
      const { nosniff } = await verificar(handshake());

      expect(nosniff).toBe('nosniff');
    });
  });

  describe('lo que no completa la verificación', () => {
    it('un modo que no es subscribe', async () => {
      expect((await verificar(handshake({ mode: 'unsubscribe' }))).status).toBe(403);
      expect((await verificar(handshake({ mode: '' }))).status).toBe(403);
    });

    it('sin hub.mode, sin token, o sin nada', async () => {
      expect(
        (await verificar(`?hub.verify_token=${TOKEN}&hub.challenge=${CHALLENGE}`)).status,
      ).toBe(403);
      expect((await verificar(`?hub.mode=subscribe&hub.challenge=${CHALLENGE}`)).status).toBe(403);
      expect((await verificar('')).status).toBe(403);
    });

    it('un token vacío no coincide con nada', async () => {
      expect((await verificar(handshake({ token: '' }))).status).toBe(403);
    });

    it('con el token configurado vacío no pasa ni el vacío', async () => {
      // Un token esperado vacío es un token conocido. `env.ts` no deja arrancar
      // sin él, pero el router lo recibe por parámetro y no puede confiar en eso.
      expect((await verificar(handshake({ token: '' }), '')).status).toBe(403);
      expect((await verificar(handshake(), '')).status).toBe(403);
    });

    it('el token correcto con algo pegado adelante o atrás', async () => {
      expect((await verificar(handshake({ token: `${TOKEN}x` }))).status).toBe(403);
      expect((await verificar(handshake({ token: `x${TOKEN}` }))).status).toBe(403);
      expect((await verificar(handshake({ token: TOKEN.slice(0, -1) }))).status).toBe(403);
    });

    it('el token con otro uso de mayúsculas', async () => {
      expect((await verificar(handshake({ token: TOKEN.toUpperCase() }))).status).toBe(403);
    });

    it('el mismo parámetro repetido, que llega como lista', async () => {
      // `?hub.verify_token=malo&hub.verify_token=<bueno>` le da a express un
      // array. Si se comparara `String(valor)`, quedaría `"malo,<bueno>"`, pero
      // alcanza con que un día alguien tome `valor[0]` o `valor.at(-1)` para que
      // un atacante elija cuál de los dos se mira. Una lista no es un token.
      const repetido = `?hub.mode=subscribe&hub.verify_token=malo&hub.verify_token=${TOKEN}&hub.challenge=${CHALLENGE}`;
      expect((await verificar(repetido)).status).toBe(403);

      const modoRepetido = `?hub.mode=subscribe&hub.mode=subscribe&hub.verify_token=${TOKEN}&hub.challenge=${CHALLENGE}`;
      expect((await verificar(modoRepetido)).status).toBe(403);
    });

    it('un token que express parsea como objeto', async () => {
      // `hub.verify_token[algo]=x` es un objeto para el parser de express.
      const query = `?hub.mode=subscribe&hub.verify_token[a]=${TOKEN}&hub.challenge=${CHALLENGE}`;
      expect((await verificar(query)).status).toBe(403);
    });

    it('el 403 no cuenta nada: ni el token esperado ni si existía', async () => {
      // Un mensaje de error que diga "el token no coincide con el configurado"
      // ya confirma que hay uno configurado. Este endpoint no tiene nada que
      // explicarle a quien no acertó.
      const { cuerpo } = await verificar(handshake({ token: 'otro-token' }));

      expect(cuerpo).not.toContain(TOKEN);
      expect(cuerpo.length).toBeLessThan(40);
    });
  });

  describe('el token está bien pero el apretón de manos no', () => {
    it('sin challenge no hay nada que devolver: 400 y no 200', async () => {
      // Un 200 con el cuerpo vacío parece un éxito en nuestros logs y no lo es:
      // Meta espera el challenge. 400 porque el pedido está incompleto, no 403,
      // que diría que el token está mal cuando está bien.
      const respuesta = await verificar(`?hub.mode=subscribe&hub.verify_token=${TOKEN}`);

      expect(respuesta.status).toBe(400);
      expect(respuesta.cuerpo).toBe('');
    });

    it('un challenge vacío es lo mismo que no mandarlo', async () => {
      expect((await verificar(handshake({ challenge: '' }))).status).toBe(400);
    });

    it('un challenge repetido tampoco sirve', async () => {
      const query = `?hub.mode=subscribe&hub.verify_token=${TOKEN}&hub.challenge=1&hub.challenge=2`;
      expect((await verificar(query)).status).toBe(400);
    });
  });

  describe('el router', () => {
    it('la verificación no depende de la configuración del proceso', async () => {
      // El token entra por parámetro y no leído de `env` adentro del handler:
      // así el router se prueba sin un `.env` completo y dos barberías con dos
      // tokens distintos no necesitan dos procesos. `src/index.ts` es el único
      // que sabe de dónde sale el valor.
      const otro = 'otro-token-de-otra-app-98765';
      expect((await verificar(handshake({ token: otro }), otro)).status).toBe(200);
      expect((await verificar(handshake({ token: otro }))).status).toBe(403);
    });

    it('el GET contesta en la raíz, que es donde Meta pega', async () => {
      // `src/index.ts` lo monta en `/webhook/whatsapp`, así que el handler va en
      // `/`. Si fuera `/verificar`, la URL del panel de Meta sería otra.
      const app = express();
      app.use('/webhook/whatsapp', crearRouterWhatsapp(opcionesBase()));

      const respuesta = await conServidor(app, (base) =>
        fetch(`${base}/webhook/whatsapp/otra-cosa${handshake()}`),
      );
      expect(respuesta.status).toBe(404);
    });
  });
});

/** Firma un cuerpo como lo firma Meta: HMAC-SHA256 de los bytes crudos. */
function firmar(cuerpo: string, secreto: string = APP_SECRET): string {
  return 'sha256=' + createHmac('sha256', secreto).update(cuerpo, 'utf8').digest('hex');
}

function mensajeDeTexto(texto = 'hola', id = 'wamid.1'): Record<string, unknown> {
  return {
    from: '5493415551234',
    id,
    timestamp: '1790000711',
    type: 'text',
    text: { body: texto },
  };
}

/** El cuerpo crudo que mandaría Meta. Lo que se firma es exactamente esta cadena. */
function payload(contenido: Record<string, unknown>, phoneNumberId = PHONE_NUMBER_ID): string {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: { metadata: { phone_number_id: phoneNumberId }, ...contenido },
          },
        ],
      },
    ],
  });
}

/**
 * Una cola falsa que anota qué conversaciones se encolaron.
 *
 * `encolar` entra por parámetro por lo mismo que `buscarBarberia`: es la única
 * forma de que un test vea algo que de otro modo no se ve —que con una firma
 * inválida, o con un número que no es de ninguna barbería, **no se encola
 * nada**— y de que estos tests sigan corriendo sin Redis.
 */
function espiaEncolar(resultado: Promise<void> = Promise.resolve()) {
  const encoladas: ClaveConversacion[] = [];
  return {
    encoladas,
    encolar: (clave: ClaveConversacion) => {
      encoladas.push(clave);
      return resultado;
    },
  };
}

/**
 * Una bandeja falsa que anota qué mensajes entraron, y puede decir que alguno
 * era un duplicado.
 *
 * Entra por parámetro por lo mismo que `encolar`: es lo que permite ver que el
 * mensaje se guarda **antes** de encolar y que un reintento de Meta no llega a
 * la cola, sin levantar Redis.
 */
function espiaAnotar(duplicados: string[] = []) {
  const anotados: { clave: ClaveConversacion; mensaje: MensajeEntranteNormalizado }[] = [];
  const orden: string[] = [];

  return {
    anotados,
    orden,
    anotar: async (clave: ClaveConversacion, mensaje: MensajeEntranteNormalizado) => {
      anotados.push({ clave, mensaje });
      orden.push(`anotar:${mensaje.waMessageId}`);

      return { duplicado: duplicados.includes(mensaje.waMessageId) };
    },
  };
}

/**
 * Un aviso de escritura falso que anota por qué mensajes se avisó (T52i).
 *
 * Entra por parámetro por lo mismo que `encolar`: es la única forma de ver que
 * **no** se avisa por un duplicado ni por un número que no es de ninguna
 * barbería, sin tocar la Graph API.
 */
function espiaAviso(resultado: () => Promise<void> = () => Promise.resolve()) {
  const avisados: string[] = [];
  return {
    avisados,
    // El resultado se arma **al llamar** y no antes: una promesa rechazada que
    // espera guardada en una variable queda sin dueño durante un tick, y Node la
    // denuncia como `unhandled rejection`. Vitest la cuenta como error del
    // archivo y sale con código 1 aunque no falle ningún test.
    avisarQueEscribe: (_phoneNumberId: string, waMessageId: string) => {
      avisados.push(waMessageId);
      return resultado();
    },
  };
}

/** Un mensaje de audio: el tipo que no se puede leer, y que igual hay que contestar. */
function mensajeDeAudio(id = 'wamid.audio'): Record<string, unknown> {
  return {
    from: '5493415551234',
    id,
    timestamp: '1790000711',
    type: 'audio',
    audio: { id: '1234567890', mime_type: 'audio/ogg; codecs=opus' },
  };
}

/** Una barbería falsa que anota con qué número la fueron a buscar. */
function espia(resultado: { id: string } | null = { id: 'brb-del-test' }) {
  const buscados: string[] = [];
  return {
    buscados,
    buscarBarberia: (phoneNumberId: string) => {
      buscados.push(phoneNumberId);
      return Promise.resolve(resultado);
    },
  };
}

interface Posteo {
  status: number;
  cuerpo: string;
  ms: number;
}

async function postear(
  cuerpo: string,
  opciones: {
    parcial?: Partial<OpcionesWebhook>;
    firma?: string | null;
    contentType?: string;
  } = {},
): Promise<Posteo> {
  const { parcial = {}, firma = firmar(cuerpo), contentType = 'application/json' } = opciones;
  const app = express();
  app.use('/webhook/whatsapp', crearRouterWhatsapp(opcionesBase(parcial)));

  // La cabecera va con el nombre literal que manda Meta, no con la constante:
  // así el test se rompe si la constante deja de coincidir.
  const cabeceras: Record<string, string> = { 'content-type': contentType };
  if (firma !== null) cabeceras['x-hub-signature-256'] = firma;

  return conServidor(app, async (base) => {
    const inicio = Date.now();
    const respuesta = await fetch(`${base}/webhook/whatsapp`, {
      method: 'POST',
      headers: cabeceras,
      body: cuerpo,
    });
    return { status: respuesta.status, cuerpo: await respuesta.text(), ms: Date.now() - inicio };
  });
}

describe('POST /webhook/whatsapp', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('lo que la tarea pide', () => {
    it('el payload de ejemplo del plan devuelve 200 en menos de un segundo', async () => {
      // El cuerpo es el de la sección 5 del plan, con el acento del mensaje
      // real: lo que se firma son bytes, así que un cuerpo con acentos que
      // valida es también la prueba de que no se reserializó en el camino.
      const cuerpo = payload({
        contacts: [{ profile: { name: 'Mateo' }, wa_id: '5493415551234' }],
        messages: [mensajeDeTexto('hola, quería sacar un turno para el sábado a la tarde')],
      });

      const respuesta = await postear(cuerpo);

      expect(respuesta.status).toBe(200);
      expect(respuesta.ms).toBeLessThan(1000);
    });

    it('con una firma inválida devuelve 401', async () => {
      const cuerpo = payload({ messages: [mensajeDeTexto()] });

      const respuesta = await postear(cuerpo, { firma: firmar(cuerpo, 'otro-app-secret') });

      expect(respuesta.status).toBe(401);
      // Sin cuerpo: no hay nada que explicarle a quien no tiene el secreto.
      expect(respuesta.cuerpo).toBe('');
    });
  });

  describe('la firma es lo primero y nada pasa sin ella', () => {
    it('sin la cabecera de firma', async () => {
      const cuerpo = payload({ messages: [mensajeDeTexto()] });
      expect((await postear(cuerpo, { firma: null })).status).toBe(401);
    });

    it('con una firma inválida no se consulta la base ni se procesa nada', async () => {
      // Esto es lo que hace que la firma sirva para algo: si el tenant se
      // resolviera antes, cualquiera que descubra la URL haría una consulta por
      // cada POST, y con el payload adecuado se haría pasar por el barbero.
      const cuerpo = payload({ messages: [mensajeDeTexto()] });
      const { buscados, buscarBarberia } = espia();

      await postear(cuerpo, { parcial: { buscarBarberia }, firma: 'sha256=' + 'a'.repeat(64) });
      await new Promise((listo) => setTimeout(listo, 25));

      expect(buscados).toEqual([]);
    });

    it('un cuerpo que express no parsea no tiene cuerpo crudo: 401', async () => {
      // `express.json` solo corre —y con él el `verify` que guarda los bytes—
      // cuando el content-type es JSON. Sin bytes no hay con qué comparar, y la
      // respuesta es la misma que con una firma mal hecha.
      const cuerpo = payload({ messages: [mensajeDeTexto()] });

      expect((await postear(cuerpo, { contentType: 'text/plain' })).status).toBe(401);
    });

    it('un cuerpo firmado con el secreto vacío no vale', async () => {
      const cuerpo = payload({ messages: [mensajeDeTexto()] });

      const respuesta = await postear(cuerpo, {
        parcial: { appSecret: '' },
        firma: firmar(cuerpo, ''),
      });

      expect(respuesta.status).toBe(401);
    });
  });

  describe('el 200 sale antes del trabajo (D4, RNF-1)', () => {
    it('la respuesta no espera a que se resuelva la barbería', async () => {
      // Meta reintenta si el 200 no llega rápido, y acá adentro lo que sigue es
      // una consulta a Postgres, Redis y —desde T29— una llamada a Claude, que
      // tarda segundos. Si la respuesta esperara, cada mensaje lento se
      // duplicaría. El test lo fuerza: la barbería no se resuelve nunca hasta
      // que el propio test la libera, y el 200 tiene que haber llegado igual.
      let liberar = (): void => undefined;
      const esperar = new Promise<void>((listo) => {
        liberar = () => listo();
      });
      const buscados: string[] = [];

      const respuesta = await postear(payload({ messages: [mensajeDeTexto()] }), {
        parcial: {
          buscarBarberia: async (phoneNumberId) => {
            buscados.push(phoneNumberId);
            await esperar;
            return { id: 'brb-del-test' };
          },
        },
      });

      expect(respuesta.status).toBe(200);
      expect(respuesta.ms).toBeLessThan(500);

      // Y el trabajo igual se hizo: el 200 temprano no es un atajo para no hacerlo.
      liberar();
      await vi.waitFor(() => expect(buscados).toEqual([PHONE_NUMBER_ID]));
    });
  });

  describe('resolución de la barbería por phone_number_id', () => {
    it('se busca por el número al que le escribieron', async () => {
      const { buscados, buscarBarberia } = espia();

      await postear(payload({ messages: [mensajeDeTexto()] }, '999888777666555'), {
        parcial: { buscarBarberia },
      });

      await vi.waitFor(() => expect(buscados).toEqual(['999888777666555']));
    });

    it('dos mensajes del mismo número se resuelven con una sola consulta', async () => {
      // Meta agrupa los mensajes en un POST. Una consulta por mensaje es una
      // consulta de más por cada cliente que escribe dos veces seguidas.
      const { buscados, buscarBarberia } = espia();
      const cuerpo = payload({
        messages: [mensajeDeTexto('hola', 'wamid.1'), mensajeDeTexto('estás?', 'wamid.2')],
      });

      await postear(cuerpo, { parcial: { buscarBarberia } });

      await vi.waitFor(() => expect(buscados).toEqual([PHONE_NUMBER_ID]));
    });

    it('dos números distintos en el mismo POST se resuelven cada uno con el suyo', async () => {
      const { buscados, buscarBarberia } = espia();
      const una = JSON.parse(payload({ messages: [mensajeDeTexto('hola', 'wamid.1')] }, '111')) as {
        entry: unknown[];
      };
      const otra = JSON.parse(
        payload({ messages: [mensajeDeTexto('hola', 'wamid.2')] }, '222'),
      ) as {
        entry: unknown[];
      };
      const cuerpo = JSON.stringify({
        object: 'whatsapp_business_account',
        entry: [...una.entry, ...otra.entry],
      });

      await postear(cuerpo, { parcial: { buscarBarberia } });

      await vi.waitFor(() => expect(buscados).toEqual(['111', '222']));
    });

    it('un acuse de entrega devuelve 200 y no consulta nada', async () => {
      const { buscados, buscarBarberia } = espia();
      const cuerpo = payload({
        statuses: [{ id: 'wamid.HBgM', status: 'delivered', recipient_id: '5493415551234' }],
      });

      const respuesta = await postear(cuerpo, { parcial: { buscarBarberia } });
      await new Promise((listo) => setTimeout(listo, 25));

      expect(respuesta.status).toBe(200);
      expect(buscados).toEqual([]);
    });

    it('un número que no es de ninguna barbería: 200, queda registrado y no rompe', async () => {
      // El plan lo dice explícito: no es un error de Meta, así que 200. Pero si
      // pasa, alguien configuró un número en el panel y no en la base, y eso hay
      // que poder verlo.
      const aviso = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { buscarBarberia } = espia(null);

      const respuesta = await postear(payload({ messages: [mensajeDeTexto()] }), {
        parcial: { buscarBarberia },
      });

      expect(respuesta.status).toBe(200);
      await vi.waitFor(() => expect(aviso).toHaveBeenCalledTimes(1));
      expect(String(aviso.mock.calls[0]?.[0])).toContain(PHONE_NUMBER_ID);
    });

    it('lo que queda registrado no incluye datos del cliente', async () => {
      // RNF-6: lo que sirve para depurar es qué número no matcheó, no quién
      // escribió ni qué dijo. Un log con el teléfono y el texto del cliente es
      // acumular datos personales de terceros que nadie va a leer.
      const aviso = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { buscarBarberia } = espia(null);
      const cuerpo = payload({ messages: [mensajeDeTexto('me corto a las 3 porfa')] });

      await postear(cuerpo, { parcial: { buscarBarberia } });

      await vi.waitFor(() => expect(aviso).toHaveBeenCalledTimes(1));
      const registro = aviso.mock.calls.map((argumentos) => argumentos.join(' ')).join(' ');
      expect(registro).not.toContain('5493415551234');
      expect(registro).not.toContain('543415551234');
      expect(registro).not.toContain('me corto a las 3');
    });

    it('si la consulta a la base falla, el 200 ya salió y el error queda registrado', async () => {
      // RNF-2: ningún mensaje queda sin respuesta. Contestarle al cliente que
      // hubo un problema es del orquestador (T29); acá lo único que no puede
      // pasar es que una promesa rechazada se lleve puesto el proceso.
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const respuesta = await postear(payload({ messages: [mensajeDeTexto()] }), {
        parcial: { buscarBarberia: () => Promise.reject(new Error('se cayó Postgres')) },
      });

      expect(respuesta.status).toBe(200);
      await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1));
    });
  });

  describe('encolar el ciclo de la conversación', () => {
    it('un mensaje de texto encola la conversación a la que pertenece', async () => {
      const { encoladas, encolar } = espiaEncolar();
      const { buscarBarberia } = espia({ id: 'brb-la-que-resolvio-el-numero' });

      await postear(payload({ messages: [mensajeDeTexto()] }), {
        parcial: { encolar, buscarBarberia },
      });

      // El teléfono va **canónico**: Meta manda `5493415551234`, con el 9 del
      // celular argentino, y lo que viaja es la forma sin el 9 (D12). Si acá
      // viajara el número crudo, el worker buscaría un `Cliente` que no existe.
      await vi.waitFor(() =>
        expect(encoladas).toEqual([
          { barberiaId: 'brb-la-que-resolvio-el-numero', telefono: '543415551234' },
        ]),
      );
    });

    it('tres mensajes seguidos encolan tres veces la misma conversación', async () => {
      // El caso límite de los mensajes seguidos. Un job por mensaje y no uno
      // por POST: el que no llega a tomar el lock reintenta, y para cuando lo
      // consigue el otro ciclo ya contestó por los dos (T30).
      const { encoladas, encolar } = espiaEncolar();
      const cuerpo = payload({
        messages: [
          mensajeDeTexto('hola', 'wamid.1'),
          mensajeDeTexto('estás?', 'wamid.2'),
          mensajeDeTexto('quiero un turno', 'wamid.3'),
        ],
      });

      await postear(cuerpo, { parcial: { encolar } });

      await vi.waitFor(() => expect(encoladas).toHaveLength(3));
      expect(new Set(encoladas.map((clave) => clave.telefono))).toEqual(new Set(['543415551234']));
    });

    it('dos clientes del mismo número son dos conversaciones', async () => {
      const { encoladas, encolar } = espiaEncolar();
      const otro = { ...mensajeDeTexto('hola', 'wamid.2'), from: '5493415559999' };
      const cuerpo = payload({ messages: [mensajeDeTexto('hola', 'wamid.1'), otro] });

      await postear(cuerpo, { parcial: { encolar } });

      await vi.waitFor(() =>
        expect(encoladas.map((clave) => clave.telefono)).toEqual(['543415551234', '543415559999']),
      );
    });

    it('un audio también se encola: hay que contestarle que solo por texto', async () => {
      const { encoladas, encolar } = espiaEncolar();

      await postear(payload({ messages: [mensajeDeAudio()] }), { parcial: { encolar } });

      await vi.waitFor(() => expect(encoladas).toHaveLength(1));
    });

    it('con una firma inválida no se encola nada', async () => {
      const { encoladas, encolar } = espiaEncolar();
      const cuerpo = payload({ messages: [mensajeDeTexto()] });

      const respuesta = await postear(cuerpo, {
        parcial: { encolar },
        firma: firmar(cuerpo, 'otro-app-secret'),
      });
      await new Promise((listo) => setTimeout(listo, 25));

      expect(respuesta.status).toBe(401);
      expect(encoladas).toEqual([]);
    });

    it('un número que no es de ninguna barbería no se encola', async () => {
      // Sin esto, un job quedaría en la cola con un `barberiaId` inventado y el
      // worker fallaría más tarde, lejos de donde está el problema.
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { encoladas, encolar } = espiaEncolar();
      const { buscarBarberia } = espia(null);

      await postear(payload({ messages: [mensajeDeTexto()] }), {
        parcial: { encolar, buscarBarberia },
      });
      await new Promise((listo) => setTimeout(listo, 25));

      expect(encoladas).toEqual([]);
      // Y se saltea de forma deliberada, no porque algo explote en el camino:
      // sin el corte, encolar con una barbería nula tira y el try/catch se lo
      // come, que es la misma foto desde afuera y un bug distinto.
      expect(error).not.toHaveBeenCalled();
    });

    it('un acuse de entrega no encola nada', async () => {
      const { encoladas, encolar } = espiaEncolar();
      const cuerpo = payload({
        statuses: [{ id: 'wamid.HBgM', status: 'delivered', recipient_id: '5493415551234' }],
      });

      await postear(cuerpo, { parcial: { encolar } });
      await new Promise((listo) => setTimeout(listo, 25));

      expect(encoladas).toEqual([]);
    });

    it('la respuesta no espera a que se encole (RNF-1)', async () => {
      // Encolar es un viaje a Redis. Si la respuesta lo esperara, un Redis
      // lento haría que Meta reintente y el cliente reciba todo dos veces.
      const { encoladas, encolar } = espiaEncolar(new Promise(() => undefined));

      const respuesta = await postear(payload({ messages: [mensajeDeTexto()] }), {
        parcial: { encolar },
      });

      expect(respuesta.status).toBe(200);
      expect(respuesta.ms).toBeLessThan(500);
      // Y el trabajo igual se intentó: el 200 temprano no es un atajo.
      await vi.waitFor(() => expect(encoladas).toHaveLength(1));
    });

    it('si encolar falla, queda registrado y el 200 ya había salido', async () => {
      // RNF-2: que una promesa rechazada se lleve puesto el proceso dejaría sin
      // respuesta a todos los que estén escribiendo, no solo a este.
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const respuesta = await postear(payload({ messages: [mensajeDeTexto()] }), {
        parcial: { encolar: () => Promise.reject(new Error('se cayó Redis')) },
      });

      expect(respuesta.status).toBe(200);
      await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1));
    });
  });

  describe('cuerpos que no son JSON', () => {
    it('un JSON roto pero firmado: 400, y sin el stack adentro', async () => {
      // Sin un manejador de errores propio contesta el de express, que en
      // desarrollo manda el stack en el cuerpo de la respuesta. Este endpoint es
      // público.
      const roto = '{"object":"whatsapp_business_account","entry":[';

      const respuesta = await postear(roto);

      expect(respuesta.status).toBe(400);
      expect(respuesta.cuerpo).toBe('');
      expect(respuesta.cuerpo).not.toContain('SyntaxError');
    });

    it('un JSON roto sin firma: 401, que es lo que corresponde contestarle', async () => {
      // El que no tiene el secreto no se entera de si el cuerpo le gustó al
      // parser: la respuesta es la misma que a cualquier pedido sin firma.
      const roto = '{"object":';

      expect((await postear(roto, { firma: null })).status).toBe(401);
    });

    it('un cuerpo vacío firmado no rompe nada', async () => {
      const respuesta = await postear('');

      expect(respuesta.status).toBe(200);
    });
  });

  describe('avisar que el agente está escribiendo (T52i)', () => {
    it('avisa por el mensaje que entró, con su `wamid`', async () => {
      // Los puntitos tapan los 10 s de la ventana de T52h, y el único que se
      // entera del mensaje a tiempo es el webhook: el job recién despierta al
      // final de esa espera.
      const { avisados, avisarQueEscribe } = espiaAviso();

      await postear(payload({ messages: [mensajeDeTexto()] }), {
        parcial: { avisarQueEscribe },
      });

      await vi.waitFor(() => expect(avisados).toEqual(['wamid.1']));
    });

    it('no avisa por un reintento de Meta', async () => {
      // Medido el 2026-11-18: con el servidor caído, Meta reentregó el mismo
      // mensaje **siete veces**. Sin este corte serían siete avisos por un
      // mensaje que ya se atendió.
      const { anotar } = espiaAnotar(['wamid.1']);
      const { avisados, avisarQueEscribe } = espiaAviso();

      await postear(payload({ messages: [mensajeDeTexto()] }), {
        parcial: { anotar, avisarQueEscribe },
      });
      await new Promise((listo) => setTimeout(listo, 25));

      expect(avisados).toEqual([]);
    });

    it('no avisa por un mensaje a un número que no es de ninguna barbería', async () => {
      const { avisados, avisarQueEscribe } = espiaAviso();

      await postear(payload({ messages: [mensajeDeTexto()] }), {
        parcial: { buscarBarberia: () => Promise.resolve(null), avisarQueEscribe },
      });
      await new Promise((listo) => setTimeout(listo, 25));

      expect(avisados).toEqual([]);
    });

    it('si el aviso falla, el mensaje se encola igual', async () => {
      // La regla que no se negocia: un indicador que no salió no puede dejar a
      // nadie sin respuesta (RNF-2). Es cosmético; la respuesta no.
      const { encoladas, encolar } = espiaEncolar();
      const { avisarQueEscribe } = espiaAviso(() => Promise.reject(new Error('Meta dijo que no')));

      await postear(payload({ messages: [mensajeDeTexto()] }), {
        parcial: { encolar, avisarQueEscribe },
      });

      await vi.waitFor(() =>
        expect(encoladas).toEqual([{ barberiaId: 'brb-del-test', telefono: '543415551234' }]),
      );
    });

    it('el aviso no demora el encolado: no se lo espera', async () => {
      // Si se esperara, un Meta lento correría la respuesta entera hacia el
      // final de los 25 s del indicador, que es lo contrario de lo que se
      // busca.
      const { encoladas, encolar } = espiaEncolar();
      let soltar = (): void => {};
      const colgado = new Promise<void>((listo) => {
        soltar = listo;
      });

      await postear(payload({ messages: [mensajeDeTexto()] }), {
        parcial: { encolar, avisarQueEscribe: () => colgado },
      });

      await vi.waitFor(() => expect(encoladas).toHaveLength(1));
      soltar();
    });

    it('de tres mensajes seguidos, avisa por los tres', async () => {
      // Cada aviso **refresca** los 25 s del indicador, así que el que escribe
      // sin parar lo mantiene vivo hasta el tope de la ventana.
      const { avisados, avisarQueEscribe } = espiaAviso();
      const cuerpo = payload({
        messages: [
          mensajeDeTexto('uno', 'wamid.1'),
          mensajeDeTexto('dos', 'wamid.2'),
          mensajeDeTexto('tres', 'wamid.3'),
        ],
      });

      await postear(cuerpo, { parcial: { avisarQueEscribe } });

      await vi.waitFor(() => expect(avisados).toEqual(['wamid.1', 'wamid.2', 'wamid.3']));
    });
  });

  describe('guardar el mensaje antes de encolar', () => {
    it('el mensaje entra a la bandeja y después se encola', async () => {
      // El orden no es un detalle: el job dice solo *de quién* hay algo nuevo
      // (T26), así que si se encolara antes, el worker podría llegar a leer el
      // historial antes de que el mensaje esté y no encontrar nada que atender.
      const anotar = espiaAnotar();
      const { encolar } = espiaEncolar();
      const espiado = async (clave: ClaveConversacion) => {
        anotar.orden.push('encolar');
        return encolar(clave);
      };

      await postear(payload({ messages: [mensajeDeTexto()] }), {
        parcial: { anotar: anotar.anotar, encolar: espiado },
      });

      await vi.waitFor(() => expect(anotar.orden).toEqual(['anotar:wamid.1', 'encolar']));
    });

    it('lo que se anota es el mensaje normalizado, con el teléfono canónico', async () => {
      const { anotados, anotar } = espiaAnotar();

      await postear(payload({ messages: [mensajeDeTexto()] }), { parcial: { anotar } });

      await vi.waitFor(() => expect(anotados).toHaveLength(1));
      expect(anotados[0]?.clave).toEqual({
        barberiaId: 'brb-del-test',
        telefono: '543415551234',
      });
      expect(anotados[0]?.mensaje).toMatchObject({
        tipo: 'texto',
        texto: 'hola',
        waMessageId: 'wamid.1',
      });
    });

    it('un reintento de Meta no llega a la cola', async () => {
      // El agujero que T26 dejó anotado: sin la deduplicación acá, el mismo
      // mensaje se encola dos veces y el cliente recibe dos respuestas.
      const { anotados, anotar } = espiaAnotar(['wamid.1']);
      const { encoladas, encolar } = espiaEncolar();

      await postear(payload({ messages: [mensajeDeTexto()] }), { parcial: { anotar, encolar } });
      await new Promise((listo) => setTimeout(listo, 25));

      expect(anotados).toHaveLength(1);
      expect(encoladas).toEqual([]);
    });

    it('de tres mensajes, el repetido es el único que no se encola', async () => {
      const { anotar } = espiaAnotar(['wamid.2']);
      const { encoladas, encolar } = espiaEncolar();
      const cuerpo = payload({
        messages: [
          mensajeDeTexto('uno', 'wamid.1'),
          mensajeDeTexto('dos', 'wamid.2'),
          mensajeDeTexto('tres', 'wamid.3'),
        ],
      });

      await postear(cuerpo, { parcial: { anotar, encolar } });

      await vi.waitFor(() => expect(encoladas).toHaveLength(2));
    });

    it('con una firma inválida no se anota nada', async () => {
      const { anotados, anotar } = espiaAnotar();
      const cuerpo = payload({ messages: [mensajeDeTexto()] });

      await postear(cuerpo, {
        parcial: { anotar },
        firma: firmar(cuerpo, 'otro-app-secret'),
      });
      await new Promise((listo) => setTimeout(listo, 25));

      expect(anotados).toEqual([]);
    });

    it('un número que no es de ninguna barbería no se anota', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { anotados, anotar } = espiaAnotar();
      const { buscarBarberia } = espia(null);

      await postear(payload({ messages: [mensajeDeTexto()] }), {
        parcial: { anotar, buscarBarberia },
      });
      await new Promise((listo) => setTimeout(listo, 25));

      expect(anotados).toEqual([]);
    });

    it('si la bandeja falla, el mensaje no se encola y el proceso sigue vivo', async () => {
      // Encolar un mensaje que no se guardó sería un job que no encuentra nada
      // que atender: el cliente queda sin respuesta igual, pero además con un
      // job dando vueltas.
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { encoladas, encolar } = espiaEncolar();
      const anotar = () => Promise.reject(new Error('se cayó Redis'));

      const respuesta = await postear(payload({ messages: [mensajeDeTexto()] }), {
        parcial: { anotar, encolar },
      });
      await new Promise((listo) => setTimeout(listo, 25));

      expect(respuesta.status).toBe(200);
      expect(encoladas).toEqual([]);
      expect(error).toHaveBeenCalled();
    });

    it('un acuse de entrega no anota nada', async () => {
      const { anotados, anotar } = espiaAnotar();
      const cuerpo = payload({
        statuses: [{ id: 'wamid.HBgM', status: 'delivered', recipient_id: '5493415551234' }],
      });

      await postear(cuerpo, { parcial: { anotar } });
      await new Promise((listo) => setTimeout(listo, 25));

      expect(anotados).toEqual([]);
    });
  });
});
