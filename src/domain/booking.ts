/**
 * Crear y cancelar el turno (RF-3.2, RF-3.4, RF-5.1 a RF-5.3).
 *
 * Es el único archivo de `src/domain/` que toca la base, y es a propósito: lo
 * que hace imposible la doble reserva no es una validación en código sino el
 * índice único `(barberiaId, inicio)` de `BloqueOcupado` (D1), así que la
 * garantía vive en la transacción y no se puede mover afuera. Igual no busca el
 * cliente de Prisma por su cuenta: lo recibe por parámetro, así el ejecutor
 * decide con qué conexión escribe y el test usa la suya.
 *
 * **No hay ventana de carrera entre el chequeo y la escritura porque el chequeo
 * *es* la escritura.** Se insertan el `Turno` y un `BloqueOcupado` por cada
 * bloque dentro de una transacción; si otra confirmación llegó primero, el
 * índice único la rechaza, la transacción entera se deshace y acá sale
 * `SLOT_OCUPADO` (RF-3.4, prueba 2 del brief). Eso cubre también la ocupación
 * externa que escribe la 003 leyendo el calendario: un bloque tomado es un
 * bloque tomado, sin importar de quién sea.
 *
 * Lo que **no** hace: revalidar que el horario esté entre los declarados ni que
 * el cliente no tenga ya un turno futuro. Eso es `preparar_turno` (RF-3.5,
 * RF-3.6), que corre antes y con `availability.ts` en la mano. Acá se escribe, y
 * la única respuesta posible aparte del turno es que el horario se acaba de
 * ocupar.
 *
 * Cancelar son tres cosas que pasan juntas o no pasan: el turno queda
 * `cancelado`, **sus bloques se borran** —si no, el horario no vuelve nunca— y
 * la penalidad queda registrada con su monto (RF-5.3, prueba 4 del brief). Por
 * eso también van en una transacción: con el turno cancelado y los bloques
 * todavía puestos, el horario se pierde para siempre sin que nada falle.
 */
import { Prisma, type PrismaClient, type Turno } from '@prisma/client';
import { bloquesNecesarios, bloquesQueOcupa } from './blocks';
import { type Penalidad, calcularPenalidad } from './policy';

/** Lo único que esta función necesita de Prisma: abrir una transacción. */
export type BaseDeDatos = Pick<PrismaClient, '$transaction'>;

/** Para consultar el turno del cliente, que no escribe nada. */
export type BaseDeConsulta = Pick<PrismaClient, 'turno'>;

/**
 * Lo que hace falta para escribir el turno. El servicio y la barbería llegan ya
 * resueltos —duración, bloques y tamaño de bloque— porque quien los consultó es
 * el ejecutor: acá no se vuelve a leer nada de configuración.
 */
export interface DatosTurno {
  barberiaId: string;
  /** Quien escribe, siempre: el turno es suyo aunque sea para otro (RF-3.7). */
  clienteId: string;
  servicioId: string;
  /** Inicio en UTC, en un minuto exacto de la grilla. */
  inicio: Date;
  /** `Servicio.duracionMin`: lo que se le dice al cliente, y de dónde sale `fin`. */
  duracionMin: number;
  /** `Servicio.bloques`: lo que ocupa en la agenda, que no es lo mismo. */
  bloques: number;
  /** `Barberia.bloqueMinutos`. */
  bloqueMinutos: number;
  /**
   * `Servicio.precio` al momento de confirmar, que es el que el cliente leyó en
   * el resumen. Va por parámetro como la duración y los bloques: lo leyó quien
   * armó ese resumen, y el turno lo guarda para no depender nunca más de que el
   * precio del servicio no haya cambiado.
   */
  precio: number;
  /** RF-3.7: el nombre del tercero, cuando el turno es para otra persona. */
  nombreTercero?: string | null;
}

/**
 * El horario se ocupó entre la oferta y la confirmación (RF-3.4). El ejecutor lo
 * traduce a un mensaje y ofrece alternativas; las alternativas no salen de acá.
 */
export type ErrorAlCrear = 'SLOT_OCUPADO';

