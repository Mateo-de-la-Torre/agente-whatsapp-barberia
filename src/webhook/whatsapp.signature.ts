import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Verificación de la firma de los webhooks de Meta (paso 1 del POST).
 *
 * La URL del webhook es pública: Meta tiene que poder pegarle sin credenciales.
 * La firma es lo único que prueba que un POST salió de Meta y no de cualquiera
 * que descubrió la dirección —y desde ahí se pueden sacar o cancelar turnos en
 * nombre de otro, quemar tokens de Claude, o hacerse pasar por el teléfono del
 * barbero (RF-6.12)—.
 *
 * Meta manda `X-Hub-Signature-256: sha256=<hex>`, que es el HMAC-SHA256 de los
 * **bytes crudos** del cuerpo con el app secret. Crudos de verdad: una vez que
 * `express.json` parseó, `JSON.stringify(req.body)` devuelve otros bytes —otro
 * orden de claves, otro espaciado, otros escapes— y la firma no coincide nunca.
 * Por eso el cuerpo se captura antes de parsear, con la opción `verify`.
 *
 * Este módulo contesta una sola pregunta y no decide nada más: si la firma
 * corresponde al cuerpo. El `401` lo responde la ruta.
 */

/** El nombre de la cabecera, para no escribirlo a mano en dos lados. */
export const CABECERA_FIRMA = 'x-hub-signature-256';

const PREFIJO = 'sha256=';
/** Un SHA-256 son 32 bytes, o 64 caracteres hexadecimales. Nada más sirve. */
const HEX_DE_SHA256 = /^[0-9a-f]{64}$/i;

/**
 * Los cuerpos crudos viven acá y no colgados del request, en un `WeakMap` con
 * el request como clave: así nadie puede pisarlos ni leerlos por accidente
 * desde otro middleware, no hay que ensanchar el tipo `Request` de Express para
 * todo el proyecto, y la memoria se libera con el request.
 */
const cuerposCrudos = new WeakMap<object, Buffer>();

/**
 * Se le pasa a `express.json({ verify: capturarCuerpoCrudo })`. Corre con los
 * bytes en la mano, antes del parseo.
 */
export function capturarCuerpoCrudo(pedido: object, _respuesta: unknown, cuerpo: Buffer): void {
  cuerposCrudos.set(pedido, cuerpo);
}

/**
 * Los bytes tal como llegaron, o `undefined` si ese request nunca pasó por el
 * hook. Que sea `undefined` y no un buffer vacío es a propósito: con un buffer
 * vacío se verificaría la firma del cuerpo vacío en vez de rechazar el pedido.
 */
export function cuerpoCrudoDe(pedido: object): Buffer | undefined {
  return cuerposCrudos.get(pedido);
}

/**
 * Si la cabecera es la firma de ese cuerpo con ese secreto.
 *
 * Devuelve `false` y **nunca tira**: una cabecera ausente, con otro prefijo, con
 * un hex de largo equivocado o con caracteres que no son hexadecimales son
 * todas la misma respuesta. Quien manda basura no tiene que poder voltear el
 * proceso con una cabecera mal formada.
 *
 * La comparación es `timingSafeEqual` y no `===` porque comparar de a bytes
 * sale en el primero que difiere, y eso le dice al que prueba cuántos acertó:
 * con suficientes intentos se arma la firma sin saber el secreto. Acá cuesta
 * una línea hacerlo bien.
 *
 * El secreto llega por parámetro en vez de leerse del entorno acá: así la
 * función se prueba sin configurar nada y la ruta decide de dónde sale.
 */
export function firmaValida(
  cuerpoCrudo: Buffer,
  cabecera: string | undefined,
  secreto: string,
): boolean {
  // Un secreto vacío es un secreto conocido: cualquiera podría calcular la
  // firma. `env.ts` no deja arrancar sin él, pero si alguna vez llega vacío lo
  // que corresponde es rechazar todo, no validar a cualquiera.
  if (secreto.length === 0) return false;

  if (cabecera === undefined || !cabecera.startsWith(PREFIJO)) return false;

  const hex = cabecera.slice(PREFIJO.length);
  if (!HEX_DE_SHA256.test(hex)) return false;

  const recibida = Buffer.from(hex, 'hex');
  const esperada = createHmac('sha256', secreto).update(cuerpoCrudo).digest();
  return timingSafeEqual(recibida, esperada);
}
