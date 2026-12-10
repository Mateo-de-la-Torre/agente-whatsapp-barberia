import type { LatenciasDelCiclo } from '../conversation/orchestrator';
import type { UsoDeTokens } from '../eval/correr';
import { ahorroDelCache, comoSalioElCache, costoEnDolares } from '../eval/precios';
import type { MensajeParaMandar } from '../messages/mensaje';
import type { ResultadoDeLaSesion } from './sesion';

/**
 * Lo que el simulador imprime.
 *
 * Son las dos cosas que en un teléfono no se pueden ver, y por las que D16 lo
 * prefiere antes que un número de prueba:
 *
 * 1. **El mensaje con su largo en caracteres, pieza por pieza.** Los límites de
 *    Meta son duros —20 un botón, 24 el título de una fila o de una sección, 72
 *    su descripción, 1024 el cuerpo de un mensaje interactivo— y en el teléfono
 *    un texto que se pasa no se ve: se ve recortado, o no llega. Desde T44 el
 *    puerto lleva el mensaje entero, así que la lista de servicios (T42) y los
 *    botones (T43) se dibujan acá con el largo de cada título y una marca cuando
 *    alguno se pasa. Es la deuda que esta misma tarea había dejado anotada.
 *    Desde T47 también la tarjeta de contacto de la derivación, que en el
 *    teléfono se ve como un segundo globo y acá como una línea más.
 * 2. **En qué rama terminó el ciclo.** En WhatsApp un "no contestó" se ve igual
 *    sea una conversación derivada (RF-6.5), el barbero escribiendo por el canal
 *    del cliente (RF-6.12) o un error interno. Acá se distinguen, con el RF al
 *    lado para poder ir a leer por qué.
 */

/** La sangría del cuerpo de un mensaje, para que se distinga de lo tecleado. */
const SANGRIA = '  ';

/**
 * Los caracteres que contaría una persona, y no las unidades UTF-16 que cuenta
 * `String.prototype.length`: un emoji suma uno, no dos. Con `length`, un mensaje
 * con emojis parecería pasarse de un límite que todavía respeta.
 */
export function largoEnCaracteres(texto: string): number {
  return [...texto].length;
}

/**
 * Los límites de `restricciones-whatsapp.md` que se pueden medir sobre un
 * mensaje ya armado. Están acá y no en el cliente porque acá es donde una
 * persona los lee antes de que el mensaje salga a un teléfono de verdad.
 */
const LIMITES = {
  cuerpoInteractivo: 1024,
  botonDeLista: 20,
  tituloDeSeccion: 24,
  tituloDeFila: 24,
  descripcionDeFila: 72,
  tituloDeBoton: 20,
} as const;

/** Un mensaje que habría salido por WhatsApp, con sus piezas interactivas. */
export function formatearEnviado(telefono: string, mensaje: MensajeParaMandar): string {
  const cuerpo = mensaje.texto
    .split('\n')
    .map((linea) => `${SANGRIA}${linea}`)
    .join('\n');

  return [`← a ${telefono} · ${contar(mensaje.texto)}`, cuerpo, ...piezas(mensaje)].join('\n');
}

/**
 * La lista y los botones, dibujados con el largo de cada título.
 *
 * Un mensaje sin nada interactivo no agrega una sola línea: la mayoría de los
 * mensajes son texto (D18) y el simulador se lee de corrido.
 */
