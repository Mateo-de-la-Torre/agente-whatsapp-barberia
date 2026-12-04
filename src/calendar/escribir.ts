import type { PrismaClient } from '@prisma/client';
import { cuerpoDelEvento, descripcionDelEvento, tituloDelEvento } from './espejo';
import { CLAVE_DE_LA_MARCA_PROPIA } from './evento';
import { ErrorDeGoogleCalendar, type ClienteDeCalendario } from './google.client';

/**
 * La escritura en el calendario del barbero: el espejo, del lado que escribe.
 *
 * Simétrico de `sincronizar.ts`, que es la lectura completa. Acá entran los tres
 * jobs de la escritura: `crear` (C17), `actualizar` (C18) y `borrar` (C19).
 *
 * **Nunca corre en el camino del mensaje ni dentro de la transacción del turno**
 * (D10): lo llama el worker, desde la cola, después de que la confirmación ya
 * salió. De ahí sale RF-2.6 gratis, porque el reintento es lo que una cola ya
 * sabe hacer.
 */

/** Un día para cada lado del turno. Ver `buscarElPropio`. */
export const MARGEN_DE_BUSQUEDA_DIAS = 1;

const DIA_MS = 24 * 60 * 60 * 1000;

export type BaseDeEscritura = Pick<PrismaClient, 'turno'>;

export interface PuertosDeEscritura {
  db: BaseDeEscritura;
  calendario: ClienteDeCalendario;
}

export type MotivoDeNoEscribir =
  'ya-tenia-el-id' | 'turno-no-confirmado' | 'sin-calendario-de-escritura';

export type ResultadoDeCreacion =
  | { escrito: 'nuevo' | 'ya-estaba'; eventId: string }
  | { escrito: 'no'; motivo: MotivoDeNoEscribir };

export type MotivoDeNoActualizar =
  'turno-no-confirmado' | 'sin-calendario-de-escritura' | 'el-evento-ya-no-esta';

export type ResultadoDeActualizacion =
  { actualizado: true; eventId: string } | { actualizado: false; motivo: MotivoDeNoActualizar };

export type MotivoDeNoBorrar =
  'turno-no-cancelado' | 'sin-calendario-de-escritura' | 'nunca-hubo-evento';

export type ResultadoDeBorrado =
  { borrado: 'si' | 'ya-no-estaba'; eventId: string } | { borrado: 'no'; motivo: MotivoDeNoBorrar };

/**
 * Los dos códigos que significan "el evento ya no está del otro lado", que **no
 * es un error**.
 *
 * El `404` es el caso que la spec ya resuelve a favor de Postgres: el barbero
 * borró el evento a mano. El `410` es el mismo hecho dicho por Google cuando el
 * recurso ya estaba borrado; **no está medido** —D3 midió un borrado, no dos— y
 * se maneja igual a propósito, porque tratarlo como fallo serían tres reintentos
 * y un renglón rojo por un evento que no existe.
 *
 * Cualquier otro código propaga: un `403` es la autorización revocada (RF-1.4) y
 * un `5xx` es para lo que está el reintento (RF-2.6).
 */
const CODIGOS_DEL_EVENTO_AUSENTE = [404, 410];

function elEventoYaNoEsta(error: unknown): boolean {
  return (
    error instanceof ErrorDeGoogleCalendar &&
    error.codigo !== undefined &&
    CODIGOS_DEL_EVENTO_AUSENTE.includes(error.codigo)
  );
}

/**
 * Todo lo que hace falta del turno para escribir o reescribir su evento: lo que
 * pide `TurnoDelEspejo` más las tres columnas de las puertas de salida.
 *
 * El cuerpo se arma acá y no viaja en el job, así que la fuente de verdad es la
 * fila (RNF-3).
 */
async function leerElTurno(db: BaseDeEscritura, turnoId: string) {
  return db.turno.findUniqueOrThrow({
    where: { id: turnoId },
    select: {
      id: true,
      inicio: true,
      fin: true,
      nombreTercero: true,
      estado: true,
      googleEventId: true,
      cliente: { select: { nombre: true, telefono: true } },
      servicio: { select: { nombre: true, colorId: true } },
      barberia: { select: { googleCalendarEscritura: true } },
    },
  });
}

/**
 * Escribe el evento de un turno confirmado y guarda su id en la fila (RF-2.1).
 *
 * `googleEventId` es el ida y vuelta del estado: sin esa columna no se puede
 * actualizar el título cuando el nombre llegue (C18) ni borrar el evento al
 * cancelar (C19).
 *
 * Tres puertas de salida antes de tocar Google, y ninguna es un error:
 *
 * - **ya tenía el id**: el job corrió dos veces. BullMQ reintenta, y un
 *   reintento no puede significar un segundo evento.
 * - **el turno no está confirmado**: el cliente canceló en los segundos entre la
 *   confirmación y el job. Escribirlo dejaría un evento que `borrar` no va a
 *   poder sacar, porque la columna todavía está en `null`.
 * - **la barbería no tiene calendario de escritura**: es el piloto hasta C22, y
 *   es un no-op igual que un ciclo de relectura sin calendarios. Un fallo acá
 *   serían tres reintentos y un renglón rojo por cada turno que se agenda, sin
 *   que haya nada roto.
 *
 * Que un turno inexistente **tire** es a propósito: los turnos no se borran, se
 * cancelan, así que no encontrarlo es un bug nuestro o una mano en la base, y el
 * job tiene que quedar en los fallidos con el id adentro.
 */
