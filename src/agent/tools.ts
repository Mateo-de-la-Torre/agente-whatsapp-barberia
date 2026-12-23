import { z } from 'zod';

/**
 * Las ocho herramientas que ve Claude (sección 4 del plan).
 *
 * Este archivo es **solo definición**: el menú de funciones que el modelo puede
 * pedir y qué datos lleva cada una. No ejecuta nada, no toca la base y no llama
 * a la API —eso es T34 y los ejecutores de T35 a T39—. Claude devuelve nombre
 * de función y argumentos; el backend valida y ejecuta (principio 2).
 *
 * Tres reglas gobiernan lo que hay acá:
 *
 * 1. **Ninguna herramienta recibe `barberiaId` ni `clienteId`.** Los inyecta el
 *    backend desde la conversación. Si estuvieran entre los parámetros, un
 *    cliente podría pedirle al modelo el turno de otro y el aislamiento
 *    multi-tenant quedaría colgado de que el modelo se porte bien. No estando
 *    en el esquema, no hay dónde escribirlo. Lo mismo vale para el id del
 *    turno: el turno se busca por el cliente de la conversación.
 * 2. **Un solo esquema por herramienta.** El mismo objeto zod es el que se le
 *    muestra al modelo —convertido a JSON Schema— y el que valida lo que el
 *    modelo devolvió antes de ejecutarlo (D15). Escritos por separado
 *    divergirían: el día que una franja acepte un valor nuevo, el modelo lo
 *    vería y el validador lo rechazaría.
 * 3. **Lo que no se puede expresar en el esquema no se finge.** Que el servicio
 *    pertenezca a la barbería, que el horario siga libre, que la fecha caiga en
 *    la ventana de reserva: nada de eso se sabe sin la base. Son validaciones
 *    de los ejecutores, y acá solo se declara la forma.
 */

/** Lo que la API de Anthropic llama una *tool*. El SDK entra en T34. */
export interface HerramientaDeClaude {
  name: string;
  description: string;
  input_schema: EsquemaDeEntrada;
}

export interface EsquemaDeEntrada {
  type: 'object';
  properties: Record<string, Record<string, unknown>>;
  /** Ausente cuando no hay ninguno obligatorio, como lo emite zod. */
  required?: string[];
  /**
   * Le dice al modelo que no agregue nada más. El parseo, en cambio, descarta
   * en silencio lo que igual venga: un campo de más es inofensivo —el ejecutor
   * nunca lee de acá su barbería ni su cliente— y volverlo
   * `ARGUMENTOS_INVALIDOS` le costaría una repregunta al cliente.
   */
  additionalProperties: false;
}

/**
 * Un nombre de persona: el del cliente (RF-1.2) o el del tercero para el que
 * saca el turno (RF-3.5).
 *
 * El recorte va acá y no en el ejecutor para que lo haga una sola vez quien
 * recibe el dato. Lo de los dígitos es el caso real de RF-1.4: a "¿cómo te
 * anotamos?" hay quien contesta su teléfono.
 */
const nombreDePersona = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .refine((valor) => !/^\d+$/.test(valor), 'un nombre no puede ser solo números');

const servicioId = z.string().trim().min(1);

/**
 * Un horario, con huso obligatorio y segundos opcionales.
 *
 * El valor no lo compone el modelo: lo copia de lo que devolvió
 * `buscar_disponibilidad`, así que lo que importa es tolerar que lo copie sin
 * los segundos y no que el patrón sepa cuántos días tiene febrero —el patrón
 * que genera zod para eso son cientos de caracteres que viajan en cada llamada—.
 * Lo que de verdad decide es la revalidación de T37: que ese horario esté en la
 * grilla que declaró el barbero, libre y dentro de la ventana (`SLOT_NO_VALIDO`,
 * `SLOT_OCUPADO`). No se coteja contra la lista que se le ofreció, porque eso
 * rechazaría "mejor once y media" cuando esa hora existe y está libre.
 *
 * El huso sí es obligatorio: sin él no se sabe si son las 10 de la barbería o
 * las 10 en UTC, que son tres horas de diferencia y otro turno.
 */
