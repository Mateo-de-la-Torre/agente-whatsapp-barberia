import { Prisma, type PrismaClient } from '@prisma/client';
import { cerrarTurnosVencidos, type BaseDeCierre } from '../domain/booking';
import {
  agregarDelAgente,
  agregarLlamada,
  leerHistorial,
  type EntradaDelHistorial,
} from './historial';
import type { AvisoAParte, MensajeAlCliente, MensajeParaMandar } from '../messages/mensaje';
import { textoMensajeAtrasado } from '../messages/compose';
import { datosDelAtajo, type DatosDeLaLlamada } from '../messages/datos-de-la-salida';
import { fidelidad } from '../messages/fidelidad';
import { esDeterminista } from '../messages/linea';
import { RESULTADO_DERIVADA } from '../agent/executors/derivar';
import { RESULTADO_ARGUMENTOS_INVALIDOS } from '../agent/executors';
import { catalogoDelSaludo, type BaseDeBienvenida, type CicloDelSaludo } from './bienvenida';
import { clasificarRemitente, type BarberiaDelMensaje } from './remitente';
import { contarYDecidir, type BaseDeRepreguntas } from './repreguntas';
import {
  abrirConversacion,
  contarRepregunta,
  reiniciarRepreguntas,
  type EstadoConversacion,
} from './state';
import {
  MOTIVO_DERIVACION,
  volcarTranscripcion,
  type BaseDeTranscripciones,
} from './transcripcion';

/**
 * El ciclo: de un mensaje entrante a una respuesta (RNF-2, RNF-6).
 *
 * Es el único que coordina. Todo lo demás —el historial, el lock, el estado, la
 * clasificación del remitente, el dominio— son piezas que no se llaman entre
 * sí; acá se enhebran en el orden que fija el plan: quién escribe, en qué estado
 * está la conversación, qué decidió el agente, ejecutarlo, contestar.
 *
 * Dos reglas gobiernan este archivo:
 *
 * 1. **Ningún mensaje del cliente queda sin respuesta** (RNF-2). Si algo explota
 *    —el modelo, la base, Redis—, el cliente recibe un aviso. Nunca silencio.
 * 2. **Todo ciclo que llega al agente deja exactamente una fila** en
 *    `EventoAgente` (RNF-6), haya habido función o no, haya salido bien o mal.
 *    Es lo único duradero que queda de lo que pasó: el día que el barbero diga
 *    que el sábado se le dio mal un horario a alguien, eso es lo que se lee.
 *
 * Los tres puertos —quién decide, quién ejecuta y quién manda el mensaje— entran
 * **por parámetro**. Hoy los tres son maniquíes: el agente falso de esta tarea
 * ocupa el lugar de Claude hasta T40, el ejecutor hasta T35–T39 y el envío hasta
 * T44. Lo que esta tarea fija no es el relleno sino el contrato, y eso es lo que
 * hace que reemplazarlos sea una línea y que el ciclo se pueda probar sin red,
 * sin API key y sin gastar un peso.
 */

/** Lo único que el ciclo necesita de Prisma. */
export type BaseDelCiclo = Pick<PrismaClient, 'cliente' | 'conversacion' | 'eventoAgente'> &
  BaseDeTranscripciones &
  BaseDeRepreguntas &
  BaseDeBienvenida &
  BaseDeCierre;

/**
 * Quién tomó la decisión. No hace falta para funcionar: existe para que el
 * promedio de latencia de RNF-1 no mienta. En un flujo típico la mayoría de los
 * eventos son atajos de ~50 ms y dos son llamadas al modelo; mezclados, el
 * promedio parece excelente mientras lo que el cliente espera tarda segundos.
 *
 * `falso` no está en el plan y se agregó acá: una fila dejada por el maniquí no
 * tiene que poder confundirse con una real cuando se mida.
 *
 * `sistema` es lo que contesta el ciclo por su cuenta, sin preguntarle a nadie:
 * hoy, el mensaje que Meta entregó viejo (T52c). Está por el mismo motivo que
 * `falso`: son ciclos de milisegundos, y mezclados con los del modelo el
 * promedio de latencia de RNF-1 miente para abajo.
 */
export type OrigenDecision = 'claude' | 'atajo' | 'falso' | 'sistema';

/** Lo que el agente ve para decidir. */
export interface ContextoDelAgente {
  barberia: BarberiaDelMensaje;
  cliente: { id: string; nombre: string | null };
  estado: EstadoConversacion;
  /** El intercambio, del más viejo al más nuevo (T24). */
  mensajes: EntradaDelHistorial[];
  /**
   * El instante del ciclo. Lo necesita el system prompt para decirle al modelo
   * qué día y hora es en la barbería, que es con lo que el modelo resuelve
   * "mañana a la tarde" (RF-2.15, T33). Viaja hasta acá en vez de salir de un
   * `new Date()` adentro del agente por lo mismo que en todo el dominio: un
   * reloj por parámetro se puede fijar en un test.
   */
  ahora: Date;
  /**
   * El `id` del botón o de la fila que el cliente tocó, si tocó uno (T45).
   *
   * El ciclo lo pasa y no lo mira, igual que `ahora`: el único que lo
   * entiende es el atajo de `shortcuts.ts`, que se envuelve alrededor del
   * agente. Está en el contexto porque es parte de lo que el cliente hizo,
   * y en el historial no puede estar: ahí va el título, que es lo que el
   * cliente diría, y no la jerga nuestra del `id` (T24).
   */
  idRespuesta: string | null;
}

