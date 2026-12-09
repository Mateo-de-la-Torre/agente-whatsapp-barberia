import { createHash, timingSafeEqual } from 'crypto';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { parsearPayload } from './whatsapp.parser';
import {
  CABECERA_FIRMA,
  capturarCuerpoCrudo,
  cuerpoCrudoDe,
  firmaValida,
} from './whatsapp.signature';
import type { ClaveConversacion, MensajeEntranteNormalizado } from '../types';

/**
 * Las dos rutas del webhook de WhatsApp. Acá no hay lógica de negocio: se
 * verifica, se resuelve de quién es el mensaje, se encola y se contesta.
 *
 * El router se construye con una función y no se exporta ya armado porque la
 * configuración entra **por parámetro**, igual que el secreto en
 * `whatsapp.signature.ts`: así las rutas se prueban sin un `.env` completo y sin
 * Postgres —los tests levantan un servidor de verdad y pasan una barbería
 * falsa—, y `src/index.ts` queda como el único lugar que sabe de dónde salen
 * los valores.
 */

/** Lo único que el webhook necesita de una barbería: a quién pertenece el número. */
export interface BarberiaDelWebhook {
  id: string;
}

export interface OpcionesWebhook {
  /**
   * El token que Meta repite en el GET de verificación. Lo elegimos nosotros y
   * lo cargamos en el panel de Meta; sale de `env.whatsapp.verifyToken`.
   */
  verifyToken: string;
  /**
   * El app secret con el que Meta firma cada POST. Sale de
   * `env.whatsapp.appSecret` y no se lee acá adentro para que el router se
   * pueda probar sin configurar nada.
   */
  appSecret: string;
  /**
   * De qué barbería es el número al que le escribieron (`phone_number_id` →
   * `Barberia.whatsappPhoneNumberId`). `null` si no es de ninguna.
   *
   * Entra por parámetro y no como una consulta escrita acá porque es la única
   * forma de que los tests puedan ver algo que de otro modo no se ve: que con
   * una firma inválida esta función **no se llama**.
   */
  buscarBarberia: (phoneNumberId: string) => Promise<BarberiaDelWebhook | null>;
  /**
   * Deja el mensaje pendiente en esa conversación, con su texto adentro, y dice
   * si era un duplicado. Es `anotarEnBandeja` de
   * `src/conversation/bandeja.ts`.
   *
   * Va **antes** de encolar, y por dos motivos. Uno: el job dice solo *de quién*
   * hay algo nuevo, así que si se encolara primero el worker podría no
   * encontrar nada que atender. Dos: acá se deduplica, y un reintento de Meta
   * no tiene que llegar a la cola.
   *
   * **No escribe el historial**: eso pasa adentro del lock, al atender
   * (RF-5.1 de la 007).
   */
  anotar: (
    clave: ClaveConversacion,
    mensaje: MensajeEntranteNormalizado,
  ) => Promise<{ duplicado: boolean }>;
  /**
   * Deja anotado que esta conversación tiene algo nuevo. Es
   * `encolar` de `src/conversation/inbox.queue.ts`.
   *
   * Entra por parámetro por lo mismo que `buscarBarberia`: así los tests del
   * router ven qué se encoló —y que con una firma inválida no se encola nada—
   * sin levantar Redis.
   */
  encolar: (clave: ClaveConversacion) => Promise<void>;
  /**
   * Le muestra al cliente los puntitos de “escribiendo” (T52i). Es
   * `crearAvisoDeEscritura` de `whatsapp.client.ts`.
   *
   * Entra por parámetro por lo mismo que los otros tres, y además porque es la
   * única forma de ver en un test que **no** se avisa por un duplicado ni por
   * un número que no es de ninguna barbería, sin tocar la Graph API.
   */
  avisarQueEscribe: (phoneNumberId: string, waMessageId: string) => Promise<void>;
}

/** El único `hub.mode` que Meta manda al verificar. */
const MODO_SUSCRIPCION = 'subscribe';

/**
 * El valor de un parámetro de la query, si vino una sola vez y con algo adentro.
 *
 * Express entrega un array cuando el parámetro se repite y un objeto cuando
 * llega con corchetes, así que un `String(valor)` convertiría
 * `?hub.verify_token=malo&hub.verify_token=<bueno>` en `"malo,<bueno>"`. Una
 * lista no es un token: lo que no sea exactamente una cadena no se mira.
 */
function valorUnico(valor: unknown): string | undefined {
  return typeof valor === 'string' && valor.length > 0 ? valor : undefined;
}

