import type { Prisma } from '@prisma/client';
import type { NombreDeHerramienta } from '../agent/tools';
import { textoPedirCuando } from '../messages/compose';
import type { EntradaDelHistorial } from './historial';
import type { Agente, DecisionDelAgente } from './orchestrator';
import type { EstadoConversacion } from './state';

/**
 * Los atajos de botón (T45, D6): de un `id` que tocó el cliente a una decisión,
 * sin pasar por Claude.
 *
 * Desde T42 y T43 los mensajes salen con lista y botones, y desde T44 salen de
 * verdad. Esto es lo que hace que tocarlos sirva para algo: hasta acá, el
 * cliente apretaba "Confirmar" y no pasaba nada.
 *
 * Tres cosas gobiernan este archivo:
 *
 * 1. **Es puro: no recibe la base, no hace una consulta y no espera a nadie.**
 *    Eso no es elegancia, es el requisito: un atajo tiene que contestar en
 *    menos de 200 ms. Y se puede porque lo que puede fallar ya tiene dueño
 *    aguas abajo —`confirmar` sin propuesta es `SIN_PROPUESTA`, y un servicio
 *    que ya no existe es `SERVICIO_INEXISTENTE`, y los dos tienen su texto
 *    compuesto—. Acá se valida **la forma del id y nada más**: duplicar esas
 *    validaciones sería tener dos lugares donde equivocarse.
 * 2. **Un id que no reconocemos no es un error: no es un atajo.** Devuelve
 *    `null` y decide Claude, que ve en el historial el **título** que el cliente
 *    tocó (T24) y tiene con qué contestar. Esa caída es también lo que cumple
 *    RNF-5: el atajo es un atajo, nunca la única vía.
 * 3. **El ciclo no se entera de que esto existe.** `crearAgenteConAtajos`
 *    envuelve al agente de verdad y devuelve un `Agente`, así que el
 *    orquestador llama a un puerto y nada más. Lo dice el contrato de T29: los
 *    atajos producen la misma `DecisionDelAgente` con `origen: 'atajo'`.
 */

/** El prefijo de una fila de la lista de servicios, tal como lo arma `compose.ts`. */
export const PREFIJO_SERVICIO = 'srv:';

/**
 * El tope de latencia del *Hecho cuando* de T45.
 *
 * Está acá y no en la base porque no es una regla del negocio (RNF-3): es
 * cuánto puede tardar nuestro propio código en traducir un id.
 */
export const TOPE_DE_LATENCIA_MS = 200;

/**
 * Resuelve el `id` de un botón o de una fila. `null` significa "esto no es un
 * atajo", y el que decide entonces es el modelo.
 *
 * `estado` y `mensajes` son los que el ciclo ya tenía en la mano: no se lee
 * nada nuevo. Que `mensajes` entre por parámetro y no se vaya a buscar es lo
 * que mantiene en pie la regla 1 de arriba.
 */
