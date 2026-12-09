/**
 * La forma de lo que se le manda al cliente: el texto, y las piezas
 * interactivas cuando el mensaje las tiene.
 *
 * Viven acá y no en `compose.ts` porque son dos cosas distintas: cómo se
 * **escribe** un mensaje es del compositor, y qué **forma** tiene un mensaje de
 * WhatsApp lo fija la plataforma. T44 arma los payloads a partir de estos tipos
 * sin tener que importar el compositor, y los límites de cada campo son los de
 * `restricciones-whatsapp.md`, medidos por tests contra los datos reales.
 *
 * Desde T44 acá vive además `ResultadoDeEjecucion`, que antes estaba en
 * `orchestrator.ts`. Se mudó para que la dependencia vaya en una sola
 * dirección: el ciclo necesita saber qué forma tiene un mensaje para poder
 * mandarlo, y si además este archivo importara del ciclo quedaría un ciclo de
 * tipos. `orchestrator.ts` lo re-exporta, así que quien lo importaba de ahí
 * sigue sin cambiar una línea.
 *
 * El archivo nace en T43: T42 dejó anotado que con los botones *"los dos tipos
 * se mudan juntos a un archivo propio"*, y con una sola forma interactiva
 * hacerlo antes habría sido la carpeta que nadie pidió.
 */

import type { DatosDeLaLlamada } from './datos-de-la-salida';

/** Una fila de la lista interactiva de servicios. */
export interface FilaDeLista {
  /** `srv:<id>` — el prefijo que T45 resuelve sin pasar por Claude. */
  id: string;
  /** `Servicio.nombreCorto`: máximo 24 caracteres. */
  titulo: string;
  /** "40 min · $17.000": máximo 72. */
  descripcion: string;
}

export interface SeccionDeLista {
  /** La categoría, tal como la tiene la base. Máximo 24 caracteres. */
  titulo: string;
  filas: FilaDeLista[];
}

export interface ListaInteractiva {
  /** La etiqueta del botón que la abre, no un mensaje: máximo 20 caracteres. */
  boton: string;
  secciones: SeccionDeLista[];
}

/**
 * Un botón de respuesta rápida. Son los dos pares que sobrevivieron a D18:
 * confirmar/cambiar la propuesta, y el sí/no de la cancelación. Los horarios
 * **no** usan botones —el techo de 3 opciones de 20 caracteres convertía la
 * conversación en un formulario— y van en el texto del mensaje.
 */
export interface BotonDeRespuesta {
  /** Lo que T45 resuelve sin pasar por Claude: `confirmar`, `cambiar`. */
  id: string;
  /** Máximo 20 caracteres, y como mucho 3 botones en un mensaje. */
  titulo: string;
}

/**
 * La tarjeta de contacto del barbero, que es la pieza de la derivación
 * (RF-6.3): el cliente la recibe, la toca y le escribe a su número personal.
 *
 * Lleva el dato y no la forma: `formatted_name`, `first_name` y el `wa_id` los
 * arma T44 a partir de esto, como con la lista y los botones. El nombre sale de
 * `Barberia.nombreBarbero` y el teléfono de `Barberia.telefonoAdmin`, leídos por
 * el ejecutor: acá no se inventa ninguno.
 *
 * **Es un mensaje aparte.** Un payload `contacts` no tiene cuerpo de texto, así
 * que el mensaje que la lleva sale en dos: primero el texto que explica la
 * derivación —que incluye el número escrito, porque la tarjeta es un atajo y
 * nunca la única vía (RNF-5)— y después la tarjeta.
 */
export interface TarjetaDeContacto {
  nombre: string;
  telefono: string;
}

/**
 * Lo que viaja al canal: el texto y las piezas interactivas, y nada más.
 *
 * Sin `resultado` a propósito: el código que va a `EventoAgente` es asunto del
 * ciclo y el que manda el mensaje no tiene por qué verlo. Es lo que recibe el
 * puerto `Enviar` desde T44.
 */
export interface MensajeParaMandar {
  texto: string;
  lista?: ListaInteractiva;
  botones?: BotonDeRespuesta[];
  contacto?: TarjetaDeContacto;
}

/** Lo que devuelve un ejecutor: el código del resultado y lo que se le dice. */
export interface ResultadoDeEjecucion {
  /** `ok`, `SLOT_OCUPADO`, `AGENDA_LLENA`… Va tal cual a `EventoAgente.resultado`. */
  resultado: string;
  /** Lo que se le dice al cliente. */
  texto: string;
  /**
   * Los hechos del mensaje. **No se le mandan al cliente.**
   *
   * Nacieron para respaldar el texto ante el modelo en el mensaje siguiente
   * (T52n): viajan al historial y de ahí al `tool_result`, para que una fecha
   * compuesta por el código no le aparezca al modelo como algo que se inventó
   * él. **Desde R12 de la 007 son además con qué se escribe** el texto, y no
   * solo con qué se verifica: la regla de gobierno está invertida y vive
   * escrita en `datos-de-la-salida.ts`, que es el único lugar donde se decide
   * qué entra. `undefined` cuando no hay ningún hecho que dar, y eso tiene
   * consecuencia: un mensaje sin hechos no se redacta (RF-4.5).
   */
  datos?: DatosDeLaLlamada;
}

/**
 * Un mensaje que además va a otro número.
 *
 * Hoy es uno solo: el aviso al barbero cuando una conversación se deriva
 * (RF-6.4). Viaja acá y no en `MensajeParaMandar` porque no es parte del
 * mensaje del cliente —el que arma los payloads no tiene que verlo—, y está
 * escrito como "un mensaje a este otro número" y no como "el aviso de la
 * derivación" para que el ciclo lo pueda mandar sin saber qué es una
 * derivación: el destino sale de la misma fila que leyó el ejecutor.
 */
export interface AvisoAParte {
  telefono: string;
  mensaje: MensajeParaMandar;
}

/**
 * Lo que lee el cliente, con las formas interactivas que ese mensaje tenga.
 *
 * Es las dos cosas a la vez: lo que el ciclo registra y lo que sale por el
 * canal. Por eso extiende los dos tipos en vez de repetir sus campos, y por eso
 * se le puede pasar entero a `enviar`, que solo mira lo que le incumbe.
 *
 * `texto` siempre dice todo lo que dicen la lista y los botones: es lo que
 * RNF-5 pide que funcione igual para el cliente que escribe en vez de tocar.
 */
export interface MensajeAlCliente extends ResultadoDeEjecucion, MensajeParaMandar {
  /** Lo que, además de contestarle al cliente, hay que mandarle a otro (T47). */
  aviso?: AvisoAParte;
}
