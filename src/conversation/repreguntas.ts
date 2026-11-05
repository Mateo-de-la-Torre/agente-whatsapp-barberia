import type { PrismaClient } from '@prisma/client';
import type { DecisionDelAgente, OrigenDecision } from './orchestrator';
import { contarRepregunta, type BaseConversaciones } from './state';

/**
 * Derivar porque la conversación no avanza (RF-6.2).
 *
 * Es el **único camino automático** de derivación que la spec permite: los
 * otros dos los decide el modelo y son el pedido del cliente y la queja que
 * necesita su respuesta (T46b). Acá no hay nada que interpretar —justamente,
 * no se pudo—, así que lo que decide es un contador.
 *
 * El tope **no está en este archivo**: es `Barberia.maxRepreguntas` y se lee de
 * la base en cada vuelta (principio 5). Se lee acá y no entra por parámetro por
 * lo mismo que `derivar` lee el teléfono del barbero: una sola fuente, para que
 * no haya un día en que el contador use un número y el aviso diga otro.
 *
 * Lo que es una repregunta lo decide el ciclo, que es el único que ve lo que
 * pasó: un intercambio que no hizo avanzar la conversación.
 */

/** Lo único que esto necesita de Prisma. */
export type BaseDeRepreguntas = Pick<PrismaClient, 'barberia'> & BaseConversaciones;

export interface Insistencia {
  /** Cuántas van en esta racha, ya contada la de este ciclo. */
  repreguntas: number;
  /**
   * La derivación que hay que ejecutar **en vez** de contestarle al cliente, o
   * `null` mientras haya margen.
   *
   * Es una decisión igual a la del modelo —misma función, mismos argumentos—
   * para que pase por el ejecutor de siempre y la tarjeta (RF-6.3), el aviso
   * (RF-6.4) y el volcado del intercambio salgan por el camino de T47, sin una
   * segunda implementación que el día que cambie uno se olvide del otro. El
   * precedente es el camino del rechazo en `claude.client.ts`.
   */
  derivacion: Extract<DecisionDelAgente, { tipo: 'funcion' }> | null;
}

/**
 * Lo que el barbero lee en el aviso, y lo único que se puede decir sin
 * inventar: cuántos mensajes fueron. Qué quería el cliente no se interpreta
 * —no se pudo—; sus palabras ya van en el aviso, textuales, desde T47.
 */
export function motivoPorInsistencia(tope: number): string {
  return (
    `Después de ${tope} mensajes seguidos no logré entender qué necesitaba, ` +
    'así que lo derivo en vez de seguir preguntándole.'
  );
}

/**
 * Suma una repregunta y dice si con esta se llegó al tope.
 *
 * `origen` es el de la decisión que se está reemplazando y viaja hasta la fila
 * de `EventoAgente`: lo que cambia es el contenido de la decisión, no quién la
 * esperó, y una derivación dejada por el maniquí no tiene que poder confundirse
 * con una real cuando se mida la latencia (RNF-1).
 */
export async function contarYDecidir(
  db: BaseDeRepreguntas,
  datos: { barberiaId: string; conversacionId: string; origen: OrigenDecision },
): Promise<Insistencia> {
  const [{ maxRepreguntas: tope }, repreguntas] = await Promise.all([
    db.barberia.findUniqueOrThrow({
      where: { id: datos.barberiaId },
      select: { maxRepreguntas: true },
    }),
    contarRepregunta(db, datos.conversacionId),
  ]);

  if (!Number.isInteger(tope) || tope < 1) {
    // Configuración mal cargada de esa barbería, y la salida segura es la de
    // adentro: un tope en cero derivaría a cualquiera que escriba "hola" y
    // dejaría muda a la barbería entera por medio día. Mismo criterio que
    // `esAdministrador` con un `telefonoAdmin` ilegible.
    console.warn(
      `[repreguntas] la barbería ${datos.barberiaId} tiene maxRepreguntas en ${tope}: ` +
        'no se deriva por insistencia hasta que se corrija',
    );
    return { repreguntas, derivacion: null };
  }

  if (repreguntas < tope) return { repreguntas, derivacion: null };

  return {
    repreguntas,
    derivacion: {
      tipo: 'funcion',
      origen: datos.origen,
      funcion: 'derivar_a_humano',
      argumentos: { motivo: motivoPorInsistencia(tope) },
    },
  };
}