/**
 * Qué decidió: llamar a una función, o contestar sin llamar a ninguna.
 *
 * Unión discriminada y no un objeto con todo opcional: una respuesta directa no
 * tiene argumentos y una función no tiene texto, y esos estados imposibles no
 * tienen que poder escribirse. Los atajos de T45 producen esto mismo con
 * `origen: 'atajo'`, así que el ciclo no se enterará de que existen.
 */
export type DecisionDelAgente =
  | { tipo: 'funcion'; origen: OrigenDecision; funcion: string; argumentos: Prisma.InputJsonObject }
  | {
      tipo: 'respuesta';
      origen: OrigenDecision;
      texto: string;
      /**
       * El servicio que el cliente tocó en la lista, cuando la respuesta salió
       * de ese atajo (R11 de la 007).
       *
       * No es para el texto —que sale del título del historial—: es para que
       * el ciclo pueda buscar su precio y su duración y ponerlos en los hechos
       * (RF-4.4). `undefined` en las otras respuestas directas, que no hablan
       * de un servicio en particular.
       */
      servicioId?: string;
    };

export type Agente = (contexto: ContextoDelAgente) => Promise<DecisionDelAgente>;

/**
 * Vive en `src/messages/mensaje.ts` desde T44 y se re-exporta acá: es el tipo
 * que devuelven los ejecutores y lo importan por este camino desde T29.
 */
export type { ResultadoDeEjecucion } from '../messages/mensaje';

/**
 * Un ejecutor devuelve el mensaje entero, con la lista o los botones que ese
 * mensaje tenga (T42, T43). Antes decía `ResultadoDeEjecucion` y lo
 * interactivo viajaba sin que los tipos lo vieran: el ciclo lo habría tirado
 * a la basura sin que nada fallara.
 */
export type Ejecutor = (
  decision: Extract<DecisionDelAgente, { tipo: 'funcion' }>,
  contexto: ContextoDelAgente,
) => Promise<MensajeAlCliente>;

/**
 * Mandarle un mensaje al cliente. Lo real es `crearEnvioPorWhatsApp` (T44);
 * el simulador lo imprime y los tests lo cuentan.
 *
 * Lleva el mensaje y no un texto: la lista de servicios y los botones son
 * parte de lo que se manda, y el `phone_number_id` de la barbería no viaja
 * por acá porque queda atado al crear el envío.
 */
export type Enviar = (telefono: string, mensaje: MensajeParaMandar) => Promise<void>;

/**
 * La **segunda vuelta** (RF-3.1 de la 007), vista desde el ciclo: el mensaje ya
 * compuesto entra, y sale el borrador que lo reemplaza o `null`.
 *
 * El ciclo no sabe que adentro hay una llamada al modelo, y por eso el puerto no
 * habla de prompts ni de tokens: recibe **el código del resultado y los hechos**
 * —lo mismo que viaja al `tool_result`— y el contexto que ya tenía armado. Quien
 * lo cumple de verdad es `crearRedaccionDeClaude` (R19 + R20); los tests del
 * ciclo le pasan un doble.
 *
 * **Devolver `null` no es un error, es el camino previsto** (RF-3.3): el molde
 * ya está compuesto, así que descartar el borrador no cuesta nada.
 */
export type Redaccion = (
  pedido: { resultado: string; hechos: DatosDeLaLlamada },
  contexto: ContextoDelAgente,
) => Promise<string | null>;

export interface PuertosDelCiclo {
  db: BaseDelCiclo;
  agente: Agente;
  ejecutar: Ejecutor;
  enviar: Enviar;
  /**
   * La segunda vuelta, si está puesta. **Opcional a propósito**: sin ella el
   * ciclo manda el molde, que es exactamente lo que hacía antes de esta spec.
   * Es lo que le deja al simulador correr con el maniquí y sin gastar un token,
   * y lo que hace que los tests que no son de la redacción no se enteren.
   */
  redactar?: Redaccion;
}

/**
 * El techo de caracteres del borrador. **Medido, no inventado** (plan, §12).
 *
 * Los moldes de R14, medidos el 2026-12-09 cuando eran veintisiete: el más largo
 * de los que caen del lado del modelo tenía **169** caracteres
 * —`DIA_SIN_ATENCION`, que dicta el horario de la semana— con una mediana de
 * **101**, y el más largo de todos, contando los deterministas, **274**. Hoy son
 * veintinueve y el test los vuelve a medir solo en cada corrida. El techo es
 * **350**: le deja a la redacción el doble del molde más largo que puede
 * reemplazar, que es lo que permite reaccionar a lo que el cliente trajo antes
 * de ir al trámite (RF-1.3), y queda por encima de **todos** los moldes de hoy,
 * que es la propiedad que un test fija. Si quedara por debajo de un molde, el
 * propio molde sería ilegal.
 *
 * **Para qué está.** No para que el mensaje sea corto —eso lo pide el prompt
 * (RNF-4) y lo mide el juez en concisión— sino para frenar una generación que se
 * va de las manos: un modelo que explica la política entera en cinco párrafos.
 * Y el freno es gratis, porque sale el molde.
 *
 * **No es configurable por barbería** (RNF-3), por lo mismo que `MAXIMO_MENSAJES`
 * del historial: no es una regla del negocio, es cuánto texto tiene sentido
 * mandar por WhatsApp. El tope real de la plataforma —4096 para un mensaje de
 * texto— no sirve de referencia: la propia `restricciones-whatsapp.md` lo anota
 * como un número sin fuente oficial, y ningún texto del agente se le acerca.
 */
