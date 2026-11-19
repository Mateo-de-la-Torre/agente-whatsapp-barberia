import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MensajeParaMandar } from '../../src/messages/mensaje';
import {
  armarPayload,
  armarPayloadDeContacto,
  armarPayloadDeEscritura,
  crearAvisoDeEscritura,
  crearEnvioPorWhatsApp,
  ErrorDeWhatsApp,
  ESPERA_ENTRE_INTENTOS_MS,
  VERSION_GRAPH,
} from '../../src/webhook/whatsapp.client';

/**
 * El envío real por la Cloud API (T44): la segunda y última parte del proyecto
 * que habla con una API ajena.
 *
 * Ningún test de acá sale a la red, y no es por disciplina sino porque no
 * puede: el `fetch` entra **por parámetro**, igual que el cliente del SDK de
 * Claude. `npm test` corre sin `WHATSAPP_ACCESS_TOKEN` y sin túnel.
 *
 * Lo que se prueba son tres cosas:
 *
 * 1. **La forma del payload**, que es la de la sección 6 del plan. Un campo de
 *    más o un `type` equivocado hace que WhatsApp rechace el mensaje entero, y
 *    eso en el teléfono se ve como un agente que no contestó.
 * 2. **Qué se reintenta y qué no.** Los topes de Meta llegan como HTTP 400 con
 *    un `error.code`, no como 429, así que la decisión se toma por código. Y el
 *    timeout **no se reintenta**: es el único caso donde el mensaje puede haber
 *    salido igual, y la Cloud API no tiene clave de idempotencia, así que
 *    reintentar ahí es la única forma de que el cliente lea dos veces lo mismo.
 * 3. **Que el token no se filtre** a ningún lugar: ni al cuerpo, ni al mensaje
 *    del error, ni al log.
 */

const TOKEN = 'EAAG-token-de-prueba-que-no-sirve-para-nada';
const PHONE_NUMBER_ID = '1290485917491024';

/** Un celular de Rosario con el `9`, como lo escribe una persona. */
const CON_NUEVE = '5493415551234';
/** El mismo, en la forma con la que Meta lo identifica. */
const WA_ID = '543415551234';

const SOLO_TEXTO: MensajeParaMandar = { texto: 'Para mañana tengo 10:40, 14:00 y 18:20.' };

const CON_LISTA: MensajeParaMandar = {
  texto: 'Estos son los servicios, con su precio.',
  lista: {
    boton: 'Ver servicios',
    secciones: [
      {
        titulo: 'Cortes de pelo',
        filas: [{ id: 'srv:srv-a1', titulo: 'Corte de pelo', descripcion: '40 min · $17.000' }],
      },
      {
        titulo: 'Tintura',
        filas: [{ id: 'srv:srv-c1', titulo: 'Global', descripcion: '1 h 15 · $75.000' }],
      },
    ],
  },
};

const CON_BOTONES: MensajeParaMandar = {
  texto: 'Te resumo: Corte de pelo, mañana a las 14:00. ¿Confirmo?',
  botones: [
    { id: 'confirmar', titulo: 'Confirmar' },
    { id: 'cambiar', titulo: 'Ver otros horarios' },
  ],
};

/** El teléfono personal del barbero, escrito como lo escribe una persona. */
const BARBERO = '+54 9 341 111-1111';
/** El mismo, en la forma del `wa_id`. */
const BARBERO_WA_ID = '543411111111';

const CON_TARJETA: MensajeParaMandar = {
  texto: `Esto te lo resuelve mejor el barbero: escribile al ${BARBERO}.`,
  contacto: { nombre: 'Nico Suárez', telefono: BARBERO },
};