export type ResultadoCreacion = { ok: true; turno: Turno } | { ok: false; error: ErrorAlCrear };

const MINUTO_MS = 60 * 1000;

/**
 * Si el error es la colisión del horario y no otra cosa.
 *
 * Se mira el modelo y no solo el código: el único índice único que esta
 * transacción puede violar es el de `BloqueOcupado`, porque los ids son uuid
 * generados, pero traducir *cualquier* violación de unicidad a "ese horario se
 * ocupó" sería mentirle al cliente y tapar el bug que la causó.
 */
function esHorarioTomado(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
    return false;
  }
  const meta = error.meta as { modelName?: string } | undefined;
  return meta?.modelName === 'BloqueOcupado';
}

export async function crearTurno(db: BaseDeDatos, datos: DatosTurno): Promise<ResultadoCreacion> {
  const { barberiaId, clienteId, servicioId, inicio, duracionMin, bloques, bloqueMinutos, precio } =
    datos;

  if (!Number.isInteger(duracionMin) || duracionMin < 1) {
    throw new Error(
      `La duración del servicio tiene que ser un entero positivo de minutos, y llegó ${duracionMin}.`,
    );
  }

  // El precio queda escrito en la fila y de ahí sale la penalidad de una
  // cancelación tardía: un número roto no es un turno mal agendado, es plata
  // mal cobrada. Se corta acá, como con la duración, y no se escribe nada.
  if (!Number.isFinite(precio) || precio < 0) {
    throw new Error(`El precio del turno no puede ser negativo, y llegó ${precio}.`);
  }

  // Valida el inicio, los bloques y el tamaño de bloque, y es la misma función
  // que usa `availability.ts` para decidir qué ofrecer: si las dos no pidieran
  // exactamente los mismos bloques, se podría ofrecer un horario que al
  // escribirlo pisa a otro.
  const aOcupar = bloquesQueOcupa(inicio, bloques, bloqueMinutos);

  // Un servicio de 90 minutos cargado con 2 bloques de 40 sobrevende la agenda:
  // el turno corre 90 y la base reserva 80, así que el siguiente arranca con el
  // cliente todavía en la silla. Es un error de carga del servicio, no algo que
  // se le cuente al cliente, así que corta acá y se ve como excepción (RNF-2).
  const minimos = bloquesNecesarios(duracionMin, bloqueMinutos);
  if (bloques < minimos) {
    throw new Error(
      `Un servicio de ${duracionMin} minutos necesita ${minimos} bloques de ${bloqueMinutos}, ` +
        `y el servicio tiene cargados ${bloques}: la agenda reservaría menos de lo que dura el turno.`,
    );
  }

  // `fin` es la duración real del servicio y no lo que ocupa en la agenda: la
  // tintura dura 75 minutos y reserva 80, y lo que ve el cliente son 75.
  const fin = new Date(inicio.getTime() + duracionMin * MINUTO_MS);

  try {
    const turno = await db.$transaction(async (tx) => {
      // `estado` queda en `confirmado` y `origen` en `turno` por el default del
      // schema, que es el único lugar donde viven esos valores.
      const creado = await tx.turno.create({
        data: {
          barberiaId,
          clienteId,
          servicioId,
          inicio,
          fin,
          precio,
          nombreTercero: datos.nombreTercero ?? null,
        },
      });

      await tx.bloqueOcupado.createMany({
        data: aOcupar.map((bloque) => ({ barberiaId, inicio: bloque, turnoId: creado.id })),
      });

      return creado;
    });

    return { ok: true, turno };
  } catch (error) {
    if (esHorarioTomado(error)) {
      return { ok: false, error: 'SLOT_OCUPADO' };
    }
    throw error;
  }
}

/**
 * - `SIN_TURNO`: el cliente no tiene ningún turno confirmado por delante. Es
 *   también lo que recibe la segunda de dos cancelaciones de lo mismo: para
 *   cuando llega, ya no hay turno que cancelar.
 * - `TURNO_YA_PASO`: el turno existe pero su hora ya pasó. No se cancela lo que
 *   ya ocurrió; que el cliente no se haya presentado es otra cosa, y es de la
 *   001b.
 */
