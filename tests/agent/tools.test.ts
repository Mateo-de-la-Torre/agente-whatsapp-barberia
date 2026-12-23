import { describe, expect, it } from 'vitest';
import {
  esNombreDeHerramienta,
  HERRAMIENTAS,
  HERRAMIENTAS_POR_NOMBRE,
  NOMBRES_DE_HERRAMIENTAS,
  type HerramientaDeClaude,
  type NombreDeHerramienta,
} from '../../src/agent/tools';

/**
 * Las ocho herramientas que ve Claude (sección 4 del plan).
 *
 * Este archivo es definición pura: no ejecuta nada, no toca la base y no llama
 * a la API. Lo que se prueba entonces son dos cosas distintas:
 *
 * 1. **El esquema que viaja al modelo.** Es lo único que el modelo lee para
 *    elegir una función y armar sus argumentos; un nombre mal escrito o una
 *    descripción vacía son una función que no se va a usar nunca, y no hay
 *    compilador que lo note.
 * 2. **El esquema que valida lo que el modelo devolvió.** Es el mismo objeto
 *    zod, y por eso no pueden divergir (D15). Acá se prueba qué entra y qué se
 *    rechaza antes de ejecutar.
 *
 * Los nombres y los parámetros se escriben **literales** en los tests, no
 * importados del módulo: contra la propia constante, cualquier cambio pasa.
 */

const NOMBRES_DEL_CONTRATO = [
  'registrar_nombre',
  'listar_servicios',
  'buscar_disponibilidad',
  'preparar_turno',
  'confirmar_turno',
  'consultar_turno',
  'cancelar_turno',
  'derivar_a_humano',
];

/** Lo que el backend inyecta y el modelo no puede pedir ni mencionar. */
const CLAVES_PROHIBIDAS = /^(barberia|cliente|turno)_?id$|^tel[eé]fono$|^wa_?id$/i;

function buscar(nombre: string): HerramientaDeClaude {
  const herramienta = HERRAMIENTAS.find((candidata) => candidata.name === nombre);
  if (herramienta === undefined) throw new Error(`no existe la herramienta ${nombre}`);

  return herramienta;
}

/** Todos los nombres de propiedad del esquema, a cualquier profundidad. */
function clavesDe(nodo: unknown): string[] {
  if (nodo === null || typeof nodo !== 'object') return [];

  const propiedades = (nodo as { properties?: unknown }).properties;
  const propias =
    propiedades !== null && typeof propiedades === 'object' ? Object.keys(propiedades) : [];

  return [...propias, ...Object.values(nodo).flatMap((hijo) => clavesDe(hijo))];
}

/**
 * Todo lo que el modelo lee de una herramienta: su descripción **y la de cada
 * argumento**, que es lo que viaja adentro de `input_schema`.
 *
 * Las dos cosas se prueban juntas porque para el modelo son una sola: el
 * `.describe()` de un campo le llega con el mismo peso que la frase de arriba, y
 * los dos fallos de argumentos que T51 midió salieron de ahí y no del prompt.
 */
function loQueLee(nombre: NombreDeHerramienta): string {
  const herramienta = HERRAMIENTAS.find((h) => h.name === nombre);
  if (herramienta === undefined) throw new Error(`no existe la herramienta ${nombre}`);

  return `${herramienta.description}\n${JSON.stringify(herramienta.input_schema)}`;
}

describe('la lista que ve el modelo', () => {
  it('son las ocho del contrato, con el nombre exacto', () => {
    expect(HERRAMIENTAS.map((herramienta) => herramienta.name)).toEqual(NOMBRES_DEL_CONTRATO);
  });

  it('no hay ninguna repetida', () => {
    // Dos entradas con el mismo nombre son aceptadas por la API y la segunda
    // tapa a la primera, sin ningún aviso.
    const nombres = HERRAMIENTAS.map((herramienta) => herramienta.name);

    expect(new Set(nombres).size).toBe(nombres.length);
  });

  it('la lista y el mapa dicen lo mismo', () => {
    expect(Object.keys(HERRAMIENTAS_POR_NOMBRE)).toEqual(NOMBRES_DEL_CONTRATO);
    expect(NOMBRES_DE_HERRAMIENTAS).toEqual(NOMBRES_DEL_CONTRATO);
  });

  it('cada una se explica, y no en tres palabras', () => {
    // La descripción es lo único que el modelo lee para elegir: una vacía es
    // una herramienta invisible, y una de cuatro palabras se elige mal.
    for (const herramienta of HERRAMIENTAS) {
      expect(herramienta.description.trim().length, herramienta.name).toBeGreaterThan(40);
    }
  });

  it('cada esquema es un objeto JSON Schema cerrado', () => {
    for (const herramienta of HERRAMIENTAS) {
      expect(herramienta.input_schema.type, herramienta.name).toBe('object');
      expect(typeof herramienta.input_schema.properties, herramienta.name).toBe('object');
      // Le dice al modelo que no agregue nada más. Lo que igual cuele, el
      // parseo lo descarta en silencio en vez de volverlo una repregunta.
      expect(herramienta.input_schema.additionalProperties, herramienta.name).toBe(false);
    }
  });

  it('no viaja el `$schema` de zod ni los patrones que ya dice el `format`', () => {
    // Son cientos de caracteres por llamada que no le aportan nada al modelo:
    // lo que valida de verdad es zod, de este lado.
    for (const herramienta of HERRAMIENTAS) {
      expect(herramienta.input_schema, herramienta.name).not.toHaveProperty('$schema');

      for (const [clave, propiedad] of Object.entries(herramienta.input_schema.properties)) {
        const forma = propiedad as { format?: string; pattern?: string };
        if (forma.format !== undefined) {
          expect(forma.pattern, `${herramienta.name}.${clave}`).toBeUndefined();
        }
      }
    }
  });
});