export async function crearEventoDelTurno(
  puertos: PuertosDeEscritura,
  args: { turnoId: string },
): Promise<ResultadoDeCreacion> {
  const { db, calendario } = puertos;
  const { turnoId } = args;

  const turno = await leerElTurno(db, turnoId);

  if (turno.googleEventId !== null) return { escrito: 'no', motivo: 'ya-tenia-el-id' };
  if (turno.estado !== 'confirmado') return { escrito: 'no', motivo: 'turno-no-confirmado' };

  const calendarId = turno.barberia.googleCalendarEscritura;
  if (calendarId === null) return { escrito: 'no', motivo: 'sin-calendario-de-escritura' };

  const yaEstaba = await buscarElPropio(calendario, calendarId, turno);
  if (yaEstaba !== undefined) {
    await guardarElId(db, turnoId, yaEstaba);

    return { escrito: 'ya-estaba', eventId: yaEstaba };
  }

  const eventId = await calendario.crearEvento({ calendarId, evento: cuerpoDelEvento(turno) });
  await guardarElId(db, turnoId, eventId);

  return { escrito: 'nuevo', eventId };
}

/**
 * Busca el evento de **este** turno antes de escribir otro.
 *
 * Es lo que hace que el job sea idempotente de verdad, y no solo cuando la
 * columna alcanzó a guardarse: si el `insert` salió bien y la base falló justo
 * después, el reintento encuentra el evento por su marca y solo guarda el id, en
 * vez de dejarle al barbero el mismo turno dos veces en la agenda. Cuesta un
 * pedido por turno confirmado —unos 20 al día contra los 720 de la relectura— y
 * cura además el caso de un evento que existe con la columna en `null`.
 *
 * La ventana va **holgada, un día para cada lado**: cuesta lo mismo que la
 * angosta, es el mismo pedido, y así lo encuentra aunque el barbero ya lo haya
 * movido de hora. El filtro es por `turnoId`, que es único, así que una ventana
 * ancha no puede traer el evento de otro turno.
 */
async function buscarElPropio(
  calendario: ClienteDeCalendario,
  calendarId: string,
  turno: { id: string; inicio: Date; fin: Date },
): Promise<string | undefined> {
  const margen = MARGEN_DE_BUSQUEDA_DIAS * DIA_MS;

  const eventos = await calendario.listarEventos({
    calendarId,
    desde: new Date(turno.inicio.getTime() - margen),
    hasta: new Date(turno.fin.getTime() + margen),
    propiedadPrivada: `${CLAVE_DE_LA_MARCA_PROPIA}=${turno.id}`,
  });

  // Sin id no se puede adoptar: no habría qué guardar en la columna ni a qué
  // apuntar después para actualizarlo o borrarlo.
  const conId = eventos.find((evento) => typeof evento.id === 'string' && evento.id !== '');

  return conId?.id ?? undefined;
}

/**
 * Reescribe el título y la descripción del evento cuando el nombre del cliente
 * llega (RF-2.3).
 *
 * Es el caso **normal** y no el raro: el nombre se pide después de confirmar
 * (RF-1.2 de la 001), así que el evento que escribió el job `crear` dice casi
 * siempre el servicio y un teléfono. También entra por acá el cliente que
 * cambia su nombre más tarde (RF-1.5).
 *
 * **Manda `summary` y `description`, y nada más.** `patch` mezcla, así que dos
 * campos cambian dos campos: mandar el cuerpo entero le devolvería el evento a
 * la hora que tiene la base y le **desharía el cambio al barbero que lo movió a
 * mano**. Y la descripción va junto con el título porque también depende del
 * nombre: en un turno para un tercero el título ya nombraba al que se sienta, y
 * lo que aparece recién ahora es el renglón de quién reservó.
 */
