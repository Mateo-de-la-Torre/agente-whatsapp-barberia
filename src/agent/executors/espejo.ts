/**
 * El puerto del espejo del calendario: lo único que un ejecutor hace afuera de
 * Postgres.
 *
 * Vive en su propio módulo porque lo necesitan **tres** ejecutores —
 * `confirmar_turno` cuando el turno queda agendado (C17), `registrar_nombre`
 * cuando el nombre llega (C18) y `cancelar_turno` cuando el turno se cae
 * (C19)—. Que uno importara el tipo del otro sería un acoplamiento que no
 * significa nada.
 *
 * **Es obligatorio y no opcional** en las firmas que lo reciben: un puerto que
 * se puede olvidar es un espejo que deja de funcionar en silencio, y lo que se
 * pierde es que el barbero vea el turno en la única pantalla que abre.
 *
 * Lo que entra acá es **la cola**, nunca Google: la escritura no corre adentro
 * de la transacción del turno ni en el camino del mensaje (D10, RNF-5, RNF-1).
 */
export interface PuertosDelEspejo {
  /** El evento de un turno recién agendado (RF-2.1). */
  encolarCreacion: (turnoId: string) => Promise<void>;
  /** El título y la descripción, cuando el nombre del cliente llega (RF-2.3). */
  encolarActualizacion: (turnoId: string) => Promise<void>;
  /** El evento que se va del calendario cuando el turno se cancela (RF-2.4). */
  encolarBorrado: (turnoId: string) => Promise<void>;
}
