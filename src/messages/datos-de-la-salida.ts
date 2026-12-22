import type { SalidaRegistrarNombre } from '../agent/executors/registrar-nombre';
import type {
  SalidaListarServicios,
  ServicioDelCatalogo,
} from '../agent/executors/listar-servicios';
import type {
  HorarioOfrecido,
  SalidaBuscarDisponibilidad,
} from '../agent/executors/buscar-disponibilidad';
import type { SalidaPrepararTurno, ServicioPropuesto } from '../agent/executors/preparar-turno';
import type { SalidaConfirmarTurno } from '../agent/executors/confirmar-turno';
import type { SalidaConsultarTurno } from '../agent/executors/consultar-turno';
import type { SalidaCancelarTurno } from '../agent/executors/cancelar-turno';
import type { SalidaDerivar } from '../agent/executors/derivar';
import type { Penalidad } from '../domain/policy';
import {
  diaConNumeroEnPalabras,
  diaEnPalabras,
  duracionTexto,
  enPesos,
  porcentajeTexto,
  type ElInstante,
} from './en-palabras';

/**
 * Los hechos del mensaje: con qué se escribe, y con qué se verifica después.
 *
 * **El problema que vino a resolver.** El `tool_result` que viaja al modelo era
 * el código pelado —`TURNO_ACTIVO`— y el texto con la fecha iba después como un
 * `assistant` común. Desde adentro del modelo, en el mensaje siguiente, una
 * fecha concreta aparecía en su propia boca sin ninguna fuente que la
 * respaldara. El 2026-11-19 a las 08:06 hizo lo razonable desde ahí: se
 * retractó. Le dijo al cliente que *“el «sábado a las 09:20» que te dije no lo
 * tengo verificado”* sobre un turno que estaba en Postgres y que el código
 * había compuesto bien. No es el agente inventando —eso ya está cubierto— sino
 * el modelo **desmintiendo al sistema**, que es peor: no le da al cliente un
 * dato equivocado, le dice que el sistema no es confiable.
 *
 * **La regla, y es la única que hay que tener en la cabeza para tocar este
 * archivo: los hechos tienen que alcanzar para escribir el texto.**
 *
 * **Esa regla está invertida**, y conviene saber de qué. Hasta R12 de la 007
 * decía lo contrario: *"los datos respaldan lo que el texto afirma, y no
 * agregan nada que el texto no diga"*. Era la regla correcta mientras el texto
 * salía de un molde y los hechos existían para que el modelo no lo desmintiera
 * —el caso de arriba—. RF-4.1 la da vuelta porque ahora el modelo **escribe**:
 * si los hechos solo cubren lo que el molde de hoy dice, la redacción no tiene
 * con qué decir nada más, y la spec entera se queda en un molde parafraseado.
 *
 * **Lo que la inversión cambia, en concreto.** Un campo ya no necesita que un
 * texto de hoy lo nombre: necesita que un mensaje **pueda** necesitarlo.
 * `servicio.precioEnPesos` viaja en la oferta de horarios aunque la oferta no
 * diga el precio; `primeraOfertaDeLaSesion` no se dice en ningún texto y es lo
 * que le deja saludar en el primer mensaje y no en el quinto. Al revés también
 * tiene consecuencia, y es RF-4.5: **si los hechos no alcanzan, el mensaje no se
 * redacta**. No se redacta sobre datos incompletos; se queda en el molde hasta
 * que alguien entregue el hecho que falta.
 *
 * **Lo que la inversión NO cambia, y es la mitad importante** (RF-4.3). Los
 * `id`, el `inicio` en UTC, el `expiraEn` y cualquier teléfono siguen sin
 * viajar, y la derivación entera sigue sin llevar hechos. La presión de la
 * regla nueva es para **agregar de a uno y a propósito** —nueve campos entre R9,
 * R10 y R11, cada uno con su motivo escrito al lado— y nunca para abrir la
 * puerta. El precedente está escrito en `src/agent/datos.ts` sobre el otro lado
 * del ciclo: *“el teléfono del barbero y el id del número en Meta no le sirven
 * al modelo, y uno de los dos es un dato personal que terminaría viajando en
 * cada llamada a la API”*. Lo que acota el peso ya no es que el texto sea
 * corto: es la lista blanca.
 *
 * **Por qué es una lista blanca de nombres de campo y no un `switch` de los
 * diecinueve códigos.** Las ocho salidas comparten un vocabulario chico —
 * `turno`, `propuesta`, `horarios`, `servicios`, `servicio`, `penalidad`— y
 * escribir una rama por código sería diecinueve lugares donde olvidarse de uno.
 * Pero lo que decide el diseño es el otro lado: con una lista blanca, el día
 * que un ejecutor gane un campo nuevo ese campo **no viaja** hasta que alguien
 * lo agregue acá a propósito. Con un volcado genérico, viajaría solo, **y el
 * primero que se cuele puede ser un teléfono**.
 *
 * **Y con la regla invertida ese motivo pesa más, no menos.** Es lo delicado de
 * este archivo: el mismo lugar que existe para que no viaje un dato personal
 * pasó a ser la fuente del mensaje. Las dos cosas conviven **solo** por la lista
 * blanca; sin ella, *"que alcancen para escribir el texto"* se lee como *"que
 * vaya todo"*, y lo que va de más en cada llamada a la API es un teléfono.
 * `tests/messages/datos-de-la-salida.test.ts` tiene un describe dedicado a eso
 * —*"la lista blanca sigue cerrada"*— que recorre **todas** las salidas, porque
 * un campo se cuela por la que nadie estaba mirando.
 *
 * **Dos puertas de entrada, no una** (R11). `datosDeLaSalida` proyecta la salida
 * de un ejecutor; `datosDelAtajo` arma los hechos del servicio que el cliente
 * tocó en la lista, que no pasa por `componer`. Las dos pasan por los mismos
 * renderizadores y las dos están bajo el mismo candado: si aparece una tercera,
 * va con su test al describe de la lista blanca.
 *
 * **Los valores renderizados, y por qué un precio viaja dos veces** (R9 de la
 * 007, RF-4.2 y DT-4). Al lado de cada número va la forma en que el cliente lo
 * lee: `precio` y `precioEnPesos`, `duracionMin` y `duracionTexto`, `fecha` y
 * `dia`. No es redundancia: el guardia de R16 **compara cadenas**, así que con
 * solo `17000` un *"$17.000"* correcto no coincidiría con nada y el guardia
 * sería inútil o rechazaría todo. Y salen de **las mismas funciones** que
 * escriben el texto —`en-palabras.ts`, que existe por esto— porque con dos
 * formas de escribir un precio el guardia fallaría contra una de las dos. De
 * paso es RF-4.2: el modelo recibe los hechos ya resueltos en lenguaje humano y
 * no calcula fechas.
 *
 * **Por qué `politica` no está en la lista, que es la pregunta que R12 dejó
 * contestada.** `textoPolitica` escribe *"se cobra el 50 % del servicio"* en dos
 * mensajes —la propuesta y el turno confirmado— y ningún campo de acá respalda
 * ese porcentaje: `penalidad` solo viaja en las salidas de cancelar. Con la
 * regla nueva eso es, literalmente, hechos que no alcanzan para escribir el
 * texto. No entra igual, y el motivo es que **esos dos mensajes no se redactan**:
 * la propuesta lleva los botones de confirmar/cambiar y el turno confirmado
 * afirma una escritura, así que los dos caen del lado determinista por los
 * términos 1 y 2 de la línea. Es RF-4.5 funcionando. Sumar `politica` sería
 * pagar tokens en cada llamada por un dato que ninguna redacción va a usar. Las
 * dos premisas —los botones y la escritura— tienen test propio: el día que
 * alguno de los dos mensajes pierda su forma determinista, esta decisión deja de
 * valer.
 *
 * Función pura: sin base y sin red. **Recibe el instante por parámetro** y no
 * lee ningún reloj, que es lo que le deja escribir el día en palabras sin dejar
 * de ser determinista. Las salidas ya traen `fecha` y `hora` locales, resueltas
 * por los ejecutores con `aLocal`, así que acá no se convierte nada y `luxon`
 * no tiene nada que hacer (D8).
 */

