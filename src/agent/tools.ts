// Definición de las funciones que Claude puede llamar (function calling):
// buscar_disponibilidad, crear_turno, cancelar_turno, consultar_turno.
// Cada una acá adentro llama a Prisma (db/prisma.ts) para leer/escribir turnos
// y a calendar/google.client.ts para reflejar el cambio en Google Calendar.
//
// Casos límite a cubrir acá (ver Entregable 3 del brief):
// - horario fuera del horario de atención configurado
// - agenda llena / sin horarios disponibles
// - tabla de servicios vacía (barbería sin configurar)

export {};
