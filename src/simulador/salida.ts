import type { ResultadoDeLaSesion } from './sesion';

/**
 * Lo que el simulador imprime.
 *
 * Son las dos cosas que en un teléfono no se pueden ver, y por las que D16 lo
 * prefiere antes que un número de prueba:
 *
 * 1. **El mensaje con su largo en caracteres.** Los límites de Meta son duros
 *    —20 un botón, 24 el título de una fila, 72 su descripción— y en el teléfono
 *    un texto que se pasa no se ve: se ve recortado, o no llega.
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

/** Un mensaje que habría salido por WhatsApp. El envío real es T44. */
export function formatearEnviado(telefono: string, texto: string): string {
  const cuerpo = texto
    .split('\n')
    .map((linea) => `${SANGRIA}${linea}`)
    .join('\n');

  return `← a ${telefono} · ${contar(texto)}\n${cuerpo}`;
}

/** En qué terminó el mensaje que se acaba de mandar. */
export function formatearResultado(resultado: ResultadoDeLaSesion): string {
  if (resultado.tipo === 'duplicado') {
    return '· duplicado: ese waMessageId ya estaba en el historial, así que no se volvió a procesar.';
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
      return `· respondido${juntados} · EventoAgente ${resultado.resultado.eventoId}`;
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