/** Lo que devuelve la Graph API cuando el mensaje salió. */
function salioBien(wamid = 'wamid.HBgMNTQ5MzQxNTU1MTIzNBUCABIYEjhDN0Y2'): Response {
  return new Response(
    JSON.stringify({
      messaging_product: 'whatsapp',
      contacts: [{ input: WA_ID, wa_id: WA_ID }],
      messages: [{ id: wamid }],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

/**
 * Un error de la Graph API. El `code` es lo que decide si se reintenta: Meta
 * manda sus topes con HTTP 400 y el código adentro del cuerpo.
 */
function falloConCodigo(status: number, code: number, mensaje = 'algo no anduvo'): Response {
  return new Response(
    JSON.stringify({
      error: {
        message: mensaje,
        type: 'OAuthException',
        code,
        fbtrace_id: 'Az8dFbL5pQr',
      },
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );
}

/** El `fetch` doble: devuelve las respuestas que se le den, en orden. */
function fetchQueDevuelve(...respuestas: (Response | Error)[]) {
  let i = 0;

  return vi.fn(async (_url: string, _opciones: RequestInit) => {
    const proxima = respuestas[Math.min(i, respuestas.length - 1)];
    i += 1;
    if (proxima instanceof Error) throw proxima;

    // Clonar: un `Response` ya leído no se puede volver a leer, y el mismo
    // doble puede contestar dos intentos.
    return proxima.clone();
  });
}

/** El envío, con el `fetch` doble y sin esperar de verdad entre intentos. */
function envio(pedir: ReturnType<typeof fetchQueDevuelve>, esperar = vi.fn(async () => {})) {
  return {
    enviar: crearEnvioPorWhatsApp({
      accessToken: TOKEN,
      phoneNumberId: PHONE_NUMBER_ID,
      fetch: pedir as unknown as typeof globalThis.fetch,
      esperar,
    }),
    esperar,
  };
}

/** El cuerpo con el que se llamó a `fetch`, ya parseado. */
function cuerpoDelPedido(pedir: ReturnType<typeof fetchQueDevuelve>, intento = 0): unknown {
  const llamada = pedir.mock.calls[intento];
  if (llamada === undefined) throw new Error(`no hubo un intento ${intento}`);

  return JSON.parse(String(llamada[1].body));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('armarPayload', () => {
  it('un mensaje sin piezas interactivas sale como texto', () => {
    expect(armarPayload(WA_ID, SOLO_TEXTO)).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: WA_ID,
      type: 'text',
      text: { preview_url: false, body: SOLO_TEXTO.texto },
    });
  });

  it('el link no se previsualiza', () => {
    // La dirección de la barbería viaja en varios textos: con la vista previa
    // encendida, WhatsApp le pega un mapa debajo a un mensaje que ya es largo.
    const payload = armarPayload(WA_ID, SOLO_TEXTO) as { text: { preview_url: boolean } };

    expect(payload.text.preview_url).toBe(false);
  });

  it('el número va en la forma con la que Meta lo identifica, sin el 9', () => {
    // D12: el mismo celular llega escrito de las dos maneras. Al mandar, la
    // única que vale es la del `wa_id`.
    const payload = armarPayload(CON_NUEVE, SOLO_TEXTO) as { to: string };

    expect(payload.to).toBe(WA_ID);
  });

  it('con lista sale como interactive/list, con sus secciones y filas', () => {
    expect(armarPayload(WA_ID, CON_LISTA)).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: WA_ID,
      type: 'interactive',
      interactive: {
        type: 'list',
        body: { text: CON_LISTA.texto },
        action: {
          button: 'Ver servicios',
          sections: [
            {
              title: 'Cortes de pelo',
              rows: [{ id: 'srv:srv-a1', title: 'Corte de pelo', description: '40 min · $17.000' }],
            },
            {
              title: 'Tintura',
              rows: [{ id: 'srv:srv-c1', title: 'Global', description: '1 h 15 · $75.000' }],
            },
          ],
        },
      },
    });
  });

  it('con botones sale como interactive/button, con el id de cada uno', () => {
    expect(armarPayload(WA_ID, CON_BOTONES)).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: WA_ID,
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: CON_BOTONES.texto },
        action: {
          buttons: [
            { type: 'reply', reply: { id: 'confirmar', title: 'Confirmar' } },
            { type: 'reply', reply: { id: 'cambiar', title: 'Ver otros horarios' } },
          ],
        },
      },
    });
  });

  it('el texto completo viaja igual en los tres tipos (RNF-5)', () => {
    // Lo que se puede hacer tocando se tiene que poder hacer escribiendo, así
    // que el cuerpo del mensaje interactivo dice lo mismo que el texto suelto:
    // el cliente que no toca nada no se pierde nada.
    const cuerpos = [SOLO_TEXTO, CON_LISTA, CON_BOTONES].map((mensaje) => {
      const payload = armarPayload(WA_ID, mensaje) as {
        text?: { body: string };
        interactive?: { body: { text: string } };
      };

      return payload.text?.body ?? payload.interactive?.body.text;
    });

    expect(cuerpos).toEqual([SOLO_TEXTO.texto, CON_LISTA.texto, CON_BOTONES.texto]);
  });

  it('la tarjeta no viaja en el mensaje de texto: son dos mensajes', () => {
    // Un payload `contacts` no tiene cuerpo de texto, así que la línea que
    // explica la derivación y la tarjeta no pueden salir juntas. Lo que no
    // puede pasar es que la tarjeta se cuele acá y Meta rechace el mensaje
    // entero: entonces el cliente derivado no recibiría nada.
    expect(armarPayload(WA_ID, CON_TARJETA)).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: WA_ID,
      type: 'text',
      text: { preview_url: false, body: CON_TARJETA.texto },
    });
  });

  it('si llegaran lista y botones a la vez, gana la lista', () => {
    // Hoy no puede pasar —`componer` pone una cosa o la otra— y el tipo deja
    // los dos campos opcionales, así que la precedencia queda fijada acá en vez
    // de depender del orden de dos `if`.
    const payload = armarPayload(WA_ID, { ...CON_LISTA, botones: CON_BOTONES.botones }) as {
      interactive: { type: string };
    };

    expect(payload.interactive.type).toBe('list');
  });
});

