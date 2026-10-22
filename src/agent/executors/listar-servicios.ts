import type { PrismaClient } from '@prisma/client';

/**
 * El catálogo: la única fuente de precios del sistema (RF-6.11).
 *
 * Existe aunque el system prompt ya lleve los ocho servicios con su precio
 * (T33), y no es una duplicación: lo del prompt es contexto para que el modelo
 * sepa de qué se habla y pueda mandar un `servicio_id` sin una llamada previa;
 * esto es el dato que se le muestra al cliente. Un precio que sale del prompt
 * salió de la memoria del modelo, que es exactamente lo que el principio 3
 * prohíbe; uno que sale de acá salió de Postgres en este segundo.
 *
 * Sin argumentos devuelve la lista entera —la de RF-2.2 y RF-6.9—; con
 * `servicio_id`, uno solo, que es lo que alimenta la respuesta de precio
 * puntual de RF-6.8 sin tirarle las ocho filas encima.
 */

/** Lo único que este ejecutor necesita de Prisma. */
export type BaseDeServicios = Pick<PrismaClient, 'servicio'>;

/**
 * Un servicio como se le muestra al cliente.
 *
 * `bloques` no está a propósito: es cuánto ocupa en la grilla de la agenda, no
 * cuánto dura para el que se sienta en la silla (`duracionMin`). Son distintos
 * —la Global dura 75 minutos y ocupa dos bloques de 40— y el que termina en un
 * mensaje es el segundo.
 */
export interface ServicioDelCatalogo {
  id: string;
  nombre: string;
  /** El que entra en una fila de lista de WhatsApp: máximo 24 caracteres (T42). */
  nombreCorto: string;
  categoria: string;
  precio: number;
  duracionMin: number;
}

export type SalidaListarServicios =
  | { resultado: 'ok'; servicios: ServicioDelCatalogo[] }
  | { resultado: 'NEGOCIO_SIN_CONFIGURAR' }
  | { resultado: 'SERVICIO_INEXISTENTE' };

export async function listarServicios(
  db: BaseDeServicios,
  contexto: { barberiaId: string },
  argumentos: { servicio_id?: string },
): Promise<SalidaListarServicios> {
  // Una sola consulta y el filtro en memoria: son ocho filas, y leerlas todas
  // es lo que permite distinguir "esta barbería no tiene nada cargado" de "ese
  // servicio no existe", que para el cliente son dos mensajes distintos.
  const filas = await db.servicio.findMany({
    where: { barberiaId: contexto.barberiaId, activo: true },
    select: {
      id: true,
      nombre: true,
      nombreCorto: true,
      categoria: true,
      precio: true,
      duracionMin: true,
    },
    orderBy: { orden: 'asc' },
  });

  if (filas.length === 0) return { resultado: 'NEGOCIO_SIN_CONFIGURAR' };

  const servicios = filas.map((fila) => ({
    ...fila,
    // `Decimal` llegaría al compositor como objeto y se imprimiría como tal en
    // el mensaje. El precio máximo del rubro entra de sobra en un `number`.
    precio: fila.precio.toNumber(),
  }));

  if (argumentos.servicio_id === undefined) return { resultado: 'ok', servicios };

  // El `where` de arriba ya acotó a esta barbería, así que un id de otra —o uno
  // inventado por el modelo— no está en `filas` y cae acá. El aislamiento no
  // depende de que el modelo se porte bien.
  const pedido = servicios.find((servicio) => servicio.id === argumentos.servicio_id);

  return pedido === undefined
    ? { resultado: 'SERVICIO_INEXISTENTE' }
    : { resultado: 'ok', servicios: [pedido] };
}
