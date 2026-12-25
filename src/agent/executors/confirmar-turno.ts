import type { PrismaClient } from '@prisma/client';
import { revisarInicio } from '../../domain/availability';
import { crearTurno } from '../../domain/booking';
import type { Politica } from '../../domain/policy';
import { aLocal, type Fecha, type Hora } from '../../domain/time';
import type { PuertosDelEspejo } from './espejo';
import type { PropuestaPendiente } from '../../conversation/state';
import type { HorarioOfrecido } from './buscar-disponibilidad';
import { turnoQueViene, type TurnoActivo } from './consultar-turno';
import {
  alternativasA,
  bloquesDelCandidato,
  leerAgendaDelServicio,
  olvidarPropuesta,
  preferenciaDeAlternativas,
  turnosFuturosDelCliente,
  type BaseDePreparacion,
  type PorqueNoValido,
  type ServicioPropuesto,
  type TurnoVigente,
} from './preparar-turno';

/**
 * `confirmar_turno` (RF-3.2, RF-3.4, RF-3.6): el único punto del sistema que
 * agenda un turno.
 *
 * **No tiene argumentos**, y eso es lo más importante de este archivo. El
 * horario sale de la propuesta que dejó `preparar_turno` en la conversación, así
 * que sin haberle mostrado el resumen al cliente no hay nada que confirmar: es
 * D3, y es lo que convierte el "nada se crea sin confirmación explícita" de
 * RF-3.6 en algo estructural en vez de una instrucción que el modelo puede
 * saltearse. Con un `inicio` acá, una alucinación agendaría un turno real en la
 * vida de alguien.
 *
 * La propuesta llega **por el contexto** y no se lee de la base: el orquestador
 * ya la trae en `EstadoConversacion` —una función por ciclo, así que no puede
 * estar vieja— y recibirla por parámetro deja fabricar una vencida en un test
 * sin tocar nada. El botón de confirmar de T43 entra por este mismo punto sin
 * pasar por Claude.
 *
 * **Revalida todo antes de escribir**, aunque `preparar_turno` ya lo hizo: entre
 * el resumen y el sí del cliente pueden haber pasado horas. El barbero puede
 * haber borrado ese renglón de su grilla, el horario puede haberse ocupado, o
 * puede haber pasado tanto tiempo que ya no respeta la anticipación mínima. Lo
 * que no revalida es que el cliente no tenga otro turno (RF-3.5): eso se
 * decidió al preparar, y volver a frenarlo acá después de haberle mostrado el
 * resumen sería cambiarle la respuesta a mitad de camino.
 *
 * **Y antes de escribir pregunta al calendario** (RF-6.2, C21): es la única
 * llamada sincrónica a Google de todo el sistema, y está acá porque es el único
 * momento donde el atraso de la sincronización cuesta un cliente sentado en la
 * silla. Si el calendario dice que el horario está ocupado, no se confirma y el
 * cliente recibe el mismo texto de horario ocupado que ya existía. Si no se
 * pudo preguntar —Google caído, la autorización vencida, la consulta tardando
 * más que el timeout, o un bug nuestro del lado del puerto— **se confirma
 * igual** (RF-6.3): negarle el turno a un cliente porque Google no contesta es
 * el peor de los dos errores.
 *
 * **La doble reserva no la evita esta revalidación**, la evita el índice único
 * de `BloqueOcupado` adentro de la transacción de `crearTurno` (D1): dos
 * confirmaciones simultáneas pasan las dos la revisión y una sola escribe. La
 * revalidación está para contestar bien, no para proteger; el candado es la
 * base.
 */

export type BaseDeConfirmacion = BaseDePreparacion & Pick<PrismaClient, '$transaction'>;

/** Lo único que el ejecutor necesita del calendario (RF-6.2). */
export type VeredictoDelCalendario = 'libre' | 'ocupado' | 'no-se-pudo';

/**
 * El puerto de la verificación previa.
 *
 * Es **obligatorio**, por lo mismo que el espejo: un puerto que se puede
 * olvidar es una verificación que deja de hacerse en silencio. Y es una función
 * suelta y no un objeto porque es una sola operación; quién la implementa
 * —`src/calendar/verificacion-previa.ts`— no lo sabe este archivo, que no
 * importa Google ni la base del calendario.
 *
 * Lo que vuelve es un veredicto y no una lista de eventos: qué cuenta como
 * ocupado es asunto del calendario, no del ejecutor.
 */
