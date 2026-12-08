import type { PrismaClient } from '@prisma/client';
import { elegirBarberia } from '../simulador/entrada';

/**
 * Cargar los dos ids de calendario de una barbería (C22a).
 *
 * Son la **precondición de todo lo demás** de la spec 003:
 * `googleCalendarEscritura` es dónde el agente escribe el espejo (RF-2) y
 * `googleCalendariosLectura` de dónde lee la ocupación ajena (RF-3). Con las
 * dos vacías el sistema funciona completo y no hace nada: el espejo es un no-op
 * y la verificación previa devuelve `sin-calendarios`.
 *
 * Hasta acá cargarlas era editar la base a mano, que es justo lo que no
 * corresponde para el dato del que depende el piloto. El comando también deja
 * hecho el camino de C22, cuando entre el calendario real del barbero.
 *
 * **No habla con Google.** Que la cuenta de servicio pueda escribir en ese
 * calendario es otra pregunta, y la contesta `npm run calendario:verificar`
 * contra la API. Acá una responsabilidad: qué queda escrito en la fila.
 */

export type BaseDeLosIds = Pick<PrismaClient, 'barberia'>;

export interface CambioDeCalendarios {
  escritura?: string;
  lectura?: string[];
}

export interface Calendarios {
  escritura: string | null;
  lectura: string[];
}

export interface CargaDeCalendarios {
  barberia: { id: string; nombre: string };
  antes: Calendarios;
  despues: Calendarios;
}

export type ResultadoDeLaCarga =
  { ok: true; carga: CargaDeCalendarios } | { ok: false; error: string };

export async function cargarLosCalendarios(
  db: BaseDeLosIds,
  args: { barberiaId: string | null; cambio: CambioDeCalendarios },
): Promise<ResultadoDeLaCarga> {
  const { escritura, lectura } = args.cambio;

  if (escritura === undefined && lectura === undefined) {
    return {
      ok: false,
      error: 'No hay nada que cargar: ni calendario de escritura ni de lectura.',
    };
  }

  const barberias = await db.barberia.findMany({
    select: {
      id: true,
      nombre: true,
      googleCalendarEscritura: true,
      googleCalendariosLectura: true,
    },
    orderBy: { createdAt: 'asc' },
  });

  // La misma pregunta que el simulador —cuál de todas— con la misma respuesta:
  // con una sola no hace falta nombrarla, con más de una sí, y el error las
  // lista. Está probada ahí y no se escribe de nuevo.
  const elegida = elegirBarberia(barberias, args.barberiaId);
  if (!elegida.ok) return { ok: false, error: elegida.error };

  const barberia = elegida.barberia;
  const antes: Calendarios = {
    escritura: barberia.googleCalendarEscritura,
    lectura: barberia.googleCalendariosLectura,
  };

  const actualizada = await db.barberia.update({
    where: { id: barberia.id },
    // Solo lo que se nombró: `undefined` le dice a Prisma que no toque la
    // columna, que es lo que separa "cargar la lista de lectura" de "perder el
    // calendario de escritura de paso".
    data: {
      googleCalendarEscritura: escritura,
      googleCalendariosLectura: lectura === undefined ? undefined : { set: lectura },
    },
    select: { googleCalendarEscritura: true, googleCalendariosLectura: true },
  });

  return {
    ok: true,
    carga: {
      barberia: { id: barberia.id, nombre: barberia.nombre },
      antes,
      despues: {
        escritura: actualizada.googleCalendarEscritura,
        lectura: actualizada.googleCalendariosLectura,
      },
    },
  };
}