export type ErrorAlCancelar = 'SIN_TURNO' | 'TURNO_YA_PASO';

export type ResultadoCancelacion =
  { ok: true; turno: Turno; penalidad: Penalidad } | { ok: false; error: ErrorAlCancelar };

export interface DatosCancelacion {
  barberiaId: string;
  /** Quien escribe. Nadie cancela el turno de otro, ni pidiéndolo por id. */
  clienteId: string;
  /** Un turno puntual. Sin esto se cancela el más próximo que tenga por delante. */
  turnoId?: string;
  /** Desde cuándo se mide la anticipación. Lo pone el ejecutor, no `new Date()`. */
  ahora: Date;
}

/**
 * Cancela el turno, libera sus bloques y registra la penalidad que corresponda.
 *
 * **El precio y la política salen de la base, adentro de la misma transacción**,
 * y no por parámetro como en `crearTurno`. Acá se escribe un monto de dinero: si
 * llegara de afuera, un `precio` equivocado —el de otro servicio, el de otra
 * barbería— le cobraría al cliente cualquier cosa sin que nada protestara. El
 * precio sale de `Turno.precio` y no de `Servicio.precio`: es el que el cliente
 * aceptó al confirmar, y si el barbero cambió la lista en el medio, el 50 % se
 * calcula igual sobre lo que él vio. La política es la de *esa* barbería. La
 * **regla** de cuánto se cobra, en cambio, es la misma función pura que usa el
 * aviso previo de RF-5.2: `calcularPenalidad`.
 *
 * Devuelve la penalidad calculada además del turno. El ejecutor le avisó un
 * monto al cliente antes de pedirle que confirme (RF-5.2) y puede comparar: si
 * entre el aviso y el sí el turno cruzó el límite de horas, el monto cambió, y
 * decidir qué se le dice es suyo (T38).
 *
 * El estado se chequea **en el `UPDATE`** y no antes: dos cancelaciones
 * simultáneas del mismo turno llegan las dos con el turno confirmado en la mano,
 * y la segunda no tiene que volver a aplicar la penalidad. Postgres bloquea la
 * fila y vuelve a evaluar la condición, así que la que pierde actualiza cero
 * filas y sale por `SIN_TURNO`. Es el mismo criterio que D1: que el invariante
 * lo garantice el motor y no el orden en que corran las cosas.
 */
export async function cancelarTurno(
  db: BaseDeDatos,
  datos: DatosCancelacion,
): Promise<ResultadoCancelacion> {
  const { barberiaId, clienteId, turnoId, ahora } = datos;

  if (Number.isNaN(ahora.getTime())) {
    throw new Error('El momento actual no es una fecha válida.');
  }

  return db.$transaction(async (tx) => {
    // El filtro lleva la barbería y el cliente: un id de otro no se encuentra,
    // así que no hay forma de cancelar el turno de otra persona (ni de otro
    // inquilino) ni aunque el modelo lo intente.
    const activos = await tx.turno.findMany({
      where: {
        barberiaId,
        clienteId,
        estado: 'confirmado',
        ...(turnoId === undefined ? {} : { id: turnoId }),
      },
      orderBy: { inicio: 'asc' },
      include: { servicio: true, barberia: true },
    });

    if (activos.length === 0) {
      return { ok: false, error: 'SIN_TURNO' };
    }

    // El más próximo de los que todavía no empezaron. RF-3.5 dice que no
    // debería haber dos, pero la base los permite y el que escribe "cancelá" se
    // refiere al que viene.
    const turno = activos.find((t) => t.inicio.getTime() >= ahora.getTime());
    if (turno === undefined) {
      return { ok: false, error: 'TURNO_YA_PASO' };
    }

    const penalidad = calcularPenalidad({
      inicio: turno.inicio,
      ahora,
      precio: turno.precio.toNumber(),
      politica: turno.barberia,
    });

    const { count } = await tx.turno.updateMany({
      where: { id: turno.id, estado: 'confirmado' },
      data: {
        estado: 'cancelado',
        canceladoEn: ahora,
        penalidadAplicada: penalidad.hayPenalidad,
        // Null y no 0 cuando no hay nada que cobrar: un 0 escrito es una deuda
        // de cero, y lo que hay acá es la ausencia de deuda.
        montoPenalidad: penalidad.hayPenalidad ? penalidad.monto : null,
      },
    });

    if (count === 0) {
      return { ok: false, error: 'SIN_TURNO' };
    }

    // Lo que devuelve el horario a la agenda (RF-5.1, prueba 4 del brief). Es el
    // `DELETE WHERE turnoId = ?` para el que está el índice de `BloqueOcupado`.
    await tx.bloqueOcupado.deleteMany({ where: { turnoId: turno.id } });

    const cancelado = await tx.turno.findUniqueOrThrow({ where: { id: turno.id } });
    return { ok: true, turno: cancelado, penalidad };
  });
}

