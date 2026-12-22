import type { MensajeEntranteNormalizado } from '../types';
import { telefonoCanonico } from '../webhook/telefono';

/**
 * Lo que entra al simulador: los argumentos del arranque y cada línea tecleada.
 *
 * Es el lado del borde que en producción hace Meta. El simulador **no es un
 * segundo camino**: arma el mismo `MensajeEntranteNormalizado` que devuelve el
 * parser del webhook (T21) y lo mete por el mismo lugar, así que de acá para
 * adentro nadie sabe de dónde vino el mensaje (D16).
 *
 * Todo este archivo es puro, y eso es a propósito: la consola y el readline
 * viven en `cli.ts`, que es cableado y no se prueba, igual que `src/index.ts`.
 */

/**
 * De dónde dice venir un mensaje del simulador.
 *
 * En un webhook de verdad esto es el `phone_number_id` con el que se resuelve la
 * barbería. Acá la barbería la elige quien arranca el simulador, así que el
 * valor no se usa para enrutar nada; está para que una fila sospechosa en los
 * logs se pueda rastrear hasta acá.
 */
export const PHONE_NUMBER_ID_SIMULADO = 'simulador';

/** Distingue en Redis lo que dejó el simulador de lo que llegó de Meta. */
export const PREFIJO_ID_SIMULADO = 'sim-';

/**
 * El cliente con el que se conversa si no se pide otro. Es un número de prueba
 * evidente, ya en forma canónica, y no sale de la base: no es configuración de
 * la barbería (RNF-3) sino con quién habla el que está probando.
 */
export const TELEFONO_POR_DEFECTO = '543410000000';

/**
 * Los tipos de mensaje que no se pueden leer, con el nombre que les pone Meta.
 *
 * El comando es en español porque lo tipea una persona; el `tipoOriginal` tiene
 * que ser el de Meta, porque termina en un log y en el mensaje de "por ahora
 * solo por texto" y ahí no puede decir algo que un webhook real no diría.
 */
const TIPOS_NO_SOPORTADOS: Record<string, string> = {
  '/audio': 'audio',
  '/imagen': 'image',
  '/sticker': 'sticker',
};

export const TEXTO_AYUDA = [
  'Escribí cualquier cosa y el agente la contesta. Los comandos son:',
  '',
  '  /ayuda                      esta lista',
  '  /salir                      cortar la conversación',
  '  /audio, /imagen, /sticker   un mensaje que el agente no puede leer',
  '  /boton <id> [título]        tocar un botón (lo que resuelve T45)',
  '  /lista <id> [título]        elegir una fila de una lista',
  '',
  'Para mandarle al agente un texto que empieza con barra, poné dos: //ayuda.',
].join('\n');

/** Lo que se puede pedir al arrancar. */
export interface OpcionesDelSimulador {
  /** `null` cuando no se eligió: se usa la única barbería que haya. */
  barberiaId: string | null;
  /** El cliente con el que se conversa, en forma canónica. */
  telefono: string;
  /**
   * Hablar con el modelo de verdad en vez de con el maniquí de T29.
   *
   * Apagado por omisión, y es la decisión importante de esta opción: cada
   * mensaje con el modelo real cuesta tokens y segundos, así que gastar tiene
   * que ser algo que se pide, no lo que pasa por distraerse. Encendido, el
   * simulador necesita `ANTHROPIC_API_KEY`.
   */
  claude: boolean;
  /**
   * Correr el conjunto de evaluación de T50 en vez de abrir la consola (T51).
   *
   * **No implica `--claude`**, y es a propósito: con el maniquí el lote corre
   * gratis y da un número bajísimo —decide siempre lo mismo—, que es
   * exactamente lo que hace falta para probar la plomería sin gastar. Medir
   * RF-6.7 de verdad es `--lote --claude`.
   */
  lote: boolean;
  /**
   * Cuál de los dos conjuntos corre `--lote` (A7 de la 002).
   *
   * `mapeo` es el de T50, con el que se mide RF-6.7 de la 001, y es el de
   * siempre. `no-voy-a-poder` son las 30 redacciones de RF-1.1 (D10).
   *
   * **Van separados y no todos juntos**: el porcentaje de T50 está publicado
   * —84,2 % sobre 38 casos— y sumarle 30 lo movería, con lo cual dejaría de
   * poder compararse con lo que se midió el 2026-11-07. Son dos preguntas y se
   * cuentan por separado.
   */
  corpus: NombreDeCorpus;
}

/** Los conjuntos que `--lote` sabe correr. */
export const CORPUS_DISPONIBLES = ['mapeo', 'no-voy-a-poder'] as const;

export type NombreDeCorpus = (typeof CORPUS_DISPONIBLES)[number];

function esNombreDeCorpus(valor: string): valor is NombreDeCorpus {
  return (CORPUS_DISPONIBLES as readonly string[]).includes(valor);
}

export type LecturaDeArgumentos =
  { ok: true; opciones: OpcionesDelSimulador } | { ok: false; error: string };

