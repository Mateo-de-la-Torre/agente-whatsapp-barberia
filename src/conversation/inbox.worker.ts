import { Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { conexionParaCola } from '../db/redis';
import type { ClaveConversacion } from '../types';
import {
  anotarEnElHistorial,
  leerPendientes,
  quitarPendientes,
  type MensajePendiente,
} from './bandeja';
import { NOMBRE_COLA_BANDEJA, VENTANA_JUNTAR_MS, type JobBandeja } from './inbox.queue';
import { conLock } from './lock';

/**
 * El worker de la bandeja: lo que convierte un job en una respuesta.
 *
 * Resuelve el caso límite de los mensajes seguidos —"se procesan en orden y se
 * responde una sola vez con el contexto completo"— juntando dos cosas que ya
 * estaban: el lock por conversación (T25), que hace que solo un worker atienda
 * a un cliente a la vez, y la lista de pendientes (`bandeja.ts`), que dice si
 * queda algo por atender.
 *
 * Con eso, una ráfaga de tres mensajes son tres jobs —uno por mensaje, porque
 * colapsarlos perdería el que llega con el job activo (T26)— y una o dos
 * respuestas, nunca tres: el primer job se lleva todo lo que haya, y los que
 * vienen atrás no encuentran nada que hacer.
 *
 * Quién contesta no es asunto de este archivo: el ciclo entra **por parámetro**.
 */

export interface PuertosDeLaBandeja {
  /** Un ciclo del orquestador (T29) para esta conversación. */
  correrCiclo: (
    clave: ClaveConversacion,
    ciclo: {
      sesionNueva: boolean;
      idRespuesta: string | null;
      ahora: Date;
      /**
       * Cuándo mandó el cliente el último de los mensajes que se están
       * atendiendo, según Meta (T52c). Viaja crudo y sin comparar contra nada:
       * el límite de la barbería lo conoce `index.ts`, que es el único que sabe
       * de dónde sale la configuración.
       */
      enviadoEn: Date | null;
    },
  ) => Promise<unknown>;
}

export type ResultadoDeLaBandeja =
  | { estado: 'procesado'; mensajes: number }
  /** No quedaba nada: otro job ya se llevó estos mensajes. Es lo normal en una ráfaga. */
  | { estado: 'sin_pendientes' }
  /** Otro worker está atendiendo esta conversación: el job tiene que volver. */
  | { estado: 'ocupado' };

/**
 * Cuántas conversaciones se atienden a la vez en un proceso.
 *
 * El trabajo de un ciclo es casi todo espera —la llamada a Claude, Postgres,
 * Redis, la API de Meta—, así que de a uno el proceso estaría dormido la mayor
 * parte del tiempo y una conversación lenta haría esperar a todas las demás. No
 * es configurable por barbería (RNF-3): no es una regla del negocio sino cuánto
 * aguanta nuestro propio proceso.
 */
export const CICLOS_EN_PARALELO = 5;

/**
 * Hasta cuándo se puede seguir esperando a alguien que no para de escribir.
 *
 * Sin tope, cada mensaje nuevo corre la ventana otra vez y el que escribe sin
 * parar no recibe respuesta nunca. Pasado este rato —medido desde el pendiente
 * **más viejo**, que es el que lleva más tiempo esperando— se contesta igual,
 * con lo que haya.
 *
 * **El doble de `VENTANA_JUNTAR_MS`, y los dos números se mueven juntos.** Con
 * el tope igual a la ventana el reinicio **deja de existir**: el primer job se
 * despierta justo cuando el más viejo cumple el tope, procesa igual, y lo que
 * queda es una espera fija desde el primer mensaje —que es lo que la decisión
 * (a) de T52c descartó explícitamente, porque el que escribe tres veces despacio
 * recibe dos respuestas de todas formas—. El doble deja lugar para que entre al
 * menos un mensaje más después del primer reinicio.
 *
 * Catorce segundos es el peor caso de espera —eran veinte hasta el 2026-12-18,
 * y bajaron con la ventana—. Sigue **arriba** del techo de 10 s de RNF-1, menos
 * que antes pero arriba, y eso es a propósito: solo lo paga quien no deja de
 * escribir, y ahí la alternativa es contestarle a medias lo que todavía está
 * diciendo. No es configurable por barbería (RNF-3), por lo mismo que
 * `VENTANA_JUNTAR_MS` y `TTL_LOCK_MILISEGUNDOS`.
 *
 * Que sea el doble **tiene un test** desde el 2026-12-17 y ya no solo este
 * comentario: mover uno de los dos solo es lo que ese test no deja pasar.
 */
export const TOPE_JUNTAR_MS = 14_000;

/**
 * Si todavía conviene esperar antes de contestar, o si ya es hora.
 *
 * Función pura sobre lo que hay pendiente: es la decisión entera de la ventana
 * de T52c, y por eso se prueba sin Redis y sin cola. La usa el job, **no**
 * `procesarBandeja`: la espera es de quien atiende la cola, y el simulador
 * —que llama al ciclo directo (D16)— no tiene por qué esperar a nadie.
 *
 * Dice que sí cuando el último mensaje tiene menos de `VENTANA_JUNTAR_MS`:
 * quiere decir que el cliente sigue escribiendo, y el job del mensaje que venga
 * —o el de ese mismo, cuatro segundos después— va a encontrar el lote completo.
 *
 * Dice que no en tres casos, y los tres terminan en "contestale": que se haya
 * cumplido la ventana, que el más viejo haya pasado el tope, y que **ningún
 * pendiente tenga hora** —los que quedaron en Redis de antes del despliegue de
 * T52c—, porque no se puede esperar por algo que no se puede medir y un mensaje
 * sin respuesta rompe RNF-2.
 */
export function hayQueEsperar(pendientes: MensajePendiente[], ahora: number): boolean {
  const horas = pendientes
    .map((pendiente) => pendiente.recibidoEn)
    .filter((recibidoEn): recibidoEn is number => typeof recibidoEn === 'number');
  if (horas.length === 0) return false;

  // El tope se mide contra el más viejo y se pregunta primero: cuando los dos
  // se contradicen —sigue escribiendo pero el primero ya espera demasiado—,
  // gana contestar.
  if (ahora - Math.min(...horas) >= TOPE_JUNTAR_MS) return false;

  return ahora - Math.max(...horas) < VENTANA_JUNTAR_MS;
}

/**
 * Atiende lo que haya pendiente en una conversación.
 *
 * El orden importa y es el único que no pierde mensajes: se **lee** lo pendiente,
 * corre el ciclo, y recién entonces se da por atendido. Al revés —borrar y
 * después contestar— un proceso que se cae en el medio deja al cliente
 * esperando para siempre (RNF-2). Lo que se quita es la cantidad que se leyó y
 * no la lista entera, porque mientras el ciclo contestaba pueden haber entrado
 * mensajes nuevos, y esos ya tienen su propio job esperando.
 */
export async function procesarBandeja(
  clave: ClaveConversacion,
  puertos: PuertosDeLaBandeja,
): Promise<ResultadoDeLaBandeja> {
  const conLockTomado = await conLock(clave, async (): Promise<ResultadoDeLaBandeja> => {
    const pendientes = await leerPendientes(clave);
    if (pendientes.length === 0) return { estado: 'sin_pendientes' };

    // **Acá se escribe el historial, y es lo que arregla RF-5.1.** Adentro del
    // lock y antes del ciclo: adentro, para que el webhook no pueda meter un
    // mensaje entre la respuesta y el pedido que contestó —que es el desorden
    // que R7 reprodujo—; antes, porque el ciclo lee el historial para armar el
    // contexto. El webhook solo deja el texto en el pendiente.
    const anotados = await anotarEnElHistorial(clave, pendientes);

    // Alcanza con que **uno** de los mensajes juntados haya arrancado la sesión:
    // en una ráfaga la arranca el primero y los demás ya la encuentran abierta,
    // y mirar solo el último dejaría los contadores sin resetear nunca (RF-6.10).
    //
    // Sale del alta, que es quien lo sabe. El campo del pendiente es el camino
    // de antes y sigue mirándose por los pendientes de la versión anterior, que
    // ya están anotados y por eso no pueden anunciar nada al escribir.
    const sesionNueva =
      anotados.sesionNueva || pendientes.some((pendiente) => pendiente.sesionNueva === true);

    // **El último pendiente, no el primero**, y es una regla y no tres: lo
    // que vale es lo último que el cliente hizo. Si tocó "Confirmar" y
    // después escribió, el último es texto y **no hay atajo**: decide Claude,
    // que ve las dos cosas en el historial. Es el lado seguro, porque lo que
    // escribió puede cambiar lo que el botón significaba. Si tocó dos
    // botones, gana el segundo. La lista está ordenada del más viejo al más
    // nuevo (`leerPendientes`), así que el último es el de la punta.
    const ultimo = pendientes[pendientes.length - 1];

    await puertos.correrCiclo(clave, {
      sesionNueva,
      idRespuesta: ultimo?.idRespuesta ?? null,
      ahora: new Date(),
      // **El último y no el primero**, por la misma regla que el `idRespuesta`
      // de arriba: lo que vale es lo último que el cliente hizo. Si el último
      // es fresco, el lote es fresco, aunque arrastre uno viejo.
      enviadoEn: ultimo?.enviadoEn == null ? null : new Date(ultimo.enviadoEn),
    });
    await quitarPendientes(clave, pendientes.length);

    return { estado: 'procesado', mensajes: pendientes.length };
  });

  // No es lo mismo "no conseguí el lock" que "lo hice y no había nada": el
  // primero tiene que volver a intentar y el segundo no (T25).
  return conLockTomado.tomado ? conLockTomado.resultado : { estado: 'ocupado' };
}

/**
 * Lo que corre por cada job. **Tira cuando la conversación está ocupada**, que
 * es lo que hace que BullMQ lo reintente con espera creciente (T26): para el
 * siguiente intento, el ciclo que tenía el lock ya contestó por los dos y este
 * job va a terminar sin hacer nada.
 */
export async function manejarJob(
  clave: ClaveConversacion,
  puertos: PuertosDeLaBandeja,
): Promise<void> {
  // La ventana que junta los mensajes seguidos, antes del lock: es una lectura
  // y no hace falta tener la conversación tomada para decidir que todavía no es
  // hora. Si entre esta lectura y la de adentro del lock entra otro mensaje, el
  // ciclo lo encuentra y contesta por los dos, que es lo que se busca.
  //
  // Vuelve sin tirar: a diferencia de `ocupado`, acá no hay nada que reintentar
  // —el job del último mensaje es el que va a atender el lote— y tirar gastaría
  // los cinco intentos que están reservados para el lock.
  if (hayQueEsperar(await leerPendientes(clave), Date.now())) return;

  const resultado = await procesarBandeja(clave, puertos);

  if (resultado.estado === 'ocupado') {
    throw new Error(
      `La conversación ${clave.barberiaId}:${clave.telefono} está ocupada: el job se reintenta.`,
    );
  }
}

/**
 * El worker vive mientras el proceso vive, pero se crea **cuando alguien lo
 * pide** y no al importar el módulo: `new Worker()` abre el socket en el
 * constructor y se pone a hacer `BZPOPMIN` sobre la cola, igual que `Queue`
 * (medido en T26). A nivel de módulo, importar este archivo sería ponerse a
 * consumir.
 */
let abierto: { worker: Worker<JobBandeja>; conexion: Redis } | undefined;

export function crearWorkerBandeja(puertos: PuertosDeLaBandeja): Worker<JobBandeja> {
  if (abierto === undefined) {
    const conexion = conexionParaCola();
    abierto = {
      conexion,
      worker: new Worker<JobBandeja>(
        NOMBRE_COLA_BANDEJA,
        async (job) =>
          manejarJob({ barberiaId: job.data.barberiaId, telefono: job.data.telefono }, puertos),
        { connection: conexion, concurrency: CICLOS_EN_PARALELO },
      ),
    };

    // Un job que falla ya se registró donde falló; lo que no puede pasar es que
    // el `error` quede sin manejador y se lleve puesto el proceso, dejando sin
    // atención a todas las conversaciones y no solo a esta (RNF-2).
    abierto.worker.on('failed', (job, error) => {
      console.warn(`[worker] falló el job ${job?.id ?? '(sin id)'}: ${error.message}`);
    });
    abierto.worker.on('error', (error) => {
      console.error('[worker] error del worker de la bandeja:', error);
    });
  }

  return abierto.worker;
}

/**
 * Cierra el worker y su conexión. Espera a que terminen los ciclos en curso,
 * que es lo que hace que un despliegue no corte una conversación a mitad de la
 * respuesta.
 */
export async function cerrarWorkerBandeja(): Promise<void> {
  const estaba = abierto;
  abierto = undefined;
  if (estaba === undefined) return;

  // Cerrar un worker que **todavía está conectando** deja la promesa del socket
  // rechazada y sin dueño: medido, dos por cierre, y en un proceso sin
  // `unhandledRejection` propio eso lo voltea. Pasa en un apagado apenas
  // arrancado —un despliegue que falla— y en los tests. El tope está para que
  // el apagado no se cuelgue si Redis no aparece: ioredis reintenta para
  // siempre y `waitUntilReady` no resolvería nunca.
  await Promise.race([
    estaba.worker.waitUntilReady().catch(() => undefined),
    new Promise((listo) => setTimeout(listo, 2000)),
  ]);

  await estaba.worker.close();
  // Igual que la cola: `close()` no cierra la conexión que recibió, porque no es
  // suya. La hicimos nosotros y la cerramos nosotros.
  await estaba.conexion.quit();
}
