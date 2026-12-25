import type {
  AvisoAParte,
  BotonDeRespuesta,
  ListaInteractiva,
  MensajeAlCliente,
  MensajeParaMandar,
  TarjetaDeContacto,
} from './mensaje';
import { datosDeLaSalida } from './datos-de-la-salida';
import { textoPolitica } from '../domain/policy';
import { aLocal, type Fecha, type Hora } from '../domain/time';
import { DIAS, diaEnPalabras, duracionTexto, enPesos, porcentajeTexto } from './en-palabras';
import type {
  HorarioOfrecido,
  SalidaBuscarDisponibilidad,
} from '../agent/executors/buscar-disponibilidad';
import type { TramoVigente } from '../domain/availability';
import type { Franja } from '../domain/franja';
import { mudanzaDelTurno, type MudanzaPendiente } from '../conversation/state';
import type { SalidaCancelarTurno } from '../agent/executors/cancelar-turno';
import type { SalidaConfirmarTurno } from '../agent/executors/confirmar-turno';
import type { SalidaConsultarTurno, TurnoActivo } from '../agent/executors/consultar-turno';
import type { SalidaDerivar } from '../agent/executors/derivar';
import type {
  SalidaListarServicios,
  ServicioDelCatalogo,
} from '../agent/executors/listar-servicios';
import type {
  AlQueApuntaba,
  SalidaPrepararTurno,
  TurnoVigente,
} from '../agent/executors/preparar-turno';
import type { SalidaRegistrarNombre } from '../agent/executors/registrar-nombre';

/**
 * De la salida tipada de un ejecutor al texto que lee el cliente.
 *
 * Es la segunda de las dos capas que pide el plan: los ejecutores devuelven un
 * resultado discriminado y **nunca texto listo para enviar**, y el texto se arma
 * acá. Esa separación es la que deja probar "¿el precio salió de la base?" sin
 * leer una cadena, y cambiar cómo se escribe un mensaje sin tocar una consulta.
 *
 * Función **pura**: no toca Postgres, ni Redis, ni la red. Todo lo que necesita
 * —los precios, la política, la dirección, los horarios— ya viene adentro de la
 * salida, leído de la base por el ejecutor. Acá no se inventa nada (principio 3).
 *
 * **Sin Markdown.** WhatsApp no lo entiende: un `**texto**` le llega al cliente
 * con los cuatro asteriscos a la vista, y lo mismo pasa con `##` y con los links
 * entre corchetes. Para resaltar, la negrita de WhatsApp es un solo asterisco de
 * cada lado, y casi nunca hace falta (RNF-4).
 *
 * Lo que todavía **no** hace: los botones de confirmar/cambiar y el sí/no de la
 * cancelación (T43). La lista de servicios ya se arma acá, pero el texto
 * siempre dice lo mismo que la lista: lo interactivo es un atajo y nunca la
 * única vía (RNF-5).
 */

/** Lo que el compositor necesita del ciclo y no viene en la salida del ejecutor. */
export interface ContextoDelTexto {
  /** El instante del ciclo, para poder decir "hoy" y "mañana". */
  ahora: Date;
  /**
   * La mudanza a medio hacer, si hay una viva (T52f).
   *
   * Viene del estado leído **antes** de este ciclo, por el mismo camino y el
   * mismo motivo que `yaHuboOferta`: el despachador la tiene en la mano y el
   * ejecutor de cancelar no conoce la conversación —su contexto es el de
   * `consultar_turno`, que no lleva `conversacionId`—. Desde A12 el ejecutor
   * la recibe también a él, por el mismo camino y para la otra mitad de la
   * misma decisión: acá define si el mensaje **ofrece** el turno nuevo y allá
   * si la confirmación se saca (RF-2.1).
   */
  mudanza?: MudanzaPendiente | null;
  /** `Barberia.zonaHoraria`: el día se cuenta en la zona del barbero, no en UTC. */
  zonaHoraria: string;
  /**
   * Si en esta sesión ya se le ofrecieron horarios alguna vez (T52b).
   *
   * Sale de `Conversacion.horariosOfrecidos`, leído **antes** de que el
   * ejecutor de este ciclo lo pise, y se resetea solo cuando arranca una
   * sesión nueva. Con esto la frase que explica que puede pedir otra cosa se
   * dice una vez y no en cada mensaje: cuatro ofertas seguidas cerrando con
   * las mismas catorce palabras es lo que hizo que la primera conversación
   * real sonara a máquina.
   */
  yaHuboOferta: boolean;
  /**
   * Lo último que escribió el cliente, que es lo que RF-6.4 pide que lea el
   * barbero en el aviso de la derivación (T47).
   *
   * Viene del ciclo porque vive en el historial de Redis, que esta capa no
   * toca y los ejecutores tampoco. Puede ser `null`: el historial saltea las
   * entradas ilegibles, así que se puede leer vacío.
   */
  ultimoMensajeDelCliente: string | null;
  /**
   * Lo último que el cliente leyó de nuestro lado, o `null` si todavía no leyó
   * nada (T52m).
   *
   * Viene del ciclo por el mismo camino y el mismo motivo que
   * `ultimoMensajeDelCliente`: vive en el historial de Redis, que esta capa no
   * toca y los ejecutores tampoco. Entran las dos formas que el cliente leyó
   * —la respuesta suelta y el texto de una llamada—, porque las dos las leyó.
   *
   * Sirve para una sola cosa: que el mismo texto no le salga dos veces
   * seguidas. Ver `sinRepetir`.
   */
  ultimoQueLeyoElCliente: string | null;
}

/** Cualquiera de las ocho salidas. El despachador no necesita saber cuál es. */
export type SalidaDeUnEjecutor =
  | SalidaRegistrarNombre
  | SalidaListarServicios
  | SalidaBuscarDisponibilidad
  | SalidaPrepararTurno
  | SalidaConfirmarTurno
  | SalidaConsultarTurno
  | SalidaCancelarTurno
  | SalidaDerivar;

/**
 * Reexportado y no definido acá: vive en `en-palabras.ts` desde R9 de la 007,
 * porque `datos-de-la-salida.ts` tiene que escribir el día con **la misma**
 * función que el texto y no podía importarla de este archivo sin cerrar un
 * ciclo. T43 y el corpus lo siguen importando de acá.
 */
export { diaEnPalabras };

/**
 * Lo que se le dice al cliente cuando los argumentos que devolvió el modelo no
 * pasan su esquema. No es la salida de ningún ejecutor —no llegó a correr
 * ninguno—, pero es texto que lee el cliente, y un mensaje suelto en otro
 * archivo es por donde esta capa se vuelve a mezclar con la de arriba.
 *
 * Se queda con el campo y nunca con el valor: un argumento puede traer el
 * nombre de una persona, y el detalle termina en un log (RNF-6).
 */
export const TEXTO_ARGUMENTOS_INVALIDOS = 'No me quedó claro eso último. ¿Me lo escribís de nuevo?';

/**
 * La frase del barbero, literal de `datos-barberia.md`: *"q dia te viene
 * bien?"*. Está sola, y no dentro del mensaje que la usa, porque la usan dos:
 * el que tocó un servicio de la lista (T45) y el que preguntó un precio
 * (RF-6.8). Escrita dos veces, un día el barbero cambia una sola.
 */
export const PREGUNTA_CUANDO = '¿Qué día y a qué hora te viene bien?';

/**
 * Cuando el cliente elige un servicio de la lista (T45).
 *
 * **Se le pregunta el día antes de ofrecerle horarios —decisión del builder,
 * 2026-11-04.** Tocar la fila dice qué quiere y no cuándo, y ofrecerle de
 * una los horarios del día más próximo es contestarle una pregunta que no
 * hizo. La frase es la del barbero, literal de `datos-barberia.md`:
 * *"q dia te viene bien?"*.
 *
 * **Este es el texto de cuando no sabemos qué fila tocó**, que desde T52o es la
 * excepción y no la regla: lo normal es `textoPedirCuando`, que lo nombra.
 */
export const TEXTO_PEDIR_CUANDO = `Dale. ${PREGUNTA_CUANDO}`;

