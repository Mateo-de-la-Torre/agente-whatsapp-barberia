import type { PrismaClient } from '@prisma/client';
import { turnosFuturosActivos, type TurnoDelCliente } from '../../domain/booking';
import type { Politica } from '../../domain/policy';
import { aLocal, type Fecha, type Hora } from '../../domain/time';
import type { ServicioPropuesto } from './preparar-turno';

/**
 * `consultar_turno` (RF-4.1, RF-4.2, RF-7.3): qué turnos tiene el cliente por
 * delante.
 *
 * **Contesta dos preguntas con una sola lectura**, y desde A17 son dos de
 * verdad: `turnos` es **cuáles tiene** —todos, del más próximo al más lejano— y
 * `turno` es **de cuál habla este mensaje**. Mientras el cliente tiene uno solo
 * son el mismo y la diferencia no se nota; teniendo dos, la primera es la que
 * RF-7.3 pide contestar y la segunda la que decide de cuál se habla.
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
  | {
      resultado: 'TURNO_ACTIVO';
      /**
       * De cuál habla el mensaje. Es el más próximo hasta que RF-7.4 traiga el
       * turno del que se viene hablando, y es el que escribe el molde.
       */
      turno: TurnoActivo;
      /**
       * Y **cuáles tiene**, todos (RF-7.3), del más próximo al más lejano.
       *
       * **Requerido y no opcional**, que es la decisión de esta tarea. Es el
       * único código cuyo trabajo entero es contestar qué turnos tiene, así que
       * un `TURNO_ACTIVO` sin la lista no significa nada: no hay un caso en que
       * no se sepa. Opcional tendría dos consecuencias feas y ninguna ventaja
       * —todo el que la lea tendría que mirar `turno` también por las dudas, y
       * el molde plural de A21 necesitaría un `?? [turno]` que es exactamente la
       * rama que un día imprime el singular sin que nadie se entere—.
       *
       * Con un solo turno la lista lo trae igual, y los hechos terminan
       * llevando el mismo turno dos veces. Es a propósito: las dos preguntas se
       * contestan siempre, y el precio son unos pocos campos repetidos en el
       * único mensaje que habla de turnos que ya existen.
       */
      turnos: TurnoActivo[];
    }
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
 * Un turno del dominio, contado en la zona de la barbería.
 *
 * Es el único lugar donde se hace esa conversión para un turno que ya existe, y
 * por eso recibe el turno en vez de leerlo: si cada lectura la hiciera por su
 * cuenta, el día que una se olvide de `aLocal` el cliente recibe la hora en UTC
 * y el test que lo mira es el de la otra.
 */
function enLaZona(turno: TurnoDelCliente, negocio: DatosDelNegocio): TurnoActivo {
  const local = aLocal(turno.inicio, negocio.zona);

  return {
    id: turno.id,
    inicio: turno.inicio,
    fecha: local.fecha,
    hora: local.hora,
    servicio: { ...turno.servicio, precio: turno.precio },
    direccion: negocio.direccion,
    nombreTercero: turno.nombreTercero,
  };
}

/**
 * Todos los turnos que el cliente tiene por delante, con la barbería ya
 * resuelta (RF-7.1, RF-7.3).
 *
 * La lista llega ordenada del dominio —del más próximo al más lejano— y acá no
 * se vuelve a ordenar: dos lugares que ordenan son uno que algún día queda
 * viejo. Puede venir vacía, y esa es la respuesta a *"no tengo ninguno"*.
 */
export async function turnosQueVienen(
  db: BaseDeTurnoDelCliente,
  contexto: ContextoConsultarTurno,
): Promise<{ negocio: DatosDelNegocio; turnos: TurnoActivo[] }> {
  const negocio = await leerDatosDelNegocio(db, contexto.barberiaId);
  const turnos = await turnosFuturosActivos(db, contexto);

  return { negocio, turnos: turnos.map((turno) => enLaZona(turno, negocio)) };
}

/**
 * El turno que viene, con la barbería ya resuelta, o `null` si no tiene.
 *
 * **Acá se colapsa el plural, y queda un solo lugar donde pasa.** Lo usan
 * `cancelar_turno` y `confirmar_turno`, que todavía hablan de *"el turno"*: el
 * primero para calcular el cargo antes de tocar nada y el segundo para el que
 * vuelve a tocar Confirmar. Los dos arrancan con *"el que viene"* porque es lo
 * único que hay hasta que RF-7.4 guarde de cuál se viene hablando (A19), y es
 * **A20** la tarea que le saca a cancelar esta lectura.
 *
 * No es una consulta aparte: pide la lista y se queda con la cabeza, así que
 * *"qué turnos tiene"* lo sigue contestando una sola consulta (DT6).
 */
export async function turnoQueViene(
  db: BaseDeTurnoDelCliente,
  contexto: ContextoConsultarTurno,
): Promise<{ negocio: DatosDelNegocio; turno: TurnoActivo } | null> {
  const { negocio, turnos } = await turnosQueVienen(db, contexto);
  const turno = turnos[0];

  if (turno === undefined) return null;

  return { negocio, turno };
}

export async function consultarTurno(
  db: BaseDeTurnoDelCliente,
  contexto: ContextoConsultarTurno,
): Promise<SalidaConsultarTurno> {
  const { turnos } = await turnosQueVienen(db, contexto);
  // El primero y la lista entera, que son las dos preguntas: el molde habla de
  // uno (hasta A21) y los hechos los llevan a todos, que es desde donde el
  // modelo escribe y lo único que le deja nombrar el segundo (RF-7.3).
  const turno = turnos[0];

  if (turno === undefined) return { resultado: 'SIN_TURNO' };

  return { resultado: 'TURNO_ACTIVO', turno, turnos };
}
