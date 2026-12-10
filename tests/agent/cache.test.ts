import { describe, expect, it } from 'vitest';
import {
  conElCorteDelCache,
  CORTE_DEL_CACHE,
  MINIMO_DEL_CACHE_TOKENS,
} from '../../src/agent/cache';
import {
  armarSystemPrompt,
  elPromptEstatico,
  bloquesEstaticos,
} from '../../src/agent/systemPrompt';
import { HERRAMIENTAS } from '../../src/agent/tools';
import { BARBERIA_DEL_CORPUS, SERVICIOS_DEL_CORPUS } from '../../src/eval/situaciones';

/**
 * Dónde se puede poner el corte del caché, y dónde no (R25, RNF-4).
 *
 * **Lo que este archivo fija es sobre todo una imposibilidad**, y es el
 * hallazgo de la tarea: el caché exige que el prefijo sea **idéntico hasta el
 * bloque marcado**, y el prompt de hoy tiene el reloj en el segundo bloque. O
 * sea que del `system` no se puede cachear nada sin **reordenarlo**, y
 * reordenar el prompt es una decisión que R22 dejó anotada para acá y que pasa
 * por el juez, no por un refactor.
 *
 * Lo que sí se puede cachear hoy, sin tocar una palabra, son **las
 * herramientas**: el prefijo se arma en el orden `tools` -> `system` ->
 * `messages`, así que un corte en la última herramienta cachea las ocho sin
 * depender de nada que cambie. Eso es lo que esta tarea activa y mide.
 *
 * Todo puro: acá no se llama a nadie. Lo que cuesta plata es la medición.
 */

const DATOS = {
  barberia: BARBERIA_DEL_CORPUS,
  servicios: SERVICIOS_DEL_CORPUS.map((servicio) => ({
    id: servicio.id,
    nombre: servicio.nombre,
    precio: 19000,
    duracionMin: 40,
    categoria: servicio.categoria,
  })),
};

/** Un instante cualquiera: lo que importa es que el prompt lo lleve adentro. */
const AHORA = new Date('2026-12-10T18:00:00.000Z');

describe('el corte del caché en las herramientas', () => {
  it('va en la última y en ninguna otra', () => {
    const conCorte = conElCorteDelCache(HERRAMIENTAS);

    expect(conCorte).toHaveLength(HERRAMIENTAS.length);
    expect(conCorte[conCorte.length - 1]?.cache_control).toEqual(CORTE_DEL_CACHE);
    for (const herramienta of conCorte.slice(0, -1)) {
      expect(herramienta.cache_control).toBeUndefined();
    }
  });

  it('un solo corte, aunque la API permita cuatro', () => {
    // Marcar cada herramienta no agrega prefijo: el prefijo es **acumulativo**
    // hasta el bloque marcado, así que el corte de la última ya cubre a las
    // ocho. Los otros tres cortes quedan libres para el día que el `system`
    // sea cacheable.
    const cortes = conElCorteDelCache(HERRAMIENTAS).filter(
      (herramienta) => herramienta.cache_control !== undefined,
    );

    expect(cortes).toHaveLength(1);
  });

  it('y no le cambia nada más a ninguna herramienta', () => {
    // Esto no es prolijidad: un cambio en el **nombre, la descripción o el
    // esquema** de cualquier herramienta invalida el caché de las herramientas,
    // del system y de los mensajes. El corte tiene que ser lo único que entra.
    const conCorte = conElCorteDelCache(HERRAMIENTAS);

    expect(conCorte.map(({ cache_control: _corte, ...resto }) => resto)).toEqual(
      HERRAMIENTAS.map((herramienta) => ({ ...herramienta })),
    );
  });

  it('el corte es el efímero, que es el único tipo que existe', () => {
    expect(CORTE_DEL_CACHE).toEqual({ type: 'ephemeral' });
  });
});

describe('por qué el system no se puede cachear como está', () => {
  it('el prompt de hoy no empieza por lo estático', () => {
    // **El test que explica la tarea.** `elPromptEstatico` existe desde R22 y
    // es exactamente lo que habría que cachear; no es un prefijo del prompt que
    // se manda, porque el reloj va segundo. Un corte después de lo estático
    // mandaría un prefijo distinto en cada llamada y el caché nunca pegaría:
    // la API no avisa, simplemente cobra todo a precio de entrada.
    const prompt = armarSystemPrompt({ ...DATOS, ahora: AHORA });

    expect(prompt.startsWith(elPromptEstatico(DATOS))).toBe(false);
  });

  it('y lo que lo rompe es el reloj, en el segundo bloque', () => {
    const prompt = armarSystemPrompt({ ...DATOS, ahora: AHORA });
    const { persona, servicios } = bloquesEstaticos(DATOS);

    expect(prompt.startsWith(persona)).toBe(true);
    // Entre la persona y los servicios hay un bloque, y es el que cambia a cada
    // minuto: con eso adentro, el prefijo estático es solo la persona.
    expect(prompt.indexOf('AHORA')).toBeLessThan(prompt.indexOf(servicios));
  });

  it('dos llamadas separadas por un minuto no comparten prefijo', () => {
    // La prueba de que el problema es real y no teórico: el mismo cliente, la
    // misma barbería, un minuto después, y el prompt ya no es el mismo.
    const unMinutoDespues = new Date(AHORA.getTime() + 60_000);

    expect(armarSystemPrompt({ ...DATOS, ahora: AHORA })).not.toBe(
      armarSystemPrompt({ ...DATOS, ahora: unMinutoDespues }),
    );
  });

  it('pero lo estático sí es idéntico entre las dos', () => {
    // O sea que el material cacheable existe y está medido desde R22: lo único
    // que falta es que esté **al principio**. Es una decisión de orden del
    // prompt, no un problema del caché.
    expect(elPromptEstatico(DATOS)).toBe(elPromptEstatico(DATOS));
    expect(elPromptEstatico(DATOS).length).toBeGreaterThan(1_000);
  });
});

describe('el mínimo del caché', () => {
  it('está escrito con el número de haiku, que es el modelo de producción', () => {
    // 512 para `claude-haiku-5-5`. No es un detalle: con los 4.096 de haiku 4.5
    // nada de este repo llegaría al mínimo, y DT-10 suponía un mínimo alto. La
    // hipótesis era razonable y el número real la deja sin efecto.
    expect(MINIMO_DEL_CACHE_TOKENS).toBe(512);
  });
});