/**
 * Lo mismo, nombrando el servicio que el cliente tocó (T52o).
 *
 * **Por qué hace falta nombrarlo.** El 2026-11-19 el cliente tocó *Corte de
 * pelo* y dos minutos después *Tintura global*, y las dos veces leyó el texto
 * de arriba, palabra por palabra: nada en la pantalla decía cuál había
 * quedado vivo. Y el agujero era de los dos lados, porque este texto se guarda
 * en el historial (`agregarDelAgente`): nombrándolo, la última palabra del
 * intercambio dice de qué servicio se está hablando, y eso lo lee el modelo en
 * el ciclo siguiente igual que el cliente en la pantalla.
 *
 * **`servicio` es el título de la fila y no un nombre que armemos acá.** Es
 * `Servicio.nombreCorto`, la columna de 24 caracteres que el barbero eligió
 * para que entre en una fila de WhatsApp (D11), y llega por el historial, que
 * ya lo guardaba (T24). Repetirle el título es repetirle **lo que vio**.
 *
 * `null` —o un título en blanco, que es lo que deja Meta cuando el `title` no
 * viene— devuelve el texto de siempre: un *"Dale, . ¿Qué día..."* sería peor
 * que no nombrar nada.
 */
export function textoPedirCuando(servicio: string | null): string {
  const nombre = servicio?.trim() ?? '';
  if (nombre === '') return TEXTO_PEDIR_CUANDO;

  return `Dale, ${nombre}. ${PREGUNTA_CUANDO}`;
}

/**
 * El renglón que encabeza un texto que se acaba de decir (T52m).
 *
 * **Va en su propio renglón y el mensaje de abajo queda literal**, que es lo
 * que hace que esta cura pueda ser general. Un prefijo dentro de la oración
 * obligaría a bajarle la mayúscula al texto que sigue y se rompe con la mitad
 * de ellos: *"Te decía que ¿cómo te anotamos?"*. Así, abajo del prefijo queda
 * el mensaje que validó el barbero, palabra por palabra.
 *
 * Y no le echa la culpa al cliente, a propósito: el que escribió de nuevo lo
 * hizo porque la respuesta todavía no le había llegado, así que *"ya te dije"*
 * o *"te lo repito"* suenan a reto y el barbero no habla así (RNF-4).
 */
export const PREFIJO_DE_LA_REPETICION = 'Te decía:';

/**
 * El atraso en palabras, como lo diría una persona: "12 minutos", "3 horas",
 * "5 días".
 *
 * Trunca hacia abajo y **no mezcla unidades** —"5 días" y no "5 días y 4
 * horas"—: el cliente no necesita la cuenta exacta, necesita entender que lo
 * que escribió es viejo. El `enTiempo` del system prompt no sirve acá porque
 * llega hasta horas, y un mensaje de cinco días saldría como "120 horas"; y
 * duplicarlo es más barato que compartirlo, porque ese es texto para el modelo
 * y este es texto para el cliente.
 */
export function atrasoEnPalabras(minutos: number): string {
  if (minutos < 60) return minutos === 1 ? '1 minuto' : `${minutos} minutos`;

  const horas = Math.floor(minutos / 60);
  if (horas < 24) return horas === 1 ? '1 hora' : `${horas} horas`;

  const dias = Math.floor(horas / 24);
  return dias === 1 ? '1 día' : `${dias} días`;
}

/**
 * Lo que se le contesta a un mensaje que Meta entregó viejo (T52c).
 *
 * Tres cosas y en este orden: que llegó recién, de cuándo es, y que **no se
 * hizo nada con él**. La tercera es la que importa: el cliente que escribió
 * *"cancelalo"* hace cinco días necesita saber que su turno sigue en pie.
 *
 * No pide perdón. El atraso es real —a diferencia del error inventado que
 * T52d sacó del prompt— pero no es nuestro, y disculparse por el camino que
 * hizo el mensaje suena a call center (RNF-4).
 *
 * Lo escribe el ciclo **sin pasar por el modelo**, que es lo que hace imposible
 * que un mensaje viejo toque la agenda: no hay decisión que validar porque no
 * hubo quien decida.
 */
export function textoMensajeAtrasado(minutosDeAtraso: number): string {
  return (
    `Me llegó recién un mensaje tuyo de hace ${atrasoEnPalabras(minutosDeAtraso)}: se quedó ` +
    'trabado en el camino. Como es de hace rato, no hice nada con él. ¿Lo seguís necesitando?'
  );
}

/** La etiqueta del botón que abre la lista de servicios. */
const BOTON_SERVICIOS = 'Ver servicios';

/**
 * El único par de botones que quedó, y el motivo de que sea uno.
 *
 * Los ids los fija la sección 6 del plan y los resuelve `shortcuts.ts` (T45).
 *
 * **El par de la cancelación se fue —decisión del builder, 2026-11-04.**
 * Existía desde T43 y en WhatsApp un botón no vence: un "Sí, cancelar" de
 * hace tres días se sigue pudiendo tocar, y ese toque cancelaría el turno de
 * hoy —otro turno, con un cargo del que nunca se le avisó—. Con
 * `confirmar` el mismo toque viejo es inofensivo: no hay propuesta y se le
 * contesta que no tiene nada para confirmar. Cancelar no perdona igual, así
 * que se confirma por texto, que es como venía funcionando antes de T43. El
 * texto del aviso termina preguntando, así que no falta nada. Los botones de
 * las dos salidas que A9 le sumó son otra cosa y son A10 de la 002: llegan con
 * el límite de que el aviso que abre la conversación sale sin ellos.
 */
const BOTONES_PROPUESTA: BotonDeRespuesta[] = [
  { id: 'confirmar', titulo: 'Confirmar' },
  { id: 'cambiar', titulo: 'Ver otros horarios' },
];

/**
 * Las dos salidas del aviso, como atajo (002, RF-1.2.1, D8).
 *
 * **Vuelven los botones de la cancelación, pero no vuelve el atajo**, y esa
 * distinción es toda la tarea. Lo que la decisión del 2026-11-04 protege —ver
 * `BOTONES_PROPUESTA`— no es que no haya un botón: es que **tocarlo no cancele
 * solo**, porque en WhatsApp un botón no vence y uno de hace tres días se sigue
 * pudiendo apretar. Estos dos ids no los resuelve `shortcuts.ts`: el toque cae
 * al modelo, que lee el título en el historial (T24) y, si el aviso ya no está
 * a la vista, vuelve a mostrar el cargo antes de cancelar nada (RF-5.2). El
 * botón le escribe la respuesta al cliente; no se la ejecuta.
 *
 * **`mover` y no `cambiar`**: `cambiar` ya significa *"ver otros horarios de
 * esta propuesta"* y pide una propuesta que acá no hay. Dos significados en un
 * id es un bug esperando a que alguien tenga las dos cosas vivas a la vez.
 *
 * Los títulos son la respuesta a la pregunta del texto, palabra por palabra, y
 * entran en los 20 caracteres de `restricciones-whatsapp.md`.
 */
const BOTONES_DEL_AVISO: BotonDeRespuesta[] = [
  { id: 'cancelar', titulo: 'Sí, cancelalo' },
  { id: 'mover', titulo: 'Cambiar el horario' },
];

/**
 * El cierre de todo mensaje que ofrece horarios (RF-2.3, RF-2.4).
 *
 * Sin esta línea el cliente queda atrapado en la tanda que se le ofreció: si
 * ninguno de los tres le sirve, no sabe que puede pedir otra cosa. Es la mitad
 * de RF-2.4 y lo que convierte la oferta en una conversación en vez de un
 * formulario de tres casilleros.
 */
const SALIDA_ABIERTA = 'Si te viene mejor otro día u otro horario, decime y me fijo.';

/**
 * El cierre de la **segunda** oferta en adelante (T52b).
 *
 * La frase larga ya se dijo y repetirla suena a plantilla, pero terminar en
 * la lista de horas deja el mensaje seco y sin pedirle nada: lo que queda es
 * una pregunta corta, que es como sigue una conversación.
 */
const CIERRE_CORTO = '¿Te sirve alguno?';

/**
 * El cierre del que llegó al borde del día (T52b).
 *
 * Acá hacen falta las dos cosas a la vez: volver a invitarlo a otro día —es lo
 * único que le queda por pedir— y no repetir la frase de arriba. La relectura
 * de la conversación del 2026-11-12 mostró por qué: con el cierre entero, la
 * oferta y el borde salían **dos mensajes seguidos terminados palabra por
 * palabra igual**, que es justo lo que esta tarea vino a sacar.
 */
const SALIDA_EN_EL_BORDE = '¿Te sirve alguno, o te busco otro día?';

/**
 * El cierre del catálogo entero (RF-6.9).
 *
 * RF-6.9 pide mostrarle la lista "y esperar a que elija uno", y un mensaje
 * que termina en el último precio no le dice que puede elegir. Es la misma
 * regla que T43 puso en la oferta de horarios: ningún mensaje cierra sin
 * salida. No es la oferta de RF-6.8 —no le ofrece un turno, le pregunta cuál
 * de los ocho—, así que no gasta la única oferta que RF-6.10 permite.
 */
const CIERRE_DEL_CATALOGO = '¿Cuál te interesa?';

