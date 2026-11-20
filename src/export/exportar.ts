import type { PrismaClient } from '@prisma/client';
import { aLocal } from '../domain/time';
import { armarCsv, celdaDeDato, celdaDeTexto, numeroParaPlanilla } from './csv';

/**
 * Los datos de una barbería, para llevárselos (RNF-7, principio 6).
 *
 * *"Los datos son del barbero: nada impide irse de la plataforma."* Esto es lo
 * único de la spec 001 que existe para eso, y por eso dos cosas no se negocian:
 * **cada consulta filtra por `barberiaId`** —exportarle a uno los clientes del
 * vecino sería la peor falla posible acá— y **no hay nada propietario adentro**:
 * se abre con cualquier planilla, sin nuestro software.
 *
 * Son **dos archivos y no uno** con el join adentro: un cliente sin turnos es
 * dato del barbero igual y en un join desaparecería.
 *
 * Esta función **no escribe en disco**: devuelve los archivos como texto. Así se
 * prueba contra Postgres sin tocar el sistema de archivos, y quien decide dónde
 * caen es `cli.ts`.
 */

/** Lo único que esto necesita de Prisma, y las dos son de solo lectura. */
export type BaseDeExportacion = Pick<PrismaClient, 'cliente' | 'turno'>;

export const ARCHIVO_CLIENTES = 'clientes.csv';
export const ARCHIVO_TURNOS = 'turnos.csv';

export interface ArchivoExportado {
  nombre: string;
  contenido: string;
  /** Sin contar el encabezado: es lo que se le dice al que corrió el export. */
  filas: number;
}

const COLUMNAS_CLIENTES = ['nombre', 'telefono', 'alta'];

const COLUMNAS_TURNOS = [
  'fecha',
  'hora_inicio',
  'hora_fin',
  'servicio',
  'cliente',
  'telefono',
  'para_quien',
  'estado',
  'precio',
  'cancelado_el',
  'penalidad',
  'monto_penalidad',
];

export async function exportarBarberia(
  db: BaseDeExportacion,
  barberia: { barberiaId: string; zonaHoraria: string },
): Promise<ArchivoExportado[]> {
  const { barberiaId, zonaHoraria } = barberia;

  const [clientes, turnos] = await Promise.all([
    db.cliente.findMany({
      where: { barberiaId },
      select: { nombre: true, telefono: true, createdAt: true },
      orderBy: [{ nombre: 'asc' }, { telefono: 'asc' }],
    }),
    db.turno.findMany({
      where: { barberiaId },
      // Explícito y no la fila entera: los uuid no significan nada para quien se
      // lleva los datos, y `googleEventId` y los dos de recordatorios son de las
      // specs 003 y 006 —hoy están siempre vacías—.
      select: {
        inicio: true,
        fin: true,
        estado: true,
        precio: true,
        nombreTercero: true,
        canceladoEn: true,
        penalidadAplicada: true,
        montoPenalidad: true,
        cliente: { select: { nombre: true, telefono: true } },
        servicio: { select: { nombre: true } },
      },
      orderBy: { inicio: 'asc' },
    }),
  ]);

  const filasDeClientes = clientes.map((cliente) => [
    celdaDeTexto(cliente.nombre),
    celdaDeDato(cliente.telefono),
    celdaDeDato(aLocal(cliente.createdAt, zonaHoraria).fecha),
  ]);

  const filasDeTurnos = turnos.map((turno) => {
    const inicio = aLocal(turno.inicio, zonaHoraria);
    const fin = aLocal(turno.fin, zonaHoraria);

    return [
      celdaDeDato(inicio.fecha),
      celdaDeDato(inicio.hora),
      celdaDeDato(fin.hora),
      celdaDeTexto(turno.servicio.nombre),
      celdaDeTexto(turno.cliente.nombre),
      celdaDeDato(turno.cliente.telefono),
      celdaDeTexto(turno.nombreTercero),
      celdaDeDato(turno.estado),
      numeroParaPlanilla(turno.precio),
      celdaDeDato(fechaYHora(turno.canceladoEn, zonaHoraria)),
      celdaDeDato(turno.penalidadAplicada ? 'sí' : 'no'),
      numeroParaPlanilla(turno.montoPenalidad),
    ];
  });

  return [
    archivo(ARCHIVO_CLIENTES, COLUMNAS_CLIENTES, filasDeClientes),
    archivo(ARCHIVO_TURNOS, COLUMNAS_TURNOS, filasDeTurnos),
  ];
}

function archivo(nombre: string, columnas: string[], filas: string[][]): ArchivoExportado {
  return { nombre, contenido: armarCsv(columnas, filas), filas: filas.length };
}

/**
 * Un instante en una sola celda, en la zona de la barbería. La conversión sale
 * de `domain/time.ts` y de ningún otro lado (D8): un turno de las 17:00 que en
 * el archivo diga 20:00 hace que el barbero no vuelva a confiar en el export.
 */
function fechaYHora(instante: Date | null, zonaHoraria: string): string | null {
  if (instante === null) return null;

  const local = aLocal(instante, zonaHoraria);

  return `${local.fecha} ${local.hora}`;
}
