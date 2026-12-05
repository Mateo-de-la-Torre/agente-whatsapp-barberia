import type { PrismaClient } from '@prisma/client';
import { sePisan, type Intervalo } from '../domain/ocupacion-externa';
import { intervalosQueOcupan } from './evento';
import type { ClienteDeCalendario } from './google.client';
import { ORIGEN_CALENDARIO } from './sincronizar';

/**
 * La verificación previa a confirmar (RF-6.2): un `events.list` acotado al rango
 * del turno, y la **única llamada sincrónica a Google de todo el sistema**.
 *
 * Existe porque ninguna de las dos sincronizaciones es instantánea: entre que el
 * barbero bloquea un horario en su calendario —o Fresha vende ese mismo
 * horario— y que nuestra relectura periódica se entere pasan hasta dos minutos
 * (RF-6.1). Esta consulta cierra esa ventana en el único momento en que
 * importa, que es el instante antes de agendar.
 *
 * **Lo que no se pudo verificar confirma igual** (RF-6.3, principio 4): sin
 * calendarios cargados, con Google caído, con la autorización vencida o con la
 * consulta tardando más que el timeout, el veredicto es `no-se-pudo` y el turno
 * se agenda. Negarle el turno a un cliente porque Google no contesta es el peor
 * de los dos errores: Postgres manda sobre lo que el sistema agenda.
 *
 * **Y pasa una vez por turno, no una vez por mensaje** (RNF-1). Leer el
 * calendario no entra en el camino de cada mensaje: eso lo sigue haciendo la
 * relectura periódica en segundo plano, y la disponibilidad se sigue
 * calculando contra `BloqueOcupado` (D5).
 */

/**
 * Cuánto se la espera, y por qué tan poco.
 *
 * El camino de la confirmación ya arrastra una espera de 12 a 13,5 segundos
 * medida en T52h —el ciclo entero, con el modelo adentro—, así que lo que se
 * suma acá se le suma a un cliente que está mirando la pantalla. El cliente de
 * Google trae su propio timeout de 10 segundos, que para este punto es
 * demasiado: diez segundos de más por un horario que, en el peor caso, se
 * confirma igual.
 *
 * **No es configurable por barbería** (RNF-3), por lo mismo que
 * `SINCRONIZACIONES_EN_PARALELO`: no es una regla del negocio sino cuánto
 * aguanta nuestro propio camino de confirmación.
 */
export const TIMEOUT_DE_LA_VERIFICACION_MS = 3_000;

const MINUTO_MS = 60_000;

/**
 * Por qué no se pudo verificar. Los cuatro terminan en lo mismo —el turno se
 * confirma—, pero no son lo mismo de leer en un log: `sin-calendarios` es el
 * estado del piloto hasta que los ids estén cargados (C22), `apagada` es el
 * simulador, y los otros dos son Google.
 */
export type MotivoDeNoVerificar = 'sin-calendarios' | 'apagada' | 'tardo' | 'fallo';

export type ResultadoDeLaVerificacion =
  | { veredicto: 'libre' }
  | { veredicto: 'ocupado'; pisados: Date[]; anotados: number }
  | { veredicto: 'no-se-pudo'; motivo: MotivoDeNoVerificar };

export interface ArgumentosDeLaVerificacion {
  barberiaId: string;
  /** El inicio del turno que se está por agendar. */
  inicio: Date;
  /** Cuántos bloques de la grilla ocupa el servicio. */
  bloques: number;
  bloqueMinutos: number;
}

export type VerificarEnElCalendario = (
  args: ArgumentosDeLaVerificacion,
) => Promise<ResultadoDeLaVerificacion>;

export type BaseDeVerificacion = Pick<PrismaClient, 'barberia' | 'bloqueOcupado'>;

export type Espera = (ms: number) => Promise<void>;

export interface PuertosDeLaVerificacion {
  db: BaseDeVerificacion;
  calendario: ClienteDeCalendario;
  /** Para los tests: así el timeout no depende de cuánto tarde la máquina. */
  esperar?: Espera;
}

/**
 * La verificación apagada, para el simulador (D16).
 *
 * El simulador escribe en la base de verdad pero **no lleva las credenciales de
 * Google**, que es a propósito: necesita Postgres y Redis y nada más. Así que
 * confirma por el mismo camino que un servidor con Google caído, que es el que
 * RF-6.3 ya define.
 */
export const verificacionApagada: VerificarEnElCalendario = async () => ({
  veredicto: 'no-se-pudo',
  motivo: 'apagada',
});