/**
 * El cierre del aviso de cancelación (002, RF-1.2).
 *
 * **Las dos salidas van en la pregunta y no en una frase aparte**, porque es la
 * pregunta lo que el cliente contesta: un *"también lo podemos mover"* suelto
 * arriba y un *"¿te lo cancelo?"* abajo le pide una sola cosa de las dos.
 *
 * Y las dos se piden **por escrito**, que es el límite de la 001 (RNF-5): los
 * botones de A10 son un atajo sobre este texto, nunca la única vía.
 */
const PREGUNTA_DEL_AVISO = '¿Te lo cancelo o te busco otro horario?';

export function componer(salida: SalidaDeUnEjecutor, contexto: ContextoDelTexto): MensajeAlCliente {
  const mensaje: MensajeAlCliente = {
    resultado: salida.resultado,
    texto: sinRepetir(aTexto(salida, contexto), contexto),
  };

  // Los hechos del mensaje: con qué se escribe y con qué se verifica después
  // (T52n, y la regla invertida de R12 está en `datos-de-la-salida.ts`). Se
  // arma acá porque
  // este es el único punto del ciclo que ve la salida tipada y el texto a la
  // vez: las ocho ramas del despachador pasan por esta función, así que ningún
  // ejecutor se queda afuera por olvido. No se le manda al cliente.
  // El contexto entero cumple `ElInstante` por forma, así que no hay nada que
  // convertir: el día en palabras sale del mismo instante que el texto.
  const datos = datosDeLaSalida(salida, contexto);
  if (datos !== undefined) mensaje.datos = datos;

  // Un servicio solo no abre la lista: la pregunta ya lo eligió (RF-6.8).
  if (salida.resultado === 'ok' && 'servicios' in salida && salida.servicios.length > 1) {
    mensaje.lista = listaDeServicios(salida.servicios);
  }

  // Los botones van solo donde hay una decisión que tomar, y el texto pide lo
  // mismo por escrito, así que tocar es un atajo (RNF-5).
  if (salida.resultado === 'ok' && 'propuesta' in salida) {
    mensaje.botones = BOTONES_PROPUESTA;
  }

  // Las dos salidas del aviso (002, RF-1.2.1, D8) —salvo cuando es lo primero
  // que el cliente lee—. La excepción no es un detalle en este mensaje: el caso
  // común del aviso es el que escribe *"no voy a poder ir"* después de dos días
  // de silencio, y ahí abre la conversación.
  if (salida.resultado === 'AVISO_DE_CANCELACION' && !abreLaConversacion(contexto)) {
    mensaje.botones = BOTONES_DEL_AVISO;
  }

  // La derivación es el único caso con dos destinatarios: el cliente recibe la
  // tarjeta del barbero (RF-6.3) y el barbero recibe el aviso (RF-6.4). Los dos
  // salen de la misma salida, leída de la base por el ejecutor.
  if (salida.resultado === 'DERIVADA') {
    mensaje.contacto = tarjetaDelBarbero(salida);
    mensaje.aviso = avisoAlBarbero(salida, contexto);
  }

  return mensaje;
}

/**
 * ¿Este mensaje es lo primero que el cliente lee en la conversación?
 *
 * Es la condición del principio 1 de la constitución —*"los botones y listas
 * valen como atajo, nunca como única vía ni como primer mensaje"*— y de
 * RF-1.2.1 de la 002, que la escribe para el aviso.
 *
 * **Lo contesta `ultimoQueLeyoElCliente` y no hace falta una señal nueva.** Ese
 * campo es lo último que dijimos nosotros en el historial, y el historial **es**
 * la sesión: vence a las 48 h de inactividad y es lo mismo que decide
 * `sesionNueva` (D5b). Así que `null` quiere decir *"en esta conversación
 * todavía no leyó nada nuestro"*, que es exactamente la pregunta. Agregar un
 * `sesionNueva` acá sería un segundo reloj para la misma cosa.
 *
 * El borde raro cae del lado seguro: si el historial se leyera vacío por
 * entradas ilegibles, el mensaje sale **sin** botones.
 */
function abreLaConversacion(contexto: ContextoDelTexto): boolean {
  return contexto.ultimoQueLeyoElCliente === null;
}

/**
 * Lo mismo, dos veces seguidas, no sale igual (T52m).
 *
 * El caso del 2026-11-19: `hola` y `tengo turno?` se juntaron y arrancó un
 * ciclo; el `o no?` entró **después** de que ese ciclo ya se había llevado los
 * pendientes, así que para la bandeja era algo nuevo sin atender, abrió su
 * propia ventana y contestó de nuevo. Los dos llegaron a `SIN_TURNO` y el
 * cliente leyó dos veces exactamente el mismo texto.
 *
 * **No se arregla en la bandeja.** Un mensaje que llega después de la
 * respuesta merece respuesta (RNF-2), y agrandar la ventana no lo cierra:
 * siempre existe el instante entre que un job se lleva los pendientes y que el
 * ciclo termina. Lo que está mal no es que haya dos ciclos: es que la segunda
 * respuesta salga idéntica.
 *
 * **Se compara el texto y no el código de resultado.** Dos ciclos que llegan
 * al mismo resultado pueden componer textos distintos —otros horarios, otra
 * fecha— y esos salen tal cual: lo que el cliente sufre es el texto repetido.
 * Por lo mismo la cura está acá y no caso por caso: los textos con datos
 * adentro —dos `consultar_turno` del mismo turno— también salen idénticos
 * letra por letra.
 *
 * **Y se compara contra lo último y nada más**, que es lo que hace que no haga
 * falta nada más: el segundo ciclo manda el prefijado, que es distinto del
 * pelado, así que un tercero vuelve a mandar el pelado. Alterna, nunca manda
 * dos iguales seguidos, y un *"Te decía: Te decía: …"* no puede pasar.
 *
 * **Queda detrás de la línea, y no dentro de ella** (R15 de la 007, RF-5.3).
 * RF-5.3 pide que el prefijo quede solo del lado determinista, y lo está sin
 * que esta función pregunte nada: se calcula sobre el molde, y el molde **es**
 * el texto determinista —cuando el mensaje cae del lado del modelo, el molde es
 * el piso al que se vuelve si la segunda vuelta no contesta o el guardia la
 * rechaza (RF-2.3, RF-3.3), y ahí el que escribe es el código—.
 *
 * **Condicionarlo a `esDeterminista` sería peor, y se midió antes de decidirlo.**
 * Reabriría T52m justo en el camino de fallo: dos ciclos seguidos con la
 * redacción caída vuelven a mandar el mismo molde, y el cliente vuelve a leer
 * el mismo texto dos veces. De las treinta salidas que `linea.test.ts`
 * recorre, **las treinta** se repiten letra por letra y **trece** son del
 * lado del molde, así que esta función no es código muerto: entre ellas está
 * `SIN_TURNO`, que es el caso del 2026-11-19 que la creó.
 *
 * **Lo que hace que el prefijo no pueda aparecer en un texto que redactó el
 * modelo** es dónde vive: en `texto` y en ningún otro campo. La segunda vuelta
 * recibe **los hechos** y devuelve un borrador que reemplaza `texto` entero, así
 * que el prefijo se va con él sin que nadie tenga que acordarse de sacarlo. Hay
 * un test que lo fija sobre las treinta.
 *
 * **Lo que sí queda abierto, dicho acá porque es donde se va a buscar.** El
 * texto prefijado sí llega al modelo, pero por el **historial** y no por los
 * hechos: `agregarLlamada` guarda lo que el cliente leyó y `claude.client.ts` lo
 * manda como `assistant`, fiel a lo que leyó. O sea que el modelo puede ver un
 * *"Te decía:"* en su propia boca y copiarlo. Sanear el historial no es de esta
 * tarea —hay conversaciones de 48 h en Redis con la forma vieja—: es del prompt
 * de la segunda vuelta (R19).
 */
function sinRepetir(texto: string, contexto: ContextoDelTexto): string {
  if (contexto.ultimoQueLeyoElCliente !== texto) return texto;

  return juntar([PREFIJO_DE_LA_REPETICION, texto]);
}

/**
 * La tarjeta de contacto del barbero (RF-6.3).
 *
 * No agrega ningún dato: el nombre y el teléfono los leyó el ejecutor de la
 * fila de esa barbería, con su fallback al nombre del local ya resuelto. La
 * tarjeta **no reemplaza al texto**, que sigue diciendo el número escrito: es
 * un atajo y nunca la única vía (RNF-5, constitución).
 */
function tarjetaDelBarbero(salida: SalidaDerivar): TarjetaDeContacto {
  return { nombre: salida.nombreDelBarbero, telefono: salida.telefonoDelBarbero };
}