describe('el aislamiento del tenant y del cliente', () => {
  it('ninguna herramienta expone un identificador de barbería, cliente o turno', () => {
    // La regla de la sección 4 del plan: el backend los inyecta desde la
    // conversación. Si estuvieran en el esquema, el aislamiento multi-tenant
    // quedaría colgado de que el modelo se porte bien.
    for (const herramienta of HERRAMIENTAS) {
      for (const clave of clavesDe(herramienta.input_schema)) {
        expect(clave, `${herramienta.name}.${clave}`).not.toMatch(CLAVES_PROHIBIDAS);
      }
    }
  });

  it('la búsqueda es recursiva, no solo del primer nivel', () => {
    // Si `clavesDe` mirara solo la superficie, el test de arriba pasaría el día
    // que alguien anide un objeto. Esto fija que mira adentro.
    expect(
      clavesDe({
        type: 'object',
        properties: { datos: { type: 'object', properties: { clienteId: { type: 'string' } } } },
      }),
    ).toContain('clienteId');
  });

  it('las dos que actúan sobre un turno no reciben cuál', () => {
    // El turno se busca por el cliente de la conversación. Recibir un id sería
    // dejar que el modelo apunte al turno de otra persona.
    for (const nombre of ['consultar_turno', 'cancelar_turno']) {
      expect(Object.keys(buscar(nombre).input_schema.properties)).not.toContain('turno_id');
    }
  });

  /**
   * **El candado de RF-7.4** (A20), que es el que protege el único camino
   * destructivo de la spec.
   *
   * Con varios turnos, *"cuál se cancela"* la contesta
   * `Conversacion.turnoDelQueHablamos` —escrito por el sistema cuando armó el
   * mensaje anterior— y nunca un argumento. La respuesta fácil a esa pregunta
   * es un `turno_id` acá, y le devolvería al modelo una decisión que borra algo
   * que el cliente ya tiene: es justo lo que el par `preparar_turno` +
   * `confirmar_turno` evita desde la 001 (D3).
   *
   * El de arriba fija que el esquema no lo declara; este fija la otra mitad,
   * que es la que de verdad corre: aunque el modelo lo invente igual, **no
   * llega al ejecutor**.
   */
  it('y si el modelo igual manda un turno_id, no llega al ejecutor (RF-7.4, A20)', () => {
    const leido = HERRAMIENTAS_POR_NOMBRE.cancelar_turno.argumentos.parse({
      confirmado: true,
      turno_id: 'el-turno-de-otro',
    });

    expect(leido).toEqual({ confirmado: true });
    expect(leido).not.toHaveProperty('turno_id');
  });

  /**
   * **Y el candado crece en vez de aflojarse** (A20b).
   *
   * El `inicio` que entró para resolver *"el del jueves"* **no es la puerta de
   * atrás del `turno_id`**, y la diferencia no es de nombre: un id es una clave
   * de la base y un `inicio` es un dato que el cliente leyó en pantalla. Con el
   * id, el modelo podría apuntar a una fila que nunca se le mostró —o que es de
   * otra persona—; con el horario, lo que llega se resuelve **adentro de la
   * lista del cliente**, y lo que no esté ahí no resuelve nada.
   *
   * Es la misma forma que `preparar_turno` usa desde la 001, y por eso el
   * patrón es el mismo: con huso, porque sin él no se sabe si son las 10 de la
   * barbería o las 10 en UTC.
   */
  it('el horario entra con huso, pero el id sigue sin entrar (A20b)', () => {
    const { argumentos } = HERRAMIENTAS_POR_NOMBRE.cancelar_turno;

    expect(argumentos.parse({ confirmado: true, inicio: '2026-10-22T14:00:00Z' })).toEqual({
      confirmado: true,
      inicio: '2026-10-22T14:00:00Z',
    });
    // Sin huso no se sabe de qué hora se habla: tres horas son otro turno.
    expect(argumentos.safeParse({ confirmado: true, inicio: '2026-10-22T14:00' }).success).toBe(
      false,
    );
    // Y el id sigue sin tener dónde entrar, que es lo que RF-7.4 pide.
    expect(Object.keys(buscar('cancelar_turno').input_schema.properties)).not.toContain('turno_id');
  });
});

