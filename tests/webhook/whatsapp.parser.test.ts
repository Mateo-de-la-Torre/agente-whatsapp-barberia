import { describe, expect, it } from 'vitest';
import { parsearPayload } from '../../src/webhook/whatsapp.parser';

/**
 * El parseo del payload de Meta (paso 4 del POST).
 *
 * Lo que entra acá viene de afuera y ya pasó la firma, así que es auténtico pero
 * no por eso tiene la forma que esperamos: la Graph API suma campos, manda
 * acuses de entrega por el mismo webhook y tiene tipos de mensaje que este
 * sistema no atiende. El parser es el único lugar donde el payload crudo se
 * mira; de acá sale una lista de mensajes normalizados y nada más.
 *
 * Los payloads de los cuatro primeros tests están copiados de la sección 5 del
 * plan, con la forma y el espaciado con que los manda Meta.
 */
const PHONE_NUMBER_ID = '123456789012345';
/** El `from` que manda Meta: con el 9 de los celulares argentinos. */
const WA_ID = '5493415551234';
/** Y la forma canónica de ese mismo número, que es la que tiene que salir (D12). */
const TELEFONO = '543415551234';
/** El `timestamp` que manda Meta: segundos unix, y como cadena. */
const TIMESTAMP = '1790000711';
/** El mismo instante ya convertido, que es lo que tiene que salir (T52c). */
const ENVIADO_EN = new Date(1790000711 * 1000);

/** Envuelve mensajes en un payload de `field: "messages"` como el de Meta. */
function conMensajes(mensajes: unknown, phoneNumberId: string = PHONE_NUMBER_ID): unknown {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '102290129340398',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '5493410000000',
                phone_number_id: phoneNumberId,
              },
              contacts: [{ profile: { name: 'Mateo' }, wa_id: WA_ID }],
              messages: mensajes,
            },
          },
        ],
      },
    ],
  };
}

/** Un mensaje entrante con lo mínimo que sirve para contestarlo. */
function mensaje(resto: Record<string, unknown>): Record<string, unknown> {
  return {
    from: WA_ID,
    id: 'wamid.HBgNNTQ5MzQxNTU1MTIzNBUCABIYFjNBMEIy',
    timestamp: TIMESTAMP,
    ...resto,
  };
}