/**
 * El aviso al barbero, que es el otro mensaje de la derivación (RF-6.4).
 *
 * Lleva las tres cosas que el RF pide —quién es, su número y lo último que
 * escribió— más el motivo que redactó el modelo, que es lo único que le dice de
 * qué se trata antes de abrir el chat. Y cierra con las dos consecuencias
 * prácticas: hasta cuándo el agente no contesta —el plazo sale de `hasta`, que
 * el ejecutor calculó con las horas de la barbería— y que el turno, si lo
 * quiere, lo agenda él.
 *
 * El nombre puede faltar y se lo dice en vez de dejar el renglón vacío: el
 * nombre se pide después de confirmar un turno (RF-1.2), así que una derivación
 * temprana es justo el caso donde todavía no lo sabemos.
 */
function avisoAlBarbero(salida: SalidaDerivar, contexto: ContextoDelTexto): AvisoAParte {
  const { cliente, hasta, motivo } = salida;
  const cuando = aLocal(hasta, contexto.zonaHoraria);
  const ultimo = contexto.ultimoMensajeDelCliente;

  const texto = [
    'Te va a escribir un cliente: lo derivé y dejo de contestarle hasta ' +
      `${diaEnPalabras(cuando.fecha, contexto)} a las ${cuando.hora}.`,
    juntar([
      `${cliente.nombre ?? 'Todavía no sé su nombre'} · ${cliente.telefono}`,
      ultimo === null ? null : `Lo último que me escribió: "${ultimo}"`,
      `Por qué lo derivé: ${motivo}`,
    ]),
    'Si quiere turno, se lo tenés que agendar vos.',
  ].join('\n\n');

  return { telefono: salida.telefonoDelBarbero, mensaje: { texto } };
}

/**
 * El catálogo entero como un mensaje suelto: el texto con los precios y la
 * lista interactiva, que dicen lo mismo (T52l).
 *
 * Es el **segundo** mensaje del saludo, el que recibe el cliente que no dijo
 * qué quiere. No lo decide el modelo ni sale de ningún ejecutor, así que no
 * entra por `componer`: acá no hay una `SalidaDeUnEjecutor` que traducir, hay
 * ocho filas de Postgres que ya vienen leídas.
 *
 * El texto es **el mismo** que el de `listar_servicios` sin argumentos, y a
 * propósito: es el que el builder cerró el 2026-11-03 con los ocho precios en
 * el cuerpo —en una lista de WhatsApp el precio vive detrás del botón, y el
 * cliente que no toca nada no ve ninguno (RNF-5)—. Escribir otro texto para
 * decir lo mismo sería un segundo lugar donde arreglar el tono en T54.
 *
 * `ofrecerDia` en `false` porque este mensaje **no ofrece ningún turno**: le
 * muestra lo que hay y le pregunta cuál, así que no gasta la única oferta que
 * RF-6.10 permite —y menos todavía cuando el mensaje de arriba, el del modelo,
 * puede haber preguntado ya el día—.
 */
export function mensajeDelCatalogo(servicios: ServicioDelCatalogo[]): MensajeParaMandar {
  return { texto: enCatalogo(servicios, false), lista: listaDeServicios(servicios) };
}

/**
 * El catálogo como lista interactiva: una sección por categoría y una fila por
 * servicio (RF-2.2).
 *
 * Las ocho filas del piloto entran en el máximo de diez, y sus tres categorías
 * en el de diez secciones. El orden es el que trae el ejecutor, que lee
 * `Servicio.orden`: el barbero decide en qué orden se le muestran sus servicios
 * y eso no se reordena acá.
 */
export function listaDeServicios(servicios: ServicioDelCatalogo[]): ListaInteractiva {
  return {
    boton: BOTON_SERVICIOS,
    secciones: [...porCategoria(servicios)].map(([categoria, deLaCategoria]) => ({
      titulo: categoria,
      filas: deLaCategoria.map((servicio) => ({
        id: `srv:${servicio.id}`,
        // El nombre largo no entra en una fila y rebotaría el mensaje: por eso
        // existe `nombreCorto` (D11).
        titulo: servicio.nombreCorto,
        descripcion: `${duracionTexto(servicio.duracionMin)} · ${enPesos(servicio.precio)}`,
      })),
    })),
  };
}

/**
 * Los servicios agrupados por categoría, conservando el orden en que vinieron.
 * Lo usan la lista y el texto, que tienen que decir lo mismo.
 */
function porCategoria(servicios: ServicioDelCatalogo[]): Map<string, ServicioDelCatalogo[]> {
  const agrupados = new Map<string, ServicioDelCatalogo[]>();
  for (const servicio of servicios) {
    const juntados = agrupados.get(servicio.categoria) ?? [];
    juntados.push(servicio);
    agrupados.set(servicio.categoria, juntados);
  }
  return agrupados;
}