/** Una hora ofrecida, como el cliente la leyó. */
export interface HoraDeLosDatos {
  fecha: string;
  /** RF-2.3: el día en palabras, que es como el texto lo escribe. */
  dia: string;
  /**
   * El mismo día con su número (R27, D16). **Requerido y no opcional**: un
   * día que viaje sin él deja al guardia rechazando un *“el martes 24”*
   * correcto, y de los dos campos este es el que nadie se va a acordar de
   * llenar. Que el compilador lo pida es más barato que medirlo nunca.
   */
  diaConNumero: string;
  hora: string;
}

/** Un turno —o una propuesta, que el texto nombra igual— con lo que se dijo de él. */
export interface TurnoDeLosDatos extends HoraDeLosDatos {
  servicio: string;
  precio: number;
  precioEnPesos: string;
  duracionMin: number;
  duracionTexto: string;
  direccion?: string;
  /** RF-3.7: para quién es, cuando no es para el que escribe. */
  para?: string;
}

/** Un servicio del catálogo, con el precio que el texto lista. */
export interface ServicioDeLosDatos {
  nombre: string;
  precio: number;
  precioEnPesos: string;
  duracionMin: number;
  duracionTexto: string;
}

/**
 * Lo que se cobra por cancelar (RF-5.1 a RF-5.3).
 *
 * **Las dos formas renderizadas entran por D10**, y no son un adorno. Mientras
 * la línea de decisión tenía un término para el monto, un mensaje con penalidad
 * era determinista por definición y el guardia no tenía que mirarlo. Anulado
 * ese término (D9), estos mensajes siguen siendo deterministas **por sus
 * botones** —y eso alcanza hoy—, pero no va a alcanzar en la **002, RF-1.2**:
 * ahí el aviso de *"no voy a poder ir"* informa la penalidad y sale **sin
 * botones** si es el primer mensaje de la conversación. Desde ese día el
 * guardia es lo único que cuida ese dato, y compara cadenas.
 *
 * Los dos viajan **también cuando no hay cargo**, con el cero renderizado: el
 * que decide no nombrarlo es el texto. Omitirlos obligaría al guardia a
 * distinguir "no hay dato" de "el dato es cero".
 */