describe('armarPayloadDeContacto (RF-6.3)', () => {
  it('sale con la forma de la sección 6 del plan', () => {
    expect(armarPayloadDeContacto(WA_ID, CON_TARJETA.contacto!)).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: WA_ID,
      type: 'contacts',
      contacts: [
        {
          name: { formatted_name: 'Nico Suárez', first_name: 'Nico' },
          phones: [{ phone: `+${BARBERO_WA_ID}`, type: 'CELL', wa_id: BARBERO_WA_ID }],
        },
      ],
    });
  });

  it('el teléfono del barbero también se canoniza', () => {
    // Lo cargó una persona en `Barberia.telefonoAdmin` y puede venir con el 9,
    // con espacios o con guiones (D12). Un `wa_id` con cualquiera de esas
    // cosas hace que WhatsApp no reconozca el contacto.
    const payload = armarPayloadDeContacto(WA_ID, {
      nombre: 'Nico',
      telefono: BARBERO,
    }) as { contacts: { phones: { phone: string; wa_id: string }[] }[] };

    expect(payload.contacts[0]?.phones[0]).toEqual({
      phone: `+${BARBERO_WA_ID}`,
      type: 'CELL',
      wa_id: BARBERO_WA_ID,
    });
  });

  it('un nombre de una sola palabra no deja el first_name vacío', () => {
    // Meta pide `formatted_name` y al menos otro campo del nombre: con
    // `first_name` en blanco rechaza el mensaje.
    const payload = armarPayloadDeContacto(WA_ID, {
      nombre: "Suncho's BarberStudio",
      telefono: BARBERO,
    }) as { contacts: { name: { formatted_name: string; first_name: string } }[] };

    expect(payload.contacts[0]?.name.formatted_name).toBe("Suncho's BarberStudio");
    expect(payload.contacts[0]?.name.first_name).toBe("Suncho's");
  });
});

/** El `wamid` de un mensaje que entró por el webhook. */
const ENTRANTE = 'wamid.HBgNNTQ5MzQxNTg5OTAyOBUCABIYFjNFQjAyRDFD';