function aTexto(salida: SalidaDeUnEjecutor, contexto: ContextoDelTexto): string {
  if (salida.resultado === 'NEGOCIO_SIN_CONFIGURAR') {
    return 'Todavía no tengo los horarios cargados acá. Te paso con el barbero.';
  }

  if (salida.resultado === 'SERVICIO_INEXISTENTE') {
    return 'Ese no me figura entre los servicios. ¿Querés que te pase la lista?';
  }

  if (salida.resultado === 'NOMBRE_INVALIDO') {
    return '¿Cómo te anotamos? Con el nombre solo alcanza.';
  }

  if (salida.resultado === 'AGENDA_LLENA') {
    return `No me queda nada libre para ${salida.servicio.nombre} en los próximos días.`;
  }

  if (salida.resultado === 'FECHA_FUERA_DE_VENTANA') {
    if (salida.cuando === 'pasada') return 'Ese día ya pasó. ¿Para cuándo lo querés?';

    // El límite lo dice el sistema y no el modelo (RF-2.17, decisión del
    // 2026-11-02): el día en palabras, porque "2026-11-16" no se lee, y la
    // pregunta al final, porque sin ella el cliente no sabe qué hacer. Este
    // mensaje empieza a salir de verdad desde T46.
    return (
      `Todavía no tomo turnos para tan lejos: por ahora hasta ` +
      `${diaEnPalabras(salida.ultimaFecha, contexto)}.\n\n${SALIDA_ABIERTA}`
    );
  }

  if (salida.resultado === 'DIA_SIN_ATENCION') {
    // Las dos mitades de RF-2.10 en el mismo mensaje: el horario vigente y algo
    // adentro de él. El horario estuvo en la salida desde T36 y el texto no lo
    // usaba, así que al cliente se le decía "ese día no atiendo" sin decirle
    // cuáles sí (la deuda que anotó T43, cerrada en T43b).
    return ofreciendo(
      `Ese día no atiendo.${elHorarioVigente(salida.vigente)}\n\nLo que tengo:`,
      salida.horarios,
      contexto,
    );
  }

  if (salida.resultado === 'SLOT_NO_VALIDO') {
    // El que le erró a la grilla por poco se va con una propuesta y no con una
    // lista (T52d). Es la única de las cuatro cosas de esa conversación que
    // dejaba al cliente sin turno: escribió *"9:30"*, leyó *"ese horario no lo
    // tengo"* con los mismos tres debajo, y tuvo que insistir para que
    // apareciera la hora que tenía al lado.
    if (salida.alQueApuntaba !== null) {
      return elDeAlLado(salida.alQueApuntaba, contexto);
    }

    const aviso =
      salida.porque === 'fuera_de_la_ventana'
        ? 'Para ese momento no puedo tomarte turno.'
        : 'Ese horario no lo tengo.';

    return `${aviso} ${conLoQueHay(salida.horarios, contexto)}`;
  }

  if (salida.resultado === 'SLOT_OCUPADO') {
    // **El horario que el cliente había soltado, cuando ya no está** (RF-2.6,
    // A13). Para él no es un horario cualquiera que se le escapó: es el suyo,
    // el que dejó creyendo que se mudaba. Decirle *"justo me lo ganaron"* sin
    // nombrar eso lo deja sin entender qué pasó con su turno.
    //
    // La marca la pone el ejecutor, que es el que sabe —acá no se consulta
    // nada—. Y lo que sigue es lo de siempre: las alternativas, para que el
    // mensaje no sea un "no" a secas.
    const aviso =
      'vuelveAlViejo' in salida && salida.vuelveAlViejo === true
        ? 'Ese ya lo agarró otro cuando lo soltamos.'
        : 'Justo me lo ganaron.';

    return `${aviso} ${conLoQueHay(salida.horarios, contexto)}`;
  }

  if (salida.resultado === 'SE_PISA_CON_EL_SUYO') {
    // **El horario que ocupa un turno suyo** (RF-7, A23). Es el mismo `OCUPADO`
    // del molde de arriba, y por eso hasta acá era el mismo mensaje; lo que lo
    // parte en dos es que *"justo me lo ganaron"*, dicho sobre el propio turno
    // del cliente, es falso dos veces: no se lo ganó nadie y el que está a esa
    // hora es él.
    //
    // **Nombra cuál**, con día y hora (RF-7.3), porque es lo único con lo que
    // el cliente puede resolverlo —cancelar ése, moverlo, o pedir otra hora—.
    // Y el día y la hora son los **del turno** y no los que pidió: cuando lo
    // que se pisa es el segundo bloque, el turno empieza más tarde que lo que
    // escribió, y decirle su propia hora le contestaría otra cosa.
    const { turno } = salida;

    return (
      `Ese horario se te pisa con un turno que ya tenés: ${turno.servicio.nombre} ` +
      `${diaEnPalabras(turno.fecha, contexto)} a las ${turno.hora}. ` +
      conLoQueHay(salida.horarios, contexto)
    );
  }

  if (salida.resultado === 'SIN_PROPUESTA') {
    return '¿Qué turno querés que te confirme? Decime el día y te paso los horarios.';
  }

  if (salida.resultado === 'YA_CONFIRMADO') {
    const { turno } = salida;

    // El que volvió a tocar "Confirmar" cuando ya tenía el turno. Antes caía
    // en `SIN_PROPUESTA` y leía *"¿Qué turno querés que te confirme?"*, que a
    // alguien que acaba de agendar lo desconcierta y encima lo invita a sacar
    // otro. Los datos son los mismos que escribe `TURNO_ACTIVO`.
    // **El artículo que afirmaba de más** (RF-7.3, A21). Decía *"ya tenés **el**
    // turno confirmado"*, que con dos en pie le dice al cliente que ése es el
    // turno que tiene. No es el que tiene: es **ése**, el que acaba de
    // confirmar. `YA_CONFIRMADO` no lleva la lista —no la necesita, nombra el
    // que se confirmó—, así que lo único que había que arreglar es lo que
    // insinuaba del resto.
    return juntar([
      `Ese turno ya está confirmado: ${turno.servicio.nombre} ` +
        `${diaEnPalabras(turno.fecha, contexto)} a las ${turno.hora}.`,
      'Si lo querés cambiar o cancelar, decime.',
    ]);
  }

  if (salida.resultado === 'PROPUESTA_VENCIDA') {
    return `Ese horario ya quedó viejo. ${conLoQueHay(salida.horarios, contexto)}`;
  }

  if (salida.resultado === 'SIN_TURNO') {
    // Sirve igual para el que pregunta por su turno (RF-4.2) y para el que
    // quiere cancelar uno que no tiene: en los dos casos lo que falta es el
    // turno, y ofrecerle sacarlo es la salida.
    return 'No te encuentro ningún turno reservado. ¿Querés que te busque uno?';
  }

  if (salida.resultado === 'TURNO_YA_PASO') {
    return 'Ese turno ya empezó, así que no puedo cancelarlo por acá.';
  }

  if (salida.resultado === 'TURNO_ACTIVO') {
    const { turno, turnos } = salida;

    // **El plural del respaldo** (RF-7.3, A21). Éste es el texto que sale
    // cuando la segunda vuelta al modelo falla, así que tiene que decir la
    // verdad sin ayuda de nadie. Hasta A21 nombraba uno solo: con dos turnos,
    // el que preguntaba cuáles tenía leía uno y se iba creyendo que tenía ese.
    // A17 lo dejó escrito como un precio asumido —*"nombrar uno de los dos no
    // es mentir mientras los hechos lleven los dos"*—; esto es el pago.
    //
    // **El camino de siempre no se movió**: con un turno el texto es el de
    // antes, letra por letra. No es prolijidad —es que el 99 % de las veces hay
    // uno solo, y un molde que cambia de forma por un caso raro empeora el
    // común—. Por eso son dos ramas y no una sola con un `length === 1` adentro
    // de cada línea.
    if (turnos.length > 1) {
      return juntar([
        `Tenés ${turnos.length} turnos:`,
        ...turnos.map((cada) => `- ${unTurnoEnUnaLinea(cada, contexto)}`),
        // La dirección, una sola vez: los turnos son todos de la misma
        // barbería, así que repetirla por renglón es ruido.
        `${turnos[0]?.direccion ?? turno.direccion}.`,
      ]);
    }

    return juntar([
      `Tenés ${turno.servicio.nombre} ${diaEnPalabras(turno.fecha, contexto)} a las ${turno.hora}.`,
      `${duracionTexto(turno.servicio.duracionMin)}, ${enPesos(turno.servicio.precio)}. ${turno.direccion}.`,
      turno.nombreTercero === null ? null : `El turno es para ${turno.nombreTercero}.`,
    ]);
  }

  if (salida.resultado === 'TOPE_DE_TURNOS') {
    // **Un "no", y ninguno se va solo** (RF-7, A22). Tres cosas y en este
    // orden: por qué no —con el número, que sale de la base y no de acá—,
    // cuáles tiene con día y hora (RF-7.3), y qué puede hacer. La tercera es la
    // que lo vuelve algo que se resuelve en un mensaje en vez de una pared, y
    // es la misma regla que T46b dejó escrita para el horario que no se puede.
    //
    // **No dice "listo" ni "confirmado"**, por lo mismo que `CUAL_TURNO`: el
    // molde de un camino que no escribió nada no puede sonar a uno que sí.
    const cada = salida.turnos.map(
      (turno) =>
        `${turno.servicio.nombre} ${diaEnPalabras(turno.fecha, contexto)} a las ${turno.hora}`,
    );

    // **Y corto.** El largo de este molde crece con el tope, igual que el de
    // `TURNO_ACTIVO` desde A21, así que el preámbulo paga por tres: con el tope
    // del piloto la primera redacción medía 241 caracteres y rompía la holgura
    // de 1,5 sobre el techo que fija R20. Lo que se cortó es la vuelta del
    // encabezado, no un dato.
    return juntar([
      `Ya tenés ${salida.tope} turnos, que es el máximo: ${enumerar(cada)}.`,
      'Cancelá alguno y te busco otro.',
    ]);
  }

  if (salida.resultado === 'CUAL_TURNO') {
    // **El mensaje de un ejecutor que no escribió nada** (RF-7.4, A20). Dos
    // cosas y en este orden: cuáles son —con día y hora, que es lo que RF-7.3
    // pide y sin lo cual la pregunta no se puede contestar— y recién después
    // la pregunta.
    //
    // **No dice "listo" ni "cancelé".** El molde de un camino que no escribe no
    // puede sonar a uno que sí: el cliente que lee que ya está deja de mirar la
    // agenda, y acá sus dos turnos siguen en pie.
    const cada = salida.turnos.map(
      (turno) =>
        `${turno.servicio.nombre} ${diaEnPalabras(turno.fecha, contexto)} a las ${turno.hora}`,
    );

    return juntar([`Tenés ${cada.length} turnos: ${enumerar(cada)}.`, '¿Cuál querés cancelar?']);
  }

  if (salida.resultado === 'AVISO_DE_CANCELACION') {
    const { turno, penalidad } = salida;
    // **No se canceló nada todavía.** La pregunta va al final y el cargo antes,
    // para que no diga que sí sin haber leído cuánto sale (RF-5.2).
    //
    // **Las dos salidas en un solo mensaje son la 002, RF-1.2.** El que avisa
    // que no va a poder ir no pidió que le cancelen nada: ofrecerle solo
    // cancelar lo obliga a pedir el cambio él, que es exactamente el mensaje de
    // más que la spec vino a sacar —el recorrido medido del anexo, `22:04:23`
    // *"mejor un cambio"*—.
    //
    // **Y el cargo alcanza a las dos.** Mover no tiene función propia: es
    // cancelar y volver a reservar (RF-5.4), así que pasa por la misma
    // `cancelarTurno` y paga la misma penalidad. Decirlo no es prolijidad:
    // ofrecer el cambio como si fuera gratis es una política inventada
    // —principio 3— y el guardia de fidelidad **no la agarraría**, porque no es
    // una cifra. El monto sale una sola vez, que es lo que de verdad pasa: es
    // el mismo cargo y no dos.
    const cargo = penalidad.hayPenalidad
      ? `Cancelarlo ahora tiene un cargo de ${enPesos(penalidad.monto)}, el ` +
        `${porcentajeTexto(penalidad.porcentaje)} del servicio. Cambiarlo de horario ` +
        'también, porque el turno se libera igual.'
      : 'Estás a tiempo de cancelarlo o cambiarlo de horario sin cargo.';

    return juntar([
      `${turno.servicio.nombre}, ${diaEnPalabras(turno.fecha, contexto)} a las ${turno.hora}.`,
      cargo,
      PREGUNTA_DEL_AVISO,
    ]);
  }

  if (salida.resultado === 'CANCELADO') {
    const { turno, penalidad } = salida;

    return juntar([
      // **Y el mismo artículo acá** (RF-7.3, A21), que es donde más pesa: es
      // el único mensaje que informa un borrado, y el que lo lee deja de
      // mirar la agenda. *"Cancelé **el** turno"* con dos en pie suena a que
      // se fue el que tenía. El día y la hora, que ya estaban, dicen cuál.
      `Listo, cancelé ese turno: ${diaEnPalabras(turno.fecha, contexto)} a las ${turno.hora}.`,
      penalidad.hayPenalidad
        ? `Queda un cargo de ${enPesos(penalidad.monto)}, el ${porcentajeTexto(penalidad.porcentaje)} del servicio.`
        : null,
      // El círculo de la mudanza, cuando esta cancelación era su primera
      // mitad (T52f). Va **después** del cargo: lo que el cliente paga no se
      // tapa con una pregunta (RF-5.3).
      laMudanzaQueCierra(contexto, turno.id),
    ]);
  }

  if (salida.resultado === 'DERIVADA') {
    // El número **sigue** en el texto aunque desde T47 vaya también la tarjeta:
    // la tarjeta es un atajo y nunca la única vía (RNF-5), y es un segundo
    // mensaje que puede no salir. Es el teléfono de la base, no uno inventado.
    //
    // **El motivo no se le dice al cliente.** Es para el barbero (RF-6.4), y
    // puede traer el nombre de una persona o lo que el cliente escribió de mal
    // modo; repetírselo no ayuda a nadie.
    return (
      'Esto te lo resuelve mejor el barbero: escribile al ' +
      `${salida.telefonoDelBarbero}, de acá en más te atiende él.`
    );
  }

  if ('propuesta' in salida) {
    const { propuesta } = salida;

    // El aviso de que **no está reservado** va al final y en una línea aparte:
    // el riesgo que evita es que el cliente vea el resumen, se olvide de
    // confirmar y se presente igual.
    //
    // Acá **no se pide el nombre**: RF-1.2 lo pone al final del mensaje de
    // confirmación, con el turno ya agendado. Pedirlo en el resumen le agrega
    // un paso al que escribe por primera vez —que al principio son todos— y
    // encima se lee como si faltara el nombre del tercero cuando el turno es
    // para otro.
    return juntar([
      // **El que vuelve al horario que había soltado** (RF-2.6, A13). Va
      // primero porque es lo que el cliente fue a preguntar, y dice *"sigue
      // libre"* y no *"es tuyo"*: la línea de abajo sigue avisando que
      // **todavía no está reservado**, y las dos tienen que poder convivir.
      // Que el horario estuviera libre hace un segundo no es un turno.
      'vuelveAlViejo' in salida && salida.vuelveAlViejo === true
        ? 'Ese horario sigue libre.'
        : null,
      `${propuesta.servicio.nombre}, ${diaEnPalabras(propuesta.fecha, contexto)} ` +
        `a las ${propuesta.hora}.`,
      `${duracionTexto(propuesta.servicio.duracionMin)}, ${enPesos(propuesta.servicio.precio)}. ` +
        `${propuesta.direccion}.`,
      textoPolitica(propuesta.politica),
      propuesta.nombreTercero === null ? null : `El turno es para ${propuesta.nombreTercero}.`,
      // **Los que ya tiene** (002, RF-7.2). Va después del resumen y antes del
      // aviso de que no está reservado: lo que el cliente fue a buscar es este
      // turno, y los otros son el contexto que le falta para no enterarse de
      // que tiene dos el día que llegue el primero.
      'turnos' in salida ? losQueYaTiene(salida.turnos, contexto) : null,
      'Todavía NO te lo reservé: confirmame y queda tomado.',
    ]);
  }

  if ('turno' in salida) {
    const { turno } = salida;

    return juntar([
      `Listo, te lo tomé: ${turno.servicio.nombre}, ` +
        `${diaEnPalabras(turno.fecha, contexto)} a las ${turno.hora}.`,
      `${duracionTexto(turno.servicio.duracionMin)}, ${enPesos(turno.servicio.precio)}. ${turno.direccion}.`,
      textoPolitica(turno.politica),
      turno.nombreTercero === null ? null : `El turno es para ${turno.nombreTercero}.`,
      // El para qué adentro del pedido: es la única vez que se lo preguntamos,
      // y el que entiende para qué sirve contesta (RF-1.2).
      salida.pedirNombre ? '¿Cómo te anoto? Te queda guardado para los próximos turnos.' : null,
    ]);
  }

  if ('nombre' in salida) {
    return `Listo, te anoto como ${salida.nombre}.`;
  }

  if ('horarios' in salida) {
    // **La hora que pidió, cuando está libre** (RF-3.1, A14). Va antes que
    // todo lo demás porque es lo que el cliente preguntó: el 2026-11-20 a las
    // 22:05 dijo *"algo a las 4"*, el sistema tenía las 16:00 libres y le
    // contestó con la grilla del día para que volviera a elegirlas.
    //
    // Los otros tres avisos no pueden ser ciertos a la vez que este —el día
    // pedido tiene lugar, y una franja no es una hora pedida—, salvo el borde
    // del día, que el ejecutor ya se calla cuando pasa esto. La precedencia
    // vive igual acá, que es donde viven las otras dos.
    const laPedida = 'pedidaLibre' in salida ? salida.pedidaLibre : null;
    if (laPedida !== null && laPedida !== undefined) {
      return laQuePidio(laPedida, contexto);
    }

    // El camino feliz de RF-2.3, y el mensaje que más se ve.
    //
    // Al que pidió algo más tarde y llegó al final del día se le contesta eso
    // **antes** de ofrecerle nada (T52b): en la primera conversación real tuvo
    // que pedirlo dos veces para enterarse de que el sábado cerraba 14:40.
    const borde = 'sinNadaMasTarde' in salida && salida.sinNadaMasTarde;

    // Y al que pidió una franja que quedó vacía se le dice **eso primero**
    // (T52g): sin el aviso lee la lista creyendo que es lo que pidió, que es lo
    // que pasó el 2026-11-17 con tres horarios de la tarde contestando *“a la
    // mañana”*.
    //
    // **Le gana al borde del día** cuando los dos son ciertos, y el otro se
    // calla: la franja explica por qué los horarios no son los que pidió —que
    // es lo que le falta saber— y que no haya nada más tarde ya se deduce de
    // la lista. Dos avisos antes de ver un horario es el formulario que RNF-4
    // viene evitando desde T52b.
    const vacia = 'franjaVacia' in salida ? salida.franjaVacia : null;

    // Y al que pidió un día que quedó sin un solo horario libre se le dice
    // **eso**, que les gana a los otros dos (RF-4.3, C13b).
    //
    // Le gana a la franja por el mismo criterio con el que la franja le gana al
    // borde —el aviso que explica mejor por qué los horarios no son los que
    // pidió—: con el día entero tapado, lo que pasó no es que se haya llenado
    // la mañana. Decirle que a la mañana no queda nada invita a preguntar por
    // la tarde, que está igual.
    //
    // Y le gana al borde del día, que acá además nombraba el día equivocado:
    // `elFinalDelDia` sale del **último horario ofrecido**, y con el día pedido
    // vacío ese horario es de otro día.
    const sinLugar = 'diaSinLugar' in salida ? salida.diaSinLugar : null;

    if (sinLugar !== null) {
      return ofreciendo(elDiaSinLugar(sinLugar, contexto), salida.horarios, contexto);
    }

    if (vacia !== null) {
      return ofreciendo(laFranjaVacia(vacia, salida.horarios, contexto), salida.horarios, contexto);
    }

    return ofreciendo(
      borde ? elFinalDelDia(salida.horarios, contexto) : `Para ${salida.servicio.nombre} tengo:`,
      salida.horarios,
      contexto,
      borde,
    );
  }

  return enCatalogo(salida.servicios, salida.ofrecerDia);
}