describe('los parámetros de cada herramienta', () => {
  const CONTRATO: Record<string, { propiedades: string[]; obligatorios: string[] }> = {
    registrar_nombre: { propiedades: ['nombre'], obligatorios: ['nombre'] },
    listar_servicios: { propiedades: ['servicio_id'], obligatorios: [] },
    buscar_disponibilidad: {
      propiedades: ['servicio_id', 'fecha_preferida', 'franja', 'hora_preferida'],
      obligatorios: ['servicio_id'],
    },
    preparar_turno: {
      propiedades: ['servicio_id', 'inicio', 'nombre_tercero'],
      obligatorios: ['servicio_id', 'inicio'],
    },
    confirmar_turno: { propiedades: [], obligatorios: [] },
    consultar_turno: { propiedades: [], obligatorios: [] },
    cancelar_turno: { propiedades: ['confirmado', 'inicio'], obligatorios: ['confirmado'] },
    derivar_a_humano: { propiedades: ['motivo'], obligatorios: ['motivo'] },
  };

  for (const [nombre, esperado] of Object.entries(CONTRATO)) {
    it(`${nombre} lleva exactamente lo que dice el plan`, () => {
      const esquema = buscar(nombre).input_schema;

      expect(Object.keys(esquema.properties)).toEqual(esperado.propiedades);
      expect(esquema.required ?? []).toEqual(esperado.obligatorios);
    });
  }

  it('confirmar_turno no recibe qué confirmar', () => {
    // Es lo que hace estructural a RF-3.6: la propuesta la guardó
    // `preparar_turno` en la conversación, así que el modelo no puede agendar
    // sin haber mostrado antes el resumen con precio y política.
    expect(buscar('confirmar_turno').input_schema.properties).toEqual({});
  });

  it('el horario se pide con el formato que el sistema ofreció', () => {
    const inicio = buscar('preparar_turno').input_schema.properties.inicio as { pattern?: string };

    expect(inicio.pattern).toBeDefined();
  });

  it('la fecha preferida se pide como fecha, no como texto libre', () => {
    const fecha = buscar('buscar_disponibilidad').input_schema.properties.fecha_preferida as {
      format?: string;
    };

    expect(fecha.format).toBe('date');
  });

  it('la franja ofrece mañana y tarde, y nada más', () => {
    const franja = buscar('buscar_disponibilidad').input_schema.properties.franja as {
      enum?: string[];
    };

    expect(franja.enum).toEqual(['mañana', 'tarde']);
  });

  it('el nombre dice hasta dónde llega', () => {
    // Que el límite viaje en el esquema evita la repregunta: el modelo recorta
    // antes de mandarlo en vez de que el backend lo rechace.
    const nombre = buscar('registrar_nombre').input_schema.properties.nombre as {
      maxLength?: number;
    };

    expect(nombre.maxLength).toBe(60);
  });
});

describe('registrar_nombre: cuando no hay que llamarla (A6)', () => {
  it('la descripción dice que el nombre que ya está no se vuelve a guardar', () => {
    // Medido dos veces: el modelo la llamó con el nombre que el propio prompt
    // le acababa de dar. El ejecutor ya no escribe de más, pero el ciclo sólo
    // se ahorra antes de la llamada, y esto es lo único que está antes.
    const { descripcion } = HERRAMIENTAS_POR_NOMBRE.registrar_nombre;

    expect(descripcion).toMatch(/ya (lo )?ten[eé]s|ya está guardado|el que ya/i);
    expect(descripcion).toMatch(/no la (uses|llames)/i);
  });
});

/**
 * Por qué el aviso de que no va a poder ir se iba a `consultar_turno` (RF-1.1, A8).
 *
 * **Está medido, y el número es feo:** de las 30 redacciones de A7, **2**
 * llegaron a `cancelar_turno`. Las otras 28 se fueron casi todas a
 * `consultar_turno`, y unas pocas a ninguna función.
 *
 * El motivo no es que el modelo no entienda: las que no llamaron nada
 * contestaron *"Uy, lo siento. ¿Querés cancelar el turno o preferís moverlo a
 * otro día?"*, que es RF-1.2 escrito a mano. Entiende perfecto. Lo que falla es
 * **a qué herramienta lo manda eso**, y acá hay dos causas que se suman:
 *
 * 1. **`cancelar_turno` se anunciaba como destructiva.** Su primer verbo era
 *    *"Cancela"*, y el cliente que escribe *"no voy a poder ir"* **no pidió que
 *    le cancelen nada**: avisó. Nadie agarra una herramienta que dice borrar
 *    algo que no le pidieron. Y era **falso** sobre su propio primer paso:
 *    `confirmado: false` no escribe una sola fila (`cancelar-turno.ts:79`), es
 *    tan de solo lectura como `consultar_turno`. La descripción le vendía al
 *    modelo un riesgo que no existía.
 * 2. **Decía que el aviso lo da el modelo.** *"eso se lo decís y esperás el
 *    sí"* se lee como *preguntá primero, llamá después*, y por eso las de
 *    `ninguna_funcion` escriben la pregunta a mano. El aviso **lo arma la
 *    herramienta** con `false`, y eso no estaba dicho en ningún lado.
 *
 * Lo que queda descartado por medición: **otro ejemplo en el prompt**. El caso
 * `np-me-colgue` del corpus es, palabra por palabra, el ejemplo que el propio
 * system prompt lleva desde R23 —`systemPrompt.ts:293`— y **falló igual**. El
 * modelo lo lee en cada llamada; un séptimo ejemplo no mueve esto.
 */