/**
 * Si el token que llegó es el configurado, comparado en tiempo constante.
 *
 * Se comparan los resúmenes y no las cadenas porque `timingSafeEqual` tira
 * cuando los largos difieren, y chequear el largo antes filtra justamente el
 * largo del token. Dos SHA-256 miden siempre lo mismo.
 *
 * Lo que un atacante gana adivinando este token es poco —no puede suscribir
 * nuestra URL a su aplicación, porque a quien llama Meta es a nosotros—, pero el
 * endpoint es público y sin límite de intentos, y hacerlo bien cuesta dos
 * líneas. El secreto que de verdad importa es el app secret, y ese se compara
 * igual (ver `whatsapp.signature.ts`).
 */
function tokenCoincide(recibido: string | undefined, configurado: string): boolean {
  // Un token configurado vacío es un token conocido: no valida a nadie, ni
  // siquiera al que manda vacío. `env.ts` no deja arrancar sin él, pero el
  // router lo recibe por parámetro y no puede confiar en eso.
  //
  // Las dos condiciones se tapan entre sí —`valorUnico` ya convierte el token
  // vacío en `undefined`, así que ninguna de las dos se puede sacar y notarlo—,
  // pero sacar las dos sí abre el agujero: dos cadenas vacías son iguales y el
  // GET contestaría 200. Quedan las dos.
  if (recibido === undefined || configurado.length === 0) return false;

  return timingSafeEqual(resumen(recibido), resumen(configurado));
}

function resumen(texto: string): Buffer {
  return createHash('sha256').update(texto, 'utf8').digest();
}

export function crearRouterWhatsapp(opciones: OpcionesWebhook): Router {
  const router = Router();

  /**
   * Verificación del webhook. Meta pega una sola vez, al cargar la URL en el
   * panel, y espera el `hub.challenge` **crudo, como texto plano**: envuelto en
   * JSON queda `"1158201444"`, con comillas, y la configuración se rechaza.
   */
  router.get('/', (req, res) => {
    const modo = valorUnico(req.query['hub.mode']);
    const token = valorUnico(req.query['hub.verify_token']);
    const challenge = valorUnico(req.query['hub.challenge']);

    if (modo !== MODO_SUSCRIPCION || !tokenCoincide(token, opciones.verifyToken)) {
      // Sin cuerpo: un mensaje que explique qué falló le confirma a quien no
      // acertó que hay un token configurado y cómo es.
      res.status(403).end();
      return;
    }

    // El token está bien pero el pedido está incompleto. No es 403, que diría
    // que el token está mal; y no es 200 con el cuerpo vacío, que parecería un
    // éxito en nuestros logs sin serlo para Meta.
    if (challenge === undefined) {
      res.status(400).end();
      return;
    }

    // El challenge se devuelve tal como vino, sin castearlo a número ni validar
    // su forma: lo único que Meta compara es que sea idéntico al que mandó.
    res.set('X-Content-Type-Options', 'nosniff').type('text/plain').send(challenge);
  });

  /**
   * El parseo del cuerpo lo monta el router y no `src/index.ts`, porque esta es
   * la única ruta que necesita además los **bytes crudos** para verificar la
   * firma: un `express.json()` global los consumiría antes de que `verify`
   * pueda guardarlos, y la firma no se podría recalcular nunca más.
   */
  router.use(express.json({ verify: capturarCuerpoCrudo }));

  /** Recepción de mensajes. El orden es el de la sección 5 del plan. */
  router.post('/', (req, res) => {
    // 1. Firma. Sin firma válida no se procesa nada: ni una consulta a la base.
    // Un pedido sin cuerpo crudo es uno que no pasó por `verify` —por ejemplo
    // porque no vino como JSON—, y no hay con qué comparar.
    const crudo = cuerpoCrudoDe(req);
    if (crudo === undefined || !firmaValida(crudo, req.get(CABECERA_FIRMA), opciones.appSecret)) {
      res.status(401).end();
      return;
    }

    // 2. Contestar. El 200 sale ya, antes de tocar la base: Meta reintenta si no
    // lo recibe rápido (D4, RNF-1) y lo que viene después tarda —Postgres,
    // Redis y, desde T29, una llamada a Claude de varios segundos—.
    res.status(200).end();

    // 3. Procesar, sin que la respuesta lo espere. `void` es deliberado: la
    // promesa no se devuelve a express, así que `procesar` no puede dejar un
    // rechazo sin atender y por eso se atrapa todo adentro.
    void procesar(req.body, opciones);
  });

  /**
   * Un cuerpo que no es JSON hace que `express.json` corte con un error antes
   * de llegar al handler. Sin esto contesta el manejador por omisión de express,
   * que fuera de producción manda el stack en el cuerpo de la respuesta, y esta
   * URL es pública.
   *
   * Al que no trae firma válida se le contesta 401 igual que a cualquier otro
   * pedido sin firmar: que el parser se haya quejado no es información suya.
   */
  router.use((error: unknown, req: Request, res: Response, siguiente: NextFunction) => {
    if (res.headersSent) {
      siguiente(error);
      return;
    }

    const crudo = cuerpoCrudoDe(req);
    const firmado =
      crudo !== undefined && firmaValida(crudo, req.get(CABECERA_FIRMA), opciones.appSecret);

    res.status(firmado ? 400 : 401).end();
  });

  return router;
}