function piezas(mensaje: MensajeParaMandar): string[] {
  const { lista, botones, contacto } = mensaje;
  const interactivo = lista !== undefined || botones !== undefined;
  if (!interactivo && contacto === undefined) return [];

  const lineas = interactivo
    ? [
        // El cuerpo de un mensaje interactivo tiene un tope propio, y el texto
        // del catálogo lleva los ocho servicios con su precio (T42): si se pasa,
        // Meta rechaza el mensaje entero y no solo la lista. Se mide y no se
        // repite: el texto ya se lee completo arriba.
        `${SANGRIA}${midiendo('el cuerpo', mensaje.texto, LIMITES.cuerpoInteractivo)}`,
      ]
    : // Una tarjeta no es un mensaje interactivo: el tope del cuerpo no le
      // aplica, y medirlo acá diría que hay un límite donde no hay ninguno.
      [];

  if (contacto !== undefined) {
    lineas.push(
      `${SANGRIA}tarjeta · ${contacto.nombre} · ${contacto.telefono} · ` +
        'sale como un segundo mensaje',
    );
  }

  if (lista !== undefined) {
    const filas = lista.secciones.flatMap((seccion) => seccion.filas);
    lineas.push(
      `${SANGRIA}lista · ${conLargo('botón', lista.boton, LIMITES.botonDeLista)} · ` +
        `${lista.secciones.length} secciones, ${filas.length} filas`,
    );

    for (const seccion of lista.secciones) {
      lineas.push(
        `${SANGRIA}${SANGRIA}${conLargo('sección', seccion.titulo, LIMITES.tituloDeSeccion)}`,
      );
      for (const fila of seccion.filas) {
        lineas.push(
          `${SANGRIA}${SANGRIA}${SANGRIA}${fila.id} · ` +
            `${conLargo('título', fila.titulo, LIMITES.tituloDeFila)} · ` +
            `${conLargo('descripción', fila.descripcion, LIMITES.descripcionDeFila)}`,
        );
      }
    }
  }

  if (botones !== undefined) {
    // El tope de 3 es el motivo por el que los horarios no van en botones (D18):
    // si alguna vez aparece un cuarto, es un mensaje que WhatsApp rechaza.
    lineas.push(`${SANGRIA}botones · ${botones.length} de 3 como máximo`);
    for (const boton of botones) {
      lineas.push(
        `${SANGRIA}${SANGRIA}${boton.id} · ` +
          `${conLargo('título', boton.titulo, LIMITES.tituloDeBoton)}`,
      );
    }
  }

  return lineas;
}

/**
 * Un campo con su largo, y la marca si se pasó del límite. La marca es el
 * punto: en el teléfono, un título de 25 caracteres no se ve largo, no se ve.
 */
function conLargo(campo: string, valor: string, limite: number): string {
  return `${campo} "${valor}" (${largoEnCaracteres(valor)})${pasado(valor, limite)}`;
}

/**
 * Lo mismo, pero sin repetir el valor: para el cuerpo del mensaje, que son
 * cientos de caracteres y ya se leen completos arriba. Correr el simulador fue
 * lo que mostró que imprimirlo dos veces tapaba todo lo demás.
 */
function midiendo(campo: string, valor: string, limite: number): string {
  return `${campo} mide ${largoEnCaracteres(valor)} de ${limite}` + `${pasado(valor, limite)}`;
}

/** La marca de que un campo no entra. Vacía cuando entra. */
function pasado(valor: string, limite: number): string {
  return largoEnCaracteres(valor) > limite ? ` ⚠ se pasa del límite de ${limite}` : '';
}

/**
 * Lo que costó la conversación, con la línea base al lado (R24, RF-7.1).
 *
 * **La línea base no es una corrida de ayer: es la primera vuelta de esta misma
 * conversación**, que es exactamente lo que se habría gastado sin la spec 007.
 * Por eso se puede poner al lado sin pagar dos veces, y por eso el porcentaje
 * que se imprime es el aumento que esta spec trajo y no una estimación.
 *
 * Los dos contadores ya existían desde R20 —el simulador arma dos clientes,
 * cada uno con su presupuesto— y su suma no se mostraba en ningún lado: en la
 * consola no se miraba y en el lote se informa solo la primera vuelta. Esto es
 * lo que vuelve visible el número que RF-7.1 pide.
 */
export function formatearGastoDeLaConversacion(gasto: {
  decision: UsoDeTokens;
  redaccion: UsoDeTokens;
  modelo: string;
  /**
   * Si el caché estaba puesto (R25). Hace falta además de los contadores
   * porque **los dos en cero es ambiguo**: puede ser que no se haya pedido o
   * que se haya pedido y no se activara, y lo segundo la API no lo avisa.
   */
  cacheando: boolean;
}): string {
  const { decision, redaccion, modelo } = gasto;
  const entrada = decision.entrada + redaccion.entrada;
  const salida = decision.salida + redaccion.salida;
  const tokens = `${conMiles(entrada)} de entrada, ${conMiles(salida)} de salida`;

  const laDecision = costoEnDolares(decision, modelo);
  const laRedaccion = costoEnDolares(redaccion, modelo);
  if (laDecision === null || laRedaccion === null) {
    return (
      `· la conversación gastó ${tokens} · sin precio conocido para ${modelo}, ` +
      'así que no se cobra a ojo'
    );
  }

  const renglones = [
    `· la conversación gastó US$ ${conCuatroDecimales(laDecision + laRedaccion)} · ${tokens}` +
      ` (${modelo})`,
    `${SANGRIA}decisión   US$ ${conCuatroDecimales(laDecision)} · ` +
      `${conMiles(decision.entrada)} de entrada, ${conMiles(decision.salida)} de salida`,
    `${SANGRIA}redacción  US$ ${conCuatroDecimales(laRedaccion)} · ` +
      `${conMiles(redaccion.entrada)} de entrada, ${conMiles(redaccion.salida)} de salida`,
  ];

  // El porcentaje solo cuando hay con qué compararlo y algo que comparar: una
  // conversación de puros mensajes deterministas no manda ni un borrador, y
  // anunciarle un aumento del 0 % sería ruido.
  if (laRedaccion > 0 && laDecision > 0) {
    const aumento = Math.round((laRedaccion / laDecision) * 100);
    renglones.push(
      `${SANGRIA}sin la segunda vuelta habría salido US$ ${conCuatroDecimales(laDecision)}: ` +
        `la redacción suma un ${aumento} %`,
    );
  }

  renglones.push(...renglonesDelCache(gasto));

  return renglones.join('\n');
}