describe('el aviso de que no va a poder ir llega a cancelar (RF-1.1, A8)', () => {
  const cancelar = HERRAMIENTAS_POR_NOMBRE.cancelar_turno.descripcion;
  const consultar = HERRAMIENTAS_POR_NOMBRE.consultar_turno.descripcion;

  it('cancelar_turno nombra el disparador: que avise que no va a poder ir', () => {
    // Lo que no estaba. La descripción describía el **efecto** y nunca el
    // mensaje que la tiene que llamar.
    expect(cancelar).toMatch(/no va a poder|se le complic|no llega/i);
  });

  it('y ya no se anuncia como destructiva en el primer verbo', () => {
    // La causa número uno. No es cosmética: es lo primero que el modelo lee de
    // esta herramienta cuando compara contra `consultar_turno`, que se anuncia
    // barata y de solo lectura.
    expect(cancelar).not.toMatch(/^Cancela\b/);
  });

  it('dice que el primer paso no escribe nada, que es lo que la vuelve segura', () => {
    expect(cancelar).toMatch(/no cancela nada|no toca la agenda|solo lectura/i);
  });

  it('y que el aviso lo arma ella, no el modelo a mano', () => {
    // La causa número dos, que es la que produce los `ninguna_funcion` con el
    // texto correcto.
    expect(cancelar).toMatch(/no (lo )?escribís vos|lo arma|no se lo contest/i);
  });

  it('consultar_turno marca el límite: avisar no es preguntar', () => {
    expect(consultar).toMatch(/no es (una )?(pregunta|consulta)|avisar.*no es/i);
  });

  it('y manda a la otra, para que el modelo tenga a dónde ir', () => {
    // Un límite sin destino deja al modelo sin función, que es el otro modo de
    // falla medido en A7.
    expect(consultar).toMatch(/cancelar_turno/);
  });

  it('las dos siguen diciendo que no llevan argumentos', () => {
    // RF-7 va a tocar esto y conviene que se note: hoy el turno sale de la
    // conversación y no de un id que el modelo elija.
    expect(consultar).toMatch(/no lleva argumentos/i);
    expect(HERRAMIENTAS_POR_NOMBRE.consultar_turno.argumentos.parse({})).toEqual({});
  });
});

describe('registrar_nombre: lo que se acepta antes de ejecutar', () => {
  const { argumentos } = HERRAMIENTAS_POR_NOMBRE.registrar_nombre;

  it('toma el nombre y le recorta los espacios', () => {
    expect(argumentos.parse({ nombre: '  Mateo  ' })).toEqual({ nombre: 'Mateo' });
  });

  it('un nombre vacío o de solo espacios no se ejecuta', () => {
    expect(argumentos.safeParse({ nombre: '' }).success).toBe(false);
    expect(argumentos.safeParse({ nombre: '   ' }).success).toBe(false);
  });

  it('solo dígitos no es un nombre', () => {
    // RF-1.4: el cliente contesta el pedido de nombre con cualquier cosa, y
    // "3410000" es lo que manda quien entendió que le pedían el teléfono.
    expect(argumentos.safeParse({ nombre: '3410000' }).success).toBe(false);
  });

  it('sesenta caracteres entran, sesenta y uno no', () => {
    expect(argumentos.safeParse({ nombre: 'a'.repeat(60) }).success).toBe(true);
    expect(argumentos.safeParse({ nombre: 'a'.repeat(61) }).success).toBe(false);
  });

  it('sin nombre no se ejecuta', () => {
    expect(argumentos.safeParse({}).success).toBe(false);
  });
});

describe('registrar_nombre: el apellido que el modelo se comía (T51e)', () => {
  /**
   * El lote midió este fallo en las cinco corridas: a *"soy Jose Luis Pereyra"*
   * el modelo guardó **"Jose Luis"**. La función estaba bien —por eso el fallo
   * no movía el porcentaje de RF-6.7, que mide el mapeo— y el argumento no.
   *
   * La causa estaba escrita en una línea: el campo decía *"Cómo se llama, sin
   * apellido si no lo dio"*, que quería decir "no le inventes un apellido" y el
   * modelo leyó como "no pongas apellido". No lo contradecía nada: el prompt no
   * habla del nombre en ningún renglón, así que esta frase era toda la
   * instrucción que había.
   */
  it('pide el nombre tal cual lo dijo el cliente', () => {
    expect(loQueLee('registrar_nombre')).toMatch(/tal cual|como te lo dijo|como lo dijo/i);
  });

  it('dice que si dio el apellido va el apellido', () => {
    expect(loQueLee('registrar_nombre')).toMatch(/apellido/i);
    expect(loQueLee('registrar_nombre')).toMatch(/los dos|y el apellido|con el apellido/i);
  });

  it('no le dice que lo deje afuera, que es lo que leía antes', () => {
    // El mutante de este test es volver a la frase vieja.
    expect(loQueLee('registrar_nombre')).not.toMatch(/sin apellido/i);
  });

  it('y lo que sigue prohibido es inventarlo (principio 3)', () => {
    expect(loQueLee('registrar_nombre')).toMatch(
      /apellido que no dijo|no (le )?(agregues|inventes)/i,
    );
  });
});

