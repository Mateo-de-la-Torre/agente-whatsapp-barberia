import type Anthropic from '@anthropic-ai/sdk';
import { ErrorDeClaude, type MensajesDeClaude } from '../agent/claude.client';
import type { Agente } from '../conversation/orchestrator';
import type { BarberiaDelMensaje } from '../conversation/remitente';
import type { PropuestaPendiente } from '../conversation/state';
import { NINGUNA_FUNCION, type CasoDeEvaluacion } from './casos';
import { armarContexto } from './contexto';

/**
 * El recorrido del conjunto de T50 contra el agente (T51, RF-6.7).
 *
 * Es lo único de la tarea que puede estar bien o mal por su cuenta, porque la
 * contabilidad no se ve: un porcentaje mal calculado sale igual de prolijo que
 * uno bien calculado. Por eso el agente entra por parámetro —ni un test de acá
 * llega a la red— y por eso los conteos viven en una función aparte.
 *
 * **Tres cubetas y no dos.** Un 429, un timeout o un corte de red no son el
 * modelo mapeando mal: contarlos como fallas haría que el número de RF-6.7
 * dependa de la calidad de la conexión. Van a `no_medido`, se dicen aparte con
 * su motivo, y los porcentajes salen sobre lo que sí se midió. La frontera está
 * en `ErrorDeClaude`: que el modelo pida una función que no existe es una falla
 * suya y cuenta como tal.
 */

export type Veredicto = 'acierto' | 'falla' | 'no_medido';

export interface ComparacionDeArgumentos {
  coinciden: boolean;
  esperados: Record<string, string | number | boolean>;
  recibidos: Record<string, unknown>;
}

export interface ResultadoDeUnCaso {
  id: string;
  texto: string;
  veredicto: Veredicto;
  /** Lo que el caso aceptaba. Viaja con el resultado para que el reporte lo diga. */
  esperadas: readonly string[];
  /** Por qué se esperaba eso, cuando el caso lo dejó escrito. */
  nota: string | null;
  /** El nombre de la función, el centinela, o `null` si no hubo decisión. */
  elegida: string | null;
  /**
   * Lo que contestó, cuando contestó con texto en vez de llamar a algo.
   *
   * Es el dato que hace falta para entender ese fallo: sin leerlo no se sabe si
   * repreguntó algo razonable o si contestó de memoria lo que tenía que salir
   * de una consulta, que es el modo de falla que T34 ya vio una vez.
   */
  respuesta: string | null;
  /**
   * El caso exige llamar a alguna herramienta.
   *
   * Es la lectura literal de RF-6.7 y se guarda acá porque el veredicto solo no
   * alcanza: un caso que acepta `ninguna_funcion` **no** entra, aunque además
   * acepte una herramienta, porque no llamar a nada ya le vale.
   */
  esperaFuncion: boolean;
  /** Por qué falló sin decidir, o por qué no se midió. */
  motivo: string | null;
  /** Solo cuando el caso los anota **y** el modelo llamó a una función. */
  argumentos: ComparacionDeArgumentos | null;
  latenciaMs: number | null;
}

export interface UsoDeTokens {
  entrada: number;
  salida: number;
  cacheEscrito: number;
  cacheLeido: number;
}

export interface ResultadoDelLote {
  /** El id del modelo, o `null` cuando corrió con el maniquí. */
  modelo: string | null;
  ahora: Date;
  casos: ResultadoDeUnCaso[];
  tokens: UsoDeTokens;
}

export interface PuertosDelLote {
  agente: Agente;
  barberia: BarberiaDelMensaje;
  /** El mismo para toda la corrida: dos casos no pueden caer en días distintos. */
  ahora: Date;
  modelo: string | null;
  /** Resuelta contra el seed por quien cablea, o `null` si no se pudo. */
  propuesta: PropuestaPendiente | null;
  /** Por qué no se pudo, para decirlo en vez de descontar casos en silencio. */
  motivoSinPropuesta: string | null;
  /** Qué tokens se llevan gastados. Lo pone `contandoTokens` cuando hay modelo. */
  tokens?: () => UsoDeTokens;
  /** Avisar por consola mientras corre: 38 llamadas en serie son más de un minuto. */
  avisar?: (resultado: ResultadoDeUnCaso, hechos: number, total: number) => void;
}

const SIN_TOKENS: UsoDeTokens = { entrada: 0, salida: 0, cacheEscrito: 0, cacheLeido: 0 };