/**
 * Lo que pasa después del 200: de quién es cada mensaje y a dónde va.
 *
 * Atrapa todo lo que pueda fallar. Que una promesa rechazada acá se lleve
 * puesto el proceso sería dejar sin respuesta a todos los que estén escribiendo
 * en ese momento, no solo a este (RNF-2). Contestarle al cliente que hubo un
 * problema es del orquestador, que llega en T29.
 */
async function procesar(cuerpo: unknown, opciones: OpcionesWebhook): Promise<void> {
  try {
    // Lo más común que llega acá es un acuse de entrega de algo que mandamos
    // nosotros: no trae mensajes, la lista viene vacía y el `for` no hace nada.
    // No hace falta cortar antes; un mutante mostró que ese `return` temprano no
    // cambiaba ningún resultado.
    const mensajes = parsearPayload(cuerpo);

    // Una consulta por número y no una por mensaje: Meta los agrupa, y un
    // cliente que escribe tres veces seguidas no son tres barberías.
    const resueltas = new Map<string, BarberiaDelWebhook | null>();

    for (const mensaje of mensajes) {
      let barberia = resueltas.get(mensaje.phoneNumberId);

      if (barberia === undefined) {
        barberia = await opciones.buscarBarberia(mensaje.phoneNumberId);
        resueltas.set(mensaje.phoneNumberId, barberia);

        if (barberia === null) {
          // No es un error de Meta —el plan pide contestar 200 igual—, pero sí
          // de configuración: alguien cargó el número en el panel de Meta y no
          // en la base. Va el número y nada del cliente: lo que sirve para
          // depurar es cuál no matcheó, no quién escribió ni qué dijo (RNF-6).
          console.warn(
            `[webhook] llegó un mensaje al número ${mensaje.phoneNumberId}, que no es de ninguna ` +
              'barbería: se ignora. Revisá Barberia.whatsappPhoneNumberId contra el panel de Meta.',
          );
        }
      }

      // Un mensaje a un número que no es de ninguna barbería no se encola: el
      // job quedaría en la cola con un `barberiaId` inventado y el worker
      // fallaría más tarde, lejos de donde está el problema.
      if (barberia === null) continue;

      // La clasificación del remitente (T28, RF-6.12) **no** va acá aunque el
      // plan la ponga como paso 3 del POST: al barbero hay que contestarle que
      // esa función todavía no está disponible, y mandar un mensaje desde el
      // webhook es exactamente lo que RNF-1 prohíbe —el 200 sale antes—. Su
      // mensaje se encola como cualquier otro y el corte lo hace el ciclo, que
      // es el único que manda mensajes. Pasar por la cola también le da el lock,
      // así dos avisos seguidos del barbero no se atienden encimados.
      const clave = { barberiaId: barberia.id, telefono: mensaje.telefono };

      // Todo lo que se pudo entender entra, incluido lo que no se puede leer: a
      // un audio hay que contestarle que por ahora solo por texto, y esa
      // respuesta la arma el ciclo como cualquier otra.
      const { duplicado } = await opciones.anotar(clave, mensaje);

      // Un reintento de Meta no se encola: el mensaje ya se atendió, o lo está
      // esperando el job del original. Sin este corte el cliente recibe dos
      // respuestas por un mensaje.
      if (duplicado) continue;

      // Los puntitos (T52i), y **sin esperarlos**: entre este mensaje y la
      // respuesta pasan 12 a 13,5 s por la ventana de T52h, y este es el único
      // lugar que se entera a tiempo —el job recién despierta al final de esa
      // espera—. No contradice la nota de arriba sobre no mandar mensajes desde
      // el webhook: un indicador no tiene contenido, no puede estar equivocado y
      // no es una respuesta. El ciclo sigue siendo el único que manda mensajes.
      //
      // El `catch` está aunque `crearAvisoDeEscritura` ya se trague lo suyo: el
      // puerto es una interfaz, y lo que no puede pasar nunca es que un aviso
      // fallido deje el mensaje sin encolar y al cliente sin respuesta (RNF-2).
      void opciones
        .avisarQueEscribe(mensaje.phoneNumberId, mensaje.waMessageId)
        .catch((error: unknown) => {
          console.warn('[webhook] no se pudo avisar que el agente escribe:', error);
        });

      await opciones.encolar(clave);
    }
  } catch (error) {
    console.error('[webhook] falló el procesamiento de un POST del webhook:', error);
  }
}