export interface PenalidadDeLosDatos {
  hayPenalidad: boolean;
  porcentaje: number;
  porcentajeTexto: string;
  monto: number;
  montoEnPesos: string;
}

/**
 * Las ocho salidas, enumeradas acá y no importadas de `compose.ts`.
 *
 * Es la misma unión que `SalidaDeUnEjecutor`, repetida a propósito: el
 * compositor importa **esta** función, así que tomarle el tipo a él cerraría un
 * ciclo entre los dos módulos. La copia no se puede desincronizar en silencio:
 * si mañana aparece un noveno ejecutor y se suma allá pero no acá, la llamada
 * de `componer` deja de compilar.
 */
type SalidaParaLosDatos =
  | SalidaRegistrarNombre
  | SalidaListarServicios
  | SalidaBuscarDisponibilidad
  | SalidaPrepararTurno
  | SalidaConfirmarTurno
  | SalidaConsultarTurno
  | SalidaCancelarTurno
  | SalidaDerivar;

/**
 * `type` y no `interface`, y el motivo es técnico: un alias de tipo es
 * asignable a `Record<string, unknown>` y una interfaz no, y esto tiene que
 * poder viajar como JSON suelto hasta Redis sin un `as` en el medio.
 */
export type DatosDeLaLlamada = {
  nombre?: string;
  /**
   * El servicio del que se habla, **entero** desde R11.
   *
   * Antes era solo el nombre, que era todo lo que el texto decía. Lo que lo
   * cambió es el atajo: RF-4.4 pide que el precio y la duración del servicio
   * tocado estén en los hechos, y el nombre pelado no tenía dónde ponerlos. Es
   * la forma que los dos ejemplos del plan documentan.
   */
  servicio?: ServicioDeLosDatos;
  servicios?: ServicioDeLosDatos[];
  turno?: TurnoDeLosDatos;
  /**
   * **Todos** los turnos que el cliente tiene por delante (RF-7.3).
   *
   * Convive con `turno` y no lo reemplaza, que es la pregunta obvia después de
   * DT6: no son dos respuestas a la misma pregunta. `turno` es **de cuál habla
   * este mensaje** —y es también por donde sale la propuesta, que el texto
   * nombra igual—; `turnos` es **cuáles tiene**. Un mensaje puede necesitar los
   * dos: *"te cancelo el del martes; te queda el del jueves"*.
   *
   * Es el campo donde RF-7.3 se cumple o se incumple. La segunda vuelta
   * escribe desde los hechos y el guardia de fidelidad bloquea toda cifra que
   * los hechos no nombren, así que un turno que no viaje acá es uno que el
   * modelo no puede nombrar aunque el cliente lo tenga. Por eso entra antes
   * que el ejecutor que lo va a llenar (A17).
   *
   * Viaja solo cuando hay alguno, igual que `horarios`: un `[]` no le deja al
   * texto nada que decir y esto se manda en cada llamada.
   */
  turnos?: TurnoDeLosDatos[];
  horarios?: HoraDeLosDatos[];
  penalidad?: PenalidadDeLosDatos;
  /** T52d: la hora que el cliente escribió, cuando el mensaje la nombra. */
  pedida?: string;
  /** T52d: la de la grilla que tenía al lado. */
  alternativa?: HoraDeLosDatos;
  /**
   * **El mensaje afirma algo que ya se escribió, en este ciclo.**
   *
   * El término 2 de la línea de R13: un mensaje que le dice al cliente que algo
   * quedó hecho no se redacta, porque si el modelo lo suaviza o lo enreda el
   * cliente puede creer que no pasó. Viaja **siempre que haya hechos**, y no
   * solo cuando es `true`, para que la línea no tenga que distinguir "no
   * afirma" de "nadie lo calculó".
   *
   * El criterio y sus dos bordes están en `afirmaUnaEscritura`.
   */
  escrituraConfirmada: boolean;
  /**
   * La hora que el cliente pidió está entre las que se le ofrecen (RF-3.4).
   *
   * Viaja solo cuando hay una hora pedida: es lo que le permite contestar *"sí,
   * el martes a las 16:00 lo tengo"* en vez de volver a tirar la grilla.
   */
  pedidaEstaLibre?: boolean;
  /**
   * Cambiar el turno de día u hora es **la otra salida** del aviso (002,
   * RF-1.2).
   *
   * El que escribe *"no voy a poder ir"* no pidió que le cancelen nada, y si lo
   * único que se le ofrece es cancelar, mover corre por su cuenta y le cuesta
   * el mensaje que la spec vino a ahorrarle. Viaja como hecho y no como una
   * línea del prompt por la regla invertida de R12: el modelo escribe **desde
   * los hechos**, así que una salida que los hechos no nombran es una que la
   * redacción no puede ofrecer —y este mensaje sale **sin botones**, con lo
   * cual los hechos son lo único que tiene—.
   *
   * Hoy es `true` siempre que el aviso exista, porque mientras el turno esté en
   * pie se puede mover. No es una constante disfrazada: RF-7 trae el caso del
   * cliente con varios turnos, y ahí cuál se puede mover deja de ser obvio.
   */
  sePuedeMover?: boolean;
  /**
   * Y mover **paga el mismo cargo** que cancelar.
   *
   * Es el campo que de verdad hacía falta. Que un turno se pueda mover lo
   * adivina cualquiera; que mover cueste lo mismo, no, y es justo lo que se
   * puede decir mal sin que nadie se entere: el guardia de fidelidad compara
   * **cifras**, y *"cambiarlo no te cuesta nada"* no tiene ninguna.
   *
   * Es verdad por cómo funciona mover, no por una regla de este archivo: no
   * tiene función propia, es cancelar y volver a reservar (001, RF-5.4), así
   * que pasa por la misma `cancelarTurno` y por la misma `calcularPenalidad`.
   *
   * Viaja **también cuando no hay cargo** —ahí *lo mismo* es cero—, por el
   * mismo motivo que los dos campos renderizados de `penalidad`: el que decide
   * no nombrarlo es el texto, y omitirlo obligaría a la redacción a distinguir
   * "no hay dato" de "el dato es que no cuesta".
   */
  moverCuestaLoMismo?: boolean;
  /**
   * Es la primera oferta de horarios de la sesión (RF-1.3).
   *
   * Sale de `Conversacion.horariosOfrecidos`, el mismo dato con el que T52b
   * evita cerrar cuatro ofertas seguidas con las mismas catorce palabras. Acá
   * sirve para que la redacción salude en el primer mensaje y no en el quinto.
   * Viaja solo en los mensajes que ofrecen horarios.
   */
  primeraOfertaDeLaSesion?: boolean;
  /** El último día que se puede pedir (RF-2.12). */
  ultimaFecha?: string;
  /**
   * El mismo día en palabras. Viaja porque el texto lo escribe así —el caso de
   * `FUERA_DE_VENTANA` lo pasa por `diaEnPalabras`—, y sin él el guardia
   * rechazaría un *"el sábado 28"* correcto. La tabla del plan nombra `dia`
   * como campo de una hora ofrecida; esta fecha no es una hora ofrecida y
   * necesitaba su propio nombre.
   */
  ultimaFechaDia?: string;
  /** Y con su número, por lo mismo que `diaConNumero` (R27). */
  ultimaFechaDiaConNumero?: string;
};