export async function verificarQueSigaLibre(
  puertos: PuertosDeLaVerificacion,
  args: ArgumentosDeLaVerificacion,
): Promise<ResultadoDeLaVerificacion> {
  const { db, calendario } = puertos;
  const esperar = puertos.esperar ?? esperarPorOmision;

  // Un turno de cero bloques no existe, y si llegara acá el resultado sería
  // `libre` sin haber mirado nada: un sí que no verificó nada es lo único que
  // este módulo no puede devolver.
  if (!Number.isInteger(args.bloques) || args.bloques < 1) {
    throw new Error(`Un turno ocupa al menos un bloque, y llegaron ${args.bloques}.`);
  }

  const bloques = bloquesDelTurno(args);
  const desde = bloques[0];
  const hasta = new Date(desde.getTime() + args.bloques * args.bloqueMinutos * MINUTO_MS);

  const barberia = await db.barberia.findUniqueOrThrow({
    where: { id: args.barberiaId },
    select: { zonaHoraria: true, googleCalendariosLectura: true, tiposEventoQueOcupan: true },
  });

  if (barberia.googleCalendariosLectura.length === 0) {
    // Sin aviso: es el estado del piloto hasta C22, y un renglón por cada
    // confirmación sería ruido en vez de una señal.
    return { veredicto: 'no-se-pudo', motivo: 'sin-calendarios' };
  }

  const lectura = await conTiempoLimite(
    leerLoQueOcupa(calendario, barberia, { desde, hasta }),
    TIMEOUT_DE_LA_VERIFICACION_MS,
    esperar,
  );

  if (lectura.estado !== 'listo') {
    const motivo = lectura.estado === 'tardo' ? 'tardo' : 'fallo';
    const aviso =
      `[calendario] no se pudo verificar el horario ${desde.toISOString()} contra Google ` +
      `(${motivo}): el turno se confirma igual (RF-6.3).`;

    if (lectura.estado === 'fallo') console.warn(aviso, lectura.error);
    else console.warn(aviso);

    return { veredicto: 'no-se-pudo', motivo };
  }

  const duracion = args.bloqueMinutos * MINUTO_MS;
  const pisados = bloques.filter((bloque) =>
    lectura.valor.some((intervalo) =>
      sePisan({ inicio: bloque, fin: new Date(bloque.getTime() + duracion) }, intervalo),
    ),
  );

  if (pisados.length === 0) return { veredicto: 'libre' };

  const anotados = await anotarLosBloques(db, args.barberiaId, pisados);

  console.log(
    `[calendario] ${args.barberiaId}: el horario ${desde.toISOString()} está ocupado en el ` +
      `calendario y el turno no se confirma (RF-6.2). ${anotados} bloques anotados.`,
  );

  return { veredicto: 'ocupado', pisados, anotados };
}

function bloquesDelTurno(args: ArgumentosDeLaVerificacion): Date[] {
  return Array.from(
    { length: args.bloques },
    (_, i) => new Date(args.inicio.getTime() + i * args.bloqueMinutos * MINUTO_MS),
  );
}

async function leerLoQueOcupa(
  calendario: ClienteDeCalendario,
  barberia: {
    zonaHoraria: string;
    googleCalendariosLectura: string[];
    tiposEventoQueOcupan: string[];
  },
  ventana: { desde: Date; hasta: Date },
): Promise<Intervalo[]> {
  // En paralelo y no uno detrás del otro: son dos calendarios en el piloto y
  // los dos entran en el mismo timeout.
  const leidos = await Promise.all(
    barberia.googleCalendariosLectura.map((calendarId) =>
      calendario.listarEventos({ calendarId, desde: ventana.desde, hasta: ventana.hasta }),
    ),
  );

  return intervalosQueOcupan(leidos.flat(), {
    zona: barberia.zonaHoraria,
    tiposQueOcupan: barberia.tiposEventoQueOcupan,
  });
}

/**
 * Deja escritos los bloques que se pisan, como ocupación externa.
 *
 * Es lo que hace que las alternativas que el cliente recibe en **este mismo
 * mensaje** no incluyan el horario que se le acaba de negar: las calcula
 * `buscar_disponibilidad` contra `BloqueOcupado`, que si no sigue creyendo que
 * está libre. Son los mismos bloques que va a escribir la próxima relectura, y
 * ella los reconcilia: borra los suyos de la ventana y los vuelve a poner.
 *
 * Que falle no cambia el veredicto: el horario está ocupado igual. Lo que se
 * pierde es que la grilla se entere antes de la próxima relectura.
 */
async function anotarLosBloques(
  db: BaseDeVerificacion,
  barberiaId: string,
  bloques: Date[],
): Promise<number> {
  try {
    const anotados = await db.bloqueOcupado.createMany({
      data: bloques.map((inicio) => ({ barberiaId, inicio, origen: ORIGEN_CALENDARIO })),
      skipDuplicates: true,
    });

    return anotados.count;
  } catch (error) {
    console.error(
      `[calendario] el horario estaba ocupado pero los bloques no se pudieron anotar:`,
      error,
    );

    return 0;
  }
}

type Carrera<T> =
  { estado: 'listo'; valor: T } | { estado: 'tardo' } | { estado: 'fallo'; error: unknown };

/**
 * El trabajo, o el reloj: lo que llegue primero.
 *
 * El rechazo del trabajo queda atendido **siempre**, aunque gane el reloj: una
 * lectura que falla después del timeout no puede voltear el proceso con un
 * rechazo sin dueño.
 */
async function conTiempoLimite<T>(
  trabajo: Promise<T>,
  ms: number,
  esperar: Espera,
): Promise<Carrera<T>> {
  const vigilado: Promise<Carrera<T>> = trabajo.then(
    (valor) => ({ estado: 'listo', valor }),
    (error: unknown) => ({ estado: 'fallo', error }),
  );
  const reloj: Promise<Carrera<T>> = esperar(ms).then(() => ({ estado: 'tardo' }));

  return Promise.race([vigilado, reloj]);
}

const esperarPorOmision: Espera = (ms) =>
  new Promise((listo) => {
    // `unref`: si la lectura volvió antes —que es lo normal—, este temporizador
    // no tiene por qué mantener el proceso despierto hasta cumplirse.
    setTimeout(listo, ms).unref();
  });