export const TECHO_DE_CARACTERES_DE_LA_REDACCION = 350;

/**
 * Qué pasó con el borrador (RF-7.3). Es la otra mitad de la pregunta: no solo
 * cuánto tardó la segunda vuelta, sino cuántas veces se pagó una llamada que
 * terminó saliendo el molde igual. R20 cerró dejando eso “solo en los avisos del
 * log” y R23 lo midió de costado —dos borradores descartados de cada cuatro con
 * haiku—: tiene que ser una columna y no el hallazgo de una corrida.
 *
 * `determinista` no es un fracaso: es la línea no mandándole al modelo un
 * mensaje que escribe el código (RF-2.1), y es la plata que la spec **no**
 * gasta.
 */
export type SuerteDelBorrador = 'usada' | 'descartada' | 'determinista';

/**
 * El reparto del tiempo de un ciclo, que es lo que `latenciaMs` sola no puede
 * contestar: un ciclo de seis segundos puede ser una decisión lenta o una
 * redacción lenta, y de cuál de las dos fue cuelga RF-7.3 —*si la segunda
 * vuelta se vuelve el cuello de botella, se saca*—.
 *
 * Viaja en el resultado además de quedar en la fila para que el simulador pueda
 * imprimirlo sin volver a consultar la base: es la única forma de ver el reparto
 * mientras se conversa. Y es **el mismo objeto** que se escribe en
 * `EventoAgente`, así que lo que se lee en la consola no puede diferir de lo que
 * quedó guardado.
 */
export interface LatenciasDelCiclo {
  /** La primera vuelta. `null` si nadie decidió: el corte del mensaje atrasado. */
  decisionMs: number | null;
  /** La segunda, solo cuando se le gastó una llamada al modelo. */
  redaccionMs: number | null;
  redaccion: SuerteDelBorrador | null;
  /** El ciclo entero, el mismo número que queda en `latenciaMs`. */
  cicloMs: number;
}

export type ResultadoDelCiclo =
  | { tipo: 'administrador' }
  | { tipo: 'derivada' }
  | { tipo: 'respondido'; texto: string; eventoId: string; latencias: LatenciasDelCiclo }
  /** `eventoId` en `null` si falló antes de que hubiera conversación. */
  | { tipo: 'error'; eventoId: string | null };

/** Lo que se registra cuando Claude contesta sin llamar ninguna función. */
export const FUNCION_RESPUESTA_DIRECTA = 'respuesta_directa';

/** Lo que se registra cuando el ciclo falló antes de que el agente decidiera. */
export const FUNCION_SIN_DECISION = 'sin_decision';

/**
 * Lo que se registra cuando el mensaje llegó viejo y el ciclo cortó antes de
 * preguntarle al modelo (T52c).
 *
 * Nombre propio y no `respuesta_directa`: en producción es la única forma de
 * saber cuántos mensajes atrasados entran de verdad, que es lo único que puede
 * decir si los 10 minutos de `atrasoMaximoMin` quedaron bien puestos.
 */
export const FUNCION_MENSAJE_ATRASADO = 'mensaje_atrasado';

export const RESULTADO_ERROR = 'ERROR_INTERNO';

/**
 * Los dos textos que el ciclo necesita para no quedarse callado. Son
 * provisorios: los mensajes al cliente son de T41 y el tono lo valida el barbero
 * en T54. Están acá porque sin ellos RNF-2 y RF-6.12 no se pueden cumplir.
 */
export const TEXTO_ERROR =
  'Uh, se me complicó algo por acá y no pude procesar tu mensaje. ¿Me lo escribís de nuevo en un ratito?';

export const TEXTO_ADMINISTRADOR =
  'Hola! Por este canal todavía no puedo tomar pedidos tuyos: esa función no está disponible por ahora. La agenda la tenés en tu Google Calendar.';

/**
 * Corre un ciclo para la conversación de `telefono`.
 *
 * `sesionNueva` entra por parámetro porque quien lo sabe es el historial, al dar
 * de alta el mensaje (T24): para cuando el ciclo lee, la clave ya existe. Cómo
 * viaja esa señal desde el webhook hasta acá lo resuelve el worker (T30).
 *
 * `ahora` también entra por parámetro, como en todo el dominio: es lo que hace
 * que los plazos se prueben sin esperarlos.
 *
 * `atraso` llega ya decidido, y por eso acá no se compara nada contra ningún
 * límite: quién sabe la hora de Meta es la bandeja y quién sabe el límite de la
 * barbería es `index.ts`, que es el único que conoce de dónde sale la
 * configuración. Acá solo se actúa (T52c).
 */