describe('listar_servicios: lo que se acepta antes de ejecutar', () => {
  const { argumentos } = HERRAMIENTAS_POR_NOMBRE.listar_servicios;

  it('sin argumentos lista todo (RF-2.2)', () => {
    expect(argumentos.parse({})).toEqual({});
  });

  it('con un servicio responde solo ese (RF-6.8)', () => {
    expect(argumentos.parse({ servicio_id: 'srv-1' })).toEqual({ servicio_id: 'srv-1' });
  });

  it('un id vacío no se ejecuta', () => {
    expect(argumentos.safeParse({ servicio_id: '' }).success).toBe(false);
  });

  it('la descripción le dice que la use aunque ya tenga los servicios (T35)', () => {
    // Sin esta frase, el modelo contesta los ocho de memoria del system
    // prompt, que también los lleva (T33): se verificó contra la API real, y
    // el evento quedaba como `respuesta_directa`. Los datos salían bien, pero
    // sin pasar por el ejecutor no hay lista interactiva que mostrar (RF-2.2,
    // T42) y el precio deja de venir de una consulta.
    const { descripcion } = HERRAMIENTAS_POR_NOMBRE.listar_servicios;

    expect(descripcion).toMatch(/también|aunque|igual/i);
    expect(descripcion).toMatch(/instrucciones|contexto|arriba/i);
  });
});

describe('buscar_disponibilidad: lo que se acepta antes de ejecutar', () => {
  const { argumentos } = HERRAMIENTAS_POR_NOMBRE.buscar_disponibilidad;

  it('con el servicio solo, alcanza', () => {
    expect(argumentos.parse({ servicio_id: 'srv-1' })).toEqual({ servicio_id: 'srv-1' });
  });

  it('acepta las tres preferencias juntas', () => {
    const pedido = {
      servicio_id: 'srv-1',
      fecha_preferida: '2026-10-24',
      franja: 'tarde',
      hora_preferida: '15:20',
    };

    expect(argumentos.parse(pedido)).toEqual(pedido);
  });

  it('sin servicio no se ejecuta', () => {
    // Sin esto habría que adivinar de qué servicio buscar horarios, y la
    // duración es la que define qué bloques hacen falta.
    expect(argumentos.safeParse({ fecha_preferida: '2026-10-24' }).success).toBe(false);
  });

  it('la fecha va en ISO, no como la escribe una persona', () => {
    expect(
      argumentos.safeParse({ servicio_id: 'srv-1', fecha_preferida: '24-10-2026' }).success,
    ).toBe(false);
    expect(
      argumentos.safeParse({ servicio_id: 'srv-1', fecha_preferida: 'el sábado' }).success,
    ).toBe(false);
  });

  it('una fecha que no existe en el calendario no se ejecuta', () => {
    expect(
      argumentos.safeParse({ servicio_id: 'srv-1', fecha_preferida: '2026-02-31' }).success,
    ).toBe(false);
  });

  it('la hora va con dos dígitos y en 24 horas', () => {
    expect(argumentos.safeParse({ servicio_id: 'srv-1', hora_preferida: '09:05' }).success).toBe(
      true,
    );
    expect(argumentos.safeParse({ servicio_id: 'srv-1', hora_preferida: '9:5' }).success).toBe(
      false,
    );
    expect(argumentos.safeParse({ servicio_id: 'srv-1', hora_preferida: '25:00' }).success).toBe(
      false,
    );
    expect(argumentos.safeParse({ servicio_id: 'srv-1', hora_preferida: '10:60' }).success).toBe(
      false,
    );
  });

  it('una franja que no existe no se ejecuta', () => {
    expect(argumentos.safeParse({ servicio_id: 'srv-1', franja: 'noche' }).success).toBe(false);
  });

  it('hoy `manana` sin eñe se rechaza', () => {
    // Queda fijado a propósito: es el valor que un modelo escribe de vez en
    // cuando, y hoy cuesta una repregunta. Normalizarlo es del ejecutor (T36),
    // donde se van a ver los casos reales; cuando pase, este test cambia.
    expect(argumentos.safeParse({ servicio_id: 'srv-1', franja: 'manana' }).success).toBe(false);
  });
});

