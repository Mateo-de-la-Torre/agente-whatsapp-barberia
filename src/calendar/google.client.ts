import { type calendar_v3, google } from 'googleapis';

export const ALCANCE = ['https://www.googleapis.com/auth/calendar'] as const;
export const TIMEOUT_MILISEGUNDOS = 10_000;
export const MAXIMO_POR_PAGINA = 2500;
export const VERSION_DE_ETIQUETAS = 0;

const RECORTE_DEL_MENSAJE = 300;

export class ErrorDeGoogleCalendar extends Error {
  readonly codigo?: number;
  readonly calendarId?: string;

  constructor(mensaje: string, datos: { codigo?: number; calendarId?: string } = {}) {
    super(mensaje);
    this.name = 'ErrorDeGoogleCalendar';
    this.codigo = datos.codigo;
    this.calendarId = datos.calendarId;
  }
}

// `eventLabelVersion` existe en la API REST —RF-2.8, medido el 2026-11-29: el
// colorId fue y volvió mandándolo— pero NO está en los tipos de
// googleapis@144.0.0, que van detrás. La intersección es la forma de mandarlo
// sin un `any` en el borde: si una versión futura lo agrega, esto sigue
// compilando y la línea se puede borrar.
export type ParametrosDeAlta = calendar_v3.Params$Resource$Events$Insert & {
  eventLabelVersion?: number;
};
export type ParametrosDeCambio = calendar_v3.Params$Resource$Events$Patch & {
  eventLabelVersion?: number;
};

export interface EventosDeGoogle {
  list(
    parametros: calendar_v3.Params$Resource$Events$List,
  ): Promise<{ data: calendar_v3.Schema$Events }>;
  insert(parametros: ParametrosDeAlta): Promise<{ data: calendar_v3.Schema$Event }>;
  patch(parametros: ParametrosDeCambio): Promise<{ data: calendar_v3.Schema$Event }>;
  delete(parametros: calendar_v3.Params$Resource$Events$Delete): Promise<unknown>;
}

export interface ClienteDeCalendario {
  listarEventos(args: {
    calendarId: string;
    desde: Date;
    hasta: Date;
    propiedadPrivada?: string;
  }): Promise<calendar_v3.Schema$Event[]>;
  crearEvento(args: { calendarId: string; evento: calendar_v3.Schema$Event }): Promise<string>;
  actualizarEvento(args: {
    calendarId: string;
    eventId: string;
    cambios: calendar_v3.Schema$Event;
  }): Promise<void>;
  borrarEvento(args: { calendarId: string; eventId: string }): Promise<void>;
}

export function crearEventosDeGoogle(opciones: {
  email: string;
  clavePrivada: string;
  timeoutMs?: number;
}): EventosDeGoogle {
  const auth = new google.auth.JWT({
    email: opciones.email,
    key: opciones.clavePrivada,
    scopes: [...ALCANCE],
  });

  return google.calendar({
    version: 'v3',
    auth,
    timeout: opciones.timeoutMs ?? TIMEOUT_MILISEGUNDOS,
  }).events;
}

function codigoDe(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;

  const posible = (error as { code?: unknown; status?: unknown }).code ?? undefined;
  if (typeof posible === 'number') return posible;
  if (typeof posible === 'string' && /^\d+$/.test(posible)) return Number(posible);

  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' ? status : undefined;
}

function sinCredencial(texto: string): string {
  const limpio = texto
    .replace(/-----BEGIN[\s\S]*?-----END[^-]*-----/g, '<clave privada>')
    .replace(/-----BEGIN [A-Z ]*-----/g, '<clave privada>')
    .replace(/[A-Za-z0-9+/=]{40,}/g, '<recortado>');

  return limpio.length > RECORTE_DEL_MENSAJE ? `${limpio.slice(0, RECORTE_DEL_MENSAJE)}…` : limpio;
}

function comoErrorPropio(error: unknown, contexto: string, calendarId: string) {
  if (error instanceof ErrorDeGoogleCalendar) return error;

  const codigo = codigoDe(error);
  const detalle = error instanceof Error ? sinCredencial(error.message) : 'sin detalle';
  const conCodigo = codigo === undefined ? '' : ` [${codigo}]`;

  return new ErrorDeGoogleCalendar(`${contexto}${conCodigo}: ${detalle}`, { codigo, calendarId });
}

async function conErrorPropio<T>(
  contexto: string,
  calendarId: string,
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw comoErrorPropio(error, contexto, calendarId);
  }
}

export function crearClienteDeCalendario(puertos: {
  eventos: EventosDeGoogle;
}): ClienteDeCalendario {
  const { eventos } = puertos;

  return {
    async listarEventos({ calendarId, desde, hasta, propiedadPrivada }) {
      const juntados: calendar_v3.Schema$Event[] = [];
      let pageToken: string | undefined;

      do {
        const respuesta = await conErrorPropio('no se pudo leer el calendario', calendarId, () =>
          eventos.list({
            calendarId,
            timeMin: desde.toISOString(),
            timeMax: hasta.toISOString(),
            singleEvents: true,
            maxResults: MAXIMO_POR_PAGINA,
            ...(propiedadPrivada === undefined
              ? {}
              : { privateExtendedProperty: [propiedadPrivada] }),
            ...(pageToken === undefined ? {} : { pageToken }),
          }),
        );

        juntados.push(...(respuesta.data.items ?? []));
        pageToken = respuesta.data.nextPageToken ?? undefined;
      } while (pageToken !== undefined);

      return juntados;
    },

    async crearEvento({ calendarId, evento }) {
      const respuesta = await conErrorPropio('no se pudo crear el evento', calendarId, () =>
        eventos.insert({
          calendarId,
          eventLabelVersion: VERSION_DE_ETIQUETAS,
          requestBody: evento,
        }),
      );

      const id = respuesta.data.id;
      if (typeof id !== 'string' || id === '') {
        throw new ErrorDeGoogleCalendar('el evento se creó pero Google no devolvió su id', {
          calendarId,
        });
      }

      return id;
    },

    async actualizarEvento({ calendarId, eventId, cambios }) {
      await conErrorPropio('no se pudo actualizar el evento', calendarId, () =>
        eventos.patch({
          calendarId,
          eventId,
          eventLabelVersion: VERSION_DE_ETIQUETAS,
          requestBody: cambios,
        }),
      );
    },

    async borrarEvento({ calendarId, eventId }) {
      await conErrorPropio('no se pudo borrar el evento', calendarId, () =>
        eventos.delete({ calendarId, eventId }),
      );
    },
  };
}