export async function ejecutarCiclo(
  puertos: PuertosDelCiclo,
  barberia: BarberiaDelMensaje,
  entrada: {
    telefono: string;
    sesionNueva: boolean;
    /** Lo que el cliente tocó, si tocó algo. Lo resuelve el atajo (T45). */
    idRespuesta: string | null;
    ahora: Date;
    /**
     * Los minutos que el mensaje tardó en llegar, si llegó tarde (T52c).
     * `null` es el caso normal: llegó a tiempo, o no hay con qué saberlo.
     */
    atraso: number | null;
  },
): Promise<ResultadoDelCiclo> {
  const { db, agente, ejecutar, enviar } = puertos;
  const { telefono, sesionNueva, idRespuesta, ahora, atraso } = entrada;
  const arranque = Date.now();

  // Las cinco se leen en el catch, que es el que tiene que poder registrar qué
  // se estaba haciendo cuando se cayó y decidir si al cliente ya se le contestó.
  // Las dos últimas, además, son lo único que puede decir **dónde** se cayó: un
  // ciclo que explotó con la decisión ya medida no es el mismo problema que uno
  // que no llegó al modelo.
  let conversacionId: string | null = null;
  let decision: DecisionDelAgente | null = null;
  let respondido = false;
  let decisionMs: number | null = null;
  let redaccion: LoQuePasoConLaRedaccion | null = null;

  try {
    const remitente = await clasificarRemitente(db, barberia, telefono);

    // El barbero no entra al circuito del cliente (RF-6.12, T28). No deja
    // `EventoAgente` y no puede: no hay conversación de la que colgarlo, y
    // tampoco hubo decisión del agente que registrar.
    if (remitente.tipo === 'administrador') {
      await enviar(telefono, { texto: TEXTO_ADMINISTRADOR });
      return { tipo: 'administrador' };
    }

    // El turno que ya terminó deja de estar `confirmado` (T52q). Va antes de
    // abrir la conversación y no después por dos razones: el cliente ya está
    // resuelto, y así también pasa en el ciclo de una conversación derivada,
    // que no le contesta nada al cliente pero no tiene por qué dejar el dato
    // viejo. Acotado a **este** cliente: la barbería entera la barre el export.
    await cerrarTurnosVencidos(db, {
      barberiaId: barberia.id,
      clienteId: remitente.clienteId,
      ahora,
    });

    const estado = await abrirConversacion(
      db,
      { barberiaId: barberia.id, clienteId: remitente.clienteId },
      { sesionNueva, ahora },
    );
    conversacionId = estado.id;

    // Derivada: no se le responde nada (RF-6.5). La derivación vencida ya la
    // levantó `abrirConversacion` (RF-6.6), así que acá solo quedan las vigentes.
    // El aviso al barbero y la transcripción salieron **al derivar**, un solo
    // ciclo antes de este: acá ya no hay nada que mandar.
    if (estado.derivada) return { tipo: 'derivada' };

    const clave = { barberiaId: barberia.id, telefono };

    // El mensaje que Meta entregó viejo (T52c). Corta acá, antes de leer el
    // historial y antes del modelo, y por eso **no puede tocar la agenda**: no
    // hay decisión que validar porque no hubo quien decida. El ejecutor no
    // necesita una guarda para esto (D3).
    //
    // Va después de `derivada` a propósito: a una conversación derivada no se le
    // contesta nada (RF-6.5), ni esto.
    //
    // Lo contesta igual —RNF-2— y le deja la respuesta en el historial, para que
    // en el ciclo siguiente el modelo sepa que el mensaje viejo ya se atendió y
    // no lo lea como algo pendiente.
    if (atraso !== null) {
      const texto = textoMensajeAtrasado(atraso);
      await enviar(telefono, { texto });
      respondido = true;
      await agregarDelAgente(clave, texto);

      // Sin vueltas que repartir: acá no decidió nadie y no se redactó nada, y
      // las tres columnas vacías son justamente lo que distingue este ciclo de
      // uno que sí le preguntó al modelo.
      const latencias = latenciasDelCiclo({
        decisionMs: null,
        redaccion: null,
        cicloMs: Date.now() - arranque,
      });
      const evento = await registrar(db, {
        barberiaId: barberia.id,
        conversacionId: estado.id,
        decision: { tipo: 'respuesta', origen: 'sistema', texto },
        funcion: FUNCION_MENSAJE_ATRASADO,
        resultado: 'ok',
        latencias,
      });

      return { tipo: 'respondido', texto, eventoId: evento.id, latencias };
    }

    const { mensajes } = await leerHistorial(clave);
    const contexto: ContextoDelAgente = {
      barberia,
      cliente: { id: remitente.clienteId, nombre: remitente.nombre },
      estado,
      mensajes,
      idRespuesta,
      ahora,
    };

    // El reloj va **envuelto en la llamada** y no abierto alrededor: con dos
    // `Date.now()` sueltos acá, mover el primero una línea más arriba le suma a
    // la decisión lo que tardaron el historial y la base, y ningún test puede
    // verlo —la propiedad que se mide es que las dos vueltas quepan adentro del
    // ciclo, y una decisión inflada la sigue cumpliendo—. Medido: ese mutante
    // sobrevivió. Así el reloj no tiene dónde crecer.
    const decidido = await cronometrar(() => agente(contexto));
    decision = decidido.valor;
    decisionMs = decidido.ms;

    // RF-6.2: si la conversación no avanza, en algún momento la mira una
    // persona. Es el único camino automático de derivación, y se chequea
    // **después** de que el agente decidió y no al abrir la conversación:
    // mirarlo antes derivaría sin leer el mensaje que tal vez es justo el que
    // por fin dice qué quiere, y errar para afuera cuesta el turno.
    let repreguntas = estado.repreguntas;
    // El atajo queda afuera (T52r): un `origen: 'atajo'` es el sistema
    // resolviendo sin interpretar nada, así que el cliente no repreguntó —tocó
    // una fila, que es la señal más clara que puede dar de que entendió y
    // eligió—. El contador es para el que escribe y no se le entiende.
    if (decision.tipo === 'respuesta' && decision.origen !== 'atajo') {
      const insistencia = await contarYDecidir(db, {
        barberiaId: barberia.id,
        conversacionId: estado.id,
        origen: decision.origen,
      });
      repreguntas = insistencia.repreguntas;
      // El texto del modelo no se manda: RF-6.2 dice *en vez de seguir
      // respondiendo*, no *además de*.
      if (insistencia.derivacion !== null) decision = insistencia.derivacion;
    }

    const mensaje: MensajeAlCliente =
      decision.tipo === 'respuesta'
        ? {
            resultado: 'ok',
            texto: decision.texto,
            datos: await hechosDeLaRespuesta(db, barberia.id, decision),
          }
        : await ejecutar(decision, contexto);

    // La segunda vuelta de la 007: la línea, la redacción y el guardia, entre
    // `ejecutar` y `enviar`. Si no devuelve nada, sale el molde tal cual, que es
    // lo único que pasaba antes de esta spec.
    redaccion = await segundaVuelta(puertos.redactar, mensaje, contexto);
    const paraMandar: MensajeAlCliente =
      redaccion.fue === 'usada' ? { ...mensaje, texto: redaccion.borrador } : mensaje;
    const { resultado, texto } = paraMandar;

    // Primero se contesta y después se registra: lo que no puede faltar es la
    // respuesta. Si el registro falla, el catch lo anota como error y el cliente
    // ya tiene lo suyo.
    // El mensaje entero: si trae lista o botones, salen con él (T42, T43).
    await enviar(telefono, paraMandar);
    respondido = true;

    // La lista de servicios abajo del saludo (T52l). Va **después** de
    // contestarle porque es el segundo mensaje, y devuelve su texto solo si
    // salió, para que el historial no diga que se mostró algo que no se mostró.
    const catalogo = await mandarElCatalogo(db, enviar, telefono, {
      barberiaId: barberia.id,
      sesionNueva,
      funcion: decision.tipo === 'funcion' ? decision.funcion : null,
      mensajes,
    });

    // Los tres efectos que **no** son para el cliente, y por eso van acá: el
    // intercambio a Postgres cuando la conversación se derivó (T47), el
    // mensaje que ese ejecutor haya dejado para otro número —hoy, el aviso al
    // barbero (RF-6.4)— y el contador de RF-6.2, que recién acá sabe si la
    // conversación avanzó. Los tres best-effort: ver `volcar`.
    if (resultado === RESULTADO_DERIVADA) {
      await volcar(db, { barberiaId: barberia.id, conversacionId: estado.id, mensajes });
    }
    await avisarAlOtro(enviar, paraMandar.aviso);
    await ajustarRacha(db, estado.id, { decision, resultado, repreguntas });

    // Si hubo función, al historial va la llamada completa y no solo el texto:
    // es lo que le dice al modelo, en el mensaje siguiente, que la herramienta
    // ya corrió (T40). Con solo el texto, a "sí, confirmame" volvía a pedir
    // `preparar_turno`.
    if (decision.tipo === 'funcion') {
      await agregarLlamada(clave, {
        funcion: decision.funcion,
        argumentos: decision.argumentos,
        resultado,
        texto,
        // Con qué se respalda ese texto ante el modelo (T52n): sin esto, en el
        // mensaje siguiente una fecha que compuso el código le aparece como
        // algo que se inventó él, y se retracta.
        datos: paraMandar.datos,
      });
    } else {
      await agregarDelAgente(clave, texto);
    }

    // Y después el catálogo, en el orden en que el cliente los leyó: sin esto,
    // el modelo no sabría en el mensaje siguiente que los servicios ya están a
    // la vista, y volvería a pedirle que diga cuál quiere.
    if (catalogo !== null) await agregarDelAgente(clave, catalogo);

    const latencias = latenciasDelCiclo({
      decisionMs,
      redaccion,
      cicloMs: Date.now() - arranque,
    });
    const evento = await registrar(db, {
      barberiaId: barberia.id,
      conversacionId,
      decision,
      resultado,
      latencias,
    });

    return { tipo: 'respondido', texto, eventoId: evento.id, latencias };
  } catch (error) {
    console.error(
      `[orchestrator] falló el ciclo de la conversación ${conversacionId ?? '(todavía sin abrir)'}`,
      error,
    );

    // RNF-2: nunca silencio. Pero si al cliente ya se le contestó, mandarle
    // además un "hubo un problema" sería mentirle: lo que falló fue de acá para
    // adentro. Y si el aviso tampoco sale, no hay nada más que podamos hacer:
    // dejarlo propagar solo haría que el job reintente para siempre.
    if (!respondido) {
      try {
        await enviar(telefono, { texto: TEXTO_ERROR });
      } catch (fallaDelAviso) {
        console.warn('[orchestrator] tampoco se pudo avisar del error', fallaDelAviso);
      }
    }

    if (conversacionId === null) return { tipo: 'error', eventoId: null };

    const evento = await registrar(db, {
      barberiaId: barberia.id,
      conversacionId,
      decision,
      resultado: RESULTADO_ERROR,
      latencias: latenciasDelCiclo({ decisionMs, redaccion, cicloMs: Date.now() - arranque }),
    });

    return { tipo: 'error', eventoId: evento.id };
  }
}