export async function correrLote(
  casos: readonly CasoDeEvaluacion[],
  puertos: PuertosDelLote,
): Promise<ResultadoDelLote> {
  const resultados: ResultadoDeUnCaso[] = [];

  // De a uno y esperando: en paralelo lo único que se gana son segundos, y lo
  // que se pierde es el 429 que convierte casos en no medidos. El cliente del
  // SDK va con un reintento y 8 s de techo, calibrados para los 10 s de RNF-1
  // y no para una ráfaga de 38.
  for (const caso of casos) {
    const resultado = await correrUnCaso(caso, puertos);
    resultados.push(resultado);
    puertos.avisar?.(resultado, resultados.length, casos.length);
  }

  return {
    modelo: puertos.modelo,
    ahora: puertos.ahora,
    casos: resultados,
    tokens: puertos.tokens?.() ?? SIN_TOKENS,
  };
}

async function correrUnCaso(
  caso: CasoDeEvaluacion,
  puertos: PuertosDelLote,
): Promise<ResultadoDeUnCaso> {
  const base = {
    id: caso.id,
    texto: caso.texto,
    esperadas: caso.esperadas as readonly string[],
    nota: caso.nota ?? null,
    esperaFuncion: !(caso.esperadas as readonly string[]).includes(NINGUNA_FUNCION),
  };

  // Antes de gastar: preguntarle a un modelo que no sabe que hay un turno
  // esperando el sí si quiere confirmarlo es pedirle algo que no puede
  // resolver, y el token se paga igual.
  if (caso.requiere === 'propuesta' && puertos.propuesta === null) {
    return {
      ...base,
      veredicto: 'no_medido',
      elegida: null,
      respuesta: null,
      motivo: `el caso necesita una propuesta pendiente y no se pudo armar: ${
        puertos.motivoSinPropuesta ?? 'sin motivo'
      }`,
      argumentos: null,
      latenciaMs: null,
    };
  }

  const contexto = armarContexto(caso, {
    barberia: puertos.barberia,
    ahora: puertos.ahora,
    propuesta: puertos.propuesta,
  });

  const arranque = Date.now();
  try {
    const decision = await puertos.agente(contexto);
    const elegida = decision.tipo === 'funcion' ? decision.funcion : NINGUNA_FUNCION;

    return {
      ...base,
      veredicto: (caso.esperadas as readonly string[]).includes(elegida) ? 'acierto' : 'falla',
      elegida,
      respuesta: decision.tipo === 'respuesta' ? decision.texto : null,
      motivo: null,
      argumentos:
        decision.tipo === 'funcion'
          ? compararArgumentos(caso, elegida, decision.argumentos as Record<string, unknown>)
          : null,
      latenciaMs: Date.now() - arranque,
    };
  } catch (error) {
    const esDelModelo = error instanceof ErrorDeClaude;

    return {
      ...base,
      // `ErrorDeClaude` es siempre sobre lo que la API devolvió —una función
      // que no existe, argumentos con otra forma, un corte por max_tokens—,
      // nunca sobre el transporte. Perdonarlo sería regalarle un caso.
      veredicto: esDelModelo ? 'falla' : 'no_medido',
      elegida: null,
      respuesta: null,
      motivo: error instanceof Error ? error.message : String(error),
      argumentos: null,
      latenciaMs: Date.now() - arranque,
    };
  }
}

/**
 * Los argumentos anotados contra los que llegaron, y **nada más**.
 *
 * Parcial a propósito: el caso anota la clave que le interesa y el modelo puede
 * mandar otras. No mueve el porcentaje —RF-6.7 habla de mapear a una acción—,
 * pero `confirmado: false` en la primera llamada a `cancelar_turno` es la
 * diferencia entre avisar el cargo y cancelar sin avisarlo (RF-5.2).
 *
 * Y se compara **solo contra la herramienta de la que habla la anotación**: la
 * que el caso nombra en `argumentosDe`, o la única que acepta. Contra cualquier
 * otra, `confirmado` no existe y la diferencia sería inventada —el caso de
 * cancelar acepta que el modelo averigüe primero, y ahí no hay nada que
 * comparar—.
 */
