import type { PrismaClient } from '@prisma/client';
import type { DatosDeLaBarberia, LeerDatosDeLaBarberia } from './claude.client';

/**
 * Lo que el system prompt necesita de Postgres, leído de Postgres.
 *
 * Está separado de `./claude.client.ts` porque ese módulo no toca la base —lo
 * dice el plan— y porque esta es la mitad que sí depende del schema: si mañana
 * cambia dónde vive un precio, cambia acá y el cliente del modelo no se entera.
 *
 * Nada de esto es una constante y no puede serlo: los precios, la política, la
 * zona y la dirección son de cada inquilino (principio 5, RNF-3). Lo mismo con
 * qué servicios se ofrecen y en qué orden, que es configuración de la barbería
 * (RF-2.5): se filtran los inactivos y se respeta `orden`, porque el prompt
 * los muestra tal como llegan.
 */

/** Lo único que esta lectura necesita de Prisma. */
export type BaseDeLosDatos = Pick<PrismaClient, 'barberia' | 'servicio'>;

export function leerDatosDeLaBarberia(db: BaseDeLosDatos): LeerDatosDeLaBarberia {
  return async (barberiaId: string): Promise<DatosDeLaBarberia> => {
    // `select` y no la fila entera: el teléfono del barbero y el id del número
    // en Meta no le sirven al modelo, y uno de los dos es un dato personal que
    // terminaría viajando en cada llamada a la API. Que el tipo de T33 no los
    // acepte es el otro candado (hay un test con `@ts-expect-error`).
    const barberia = await db.barberia.findUniqueOrThrow({
      where: { id: barberiaId },
      select: {
        nombre: true,
        direccion: true,
        zonaHoraria: true,
        ventanaReservaDias: true,
        anticipacionMinimaMin: true,
        horasCancelacionSinCargo: true,
        pctPenalidadCancelacion: true,
        pctPenalidadNoShow: true,
      },
    });

    const servicios = await db.servicio.findMany({
      where: { barberiaId, activo: true },
      orderBy: { orden: 'asc' },
      select: { id: true, nombre: true, categoria: true, precio: true, duracionMin: true },
    });

    return {
      barberia,
      servicios: servicios.map((servicio) => ({
        ...servicio,
        // `precio` es Decimal en la base, para que un 17.000,50 no se redondee
        // solo. El prompt lo imprime, así que acá se pasa a número; los montos
        // de verdad —la penalidad— los calcula `domain/policy.ts`.
        precio: Number(servicio.precio),
      })),
    };
  };
}