/**
 * El código que **no** lleva datos teniendo de sobra.
 *
 * La derivación arrastra el teléfono personal del barbero y el del cliente, y
 * ahí la regla de no mandar datos personales pesa más que la de respaldar el
 * texto. No cuesta nada resignarla: la conversación derivada deja de recibir
 * respuestas por 12 h (RF-6.5), así que no hay un mensaje siguiente al que
 * respaldar.
 */
const RESULTADO_DERIVADA = 'DERIVADA';

/**
 * El único código que ofrece las dos salidas de RF-1.2.
 *
 * **Se mira el código y no los campos**, que es la excepción a cómo trabaja el
 * resto del archivo, y el motivo es que acá el código **es** el hecho:
 * `AVISO_DE_CANCELACION` y `CANCELADO` traen exactamente los mismos dos campos
 * —`turno` y `penalidad`— y lo único que los separa es el momento, que es
 * justo lo que decide si queda algo para mover. Es el mismo criterio con el que
 * `afirmaUnaEscritura` mira `CANCELADO`.
 */
const RESULTADO_AVISO_DE_CANCELACION = 'AVISO_DE_CANCELACION';

/**
 * Lo que la proyección sabe leer. Es a propósito más suelto que
 * `SalidaDeUnEjecutor`: acá no se discrimina por código sino por qué campos
 * trajo la salida, y un campo que no esté nombrado en este tipo no se mira.
 */
