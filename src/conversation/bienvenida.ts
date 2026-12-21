import type { PrismaClient } from '@prisma/client';
import { leerCatalogo } from '../agent/executors/listar-servicios';
import type { NombreDeHerramienta } from '../agent/tools';
import { nombraUnServicio } from '../domain/servicio-nombrado';
import { mensajeDelCatalogo } from '../messages/compose';
import type { MensajeParaMandar } from '../messages/mensaje';
import type { EntradaDelHistorial } from './historial';

/**
 * La lista de servicios abajo del saludo (T52l).
 *
 * Decisión del builder del 2026-11-19, mirando una conversación real: salvo que
 * el cliente diga qué quiere en su primer mensaje, después del saludo le llega
 * un **segundo mensaje** con los servicios. Antes eso se le pedía al modelo —que
 * nombrara el primero de la lista dentro de la pregunta—, y tres redacciones
 * distintas terminaron filtrándole al cliente el vocabulario de la instrucción:
 * *"Por ejemplo, el corte de pelo, el primero de la lista, ¿te sirve?"*.
 *
 * Lo que cambia no es cómo se le pide al modelo sino **quién lo hace**: la
 * lista ya está armada, sus filas `srv:<id>` las resuelve el atajo de T45 sin
 * pasar por Claude, y mandarla no cuesta una decisión. El modelo saluda; la
 * lista la pone el sistema.
 *
 * No rompe el renglón de la constitución —*"los botones y listas nativos son un
 * atajo, nunca la única vía ni el primer mensaje"*—: es el **segundo** mensaje,
 * el texto dice los ocho precios igual que la lista, y el flujo entero se sigue
 * pudiendo completar escribiendo (RNF-5).
 */

/** Lo único que esto necesita de Prisma. */
export type BaseDeBienvenida = Pick<PrismaClient, 'servicio'>;

export interface CicloDelSaludo {
  barberiaId: string;
  /** La conversación arranca en este mensaje: es el único que lleva la lista. */
  sesionNueva: boolean;
  /**
   * La función que el agente eligió en este ciclo, o `null` si contestó con
   * texto y nada más (DT4 de la 002).
   *
   * **Era un booleano que significaba "no hubo función"**, y ese era el
   * problema: la condición que de verdad importa no es *si* hubo una sino
   * **cuál**. Registrar el nombre es una función y el catálogo tenía que salir
   * igual (RF-6.1).
   */
  funcion: string | null;
  /** El intercambio como lo leyó el ciclo, para saber qué escribió el cliente. */
  mensajes: EntradaDelHistorial[];
}

/**
 * El segundo mensaje, o `null` si este ciclo no lleva ninguno.
 *
 * Las tres condiciones, y por qué cada una:
 *
 * 1. **Es el primer ciclo de la sesión.** Lo que el builder pidió es que la
 *    lista acompañe al saludo, no que aparezca en cualquier momento. Y la
 *    sesión ya se resetea sola a las 48 h (D5b), así que el cliente que vuelve
 *    la semana que viene la recibe de nuevo.
 * 2. **El primer ciclo no fue sobre un turno que ya tiene** (D7 de la 002).
 *    Antes esta condición era *"el agente contestó sin función"*, y por eso el
 *    `registrar_nombre` del `19:21:02` se quedó sin catálogo: es una función.
 *    Lo que queda afuera ahora es lo que mira `SIN_CATALOGO`.
 * 3. **El cliente no nombró ningún servicio.** La corrección del builder: el
 *    que escribe *"hola, quiero un corte"* ya dijo a qué viene. Se resuelve
 *    contra los nombres que están en la base y sin preguntarle nada al modelo
 *    —ver `nombraUnServicio`—.
 *
 * Y una cuarta que no es una regla sino una cuenta: con menos de dos servicios
 * no hay nada que elegir. Es el mismo criterio que usa `componer` para no abrir
 * la lista cuando el catálogo trae uno solo.
 */
/**
 * Los tres primeros ciclos que **no** llevan catálogo.
 *
 * Los dos primeros son D7: el que abre preguntando por el turno que ya tiene, o
 * cancelándolo, no vino a elegir un servicio, y mandarle la lista de precios
 * ahí es ruido arriba de otra cosa.
 *
 * **El tercero no está en D7 y se queda igual**, que es lo único que esta
 * condición conserva de la vieja: `listar_servicios` manda la lista él mismo,
 * así que sin esto el que pregunta los precios la recibiría dos veces. El
 * motivo nunca fue que hubiera una función; era cuál.
 *
 * Lo que **sí** entra, y es el requisito: `registrar_nombre` —el caso medido—,
 * `buscar_disponibilidad`, `preparar_turno`, `confirmar_turno` y `derivar`.
 *
 * `satisfies` y no una anotación: así un nombre mal escrito acá no compila,
 * pero la comparación sigue siendo contra el `string` que trae la decisión.
 */
const SIN_CATALOGO: readonly string[] = [
  'consultar_turno',
  'cancelar_turno',
  'listar_servicios',
] satisfies readonly NombreDeHerramienta[];

/** Si este primer ciclo se queda sin la lista. El texto pelado nunca tapa. */
function tapaElCatalogo(funcion: string | null): boolean {
  return funcion !== null && SIN_CATALOGO.includes(funcion);
}

export async function catalogoDelSaludo(
  db: BaseDeBienvenida,
  ciclo: CicloDelSaludo,
): Promise<MensajeParaMandar | null> {
  // Las dos baratas primero: así la consulta no se hace en todos los ciclos
  // sino una vez por conversación, y solo cuando puede llegar a servir.
  if (!ciclo.sesionNueva || tapaElCatalogo(ciclo.funcion)) return null;

  const servicios = await leerCatalogo(db, ciclo.barberiaId);
  if (servicios.length < 2) return null;

  if (nombraUnServicio(loQueEscribio(ciclo.mensajes), servicios)) return null;

  return mensajeDelCatalogo(servicios);
}

/**
 * Todo lo que el cliente escribió en este arranque, junto.
 *
 * **Todos sus mensajes y no el último**, porque en WhatsApp la gente escribe
 * como habla: *"hola"* y *"quiero un corte"* llegan como dos mensajes y la
 * bandeja de T52h los junta en un solo ciclo. Mirar solo el último dejaría al
 * que saluda primero sin su servicio reconocido, que es justo el caso que el
 * builder pidió tapar.
 *
 * Las llamadas a herramientas del historial no se miran: no son algo que el
 * cliente haya dicho.
 */
function loQueEscribio(mensajes: EntradaDelHistorial[]): string {
  return mensajes
    .filter((entrada) => entrada.rol === 'cliente')
    .map((entrada) => entrada.texto)
    .join(' ');
}