describe('preparar_turno: lo que se acepta antes de ejecutar', () => {
  const { argumentos } = HERRAMIENTAS_POR_NOMBRE.preparar_turno;

  it('toma el horario que el sistema ofreció', () => {
    const pedido = { servicio_id: 'srv-1', inicio: '2026-10-24T13:00:00Z' };

    expect(argumentos.parse(pedido)).toEqual(pedido);
  });

  it('acepta el mismo instante escrito con el huso de la barbería', () => {
    // Es la forma en la que lo va a devolver `buscar_disponibilidad`.
    expect(
      argumentos.safeParse({ servicio_id: 'srv-1', inicio: '2026-10-24T10:00:00-03:00' }).success,
    ).toBe(true);
  });

  it('tolera que el modelo copie el horario sin los segundos', () => {
    // El valor sale del sistema y el modelo lo repite; una repregunta por dos
    // caracteres de menos la paga el cliente. Lo que de verdad decide es la
    // revalidación contra los horarios ofrecidos (`SLOT_NO_VALIDO`, T37).
    expect(
      argumentos.safeParse({ servicio_id: 'srv-1', inicio: '2026-10-24T10:00-03:00' }).success,
    ).toBe(true);
  });

  it('un horario sin huso no se ejecuta', () => {
    // Sin huso no se sabe si son las 10 de Funes o las 10 en UTC, que son tres
    // horas de diferencia y otro turno.
    expect(
      argumentos.safeParse({ servicio_id: 'srv-1', inicio: '2026-10-24T10:00:00' }).success,
    ).toBe(false);
  });

  it('una fecha sin hora no es un horario', () => {
    expect(argumentos.safeParse({ servicio_id: 'srv-1', inicio: '2026-10-24' }).success).toBe(
      false,
    );
  });

  it('texto libre no es un horario', () => {
    expect(
      argumentos.safeParse({ servicio_id: 'srv-1', inicio: 'el sábado a las 10' }).success,
    ).toBe(false);
  });

  it('el turno para otra persona lleva su nombre (RF-3.5)', () => {
    expect(
      argumentos.parse({
        servicio_id: 'srv-1',
        inicio: '2026-10-24T13:00:00Z',
        nombre_tercero: '  Juan ',
      }),
    ).toEqual({ servicio_id: 'srv-1', inicio: '2026-10-24T13:00:00Z', nombre_tercero: 'Juan' });
  });

  it('un nombre de tercero vacío no se ejecuta', () => {
    expect(
      argumentos.safeParse({
        servicio_id: 'srv-1',
        inicio: '2026-10-24T13:00:00Z',
        nombre_tercero: '  ',
      }).success,
    ).toBe(false);
  });
});

describe('las dos que no reciben nada', () => {
  it('confirmar_turno acepta el objeto vacío', () => {
    expect(HERRAMIENTAS_POR_NOMBRE.confirmar_turno.argumentos.parse({})).toEqual({});
  });

  it('consultar_turno acepta el objeto vacío', () => {
    expect(HERRAMIENTAS_POR_NOMBRE.consultar_turno.argumentos.parse({})).toEqual({});
  });

  it('lo que el modelo cuele de más no llega al ejecutor', () => {
    // El esquema le dice que no mande nada; si igual manda, se descarta en
    // silencio. Preferimos ejecutar lo bueno antes que convertir un extra
    // inofensivo en una repregunta, y el ejecutor nunca lee de acá su tenant.
    expect(
      HERRAMIENTAS_POR_NOMBRE.consultar_turno.argumentos.parse({
        cliente_id: '7',
        barberiaId: 'otra',
      }),
    ).toEqual({});
  });
});

describe('cancelar_turno: lo que se acepta antes de ejecutar', () => {
  const { argumentos } = HERRAMIENTAS_POR_NOMBRE.cancelar_turno;

  it('con false avisa la penalidad antes de cancelar (RF-5.2)', () => {
    expect(argumentos.parse({ confirmado: false })).toEqual({ confirmado: false });
  });

  it('con true cancela', () => {
    expect(argumentos.parse({ confirmado: true })).toEqual({ confirmado: true });
  });

  it('sin el campo no se ejecuta', () => {
    // El default no puede ser `true`: cancelaría sin avisar el cargo. Y si
    // fuera `false`, un "sí, cancelá" del cliente volvería a preguntar para
    // siempre. Que sea obligatorio deja la decisión a la vista.
    expect(argumentos.safeParse({}).success).toBe(false);
  });

  it('el string "true" no es un booleano', () => {
    expect(argumentos.safeParse({ confirmado: 'true' }).success).toBe(false);
  });
});

