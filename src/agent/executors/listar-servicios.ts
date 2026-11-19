import type { PrismaClient } from '@prisma/client';
import { marcarTurnoOfrecido } from '../../conversation/state';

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
 *
 * **Y en el caso puntual también escribe** (T46): RF-6.8 pide que ese mensaje
 * ofrezca el día, y RF-6.10 que esa oferta se haga una sola vez por
 * conversación. Quien decide es este ejecutor y no el compositor, por lo
 * mismo que con `horariosOfrecidos` en `buscar_disponibilidad`: el ejecutor es
 * el único que vio el estado, y el compositor es puro y no puede leer nada.
 */

/** Lo único que este ejecutor necesita de Prisma. `conversacion` es la marca. */
export type BaseDeServicios = Pick<PrismaClient, 'servicio' | 'conversacion'>;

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
  | {
      resultado: 'ok';
      servicios: ServicioDelCatalogo[];
      /**
       * Si el mensaje tiene que preguntarle el día (RF-6.8). En `false`
       * cuando es la lista entera —eso es contestarle, no ofrecerle un
       * turno— y cuando ya se le ofreció en esta conversación (RF-6.10).
       */
      ofrecerDia: boolean;
    }
  | { resultado: 'NEGOCIO_SIN_CONFIGURAR' }
  | { resultado: 'SERVICIO_INEXISTENTE' };

/** Lo que este ejecutor necesita del ciclo. */
export interface ContextoListarServicios {
  barberiaId: string;
  /** La marca de RF-6.10 se guarda acá, como `horariosOfrecidos`. */
  conversacionId: string;
  /** Lo que el ciclo ya leyó de Postgres: si ya se le ofreció un turno. */
  turnoOfrecido: boolean;
}

/**
 * El catálogo activo de una barbería, en el orden que el barbero configuró.
 *
 * Exportado desde T52l: el saludo que le manda la lista al cliente que no dijo
 * qué quiere necesita los mismos datos y no pasa por este ejecutor. Es una sola
 * consulta escrita una sola vez: con dos `select` paralelos, el día que se
 * agregue una columna uno de los dos se queda viejo y nadie se entera.
 */
export async function leerCatalogo(
  db: Pick<BaseDeServicios, 'servicio'>,
  barberiaId: string,
): Promise<ServicioDelCatalogo[]> {
  const filas = await db.servicio.findMany({
    where: { barberiaId, activo: true },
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

  return filas.map((fila) => ({
    ...fila,
    // `Decimal` llegaría al compositor como objeto y se imprimiría como tal en
    // el mensaje. El precio máximo del rubro entra de sobra en un `number`.
    precio: fila.precio.toNumber(),
  }));
}

export async function listarServicios(
  db: BaseDeServicios,
  contexto: ContextoListarServicios,
  argumentos: { servicio_id?: string },
): Promise<SalidaListarServicios> {
  // Una sola consulta y el filtro en memoria: son ocho filas, y leerlas todas
  // es lo que permite distinguir "esta barbería no tiene nada cargado" de "ese
  // servicio no existe", que para el cliente son dos mensajes distintos.
  const servicios = await leerCatalogo(db, contexto.barberiaId);

  if (servicios.length === 0) return { resultado: 'NEGOCIO_SIN_CONFIGURAR' };

  // La lista entera no ofrece ningún turno: mostrarle los precios a quien
  // preguntó "¿cuánto sale todo?" es contestarle (RF-6.9). La oferta que
  // RF-6.10 cuenta es la de RF-6.8, la del precio puntual.
  if (argumentos.servicio_id === undefined) {
    return { resultado: 'ok', servicios, ofrecerDia: false };
  }

  // El `where` de arriba ya acotó a esta barbería, así que un id de otra —o uno
  // inventado por el modelo— no está en `filas` y cae acá. El aislamiento no
  // depende de que el modelo se porte bien.
  const pedido = servicios.find((servicio) => servicio.id === argumentos.servicio_id);
  if (pedido === undefined) return { resultado: 'SERVICIO_INEXISTENTE' };

  // RF-6.10. El código no puede distinguir "no contestó la oferta" de "dijo
  // que no", y no le hace falta: si hubiera aceptado, ya estaría en el flujo
  // de reserva con `buscar_disponibilidad` corriendo. Alcanza con no ofrecer
  // dos veces. El reseteo por sesión es lo que lo vuelve "en esa
  // conversación" y no "para siempre".
  const ofrecerDia = !contexto.turnoOfrecido;
  if (ofrecerDia) await marcarTurnoOfrecido(db, contexto.conversacionId);

  return { resultado: 'ok', servicios: [pedido], ofrecerDia };
}