/**
 * El caché de prompt de la conversación, con el ahorro **y su signo** (R25).
 *
 * Tres estados y no dos, porque confundirlos es lo que hace que un caché se dé
 * por bueno sin medirlo:
 *
 * - **Rindió**: se leyó más de lo que costó escribir.
 * - **Se escribió y no se leyó**: la entrada vive 5 minutos y la conversación
 *   terminó antes de volver a usarla. Salió **más caro** que no cachear, y
 *   decir *“ahorró US$ 0,0000”* ahí sería mentir con un cero.
 * - **No se activó**: los dos contadores en cero con el caché puesto. El
 *   prefijo no llegó al mínimo del modelo, y la API **no devuelve ningún
 *   error**: sin este renglón, la corrida con caché se lee igual que la
 *   corrida sin caché y la comparación de RNF-4 no compara nada.
 */
function renglonesDelCache(gasto: {
  decision: UsoDeTokens;
  redaccion: UsoDeTokens;
  modelo: string;
  cacheando: boolean;
}): string[] {
  if (!gasto.cacheando) return [];

  const { decision, redaccion, modelo } = gasto;
  const escrito = decision.cacheEscrito + redaccion.cacheEscrito;
  const leido = decision.cacheLeido + redaccion.cacheLeido;
  const juntos: UsoDeTokens = { entrada: 0, salida: 0, cacheEscrito: escrito, cacheLeido: leido };

  if (comoSalioElCache(juntos) === 'no_se_activo') {
    return [
      `${SANGRIA}caché puesto y **no se activó**: ni un token cacheado. El prefijo no llegó ` +
        'al mínimo del modelo, o no se repitió ninguna llamada.',
    ];
  }

  const ahorro = ahorroDelCache(juntos, modelo);
  const cuanto =
    ahorro === null
      ? `sin precio conocido para ${modelo}`
      : ahorro >= 0
        ? `ahorró US$ ${conCuatroDecimales(ahorro)} contra no cachear`
        : `costó US$ ${conCuatroDecimales(-ahorro)} de más: se escribió y no se llegó a leer`;

  return [`${SANGRIA}caché: ${conMiles(escrito)} escritos y ${conMiles(leido)} leídos · ${cuanto}`];
}

/** Cuatro decimales y coma, como el costo del juez: una conversación sale centavos. */
function conCuatroDecimales(numero: number): string {
  return numero.toFixed(4).replace('.', ',');
}

/** Miles con punto, como el reporte del lote. */
function conMiles(numero: number): string {
  return numero.toLocaleString('es-AR');
}

/**
 * El reparto del tiempo del ciclo, en una línea (R24, RF-7.3).
 *
 * Es la tercera cosa que en un teléfono no se puede ver, y tampoco se ve en la
 * base entre mensaje y mensaje: cuál de las dos vueltas se está llevando el
 * tiempo. De eso cuelga RF-7.3 —*si la segunda vuelta se vuelve el cuello de
 * botella, se saca*—, y una decisión así no se toma con un promedio de la
 * semana: se toma viéndolo mensaje por mensaje, que es lo que esta línea hace.
 *
 * **Lo que falta no se imprime como cero**, igual que la columna no lo guarda:
 * un `determinista` sin número al lado es el dato —esa llamada no se gastó— y
 * no un agujero.
 */