/**
 * Qué hacer con una línea.
 *
 * Unión discriminada y no un mensaje que a veces viene vacío: `cli.ts` tiene
 * que mirar el `tipo` y no puede olvidarse de un caso.
 */
export type AccionDelSimulador =
  | { tipo: 'mensaje'; mensaje: MensajeEntranteNormalizado }
  | { tipo: 'ayuda' }
  | { tipo: 'salir' }
  /** Una línea vacía: no se le manda nada al agente. */
  | { tipo: 'nada' }
  | { tipo: 'error'; texto: string };

export function interpretarArgumentos(argv: string[]): LecturaDeArgumentos {
  let barberiaId: string | null = null;
  let telefono = TELEFONO_POR_DEFECTO;
  let claude = false;
  let lote = false;
  let corpus: NombreDeCorpus = 'mapeo';

  for (let i = 0; i < argv.length; i += 1) {
    const opcion = argv[i];

    if (opcion === '--claude') {
      claude = true;
      continue;
    }

    if (opcion === '--lote') {
      lote = true;
      continue;
    }

    if (opcion === '--corpus') {
      const valor = valorDe(argv, i);
      if (valor === null) return { ok: false, error: faltaElValor(opcion) };
      if (!esNombreDeCorpus(valor)) {
        return {
          ok: false,
          error:
            `No conozco el corpus \`${valor}\`. Los que hay son ` +
            `${CORPUS_DISPONIBLES.map((nombre) => `\`${nombre}\``).join(' y ')}.`,
        };
      }
      corpus = valor;
      i += 1;
      continue;
    }

    if (opcion === '--barberia' || opcion === '-b') {
      const valor = valorDe(argv, i);
      if (valor === null) return { ok: false, error: faltaElValor(opcion) };
      barberiaId = valor;
      i += 1;
      continue;
    }

    if (opcion === '--telefono' || opcion === '-t') {
      const valor = valorDe(argv, i);
      if (valor === null) return { ok: false, error: faltaElValor(opcion) };
      try {
        // En el borde y una sola vez, igual que el parser (D12). Si saliera
        // crudo de acá, la conversación quedaría guardada con una clave que
        // ningún otro camino del sistema puede volver a encontrar.
        telefono = telefonoCanonico(valor);
      } catch (error) {
        return { ok: false, error: `El teléfono no se puede usar: ${mensajeDe(error)}` };
      }
      i += 1;
      continue;
    }

    return {
      ok: false,
      error:
        `No entiendo el argumento \`${opcion}\`. Las opciones son ` +
        '`--telefono <número>` (con quién escribís), `--barberia <id>`, ' +
        '`--claude` (hablar con el modelo de verdad, que cuesta tokens) y ' +
        '`--lote` (correr el conjunto de evaluación en vez de conversar), que acepta ' +
        '`--corpus <nombre>`.',
    };
  }

  return { ok: true, opciones: { barberiaId, telefono, claude, lote, corpus } };
}

/**
 * El id con el que se deduplican los mensajes, uno por cada uno que se manda.
 *
 * Lleva el momento del arranque además del contador porque el id es la clave de
 * deduplicación del historial (T24) y esa clave vive 48 horas: un contador que
 * empieza de cero en cada `npm run simular` haría que el primer mensaje del
 * segundo arranque se descarte como repetido, y el simulador se quedaría callado
 * sin que se vea por qué.
 */
export function generadorDeIds(arranque: number = Date.now()): () => string {
  let enviados = 0;

  return () => {
    enviados += 1;
    return `${PREFIJO_ID_SIMULADO}${arranque.toString(36)}-${enviados}`;
  };
}

export function interpretarLinea(
  linea: string,
  contexto: { telefono: string; waMessageId: string },
): AccionDelSimulador {
  const limpia = linea.trim();

  if (limpia === '') return { tipo: 'nada' };

  // Dos barras mandan una: sin escape no habría forma de escribirle al agente
  // un texto que arranque con `/`.
  if (limpia.startsWith('//')) return mensajeDeTexto(limpia.slice(1), contexto);
  if (!limpia.startsWith('/')) return mensajeDeTexto(limpia, contexto);

  const comando = limpia.split(/\s+/)[0].toLowerCase();
  const resto = limpia.slice(comando.length).trim();

  if (comando === '/salir') return { tipo: 'salir' };
  if (comando === '/ayuda') return { tipo: 'ayuda' };

  const tipoOriginal = TIPOS_NO_SOPORTADOS[comando];
  if (tipoOriginal !== undefined) {
    return { tipo: 'mensaje', mensaje: { ...base(contexto), tipo: 'no_soportado', tipoOriginal } };
  }

  if (comando === '/boton' || comando === '/lista') {
    if (resto === '') {
      return {
        tipo: 'error',
        texto: `\`${comando}\` necesita el id de la respuesta: \`${comando} confirmar\`.`,
      };
    }

    const idRespuesta = resto.split(/\s+/)[0];
    // El título es decorativo —lo que decide es el id (T21)—, así que si no se
    // escribe uno alcanza con el id para que se vea algo en el historial.
    const titulo = resto.slice(idRespuesta.length).trim() || idRespuesta;

    return {
      tipo: 'mensaje',
      mensaje: {
        ...base(contexto),
        tipo: comando === '/boton' ? 'boton' : 'lista',
        idRespuesta,
        titulo,
      },
    };
  }

  return { tipo: 'error', texto: `No conozco \`${comando}\`. \`/ayuda\` lista los comandos.` };
}