interface SalidaMirable {
  resultado: string;
  nombre?: unknown;
  servicio?: unknown;
  servicios?: unknown;
  turno?: unknown;
  /** Los que el cliente tiene, cuando la salida los junta (A16). */
  turnos?: unknown;
  propuesta?: unknown;
  horarios?: unknown;
  penalidad?: unknown;
  alQueApuntaba?: unknown;
  /** La hora que el cliente nombró, que `buscar_disponibilidad` entrega (R11). */
  pedida?: unknown;
  /** Y si esa hora es la que se le está ofreciendo, ya decidido (A14). */
  pedidaLibre?: unknown;
  ultimaFecha?: unknown;
}

/**
 * Lo que la proyección necesita saber de la conversación, que es el instante
 * más una sola señal.
 *
 * Deliberadamente más chico que `ContextoDelTexto`: el compositor le pasa el
 * suyo sin tocarlo —lo satisface por estructura— y así ni este módulo ni
 * `en-palabras.ts` se enteran de que el compositor existe.
 */
export interface ContextoDeLosDatos extends ElInstante {
  /** Si en esta sesión ya se le ofrecieron horarios. */
  yaHuboOferta: boolean;
}

/**
 * **El criterio de `escrituraConfirmada`**, que es lo delicado de R11.
 *
 * `true` cuando la escritura ocurrió **en este ciclo** y el mensaje le dice al
 * cliente que algo quedó hecho. Son tres: el turno confirmado, el turno
 * cancelado y el nombre registrado.
 *
 * **No alcanza con que el dato exista en Postgres**, y acá están los dos
 * bordes que lo prueban. `TURNO_ACTIVO` nombra un turno que está escrito y es
 * `false`: consultar no escribe nada, y además ese es justamente el mensaje
 * que el modelo tiene que poder redactar —es el del 2026-11-19 que motivó la
 * spec entera—. `AVISO_DE_CANCELACION` también es `false`: todavía no se
 * canceló nada, y como la 002 lo manda **sin botones** cuando abre la
 * conversación, marcarlo acá sería condenarlo a no redactarse nunca.
 *
 * **`CANCELADO` entra siempre**, con penalidad y sin ella: el motivo es que el
 * turno dejó de existir, y eso no depende de lo que se cobre. Es el caso que
 * obliga a que la línea de R13 pregunte en vez de consultar una lista.
 *
 * La clasificación vive acá y no en los ejecutores a propósito: así el test la
 * puede probar. Si cada ejecutor declarara su propio booleano, el test
 * terminaría comparando el fixture contra sí mismo.
 */