export type VerificarEnElCalendario = (args: {
  barberiaId: string;
  inicio: Date;
  bloques: number;
  bloqueMinutos: number;
}) => Promise<{ veredicto: VeredictoDelCalendario }>;

/** El turno agendado, con todo lo que va en la confirmación (RF-3.2, RF-3.3). */
export interface TurnoConfirmado {
  id: string;
  /** El instante UTC, que es lo que quedó en la base. */
  inicio: Date;
  fecha: Fecha;
  hora: Hora;
  servicio: ServicioPropuesto;
  direccion: string;
  /** RF-3.3: el aviso de política va en la confirmación. El texto es del compositor. */
  politica: Politica;
  nombreTercero: string | null;
}

export type SalidaConfirmarTurno =
  | {
      resultado: 'ok';
      turno: TurnoConfirmado;
      /** RF-1.2: al cliente nuevo se le pide el nombre. RF-1.3: no condiciona nada. */
      pedirNombre: boolean;
    }
  /** No hubo `preparar_turno` antes **y no tiene turno**. Es el candado de D3. */
  | { resultado: 'SIN_PROPUESTA' }
  /**
   * No hay propuesta porque ya confirmó: volvió a tocar el botón (T46).
   *
   * Lleva el turno porque el mensaje lo nombra. Es la misma forma que
   * `TURNO_ACTIVO`, y a propósito: el dato que se le muestra es el mismo.
   */
  | { resultado: 'YA_CONFIRMADO'; turno: TurnoActivo }
  /** Pasó demasiado tiempo. Trae alternativas para no dejarlo sin salida. */
  | {
      resultado: 'PROPUESTA_VENCIDA';
      servicio: ServicioPropuesto;
      horarios: HorarioOfrecido[];
    }
  /** Se lo ganaron entre el resumen y el sí (RF-3.4), con alternativas cercanas. */
  | { resultado: 'SLOT_OCUPADO'; servicio: ServicioPropuesto; horarios: HorarioOfrecido[] }
  /**
   * El horario dejó de existir en la grilla, o ya no está en la ventana.
   *
   * `alQueApuntaba` viaja para que el compositor vea la misma forma por los
   * dos caminos, y va siempre en `null`: la hora de acá no la escribió el
   * cliente —la propuso el sistema y él la aceptó—, así que no le erró a
   * nada. Lo que cambió fue la grilla abajo del turno (T52d).
   */
  | {
      resultado: 'SLOT_NO_VALIDO';
      porque: PorqueNoValido;
      servicio: ServicioPropuesto;
      horarios: HorarioOfrecido[];
      alQueApuntaba: null;
    }
  /**
   * **El tope, del lado que escribe** (RF-7, A22).
   *
   * El aviso vive en `preparar_turno`, que es donde al cliente le sirve. Este es
   * el candado, y hace falta por lo mismo que la revalidación de la grilla de
   * T37: entre el resumen y el sí puede entrar otro turno por otro camino —un
   * botón, otra conversación, el barbero cargándolo a mano— y el que decide si
   * se escribe tiene que ser el que escribe. Sin esto el tope sería un cartel.
   */
  | { resultado: 'TOPE_DE_TURNOS'; turnos: TurnoVigente[]; tope: number }
  | { resultado: 'SERVICIO_INEXISTENTE' }
  | { resultado: 'NEGOCIO_SIN_CONFIGURAR' };

export interface ContextoConfirmarTurno {
  barberiaId: string;
  clienteId: string;
  clienteNombre: string | null;
  conversacionId: string;
  /** Lo que dejó `preparar_turno`. Sin esto no se agenda (D3). */
  propuesta: PropuestaPendiente | null;
  ahora: Date;
}

