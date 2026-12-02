import type { calendar_v3 } from 'googleapis';
import type { Intervalo } from '../domain/ocupacion-externa';
import { comienzoDelDia } from '../domain/time';

export const CLAVE_DE_LA_MARCA_PROPIA = 'agenteBarberia';
export const LARGO_MAXIMO_DE_CLAVE = 44;
export const TIPO_POR_OMISION = 'default';
export const TIPOS_QUE_OCUPAN_POR_OMISION = ['default', 'outOfOffice', 'focusTime'] as const;

export const TIPOS_CONOCIDOS = [
  'default',
  'birthday',
  'focusTime',
  'fromGmail',
  'outOfOffice',
  'workingLocation',
] as const;

export type { Intervalo };

export type MotivoDeDescarte = 'propio' | 'no-bloquea' | 'tipo-que-no-ocupa' | 'cancelado';

export type Lectura =
  { ocupa: true; intervalo: Intervalo } | { ocupa: false; motivo: MotivoDeDescarte };

export interface ContextoDeLectura {
  zona: string;
  tiposQueOcupan: readonly string[];
}

export class ErrorDeEventoIlegible extends Error {
  readonly eventId: string;

  constructor(detalle: string, eventId: string | null | undefined) {
    const id = eventId ?? 'sin id';
    super(`No se pudo leer el evento ${id}: ${detalle}`);
    this.name = 'ErrorDeEventoIlegible';
    this.eventId = id;
  }
}

export function esPropio(evento: calendar_v3.Schema$Event): boolean {
  const marca = evento.extendedProperties?.private?.[CLAVE_DE_LA_MARCA_PROPIA];

  return typeof marca === 'string' && marca.length > 0;
}

export function tipoDelEvento(evento: calendar_v3.Schema$Event): string {
  const tipo = evento.eventType;
  if (typeof tipo !== 'string' || tipo === '') return TIPO_POR_OMISION;

  return TIPOS_CONOCIDOS.includes(tipo as (typeof TIPOS_CONOCIDOS)[number])
    ? tipo
    : TIPO_POR_OMISION;
}

export function leerEvento(evento: calendar_v3.Schema$Event, contexto: ContextoDeLectura): Lectura {
  if (esPropio(evento)) return { ocupa: false, motivo: 'propio' };

  if (evento.transparency === 'transparent') return { ocupa: false, motivo: 'no-bloquea' };

  if (!contexto.tiposQueOcupan.includes(tipoDelEvento(evento))) {
    return { ocupa: false, motivo: 'tipo-que-no-ocupa' };
  }

  if (evento.status === 'cancelled') return { ocupa: false, motivo: 'cancelado' };

  return { ocupa: true, intervalo: intervaloDelEvento(evento, contexto.zona) };
}

export function intervalosQueOcupan(
  eventos: readonly calendar_v3.Schema$Event[],
  contexto: ContextoDeLectura,
): Intervalo[] {
  const intervalos: Intervalo[] = [];

  for (const evento of eventos) {
    const lectura = leerEvento(evento, contexto);
    if (lectura.ocupa) intervalos.push(lectura.intervalo);
  }

  return intervalos;
}

export function intervaloDelEvento(evento: calendar_v3.Schema$Event, zona: string): Intervalo {
  const intervalo = conHora(evento) ?? deDiaCompleto(evento, zona);

  if (intervalo === null) {
    throw new ErrorDeEventoIlegible(
      'no tiene un inicio y un fin que se puedan leer, los dos con hora o los dos de día completo',
      evento.id,
    );
  }

  if (intervalo.fin.getTime() < intervalo.inicio.getTime()) {
    throw new ErrorDeEventoIlegible(
      `termina antes de empezar (${intervalo.inicio.toISOString()} → ${intervalo.fin.toISOString()})`,
      evento.id,
    );
  }

  return intervalo;
}

function conHora(evento: calendar_v3.Schema$Event): Intervalo | null {
  const inicio = instante(evento.start?.dateTime);
  const fin = instante(evento.end?.dateTime);

  if (evento.start?.dateTime != null || evento.end?.dateTime != null) {
    if (inicio === null || fin === null) {
      throw new ErrorDeEventoIlegible(
        `las horas no se pudieron interpretar (start "${evento.start?.dateTime ?? '—'}", ` +
          `end "${evento.end?.dateTime ?? '—'}")`,
        evento.id,
      );
    }
  }

  return inicio === null || fin === null ? null : { inicio, fin };
}

function deDiaCompleto(evento: calendar_v3.Schema$Event, zona: string): Intervalo | null {
  const inicio = evento.start?.date;
  const fin = evento.end?.date;

  if (typeof inicio !== 'string' || typeof fin !== 'string') return null;

  try {
    return { inicio: comienzoDelDia(inicio, zona), fin: comienzoDelDia(fin, zona) };
  } catch (error) {
    throw new ErrorDeEventoIlegible(
      error instanceof Error ? error.message : String(error),
      evento.id,
    );
  }
}

function instante(valor: string | null | undefined): Date | null {
  if (typeof valor !== 'string' || valor === '') return null;

  const fecha = new Date(valor);

  return Number.isNaN(fecha.getTime()) ? null : fecha;
}
