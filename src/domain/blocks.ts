/**
 * Qué bloques de la agenda consume un turno (RF-2.6, RF-2.7).
 *
 * La agenda se lleva en bloques de tamaño fijo por barbería —40 minutos en el
 * piloto, porque el corte de pelo es el servicio más pedido y dura 40— y cada
 * turno ocupa los bloques enteros que necesite. `BloqueOcupado` guarda una fila
 * por bloque, y su índice único por (barbería, inicio) es lo que hace imposible
 * la doble reserva (D1).
 *
 * Aritmética de instantes y nada más: no sabe de zonas horarias, de horarios
 * declarados ni de la pausa del mediodía. Esa ignorancia es deliberada. Los
 * horarios en que un servicio puede empezar son un dato de `HorarioServicio`
 * (RF-2.5), y la pausa del mediodía es la ausencia de renglones entre las 12:40 y
 * las 14:00. Si esta función intentara saltearla, un turno que de verdad corre de
 * 12:00 a 13:15 marcaría ocupadas las 14:00 y dejaría libres las 12:40.
 *
 * Funciones puras, sin Prisma ni red adentro.
 */

/**
 * Los instantes de inicio de cada bloque que ocupa un turno, empezando por el
 * suyo. Un servicio de un bloque devuelve un solo elemento; uno de dos devuelve
 * el suyo y el siguiente.
 *
 * Se devuelven **todos** los bloques y no solo el primero porque de eso depende
 * RF-2.7: la ocupación "hacia atrás" no necesita lógica propia, sale de comparar
 * la lista completa contra los bloques ya tomados. Una tintura de las 09:20 pide
 * `{09:20, 10:00}`, así que un corte a las 10:00 la descarta.
 *
 * `inicio` tiene que caer en un minuto exacto: ver el comentario de la validación.
 */
export function bloquesQueOcupa(inicio: Date, bloques: number, tamanoMinutos: number): Date[] {
  if (Number.isNaN(inicio.getTime())) {
    throw new Error('El inicio del turno no es una fecha válida.');
  }
  if (!Number.isInteger(bloques) || bloques < 1) {
    throw new Error(`Un turno ocupa al menos un bloque entero, y se pidieron ${bloques}.`);
  }
  if (!Number.isInteger(tamanoMinutos) || tamanoMinutos < 1) {
    throw new Error(
      `El tamaño de bloque tiene que ser un entero positivo de minutos, y llegó ${tamanoMinutos}.`,
    );
  }

  // Un inicio con segundos o milisegundos se inserta en BloqueOcupado sin
  // protestar, pero deja de ser igual a cualquier otro bloque de la grilla: el
  // índice único no detecta la colisión y dos turnos comparten tiempo. `new Date()`
  // trae milisegundos, así que el descuido es de una línea y el síntoma aparece
  // mucho después. Se corta acá, que es por donde pasan todos los bloques.
  if (inicio.getUTCSeconds() !== 0 || inicio.getUTCMilliseconds() !== 0) {
    throw new Error(
      `El inicio de un bloque cae en un minuto exacto, sin segundos ni milisegundos: ` +
        `llegó ${inicio.toISOString()}.`,
    );
  }

  const paso = tamanoMinutos * 60 * 1000;
  return Array.from({ length: bloques }, (_, i) => new Date(inicio.getTime() + i * paso));
}

/**
 * Cuántos bloques necesita una duración, redondeando hacia arriba (RF-2.6).
 *
 * `Servicio.bloques` guarda este número en lugar de calcularlo en cada consulta,
 * así que esta función es con qué se verifica que lo guardado sea coherente: un
 * servicio de 90 minutos cargado con `bloques = 2` sobrevende la agenda, porque
 * el turno corre 90 minutos y la base reserva 80.
 */
export function bloquesNecesarios(duracionMin: number, tamanoMinutos: number): number {
  if (!Number.isInteger(duracionMin) || duracionMin < 1) {
    throw new Error(
      `La duración tiene que ser un entero positivo de minutos, y llegó ${duracionMin}.`,
    );
  }
  if (!Number.isInteger(tamanoMinutos) || tamanoMinutos < 1) {
    throw new Error(
      `El tamaño de bloque tiene que ser un entero positivo de minutos, y llegó ${tamanoMinutos}.`,
    );
  }

  return Math.ceil(duracionMin / tamanoMinutos);
}