/**
 * Los dos efectos de la derivación que no son para el cliente.
 *
 * Van **después de contestarle y los dos best-effort**, que es la regla que
 * este archivo ya tenía escrita: lo que no puede faltar es la respuesta. El
 * aviso le escribe al barbero, que casi nunca tiene la ventana de 24 h abierta
 * (`restricciones-whatsapp.md`): fuera de la ventana Meta exige una plantilla
 * aprobada —código `131047`, y las plantillas son de la 006—, así que **fallar
 * es lo esperable en el piloto**. Si eso volteara el ciclo, el job reintentaría
 * y le volvería a mandar la tarjeta a un cliente que ya quedó mudo por 12 h, y
 * encima el ciclo quedaría registrado como ERROR_INTERNO cuando la derivación
 * salió perfecta. Lo mismo vale para la transcripción: no la lee nadie en la
 * spec 001, así que no vale una respuesta.
 */
/**
 * La segunda vuelta: línea → redacción → guardia → techo (RF-3.1 a RF-3.3).
 *
 * Devuelve **qué pasó**: el borrador que va a reemplazar al molde, o alguna de
 * las cinco formas de que salga el molde, que son todas normales —el mensaje
 * correcto ya está compuesto, así que no hace falta construir nada para caer—.
 *
 * Hasta R24 devolvía `string | null`, y desde afuera eso no alcanzaba: *no se
 * intentó* y *se intentó y se descartó* eran el mismo `null`, y son justo los dos
 * casos que RF-7.3 necesita separar. El `ms` existe solo donde se gastó una
 * llamada, por la misma razón por la que la columna es opcional.
 *
 * El orden es el del pseudocódigo del plan y no es arbitrario:
 *
 * 1. **La línea primero** (R13), porque es pura y gratis: si el mensaje lo
 *    escribe el código, no hay que gastar una llamada para enterarse. Es lo que
 *    hace que un mensaje con botones no cueste ni un token.
 * 2. **La redacción después**, con su presupuesto propio (R18, R19).
 * 3. **El guardia al final** (R16), sobre el borrador y contra **los mismos
 *    hechos** que se le pasaron. Esta es la línea que sostiene el principio 3 de
 *    la constitución: lo que el cliente lee no afirma un dato que nadie
 *    calculó. Es código y no prompt, y por eso se puede verificar.
 * 4. **El techo**, lo último porque es lo más barato de los dos rechazos y el
 *    menos informativo: un borrador larguísimo que además inventa un precio
 *    conviene que se registre por lo que inventó.
 *
 * **Nada de acá puede tirar.** El `try` no es por el redactor —R19 no tira
 * nunca— sino por lo que el adaptador hace adentro: leer la base para armar el
 * prompt. Una caída de Postgres en ese punto mandaría al ciclo al `catch`, que
 * le contestaría al cliente *"se me complicó algo"* **teniendo el mensaje
 * correcto en la mano**. Eso sería perder una respuesta buena por el tono.
 *
 * **Y no es una decisión** (R21, el invariante que esta spec podía romper). La
 * racha cuenta `decision.tipo === 'respuesta'`, o sea *otra llamada al modelo que
 * devuelve texto*, que es exactamente lo que es esto. Si la redacción entrara por
 * ese camino, **cada función que corre bien sumaría una repregunta** y toda
 * conversación terminaría derivada a una persona a los `maxRepreguntas` ciclos,
 * sin que nada falle y con el cliente leyendo respuestas correctas. Dos cosas lo
 * sostienen, y conviene saber cuál es cuál:
 *
 * - **Esta función no puede contar**: no recibe la base ni el id de la
 *   conversación, así que no tiene con qué. Es el mismo recurso que
 *   `MensajeClasificable`, que no recibe el texto (R13): lo que no está en la
 *   firma no se usa por descuido.
 * - **El ciclo no toca `decision` con el borrador**: le cambia el `texto` al
 *   mensaje y nada más. Esta es la mitad que la firma no puede garantizar, y es
 *   la que más importa, porque el reinicio de la racha cuelga de
 *   `decision.tipo`. Y es menos obvia de lo que parece: un conteo de más en la
 *   redacción lo borra el reinicio del **mismo** ciclo —medido en R21—, así
 *   que el daño no viene de sumar sino de **quedarse sin el reinicio**.
 *
 * Las tres propiedades están medidas en `tests/conversation/orchestrator.test.ts`.
 */
