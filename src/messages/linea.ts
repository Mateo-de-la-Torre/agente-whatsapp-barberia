import type { MensajeAlCliente } from './mensaje';

/**
 * La línea entre el molde y el modelo: quién escribe este mensaje.
 *
 * **Qué decide.** `true` cuando el texto lo escribe el código —el molde de
 * `compose.ts`, que desde esta spec es el **piso** y no la única salida
 * (RF-2.3)— y `false` cuando lo redacta el modelo en una segunda vuelta. No
 * decide qué se dice ni si está bien dicho: eso es el guardia de fidelidad
 * (RF-3.2). Decide **quién escribe**.
 *
 * **La regla, y es la única que hay que tener en la cabeza para tocar este
 * archivo: la línea es estructural y no hace un solo juicio semántico.** Mira
 * qué forma tiene el mensaje, qué dicen sus hechos y con qué código vino. No
 * mira lo que el texto dice, y el tipo del parámetro es lo que lo sostiene: la
 * función **no recibe el texto**, así que un término que quisiera leerlo no
 * compila. Eso no es un detalle de estilo, es lo que hace que la línea sea
 * verificable con un test en vez de con una opinión.
 *
 * **Es una pregunta y no una lista de códigos** (D4, DT-2). Lo que la obliga es
 * `CANCELADO`: cae del lado determinista porque **afirma una escritura** —el
 * turno dejó de existir en Postgres— y no porque alguien lo haya anotado en una
 * lista. Una lista de diecinueve entradas no puede expresar el **motivo**: el día
 * que un ejecutor nuevo afirme una escritura, la pregunta lo clasifica solo,
 * mientras la lista lo dejaría del lado del modelo hasta que alguien se acuerde
 * de agregarlo. Es la lección de C24 y de la línea de `AGENTS.md` que durante
 * meses decía OAuth2: **se verifica, no se promete.**
 *
 * **El término del monto está anulado** (D9, 2026-12-08), y conviene saber que
 * existió. La primera versión de la regla tenía un quinto término —*"el mensaje
 * lleva un monto"*— y era un juicio semántico que había que reinterpretar en
 * cada código nuevo. Se cayó, y no se perdió protección: los cinco mensajes que
 * comprometen plata siguen deterministas por el término 1 —el resumen del turno
 * y el aviso de cancelación por sus botones, el catálogo por su lista— o por el
 * término 2 —el comprobante y `CANCELADO` por la escritura—. Lo que sí quedó
 * descubierto es el **monto de la penalidad en un mensaje sin botones**, que es
 * lo que la 002 va a mandar en su RF-1.2; desde ese día lo único que cuida ese
 * número es el guardia de R16. Está escrito también en `datos-de-la-salida.ts`,
 * al lado de `PenalidadDeLosDatos`, que es por qué ese campo viaja renderizado.
 *
 * **Función pura.** Sin base, sin red, sin reloj y sin estado: todo lo que
 * necesita viene en el mensaje que el ciclo ya tiene armado. Es lo que le deja
 * correr en el camino caliente sin costar nada y lo que hace que el test de los
 * diecinueve códigos (R14) pueda clasificarlos a todos sin levantar Postgres.
 *
 * **Dónde se usa.** En el ciclo, después de `ejecutar` y antes de `enviar`
 * (R20). Acá no se llama a nadie y nadie de `src/messages/` la llama: el
 * compositor no tiene que saber que existe una segunda vuelta.
 */

/**
 * Lo que la línea mira de un mensaje, que es a propósito menos de lo que un
 * mensaje tiene.
 *
 * **El `texto` no está, y es el candado del párrafo de arriba.** Un `Pick` y no
 * una interfaz nueva para que `componer` lo cumpla sin convertir nada: el ciclo
 * le pasa el `MensajeAlCliente` entero y la función ve solo estos cinco campos.
 * El día que alguien quiera clasificar por lo que el mensaje dice, tiene que
 * ampliar este tipo a propósito y dejarlo en el `git diff`.
 */
export type MensajeClasificable = Pick<
  MensajeAlCliente,
  'resultado' | 'lista' | 'botones' | 'contacto' | 'datos'