describe('armarPayloadDeEscritura (T52i)', () => {
  it('tiene la forma exacta de la doc de Meta', () => {
    // Escrito a mano contra la doc oficial y no derivado del código: si Meta
    // cambia la forma o alguien le agrega un campo, esto se rompe. Un `type`
    // de más o de menos hace que la Graph API rechace la llamada entera.
    expect(armarPayloadDeEscritura(ENTRANTE)).toEqual({
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: ENTRANTE,
      typing_indicator: { type: 'text' },
    });
  });

  it('no lleva el teléfono del cliente', () => {
    // El aviso viaja por el `wamid` del mensaje entrante y nada más: el
    // destinatario sale de ahí. Un `to` de más sería el teléfono de alguien en
    // un payload que no lo necesita (RNF-6).
    expect(armarPayloadDeEscritura(ENTRANTE)).not.toHaveProperty('to');
  });
});

describe('crearAvisoDeEscritura (T52i)', () => {
  /** El aviso, con el mismo `fetch` doble que el envío. */
  function aviso(pedir: ReturnType<typeof fetchQueDevuelve>) {
    return crearAvisoDeEscritura({
      accessToken: TOKEN,
      fetch: pedir as unknown as typeof globalThis.fetch,
    });
  }

  it('postea al mismo endpoint que los mensajes, con el token', async () => {
    const pedir = fetchQueDevuelve(new Response(JSON.stringify({ success: true })));

    await aviso(pedir)(PHONE_NUMBER_ID, ENTRANTE);

    const [url, opciones] = pedir.mock.calls[0] ?? [];
    expect(url).toBe(`https://graph.facebook.com/${VERSION_GRAPH}/${PHONE_NUMBER_ID}/messages`);
    expect(opciones?.method).toBe('POST');
    expect((opciones?.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(cuerpoDelPedido(pedir)).toEqual(armarPayloadDeEscritura(ENTRANTE));
  });

  it('un rechazo de Meta no tira: el aviso es decorado', async () => {
    // Es la regla entera de esta pieza. El que llama es el webhook, y si esto
    // tirara, un indicador que no salió dejaría el mensaje sin encolar y al
    // cliente sin respuesta (RNF-2). Lo que no se puede mostrar se pierde en
    // silencio; lo que no se puede contestar, no.
    const pedir = fetchQueDevuelve(falloConCodigo(400, 131009));

    await expect(aviso(pedir)(PHONE_NUMBER_ID, ENTRANTE)).resolves.toBeUndefined();
  });

  it('una red caída tampoco', async () => {
    const pedir = fetchQueDevuelve(new Error('ECONNRESET'));

    await expect(aviso(pedir)(PHONE_NUMBER_ID, ENTRANTE)).resolves.toBeUndefined();
  });

  it('no reintenta, ni siquiera un tope de velocidad', async () => {
    // `CODIGOS_QUE_SE_REINTENTAN` es para mensajes que el cliente tiene que
    // leer. Este aviso **se vence**: reintentarlo medio segundo después llega
    // tarde a una espera que dura diez, y gasta una llamada en algo que ya no
    // sirve.
    const pedir = fetchQueDevuelve(falloConCodigo(400, 130429));

    await aviso(pedir)(PHONE_NUMBER_ID, ENTRANTE);

    expect(pedir).toHaveBeenCalledTimes(1);
  });
});

describe('crearEnvioPorWhatsApp', () => {
  it('le pega al número de esta barbería, en la versión del plan', async () => {
    const pedir = fetchQueDevuelve(salioBien());
    await envio(pedir).enviar(WA_ID, SOLO_TEXTO);

    expect(pedir).toHaveBeenCalledTimes(1);
    expect(pedir.mock.calls[0]?.[0]).toBe(
      `https://graph.facebook.com/${VERSION_GRAPH}/${PHONE_NUMBER_ID}/messages`,
    );
  });

  it('una derivación manda dos mensajes: primero el texto y después la tarjeta', async () => {
    // El orden importa y es al revés del que escribió el plan. Si la tarjeta
    // fuera primero y fallara el texto, el cliente recibiría un contacto sin
    // ninguna explicación; así, lo primero que lee es por qué y a dónde
    // escribir, que es lo que RF-6.3 le tiene que dejar.
    const pedir = fetchQueDevuelve(salioBien());
    await envio(pedir).enviar(WA_ID, CON_TARJETA);

    expect(pedir).toHaveBeenCalledTimes(2);
    expect(cuerpoDelPedido(pedir, 0)).toMatchObject({ type: 'text' });
    expect(cuerpoDelPedido(pedir, 1)).toMatchObject({ type: 'contacts' });
  });

  it('si la tarjeta no sale, el envío no falla: el texto ya dijo el número', async () => {
    // La tarjeta es un atajo (RNF-5). Si tirara, el ciclo lo tomaría por un
    // mensaje que no se mandó y le agregaría un "se me complicó algo" a un
    // cliente que ya recibió su respuesta y ya quedó mudo por 12 h.
    const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const pedir = fetchQueDevuelve(salioBien(), falloConCodigo(400, 131026));

    await expect(envio(pedir).enviar(WA_ID, CON_TARJETA)).resolves.toBeUndefined();

    expect(pedir).toHaveBeenCalledTimes(2);
    expect(avisos).toHaveBeenCalled();
  });

  it('si el texto no sale, la tarjeta no se manda y el envío falla', async () => {
    // Al revés que la tarjeta: el texto es el mensaje, y que falle es lo que
    // el ciclo tiene que registrar y avisar (RNF-2).
    const pedir = fetchQueDevuelve(falloConCodigo(400, 131026));

    await expect(envio(pedir).enviar(WA_ID, CON_TARJETA)).rejects.toThrow(ErrorDeWhatsApp);

    expect(pedir).toHaveBeenCalledTimes(1);
  });

  it('el token viaja en el header y no en el cuerpo', async () => {
    const pedir = fetchQueDevuelve(salioBien());
    await envio(pedir).enviar(WA_ID, SOLO_TEXTO);

    const opciones = pedir.mock.calls[0]?.[1];
    const headers = opciones?.headers as Record<string, string>;

    expect(opciones?.method).toBe('POST');
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(headers['Content-Type']).toBe('application/json');
    expect(String(opciones?.body)).not.toContain(TOKEN);
  });

  it('el mensaje que sale es el que armó armarPayload', async () => {
    const pedir = fetchQueDevuelve(salioBien());
    await envio(pedir).enviar(WA_ID, CON_BOTONES);

    expect(cuerpoDelPedido(pedir)).toEqual(armarPayload(WA_ID, CON_BOTONES));
  });

  it('el wamid queda en el log, y el teléfono no', async () => {
    // El `wamid` es con lo que Meta busca un mensaje si alguna vez hay que
    // reclamarle. El número del cliente no va al log: mismo criterio que el del
    // barbero en T28.
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const pedir = fetchQueDevuelve(salioBien('wamid.XYZ'));
    await envio(pedir).enviar(WA_ID, SOLO_TEXTO);

    const linea = log.mock.calls.map((c) => String(c[0])).join('\n');
    expect(linea).toContain('wamid.XYZ');
    expect(linea).not.toContain(WA_ID);
    expect(linea).not.toContain(TOKEN);
  });

  it('una respuesta sin wamid no voltea el envío', async () => {
    // El mensaje salió: el 200 lo dice. El `wamid` sirve para rastrear, así que
    // su ausencia no es motivo para que el ciclo lo tome como un fallo.
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const sinId = new Response(JSON.stringify({ messaging_product: 'whatsapp' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

    await expect(envio(fetchQueDevuelve(sinId)).enviar(WA_ID, SOLO_TEXTO)).resolves.toBeUndefined();
  });

  describe('qué se reintenta', () => {
    it('un tope de Meta se reintenta, aunque venga con HTTP 400', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'log').mockImplementation(() => {});
      const pedir = fetchQueDevuelve(falloConCodigo(400, 130429), salioBien());
      const { enviar, esperar } = envio(pedir);

      await enviar(WA_ID, SOLO_TEXTO);

      expect(pedir).toHaveBeenCalledTimes(2);
      expect(esperar).toHaveBeenCalledWith(ESPERA_ENTRE_INTENTOS_MS);
    });

    it('un 5xx se reintenta: ahí Meta contestó que no lo procesó', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'log').mockImplementation(() => {});
      const pedir = fetchQueDevuelve(falloConCodigo(503, 1), salioBien());

      await envio(pedir).enviar(WA_ID, SOLO_TEXTO);

      expect(pedir).toHaveBeenCalledTimes(2);
    });

    it('la ventana de 24 h cerrada no se reintenta: reintentar no la abre', async () => {
      const pedir = fetchQueDevuelve(falloConCodigo(400, 131047));

      await expect(envio(pedir).enviar(WA_ID, SOLO_TEXTO)).rejects.toThrow(ErrorDeWhatsApp);
      expect(pedir).toHaveBeenCalledTimes(1);
    });

    it('un número que no recibe no se reintenta', async () => {
      const pedir = fetchQueDevuelve(falloConCodigo(400, 131026));

      await expect(envio(pedir).enviar(WA_ID, SOLO_TEXTO)).rejects.toThrow(ErrorDeWhatsApp);
      expect(pedir).toHaveBeenCalledTimes(1);
    });

    it('un token vencido no se reintenta', async () => {
      // 190: reintentar con el mismo token da exactamente lo mismo.
      const pedir = fetchQueDevuelve(falloConCodigo(401, 190));

      await expect(envio(pedir).enviar(WA_ID, SOLO_TEXTO)).rejects.toThrow(ErrorDeWhatsApp);
      expect(pedir).toHaveBeenCalledTimes(1);
    });

    it('un timeout NO se reintenta, para que el cliente no lea dos veces lo mismo', async () => {
      // El único caso ambiguo: la Cloud API no tiene clave de idempotencia, así
      // que si el mensaje salió igual, el reintento lo duplica. Entre duplicar
      // y que el ciclo registre el fallo, se elige lo segundo.
      const timeout = new DOMException('The operation was aborted', 'TimeoutError');
      const pedir = fetchQueDevuelve(timeout, salioBien());

      await expect(envio(pedir).enviar(WA_ID, SOLO_TEXTO)).rejects.toThrow(timeout);
      expect(pedir).toHaveBeenCalledTimes(1);
    });

    it('se reintenta una sola vez, y el segundo fallo sale para afuera', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const pedir = fetchQueDevuelve(falloConCodigo(503, 1), falloConCodigo(503, 1));

      await expect(envio(pedir).enviar(WA_ID, SOLO_TEXTO)).rejects.toThrow(ErrorDeWhatsApp);
      expect(pedir).toHaveBeenCalledTimes(2);
    });
  });

  describe('el error que sale', () => {
    it('lleva el status, el código y el fbtrace_id', async () => {
      const pedir = fetchQueDevuelve(falloConCodigo(400, 131026, 'Message undeliverable'));
      const falla = await envio(pedir)
        .enviar(WA_ID, SOLO_TEXTO)
        .catch((error: unknown) => error);

      expect(falla).toBeInstanceOf(ErrorDeWhatsApp);
      const error = falla as ErrorDeWhatsApp;
      expect(error.status).toBe(400);
      expect(error.codigo).toBe(131026);
      // Lo que Meta pide para buscar un pedido en sus logs.
      expect(error.fbtraceId).toBe('Az8dFbL5pQr');
      expect(error.message).toContain('Message undeliverable');
    });

    it('el token no aparece en el mensaje del error', async () => {
      const pedir = fetchQueDevuelve(falloConCodigo(401, 190, 'Session has expired'));
      const falla = await envio(pedir)
        .enviar(WA_ID, SOLO_TEXTO)
        .catch((error: unknown) => error);

      expect(String(falla)).not.toContain(TOKEN);
    });

    it('un cuerpo que no es JSON tampoco deja pasar el fallo como si anduviera', async () => {
      // Un 502 de un proxy delante de Meta devuelve HTML. Sin esto, leer el
      // cuerpo explotaría con otro error y el de verdad se perdería.
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const html = new Response('<html>Bad gateway</html>', { status: 502 });
      const pedir = fetchQueDevuelve(html, html);

      const falla = await envio(pedir)
        .enviar(WA_ID, SOLO_TEXTO)
        .catch((error: unknown) => error);

      expect(falla).toBeInstanceOf(ErrorDeWhatsApp);
      expect((falla as ErrorDeWhatsApp).status).toBe(502);
      expect((falla as ErrorDeWhatsApp).codigo).toBeNull();
    });
  });
});
