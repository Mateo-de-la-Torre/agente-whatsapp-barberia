/**
 * ¿El cliente nombró alguno de los servicios de la barbería? (T52l)
 *
 * Lo pregunta el saludo: salvo que el primer mensaje diga qué quiere, abajo de
 * la respuesta le sale la lista de servicios. Decidirlo **acá y no en el
 * modelo** es el punto de la tarea: tres redacciones distintas del prompt
 * terminaron filtrándole al cliente el vocabulario de la instrucción —*"el
 * primero de la lista"*—, y lo que se le estaba pidiendo al modelo era suplir
 * una lista que el sistema tiene a mano y sabe decir sin equivocarse.
 *
 * Los nombres salen de `Servicio`, o sea de Postgres, y no hay ni uno escrito
 * acá: otra barbería tiene otros servicios (RNF-3) y esto tiene que andar igual.
 * Lo único propio del castellano son las palabras de la lista de abajo.
 *
 * Función pura y sin zona horaria ni base: entra el texto y entran los nombres.
 */

/** Lo que de un `Servicio` sirve para reconocerlo en una frase. */
export interface ServicioNombrable {
  nombre: string;
  nombreCorto: string;
  categoria: string;
}

/**
 * El largo mínimo de una palabra que cuenta.
 *
 * Saca las que no nombran nada —*"de"*, *"a"*, *"y"*— sin tener que enumerarlas
 * una por una, y ninguna palabra del rubro queda afuera: la más corta del
 * catálogo del piloto es *"pelo"*.
 */
const LARGO_MINIMO = 3;

/**
 * Las que sobreviven al largo mínimo y siguen sin nombrar nada.
 *
 * Es corta a propósito y solo hace falta para las que pueden aparecer **dentro
 * del nombre de un servicio**: una palabra que el cliente escribe pero que no
 * está en ningún nombre no puede coincidir con nada. *"para"* es el caso que la
 * justifica —una barbería con una categoría *"Para niños"* reconocería
 * *"quiero un turno para mañana"* como un servicio nombrado—.
 */
const SIN_SIGNIFICADO = new Set([
  'con',
  'sin',
  'por',
  'para',
  'del',
  'los',
  'las',
  'una',
  'uno',
  'unos',
  'unas',
  'que',
  'mas',
]);

/**
 * ¿Alguna palabra del texto nombra alguno de los servicios?
 *
 * **Compara palabras enteras y no pedazos**, y eso es una decisión con
 * consecuencia: *"quiero un corte"* reconoce *"Corte de pelo"*, pero *"me
 * quiero cortar"* no reconoce nada, porque *"cortar"* no es *"corte"*. El error
 * caro es el otro —tomar por nombrado algo que el cliente no dijo y dejarlo sin
 * la lista—, así que el borde cae del lado de mandarla. Comparar por pedazos
 * haría que *"cortar"* pegue con *"corte"*, y también que *"barbaridad"* pegue
 * con *"barba"*.
 *
 * Mira los tres campos porque los tres son formas de decir lo mismo: el cliente
 * puede escribir el nombre largo, el corto o la categoría —*"tintura"*—, y
 * cualquiera de los tres es haber dicho qué quiere.
 */
export function nombraUnServicio(texto: string, servicios: ServicioNombrable[]): boolean {
  const dichas = new Set(palabrasQueCuentan(texto));
  if (dichas.size === 0) return false;

  return servicios.some((servicio) =>
    [servicio.nombre, servicio.nombreCorto, servicio.categoria].some((campo) =>
      palabrasQueCuentan(campo).some((palabra) => dichas.has(palabra)),
    ),
  );
}

/**
 * El texto partido en las palabras que pueden nombrar algo, comparables entre
 * sí: sin mayúsculas, sin acentos y sin puntuación.
 *
 * Sacar los acentos es lo que hace que *"Afeitado"* se reconozca en un mensaje
 * escrito sin tilde, que es como se escribe en WhatsApp. La eñe **no** se toca:
 * es una letra y no una vocal acentuada, y sin esa excepción *"niños"* y
 * *"ninos"* dejarían de ser la misma palabra por un camino y no por el otro. Es
 * la misma salvedad que ya hace `normalizarFranja`.
 */
function palabrasQueCuentan(texto: string): string[] {
  return texto
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u0302\u0304-\u036f]/g, '')
    .normalize('NFC')
    .split(/[^0-9a-zñ]+/)
    .filter((palabra) => palabra.length >= LARGO_MINIMO && !SIN_SIGNIFICADO.has(palabra));
}