/**
 * La pregunta que cierra una mudanza, o nada (T52f).
 *
 * **Las dos condiciones son la tarea entera.** Que el turno cancelado sea
 * **el que bloqueaba** la mudanza es lo que distingue un cambio de una
 * cancelación cualquiera: sin eso, al que cancela un turno porque no puede ir
 * se le ofrecería preparar algo que nunca pidió mover. Y el vencimiento es el
 * mismo criterio que la propuesta: una intención de anoche le ofrece un
 * horario que el cliente no tiene a la vista.
 *
 * Sin la hora no se arma la frase: preguntar *“¿te preparo el otro?”* sin decir
 * cuál es pedirle al cliente que se acuerde de lo que el sistema sí sabe.
 */
function laMudanzaQueCierra(contexto: ContextoDelTexto, turnoCancelado: string): string | null {
  // Las tres condiciones viven en `mudanzaDelTurno` y no acá desde A12: el
  // ejecutor de cancelar las lee para la misma decisión y dos copias se
  // desincronizan solas.
  const mudanza = mudanzaDelTurno(contexto.mudanza, turnoCancelado, contexto.ahora);
  if (mudanza === null) return null;

  const local = aLocal(mudanza.inicio, contexto.zonaHoraria);

  return `¿Te preparo el de ${diaEnPalabras(local.fecha, contexto)} a las ${local.hora}?`;
}

