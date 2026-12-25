import { Prisma, type PrismaClient } from '@prisma/client';
import { z } from 'zod';

/**
 * El estado de la conversación en Postgres (RF-6.2, RF-6.5, RF-6.6, RF-6.10).
 *
 * Lo que vive acá es lo que tiene que sobrevivir a un reinicio y lo que el
 * barbero podría querer mirar: si la conversación está derivada, cuántas veces
 * se repreguntó, qué se le propuso al cliente. El intercambio en sí no: eso es
 * el historial de Redis, que vence a las 48 h (D5).
 *
 * Al abrir cada ciclo pasan tres cosas juntas, y el plan las junta a propósito:
 *
 * 1. **La conversación se crea si no existía.** Un upsert, porque el
 *    `@@unique([barberiaId, clienteId])` rechazaría la segunda.
 * 2. **La derivación vencida se levanta** (RF-6.6). No alcanza con calcularlo al
 *    leer: si el campo quedara con la fecha vieja, cada ciclo la volvería a
 *    levantar y la columna mentiría para siempre.
 * 3. **Si arranca una sesión nueva, los contadores vuelven a cero** (RF-6.10).
 *    La señal viene de afuera: la da el historial de Redis, que es quien sabe si
 *    la clave existía (T24), y viaja con el job. Atar la sesión a ese
 *    vencimiento es lo que evita tener dos relojes que sincronizar.
 *
 * **`derivadaHasta` no se resetea nunca por sesión.** Tiene su propio reloj y es
 * justo el campo que alguien tocaría por descuido: si el reseteo lo borrara, un
 * cliente derivado volvería a ser atendido por el agente apenas pase medio día
 * sin escribir, que es exactamente lo que RF-6.5 prohíbe.
 *
 * Ningún límite se decide acá: cuántas repreguntas se toleran y cuántas horas
 * dura una derivación son configuración de cada barbería (RNF-3) y entran por
 * parámetro. Este módulo cuenta y guarda; quien decide es el orquestador.
 */

/** Lo único que estas funciones necesitan de Prisma. */
export type BaseConversaciones = Pick<PrismaClient, 'conversacion'>;

/**
 * De quién es la conversación. Acá sí es `clienteId` y no el teléfono: a esta
 * altura el orquestador ya resolvió o creó la fila de `Cliente`, y la tabla
 * cuelga de ella. El teléfono es la clave de lo que vive en Redis, donde
 * todavía no hay fila que apuntar.
 */
export interface ClaveEstado {
  barberiaId: string;
  clienteId: string;
}

/** El turno que se le propuso al cliente y que está esperando confirmación. */
export interface PropuestaPendiente {
  servicioId: string;
  /** Inicio en UTC. */
  inicio: Date;
  /** Hasta cuándo vale: después hay que volver a ofrecer (RF-3.6). */
  expiraEn: Date;
  /**
   * RF-3.7: para quién es el turno, cuando no es para quien escribe.
   *
   * Viaja en la propuesta porque `confirmar_turno` no tiene argumentos (D3): si
   * no quedara guardado acá, el nombre del tercero se perdería entre el resumen
   * y el sí del cliente, y el barbero vería un turno sin saber de quién es.
   */
  nombreTercero?: string | null;
}

/**
 * La mitad hecha de una mudanza: el turno que el cliente quiso cuando ya
 * tenía uno, y cuál se lo bloqueaba (T52f).
 *
 * Existe porque **el ciclo ejecuta una función por mensaje**: cancelar el
 * viejo y preparar el nuevo no entran en la misma respuesta, así que entre
 * las dos mitades hay un turno de conversación donde la intención se pierde.
 * El 2026-11-14 se perdió de verdad: se canceló el turno del martes, el del
 * viernes nunca se preparó y el cliente quedó **sin ninguno**.
 *
 * Es el mismo patrón que `propuesta` y `horariosOfrecidos`: lo que el sistema
 * sabe no se le confía a la memoria del modelo, se escribe.
 */