/**
 * El turno que el cliente tiene por delante, con lo que hace falta para
 * contárselo.
 */
export interface TurnoDelCliente {
  id: string;
  /** Inicio en UTC. La fecha y la hora locales las arma el ejecutor. */
  inicio: Date;
  fin: Date;
  /** RF-3.7: el turno es de quien escribe, y esto es para quién es. */
  nombreTercero: string | null;
  /**
   * Lo que vale **este** turno: `Turno.precio`, el que el cliente aceptó al
   * confirmar. No sale de `Servicio.precio`, que es el de hoy: a quien ya tiene
   * turno hay que decirle lo que va a pagar él, y cobrarle la penalidad sobre
   * eso. Por eso el precio está acá y no adentro de `servicio`.
   */
  precio: number;
  servicio: { id: string; nombre: string; duracionMin: number };
}

/**
 * Los turnos confirmados que el cliente tiene por delante, del más próximo al
 * más lejano. Lista vacía si no tiene ninguno.
 *
 * La usa `preparar_turno` para decirle cuáles tiene antes de dejar otro listo
 * —y para contarlos contra el tope de la barbería (002, RF-7.2, A18 y A22; el
 * *"ofrecerle cambiarlo en vez de crear un segundo turno"* de RF-3.5 lo levantó
 * esa spec)— y `consultar_turno` para RF-4.1. Vive acá y no en un ejecutor porque las dos tareas la necesitan
 * igual, y porque es la misma pregunta que `cancelarTurno` se hace adentro de su
 * transacción: cuál es el próximo.
 *
 * **Devuelve la lista y no el próximo** (RF-7.1, A15). Un cliente puede tener
 * más de un turno futuro —la base siempre lo permitió— y con la función en
 * singular el sistema no tenía manera de enterarse del segundo: el dato se
 * perdía acá, antes de que nadie pudiera decidir qué hacer con él. Los dos
 * llamadores todavía se quedan con el primero, y cada uno dice en su línea
 * por qué; lo que no hay es **dos** fuentes de verdad sobre *"qué turnos
 * tiene"* (**DT6**), porque de ésas la que queda vieja no la recuerda nadie.
 *
 * Sin `take`: el tope de turnos futuros es un límite de la barbería y vive en
 * la base desde A22 (`Barberia.maxTurnosFuturos`, RNF-3), no escondido en el
 * `select` de una consulta del dominio. Quien cuenta es el ejecutor, que es el
 * que sabe contra qué.
 *
 * El filtro lleva la barbería **y** el cliente: el turno que alguien tiene en
 * otro negocio no existe para este, y nadie puede mirar el de otra persona.
 *
 * `ahora` entra por parámetro y no se lee el reloj acá, como en todo el dominio.
 * El turno que arranca en este mismo minuto todavía cuenta, igual que en
 * `cancelarTurno`: es el turno de ahora, no uno que pasó.
 */
