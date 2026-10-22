import type { PrismaClient } from '@prisma/client';

/**
 * Guardar cómo se llama el cliente (RF-1.4) y cambiarlo cuando lo pide
 * (RF-1.5).
 *
 * Es el primer ejecutor que escribe, y lo único que escribe es una columna de
 * la fila del propio cliente. Nada de esto condiciona nada: por RF-1.1 todo
 * —precios, disponibilidad, agendar, cancelar— funciona sin nombre, y por
 * RF-1.3 si el cliente nunca lo contesta el turno sigue en pie. El nombre es
 * para que el barbero no lea un número de teléfono en el Calendar.
 */

/** Lo único que este ejecutor necesita de Prisma. */
export type BaseDeClientes = Pick<PrismaClient, 'cliente'>;

export type SalidaRegistrarNombre =
  { resultado: 'ok'; nombre: string } | { resultado: 'NOMBRE_INVALIDO' };

export async function registrarNombre(
  db: BaseDeClientes,
  contexto: { barberiaId: string; clienteId: string },
  argumentos: { nombre: string },
): Promise<SalidaRegistrarNombre> {
  // Normaliza acá y no solo en el esquema de T32, aunque por el camino de
  // Claude ya venga recortado: este ejecutor también lo van a llamar los atajos
  // de T45, y un nombre a medio limpiar queda escrito para siempre en la agenda
  // del barbero. Lo de adentro no lo hace nadie más: el teclado del celular
  // mete espacios de más y "Ana   María" se lee mal en el saludo.
  const nombre = argumentos.nombre.trim().replace(/\s+/g, ' ');

  // Solo puede pasar si alguien llamó sin validar: el esquema ya exige que
  // quede algo. Vale la rama igual, porque la alternativa es escribir un nombre
  // vacío y que el barbero vea un cliente sin identificar y sin teléfono.
  if (nombre.length === 0) return { resultado: 'NOMBRE_INVALIDO' };

  // `updateMany` y no `update` para poder exigir **también** la barbería: el
  // `clienteId` lo pone el backend desde la conversación y no el modelo, así
  // que uno ajeno sería un bug nuestro, pero un bug que escribe en la fila de
  // otro inquilino no se nota nunca. Así no escribe y se ve.
  const { count } = await db.cliente.updateMany({
    where: { id: contexto.clienteId, barberiaId: contexto.barberiaId },
    data: { nombre },
  });

  if (count === 0) {
    throw new Error(
      `registrar_nombre: el cliente ${contexto.clienteId} no es de la barbería ` +
        `${contexto.barberiaId}, o no existe. No se escribió nada.`,
    );
  }

  return { resultado: 'ok', nombre };
}