export interface MudanzaPendiente {
  servicioId: string;
  /** El horario nuevo que pidió, en UTC. */
  inicio: Date;
  /** RF-3.7, igual que en la propuesta. */
  nombreTercero: string | null;
  /**
   * El turno que se lo bloqueaba: el que `preparar_turno` devolvía en
   * `YA_TIENE_TURNO` antes de A18.
   *
   * **Es lo que ata las dos mitades.** El círculo se cierra solo si lo que se
   * cancela es **este** turno: sin eso, cualquier cancelación posterior le
   * ofrecería al cliente preparar algo que no pidió mover.
   */
  turnoId: string;
  /**
   * El horario que el cliente está soltando: el inicio del turno de arriba, en
   * UTC (RF-2.6, A13).
   *
   * **El id no alcanza para esto.** Cuando el cliente se arrepiente —*"uy no,
   * mejor dejame el de antes"*— ese turno ya está cancelado: lo que hay que
   * poder volver a mirar es el horario, para preguntarle a la agenda si sigue
   * libre. Guardarlo acá es lo mismo que hace el resto de la mudanza: lo que
   * el sistema sabe no se le confía a la memoria del modelo, se escribe.
   *
   * Es `null` en las mudanzas escritas antes de A13, que siguen en la columna
   * `Json`. Sin el dato no hay arrepentimiento que reconocer y el cliente lee
   * el resumen de siempre: una función de menos, no una afirmación falsa.
   */
  inicioViejo: Date | null;
  /**
   * Cuál de las dos mitades ya está hecha (A24).
   *
   * El cambio son dos: cancelar el viejo y preparar el nuevo. Hasta A24 la
   * fila no necesitaba decir en cuál estaba, porque el único que la escribía
   * —la rama del freno— lo hacía siempre con el viejo en pie y a un ciclo de
   * cancelarlo. El productor nuevo anota cuando el horario pedido lo ocupa un
   * turno **suyo** (A23), y ese turno puede no cancelarse nunca: el cliente
   * puede tomar una alternativa, no contestar, o cancelar recién mañana.
   *
   * **Lo lee el bloque del prompt**, que describe la segunda mitad con todas
   * las letras —*"el turno que tenía ya se canceló"*—. Con el viejo en pie eso
   * es falso dos veces: le haría decir que el turno no está cuando lo sigue
   * teniendo, y lo mandaría a preparar un horario que hasta que ese turno no
   * se cancele no se puede tomar.
   *
   * Lo pone en `true` el despachador cuando el mensaje dice que ese turno se
   * canceló, que es el único punto del ciclo que ve las salidas tipadas (A19).
   */
  viejoCancelado: boolean;
  /** Hasta cuándo vale, por lo mismo que la propuesta. */
  expiraEn: Date;
}

export interface EstadoConversacion {
  /** `Conversacion.id`, que es a lo que cuelga cada `EventoAgente` (T29). */
  id: string;
  /**
   * Está derivada **ahora**, ya descontada la que venció. Mientras sea `true`
   * no se le responde nada al cliente (RF-6.5).
   */
  derivada: boolean;
  derivadaHasta: Date | null;
  /** Cuántas veces se repreguntó sin converger en esta sesión (RF-6.2). */
  repreguntas: number;
  /** Ya se le ofreció un turno y no aceptó: no se insiste (RF-6.10). */
  turnoOfrecido: boolean;
  propuesta: PropuestaPendiente | null;
  /** Los últimos horarios que se le mostraron, para cotejar un atajo (D6). */
  horariosOfrecidos: Date[] | null;
  /** La mudanza a medio hacer, si hay una viva (T52f). */
  mudanza: MudanzaPendiente | null;
  /**
   * De cuál de sus turnos se viene hablando, o `null` (RF-7.4, A19, DT5).
   *
   * Es `Turno.id`, y lo escribió **el sistema** cuando armó el último mensaje
   * que nombró un turno. Por eso contesta la pregunta que cancelar con varios
   * turnos necesita —*"¿cuál?"*— sin pedirle al modelo que elija: el modelo no
   * puede nombrar un turno que el cliente no haya visto, y eso es la garantía
   * entera.
   *
   * **Puede apuntar a un turno que ya no está**, y quien lo lea tiene que
   * contar con eso: entre el mensaje que lo nombró y la respuesta del cliente,
   * el turno puede haberse cancelado desde cualquier otro lado. Lo que no puede
   * es apuntar a uno de otro cliente, porque el único que escribe acá es el
   * ciclo de esta conversación.
   */
  turnoDelQueHablamos: string | null;
}