/** Las líneas que quedaron, una por renglón. Las vacías no ocupan lugar. */
function juntar(lineas: (string | null)[]): string {
  return lineas.filter((linea): linea is string => linea !== null).join('\n');
}

/**
 * Lo que queda cuando el horario pedido no se puede.
 *
 * **Sin alternativas cerca, no se promete una derivación —T46b, 2026-11-04.**
 * Este texto decía "te paso con el barbero" y **nadie derivaba**: quien lo
 * compone es `buscar_disponibilidad` o `preparar_turno`, que no tienen
 * derivación ninguna, así que el cliente leía que lo pasaban con el barbero y
 * al mensaje siguiente le contestaba el agente igual. Lo encontró la pasada
 * adversaria de T46b. Y con la política nueva tampoco correspondería: no tener
 * horarios cerca no es ninguno de los dos motivos de RF-6.1. Lo que va es
 * decirle la verdad y dejarle la salida abierta, que es lo único que le queda.
 */
/**
 * El horario de al lado, propuesto de una (RF-2.9, T52d).
 *
 * Nombra las tres cosas que el cliente necesita para decir que sí sin volver a
 * preguntar: la hora que pidió —para que vea que se le leyó bien—, el día y la
 * hora que se le propone. El día no es relleno: lo que se reserva es un
 * instante, y el fallo de T39 fue justamente un día que el cliente no había
 * pedido.
 *
 * Y termina en pregunta, que es la parte que no se puede perder: acá se
 * **propone**, el turno lo toma el cliente aceptando esa hora. Nada se agenda
 * con un horario distinto del que él aceptó.
 *
 * La lista no va. Si al lado de una propuesta concreta se le pegan los otros
 * horarios, el mensaje vuelve a ser el formulario que T52b y T52d vinieron a
 * sacar, y la propuesta compite con su propia alternativa.
 */
function elDeAlLado(apuntaba: AlQueApuntaba, contexto: ContextoDelTexto): string {
  const { pedida, horario } = apuntaba;

  // **No dice nada sobre el horario de apertura** (T52g). La frase anterior
  // empezaba con “A las 09:30 no arranco”, y eso solo es cierto cuando la hora
  // pedida cae antes de que la barbería abra: con “10:30” o “16:15” el local
  // está abierto y lo que no existe es un **inicio de turno** a esa hora, que
  // no es lo mismo. Lo que el sistema sabe de verdad es cuál es el más cercano,
  // y eso es todo lo que afirma.
  return (
    `Lo más cerca de las ${pedida} que tengo es ` +
    `${diaEnPalabras(horario.fecha, contexto)} a las ${horario.hora}. ¿Te lo tomo?`
  );
}

/**
 * La hora que el cliente pidió, que está libre (RF-3.1, A14).
 *
 * Tres cosas y nada más: que sí, cuándo es, y la pregunta. El día va aunque lo
 * haya dicho él —lo que se reserva es un instante, y el fallo de T39 fue
 * justamente un día que el cliente no había pedido—, y la hora porque es la
 * que tiene que reconocer como la suya.
 *
 * **Sin la lista al lado**, por lo mismo que `elDeAlLado` (T52d): pegarle los
 * otros horarios a una propuesta concreta devuelve el formulario que T52b y
 * T52d vinieron a sacar, y la propuesta compite con su propia alternativa. Y
 * sin el cierre que invita a pedir otra cosa: a una pregunta de sí o no se
 * contesta que no, que es la misma salida y una línea menos (RNF-4).
 */
function laQuePidio(horario: HorarioOfrecido, contexto: ContextoDelTexto): string {
  return `Sí, tengo ${diaEnPalabras(horario.fecha, contexto)} a las ${horario.hora}. ¿Te lo tomo?`;
}

function conLoQueHay(horarios: HorarioOfrecido[], contexto: ContextoDelTexto): string {
  return horarios.length === 0
    ? `Y no me queda nada cerca. ${SALIDA_ABIERTA}`
    : ofreciendo('Lo que tengo:', horarios, contexto);
}

/**
 * El horario vigente en una frase, o nada.
 *
 * Nada cuando no hay tramos: no puede pasar —un servicio sin renglones sale por
 * `NEGOCIO_SIN_CONFIGURAR` (RF-2.14)— y si pasara, media frase le dice menos al
 * cliente que ninguna.
 *
 * Lo que se nombra sale de la grilla y nada más (principio 3): un día que no
 * esté declarado no aparece acá, y las horas son los extremos que puso el
 * barbero, sin redondear.
 */
function elHorarioVigente(vigente: TramoVigente[]): string {
  if (vigente.length === 0) return '';

  const tramos = vigente.map(
    (tramo) => `los ${enDias(tramo.dias)} de ${tramo.desde} a ${tramo.hasta}`,
  );

  return ` Trabajo ${enumerar(tramos)}.`;
}

/** `[2, 3, 6]` → "martes, miércoles y sábados". */
function enDias(dias: number[]): string {
  return enumerar(dias.map((dia) => enPlural(DIAS[dia] ?? '')));
}

/** El plural de los días, que en castellano solo cambia en dos. */
function enPlural(dia: string): string {
  return dia === 'sábado' || dia === 'domingo' ? `${dia}s` : dia;
}

/**
 * Los turnos que el cliente ya tiene, para el resumen del que está pidiendo
 * (002, RF-7.2).
 *
 * **Lo dice el molde y no la redacción**, y no es una elección: el resumen
 * lleva los botones de confirmar y cambiar, así que cae del lado determinista
 * de la línea y el modelo no lo escribe. Los hechos lo llevan igual —el campo
 * `turnos` de A16— para el día que ese mensaje pierda los botones.
 *
 * `null` cuando no tiene ninguno, que es el caso común: el que saca su primer
 * turno no tiene nada que recordar.
 */
function losQueYaTiene(
  turnos: TurnoVigente[] | undefined,
  contexto: ContextoDelTexto,
): string | null {
  if (turnos === undefined || turnos.length === 0) return null;

  const cada = turnos.map(
    (turno) =>
      `${turno.servicio.nombre} ${diaEnPalabras(turno.fecha, contexto)} a las ${turno.hora}`,
  );

  return `Ya tenés turno para ${enumerar(cada)}.`;
}

/** `["a", "b", "c"]` → "a, b y c". */
function enumerar(partes: string[]): string {
  if (partes.length <= 1) return partes.join('');

  return `${partes.slice(0, -1).join(', ')} y ${partes[partes.length - 1]}`;
}

/**
 * El encabezado del que llegó al final del día: qué día y cuál es el último.
 *
 * Sale del último horario ofrecido, que es el mismo que el dominio miró para
 * decir que no queda nada después (principio 3: acá no se inventa una hora).
 *
 * El encabezado dice **de qué habla**, y eso es T52d (2). Cerraba con *"Lo que
 * me queda:"*, que un cliente lee como "esto es todo lo que tengo", y el
 * mensaje siguiente lo desmintió solo: a *"a la mañana nada?"* aparecieron las
 * 09:20, las 10:00 y las 10:40. Lo que queda más tarde no es todo lo que queda.
 */
function elFinalDelDia(horarios: HorarioOfrecido[], contexto: ContextoDelTexto): string {
  const ultimo = horarios[horarios.length - 1];
  if (ultimo === undefined) return 'Lo que tengo:';

  return (
    `No tengo nada más tarde ${diaEnPalabras(ultimo.fecha, contexto)}: lo último es a ` +
    `las ${ultimo.hora}. Lo más tarde que me queda:`
  );
}

/**
 * Lo que se le dice al que pidió un día que quedó sin un solo horario libre
 * (RF-4.3).
 *
 * Es el texto de `laFranjaVacia` sin la franja, y sin su segunda frase: ahí la
 * segunda frase dice desde cuándo hay lugar **ese día**, y acá no hay ninguno.
 * Lo que queda lo dice la lista de abajo.
 *
 * El día es el que el cliente **pidió**, no el del primer horario ofrecido: la
 * búsqueda se derrama a otros días cuando el pedido no entra, y nombrar ese
 * otro diría "para mañana no me queda nada" justo arriba de dos horarios de
 * mañana.
 */