/**
 * Cuánto tardó **una llamada**, y nada más que ella.
 *
 * Existe para que el número no pueda crecer por descuido: lo que se mide es lo
 * que está adentro del paréntesis, así que no hay forma de que al tiempo de la
 * decisión se le pegue lo que tardaron la base o el historial. Es el mismo
 * recurso que las firmas de R13 y R21 —lo que no se recibe no se usa—, aplicado
 * a un reloj.
 *
 * La segunda vuelta se cronometra sola y no con esto: necesita el `ms` también
 * cuando la llamada **tira**, y eso no cabe en un valor devuelto.
 */
async function cronometrar<T>(llamada: () => Promise<T>): Promise<{ valor: T; ms: number }> {
  const arranque = Date.now();
  const valor = await llamada();

  return { valor, ms: Date.now() - arranque };
}

type LoQuePasoConLaRedaccion =
  | { fue: 'sin_redactor' }
  | { fue: 'determinista' }
  | { fue: 'usada'; borrador: string; ms: number }
  | { fue: 'descartada'; ms: number };

async function segundaVuelta(
  redactar: Redaccion | undefined,
  mensaje: MensajeAlCliente,
  contexto: ContextoDelAgente,
): Promise<LoQuePasoConLaRedaccion> {
  if (redactar === undefined) return { fue: 'sin_redactor' };
  if (esDeterminista(mensaje)) return { fue: 'determinista' };

  // La línea ya garantizó que hay hechos —su término 4 es justamente *"sin
  // hechos no hay nada que redactar"* (RF-4.5)—, así que esto no puede pasar.
  // Está para el tipo, y si alguna vez pasara, sale el molde.
  const hechos = mensaje.datos;
  if (hechos === undefined) return { fue: 'determinista' };

  // El reloj arranca acá y no antes: lo de arriba es puro y gratis, y meterlo
  // adentro de la medición haría que el número diga algo distinto de *cuánto
  // tarda la llamada al modelo*, que es lo único que se puede sacar.
  const arranque = Date.now();
  let borrador: string | null;
  try {
    borrador = await redactar({ resultado: mensaje.resultado, hechos }, contexto);
  } catch (error) {
    console.warn(
      `[orchestrator] la segunda vuelta falló (${mensaje.resultado}); sale el molde`,
      error,
    );
    // Descartada y no *no se intentó*: el tiempo se gastó igual, y una redacción
    // que falla seguido tiene que verse en la columna.
    return { fue: 'descartada', ms: Date.now() - arranque };
  }
  const ms = Date.now() - arranque;

  if (borrador === null) return { fue: 'descartada', ms };

  const veredicto = fidelidad(borrador, hechos);
  if (veredicto.veredicto === 'falla') {
    // Las claves y no el borrador: alcanzan para saber qué afirmó sin respaldo
    // —`precio:25000`— y no arrastran a un log el nombre de nadie.
    console.warn(
      `[orchestrator] el borrador afirma datos que no están en los hechos ` +
        `(${veredicto.sinRespaldo.join(', ')}); sale el molde`,
    );
    return { fue: 'descartada', ms };
  }

  if (borrador.length > TECHO_DE_CARACTERES_DE_LA_REDACCION) {
    console.warn(
      `[orchestrator] el borrador mide ${borrador.length} caracteres y el techo es ` +
        `${TECHO_DE_CARACTERES_DE_LA_REDACCION}; sale el molde`,
    );
    return { fue: 'descartada', ms };
  }

  return { fue: 'usada', borrador, ms };
}