/**
 * La mudanza viva que toca **ese** turno, o `null` (T52f, A12).
 *
 * Son tres condiciones y las tres importan: que haya una, que no esté vencida
 * —lo de anoche no autoriza lo de esta mañana, igual que la propuesta— y que
 * apunte al turno que se está mirando, que es lo que ata las dos mitades del
 * cambio.
 *
 * **Vive acá porque la leen dos lugares y una copia se desincroniza sola.** El
 * texto de `CANCELADO` la usa para decidir si ofrece el turno nuevo, y desde
 * A12 el ejecutor la usa para decidir si saca la confirmación (RF-2.1). Si una
 * de las dos se quedara atrás, el resultado sería el peor de los dos mundos:
 * cancelar sin preguntar **y** no ofrecer nada, que es exactamente el agujero
 * del 2026-11-14.
 */
export function mudanzaDelTurno(
  mudanza: MudanzaPendiente | null | undefined,
  turnoId: string,
  ahora: Date,
): MudanzaPendiente | null {
  if (mudanza === null || mudanza === undefined) return null;
  if (mudanza.turnoId !== turnoId) return null;
  if (mudanza.expiraEn.getTime() <= ahora.getTime()) return null;

  return mudanza;
}

/**
 * Si ese horario es el que el cliente acaba de soltar (RF-2.6, A13).
 *
 * Es la pregunta del arrepentido, y la contesta el sistema y no el modelo: lo
 * que la decide es `inicioViejo`, que `preparar_turno` anotó cuando el cambio
 * empezó. Con `true`, el mensaje puede nombrarlo como **el suyo**; sin eso,
 * quien pide ese horario es alguien sacando un turno cualquiera.
 *
 * **No mira el turno, que a esta altura ya no está.** Lo que mira es el
 * horario, porque es lo único que sobrevive a la cancelación. Quien la llama
 * ya sabe que el cliente no tiene turno por delante —si lo tuviera, ni
 * siquiera llegaría a esta pregunta—, y el horario que ya pasó lo frena antes
 * la ventana de reserva.
 *
 * El vencimiento se mira por lo mismo que en `mudanzaDelTurno`: lo de anoche
 * no explica lo de esta mañana.
 */
export function esElHorarioQueSolto(
  mudanza: MudanzaPendiente | null | undefined,
  inicio: Date,
  ahora: Date,
): boolean {
  if (mudanza === null || mudanza === undefined) return false;
  if (mudanza.expiraEn.getTime() <= ahora.getTime()) return false;
  if (mudanza.inicioViejo === null) return false;

  return mudanza.inicioViejo.getTime() === inicio.getTime();
}

/**
 * Lo que se borra cuando arranca una sesión nueva. Un contador que llegó a su
 * tope y no se limpia nunca deja al cliente sin poder recuperarse, una
 * propuesta de hace dos días no se puede confirmar, una mudanza de anoche le
 * ofrecería esta mañana un turno que no tiene a la vista, y el turno del que se
 * hablaba el martes no es del que habla el que escribe hoy.
 *
 * `turnoDelQueHablamos` va en `null` pelado y no en `Prisma.DbNull`: los otros
 * tres son columnas `Json`, donde Prisma distingue el `null` de JSON del de
 * SQL, y esta es una `String?`, donde esa distinción no existe.
 */
const RESETEO = {
  repreguntas: 0,
  turnoOfrecido: false,
  propuesta: Prisma.DbNull,
  horariosOfrecidos: Prisma.DbNull,
  mudanza: Prisma.DbNull,
  turnoDelQueHablamos: null,
} as const;

const esquemaPropuesta = z.object({
  servicioId: z.string().min(1),
  inicio: z.iso.datetime(),
  expiraEn: z.iso.datetime(),
  // Opcional y nullable: las propuestas guardadas antes de que esta columna
  // existiera no lo traen, y la mayoría de los turnos no son para un tercero.
  nombreTercero: z.string().nullish(),
});

