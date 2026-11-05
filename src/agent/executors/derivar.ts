import type { PrismaClient } from '@prisma/client';
import { derivar } from '../../conversation/state';

/**
 * `derivar_a_humano` (RF-6.1): el mensaje que no mapea con certeza a ninguna
 * acción —una queja, un insulto, un pedido de hablar con una persona, un
 * servicio que no está cargado— **no ejecuta nada sobre la agenda** y deja la
 * conversación derivada.
 *
 * Es la única herramienta cuyo valor está en lo que **no** hace: por eso este
 * archivo no importa nada del dominio de turnos. No tiene acceso a `turno` ni a
 * `bloqueOcupado`, así que la mitad de RF-6.1 queda garantizada por el tipo de
 * la base que recibe y no por un test.
 *
 * **Desde T47 sí necesita saber quién escribió**, y hasta acá este comentario
 * presumía de lo contrario. El aviso al barbero pide el nombre y el número del
 * cliente (RF-6.4), y los lee **a través de la conversación** en vez de que se
 * los pase el ciclo: así el aviso no puede terminar con el teléfono de un
 * cliente y el chat de otro.
 *
 * Lo que hace que el agente deje de responder ya estaba escrito: `derivar`
 * (T27) pone el plazo y el ciclo corta con `if (estado.derivada)` (T29), así
 * que RF-6.5 funciona el mismo día que esto entra. Lo que agrega el ejecutor es
 * leer **de la barbería** las dos cosas que no pueden estar en el código: el
 * plazo (`horasDerivacion`, 12 en el piloto) y el teléfono personal del barbero,
 * que es a donde se manda al cliente (RF-6.3).
 *
 * Las dos salen de la misma fila a propósito. El teléfono también viaja en el
 * contexto del ciclo, pero tomarlo de ahí dejaría dos fuentes para el mismo
 * dato y el día que discrepen no habría forma de saber cuál manda.
 *
 * **Lo que sale de acá y lo que no (T47).** De este ejecutor salen los datos de
 * la tarjeta (RF-6.3) y del aviso al barbero (RF-6.4), todos leídos de la base;
 * los dos **textos** los escribe el compositor y los dos **envíos** los hace el
 * ciclo, que es el que tiene el puerto. El volcado del intercambio a
 * `TranscripcionConversacion` tampoco es de acá: lo que se vuelca es el
 * historial de Redis, que esta capa no toca, y va después de contestarle al
 * cliente para que un fallo ahí no le cueste su tarjeta.
 */

export type BaseDeDerivacion = Pick<PrismaClient, 'barberia' | 'conversacion'>;

/**
 * El código que va a `EventoAgente.resultado`, exportado porque el ciclo lo
 * mira: es con lo que reconoce que hubo derivación y que le toca volcar el
 * intercambio. Mirar el resultado y no el nombre de la función cubre también el
 * camino del rechazo del modelo, que fabrica la misma decisión (T34).
 */
export const RESULTADO_DERIVADA = 'DERIVADA';

export type SalidaDerivar = {
  resultado: typeof RESULTADO_DERIVADA;
  /** Hasta cuándo queda derivada. Se levanta sola ahí (RF-6.6). */
  hasta: Date;
  /** En una línea, qué pasó. Lo lee el barbero en el aviso de T47 (RF-6.4). */
  motivo: string;
  /**
   * El teléfono personal del barbero, al que se manda al cliente. Es el
   * personal y no el del negocio porque el número de la Cloud API no se puede
   * usar a mano (ver `docs/restricciones-whatsapp.md`): la conversación sigue
   * en el chat del barbero.
   */
  telefonoDelBarbero: string;
  /**
   * Cómo se llama, que es lo que el cliente ve en la tarjeta (RF-6.3).
   *
   * Sale de `Barberia.nombreBarbero` y, si esa barbería no lo tiene cargado,
   * del nombre del local. El fallback se resuelve acá, al lado de la lectura,
   * y no en el compositor: una tarjeta con el nombre en blanco la rechaza
   * Meta, y el cliente quedaría mudo sin saber a dónde escribir.
   */
  nombreDelBarbero: string;
  /** Quién escribió, que es lo que el barbero necesita para contestarle (RF-6.4). */
  cliente: { nombre: string | null; telefono: string };
};

export interface ContextoDerivar {
  barberiaId: string;
  conversacionId: string;
  ahora: Date;
}

/**
 * Una sola salida y no una unión de varias: no hay forma de pedir esto y que no
 * se pueda hacer. Lo que sí puede fallar es que la barbería esté mal cargada
 * —un plazo en cero haría nacer la derivación vencida— y eso tira, para que el
 * ciclo lo registre como ERROR_INTERNO (RNF-6) en vez de devolver un código de
 * negocio que nadie va a mirar. Mismo criterio que el resto de los ejecutores.
 */
export async function derivarAHumano(
  db: BaseDeDerivacion,
  contexto: ContextoDerivar,
  args: { motivo: string },
): Promise<SalidaDerivar> {
  const [barberia, conversacion] = await Promise.all([
    db.barberia.findUniqueOrThrow({
      where: { id: contexto.barberiaId },
      select: {
        horasDerivacion: true,
        telefonoAdmin: true,
        nombreBarbero: true,
        nombre: true,
      },
    }),
    db.conversacion.findUniqueOrThrow({
      where: { id: contexto.conversacionId },
      select: { cliente: { select: { nombre: true, telefono: true } } },
    }),
  ]);

  const hasta = await derivar(db, contexto.conversacionId, {
    horasDerivacion: barberia.horasDerivacion,
    ahora: contexto.ahora,
  });

  return {
    resultado: RESULTADO_DERIVADA,
    hasta,
    motivo: args.motivo,
    telefonoDelBarbero: barberia.telefonoAdmin,
    nombreDelBarbero: barberia.nombreBarbero ?? barberia.nombre,
    cliente: conversacion.cliente,
  };
}
