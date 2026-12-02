import type { HorarioDeclarado } from './availability';
import { aUtc, diaSemanaLocal, fechasEntre } from './time';

const FORMATO_HORA = /^\d{2}:\d{2}$/;
const MINUTO_MS = 60_000;

export interface Intervalo {
  inicio: Date;
  fin: Date;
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
    const inicio = bloque.getTime();
    const fin = inicio + duracion;

    return intervalos.some((intervalo) => {
      const desde = intervalo.inicio.getTime();
      const hasta = intervalo.fin.getTime();

      return desde < hasta && inicio < hasta && fin > desde;
    });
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