function afirmaUnaEscritura(mirable: SalidaMirable): boolean {
  if (mirable.resultado === 'CANCELADO') return true;
  if (mirable.resultado !== 'ok') return false;

  // `ok` lo devuelven cinco ejecutores y el código solo no los distingue, así
  // que se mira qué trajo la salida, igual que el resto de este archivo:
  // `turno` solo lo lleva el de confirmar —el de preparar lleva `propuesta`, que
  // es una oferta y no una escritura— y `nombre` solo el de registrar.
  return mirable.turno !== undefined || typeof mirable.nombre === 'string';
}

export function datosDeLaSalida(
  salida: SalidaParaLosDatos,
  contexto: ContextoDeLosDatos,
): DatosDeLaLlamada | undefined {
  const instante: ElInstante = contexto;
  if (salida.resultado === RESULTADO_DERIVADA) return undefined;

  const mirable = salida as SalidaMirable;
  const datos: Omit<DatosDeLaLlamada, 'escrituraConfirmada'> = {};

  if (typeof mirable.nombre === 'string') datos.nombre = mirable.nombre;

  // El servicio del que se está hablando, por su nombre: es lo único de él que
  // el texto dice cuando no está listando precios.
  const servicio = comoServicio(mirable.servicio);
  if (servicio !== undefined) datos.servicio = delCatalogo(servicio);

  if (Array.isArray(mirable.servicios)) {
    datos.servicios = (mirable.servicios as ServicioDelCatalogo[]).map(delCatalogo);
  }

  // `turno` y `propuesta` son la misma cosa para el cliente —un día, una hora y
  // un servicio— y el texto las nombra igual, así que salen por la misma clave.
  const turno = comoTurno(mirable.turno ?? mirable.propuesta, instante);
  if (turno !== undefined) datos.turno = turno;

  // Y cuáles tiene, que es otra pregunta (RF-7.3). El orden llega hecho desde
  // el dominio —del más próximo al más lejano— y acá no se vuelve a ordenar:
  // dos lugares que ordenan son uno que algún día queda viejo.
  //
  // El que no se puede leer se saltea en vez de tirar la lista entera. Un turno
  // sin fecha o sin servicio es un bug nuestro y no un dato del cliente, y
  // entre contarle de menos y no contarle nada, de menos es lo menos malo: el
  // molde determinista sigue diciendo la verdad abajo.
  if (Array.isArray(mirable.turnos)) {
    const todos = mirable.turnos
      .map((uno) => comoTurno(uno, instante))
      .filter((uno): uno is TurnoDeLosDatos => uno !== undefined);

    if (todos.length > 0) datos.turnos = todos;
  }

  if (Array.isArray(mirable.horarios) && mirable.horarios.length > 0) {
    datos.horarios = (mirable.horarios as HorarioOfrecido[]).map((horario) =>
      laHora(horario, instante),
    );
  }

  const penalidad = mirable.penalidad as Penalidad | undefined;
  if (penalidad !== undefined && penalidad !== null) {
    datos.penalidad = {
      hayPenalidad: penalidad.hayPenalidad,
      porcentaje: penalidad.porcentaje,
      porcentajeTexto: porcentajeTexto(penalidad.porcentaje),
      monto: penalidad.monto,
      montoEnPesos: enPesos(penalidad.monto),
    };
  }

  const apuntaba = mirable.alQueApuntaba as
    { pedida: string; horario: HorarioOfrecido } | null | undefined;
  if (apuntaba !== undefined && apuntaba !== null) {
    datos.pedida = apuntaba.pedida;
    datos.alternativa = laHora(apuntaba.horario, instante);
  }

  if (typeof mirable.ultimaFecha === 'string') {
    datos.ultimaFecha = mirable.ultimaFecha;
    datos.ultimaFechaDia = diaEnPalabras(mirable.ultimaFecha, instante);
    datos.ultimaFechaDiaConNumero = diaConNumeroEnPalabras(mirable.ultimaFecha, instante);
  }

  // Un objeto vacío sería pagar tokens por nada: hay códigos cuyo texto no
  // afirma ni un dato de la base, y para esos el `tool_result` sigue siendo el
  // código pelado de siempre.
  //
  // Los tres indicadores se agregan **después** de esta pregunta y no antes, y
  // de eso depende el término 4 de la línea de R13: si `escrituraConfirmada`
  // viajara siempre, ninguna salida quedaría sin hechos y *"sin hechos no hay
  // nada que redactar"* no se cumpliría nunca.
  if (Object.keys(datos).length === 0) return undefined;

  const conIndicadores: DatosDeLaLlamada = {
    ...datos,
    escrituraConfirmada: afirmaUnaEscritura(mirable),
  };

  // Los otros dos, solo donde significan algo: un booleano que no aplica son
  // tokens que el modelo tiene que leer igual.
  //
  // La hora pedida puede venir por dos caminos: la de `alQueApuntaba`, que el
  // cuerpo ya puso (T52d), o la que `buscar_disponibilidad` entrega desde R11.
  // La primera gana porque es la del mensaje que la nombra.
  if (conIndicadores.pedida === undefined && typeof mirable.pedida === 'string') {
    conIndicadores.pedida = mirable.pedida;
  }
  if (conIndicadores.pedida !== undefined) {
    // **Cuando el ejecutor ya lo decidió, el hecho es su decisión** (A14).
    // Buscar la hora entre las ofrecidas da `true` aunque la libre sea la de
    // **otro día**, y entonces el modelo le contesta "sí, a las 14:00 lo
    // tengo" a quien preguntó por un sábado que está tapado. Quién sabe de qué
    // día hablaba es `buscar_disponibilidad`, el único que vio la fecha pedida.
    //
    // La cuenta de acá queda para el otro camino, el de `alQueApuntaba`
    // (T52d), donde la hora pedida es por definición una que no se puede.
    conIndicadores.pedidaEstaLibre =
      mirable.pedidaLibre === undefined
        ? (conIndicadores.horarios ?? []).some((hora) => hora.hora === conIndicadores.pedida)
        : mirable.pedidaLibre !== null;
  }
  if (conIndicadores.horarios !== undefined) {
    conIndicadores.primeraOfertaDeLaSesion = !contexto.yaHuboOferta;
  }

  // Las dos salidas del aviso (002, RF-1.2). Van **acá** y no en el cuerpo por
  // el término 4 de la línea: dos banderas no vuelven redactable a un mensaje
  // que no tiene un solo dato que decir.
  if (mirable.resultado === RESULTADO_AVISO_DE_CANCELACION) {
    conIndicadores.sePuedeMover = true;
    conIndicadores.moverCuestaLoMismo = true;
  }

  return conIndicadores;
}

