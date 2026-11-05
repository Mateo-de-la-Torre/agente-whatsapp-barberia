import type { Prisma, PrismaClient } from '@prisma/client';
import type { EntradaDelHistorial } from './historial';

/**
 * El intercambio, guardado en Postgres cuando una conversación se deriva (T47).
 *
 * Es lo único duradero que queda de lo que se charló: el historial vive en
 * Redis y vence a las 48 h (RNF-6), así que sin esto la conversación que llevó
 * a una derivación se borra sola antes de que el barbero pueda mirarla.
 *
 * **Nada de la spec 001 la lee, y es a propósito.** Lo que la justifica es el
 * *Hecho cuando* de T47 y el barbero de la 001b, que es quien va a poder abrir
 * una derivación y ver qué se dijo. No es la columna `wamid` que T44 decidió no
 * agregar: esa tabla ya existe, con su migración, desde la primera.
 *
 * Vive en `conversation/` y no en `historial.ts` porque ese archivo **no toca
 * Postgres** —es su regla, escrita arriba—, y no en un ejecutor porque lo que
 * se vuelca es el historial de Redis, que los ejecutores no ven. Lo llama el
 * ciclo, después de haberle contestado al cliente.
 */

export type BaseDeTranscripciones = Pick<PrismaClient, 'transcripcionConversacion'>;

/**
 * Los dos motivos que la columna anticipa desde el principio.
 *
 * El de error quedó anotado en T29 y **sigue pendiente** —decisión del builder,
 * 2026-11-05—: volcar desde el `catch` del ciclo obliga a leer Redis justo
 * cuando Redis puede ser lo que falló, y ese camino ya deja su fila en
 * `EventoAgente` con `ERROR_INTERNO`.
 */
export const MOTIVO_DERIVACION = 'derivacion';

/**
 * Una fila con el intercambio tal como estaba.
 *
 * Es **una por derivación** y no una por mensaje: la conversación derivada
 * corta antes de llegar al agente (RF-6.5), así que los mensajes que entren
 * después no vuelcan nada. Lo que queda guardado es lo que el cliente escribió
 * hasta la derivación, incluido el mensaje que la causó; la respuesta del
 * agente no, porque se compone después de esto.
 */
export async function volcarTranscripcion(
  db: BaseDeTranscripciones,
  datos: {
    barberiaId: string;
    conversacionId: string;
    motivo: string;
    mensajes: EntradaDelHistorial[];
  },
): Promise<void> {
  await db.transcripcionConversacion.create({
    data: {
      barberiaId: datos.barberiaId,
      conversacionId: datos.conversacionId,
      motivo: datos.motivo,
      // El borde con Prisma: `InputJsonValue` no admite propiedades opcionales y
      // una entrada del historial tiene `waMessageId?`. La conversión es segura
      // porque todo esto salió de un `JSON.parse` en `historial.ts`.
      mensajes: datos.mensajes as unknown as Prisma.InputJsonValue,
    },
  });
}