function elDiaSinLugar(dia: Fecha, contexto: ContextoDelTexto): string {
  return `Para ${diaEnPalabras(dia, contexto)} no me queda nada.\nLo que tengo:`;
}

/**
 * Lo que se le dice al que pidió una franja en la que no quedó nada (T52g).
 *
 * Va **antes** de la lista, que es el patrón de T43b con el día cerrado: el
 * aviso primero y los horarios después. Al revés el cliente lee tres horarios
 * de la tarde creyendo que son la mañana que pidió, y el que termina
 * explicándolo —mal, y disculpándose por algo que escribió el sistema— es el
 * modelo en el mensaje siguiente.
 *
 * **La segunda frase se da vuelta según la franja.** Con la mañana vacía lo
 * que hay es más tarde, así que lo útil es decirle desde cuándo; con la tarde
 * vacía es al revés. Decirle “lo más temprano” a quien pidió la tarde no le
 * dice nada.
 */
function laFranjaVacia(
  vacia: { franja: Franja; fecha: Fecha | null },
  horarios: HorarioOfrecido[],
  contexto: ContextoDelTexto,
): string {
  const { franja } = vacia;

  // La segunda frase habla de **ese día**, así que solo sale si quedó algo ese
  // día. Medido el 2026-11-18: a las 18:42 no quedaba nada hoy y los tres
  // horarios eran de mañana, el viernes y el martes —los tres a las 16:40—;
  // *“lo más tarde que tengo es a las 16:40”* no es falso pero insinúa un
  // marco de hoy que no existe, y la lista de abajo ya lo dice mejor.
  const delDia =
    vacia.fecha === null ? horarios : horarios.filter((horario) => horario.fecha === vacia.fecha);
  const cuando = franja === 'mañana' ? delDia[0] : delDia[delDia.length - 1];

  if (cuando === undefined) {
    const dia = vacia.fecha === null ? horarios[0]?.fecha : vacia.fecha;
    if (dia === undefined) return 'Lo que tengo:';

    return `Para ${diaEnPalabras(dia, contexto)} a la ${franja} no me queda nada.\nLo que tengo:`;
  }

  // El día que **pidió**, no el del horario que se le ofrece: cuando el
  // sábado no entra, la búsqueda se derrama al martes, y nombrar ese día
  // diría *“el martes a la mañana no me queda nada”* a quien preguntó por el
  // sábado. Sin día pedido, el del horario es el único que hay.
  const dia = vacia.fecha ?? cuando.fecha;
  const borde = franja === 'mañana' ? 'Lo más temprano' : 'Lo más tarde';

  return (
    `Para ${diaEnPalabras(dia, contexto)} a la ${franja} no me queda nada.\n` +
    `${borde} que tengo es a las ${cuando.hora}:`
  );
}

/**
 * Encabezado, la oferta en renglones, y el cierre separado por un renglón en
 * blanco. Lo usan los seis mensajes que ofrecen horarios, para que no haya dos
 * que se espacien distinto: con los textos a la vista se ve enseguida, y en un
 * test no se ve nunca.
 */
function ofreciendo(
  encabezado: string,
  horarios: HorarioOfrecido[],
  contexto: ContextoDelTexto,
  enElBordeDelDia = false,
): string {
  // La frase entera va la primera vez y gana a todo lo demás: es la que le
  // enseña que puede pedir otra cosa (RF-2.4) y todavía no la leyó. Después
  // cierra corto, salvo en el borde del día, donde la invitación a otro día
  // tiene que volver —dicha distinto, no repetida—.
  const cierre = !contexto.yaHuboOferta
    ? SALIDA_ABIERTA
    : enElBordeDelDia
      ? SALIDA_EN_EL_BORDE
      : CIERRE_CORTO;

  return `${encabezado}\n${enOferta(horarios, contexto)}\n\n${cierre}`;
}

/**
 * La oferta de horarios: un renglón por día, con el día nombrado como lo diría
 * una persona (RF-2.3).
 *
 * La fecha en números no se lee, y hay registro de que desorienta **al propio
 * modelo**: en la pasada adversaria de T39 ofreció horarios de un día distinto
 * del que le habían pedido y se corrigió solo dos mensajes después. Si al
 * modelo le pasa, al cliente también.
 *
 * Un renglón por día y no todo en una frase porque una tanda puede cruzar días
 * —`repartirPorDia` completa con el siguiente cuando un día no llena el cupo— y
 * en una frase larga el día queda lejos de sus horas, que es exactamente la
 * confusión que esto viene a sacar.
 */
function enOferta(horarios: HorarioOfrecido[], contexto: ContextoDelTexto): string {
  const porDia = new Map<Fecha, Hora[]>();
  for (const horario of horarios) {
    const delDia = porDia.get(horario.fecha) ?? [];
    delDia.push(horario.hora);
    porDia.set(horario.fecha, delDia);
  }

  return [...porDia]
    .map(([fecha, horas]) => `${diaEnPalabras(fecha, contexto)} ${enHoras(horas)}`)
    .join('\n');
}

/**
 * Un turno en un renglón, para cuando hay varios (RF-7.3, A21).
 *
 * **Lleva todo lo que lleva el singular**, y eso es deliberado: con un turno el
 * cliente lee cuánto dura y cuánto sale, así que si con dos eso desaparece el
 * plural arregla una mentira creando otra. Un molde de respaldo no se puede dar
 * el lujo de resumir —es lo único que le queda al cliente cuando el modelo no
 * pudo escribir—.
 *
 * Lo único que no entra es la dirección, que sale una sola vez afuera porque es
 * la misma para todos.
 *
 * **Y el tercero va en su renglón**, no en una línea suelta al final: con un
 * solo turno *"el turno es para Juan"* no tiene ambigüedad, pero con dos no
 * dice cuál de los dos (RF-3.7).
 */
function unTurnoEnUnaLinea(turno: TurnoActivo, contexto: ContextoDelTexto): string {
  const cuando = `${turno.servicio.nombre} ${diaEnPalabras(turno.fecha, contexto)} a las ${turno.hora}`;
  const cuanto = `${duracionTexto(turno.servicio.duracionMin)}, ${enPesos(turno.servicio.precio)}`;
  const deQuien = turno.nombreTercero === null ? '' : ` Es para ${turno.nombreTercero}.`;

  return `${cuando}. ${cuanto}.${deQuien}`;
}

/** "14:00", "14:00 y 14:40", "10:00, 12:40 y 16:00": como se lee en voz alta. */
function enHoras(horas: Hora[]): string {
  if (horas.length <= 1) return horas.join('');

  const ultima = horas[horas.length - 1] as Hora;
  return `${horas.slice(0, -1).join(', ')} y ${ultima}`;
}

/**
 * El catálogo en texto, que acompaña a la lista interactiva y dice lo mismo.
 *
 * No es un provisorio: en una lista de WhatsApp el precio vive adentro de la
 * fila, detrás del botón, así que el cliente que no toca nada no ve ninguno.
 * Y ese es justamente el cliente del que nace el producto —el que hoy no entra
 * al link de Fresha—, así que los ocho precios van en el cuerpo del mensaje y
 * la lista queda como atajo (decisión del builder, 2026-11-03; RNF-5).
 */
function enCatalogo(servicios: ServicioDelCatalogo[], ofrecerDia: boolean): string {
  const uno = servicios[0];
  if (servicios.length === 1 && uno !== undefined) {
    // RF-6.8: preguntó por uno concreto, así que no se le abre el catálogo y
    // no se le vuelve a pedir que elija el servicio —ya quedó elegido por la
    // pregunta—. Y el mensaje **ofrece el día**: el que pregunta un precio
    // casi siempre pregunta para sacar turno, y cerrar acá lo obligaba a
    // arrancar de nuevo. Si corresponde ofrecerlo lo decidió el ejecutor,
    // que es el único que vio el estado (RF-6.10).
    return juntar([
      `${uno.nombre} sale ${enPesos(uno.precio)} y dura ${uno.duracionMin} minutos.`,
      ofrecerDia ? PREGUNTA_CUANDO : null,
    ]);
  }

  const bloques = [...porCategoria(servicios)].map(
    ([categoria, deLaCategoria]) =>
      `${categoria}\n` +
      deLaCategoria
        .map(
          (servicio) =>
            `- ${servicio.nombre}: ${enPesos(servicio.precio)}, ${duracionTexto(servicio.duracionMin)}`,
        )
        .join('\n'),
  );

  return ['Estos son los servicios:', ...bloques, CIERRE_DEL_CATALOGO].join('\n\n');
}