/**
 * Los hechos del atajo de la lista (RF-4.4). **El agujero medido del Anexo 3.**
 *
 * El atajo no pasa por `componer`: `textoPedirCuando` devuelve una cadena
 * pelada, así que ese mensaje viajaba sin un solo hecho. El 2026-11-24 a las
 * 18:23:52 el cliente tocó *"Corte + barba"* y leyó *"Dale, Corte + barba.
 * ¿Qué día y a qué hora te viene bien?"*: el precio, que era el único dato que
 * importaba ahí, no estaba ni en el texto ni en los hechos. Con esto queda
 * disponible para la oración y verificable después. **El texto no cambia**:
 * cambiarlo es de la redacción.
 *
 * `null` cuando el servicio no se pudo leer —un `id` de otro inquilino, un
 * servicio desactivado, una consulta que falló— y ahí no hay hechos, que es
 * RF-4.5 literal: sin el hecho que el mensaje necesita, ese mensaje no se
 * redacta.
 */
export function datosDelAtajo(
  servicio: { nombre: string; precio: number; duracionMin: number } | null,
): DatosDeLaLlamada | undefined {
  if (servicio === null) return undefined;

  // Tocar una fila elige un servicio y no agenda nada: el mensaje pregunta el
  // día. Si entrara por el término 2 de la línea no se redactaría nunca, y el
  // precio seguiría sin decirse.
  return { servicio: delCatalogo(servicio), escrituraConfirmada: false };
}

