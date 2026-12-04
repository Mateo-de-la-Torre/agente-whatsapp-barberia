import type { calendar_v3 } from 'googleapis';
import { CLAVE_DE_LA_MARCA_PROPIA } from './evento';

/**
 * El espejo: de un turno al cuerpo del evento de Google.
 *
 * Es lo que distingue al producto. Fresha exporta a Google un bloque genérico
 * —`"Fresha Appointment"`, `"Fresha Blocked Time"`, medido— sin nombre, sin
 * teléfono y sin servicio: el barbero abre el calendario y no sabe quién viene
 * ni a qué. Acá se escribe lo contrario (RF-2.1, RF-2.2).
 *
 * **Sin red ni base.** La escriben los tres jobs del espejo —`crear`,
 * `actualizar` y `borrar`, C17 a C19— y lo único que hace es traducir. Lo único
 * que hace afuera es un `console.warn` cuando el color cargado no es uno de los
 * que Google acepta: un color descartado en silencio es justo el silencio que
 * esta spec aprendió a no dejar pasar.
 *
 * Lo que este cuerpo **no** manda, y es a propósito:
 *
 * - **`attendees`** (RF-2.7): el canal con el cliente es WhatsApp, y un mail de
 *   Google Calendar a alguien que nunca dio su mail es un canal que nadie pidió.
 * - **`sendUpdates`**, que se omite en vez de mandarse en `none`: el valor por
 *   omisión ya es no notificar, y la documentación advierte textualmente que
 *   `none` puede causar *"events not syncing to external calendars"* — que es
 *   justo de lo que depende que Fresha vea nuestros eventos (D2).
 * - **`transparency` y `status`**: los valores por omisión son `opaque` y
 *   `confirmed`, que son los que queremos. Nuestro evento **tiene** que ocupar,
 *   porque de eso depende que Fresha no venda encima.
 * - **`timeZone`** en `start` y `end`: `toISOString()` ya es RFC3339 con
 *   desplazamiento, que es lo que escribió la medición de D3 y volvió bien. Para
 *   un evento único el campo es opcional y solo cambia algo en las repeticiones.
 * - **`colorId`** cuando el servicio no tiene ninguno (RF-2.8): un campo
 *   ausente deja el color por omisión del calendario, que es exactamente lo que
 *   pasa hoy. Mandarlo en `null` explícito sería otra cosa.
 */

/** Lo único que hace falta de un turno para escribir su evento. */
export interface TurnoDelEspejo {
  id: string;
  inicio: Date;
  fin: Date;
  nombreTercero: string | null;
  cliente: { nombre: string | null; telefono: string };
  servicio: { nombre: string; colorId: string | null };
}

/**
 * Los once colores que `events.insert` acepta en `colorId`, con
 * `eventLabelVersion: 0` fijado en el cliente (RF-2.8). Con la versión
 * equivocada el color **se ignora en silencio**: el evento sale sin color y no
 * hay error.
 *
 * Son once ids numéricos en texto —relevados el 2026-11-02, no medidos por
 * nosotros contra el endpoint `colors`— y entran justo para los ocho servicios
 * del piloto. Viven acá y no en la base porque no son una regla del negocio
 * sino el catálogo de Google; **qué color va con qué servicio sí es un dato de
 * barbería** y vive en `Servicio.colorId` (RNF-3, principio 5).
 */
export const COLORES_DE_EVENTO: readonly string[] = [
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  '10',
  '11',
];

export const SEPARADOR_DEL_TITULO = ' — ';

/**
 * Un nombre que sirva para mostrar, o nada.
 *
 * `Cliente.nombre` es `String?`, así que la cadena vacía es un valor posible, y
 * sin esto el título saldría con el separador colgando: `"Corte de pelo — "`.
 */
function nombreUsable(valor: string | null): string | null {
  const limpio = (valor ?? '').trim();

  return limpio === '' ? null : limpio;
}

