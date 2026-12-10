import type Anthropic from '@anthropic-ai/sdk';
import type { EntradaDelHistorial } from '../conversation/historial';
import type { Redaccion } from '../conversation/orchestrator';
import { PREFIJO_DE_LA_REPETICION } from '../messages/compose';
import type { DatosDeLaLlamada } from '../messages/datos-de-la-salida';
import {
  aMensajesDeClaude,
  elPromptDeLaVuelta,
  elResultadoParaElModelo,
  ESFUERZO,
  type LeerDatosDeLaBarberia,
  type MensajesDeClaude,
} from './claude.client';

/**
 * La segunda vuelta: la llamada que **redacta** el mensaje (RF-3.1 de la 007).
 *
 * Entra el resultado de la herramienta que ya corrió, con sus hechos y el
 * historial, y sale **el borrador o `null`**. Nada más: no decide, no ejecuta,
 * no manda nada y no toca el estado de la conversación.
 *
 * **Archivo propio y no un modo de `claude.client.ts` (DT-1).** El contrato de
 * ese archivo es devolver *una decisión* —una función a ejecutar o una
 * respuesta directa— y tiene escrito que *"lo que vuelve no se confía"*.
 * Mezclar las dos cosas es exactamente lo que habilita el mutante (e) del plan:
 * un borrador que puede parecer una decisión, entrar al camino de la decisión y
 * sumar una repregunta por cada función que corre bien. Acá el tipo de salida
 * es `string | null`: de este módulo no puede salir algo que el ciclo confunda
 * con una decisión.
 *
 * **`null` no es un error, es el camino previsto** (RF-3.3). Cuando la segunda
 * vuelta no llega —timeout, 429, corte de red, rechazo del modelo, texto
 * cortado, texto vacío— el ciclo manda el molde, que ya está compuesto desde
 * antes de llamar acá. Por eso este módulo **no tira nunca**: una excepción
 * suelta rompería el ciclo en el único punto donde ya hay una respuesta
 * correcta lista para salir, y el cliente se quedaría sin nada (001, RNF-2).
 *
 * **Y no reintenta.** Los cero reintentos del SDK los pone quien arma el
 * cliente —`REINTENTOS_DE_LA_REDACCION`, R18—, y acá no hay ningún bucle que
 * los esquive: una llamada por mensaje. El argumento está en R18 y se resume
 * en que el molde ya está listo, así que reintentar es hacer esperar al cliente
 * por el tono de un mensaje que ya se podía mandar.
 *
 * **Lo que este archivo no sabe.** No sabe qué dice el molde —no lo recibe—,
 * no sabe si el mensaje cae de este lado —eso es `linea.ts`, R13— y no verifica
 * lo que el modelo escribió —eso es `fidelidad.ts`, R16—. Las tres cosas las
 * ata el ciclo en R20, en ese orden.
 */

/**
 * El techo de tokens de la respuesta, y es el chico a propósito.
 *
 * La primera vuelta tiene 16.000 porque una función cortada a la mitad no se
 * puede recuperar; acá lo que se genera es un mensaje de WhatsApp de dos o tres
 * frases. Un techo chico no es lo que mantiene el mensaje corto —eso lo pide el
 * prompt (RNF-4)—: es el freno de una generación que se va de las manos, y si
 * llega a cortar el texto, este módulo devuelve `null` y sale el molde. Esa
 * caída es gratis, que es lo que la hace un freno razonable.
 */
export const MAXIMO_DE_TOKENS_DE_LA_REDACCION = 1_000;

/** Lo que encabeza el bloque con los hechos, para que el modelo sepa qué lee. */
export const ENCABEZADO_DE_LOS_HECHOS = 'LO QUE DEVOLVIO EL SISTEMA PARA ESTE MENSAJE';

/**
 * La instrucción de la segunda vuelta: qué tiene que hacer con lo que recibe.
 *
 * **No repite el tono.** El rioplatense, las frases cortas, la pregunta de a
 * una y los asteriscos de WhatsApp ya están en el prompt base, que viaja como
 * primer bloque: repetirlos acá sería tener el tono escrito en dos lugares, y
 * el día que uno cambie el otro queda viejo. Lo que esta constante agrega es
 * **la tarea**: escribí el mensaje, con estos datos y ninguno más.
 *
 * **Por qué le explica el costo de inventar un dato.** Porque es verdad y es
 * verificable: el guardia de R16 compara las cifras del texto contra los hechos
 * y, si aparece una que no está, el borrador se descarta. Decírselo no es una
 * amenaza decorativa, es información que le conviene tener; y si igual lo
 * inventa, el que decide no es el prompt.
 *
 * **Lo que queda anotado para el juez (RF-1.6).** Todo renglón de acá es
 * prompt, así que ninguno cuenta como hecho hasta medirlo. Los dos que más vale
 * mirar cuando el juez corra: el del prefijo de la repetición —la deuda que R15
 * dejó anotada para esta tarea— y el de no nombrar los códigos ni los campos.
 */