describe('cancelar_turno: el segundo paso, cuando el cargo ya se avisó (T51e)', () => {
  /**
   * El otro fallo de argumentos de las cinco corridas, y el más caro de los
   * dos: con el cargo ya dicho —*"cancelarlo tiene un cargo del 50 %: $8.500.
   * ¿Te lo cancelo igual?"*— y el cliente contestando *"si, cancelalo igual"*,
   * el modelo volvió a mandar `confirmado: false`. O sea **no canceló nada** y
   * le repitió el aviso: el cliente queda en un ida y vuelta del que no sale.
   *
   * La descripción contaba los dos pasos pero no cómo reconocer que el primero
   * ya pasó, que es exactamente la forma del fallo de la decisión 3 de T51c: la
   * regla decía qué hacer primero y el modelo, sin saber dónde estaba parado,
   * volvió a empezar.
   */
  it('dice cuándo el primer paso ya pasó', () => {
    expect(loQueLee('cancelar_turno')).toMatch(/ya (se )?(lo )?(avisaste|dijiste|está dicho)/i);
  });

  it('dice que repetir el primer paso no cancela y le repite el aviso', () => {
    expect(loQueLee('cancelar_turno')).toMatch(/no cancela/i);
    expect(loQueLee('cancelar_turno')).toMatch(/de nuevo|otra vez|repet/i);
  });

  it('sigue diciendo que el cargo se avisa antes y se espera el sí (RF-5.2)', () => {
    // La mitad que no cambia, y el test que la fija tiene que pedir las tres
    // partes: que el primer paso diga **cuánto** es, que eso **se le diga** y
    // que se **espere el sí**. Nombrar la palabra "cargo" no alcanza: el
    // párrafo del segundo paso también la dice, así que un mutante que se
    // llevara el aviso entero sobrevivía.
    expect(loQueLee('cancelar_turno')).toMatch(/cargo por cancelar tarde/i);
    expect(loQueLee('cancelar_turno')).toMatch(/cuánto/i);
    expect(loQueLee('cancelar_turno')).toMatch(/se lo (decís|dec)|decíselo/i);
    expect(loQueLee('cancelar_turno')).toMatch(/esperás el sí|esperá el sí/i);
  });
});

/**
 * **La excepción de A12, que la descripción tenía que contar o quedaba mintiendo.**
 *
 * Hasta el 2026-12-22 decía que el primer paso *"no toca la agenda —es de solo
 * lectura—"*, y con RF-2.1 eso dejó de ser cierto en un caso: con el cambio ya
 * aceptado y sin cargo, `confirmado: false` cancela. La descripción es **el**
 * contrato de la herramienta (T32), así que una afirmación falsa ahí es peor
 * que en cualquier otro lado.
 *
 * **Y había que contarlo sin romper lo que A8 arregló.** El 96,7 % de A7 salió
 * de sacarle al modelo el miedo a una herramienta que suena a borrar, y el
 * renglon que se lo saca es justo ese. Por eso la excepción se escribe como lo
 * que es —**una decisión del sistema y no suya**—: el modelo manda lo mismo
 * igual, lo único que cambia es qué le contestan. Si tuviera que elegir,
 * volvería a tener miedo.
 */
describe('cancelar_turno: el primer paso que a veces sí cancela (RF-2.1, A12)', () => {
  const cancelar = HERRAMIENTAS_POR_NOMBRE.cancelar_turno.descripcion;

  it('cuenta la excepción, con sus dos condiciones', () => {
    expect(cancelar).toMatch(/ya aceptó|ya te dijo que sí|cambio.*aceptad/i);
    expect(cancelar).toMatch(/sin cargo|no tiene cargo/i);
  });

  it('y dice que la decide el sistema, no el modelo', () => {
    // Lo que protege el 96,7 %: una excepción que el modelo tuviera que
    // **elegir** le devolvería la decisión riesgosa que A8 le sacó.
    expect(cancelar).toMatch(/lo decide el sistema|decide el sistema|no vos/i);
  });

  it('deja claro que no cambia lo que manda, sino lo que le contestan', () => {
    expect(cancelar).toMatch(/mandás lo mismo|lo mismo igual|cambia .*respuesta/i);
  });

  it('y sigue sin prometer que el primer paso nunca escribe', () => {
    // El mutante obvio de esta tarea: dejar el *"es de solo lectura"* de antes
    // al lado de la excepción. Las dos frases juntas se contradicen, y el
    // modelo se queda con la que lee primero.
    expect(cancelar).not.toMatch(/es de solo lectura/i);
  });
});