const HORARIO =
  /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/;

/** `HH:mm` en 24 horas. */
const HORA_DEL_DIA = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Las ocho, con la descripción que el modelo lee para elegir y el esquema de
 * sus argumentos.
 *
 * Las descripciones son el único insumo de la elección, así que dicen *cuándo*
 * usar cada una y no solo qué hace. Se ajustan junto con el prompt (T33) y se
 * miden en la suite de evaluación (T51).
 */
export const HERRAMIENTAS_POR_NOMBRE = {
  registrar_nombre: {
    descripcion:
      'Guarda cómo se llama el cliente. Usala cuando te dice su nombre, o cuando pide ' +
      'cambiarlo. No la uses para el nombre de otra persona: eso va en `preparar_turno`. ' +
      'Y **no la llames con el nombre que ya tenés arriba**: ese ya está guardado, y ' +
      'volver a guardarlo gasta el turno de respuesta sin cambiar nada.',
    argumentos: z.object({
      nombre: nombreDePersona.describe(
        'Cómo se llama, tal cual te lo dijo: si dijo nombre y apellido, van los dos. Lo ' +
          'que no hay que hacer es agregarle un apellido que no dijo.',
      ),
    }),
  },

  listar_servicios: {
    descripcion:
      'Los servicios de la barbería con su precio y su duración. Sin argumentos devuelve ' +
      'todos; con `servicio_id`, solo ese, para responder un precio puntual sin mostrarle ' +
      'la lista entera. Es la única fuente de precios: no los recuerdes de otra conversación. ' +
      'Usala **también cuando los servicios ya estén más arriba en estas instrucciones**: no ' +
      'los copies vos: es esta herramienta la que arma la lista que el cliente ve y toca.',
    argumentos: z.object({
      servicio_id: servicioId
        .optional()
        .describe('El id de un servicio que ya salió en esta conversación.'),
    }),
  },

  buscar_disponibilidad: {
    descripcion:
      'Los horarios libres de un servicio, para cuando hay que ofrecerle opciones. Es la ' +
      'única manera de saber qué hay disponible: nunca ofrezcas un horario que no haya ' +
      'salido de acá. Si el cliente dio alguna preferencia, pasala; si no, mandá solo el ' +
      'servicio y se reparten. **Si ya te dijo el servicio, el día y una hora concreta, no ' +
      'uses esta: andá directo a `preparar_turno` con esa hora.**',
    argumentos: z.object({
      servicio_id: servicioId.describe(
        'El servicio que quiere, con el id de la lista del prompt o de `listar_servicios`.',
      ),
      fecha_preferida: z.iso
        .date()
        .optional()
        .describe('El día que pidió, como 2026-10-24. Resolvé vos "el sábado" a una fecha.'),
      franja: z
        .enum(['mañana', 'tarde'])
        .optional()
        .describe('Si pidió una parte del día en vez de una hora.'),
      hora_preferida: z
        .string()
        .regex(HORA_DEL_DIA)
        .optional()
        .describe('Si pidió una hora concreta, como 15:20. Se buscan los más cercanos.'),
    }),
  },

  preparar_turno: {
    descripcion:
      'Deja un turno listo para confirmar y devuelve el resumen con precio, duración, ' +
      'dirección y la política de cancelación. **No agenda nada todavía**: después de ' +
      'mostrarle el resumen y que el cliente diga que sí, llamá a `confirmar_turno`. ' +
      'Usala apenas tengas el servicio y un horario, aunque no hayas buscado disponibilidad: ' +
      'si el cliente ya te dijo qué quiere, qué día y a qué hora, **preparáselo en vez de ' +
      'ofrecerle otros horarios**. Si esa hora no se puede, te lo dice y te da alternativas.',
    argumentos: z.object({
      servicio_id: servicioId.describe('El servicio que quiere.'),
      inicio: z
        .string()
        .regex(HORARIO)
        .describe(
          'El horario que va a tomar, con huso. Puede ser uno de los que devolvió ' +
            '`buscar_disponibilidad`, copiado tal cual, o la hora que el cliente pidió de ' +
            'frente: se revisa contra la agenda del barbero antes de nada.',
        ),
      nombre_tercero: nombreDePersona
        .optional()
        .describe('Solo si el turno es para otra persona: su nombre.'),
    }),
  },

  confirmar_turno: {
    descripcion:
      'Agenda el turno que ya le mostraste. No lleva argumentos: toma la propuesta que ' +
      'dejó `preparar_turno` en esta conversación, así que sin haber mostrado el resumen ' +
      'antes esto falla. Usala solo cuando el cliente confirmó explícitamente.',
    // Sin parámetros a propósito: es lo que vuelve estructural a RF-3.6. Con un
    // `inicio` acá, que nada se agende sin confirmación dependería de que el
    // modelo no se saltee el paso del resumen.
    argumentos: z.object({}),
  },

  consultar_turno: {
    descripcion:
      'El turno que el cliente tiene reservado, si tiene alguno. No lleva argumentos: ' +
      'devuelve el turno activo de quien está escribiendo. Es para cuando pregunta ' +
      '**qué turno tiene** —cuándo era, a qué hora, de qué servicio—. **Avisar que no va ' +
      'a poder ir no es preguntar**: ahí ya sabe cuál tiene, y recitárselo no le resuelve ' +
      'nada. Eso es `cancelar_turno`.',
    argumentos: z.object({}),
  },

  cancelar_turno: {
    descripcion:
      'El turno que el cliente **ya tiene**, cuando avisa que no va a poder ir, que se ' +
      'le complicó o que se le pasó, y también cuando pide cancelarlo o moverlo. Va en ' +
      'dos pasos y el primero **no cancela nada por tu cuenta**: `confirmado: false` no ' +
      'toca la agenda, te dice si hay cargo por cancelar tarde y cuánto es, y **es lo que ' +
      'arma el aviso que el cliente lee**. Hay **una** excepción y **la decide el sistema, ' +
      'no vos**: si el cliente ya aceptó cambiar este turno por otro y cancelarlo no tiene ' +
      'cargo, ese mismo paso lo cancela y te contesta que ya está, porque pedirle que ' +
      'confirme de nuevo lo que recién aceptó es la misma decisión partida en dos. **Mandás ' +
      'lo mismo igual**: lo único que cambia es lo que te contestan, así que leelo antes de ' +
      'escribirle. Ese ' +
      'aviso se lo decís y esperás el sí antes de cancelar, pero **lo arma ella y no vos**: ' +
      'contestarle a mano *"ahí me fijo"* deja el turno en pie y el cargo sin calcular. ' +
      'El segundo es `confirmado: true`, que es el único que ' +
      'cancela de verdad. **Fijate en qué paso estás antes de llamarla:** si el cargo ya ' +
      'se lo avisaste —está dicho en la conversación— y él te contestó que sí, el primer ' +
      'paso ya pasó y va `true` derecho. Mandar `false` de nuevo ahí no cancela nada y le ' +
      'repite un aviso que ya leyó. **Si tiene más de un turno y te contestan la pregunta de ' +
      'cuál, mandá `inicio` con el día y la hora de ese, copiado del mensaje que se los ' +
      'nombró.**',
    argumentos: z.object({
      confirmado: z
        .boolean()
        .describe(
          '`false` la primera vez, para consultar el cargo. `true` cuando el cargo ya se ' +
            'avisó y el cliente dijo que sí: es el que cancela.',
        ),
      // **No es un id, y la diferencia es el requisito** (RF-7.4, A20b). Un id
      // sería una clave de la base y le dejaría al modelo apuntar a una fila que
      // nunca se mostró; esto es el día y la hora que el cliente leyó, y el
      // sistema lo resuelve adentro de **sus** turnos. Es la misma forma que
      // `preparar_turno`, y por eso el mismo patrón.
      inicio: z
        .string()
        .regex(HORARIO)
        .optional()
        .describe(
          'Solo si tiene varios turnos y te dijeron cuál: el día y la hora de **ese**, con ' +
            'huso, copiado del mensaje que se los nombró. Si no te lo dijeron, no lo mandes: ' +
            'el sistema sabe de cuál vienen hablando y, si no puede saberlo, pregunta.',
        ),
    }),
  },

  derivar_a_humano: {
    descripcion:
      'Pasa la conversación al barbero y deja de responder. Es el **último recurso** y no se ' +
      'deshace: son **dos casos** y nada más. Uno, que el cliente pida hablar con el barbero o ' +
      'con una persona. Dos, que traiga una queja que necesite la respuesta del barbero: un ' +
      'reclamo por un trabajo hecho o por plata. Un insulto **no es motivo**: se le contesta ' +
      'con calma y se sigue resolviendo. Un servicio que no está en la lista tampoco: se le ' +
      'ofrecen los que sí hay, y se deriva solo si insiste con ese.',
    argumentos: z.object({
      motivo: z
        .string()
        .trim()
        .min(1)
        .max(300)
        .describe('En una línea, qué pasó. Lo lee el barbero en el aviso.'),
    }),
  },
} satisfies Record<string, { descripcion: string; argumentos: z.ZodObject }>;