const esquemaMudanza = z.object({
  servicioId: z.string().min(1),
  inicio: z.iso.datetime(),
  nombreTercero: z.string().nullish(),
  turnoId: z.string().min(1),
  // Opcional y nullable por lo mismo que `nombreTercero` en la propuesta: las
  // mudanzas guardadas antes de A13 no lo traen, y exigirlo volvería ilegible
  // un cambio a medio hacer que por lo demás está entero —que es el peor
  // resultado posible, porque ahí el cliente se queda sin ningún turno—.
  inicioViejo: z.iso.datetime().nullish(),
  // Opcional por lo mismo, y se lee como la **segunda** mitad cuando falta: las
  // mudanzas de antes de A24 se escribían con el viejo en pie y se cancelaban
  // en el ciclo siguiente, así que el estado que las describe es ése —es el
  // que el bloque del prompt les venía contando—.
  viejoCancelado: z.boolean().optional(),
  expiraEn: z.iso.datetime(),
});

const esquemaHorarios = z.array(z.iso.datetime());

/**
 * Abre la conversación para este ciclo: la crea si no existía, levanta la
 * derivación vencida y resetea los contadores si arranca una sesión.
 *
 * `ahora` entra por parámetro y no se lee el reloj acá adentro, como en todo el
 * dominio: es lo que hace que los plazos se puedan probar sin esperarlos.
 */
export async function abrirConversacion(
  db: BaseConversaciones,
  clave: ClaveEstado,
  ciclo: { sesionNueva: boolean; ahora: Date },
): Promise<EstadoConversacion> {
  const { sesionNueva, ahora } = ciclo;

  const fila = await db.conversacion.upsert({
    where: { barberiaId_clienteId: clave },
    create: { ...clave, ultimoMensajeEn: ahora },
    // `ultimoMensajeEn` se renueva con cada mensaje del cliente: es lo que abre
    // la ventana de 24 h de Meta, y la abre el cliente, no nosotros.
    update: { ultimoMensajeEn: ahora, ...(sesionNueva ? RESETEO : {}) },
  });

  // La derivación se levanta en la base y con la condición puesta en el `where`,
  // no comparando acá y escribiendo después: así no se pisa una derivación que
  // alguien acabe de poner entre la lectura y la escritura.
  let { derivadaHasta } = fila;
  if (derivadaHasta !== null && derivadaHasta.getTime() <= ahora.getTime()) {
    const { count } = await db.conversacion.updateMany({
      where: { id: fila.id, derivadaHasta: { lte: ahora } },
      data: { derivadaHasta: null },
    });
    if (count > 0) derivadaHasta = null;
  }

  return {
    id: fila.id,
    derivada: derivadaHasta !== null,
    derivadaHasta,
    repreguntas: fila.repreguntas,
    turnoOfrecido: fila.turnoOfrecido,
    propuesta: interpretarPropuesta(fila.propuesta),
    horariosOfrecidos: interpretarHorarios(fila.horariosOfrecidos),
    mudanza: interpretarMudanza(fila.mudanza),
    // Sin intérprete, al revés que los tres de arriba: una columna de texto no
    // tiene formato que pueda cambiar, así que no hay nada que pueda llegar
    // ilegible. Lo que sí puede llegar es un id de un turno que ya no está, y
    // eso no se arregla acá —hace falta la base— sino en quien lo lee.
    turnoDelQueHablamos: fila.turnoDelQueHablamos,
  };
}

/**
 * Suma una repregunta y devuelve el total, para que quien llama lo compare con
 * el `maxRepreguntas` de la barbería y derive si corresponde (RF-6.2).
 *
 * El incremento lo hace la base y no un leer-sumar-escribir: dos ciclos
 * encimados contarían uno. El lock tendría que impedir que pasen juntos, pero
 * contar mal apoyado en eso se descubre el día que el lock vence a mitad de un
 * ciclo.
 */
export async function contarRepregunta(
  db: BaseConversaciones,
  conversacionId: string,
): Promise<number> {
  const { repreguntas } = await db.conversacion.update({
    where: { id: conversacionId },
    data: { repreguntas: { increment: 1 } },
    select: { repreguntas: true },
  });

  return repreguntas;
}