/**
 * El título: servicio y nombre, o el servicio solo mientras no haya nombre.
 *
 * Suelta y no adentro de `cuerpoDelEvento` porque **C18 reescribe solo el
 * título** cuando el nombre llega (RF-2.3), que es el caso normal y no el raro:
 * el nombre se pide después de confirmar.
 *
 * Cuando el turno es para un tercero, el título nombra **al que se sienta en la
 * silla** y no al titular (decisión del builder, 2026-12-03): es la pregunta que
 * el barbero le hace al calendario cuando lo abre a la mañana. A quién llamar es
 * la segunda pregunta y está en la descripción, con el teléfono, que siempre es
 * el del titular.
 *
 * Va `Servicio.nombre` y no `nombreCorto`: el corto existe por el tope de 24
 * caracteres de una fila de lista de WhatsApp, que con Google no tiene nada que
 * ver.
 */
export function tituloDelEvento(turno: TurnoDelEspejo): string {
  const quienSeSienta = nombreUsable(turno.nombreTercero) ?? nombreUsable(turno.cliente.nombre);

  if (quienSeSienta === null) return turno.servicio.nombre;

  return `${turno.servicio.nombre}${SEPARADOR_DEL_TITULO}${quienSeSienta}`;
}

/**
 * La descripción: el teléfono, y quién reservó cuando el turno es para otro.
 *
 * El renglón del titular aparece solo si hay tercero —sin tercero el título ya
 * lo dice— y solo si dio su nombre: repetir el teléfono abajo del teléfono no le
 * sirve a nadie.
 */
export function descripcionDelEvento(turno: TurnoDelEspejo): string {
  const renglones = [`Tel: ${turno.cliente.telefono}`];
  const titular = nombreUsable(turno.cliente.nombre);

  if (nombreUsable(turno.nombreTercero) !== null && titular !== null) {
    renglones.push(`Reservó: ${titular}`);
  }

  return renglones.join('\n');
}

/**
 * El cuerpo completo del evento.
 *
 * `start` y `end` salen de `Turno.inicio` y `Turno.fin`, que es el fin **real
 * del servicio** y no inicio + bloques × 40: los bloques son cómo se reserva la
 * grilla de la agenda, y poner eso acá le diría al barbero que la silla se
 * ocupa diez minutos más de lo que dura el corte.
 *
 * La marca propia lleva el `turnoId` (RF-2.5): es lo que hace que la relectura
 * reconozca nuestros eventos y no los cuente como ocupación externa (RF-3.4), y
 * lo que permite pedírselos a Google por `privateExtendedProperty`. Los dos topes
 * de las propiedades extendidas son **silenciosos** —una clave de más de 44
 * caracteres no falla, desaparece—, así que la clave vive en `evento.ts` con su
 * test de largo y acá se importa.
 */
/**
 * El color del servicio, si es uno que Google acepta.
 *
 * `Servicio.colorId` es una columna de texto libre, así que puede tener
 * cargado cualquier cosa. Y un valor que Google no acepta **no es un color que
 * se pierde**: el `insert` devuelve 400, el job se reintenta tres veces y ese
 * turno se queda **sin evento**, que es justo lo que el barbero necesita ver. Así
 * que se descarta el color y el evento se escribe igual, con un aviso que
 * nombra el servicio y el valor para poder arreglar la fila.
 *
 * Vacío o en blanco no avisa: eso no es un valor mal cargado, es la ausencia.
 */
function colorUsable(servicio: { nombre: string; colorId: string | null }): string | undefined {
  const limpio = (servicio.colorId ?? '').trim();

  if (limpio === '') return undefined;
  if (COLORES_DE_EVENTO.includes(limpio)) return limpio;

  console.warn(
    `[calendario] el servicio "${servicio.nombre}" tiene cargado un colorId que Google no ` +
      `acepta: "${limpio}". El evento se escribe sin color (RF-2.8).`,
  );

  return undefined;
}

export function cuerpoDelEvento(turno: TurnoDelEspejo): calendar_v3.Schema$Event {
  const color = colorUsable(turno.servicio);

  return {
    summary: tituloDelEvento(turno),
    description: descripcionDelEvento(turno),
    start: { dateTime: turno.inicio.toISOString() },
    end: { dateTime: turno.fin.toISOString() },
    extendedProperties: { private: { [CLAVE_DE_LA_MARCA_PROPIA]: turno.id } },
    ...(color === undefined ? {} : { colorId: color }),
  };
}