export const INSTRUCCION_DE_LA_REDACCION =
  'ESTO ES LO QUE TENES QUE HACER AHORA\n' +
  'La herramienta ya corrió y abajo está lo que devolvió. Lo único que falta es el mensaje ' +
  'que el cliente va a leer, y lo escribís vos.\n' +
  '- Devolvé **solo ese mensaje**, listo para mandar: sin comillas, sin encabezado, sin ' +
  'contarme lo que hiciste y sin preguntarme nada a mí.\n' +
  '- **Los únicos datos que podés nombrar son los de abajo**, tal como están escritos ahí: ' +
  'las horas, el día, el precio, la duración y el porcentaje. Una cifra que no esté en esa ' +
  'lista no la sabés, aunque la hayas visto más arriba en la conversación. Y no es una ' +
  'formalidad: el sistema compara lo que escribís contra esos datos antes de mandarlo, y si ' +
  'aparece una que no está, tu mensaje se descarta y sale el texto viejo. Completar lo que ' +
  'falta no te sirve de nada.\n' +
  '- Si algo no está en esos datos, no lo pidas ni lo prometas: decile lo que sí sabés.\n' +
  '- No le preguntes nada que esos datos ya contesten.\n' +
  // El renglón de la concisión, agregado **después de medir** (R23): el juez
  // bajó dos casos de 5 a 3 con el mismo motivo —*"repite todos los datos del
  // turno que el cliente ya conoce"*—. Va en la instrucción y no en el prompt
  // compartido porque el problema es solo de esta vuelta: los moldes de la
  // primera no repiten nada, y tocar el prompt de las dos sería cambiarle el
  // comportamiento a la primera por un defecto que no tiene.
  '- No le repitas lo que ya sabe. Si del turno ya hablaron más arriba, nombralo con lo ' +
  'justo para que se entienda de cuál hablás —el día y la hora— y no vuelvas a listar el ' +
  'servicio, el precio y la duración: volver a decirle lo que acaba de leer alarga el ' +
  'mensaje y no le agrega nada. Los datos de abajo están para decirlos **cuando hacen ' +
  'falta**, no para que entren todos.\n' +
  '- No nombres los códigos, los nombres de los campos ni el JSON: eso es para vos.\n' +
  `- Si más arriba hay un mensaje tuyo que arranca con "${PREFIJO_DE_LA_REPETICION}", eso lo ` +
  'escribió el sistema para repetirle algo que había quedado sin contestar. **No lo copies** ' +
  'ni arranques así: vos escribís el mensaje de ahora.\n' +
  '- No llames a ninguna herramienta. En esta vuelta no hay ninguna y la decisión ya está ' +
  'tomada: lo que falta es cómo se lo decís.';

/**
 * Lo que la segunda vuelta necesita, y es a propósito menos de lo que el ciclo
 * tiene a mano.
 *
 * **No está el molde.** La redacción se escribe desde los hechos y no
 * reescribiendo el texto del sistema: es lo que dice RF-3.1 —*"dejar que
 * redacte el mensaje, en vez de componerlo con un molde"*— y lo que el
 * pseudocódigo del plan pasa, `redactar(mensaje.hechos, historial)`. El molde
 * sigue existiendo y sale solo, cuando esto devuelve `null`.
 *
 * **Los hechos no son opcionales**, y eso es el término 4 de la línea escrito
 * en el tipo: un mensaje sin hechos es determinista (RF-4.5), así que no puede
 * llegar hasta acá. Si alguien quisiera redactar sin datos, no compila.
 */