/**
 * Vuelve el contador a cero porque la conversación avanzó (RF-6.2, T48): el
 * tope es de intercambios **seguidos** sin avanzar, no de intercambios por
 * sesión. Quién decide que avanzó es el orquestador, que es el único que ve qué
 * pasó en el ciclo.
 *
 * No toca nada más, y en particular no toca `derivadaHasta`: es el mismo
 * descuido que el reseteo por sesión tiene prohibido.
 */
export async function reiniciarRepreguntas(
  db: BaseConversaciones,
  conversacionId: string,
): Promise<void> {
  await db.conversacion.update({
    where: { id: conversacionId },
    data: { repreguntas: 0 },
  });
}

/** Deja dicho que ya se le ofreció un turno y no se insiste (RF-6.10). */
export async function marcarTurnoOfrecido(
  db: BaseConversaciones,
  conversacionId: string,
): Promise<void> {
  await db.conversacion.update({
    where: { id: conversacionId },
    data: { turnoOfrecido: true },
  });
}

/**
 * Deriva la conversación hasta dentro de `horasDerivacion`, y devuelve hasta
 * cuándo. Mandarle la tarjeta de contacto al cliente y el aviso al barbero es
 * de T47; acá queda el estado que hace que el agente deje de responder (RF-6.5).
 *
 * No borra nada: derivar no es empezar de nuevo, y si la derivación se levanta
 * lo que había sigue estando. El reseteo tiene su propio momento.
 */
export async function derivar(
  db: BaseConversaciones,
  conversacionId: string,
  args: { horasDerivacion: number; ahora: Date },
): Promise<Date> {
  const { horasDerivacion, ahora } = args;

  if (!Number.isFinite(horasDerivacion) || horasDerivacion <= 0) {
    // Una derivación que nace vencida no deriva nada: el cliente pide un humano
    // y el agente le sigue contestando como si no hubiera pasado nada.
    throw new Error(
      `El tiempo de derivación tiene que ser mayor que cero, y llegó ${horasDerivacion}.`,
    );
  }

  // Sumar horas a un instante no es aritmética de zona horaria —no hay día ni
  // calendario de por medio—, así que no pasa por `domain/time.ts` (D8).
  const hasta = new Date(ahora.getTime() + horasDerivacion * 60 * 60 * 1000);
  await db.conversacion.update({
    where: { id: conversacionId },
    data: { derivadaHasta: hasta },
  });

  return hasta;
}

/** Guarda el turno que está esperando confirmación, o lo borra con `null`. */
export async function guardarPropuesta(
  db: BaseConversaciones,
  conversacionId: string,
  propuesta: PropuestaPendiente | null,
): Promise<void> {
  await db.conversacion.update({
    where: { id: conversacionId },
    data: {
      propuesta:
        propuesta === null
          ? Prisma.DbNull
          : {
              servicioId: propuesta.servicioId,
              inicio: propuesta.inicio.toISOString(),
              expiraEn: propuesta.expiraEn.toISOString(),
              nombreTercero: propuesta.nombreTercero ?? null,
            },
    },
  });
}

/**
 * Guarda la mudanza a medio hacer, o la borra con `null` (T52f).
 *
 * La borra el `preparar_turno` que sale bien y **la escribe ese mismo ejecutor
 * cuando el horario pedido lo ocupa un turno del propio cliente** (A23, A24).
 *
 * Antes de A18 la escribía la rama del freno: era el instante en que el sistema
 * se enteraba de que el cliente quiso otro horario teniendo uno, y lo leía como
 * que se quería mudar. RF-7.2 le sacó el freno —pedir un turno teniendo otro
 * ahora prepara el segundo— y esa lectura dejó de ser cierta en general, así
 * que A24 la dejó donde **sigue siendo literal**: el único caso que quedó donde
 * un turno suyo es lo que se interpone entre él y el horario que pidió. Lo que
 * cambia de mitad —el viejo cancelado— lo escribe el despachador.
 */