function laHora(horario: HorarioOfrecido, instante: ElInstante): HoraDeLosDatos {
  return {
    fecha: horario.fecha,
    dia: diaEnPalabras(horario.fecha, instante),
    diaConNumero: diaConNumeroEnPalabras(horario.fecha, instante),
    hora: horario.hora,
  };
}

/**
 * Un servicio como lo leen los hechos.
 *
 * Toma la forma mínima —nombre, precio y duración— y no `ServicioDelCatalogo`,
 * porque desde R11 lo comparten tres: el servicio del catálogo, el de una
 * salida que habla de uno solo y el que el cliente tocó en el atajo. Los tres
 * traen esas tres columnas de la misma fila de `Servicio`.
 */
function delCatalogo(servicio: {
  nombre: string;
  precio: number;
  duracionMin: number;
}): ServicioDeLosDatos {
  return {
    nombre: servicio.nombre,
    precio: servicio.precio,
    precioEnPesos: enPesos(servicio.precio),
    duracionMin: servicio.duracionMin,
    duracionTexto: duracionTexto(servicio.duracionMin),
  };
}

function comoServicio(valor: unknown): ServicioPropuesto | undefined {
  if (valor === null || typeof valor !== 'object') return undefined;
  const servicio = valor as ServicioPropuesto;

  return typeof servicio.nombre === 'string' ? servicio : undefined;
}

/**
 * El turno tal como el cliente lo leyó.
 *
 * Los campos opcionales se omiten en vez de ir en `null` porque esto viaja como
 * JSON en cada llamada: `"para": null` ocupa lugar para decir que no hay nada
 * que decir, y el modelo lo tiene que leer igual.
 */
function comoTurno(valor: unknown, instante: ElInstante): TurnoDeLosDatos | undefined {
  if (valor === null || typeof valor !== 'object') return undefined;

  const crudo = valor as {
    fecha?: unknown;
    hora?: unknown;
    servicio?: unknown;
    direccion?: unknown;
    nombreTercero?: unknown;
  };
  const servicio = comoServicio(crudo.servicio);

  if (typeof crudo.fecha !== 'string' || typeof crudo.hora !== 'string') return undefined;
  if (servicio === undefined) return undefined;

  const turno: TurnoDeLosDatos = {
    fecha: crudo.fecha,
    dia: diaEnPalabras(crudo.fecha, instante),
    diaConNumero: diaConNumeroEnPalabras(crudo.fecha, instante),
    hora: crudo.hora,
    servicio: servicio.nombre,
    precio: servicio.precio,
    precioEnPesos: enPesos(servicio.precio),
    duracionMin: servicio.duracionMin,
    duracionTexto: duracionTexto(servicio.duracionMin),
  };

  if (typeof crudo.direccion === 'string') turno.direccion = crudo.direccion;
  if (typeof crudo.nombreTercero === 'string') turno.para = crudo.nombreTercero;

  return turno;
}
