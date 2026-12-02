import type { PrismaClient } from '@prisma/client';
import type { calendar_v3 } from 'googleapis';
import { type Intervalo, instantesOcupados } from '../domain/ocupacion-externa';
import { intervalosQueOcupan } from './evento';
import type { ClienteDeCalendario } from './google.client';

export const ORIGEN_CALENDARIO = 'calendar';

const DIA_MS = 24 * 60 * 60 * 1000;

export type BaseDeSincronizacion = Pick<
  PrismaClient,
  'barberia' | 'servicio' | 'bloqueOcupado' | 'colisionCalendario' | '$transaction'
>;

export interface PuertosDeSincronizacion {
  db: BaseDeSincronizacion;
  calendario: ClienteDeCalendario;
}

export interface ResultadoDeSincronizacion {
  desde: Date;
  hasta: Date;
  calendarios: number;
  eventos: number;
  intervalos: number;
  instantes: number;
  borrados: number;
  insertados: number;
  colisiones: number;
}

export async function sincronizarCalendario(
  puertos: PuertosDeSincronizacion,
  args: { barberiaId: string; ahora: Date },
): Promise<ResultadoDeSincronizacion> {
  const { db, calendario } = puertos;
  const { barberiaId, ahora } = args;

  if (Number.isNaN(ahora.getTime())) {
    throw new Error('El instante de la sincronización no es una fecha válida.');
  }

  const barberia = await db.barberia.findUniqueOrThrow({
    where: { id: barberiaId },
    select: {
      zonaHoraria: true,
      bloqueMinutos: true,
      ventanaSincronizacionDias: true,
      googleCalendariosLectura: true,
      tiposEventoQueOcupan: true,
    },
  });

  const desde = new Date(ahora.getTime());
  const hasta = new Date(ahora.getTime() + barberia.ventanaSincronizacionDias * DIA_MS);

  const calendarios = barberia.googleCalendariosLectura;

  if (calendarios.length === 0) {
    return {
      desde,
      hasta,
      calendarios: 0,
      eventos: 0,
      intervalos: 0,
      instantes: 0,
      borrados: 0,
      insertados: 0,
      colisiones: 0,
    };
  }

  const servicios = await db.servicio.findMany({
    where: { barberiaId, activo: true },
    select: { bloques: true, horarios: { select: { diaSemana: true, hora: true } } },
  });

  const leidos: calendar_v3.Schema$Event[] = [];
  for (const calendarId of calendarios) {
    leidos.push(...(await calendario.listarEventos({ calendarId, desde, hasta })));
  }

  const intervalos: Intervalo[] = intervalosQueOcupan(leidos, {
    zona: barberia.zonaHoraria,
    tiposQueOcupan: barberia.tiposEventoQueOcupan,
  });

  const instantes = instantesOcupados({
    servicios,
    parametros: { zonaHoraria: barberia.zonaHoraria, bloqueMinutos: barberia.bloqueMinutos },
    desde,
    hasta,
    intervalos,
  });

  const { borrados, insertados, colisiones } = await db.$transaction(async (tx) => {
    const borrado = await tx.bloqueOcupado.deleteMany({
      where: {
        barberiaId,
        origen: ORIGEN_CALENDARIO,
        inicio: { gte: desde, lt: hasta },
      },
    });

    const choques = await colisionesDeLaVentana(tx, barberiaId, instantes);

    const insertado = await tx.bloqueOcupado.createMany({
      data: instantes.map((inicio) => ({ barberiaId, inicio, origen: ORIGEN_CALENDARIO })),
      skipDuplicates: true,
    });

    for (const choque of choques) {
      await tx.colisionCalendario.upsert({
        where: { turnoId_inicio: { turnoId: choque.turnoId, inicio: choque.inicio } },
        create: { barberiaId, turnoId: choque.turnoId, inicio: choque.inicio },
        update: {},
      });
    }

    return { borrados: borrado.count, insertados: insertado.count, colisiones: choques.length };
  });

  return {
    desde,
    hasta,
    calendarios: calendarios.length,
    eventos: leidos.length,
    intervalos: intervalos.length,
    instantes: instantes.length,
    borrados,
    insertados,
    colisiones,
  };
}

async function colisionesDeLaVentana(
  tx: Pick<BaseDeSincronizacion, 'bloqueOcupado'>,
  barberiaId: string,
  instantes: Date[],
): Promise<{ turnoId: string; inicio: Date }[]> {
  if (instantes.length === 0) return [];

  const sobrevivientes = await tx.bloqueOcupado.findMany({
    where: { barberiaId, inicio: { in: instantes } },
    select: { inicio: true, turnoId: true },
  });

  return sobrevivientes.flatMap((fila) =>
    fila.turnoId === null ? [] : [{ turnoId: fila.turnoId, inicio: fila.inicio }],
  );
}