/** De dónde salen las líneas. Lo que cumple `readline.Interface`, y nada más. */
export interface FuenteDeLineas {
  on(evento: string, escucha: (linea: string) => void): unknown;
}

/**
 * Las líneas de a una, en orden y sin perder ninguna.
 *
 * Hace falta porque atender una línea es `await`: hay que hablar con Redis, con
 * Postgres y —desde T34— con Claude. Mientras eso pasa, `readline` sigue
 * emitiendo `line` por cada línea que ya tenía leída del stream, y las que se
 * emiten sin nadie esperándolas **se pierden**. Con una terminal no se nota,
 * porque la persona espera la respuesta antes de escribir; con un `stdin`
 * redirigido —así se prueba el simulador, y así va a correr la suite de
 * evaluación de T51— llegan todas de golpe y se contestaría solo la primera.
 *
 * Devuelve `null` cuando la fuente se cerró y no quedó nada: Ctrl+C, Ctrl+D o el
 * final del archivo.
 *
 * Sirve a **un solo lector a la vez**, que es como se usa: el bucle pide una
 * línea, la atiende y pide la siguiente. Dos llamadas en paralelo dejarían a la
 * primera esperando para siempre, y sostener varias esperas sería una lista de
 * pendientes que nadie pidió.
 */
export function lectorDeLineas(fuente: FuenteDeLineas): () => Promise<string | null> {
  const guardadas: string[] = [];
  let cerrada = false;
  let despertar: (() => void) | null = null;

  const avisar = () => {
    const quienEspera = despertar;
    despertar = null;
    quienEspera?.();
  };

  fuente.on('line', (linea) => {
    guardadas.push(linea);
    avisar();
  });

  fuente.on('close', () => {
    cerrada = true;
    avisar();
  });

  return async () => {
    for (;;) {
      const linea = guardadas.shift();
      if (linea !== undefined) return linea;
      if (cerrada) return null;

      await new Promise<void>((listo) => {
        despertar = listo;
      });
    }
  };
}

/** Con qué barbería se conversa: la pedida, o la única que haya. */
export type EleccionDeBarberia<T> = { ok: true; barberia: T } | { ok: false; error: string };

export function elegirBarberia<T extends { id: string; nombre: string }>(
  barberias: T[],
  pedida: string | null,
): EleccionDeBarberia<T> {
  if (barberias.length === 0) {
    return {
      ok: false,
      error: 'No hay ninguna barbería en la base. Cargá los datos con `npm run prisma:seed`.',
    };
  }

  if (pedida !== null) {
    const barberia = barberias.find((candidata) => candidata.id === pedida);

    return barberia === undefined
      ? {
          ok: false,
          error: `No hay ninguna barbería con el id \`${pedida}\`.\n${listar(barberias)}`,
        }
      : { ok: true, barberia };
  }

  if (barberias.length > 1) {
    return {
      ok: false,
      error: `Hay más de una barbería: elegí con \`--barberia <id>\`.\n${listar(barberias)}`,
    };
  }

  return { ok: true, barberia: barberias[0] };
}

function base({ telefono, waMessageId }: { telefono: string; waMessageId: string }) {
  // `enviadoEn` es ahora, y no `null`: el que escribe en la consola acaba de
  // escribir. Con la hora puesta, el camino del mensaje atrasado (T52c) queda
  // inerte acá, que es lo correcto —en una consola no hay reintentos de Meta—,
  // y el simulador sigue armando el mismo tipo que el parser (D16).
  return {
    phoneNumberId: PHONE_NUMBER_ID_SIMULADO,
    waMessageId,
    telefono,
    enviadoEn: new Date(),
  };
}

function mensajeDeTexto(
  texto: string,
  contexto: { telefono: string; waMessageId: string },
): AccionDelSimulador {
  return { tipo: 'mensaje', mensaje: { ...base(contexto), tipo: 'texto', texto } };
}

function valorDe(argv: string[], i: number): string | null {
  const valor = argv[i + 1];

  // Un valor que arranca con guion es la opción siguiente: lo que falta es el
  // valor de esta.
  return valor === undefined || valor.startsWith('-') ? null : valor;
}

function faltaElValor(opcion: string): string {
  return `A \`${opcion}\` le falta el valor.`;
}

function listar(barberias: { id: string; nombre: string }[]): string {
  return barberias.map(({ id, nombre }) => `  ${id}  ${nombre}`).join('\n');
}

function mensajeDe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