export async function confirmarTurno(
  db: BaseDeConfirmacion,
  contexto: ContextoConfirmarTurno,
  puertos: PuertosDelEspejo,
  verificarEnElCalendario: VerificarEnElCalendario,
): Promise<SalidaConfirmarTurno> {
  const propuesta = contexto.propuesta;
  if (propuesta === null) {
    // Sin propuesta hay dos clientes distintos, y hasta T46 los dos leían lo
    // mismo: el que nunca pidió nada —al que corresponde ofrecerle un turno—
    // y el que **ya lo tiene** y volvió a tocar "Confirmar", porque en
    // WhatsApp el botón sigue ahí y al confirmar la propuesta se borra. A ese
    // segundo, "¿Qué turno querés que te confirme?" lo desconcierta y encima
    // lo invita a sacar otro.
    //
    // La lectura no es una consulta nueva: `turnoQueViene` ya estaba
    // exportada para que `cancelar_turno` la reusara, y cae solo en este
    // camino, que es el que no agenda nada.
    const leido = await turnoQueViene(db, {
      barberiaId: contexto.barberiaId,
      clienteId: contexto.clienteId,
      ahora: contexto.ahora,
    });

    return leido === null
      ? { resultado: 'SIN_PROPUESTA' }
      : { resultado: 'YA_CONFIRMADO', turno: leido.turno };
  }

  const lectura = await leerAgendaDelServicio(db, contexto.barberiaId, propuesta.servicioId);
  if (!lectura.leida) {
    await olvidarPropuesta(db, contexto.conversacionId);
    return { resultado: lectura.resultado };
  }

  const datos = lectura.datos;
  const local = aLocal(propuesta.inicio, datos.zona);

  // Vencer es haber pasado, no estar justo en el límite: el borde exacto
  // todavía confirma, igual que la anticipación mínima de la ventana.
  if (propuesta.expiraEn.getTime() < contexto.ahora.getTime()) {
    await olvidarPropuesta(db, contexto.conversacionId);

    return {
      resultado: 'PROPUESTA_VENCIDA',
      servicio: datos.servicio,
      horarios: await alternativasA(db, contexto, datos.servicio.id, {
        fecha_preferida: local.fecha,
        hora_preferida: local.hora,
      }),
    };
  }

  const revision = revisarInicio({
    inicio: propuesta.inicio,
    servicio: datos.agenda,
    ocupados: await bloquesDelCandidato(db, contexto.barberiaId, propuesta.inicio, datos),
    parametros: datos.parametros,
    ahora: contexto.ahora,
  });

  if (!revision.ofrecible) {
    await olvidarPropuesta(db, contexto.conversacionId);

    if (revision.motivo === 'OCUPADO') {
      return {
        resultado: 'SLOT_OCUPADO',
        servicio: datos.servicio,
        horarios: await alternativasA(db, contexto, datos.servicio.id, {
          fecha_preferida: local.fecha,
          hora_preferida: local.hora,
        }),
      };
    }

    const porque: PorqueNoValido =
      revision.motivo === 'FUERA_DE_LA_VENTANA' ? 'fuera_de_la_ventana' : 'fuera_de_la_grilla';

    return {
      resultado: 'SLOT_NO_VALIDO',
      porque,
      servicio: datos.servicio,
      horarios: await alternativasA(
        db,
        contexto,
        datos.servicio.id,
        preferenciaDeAlternativas(local, porque),
      ),
      alQueApuntaba: null,
    };
  }

  // **El tope** (RF-7, A22), acá y no más arriba por la misma regla que la
  // llamada al calendario: va después de la revalidación local, porque lo que
  // ya no se va a confirmar no necesita esta consulta.
  //
  // **Y la propuesta no se olvida**, que es lo que distingue a este "no" de los
  // otros de este ejecutor. Cuando el horario venció o se lo ganaron, guardarla
  // sería prometer algo que no está; acá el horario sigue libre y lo que falta
  // es lugar, así que si cancela uno el sí que ya dio sigue sirviendo y no tiene
  // que volver a elegir la hora.
  const suyos = await turnosFuturosDelCliente(db, contexto, datos.zona);

  if (suyos.length >= datos.maxTurnosFuturos) {
    return { resultado: 'TOPE_DE_TURNOS', turnos: suyos, tope: datos.maxTurnosFuturos };
  }

  // RF-6.2: la última pregunta antes de escribir, y la única que sale de
  // Postgres. Va **después** de la revalidación local y no antes: lo que ya no
  // se va a confirmar no paga una llamada de red en el camino del mensaje.
  const enElCalendario = await veredictoDelCalendario(verificarEnElCalendario, {
    barberiaId: contexto.barberiaId,
    inicio: propuesta.inicio,
    // Los bloques de la grilla y no la duración real del servicio: lo que se
    // pregunta es si ese horario se puede seguir vendiendo, y eso lo decide el
    // mismo recorte con el que la relectura cierra los bloques.
    bloques: datos.agenda.bloques,
    bloqueMinutos: datos.bloqueMinutos,
  });

  if (enElCalendario === 'ocupado') {
    await olvidarPropuesta(db, contexto.conversacionId);

    // Las alternativas se calculan **después** de la verificación y no antes, y
    // de eso depende que no ofrezcan el mismo horario que se acaba de negar: el
    // que verifica ya dejó esos bloques escritos como ocupación externa.
    return {
      resultado: 'SLOT_OCUPADO',
      servicio: datos.servicio,
      horarios: await alternativasA(db, contexto, datos.servicio.id, {
        fecha_preferida: local.fecha,
        hora_preferida: local.hora,
      }),
    };
  }

  // Acá se escribe. El turno es de quien escribe aunque sea para otro (RF-3.7),
  // y la duración y los bloques van por parámetro porque quien los leyó de la
  // base fue `leerAgendaDelServicio`: el dominio no vuelve a consultar nada.
  const creado = await crearTurno(db, {
    barberiaId: contexto.barberiaId,
    clienteId: contexto.clienteId,
    servicioId: datos.servicio.id,
    inicio: propuesta.inicio,
    duracionMin: datos.servicio.duracionMin,
    bloques: datos.agenda.bloques,
    bloqueMinutos: datos.bloqueMinutos,
    // El precio que el cliente acaba de leer en el resumen, de la misma lectura
    // que lo armó: el turno lo guarda y a partir de acá no depende más de que
    // el servicio siga valiendo lo mismo.
    precio: datos.servicio.precio,
    nombreTercero: propuesta.nombreTercero ?? null,
  });

  // Perdió la carrera contra otra confirmación: la transacción se deshizo y no
  // quedó nada a medias. Lo que corresponde es ofrecerle lo más cercano.
  if (!creado.ok) {
    await olvidarPropuesta(db, contexto.conversacionId);

    return {
      resultado: 'SLOT_OCUPADO',
      servicio: datos.servicio,
      horarios: await alternativasA(db, contexto, datos.servicio.id, {
        fecha_preferida: local.fecha,
        hora_preferida: local.hora,
      }),
    };
  }

  // El turno existe: la propuesta ya no es una propuesta. Si quedara, un "dale"
  // posterior intentaría confirmar lo mismo de nuevo.
  await olvidarPropuesta(db, contexto.conversacionId);

  // El espejo del calendario (RF-2.1) va por la cola y **después** de que la
  // transacción cerró: D10. Y el error se registra en vez de propagarse, porque
  // el turno **ya está agendado**: contestarle "no se pudo" a un cliente que
  // tiene su turno es el peor de los dos errores —vuelve a sacar otro—. Lo que
  // se pierde es el evento de este turno, y hoy nada lo reconcilia después.
  try {
    await puertos.encolarCreacion(creado.turno.id);
  } catch (error) {
    console.error(`[calendario] no se pudo encolar el evento del turno ${creado.turno.id}:`, error);
  }

  return {
    resultado: 'ok',
    turno: {
      id: creado.turno.id,
      inicio: creado.turno.inicio,
      fecha: local.fecha,
      hora: local.hora,
      servicio: datos.servicio,
      direccion: datos.direccion,
      politica: datos.politica,
      nombreTercero: creado.turno.nombreTercero,
    },
    pedirNombre: contexto.clienteNombre === null,
  };
}

/**
 * El veredicto, y nunca una excepción.
 *
 * RF-6.3 hasta el final: lo que no se pudo verificar no frena un turno, y un
 * bug nuestro adentro de la verificación tampoco. Es el mismo criterio que el
 * encolado del espejo (D10), con el mismo motivo —el cliente queda sin turno
 * por algo que no tiene nada que ver con su turno— y un renglón para poder
 * enterarse.
 */
async function veredictoDelCalendario(
  verificar: VerificarEnElCalendario,
  args: Parameters<VerificarEnElCalendario>[0],
): Promise<VeredictoDelCalendario> {
  try {
    return (await verificar(args)).veredicto;
  } catch (error) {
    console.error(
      `[calendario] no se pudo verificar el horario del turno que se está confirmando:`,
      error,
    );

    return 'no-se-pudo';
  }
}