describe('parsearPayload', () => {
  describe('las formas de payload de la sección 5 del plan', () => {
    it('mensaje de texto', () => {
      const payload = {
        object: 'whatsapp_business_account',
        entry: [
          {
            changes: [
              {
                field: 'messages',
                value: {
                  messaging_product: 'whatsapp',
                  metadata: {
                    display_phone_number: '5493410000000',
                    phone_number_id: '123456789012345',
                  },
                  contacts: [{ profile: { name: 'Mateo' }, wa_id: '5493415551234' }],
                  messages: [
                    {
                      from: '5493415551234',
                      id: 'wamid.HBgNNTQ5MzQxNTU1MTIzNBUCABIYFjNBMEIy',
                      timestamp: '1790000711',
                      type: 'text',
                      text: { body: 'hola, quería sacar un turno para el sábado a la tarde' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      };

      expect(parsearPayload(payload)).toEqual([
        {
          tipo: 'texto',
          phoneNumberId: '123456789012345',
          waMessageId: 'wamid.HBgNNTQ5MzQxNTU1MTIzNBUCABIYFjNBMEIy',
          telefono: '543415551234',
          enviadoEn: ENVIADO_EN,
          texto: 'hola, quería sacar un turno para el sábado a la tarde',
        },
      ]);
    });

    it('respuesta de lista', () => {
      const payload = conMensajes([
        mensaje({
          type: 'interactive',
          interactive: {
            type: 'list_reply',
            list_reply: {
              id: 'srv:srv-a1',
              title: 'Corte de pelo',
              description: '40 min · $17.000',
            },
          },
        }),
      ]);

      expect(parsearPayload(payload)).toEqual([
        {
          tipo: 'lista',
          phoneNumberId: PHONE_NUMBER_ID,
          waMessageId: 'wamid.HBgNNTQ5MzQxNTU1MTIzNBUCABIYFjNBMEIy',
          telefono: TELEFONO,
          enviadoEn: ENVIADO_EN,
          idRespuesta: 'srv:srv-a1',
          titulo: 'Corte de pelo',
        },
      ]);
    });

    it('respuesta de botón', () => {
      const payload = conMensajes([
        mensaje({
          type: 'interactive',
          interactive: {
            type: 'button_reply',
            button_reply: { id: 'confirmar', title: 'Confirmar' },
          },
        }),
      ]);

      expect(parsearPayload(payload)).toEqual([
        {
          tipo: 'boton',
          phoneNumberId: PHONE_NUMBER_ID,
          waMessageId: 'wamid.HBgNNTQ5MzQxNTU1MTIzNBUCABIYFjNBMEIy',
          telefono: TELEFONO,
          enviadoEn: ENVIADO_EN,
          idRespuesta: 'confirmar',
          titulo: 'Confirmar',
        },
      ]);
    });

    it('acuse de entrega: no produce ningún mensaje', () => {
      // Lo que importa del acuse es que no exista para el resto del sistema. Si
      // el parser no lo distingue, el agente termina contestándole a sus propias
      // respuestas: `recipient_id` es el cliente y parece un remitente.
      const payload = {
        object: 'whatsapp_business_account',
        entry: [
          {
            changes: [
              {
                field: 'messages',
                value: {
                  messaging_product: 'whatsapp',
                  metadata: { phone_number_id: PHONE_NUMBER_ID },
                  statuses: [
                    { id: 'wamid.HBgM', status: 'delivered', recipient_id: '5493415551234' },
                  ],
                },
              },
            ],
          },
        ],
      };

      expect(parsearPayload(payload)).toEqual([]);
    });

    it('tipo no soportado: audio, imagen y sticker', () => {
      // El caso límite de la spec: se contesta que por ahora solo por texto y no
      // se deriva. Quien contesta es el orquestador; acá lo único que hace falta
      // es que el mensaje salga marcado y con el tipo original para el log.
      const payload = conMensajes([
        mensaje({
          type: 'audio',
          audio: { id: '1', mime_type: 'audio/ogg; codecs=opus' },
        }),
        mensaje({ type: 'image', image: { id: '2', mime_type: 'image/jpeg' } }),
        mensaje({ type: 'sticker', sticker: { id: '3', mime_type: 'image/webp' } }),
      ]);

      expect(
        parsearPayload(payload).map((m) => [m.tipo, 'tipoOriginal' in m && m.tipoOriginal]),
      ).toEqual([
        ['no_soportado', 'audio'],
        ['no_soportado', 'image'],
        ['no_soportado', 'sticker'],
      ]);
    });
  });

  describe('el teléfono sale canónico', () => {
    it('el 9 del celular argentino no llega al resto del sistema', () => {
      // D12: la normalización se aplica en el borde, una sola vez. Si saliera
      // crudo, cada consumidor tendría que acordarse de normalizar y el día que
      // uno se olvide el barbero deja de ser el barbero (RF-6.12).
      const [m] = parsearPayload(
        conMensajes([mensaje({ from: '5493415551234', type: 'text', text: { body: 'hola' } })]),
      );
      expect(m?.telefono).toBe('543415551234');
    });

    it('las dos formas del mismo número dan el mismo resultado', () => {
      const conNueve = parsearPayload(
        conMensajes([mensaje({ from: '5493415551234', type: 'text', text: { body: 'hola' } })]),
      );
      const sinNueve = parsearPayload(
        conMensajes([mensaje({ from: '543415551234', type: 'text', text: { body: 'hola' } })]),
      );
      expect(conNueve[0]?.telefono).toBe(sinNueve[0]?.telefono);
    });

    it('un remitente que no se puede normalizar se descarta en vez de tirar', () => {
      // `telefonoCanonico` tira con una entrada así, y una excepción acá voltea
      // el payload entero: los mensajes buenos que vinieran en la misma tanda se
      // perderían y Meta reintentaría para siempre. Un remitente al que no se
      // le puede ni contestar ni comparar contra `telefonoAdmin` no sirve.
      const payload = conMensajes([
        mensaje({ from: 'no-es-un-numero', type: 'text', text: { body: 'hola' } }),
        mensaje({ from: '03415551234', type: 'text', text: { body: 'hola' } }),
        mensaje({ from: WA_ID, id: 'wamid.BUENO', type: 'text', text: { body: 'yo sí paso' } }),
      ]);

      const resultado = parsearPayload(payload);
      expect(resultado).toHaveLength(1);
      expect(resultado[0]?.waMessageId).toBe('wamid.BUENO');
    });
  });

  describe('lo que no sale del parser', () => {
    it('el nombre del perfil de WhatsApp no aparece en ninguna parte', () => {
      // RF-1.1 exige preguntar el nombre: el del perfil puede ser un apodo, un
      // emoji o estar vacío. El plan lo marca como "no se usa", así que no se
      // arrastra hasta donde alguien pueda tomarlo por el nombre del cliente.
      const payload = conMensajes([mensaje({ type: 'text', text: { body: 'hola' } })]);
      expect(JSON.stringify(parsearPayload(payload))).not.toContain('Mateo');
    });

    it('un mensaje de texto tiene exactamente seis campos', () => {
      // El parser no es un lugar donde guardar cosas "por si acaso": cada campo
      // que sale de acá es uno que alguien puede leer. El `timestamp` entró en
      // T52c, cuando apareció quién lo lee: sin él, un mensaje que Meta retuvo
      // cinco días se contesta como si acabara de llegar.
      const payload = conMensajes([mensaje({ type: 'text', text: { body: 'hola' } })]);
      const [m] = parsearPayload(payload);
      expect(Object.keys(m ?? {}).sort()).toEqual([
        'enviadoEn',
        'phoneNumberId',
        'telefono',
        'texto',
        'tipo',
        'waMessageId',
      ]);
    });
  });

  describe('el `timestamp` de Meta', () => {
    /** El `enviadoEn` del único mensaje de un payload de texto. */
    function enviadoEnDe(timestamp: unknown): Date | null | undefined {
      const mensajeCrudo: Record<string, unknown> = {
        from: WA_ID,
        id: 'wamid.HBgNNTQ5MzQxNTU1MTIzNBUCABIYFjNBMEIy',
        type: 'text',
        text: { body: 'hola' },
      };
      if (timestamp !== undefined) mensajeCrudo.timestamp = timestamp;

      return parsearPayload(conMensajes([mensajeCrudo]))[0]?.enviadoEn;
    }

    it('la cadena de segundos unix se convierte al instante', () => {
      expect(enviadoEnDe('1790000711')).toEqual(new Date('2026-09-21T14:25:11.000Z'));
    });

    it('también acepta el número, por si la Graph API cambia el tipo', () => {
      expect(enviadoEnDe(1790000711)).toEqual(ENVIADO_EN);
    });

    // Lo importante de estos cuatro no es el `null`: es que el mensaje **sale
    // igual**. Sin hora se puede contestar, y la regla del archivo es que se
    // descarta solo lo que no se puede ni contestar ni deduplicar (RNF-2).
    it('sin `timestamp` el mensaje sale con `enviadoEn` nulo', () => {
      expect(enviadoEnDe(undefined)).toBeNull();
    });

    it('con un `timestamp` que no es un número, también', () => {
      expect(enviadoEnDe('la semana pasada')).toBeNull();
    });

    it('con un `timestamp` en cero, también', () => {
      expect(enviadoEnDe('0')).toBeNull();
    });

    it('con un `timestamp` negativo, también', () => {
      expect(enviadoEnDe('-1790000711')).toBeNull();
    });

    it('un mensaje sin hora no se descarta', () => {
      expect(
        parsearPayload(
          conMensajes([{ from: WA_ID, id: 'wamid.X', type: 'text', text: { body: 'hola' } }]),
        ),
      ).toHaveLength(1);
    });
  });

  describe('payloads de los que no sale nada', () => {
    it('cualquier cosa que no sea un objeto', () => {
      for (const basura of [undefined, null, '', 'hola', 42, [], true]) {
        expect(parsearPayload(basura)).toEqual([]);
      }
    });

    it('sin entry, o con un entry que no es una lista', () => {
      expect(parsearPayload({ object: 'whatsapp_business_account' })).toEqual([]);
      expect(parsearPayload({ entry: {} })).toEqual([]);
      expect(parsearPayload({ entry: [] })).toEqual([]);
    });

    it('un entry sin changes, y un change sin value', () => {
      expect(parsearPayload({ entry: [{ id: '1' }] })).toEqual([]);
      expect(parsearPayload({ entry: [{ changes: [{ field: 'messages' }] }] })).toEqual([]);
    });

    it('un change de otro campo, aunque traiga mensajes adentro', () => {
      // Por el mismo webhook llegan avisos de calidad del número y de estado de
      // las plantillas. Se suscribe solo `messages`, pero el panel de Meta
      // permite marcar más y nadie se acuerda de este archivo cuando lo hace.
      const payload = conMensajes([mensaje({ type: 'text', text: { body: 'hola' } })]) as {
        entry: { changes: { field: string }[] }[];
      };
      payload.entry[0]!.changes[0]!.field = 'message_template_status_update';
      expect(parsearPayload(payload)).toEqual([]);
    });

    it('sin phone_number_id no se puede resolver la barbería', () => {
      // Sin tenant no hay a quién atribuirle el mensaje ni con qué número
      // contestarle. Es preferible perderlo que atenderlo con la barbería
      // equivocada.
      const payload = conMensajes([mensaje({ type: 'text', text: { body: 'hola' } })]) as {
        entry: { changes: { value: { metadata?: unknown } }[] }[];
      };
      delete payload.entry[0]!.changes[0]!.value.metadata;
      expect(parsearPayload(payload)).toEqual([]);
      expect(parsearPayload(conMensajes([mensaje({ type: 'text' })], ''))).toEqual([]);
    });

    it('messages que no es una lista, o que está vacía', () => {
      expect(parsearPayload(conMensajes({}))).toEqual([]);
      expect(parsearPayload(conMensajes([]))).toEqual([]);
    });

    it('un mensaje sin id: no se podría deduplicar', () => {
      // La deduplicación de los reintentos de Meta es por `waMessageId` (D5). Un
      // mensaje sin id se procesaría de nuevo en cada reintento.
      const payload = conMensajes([{ from: WA_ID, type: 'text', text: { body: 'hola' } }]);
      expect(parsearPayload(payload)).toEqual([]);
    });

    it('un mensaje sin from: no habría a quién contestarle', () => {
      const payload = conMensajes([{ id: 'wamid.X', type: 'text', text: { body: 'hola' } }]);
      expect(parsearPayload(payload)).toEqual([]);
    });

    it('un mensaje que no es un objeto', () => {
      expect(parsearPayload(conMensajes(['hola', null, 7]))).toEqual([]);
    });
  });

  describe('el texto', () => {
    it('se recortan los extremos y se conservan los saltos de línea de adentro', () => {
      const payload = conMensajes([
        mensaje({ type: 'text', text: { body: '  hola\nquería un turno  \n' } }),
      ]);
      const [m] = parsearPayload(payload);
      expect(m).toMatchObject({ tipo: 'texto', texto: 'hola\nquería un turno' });
    });

    it('un texto vacío o de solo espacios no es un texto', () => {
      // No se puede mandar un mensaje vacío desde WhatsApp, así que esto es un
      // payload que no entendemos. Sale como no soportado y no como un texto
      // vacío, que es lo que la API de Claude rechaza y lo que dejaría al
      // cliente sin respuesta (RNF-2).
      const payload = conMensajes([
        mensaje({ type: 'text', text: { body: '' } }),
        mensaje({ type: 'text', text: { body: '   \n ' } }),
        mensaje({ type: 'text' }),
        mensaje({ type: 'text', text: { body: 42 } }),
      ]);
      expect(parsearPayload(payload).map((m) => m.tipo)).toEqual([
        'no_soportado',
        'no_soportado',
        'no_soportado',
        'no_soportado',
      ]);
    });
  });

  describe('los interactivos que no son los nuestros', () => {
    it('otro tipo de interactivo sale con su subtipo en el log', () => {
      const payload = conMensajes([
        mensaje({
          type: 'interactive',
          interactive: { type: 'nfm_reply', nfm_reply: { response_json: '{}' } },
        }),
      ]);
      expect(parsearPayload(payload)[0]).toMatchObject({
        tipo: 'no_soportado',
        tipoOriginal: 'nfm_reply',
      });
    });

    it('un interactivo desconocido con id no se resuelve como botón', () => {
      // Esto lo encontró un mutante: sin el chequeo del subtipo, un `nfm_reply`
      // con un `id` adentro salía como respuesta de botón, y `shortcuts.ts`
      // ejecuta lo que diga ese `id` sin preguntarle a nadie (D6). Un
      // `id: "confirmar"` llegado desde un formulario confirmaría un turno.
      const payload = conMensajes([
        mensaje({
          type: 'interactive',
          interactive: { type: 'nfm_reply', nfm_reply: { id: 'confirmar', title: 'Confirmar' } },
        }),
      ]);
      expect(parsearPayload(payload)[0]).toMatchObject({
        tipo: 'no_soportado',
        tipoOriginal: 'nfm_reply',
      });
    });

    it('una respuesta interactiva sin id no se puede resolver', () => {
      // El cliente tocó algo, así que callarse rompe RNF-2; pero sin el `id` no
      // hay forma de saber qué eligió. Sale como no soportado: contesta algo.
      const payload = conMensajes([
        mensaje({
          type: 'interactive',
          interactive: { type: 'button_reply', button_reply: { title: 'Confirmar' } },
        }),
        mensaje({ type: 'interactive' }),
      ]);
      expect(parsearPayload(payload).map((m) => m.tipo)).toEqual(['no_soportado', 'no_soportado']);
    });

    it('el título es decorativo: si falta, el id alcanza', () => {
      // `shortcuts.ts` decide con el `id` (D6). El título es lo que se guarda en
      // el historial como lo que dijo el cliente, nada más.
      const payload = conMensajes([
        mensaje({
          type: 'interactive',
          interactive: { type: 'button_reply', button_reply: { id: 'cambiar' } },
        }),
      ]);
      expect(parsearPayload(payload)[0]).toMatchObject({
        tipo: 'boton',
        idRespuesta: 'cambiar',
        titulo: '',
      });
    });

    it('el botón de una plantilla no es una respuesta de botón', () => {
      // Meta manda `type: "button"` para las quick replies de plantilla, que
      // tienen `payload` en vez de `id`. En la 001 no se mandan plantillas.
      const payload = conMensajes([
        mensaje({ type: 'button', button: { payload: 'algo', text: 'Algo' } }),
      ]);
      expect(parsearPayload(payload)[0]).toMatchObject({
        tipo: 'no_soportado',
        tipoOriginal: 'button',
      });
    });

    it('un mensaje sin type sale como no soportado y no se pierde', () => {
      const payload = conMensajes([mensaje({})]);
      expect(parsearPayload(payload)[0]).toMatchObject({
        tipo: 'no_soportado',
        tipoOriginal: 'desconocido',
      });
    });
  });

  describe('varios mensajes en una sola tanda', () => {
    it('dos mensajes del mismo cliente salen en el orden en que vinieron', () => {
      const payload = conMensajes([
        mensaje({ id: 'wamid.1', type: 'text', text: { body: 'hola' } }),
        mensaje({ id: 'wamid.2', type: 'text', text: { body: 'quería un turno' } }),
      ]);
      expect(parsearPayload(payload).map((m) => m.waMessageId)).toEqual(['wamid.1', 'wamid.2']);
    });

    it('un texto y un audio juntos salen los dos, cada uno con su tipo', () => {
      const payload = conMensajes([
        mensaje({ id: 'wamid.1', type: 'text', text: { body: 'hola' } }),
        mensaje({ id: 'wamid.2', type: 'audio', audio: { id: '1' } }),
      ]);
      expect(parsearPayload(payload).map((m) => m.tipo)).toEqual(['texto', 'no_soportado']);
    });

    it('dos entry de dos barberías distintas: cada mensaje con su phone_number_id', () => {
      // Multi-tenant desde el día uno: una sola app de Meta puede tener varios
      // números y Meta los agrupa en el mismo POST. Si el parser devolviera un
      // solo `phoneNumberId`, el mensaje de una barbería se atendería con los
      // datos de la otra.
      const unaBarberia = conMensajes(
        [mensaje({ id: 'wamid.1', type: 'text', text: { body: 'hola' } })],
        '111111111111111',
      ) as { entry: unknown[] };
      const otra = conMensajes(
        [mensaje({ id: 'wamid.2', type: 'text', text: { body: 'hola' } })],
        '222222222222222',
      ) as { entry: unknown[] };

      const juntas = {
        object: 'whatsapp_business_account',
        entry: [...unaBarberia.entry, ...otra.entry],
      };
      expect(parsearPayload(juntas).map((m) => [m.waMessageId, m.phoneNumberId])).toEqual([
        ['wamid.1', '111111111111111'],
        ['wamid.2', '222222222222222'],
      ]);
    });

    it('un change con acuses y otro con un mensaje: sale solo el mensaje', () => {
      const payload = {
        object: 'whatsapp_business_account',
        entry: [
          {
            changes: [
              {
                field: 'messages',
                value: {
                  metadata: { phone_number_id: PHONE_NUMBER_ID },
                  statuses: [{ id: 'wamid.HBgM', status: 'read', recipient_id: WA_ID }],
                },
              },
              {
                field: 'messages',
                value: {
                  metadata: { phone_number_id: PHONE_NUMBER_ID },
                  messages: [mensaje({ id: 'wamid.9', type: 'text', text: { body: 'hola' } })],
                },
              },
            ],
          },
        ],
      };
      expect(parsearPayload(payload).map((m) => m.waMessageId)).toEqual(['wamid.9']);
    });

    it('un mensaje raro no se lleva puestos a los que vinieron con él', () => {
      const payload = conMensajes([
        mensaje({ id: 'wamid.1', type: 'text', text: { body: 'hola' } }),
        'esto no es un mensaje',
        mensaje({ id: 'wamid.3', type: 'text', text: { body: 'seguís ahí?' } }),
      ]);
      expect(parsearPayload(payload).map((m) => m.waMessageId)).toEqual(['wamid.1', 'wamid.3']);
    });
  });
});