export type NombreDeHerramienta = keyof typeof HERRAMIENTAS_POR_NOMBRE;

export const NOMBRES_DE_HERRAMIENTAS = Object.keys(
  HERRAMIENTAS_POR_NOMBRE,
  // `Object.keys` pierde el tipo de las claves y acá se conoce exacto.
) as NombreDeHerramienta[];

/** Lo que se le manda a la API en cada llamada. */
export const HERRAMIENTAS: HerramientaDeClaude[] = NOMBRES_DE_HERRAMIENTAS.map((nombre) => ({
  name: nombre,
  description: HERRAMIENTAS_POR_NOMBRE[nombre].descripcion,
  input_schema: aEsquemaDeEntrada(HERRAMIENTAS_POR_NOMBRE[nombre].argumentos),
}));

/**
 * Si un nombre que devolvió el modelo es una herramienta que existe.
 *
 * Con `Object.hasOwn` y no con `in`: `in` recorre la cadena de prototipos, así
 * que `toString` pasaría por herramienta y el ciclo intentaría ejecutarla.
 */
export function esNombreDeHerramienta(valor: unknown): valor is NombreDeHerramienta {
  return typeof valor === 'string' && Object.hasOwn(HERRAMIENTAS_POR_NOMBRE, valor);
}

function aEsquemaDeEntrada(argumentos: z.ZodObject): EsquemaDeEntrada {
  // zod tipa su salida como JSON Schema genérico; lo que se usa de ahí es esto.
  const generado = z.toJSONSchema(argumentos, { io: 'input' }) as {
    properties?: Record<string, Record<string, unknown>>;
    required?: string[];
  };

  const properties: Record<string, Record<string, unknown>> = {};
  for (const [clave, propiedad] of Object.entries(generado.properties ?? {})) {
    const copia = { ...propiedad };
    // Con `format` presente, el patrón que zod agrega al lado es la misma cosa
    // dicha en cientos de caracteres, y viajan en cada llamada. Lo que valida
    // de verdad es el esquema de este lado, no lo que lee el modelo.
    if (copia.format !== undefined) delete copia.pattern;
    properties[clave] = copia;
  }

  return {
    type: 'object',
    properties,
    // El `$schema` que agrega zod queda afuera por lo mismo: la API no lo usa.
    ...(generado.required === undefined ? {} : { required: generado.required }),
    additionalProperties: false,
  };
}