export async function guardarMudanza(
  db: BaseConversaciones,
  conversacionId: string,
  mudanza: MudanzaPendiente | null,
): Promise<void> {
  await db.conversacion.update({
    where: { id: conversacionId },
    data: {
      mudanza:
        mudanza === null
          ? Prisma.DbNull
          : {
              servicioId: mudanza.servicioId,
              inicio: mudanza.inicio.toISOString(),
              nombreTercero: mudanza.nombreTercero,
              turnoId: mudanza.turnoId,
              inicioViejo: mudanza.inicioViejo === null ? null : mudanza.inicioViejo.toISOString(),
              viejoCancelado: mudanza.viejoCancelado,
              expiraEn: mudanza.expiraEn.toISOString(),
            },
    },
  });
}

/** Guarda los horarios que se le mostraron al cliente, o los borra con `null`. */
export async function guardarHorariosOfrecidos(
  db: BaseConversaciones,
  conversacionId: string,
  horarios: Date[] | null,
): Promise<void> {
  await db.conversacion.update({
    where: { id: conversacionId },
    data: {
      horariosOfrecidos:
        horarios === null ? Prisma.DbNull : horarios.map((horario) => horario.toISOString()),
    },
  });
}

/**
 * Deja anotado de cuál de sus turnos se le habló, o lo borra con `null`
 * (RF-7.4, A19).
 *
 * **No es un historial: es de cuál se está hablando ahora.** Cada mensaje que
 * nombra un turno pisa lo anterior, porque la pregunta que contesta tiene una
 * sola respuesta por vez — si el cliente consultó los dos y después se le avisó
 * el cargo del jueves, el que tiene a la vista es el del jueves.
 *
 * Quién la llama es el despachador, en el único punto del ciclo que ve las ocho
 * salidas tipadas: ver `turnoQueNombra` en `agent/executors/index.ts`. Quién la
 * lee es A20.
 */
export async function guardarTurnoDelQueHablamos(
  db: BaseConversaciones,
  conversacionId: string,
  turnoId: string | null,
): Promise<void> {
  await db.conversacion.update({
    where: { id: conversacionId },
    data: { turnoDelQueHablamos: turnoId },
  });
}

/**
 * Las dos columnas son `Json`: lo que hay lo escribimos nosotros, pero un
 * despliegue que cambie el formato se encuentra con lo que dejó el anterior. Lo
 * que no se puede leer se trata como que no está, que es un estado previsto
 * —volver a ofrecer— y no una excepción a mitad del ciclo. Queda registrado,
 * porque un cambio de formato se ve acá primero.
 */
function interpretarPropuesta(valor: Prisma.JsonValue): PropuestaPendiente | null {
  if (valor === null) return null;

  const leida = esquemaPropuesta.safeParse(valor);
  if (!leida.success) {
    console.warn('[state] se ignoró una propuesta pendiente que no se pudo leer');
    return null;
  }

  return {
    servicioId: leida.data.servicioId,
    inicio: new Date(leida.data.inicio),
    expiraEn: new Date(leida.data.expiraEn),
    nombreTercero: leida.data.nombreTercero ?? null,
  };
}

function interpretarMudanza(valor: Prisma.JsonValue): MudanzaPendiente | null {
  if (valor === null) return null;

  const leida = esquemaMudanza.safeParse(valor);
  if (!leida.success) {
    console.warn('[state] se ignoró una mudanza pendiente que no se pudo leer');
    return null;
  }

  const inicioViejo = leida.data.inicioViejo;

  return {
    servicioId: leida.data.servicioId,
    inicio: new Date(leida.data.inicio),
    nombreTercero: leida.data.nombreTercero ?? null,
    turnoId: leida.data.turnoId,
    inicioViejo: inicioViejo === null || inicioViejo === undefined ? null : new Date(inicioViejo),
    viejoCancelado: leida.data.viejoCancelado ?? true,
    expiraEn: new Date(leida.data.expiraEn),
  };
}

function interpretarHorarios(valor: Prisma.JsonValue): Date[] | null {
  if (valor === null) return null;

  const leidos = esquemaHorarios.safeParse(valor);
  if (!leidos.success) {
    console.warn('[state] se ignoraron los horarios ofrecidos: no se pudieron leer');
    return null;
  }

  return leidos.data.map((horario) => new Date(horario));
}