export async function turnosFuturosActivos(
  db: BaseDeConsulta,
  datos: { barberiaId: string; clienteId: string; ahora: Date },
): Promise<TurnoDelCliente[]> {
  const { barberiaId, clienteId, ahora } = datos;

  if (Number.isNaN(ahora.getTime())) {
    throw new Error('El momento actual no es una fecha válida.');
  }

  // El índice `(clienteId, estado)` sirve el filtro igual que cuando esto era
  // un `findFirst`; lo que cambia es que el orden ya no elige, ordena.
  const turnos = await db.turno.findMany({
    where: {
      barberiaId,
      clienteId,
      estado: 'confirmado',
      inicio: { gte: ahora },
    },
    orderBy: { inicio: 'asc' },
    select: {
      id: true,
      inicio: true,
      fin: true,
      nombreTercero: true,
      precio: true,
      servicio: { select: { id: true, nombre: true, duracionMin: true } },
    },
  });

  return turnos.map((turno) => ({
    ...turno,
    // El precio es `Decimal` en la base y nadie de este lado quiere eso: se
    // convierte en el borde, igual que en `listar_servicios`.
    precio: turno.precio.toNumber(),
  }));
}

/** Lo único que el cierre necesita de Prisma. A diferencia de la consulta, escribe. */
export type BaseDeCierre = Pick<PrismaClient, 'turno'>;

/**
 * El turno que ya terminó deja de estar `confirmado` (T52q).
 *
 * `completado` está en el enum desde la fase 1 y hasta acá **no lo escribía
 * nadie**: los turnos viejos se quedaban `confirmado` para siempre. No rompía
 * ninguna consulta —`turnosFuturosActivos` filtra por la fecha además del estado,
 * así que el invariante se sostenía por `inicio` y no por el estado— pero el
 * dato mentía, y es el dato que el barbero se lleva en el export (RNF-7) y el
 * que la 001b necesita para que *"no vino"* tenga contra qué contrastarse.
 *
 * **Perezoso al leer y no un job periódico**, por decisión del builder: hoy no
 * hay ningún proceso que barra y el worker de BullMQ es de la 006. Lo llaman dos
 * lugares, cada uno con su alcance: el **ciclo** con el cliente que escribió
 * —usa el índice `(clienteId, estado)` y corre en el camino caliente, así que
 * marca cero filas casi siempre— y el **export** con la barbería entera, que es
 * donde los datos se van y donde el turno de alguien que no volvió a escribir
 * también tiene que estar cerrado.
 *
 * **El umbral es `fin` y no `inicio`**, y no es una preferencia: el turno que
 * empezó y todavía no terminó se queda `confirmado`. Eso es lo que evita
 * cerrarle el turno a alguien que está sentado en la silla, y lo que mantiene
 * alcanzable la rama `TURNO_YA_PASO` de `cancelarTurno`. La columna ya existe y
 * ya vale `inicio + duracionMin`, así que no hace falta leer el servicio.
 *
 * Tampoco hay carrera con `cancelarTurno`: lo cancelable tiene `inicio >= ahora`
 * y lo que se cierra acá tiene `fin < ahora`, así que los dos conjuntos son
 * disjuntos por construcción y no por suerte.
 *
 * Y no toca `BloqueOcupado`: cerrar escribe un dato, no cancela. Si borrara los
 * bloques, la agenda de ayer cambiaría sola y el horario del turno que **sí**
 * ocurrió volvería a ofrecerse.
 */
export async function cerrarTurnosVencidos(
  db: BaseDeCierre,
  datos: { barberiaId: string; clienteId?: string; ahora: Date },
): Promise<{ marcados: number }> {
  const { barberiaId, clienteId, ahora } = datos;

  if (Number.isNaN(ahora.getTime())) {
    throw new Error('El momento actual no es una fecha válida.');
  }

  // Sale **solo** de `confirmado`: así no le pisa la historia al que se canceló
  // con su penalidad, ni al `no_asistido` que va a escribir la 001b.
  const { count } = await db.turno.updateMany({
    where: {
      barberiaId,
      // Sin cliente, la barbería entera. Con cliente, el índice que ya existe.
      ...(clienteId === undefined ? {} : { clienteId }),
      estado: 'confirmado',
      fin: { lt: ahora },
    },
    data: { estado: 'completado' },
  });

  return { marcados: count };
}
