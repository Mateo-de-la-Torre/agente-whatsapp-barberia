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
export type BaseDeLosDatos = Pick<PrismaClient, 'barberia' | 'servicio' | 'horarioServicio'>;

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

    // Sin `precio` ni `duracionMin`, por el mismo motivo por el que no se lee el
    // teléfono del barbero: lo que no se lee no puede terminar en el prompt, y
    // con el precio ahí el modelo lo contesta de memoria en vez de pedirlo
    // (T51b, principio 3). Con ellos se fue la conversión del `Decimal` de
    // Prisma, que existía solo para que el prompt lo pudiera imprimir; los
    // montos de verdad —el precio que ve el cliente, la penalidad— los leen
    // `listar_servicios` y `domain/policy.ts`, cada uno por su lado.
    const servicios = await db.servicio.findMany({
      where: { barberiaId, activo: true },
      orderBy: { orden: 'asc' },
      select: { id: true, nombre: true, categoria: true },
    });

    // Los días que atiende, que el prompt necesita para no ofrecerle al cliente
    // un día cerrado (T51d, RF-2.10). No es una columna: son los días que
    // declaró el barbero en la grilla de cada servicio (RF-2.5), así que la
    // unión de los activos es el horario del negocio. `distinct` y no un
    // `groupBy` ni las horas: el prompt dice qué días, y si hay lugar lo sigue
    // contestando el ejecutor con la grilla del servicio que el cliente eligió.
    const diasConHorario = await db.horarioServicio.findMany({
      where: { servicio: { barberiaId, activo: true } },
      select: { diaSemana: true },
      distinct: ['diaSemana'],
      orderBy: { diaSemana: 'asc' },
    });

    return {
      barberia: { ...barberia, diasQueAtiende: diasConHorario.map((dia) => dia.diaSemana) },
      servicios,
    };
  };
}
