import type { PrismaClient } from '@prisma/client';
import { cuerpoDelEvento } from './espejo';
import { CLAVE_DE_LA_MARCA_PROPIA } from './evento';
import type { ClienteDeCalendario } from './google.client';

/**
 * La escritura en el calendario del barbero: el espejo, del lado que escribe.
 *
 * Simétrico de `sincronizar.ts`, que es la lectura completa. Acá entra el job
 * `crear` (C17) y van a entrar `actualizar` y `borrar` (C18 y C19).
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

  // El `select` es exactamente lo que `cuerpoDelEvento` necesita, más las tres
  // columnas de las puertas de salida: el cuerpo se arma acá y no viaja en el
  // job, así que la fuente de verdad es la fila (RNF-3).
  const turno = await db.turno.findUniqueOrThrow({
    where: { id: turnoId },
    select: {
      id: true,
      inicio: true,
      fin: true,
      nombreTercero: true,
      estado: true,
      googleEventId: true,
      cliente: { select: { nombre: true, telefono: true } },
      servicio: { select: { nombre: true } },
      barberia: { select: { googleCalendarEscritura: true } },
    },
  });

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

async function guardarElId(
  db: BaseDeEscritura,
  turnoId: string,
  googleEventId: string,
): Promise<void> {
  await db.turno.update({ where: { id: turnoId }, data: { googleEventId } });
}