export function formatearLatencias(latencias: LatenciasDelCiclo): string {
  const { decisionMs, redaccionMs, redaccion } = latencias;
  const vueltas = [
    decisionMs === null ? null : `decisión ${decisionMs} ms`,
    redaccionMs === null ? null : `redacción ${redaccionMs} ms`,
    redaccion,
  ].filter((parte): parte is string => parte !== null);

  const reparto = vueltas.length === 0 ? '' : ` (${vueltas.join(' · ')})`;

  return `${latencias.cicloMs} ms${reparto}`;
}

/** En qué terminó el mensaje que se acaba de mandar. */
export function formatearResultado(resultado: ResultadoDeLaSesion): string {
  if (resultado.tipo === 'duplicado') {
    return '· duplicado: ese waMessageId ya lo habíamos recibido, así que no se volvió a procesar.';
  }

  if (resultado.tipo === 'sin_ciclo') {
    return resultado.estado === 'ocupado'
      ? '· ocupado: el lock de esta conversación lo tiene otro proceso (¿está corriendo el servidor?). ' +
          'El mensaje quedó pendiente y lo levanta el próximo.'
      : '· sin pendientes: otro proceso ya se llevó este mensaje.';
  }

  const juntados =
    resultado.mensajes > 1 ? ` · se juntaron ${resultado.mensajes} mensajes en un ciclo` : '';

  switch (resultado.resultado.tipo) {
    case 'respondido':
      return (
        `· respondido${juntados} · ${formatearLatencias(resultado.resultado.latencias)}` +
        ` · EventoAgente ${resultado.resultado.eventoId}`
      );
    case 'administrador':
      return (
        '· sos el administrador de esta barbería (RF-6.12): el ciclo cortó antes de crear ' +
        'Cliente y Conversacion, y no dejó EventoAgente.'
      );
    case 'derivada':
      return (
        '· la conversación está derivada a un humano (RF-6.5): el agente no contesta hasta que ' +
        'venza la derivación.'
      );
    case 'error':
      return resultado.resultado.eventoId === null
        ? '· el ciclo falló antes de que hubiera conversación, así que no quedó ningún evento. ' +
            'El motivo está en el log de arriba.'
        : `· el ciclo falló${juntados} · EventoAgente ${resultado.resultado.eventoId} ` +
            '(con resultado ERROR_INTERNO). El motivo está en el log de arriba.';
  }
}

/** Con qué se está conversando, y qué de todo esto todavía es de prueba. */
export function formatearBienvenida(datos: {
  barberia: { id: string; nombre: string };
  telefono: string;
  esAdministrador?: boolean;
  /**
   * Con qué modelo se va a hablar, o `null` si es el maniquí. Que esté a la
   * vista no es decoración: a partir de ahí cada mensaje que se escriba es una
   * llamada a la API y cuesta plata.
   */
  modelo?: string | null;
}): string {
  const { barberia, telefono, esAdministrador = false, modelo = null } = datos;

  const lineas = [
    `Simulador del agente — ${barberia.nombre} (${barberia.id})`,
    `Escribís como ${telefono}.`,
    modelo === null
      ? 'El agente es el maniquí de T29: decide siempre lo mismo y no pasa por el modelo. Con ' +
        '`--claude` habla con el de verdad (T34), que cuesta tokens. Nada sale por WhatsApp: lo ' +
        'que habría salido se imprime acá (T44).'
      : `El agente habla con ${modelo}: cada mensaje es una llamada a la API (T34). Anotar tu ` +
        'nombre y listar los servicios se ejecutan de verdad contra la base (T35), y los ' +
        'horarios libres salen de la grilla y de los turnos tomados (T36). Preparar y ' +
        'confirmar un turno **escriben en la agenda de verdad** (T37), y consultar y cancelar ' +
        'también: **cancelar libera el horario de verdad** (T38). Una queja o un pedido que no ' +
        'mapea a nada deriva al barbero, y de ahí en más el agente no te contesta más (T39). ' +
        'Nada sale por WhatsApp: se imprime acá (T44).',
  ];

  if (esAdministrador) {
    // Sin este aviso el simulador parecería no andar: el ciclo corta antes de
    // abrir la conversación y no hay respuesta que mostrar.
    lineas.push(
      'Ojo: ese número es el del barbero, así que cada mensaje va a cortar por RF-6.12. ' +
        'Para escribir como un cliente, arrancá con `--telefono <número>`.',
    );
  }

  lineas.push('`/ayuda` para los comandos · `/salir` para cortar.');

  return lineas.join('\n');
}

function contar(texto: string): string {
  const largo = largoEnCaracteres(texto);

  return largo === 1 ? '1 carácter' : `${largo} caracteres`;
}
