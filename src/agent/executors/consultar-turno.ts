import type { PrismaClient } from '@prisma/client';
import { turnosFuturosActivos } from '../../domain/booking';
import type { Politica } from '../../domain/policy';
import { aLocal, type Fecha, type Hora } from '../../domain/time';
import type { ServicioPropuesto } from './preparar-turno';

/**
 * `consultar_turno` (RF-4.1, RF-4.2): qué turno tiene el cliente por delante.
 *
 * **No tiene argumentos**, por lo mismo que `confirmar_turno`: el cliente sale
 * de la conversación y no de lo que diga el modelo, así que nadie puede
 * preguntar por el turno de otro. El turno que se busca es el futuro y
 * confirmado, que es el único que el cliente puede querer decir cuando escribe
 * "¿cuándo tengo?".
 *
 * La consulta vive en el dominio —`turnosFuturosActivos`, escrita en T37 porque
 * `preparar_turno` la necesitaba para RF-3.5— y este archivo solo le agrega lo
 * que hace falta para contárselo al cliente: la fecha y la hora **en la zona de
 * la barbería** y la dirección. Nada se calcula dos veces.
 *
 * `cancelar_turno` arranca igual —necesita el mismo turno y la misma barbería—
 * y por eso las dos lecturas de acá se exportan.
 */

export type BaseDeTurnoDelCliente = Pick<PrismaClient, 'barberia' | 'turno'>;

/** Lo que hace falta de la barbería para hablar de un turno que ya existe. */
export interface DatosDelNegocio {
  zona: string;
  direccion: string;
  /** Los tres parámetros de RF-3.3. El aviso de cancelación sale de acá. */
  politica: Politica;
}

/** Un turno del cliente, ya en hora local y listo para que el texto lo arme. */
export interface TurnoActivo {
  id: string;
  /** El instante UTC, que es lo que está guardado. */
  inicio: Date;
  fecha: Fecha;
  hora: Hora;
  /**
   * El servicio del turno. **El precio de acá es `Turno.precio`** —el que el
   * cliente aceptó al confirmar— y no el que el servicio tenga hoy: a quien ya
   * tiene turno se le dice lo que va a pagar él. La forma es la misma que en la
   * propuesta, donde el precio sí es el vigente, porque ahí el turno todavía no
   * existe.
   */
  servicio: ServicioPropuesto;
  direccion: string;
  /** RF-3.7: el turno es de quien escribe, y esto es para quién es. */
  nombreTercero: string | null;
}

export type SalidaConsultarTurno =
  | { resultado: 'TURNO_ACTIVO'; turno: TurnoActivo }
  /** RF-4.2: no tiene ninguno. El mensaje lo dice y ofrece sacar uno. */
  | { resultado: 'SIN_TURNO' };

export interface ContextoConsultarTurno {
  barberiaId: string;
  clienteId: string;
  ahora: Date;
}

/**
 * La barbería del turno: zona, dirección y política.
 *
 * Una barbería que no existe sería un bug nuestro, y lo correcto es que el
 * ciclo lo registre como ERROR_INTERNO (RNF-2) y no devolver un código de
 * negocio que nadie va a mirar. Mismo criterio que `leerAgendaDelServicio`.
 */
export async function leerDatosDelNegocio(
  db: Pick<PrismaClient, 'barberia'>,
  barberiaId: string,
): Promise<DatosDelNegocio> {
  const barberia = await db.barberia.findUniqueOrThrow({
    where: { id: barberiaId },
    select: {
      zonaHoraria: true,
      direccion: true,
      horasCancelacionSinCargo: true,
      pctPenalidadCancelacion: true,
      pctPenalidadNoShow: true,
    },
  });

  return {
    zona: barberia.zonaHoraria,
    direccion: barberia.direccion,
    politica: {
      horasCancelacionSinCargo: barberia.horasCancelacionSinCargo,
      pctPenalidadCancelacion: barberia.pctPenalidadCancelacion,
      pctPenalidadNoShow: barberia.pctPenalidadNoShow,
    },
  };
}

/**
 * El turno que viene, con la barbería ya resuelta, o `null` si no tiene.
 *
 * Las dos funciones de esta tarea empiezan por acá: consultar lo cuenta y
 * cancelar lo usa para calcular el cargo antes de tocar nada.
 */
export async function turnoQueViene(
  db: BaseDeTurnoDelCliente,
  contexto: ContextoConsultarTurno,
): Promise<{ negocio: DatosDelNegocio; turno: TurnoActivo } | null> {
  const negocio = await leerDatosDelNegocio(db, contexto.barberiaId);
  // **Acá se colapsa el plural de A15**, y es a propósito y por una tarea: el
  // dominio devuelve todos los turnos que el cliente tiene por delante
  // (RF-7.1) y esta función todavía habla de uno. El que los cuenta a todos es
  // `consultar_turno` en A17; hasta entonces *"el turno"* es el que viene, que
  // es lo que contestaba antes y lo que `cancelar_turno` usa para el cargo.
  const turno = (await turnosFuturosActivos(db, contexto))[0];

  if (turno === undefined) return null;

  const local = aLocal(turno.inicio, negocio.zona);

  return {
    negocio,
    turno: {
      id: turno.id,
      inicio: turno.inicio,
      fecha: local.fecha,
      hora: local.hora,
      servicio: { ...turno.servicio, precio: turno.precio },
      direccion: negocio.direccion,
      nombreTercero: turno.nombreTercero,
    },
  };
}

export async function consultarTurno(
  db: BaseDeTurnoDelCliente,
  contexto: ContextoConsultarTurno,
): Promise<SalidaConsultarTurno> {
  const leido = await turnoQueViene(db, contexto);

  return leido === null
    ? { resultado: 'SIN_TURNO' }
    : { resultado: 'TURNO_ACTIVO', turno: leido.turno };
}