>;

/**
 * Los dos códigos del término 3: la primera vuelta ya falló (RF-2.4 y RF-2.5).
 *
 * Lista cerrada de dos, y cada uno con su motivo. `ARGUMENTOS_INVALIDOS`: el
 * modelo ya erró en la primera vuelta, así que pedirle que redacte es pedirle
 * que arregle su propio error. `NEGOCIO_SIN_CONFIGURAR`: la barbería no tiene
 * los datos cargados, así que no hay hechos que redactar y el mensaje deriva.
 *
 * **Están copiados y no importados de `src/agent/executors`**, que es donde el
 * primero tiene su constante. El motivo es la dirección de la dependencia:
 * `src/agent/` importa `src/messages/compose`, así que un import de valor al
 * revés dejaría a esta carpeta dependiendo del despachador. `datos-de-la-salida`
 * tiene el mismo caso con `SalidaParaLosDatos`, y la copia se cuida igual: hay
 * un test que la ata a `RESULTADO_ARGUMENTOS_INVALIDOS`, así que no se puede
 * desincronizar en silencio.
 *
 * **Hoy el término 4 los alcanzaría igual**, porque ninguna de las dos salidas
 * trae un solo campo de la lista blanca y los dos mensajes salen sin hechos.
 * El término se queda porque lo que RF-2.4 fija es el **motivo** —*"aunque no
 * lleve botones ni afirme ninguna escritura"*— y no la forma de hoy: el día que
 * un `NEGOCIO_SIN_CONFIGURAR` nombre el servicio que se pidió, sigue siendo
 * determinista. Hay un test que lo prueba por separado.
 */
export const FALLOS_DE_LA_PRIMERA_VUELTA: readonly string[] = [
  'ARGUMENTOS_INVALIDOS',
  'NEGOCIO_SIN_CONFIGURAR',
];

/**
 * ¿Este mensaje lo escribe el código?
 *
 * Los cuatro términos, en el orden del plan. Son un `o` entre todos: alcanza
 * con que uno dé para que el molde salga tal cual.
 */
export function esDeterminista(mensaje: MensajeClasificable): boolean {
  // 1. Forma interactiva: el mensaje lleva algo que el cliente toca, y lo que
  //    toca compromete algo. Los tres campos ya existían en `mensaje.ts` desde
  //    T42 a T47: la línea no inventó ninguna estructura, los lee. Un arreglo
  //    vacío no cuenta —no hay nada que tocar—, que es lo que el plan escribe
  //    como *"!= vacío"*.
  if (mensaje.botones !== undefined && mensaje.botones.length > 0) return true;
  if (mensaje.lista !== undefined) return true;
  if (mensaje.contacto !== undefined) return true;

  // 2. El mensaje afirma una escritura que ya ocurrió en Postgres. Si el modelo
  //    la suaviza o la enreda, el cliente puede creer que no pasó. El criterio
  //    —y sus dos bordes, `TURNO_ACTIVO` y `AVISO_DE_CANCELACION`— vive en
  //    `afirmaUnaEscritura`, en `datos-de-la-salida.ts`: es el único lugar que
  //    ve la salida tipada, y así el test no compara un fixture contra sí mismo.
  if (mensaje.datos?.escrituraConfirmada === true) return true;

  // 3. La primera vuelta ya falló. Ver `FALLOS_DE_LA_PRIMERA_VUELTA`.
  if (FALLOS_DE_LA_PRIMERA_VUELTA.includes(mensaje.resultado)) return true;

  // 4. Sin hechos no hay nada que redactar (RF-4.5). Es la otra mitad de la
  //    regla invertida de R12: los hechos tienen que **alcanzar** para escribir
  //    el texto, y ninguno no alcanza. Que este término exista depende de que
  //    `datos-de-la-salida.ts` devuelva `undefined` cuando no hay un solo
  //    campo que dar, y tiene su propio test allá.
  if (mensaje.datos === undefined) return true;

  // No hay término del monto: anulado por D9.
  return false;
}