export async function actualizarEventoDelTurno(
  puertos: PuertosDeEscritura,
  args: { turnoId: string },
): Promise<ResultadoDeActualizacion> {
  const { db, calendario } = puertos;
  const turno = await leerElTurno(db, args.turnoId);

  // Si se canceló, el job `borrar` se va a llevar el evento: reescribirle el
  // título a algo que está por desaparecer es cuota tirada y una carrera al pedo.
  if (turno.estado !== 'confirmado') return { actualizado: false, motivo: 'turno-no-confirmado' };

  const calendarId = turno.barberia.googleCalendarEscritura;
  if (calendarId === null) return { actualizado: false, motivo: 'sin-calendario-de-escritura' };

  const eventId = turno.googleEventId ?? (await adoptarElPropio(puertos, calendarId, turno));

  try {
    await calendario.actualizarEvento({
      calendarId,
      eventId,
      cambios: { summary: tituloDelEvento(turno), description: descripcionDelEvento(turno) },
    });
  } catch (error) {
    if (!elEventoYaNoEsta(error)) throw error;

    // La columna **no** se limpia acá, al revés que en el borrado: limpiarla
    // haría que el próximo `registrar_nombre` de este cliente caiga en el
    // camino de la adopción, no encuentre nada y falle con un mensaje que
    // miente. Y un 404 acá significa que el barbero sacó el evento a propósito:
    // volver a escribírselo sería pelearle.
    return { actualizado: false, motivo: 'el-evento-ya-no-esta' };
  }

  return { actualizado: true, eventId };
}

/**
 * Saca del calendario el evento de un turno cancelado (RF-2.4).
 *
 * Un turno cancelado cuyo evento se queda en pie es peor que un evento que
 * falta: el barbero ve ocupado un horario que el agente ya volvió a poner en
 * venta, y con el two-way de Fresha (D2) ese evento se lo sigue bloqueando
 * también a la reserva pública.
 *
 * **El guardia que importa es el primero.** De los tres jobs de la escritura
 * éste es el único que, equivocado, le saca al barbero un turno de verdad de la
 * pantalla que abre, así que un `borrar` sobre un turno que no está cancelado
 * —un job viejo, un bug nuestro— no toca Google.
 *
 * Sin `googleEventId` busca por la marca, con el mismo criterio de C17, y si no
 * hay nada **se da por hecho**: no hay evento que borrar porque el `crear` no
 * corrió todavía o falló. Es seguro porque el `crear` que corra después va a ver
 * el turno cancelado y no va a escribir nada.
 *
 * Y después de borrar, `googleEventId` vuelve a `null` (decisión del builder,
 * 2026-12-03): la columna significa "hay un evento allá con este id", y después
 * de borrarlo es mentira.
 */
export async function borrarEventoDelTurno(
  puertos: PuertosDeEscritura,
  args: { turnoId: string },
): Promise<ResultadoDeBorrado> {
  const { db, calendario } = puertos;
  const turno = await leerElTurno(db, args.turnoId);

  if (turno.estado !== 'cancelado') return { borrado: 'no', motivo: 'turno-no-cancelado' };

  const calendarId = turno.barberia.googleCalendarEscritura;
  if (calendarId === null) return { borrado: 'no', motivo: 'sin-calendario-de-escritura' };

  const eventId = turno.googleEventId ?? (await buscarElPropio(calendario, calendarId, turno));
  if (eventId === undefined) return { borrado: 'no', motivo: 'nunca-hubo-evento' };

  const estaba = await borrarDeGoogle(calendario, calendarId, eventId);
  await olvidarElId(db, turno.id);

  return { borrado: estaba ? 'si' : 'ya-no-estaba', eventId };
}

/** `false` si el evento ya no estaba, que es un borrado cumplido igual. */
async function borrarDeGoogle(
  calendario: ClienteDeCalendario,
  calendarId: string,
  eventId: string,
): Promise<boolean> {
  try {
    await calendario.borrarEvento({ calendarId, eventId });

    return true;
  } catch (error) {
    if (!elEventoYaNoEsta(error)) throw error;

    return false;
  }
}

/**
 * El evento de un turno al que todavía no se le guardó el id.
 *
 * Pasa en dos casos. El común: el job `crear` está todavía en la cola porque el
 * cliente contestó su nombre muy rápido, y ahí no hay nada que buscar y lo que
 * corresponde es **tirar para que el reintento lo encuentre** dos segundos
 * después. El otro: el evento existe pero la columna quedó en `null`, y ahí la
 * marca lo recupera, que es el mismo criterio con el que `crear` evita escribir
 * dos veces.
 */
async function adoptarElPropio(
  puertos: PuertosDeEscritura,
  calendarId: string,
  turno: { id: string; inicio: Date; fin: Date },
): Promise<string> {
  const hallado = await buscarElPropio(puertos.calendario, calendarId, turno);

  if (hallado === undefined) {
    throw new Error(
      `El turno ${turno.id} todavía no tiene su evento en el calendario: el job ` +
        '`crear` puede estar en la cola. El reintento lo encuentra.',
    );
  }

  await guardarElId(puertos.db, turno.id, hallado);

  return hallado;
}

async function guardarElId(
  db: BaseDeEscritura,
  turnoId: string,
  googleEventId: string,
): Promise<void> {
  await db.turno.update({ where: { id: turnoId }, data: { googleEventId } });
}

async function olvidarElId(db: BaseDeEscritura, turnoId: string): Promise<void> {
  await db.turno.update({ where: { id: turnoId }, data: { googleEventId: null } });
}
