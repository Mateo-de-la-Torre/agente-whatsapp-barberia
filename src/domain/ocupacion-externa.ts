import type { HorarioDeclarado } from './availability';
import { aUtc, diaSemanaLocal, fechasEntre } from './time';

const FORMATO_HORA = /^\d{2}:\d{2}$/;
const MINUTO_MS = 60_000;

export interface Intervalo {
  inicio: Date;
  fin: Date;
}

/**
 * Si dos ratos se pisan, aunque sea un minuto (RF-3.2).
 *
 * **Pegados no se pisan**: el evento que termina a las 14:00 no toca el bloque
 * que arranca a las 14:00, y un intervalo de duración cero no ocupa nada, ni
 * siquiera el instante en el que cae.
 *
 * Vive acá y no adentro de `instantesOcupados` porque tiene dos usos: la
 * sincronización, que pregunta por cada bloque de la ventana, y la verificación
 * previa a confirmar (C21), que pregunta por los bloques de un turno. Si cada
 * una tuviera su propia comparación, la de un lado podría contar los bordes y la
 * del otro no, y el agente negaría un turno que la grilla ofrece.
 */
export function sePisan(uno: Intervalo, otro: Intervalo): boolean {
  const unoDesde = uno.inicio.getTime();
  const unoHasta = uno.fin.getTime();
  const otroDesde = otro.inicio.getTime();
  const otroHasta = otro.fin.getTime();

  return (
    unoDesde < unoHasta && otroDesde < otroHasta && unoDesde < otroHasta && unoHasta > otroDesde
  );
}

export interface ServicioDeLaGrilla {
  bloques: number;
  horarios: readonly HorarioDeclarado[];
}

export interface ParametrosDeGrilla {
  zonaHoraria: string;
  bloqueMinutos: number;
}

export interface VentanaDeGrilla {
  servicios: readonly ServicioDeLaGrilla[];
  parametros: ParametrosDeGrilla;
  desde: Date;
  hasta: Date;
}

export function construirGrilla(args: VentanaDeGrilla): Date[] {
  const { servicios, parametros, desde, hasta } = args;

  validarParametros(parametros);
  for (const servicio of servicios) validarServicio(servicio);
  validarInstante(desde, 'El comienzo de la ventana');
  validarInstante(hasta, 'El fin de la ventana');

  const zona = parametros.zonaHoraria;
  const paso = parametros.bloqueMinutos * MINUTO_MS;
  const instantes = new Set<number>();

  for (const fecha of fechasEntre(desde, hasta, zona)) {
    const dia = diaSemanaLocal(fecha, zona);

    for (const servicio of servicios) {
      for (const horario of servicio.horarios) {
        if (horario.diaSemana !== dia) continue;

        const base = instanteDeclarado(fecha, horario.hora, zona);
        if (base === null) continue;

        for (let k = 0; k < servicio.bloques; k += 1) instantes.add(base + k * paso);
      }
    }
  }

  return [...instantes]
    .filter((instante) => instante >= desde.getTime() && instante < hasta.getTime())
    .sort((uno, otro) => uno - otro)
    .map((instante) => new Date(instante));
}

export function instantesOcupados(
  args: VentanaDeGrilla & { intervalos: readonly Intervalo[] },
): Date[] {
  const { intervalos, parametros } = args;

  for (const intervalo of intervalos) validarIntervalo(intervalo);

  const duracion = parametros.bloqueMinutos * MINUTO_MS;

  return construirGrilla(args).filter((bloque) => {
    const rato: Intervalo = { inicio: bloque, fin: new Date(bloque.getTime() + duracion) };

    return intervalos.some((intervalo) => sePisan(rato, intervalo));
  });
}

/**
 * El instante de un horario declarado, o `null` si esa hora local no existe ese
 * día. Es `instanteDe` de `availability.ts`, con el mismo motivo y a propósito:
 * si ese módulo saltea las 02:30 del día en que el reloj salta, ese candidato no
 * existe ese día, así que acá tampoco hay nada que tapar. Hacerlo fallar
 * voltearía el ciclo de sincronización entero, que es peor que de más.
 */
function instanteDeclarado(fecha: string, hora: string, zona: string): number | null {
  try {
    return aUtc(fecha, hora, zona).getTime();
  } catch {
    return null;
  }
}

function validarParametros(parametros: ParametrosDeGrilla): void {
  if (!Number.isInteger(parametros.bloqueMinutos) || parametros.bloqueMinutos < 1) {
    throw new Error(
      `El tamaño de bloque tiene que ser un entero positivo de minutos, y llegó ${parametros.bloqueMinutos}.`,
    );
  }
}

function validarServicio(servicio: ServicioDeLaGrilla): void {
  if (!Number.isInteger(servicio.bloques) || servicio.bloques < 1) {
    throw new Error(`Un servicio ocupa al menos un bloque entero, y llegó ${servicio.bloques}.`);
  }
  for (const { diaSemana, hora } of servicio.horarios) {
    if (!Number.isInteger(diaSemana) || diaSemana < 0 || diaSemana > 6) {
      throw new Error(
        `El día de la semana de un horario declarado va de 0 (domingo) a 6 (sábado), y llegó ${diaSemana}.`,
      );
    }
    if (!FORMATO_HORA.test(hora)) {
      throw new Error(`La hora declarada "${hora}" no es una hora válida en formato HH:mm.`);
    }
  }
}

function validarIntervalo(intervalo: Intervalo): void {
  validarInstante(intervalo.inicio, 'El comienzo de un intervalo ocupado');
  validarInstante(intervalo.fin, 'El fin de un intervalo ocupado');

  if (intervalo.fin.getTime() < intervalo.inicio.getTime()) {
    throw new Error(
      `Un intervalo ocupado no termina antes de empezar: llegó ` +
        `${intervalo.inicio.toISOString()} → ${intervalo.fin.toISOString()}.`,
    );
  }
}

function validarInstante(instante: Date, que: string): void {
  if (Number.isNaN(instante.getTime())) {
    throw new Error(`${que} no es una fecha válida.`);
  }
}