export function resolverAtajo(
  idRespuesta: string | null,
  estado: EstadoConversacion,
  mensajes: EntradaDelHistorial[],
): DecisionDelAgente | null {
  if (idRespuesta === null) return null;

  if (idRespuesta.startsWith(PREFIJO_SERVICIO)) {
    const servicioId = idRespuesta.slice(PREFIJO_SERVICIO.length).trim();

    // Un `srv:` pelado no eligió ningún servicio: es un mensaje mal armado, no
    // una elección. Preguntarle el día sería seguir una conversación sobre
    // nada, así que lo atiende Claude con el título que haya en el historial.
    if (servicioId === '') return null;

    // **Se le pregunta cuándo, y no se busca disponibilidad —decisión del
    // builder, 2026-11-04.** La fila dice qué quiere y no cuándo: ofrecerle de
    // una los horarios del día más próximo le contesta algo que no preguntó, y
    // lo deja eligiendo entre tres horarios de un día que no eligió.
    //
    // El `servicioId` **no viaja para el texto**, y ahí no hace falta: el
    // historial guarda el **título** de la fila (T24), así que cuando el
    // cliente conteste el día, el modelo tiene las dos mitades y llama a
    // `buscar_disponibilidad` con el servicio y la fecha juntos.
    //
    // **Desde R11 de la 007 sí se entrega, para los hechos.** RF-4.4 pide que
    // el precio y la duración del servicio tocado estén en los hechos, y eso
    // sale de la base: el título del historial no los tiene. La consulta la
    // hace el ciclo, no este archivo —la regla 1 sigue en pie: acá no se
    // consulta nada y esto sigue siendo aritmética de cadenas—. Es la
    // respuesta a lo que T46 dejaba abierto: el camino del precio no necesitó
    // que esta rama volviera a llamar a una función, solo que entregara el id.
    //
    // **Y ese mismo título es el que se nombra en la respuesta (T52o).** Sin
    // nombrarlo, el que tocaba dos filas leía dos veces el mismo texto y no
    // sabía cuál había quedado vivo. Sale del historial y no de la base para
    // no romper la regla 1: acá no se consulta nada.
    return {
      tipo: 'respuesta',
      origen: 'atajo',
      texto: textoPedirCuando(ultimoDelCliente(mensajes)),
      servicioId,
    };
  }

  if (idRespuesta === 'confirmar') {
    // Pasa aunque no haya propuesta: el ejecutor contesta `SIN_PROPUESTA` y ese
    // código ya tiene su texto. Es el camino que T37 y T40 dejaron anotado,
    // donde el modelo volvía a pedir `preparar_turno` ante un "sí, confirmame".
    return llamar('confirmar_turno', {});
  }

  if (idRespuesta === 'cambiar') {
    // Acá sí hace falta la propuesta, y es la asimetría con `confirmar`: sin
    // ella no hay de dónde sacar el servicio, y `servicio_id` es obligatorio.
    // Sin propuesta decide Claude, que lee "Ver otros horarios" en el historial.
    if (estado.propuesta === null) return null;

    return llamar('buscar_disponibilidad', { servicio_id: estado.propuesta.servicioId });
  }

  // **No hay atajo de cancelación —decisión del builder, 2026-11-04.** En
  // WhatsApp un botón no vence, y un "Sí, cancelar" viejo cancelaría el turno
  // de hoy con un cargo del que nunca se le avisó. Cae acá y lo atiende Claude,
  // que lee el título en el historial y vuelve a mostrar el cargo (RF-5.2).
  //
  // Son cuatro ids y ninguno se resuelve: `cancelar:si` y `cancelar:no`, que
  // existieron desde T43 hasta esa decisión y todavía viven en los teléfonos,
  // y `cancelar` y `mover`, que son los que **salen hoy** —A10 de la 002 le
  // devolvió los botones al aviso (RF-1.2.1, D8)—.
  //
  // **Que los botones hayan vuelto y el atajo no es el diseño y no un olvido.**
  // Lo que la decisión protege no es que no haya un botón: es que tocarlo no
  // cancele solo. El botón le escribe la respuesta al cliente —eso es RF-1.2.1
  // y el atajo de escritura que pide RNF-5—; quién decide qué hacer con ella
  // sigue siendo el modelo, con la conversación a la vista. Ver
  // `BOTONES_DEL_AVISO` en `compose.ts`.
  return null;
}

/**
 * El agente de verdad con los atajos adelante.
 *
 * Si el cliente tocó algo que sabemos resolver, el modelo **no se llama**: ahí
 * está la latencia, y ahí están los tokens que no se gastan. Para todo lo demás
 * —y para todo lo que el cliente escribe— delega.
 */
export function crearAgenteConAtajos(agente: Agente): Agente {
  return async (contexto) => {
    const atajo = resolverAtajo(contexto.idRespuesta, contexto.estado, contexto.mensajes);

    return atajo ?? (await agente(contexto));
  };
}

/**
 * El título de la fila que el cliente acaba de tocar (T52o).
 *
 * Es lo último que dijo el cliente, y eso **no es una aproximación**: la
 * bandeja se queda con el `idRespuesta` del último pendiente —*"si tocó dos
 * botones, gana el segundo"*— y el historial guarda el texto de cada pendiente
 * en orden, así que cuando este atajo dispara, la última entrada del cliente es
 * el título de **esa** fila. Si hubiera tocado y después escrito, el último
 * pendiente sería texto, no habría atajo y no se llegaría hasta acá.
 *
 * Filtra por `=== 'cliente'` y no mira la última entrada a secas: las nuestras
 * también están en la lista, y nombrar una haría un *"Dale, Dale. ¿Qué
 * día..."*. Es el gemelo del de `executors/index.ts`, que vive allá por lo
 * mismo que este vive acá: el historial no lo ve ni el compositor ni la base.
 *
 * Puede no haber ninguna —el historial saltea las entradas ilegibles— y el
 * texto tiene su forma para ese caso.
 */
function ultimoDelCliente(mensajes: EntradaDelHistorial[]): string | null {
  const suyos = mensajes.filter((entrada) => entrada.rol === 'cliente');

  return suyos.at(-1)?.texto ?? null;
}

/**
 * Una decisión de llamar a una función.
 *
 * El nombre está tipado contra el catálogo de herramientas a propósito: el
 * despachador asume que "los atajos se arman con nombres del catálogo" y, si no
 * fuera así, tiraría un error interno. Acá eso no compila.
 */
function llamar(
  funcion: NombreDeHerramienta,
  argumentos: Prisma.InputJsonObject,
): DecisionDelAgente {
  return { tipo: 'funcion', origen: 'atajo', funcion, argumentos };
}