function compararArgumentos(
  caso: CasoDeEvaluacion,
  llamada: string,
  recibidos: Record<string, unknown>,
): ComparacionDeArgumentos | null {
  const esperados = caso.argumentosEsperados;
  if (esperados === undefined) return null;
  if (llamada !== (caso.argumentosDe ?? caso.esperadas[0])) return null;

  return {
    coinciden: Object.entries(esperados).every(([clave, valor]) => recibidos[clave] === valor),
    esperados,
    recibidos,
  };
}

export interface Conteo {
  total: number;
  medidos: number;
  aciertos: number;
  fallas: number;
  noMedidos: number;
  /** Sobre los medidos. `null` cuando no se midió nada: un 0 % mentiría. */
  porcentajeGlobal: number | null;
  /** La lectura literal de RF-6.7: solo los casos donde hay que llamar a algo. */
  conFuncion: { medidos: number; aciertos: number; porcentaje: number | null };
  /** Los argumentos anotados, que se informan aparte. */
  argumentos: { comparados: number; coinciden: number };
}

export function contar(resultado: ResultadoDelLote): Conteo {
  const medidos = resultado.casos.filter((caso) => caso.veredicto !== 'no_medido');
  const aciertos = medidos.filter((caso) => caso.veredicto === 'acierto');

  const conFuncion = medidos.filter((caso) => caso.esperaFuncion);
  const aciertosConFuncion = conFuncion.filter((caso) => caso.veredicto === 'acierto');

  const comparados = resultado.casos.filter((caso) => caso.argumentos !== null);

  return {
    total: resultado.casos.length,
    medidos: medidos.length,
    aciertos: aciertos.length,
    fallas: medidos.length - aciertos.length,
    noMedidos: resultado.casos.length - medidos.length,
    porcentajeGlobal: porcentaje(aciertos.length, medidos.length),
    conFuncion: {
      medidos: conFuncion.length,
      aciertos: aciertosConFuncion.length,
      porcentaje: porcentaje(aciertosConFuncion.length, conFuncion.length),
    },
    argumentos: {
      comparados: comparados.length,
      coinciden: comparados.filter((caso) => caso.argumentos?.coinciden === true).length,
    },
  };
}

/** Con un decimal: redondear 89,5 a 90 sería cruzar el umbral de RF-6.7 de prepo. */
function porcentaje(parte: number, total: number): number | null {
  if (total === 0) return null;

  return Math.round((parte / total) * 1_000) / 10;
}

/**
 * Envuelve el puerto del SDK para sumar lo que gastó cada llamada.
 *
 * `claude.client.ts` descarta `usage` —no tiene dónde ponerlo: `Agente`
 * devuelve la decisión y nada más— y cambiarlo propagaría un campo de métricas
 * por todo el orquestador para que lo use una sola tarea. Como el cliente del
 * SDK entra por parámetro, el lote pasa un envoltorio y producción no se
 * entera.
 */
export function contandoTokens(real: MensajesDeClaude): {
  mensajes: MensajesDeClaude;
  total: () => UsoDeTokens;
} {
  const total: UsoDeTokens = { ...SIN_TOKENS };

  return {
    mensajes: {
      create: async (parametros: Anthropic.MessageCreateParamsNonStreaming) => {
        const respuesta = await real.create(parametros);

        total.entrada += respuesta.usage.input_tokens;
        total.salida += respuesta.usage.output_tokens;
        total.cacheEscrito += respuesta.usage.cache_creation_input_tokens ?? 0;
        total.cacheLeido += respuesta.usage.cache_read_input_tokens ?? 0;

        return respuesta;
      },
    },
    total: () => ({ ...total }),
  };
}

/**
 * Los tokens de dos clientes, sumados.
 *
 * Desde que el ciclo tiene dos vueltas, un mensaje cuesta **dos** llamadas y
 * cada una va por su cliente del SDK —presupuestos distintos, R18—. Mostrar
 * solo la primera escondería justo el número que falta medir (R24). Vive acá,
 * al lado de `contandoTokens`, porque la usan el simulador y el juez: cuando
 * era privada del simulador, el juez tuvo que copiarla.
 */
export function sumarUsos(primera: UsoDeTokens, segunda: UsoDeTokens): UsoDeTokens {
  return {
    entrada: primera.entrada + segunda.entrada,
    salida: primera.salida + segunda.salida,
    cacheEscrito: primera.cacheEscrito + segunda.cacheEscrito,
    cacheLeido: primera.cacheLeido + segunda.cacheLeido,
  };
}