describe('derivar_a_humano: lo que se acepta antes de ejecutar', () => {
  const { argumentos, descripcion } = HERRAMIENTAS_POR_NOMBRE.derivar_a_humano;

  /**
   * La descripción se prueba igual que la de `listar_servicios` (T35): es la
   * que le dice al modelo **cuándo** usar la herramienta, y la de acá decía
   * "una queja, un insulto, un pedido de hablar con una persona, un servicio
   * que no está en la lista, o cualquier cosa que no mapee con certeza". Los
   * cuatro motivos en una frase, y después una puerta abierta: con eso, a
   * *"¿cuánto sale el alisado japonés?"* derivar en el primer mensaje era lo
   * correcto (T39).
   */
  it('dice que es el último recurso y que no se deshace (RF-6.1b)', () => {
    expect(descripcion).toMatch(/último recurso/i);
    expect(descripcion).toMatch(/no se deshace|deja de responder/i);
  });

  it('nombra los dos motivos y nada más (RF-6.1)', () => {
    expect(descripcion).toMatch(/hablar con/i);
    expect(descripcion).toMatch(/queja/i);
    expect(descripcion).toMatch(/dos (casos|motivos)/i);
  });

  it('ya no deja la puerta abierta del "cualquier cosa"', () => {
    // Era la frase más amplia de las dos descripciones, y la que convertía
    // cualquier duda del modelo en una derivación.
    expect(descripcion).not.toMatch(/cualquier cosa/i);
    expect(descripcion).not.toMatch(/no mapee/i);
  });

  it('dice que el insulto NO es motivo', () => {
    // Lo dice en la herramienta además del prompt a propósito: la
    // descripción viaja en cada llamada y es la que el modelo lee al decidir.
    expect(descripcion).toMatch(/insulto \*\*no es motivo\*\*|insulto no es motivo/i);
  });

  it('dice que el servicio que no está tampoco, y lo dice ahí (RF-6.11)', () => {
    // La aserción va pegada a la frase y no sobre la descripción entera: un
    // mutante cambió esta frase por *"se deriva igual"* y el test pasaba, porque
    // el "no es motivo" del insulto seguía estando más arriba.
    expect(descripcion).toMatch(/no está en la lista (tampoco|no es motivo)/i);
  });

  it('habla de derivar una sola vez, y es la condicionada', () => {
    // La forma estructural del mismo reclamo: si aparece dos veces, una de las
    // dos está mandando derivar sin condición.
    expect(descripcion.match(/deriv\w+/gi) ?? []).toHaveLength(1);
    expect(descripcion).toMatch(/deriva solo si insiste/i);
  });

  it('toma el motivo y lo recorta', () => {
    expect(argumentos.parse({ motivo: ' el cliente está enojado ' })).toEqual({
      motivo: 'el cliente está enojado',
    });
  });

  it('sin motivo no se ejecuta', () => {
    // El motivo es lo que el barbero lee en el aviso (RF-6.3) y lo que queda en
    // `EventoAgente.argumentos` para entender por qué se derivó.
    expect(argumentos.safeParse({}).success).toBe(false);
    expect(argumentos.safeParse({ motivo: '   ' }).success).toBe(false);
  });

  it('un motivo kilométrico no se ejecuta', () => {
    expect(argumentos.safeParse({ motivo: 'a'.repeat(301) }).success).toBe(false);
  });
});

describe('esNombreDeHerramienta', () => {
  it('reconoce las ocho', () => {
    for (const nombre of NOMBRES_DEL_CONTRATO) {
      expect(esNombreDeHerramienta(nombre), nombre).toBe(true);
    }
  });

  it('no reconoce las del brief viejo', () => {
    // `crear_turno` y `buscar_turno_cliente` son del primer borrador; el plan
    // las reemplazó. Si el prompt quedara desactualizado, el modelo las va a
    // pedir y esto es lo que lo distingue de una función real.
    expect(esNombreDeHerramienta('crear_turno')).toBe(false);
    expect(esNombreDeHerramienta('buscar_turno_cliente')).toBe(false);
  });

  it('no se cuelga con lo que no es un nombre', () => {
    expect(esNombreDeHerramienta('')).toBe(false);
    expect(esNombreDeHerramienta(undefined)).toBe(false);
    expect(esNombreDeHerramienta(null)).toBe(false);
    expect(esNombreDeHerramienta(42)).toBe(false);
    expect(esNombreDeHerramienta({ name: 'confirmar_turno' })).toBe(false);
  });

  it('lo que vive en el prototipo de cualquier objeto no es una herramienta', () => {
    // Con `valor in HERRAMIENTAS_POR_NOMBRE` estos dos darían `true` —`in`
    // recorre la cadena de prototipos— y el ciclo intentaría ejecutar una
    // función que no existe.
    expect(esNombreDeHerramienta('toString')).toBe(false);
    expect(esNombreDeHerramienta('constructor')).toBe(false);
    expect(esNombreDeHerramienta('hasOwnProperty')).toBe(false);
  });

  it('un objeto que se hace pasar por un nombre tampoco', () => {
    // `Object.hasOwn` convierte la clave a texto, así que sin el chequeo de
    // tipo esto daría `true` y el ciclo trataría el objeto como el nombre de
    // una función.
    expect(esNombreDeHerramienta({ toString: () => 'confirmar_turno' })).toBe(false);
  });

  it('estrecha el tipo', () => {
    const delModelo: string = 'preparar_turno';

    if (!esNombreDeHerramienta(delModelo)) throw new Error('debería reconocerlo');

    // Si `esNombreDeHerramienta` no estrechara, esto no compilaría: es la
    // razón de que exista en vez de un `includes` suelto en el llamador.
    const nombre: NombreDeHerramienta = delModelo;

    expect(HERRAMIENTAS_POR_NOMBRE[nombre].descripcion.length).toBeGreaterThan(0);
  });
});