export interface PedidoDeRedaccion {
  /**
   * El bloque del prompt que define quién escribe: el mismo que la primera
   * vuelta, armado por quien llama.
   *
   * Entra por parámetro y no se arma acá por dos motivos. Uno: el prompt
   * necesita los servicios, los precios y la política, que están en Postgres, y
   * leerlos desde este módulo sería darle una dependencia de base a la segunda
   * vuelta. Dos: cuando R22 parta el prompt en estático y dinámico, lo que
   * cambia es **qué le pasa quien llama**, y este archivo no se toca.
   */
  promptBase: string;
  /** El código que fue a `EventoAgente.resultado`: `ok`, `SLOT_OCUPADO`… */
  resultado: string;
  /** Los hechos del `tool_result`, con su lista blanca (RF-4.3). */
  hechos: DatosDeLaLlamada;
  /** El intercambio, del más viejo al más nuevo, como lo tiene el ciclo. */
  mensajes: EntradaDelHistorial[];
}

/** El borrador, o `null` si no hubo uno que se pueda mandar. */
export type Redactor = (pedido: PedidoDeRedaccion) => Promise<string | null>;

export interface PuertosDelRedactor {
  mensajes: MensajesDeClaude;
  /** El id exacto. El mismo de la primera vuelta mientras nadie mida otro. */
  modelo: string;
}

/**
 * El redactor de verdad. El cliente del SDK entra por parámetro, igual que en
 * la primera vuelta: es lo que hace que `npm test` no pueda gastar un peso.
 *
 * **El que se le pasa acá no es el mismo cliente que el de la primera vuelta**:
 * es uno con el presupuesto de R18 —el techo corto y cero reintentos—. Quién lo
 * arma es el cableado (R20).
 */
export function crearRedactor(puertos: PuertosDelRedactor): Redactor {
  return async (pedido) => {
    let respuesta: Anthropic.Message;

    try {
      respuesta = await puertos.mensajes.create({
        model: puertos.modelo,
        max_tokens: MAXIMO_DE_TOKENS_DE_LA_REDACCION,
        // El mismo esfuerzo que la primera vuelta. No se apaga el razonamiento
        // —el motivo está en `claude.client.ts`— pero tampoco se sube: la tarea
        // es escribir dos frases con los datos en la mano, y cada nivel de más
        // son segundos que el cliente espera (RF-7.1).
        output_config: { effort: ESFUERZO },
        system: bloquesDelSistema(pedido),
        // El historial, convertido con la misma función que la primera vuelta:
        // las dos vueltas tienen que ver la misma conversación. Los hechos de
        // **este** ciclo no están ahí —el ciclo los anota después de mandar— y
        // por eso viajan en el system.
        messages: aMensajesDeClaude(pedido.mensajes),
        // Sin `tools` y sin `tool_choice`: en esta vuelta no hay nada que
        // decidir, y sin herramientas declaradas el modelo no puede pedir una.
      });
    } catch (error) {
      // Todo lo que falle termina igual: sale el molde (RF-3.3). Se avisa y no
      // se tira, ni se reintenta. Sin el mensaje del error no habría con qué
      // diagnosticar una segunda vuelta que nunca llega; sin los datos del
      // cliente, porque esto va al log.
      console.warn(
        `[redactor] la segunda vuelta no llegó (${pedido.resultado}): ` +
          `${error instanceof Error ? error.message : String(error)}. Sale el molde.`,
      );
      return null;
    }

    return elBorrador(respuesta);
  };
}

/**
 * Los tres bloques del `system`, y el orden es lo que importa.
 *
 * Primero lo que no cambia —el prompt base y esta instrucción—, último lo que
 * cambia en cada llamada: los hechos. Es el orden que le deja a R22 y a R25
 * marcar el prefijo como cacheable sin mover nada (RNF-4), y hoy ya hace que
 * los hechos no queden en el medio de dos bloques estáticos.
 *
 * **Los hechos van en el `system` y no como un mensaje más**, y el motivo es
 * de dónde viene cada cosa. La API junta dos turnos seguidos del mismo rol en
 * uno, así que un mensaje nuestro agregado al final quedaría pegado al del
 * cliente: lo que el cliente escribió y lo que el sistema devolvió terminarían
 * en el mismo turno, indistinguibles. En el `system` el borde queda claro: eso
 * lo escribimos nosotros, y nada de lo que el cliente mande puede aparecer ahí.
 */