/**
 * El reparto, armado en un solo lugar.
 *
 * Que lo arme una función y no cada `registrar` es lo que hace que la fila y lo
 * que se devuelve sean el mismo objeto: si se calcularan dos veces, podrían
 * diferir, y una medición de latencia que difiere de la guardada no sirve para
 * decidir nada.
 */
function latenciasDelCiclo(datos: {
  decisionMs: number | null;
  redaccion: LoQuePasoConLaRedaccion | null;
  cicloMs: number;
}): LatenciasDelCiclo {
  const { redaccion } = datos;

  return {
    decisionMs: datos.decisionMs,
    // Solo donde hubo llamada. Un cero acá diría *tardó nada* en vez de *no
    // hubo*, y es el sentido en el que un promedio de latencia no puede mentir.
    redaccionMs: redaccion !== null && 'ms' in redaccion ? redaccion.ms : null,
    // `sin_redactor` se registra vacío a propósito: el despliegue sin segunda
    // vuelta —y el simulador con el maniquí— es la línea base contra la que se
    // compara el costo de esta spec, y tiene que quedar distinguible de *se
    // intentó y no se usó*.
    redaccion: redaccion === null || redaccion.fue === 'sin_redactor' ? null : redaccion.fue,
    cicloMs: datos.cicloMs,
  };
}

/**
 * Los hechos de una respuesta directa, que hoy son los del atajo de la lista.
 *
 * **Por qué la consulta vive acá y no en `shortcuts.ts`.** La regla 1 de ese
 * archivo es que `resolverAtajo` no recibe la base, no consulta y no espera a
 * nadie: eso es lo que le deja contestar en menos de 200 ms. Pero RF-4.4 pide
 * que el precio y la duración del servicio tocado estén en los hechos, y esos
 * dos datos están en Postgres y en ningún otro lado —el historial guarda el
 * título de la fila, no su precio—. Así que el atajo entrega el `id` y el
 * ciclo, que ya tiene la base abierta, hace la consulta.
 *
 * **Lo que eso cuesta**: el atajo pasó a hacer una consulta por `id` indexado
 * antes de contestar. El tope de T45 sigue midiendo `resolverAtajo`, que no
 * cambió; lo que creció es el camino completo, y es el precio de que ese
 * mensaje pueda nombrar el precio.
 *
 * El `where` lleva la barbería además del `id`, igual que los ejecutores: un
 * `id` arrastrado de otra conversación no se puede leer ni siendo el exacto.
 * Si no hay fila —desactivado, de otro inquilino, inventado— no hay hechos, y
 * el mensaje queda del lado determinista, que es RF-4.5.
 */
async function hechosDeLaRespuesta(
  db: BaseDeBienvenida,
  barberiaId: string,
  decision: { servicioId?: string },
): Promise<DatosDeLaLlamada | undefined> {
  if (decision.servicioId === undefined) return undefined;

  const servicio = await db.servicio.findFirst({
    where: { id: decision.servicioId, barberiaId, activo: true },
    select: { nombre: true, precio: true, duracionMin: true },
  });

  return datosDelAtajo(
    servicio === null
      ? null
      : {
          nombre: servicio.nombre,
          precio: servicio.precio.toNumber(),
          duracionMin: servicio.duracionMin,
        },
  );
}

async function volcar(
  db: BaseDeTranscripciones,
  datos: { barberiaId: string; conversacionId: string; mensajes: EntradaDelHistorial[] },
): Promise<void> {
  try {
    await volcarTranscripcion(db, { ...datos, motivo: MOTIVO_DERIVACION });
  } catch (error) {
    console.warn('[orchestrator] no se pudo guardar la transcripción de la derivación', error);
  }
}