function bloquesDelSistema(pedido: PedidoDeRedaccion): Anthropic.TextBlockParam[] {
  return [
    { type: 'text', text: pedido.promptBase },
    { type: 'text', text: INSTRUCCION_DE_LA_REDACCION },
    {
      type: 'text',
      // La **misma** función con la que el historial arma el `tool_result` de
      // la primera vuelta. Así los hechos que ve el redactor son, por
      // construcción, los que ya viajaban: ni uno más, ni uno menos, ni con
      // otra forma. Y la lista blanca de `datos-de-la-salida.ts` sigue siendo
      // el único lugar donde se decide qué puede estar acá (RF-4.3).
      text: `${ENCABEZADO_DE_LOS_HECHOS}\n${elResultadoParaElModelo({
        resultado: pedido.resultado,
        datos: pedido.hechos,
      })}`,
    },
  ];
}

/**
 * De la respuesta de la API al borrador, y los cinco casos en que no hay uno.
 *
 * El criterio es el mismo en todos: **ante la duda, el molde**. Acá no se
 * arregla nada ni se completa nada, porque el ciclo tiene una respuesta
 * correcta esperando y el costo de descartar esto es cero.
 */
function elBorrador(respuesta: Anthropic.Message): string | null {
  // Pidió una función. No puede pasar —el pedido no lleva herramientas— y se
  // mira igual: lo que vuelve no se confía, y de acá no sale nada que el ciclo
  // pueda tomar por una decisión (DT-1).
  if (respuesta.content.some((bloque) => bloque.type === 'tool_use')) return null;

  // Se negó a contestar. En la primera vuelta eso deriva a una persona, porque
  // sin decisión no hay nada que hacer; acá hay un molde, así que el cliente
  // recibe su respuesta y nadie se enteró de nada.
  if (respuesta.stop_reason === 'refusal') return null;

  // El texto quedó cortado a mitad de palabra. Es el único caso donde hay texto
  // y no se usa, y el motivo es que un mensaje incompleto es peor que el molde.
  if (respuesta.stop_reason === 'max_tokens') return null;

  const texto = respuesta.content
    .filter((bloque): bloque is Anthropic.TextBlock => bloque.type === 'text')
    .map((bloque) => bloque.text.trim())
    .filter((parte) => parte !== '')
    .join('\n');

  return texto === '' ? null : texto;
}

/**
 * Los puertos de la segunda vuelta, armada para el ciclo.
 *
 * Son los mismos tres que `crearAgenteDeClaude`, y por el mismo motivo: el
 * prompt necesita los servicios y la política, que están en Postgres, y el
 * cliente del SDK entra por parámetro para que esto se pueda probar sin red.
 */
export interface PuertosDeLaRedaccion {
  /**
   * El cliente del SDK **con el presupuesto de la segunda vuelta** (R18): el
   * techo corto de `TIMEOUT_REDACCION_MILISEGUNDOS` y `REINTENTOS_DE_LA_REDACCION`.
   * No es el mismo que usa la primera vuelta, y no puede serlo: ese tiene ocho
   * segundos y un reintento.
   */
  mensajes: MensajesDeClaude;
  leerDatos: LeerDatosDeLaBarberia;
  modelo: string;
}

/**
 * La segunda vuelta como el ciclo la necesita: el adaptador entre el puerto de
 * `orchestrator.ts` y el redactor de acá.
 *
 * Lo único que agrega es **el prompt**, y lo arma con `elPromptDeLaVuelta`, la
 * misma función que la primera vuelta. Eso es lo que hace que las dos vueltas
 * hablen con el mismo agente: la persona, el catálogo, la política y el estado
 * de la conversación son los de siempre, y lo único distinto es la instrucción
 * de redactar. Cuando R22 parta el prompt en estático y dinámico, el cambio
 * pasa por esa función y acá no hay nada que tocar.
 *
 * **Lee la base una vez por mensaje redactado.** Es la misma consulta que ya
 * hace la primera vuelta —`leerDatos` por `barberiaId`— y se paga solo en los
 * mensajes que caen del lado del modelo, porque el ciclo pregunta por la línea
 * **antes** de llamar acá. Si falla, tira: el ciclo lo agarra y sale el molde
 * (RF-3.3), que es por qué esa guarda está en `orchestrator.ts` y no acá.
 */
export function crearRedaccionDeClaude(puertos: PuertosDeLaRedaccion): Redaccion {
  const redactar = crearRedactor({ mensajes: puertos.mensajes, modelo: puertos.modelo });

  return async (pedido, contexto) => {
    const datos = await puertos.leerDatos(contexto.barberia.id);

    return redactar({
      promptBase: elPromptDeLaVuelta(datos, contexto),
      resultado: pedido.resultado,
      hechos: pedido.hechos,
      mensajes: contexto.mensajes,
    });
  };
}