/** El mensaje que, además, va a otro número. Ver `volcar` para el por qué del catch. */
async function avisarAlOtro(enviar: Enviar, aviso: AvisoAParte | undefined): Promise<void> {
  if (aviso === undefined) return;

  try {
    await enviar(aviso.telefono, aviso.mensaje);
  } catch (error) {
    console.warn('[orchestrator] no se le pudo avisar al barbero de la derivación', error);
  }
}

/**
 * La lista de servicios abajo del saludo (T52l): devuelve el texto que salió, o
 * `null` si este ciclo no llevaba lista o si no se pudo mandar.
 *
 * Best-effort, y por el mismo motivo que `volcar`: lo que no puede faltar es la
 * respuesta. Si la consulta o el envío fallan, el cliente se queda con el
 * saludo —que es exactamente lo que tenía antes de T52l— y el ciclo sigue
 * siendo un éxito. Dejarlo propagar le mandaría un "se me complicó algo" a
 * alguien que ya leyó su respuesta, y haría que el job reintente un mensaje que
 * ya salió.
 */
async function mandarElCatalogo(
  db: BaseDeBienvenida,
  enviar: Enviar,
  telefono: string,
  ciclo: CicloDelSaludo,
): Promise<string | null> {
  try {
    const catalogo = await catalogoDelSaludo(db, ciclo);
    if (catalogo === null) return null;

    await enviar(telefono, catalogo);
    return catalogo.texto;
  } catch (error) {
    console.warn('[orchestrator] no se pudo mandar la lista de servicios del saludo', error);
    return null;
  }
}

/**
 * El contador de RF-6.2, una vez que se sabe qué pasó: una función que corrió
 * **corta la racha** —y desde T52r también una fila tocada, que avanza igual—,
 * y una función que no se ejecutó por argumentos inválidos la
 * suma —el cliente recibió una repregunta igual, y de quién es la culpa no es
 * algo que él vea—. Las repreguntas del modelo ya se contaron antes de
 * ejecutar: ahí había que decidir si se derivaba en vez de contestar.
 *
 * El reinicio llega gratis cuando la derivación la armó el contador, y hace
 * falta: la sesión de Redis dura 48 h deslizantes y la derivación 12 h, así que
 * un contador que quedara en el tope volvería a derivar al instante en cuanto
 * la derivación se levante.
 *
 * Best-effort y por `volcar`: si esta escritura volteara el ciclo, el job
 * reintentaría y le mandaría otra vez el mensaje a un cliente que ya lo tiene.
 */
async function ajustarRacha(
  db: BaseDelCiclo,
  conversacionId: string,
  ciclo: { decision: DecisionDelAgente; resultado: string; repreguntas: number },
): Promise<void> {
  // Avanzar es una función que corrió o una fila tocada (T52r): el tope es de
  // intercambios **seguidos** sin avanzar, y un toque de fila es exactamente lo
  // que el contador quiere ver. La `respuesta` del atajo llega acá con
  // `resultado` en `ok`, nunca con el de argumentos inválidos —ese código lo
  // pone el ejecutor—, así que cae sola en la rama del reinicio.
  const avanzo = ciclo.decision.tipo === 'funcion' || ciclo.decision.origen === 'atajo';
  if (!avanzo) return;

  try {
    if (ciclo.resultado === RESULTADO_ARGUMENTOS_INVALIDOS) {
      await contarRepregunta(db, conversacionId);
    } else if (ciclo.repreguntas > 0) {
      await reiniciarRepreguntas(db, conversacionId);
    }
  } catch (error) {
    console.warn('[orchestrator] no se pudo ajustar el contador de repreguntas', error);
  }
}

/**
 * La fila de `EventoAgente`. Lo que se guarda es **qué decidió el agente**, no
 * qué se charló: el texto de la conversación vive en Redis y vence a las 48 h
 * (RNF-6).
 */
async function registrar(
  db: BaseDelCiclo,
  datos: {
    barberiaId: string;
    conversacionId: string;
    decision: DecisionDelAgente | null;
    resultado: string;
    latencias: LatenciasDelCiclo;
    /**
     * El nombre con el que queda registrado, cuando no sale de la decisión.
     * Lo usa el corte del mensaje atrasado, que contesta sin que nadie decida.
     */
    funcion?: string;
  },
) {
  const { decision } = datos;

  return db.eventoAgente.create({
    data: {
      barberiaId: datos.barberiaId,
      conversacionId: datos.conversacionId,
      funcion: datos.funcion ?? nombreDeLaFuncion(decision),
      argumentos: decision?.tipo === 'funcion' ? decision.argumentos : Prisma.DbNull,
      resultado: datos.resultado,
      // Si todavía no había decisión, el origen es el del maniquí que tampoco
      // llegó a existir: se registra como del modelo, que es quien iba a decidir.
      origen: decision?.origen ?? 'claude',
      latenciaMs: datos.latencias.cicloMs,
      latenciaDecisionMs: datos.latencias.decisionMs,
      latenciaRedaccionMs: datos.latencias.redaccionMs,
      redaccion: datos.latencias.redaccion,
    },
    select: { id: true },
  });
}

function nombreDeLaFuncion(decision: DecisionDelAgente | null): string {
  if (decision === null) return FUNCION_SIN_DECISION;

  return decision.tipo === 'funcion' ? decision.funcion : FUNCION_RESPUESTA_DIRECTA;
}
