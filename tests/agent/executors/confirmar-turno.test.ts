import 'dotenv/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  confirmarTurno,
  type BaseDeConfirmacion,
  type VeredictoDelCalendario,
  type VerificarEnElCalendario,
} from '../../../src/agent/executors/confirmar-turno';
import type { PuertosDelEspejo } from '../../../src/agent/executors/espejo';
import { prepararTurno } from '../../../src/agent/executors/preparar-turno';
import type { PropuestaPendiente } from '../../../src/conversation/state';
import { aUtc } from '../../../src/domain/time';

/**
 * `confirmar_turno` (T37): el único punto del sistema que agenda un turno.
 *
 * Lo que se prueba primero es D3: **sin una propuesta guardada no agenda nada**.
 * Esa es la mitad de RF-3.6 que no depende del prompt —la función no tiene
 * argumentos, así que el modelo no puede pasarle un horario— y es lo que
 * convierte "nada se crea sin confirmación" en algo estructural en vez de una
 * instrucción que el modelo puede saltearse.
 *
 * Después, que el turno se cree de verdad: el `Turno` con su `fin` correcto, un
 * `BloqueOcupado` por bloque, y las dos confirmaciones simultáneas del mismo
 * horario terminando con un turno creado y la otra avisando (prueba 2 del
 * brief). El candado es el índice único, así que esto va contra Postgres.
 *
 * La propuesta llega **por el contexto** y no se lee acá: el orquestador ya la
 * trae en `EstadoConversacion`, y recibirla por parámetro deja fabricar una
 * vencida en un test sin tocar la base.
 *
 * Reloj fijo: **martes 2026-10-20, 08:00 en Funes.**
 */

const prisma = new PrismaClient();
let hayBase = false;

const PREFIJO = 'test-confirmar-';
const marca = `${PREFIJO}${Date.now()}`;

const FUNES = 'America/Argentina/Cordoba';
const AHORA = new Date('2026-10-20T11:00:00.000Z'); // martes 08:00 en Funes
const MARTES = '2026-10-20';
const HORA_MS = 60 * 60 * 1000;

const MARTES_CORTE = [
  '09:20',
  '10:00',
  '10:40',
  '11:20',
  '12:00',
  '14:00',
  '14:40',
  '15:20',
  '16:00',
  '16:40',
  '17:20',
  '18:00',
  '18:40',
  '19:20',
];

const ids = {
  barberia: '',
  cliente: '',
  conocido: '',
  conversacion: '',
  conversacionConocido: '',
  corte: '',
  tintura: '',
  otra: '',
  deLaOtra: '',
};

async function borrarBarberias(barberias: string[]) {
  if (barberias.length === 0) return;
  const where = { barberiaId: { in: barberias } };
  await prisma.bloqueOcupado.deleteMany({ where });
  await prisma.turno.deleteMany({ where });
  await prisma.eventoAgente.deleteMany({ where });
  await prisma.conversacion.deleteMany({ where });
  await prisma.cliente.deleteMany({ where });
  await prisma.servicio.deleteMany({ where });
  await prisma.barberia.deleteMany({ where: { id: { in: barberias } } });
}

async function crearServicio(args: {
  barberiaId: string;
  nombre: string;
  bloques: number;
  duracionMin?: number;
  horarios: { diaSemana: number; hora: string }[];
}): Promise<string> {
  const servicio = await prisma.servicio.create({
    data: {
      barberiaId: args.barberiaId,
      nombre: args.nombre,
      nombreCorto: args.nombre.slice(0, 24),
      categoria: 'Cortes de pelo',
      precio: 17000,
      duracionMin: args.duracionMin ?? args.bloques * 40,
      bloques: args.bloques,
      horarios: { create: args.horarios },
    },
  });

  return servicio.id;
}

function conHorarios(dias: number[], horas: string[]) {
  return dias.flatMap((diaSemana) => horas.map((hora) => ({ diaSemana, hora })));
}

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    hayBase = true;
  } catch {
    /* sin base: cada test se saltea solo */
  }
  if (!hayBase) return;

  const viejas = await prisma.barberia.findMany({
    where: { telefono: { startsWith: PREFIJO } },
    select: { id: true },
  });
  await borrarBarberias(viejas.map((barberia) => barberia.id));

  const nuevaBarberia = (sufijo: string) =>
    prisma.barberia.create({
      data: {
        nombre: 'La del test',
        telefono: `${marca}-${sufijo}`,
        whatsappPhoneNumberId: `${marca}-${sufijo}`,
        telefonoAdmin: `${marca}-admin-${sufijo}`,
        direccion: 'Guayacán 2271, Funes',
      },
    });

  ids.barberia = (await nuevaBarberia('negocio')).id;

  ids.cliente = (
    await prisma.cliente.create({ data: { barberiaId: ids.barberia, telefono: `${marca}-c1` } })
  ).id;
  ids.conocido = (
    await prisma.cliente.create({
      data: { barberiaId: ids.barberia, telefono: `${marca}-c2`, nombre: 'Mateo' },
    })
  ).id;

  ids.conversacion = (
    await prisma.conversacion.create({
      data: { barberiaId: ids.barberia, clienteId: ids.cliente },
    })
  ).id;
  ids.conversacionConocido = (
    await prisma.conversacion.create({
      data: { barberiaId: ids.barberia, clienteId: ids.conocido },
    })
  ).id;

  ids.corte = await crearServicio({
    barberiaId: ids.barberia,
    nombre: 'Corte de pelo',
    bloques: 1,
    horarios: conHorarios([2], MARTES_CORTE),
  });

  // 75 minutos en dos bloques: `fin` son 75 minutos y la agenda reserva 80.
  ids.tintura = await crearServicio({
    barberiaId: ids.barberia,
    nombre: 'Global',
    bloques: 2,
    duracionMin: 75,
    horarios: conHorarios([2], MARTES_CORTE),
  });

  ids.otra = (await nuevaBarberia('otra')).id;
  ids.deLaOtra = await crearServicio({
    barberiaId: ids.otra,
    nombre: 'Corte de la otra',
    bloques: 1,
    horarios: conHorarios([2], MARTES_CORTE),
  });
}, 30000);

beforeEach(async () => {
  if (!hayBase) return;
  const barberias = [ids.barberia, ids.otra];
  await prisma.bloqueOcupado.deleteMany({ where: { barberiaId: { in: barberias } } });
  await prisma.turno.deleteMany({ where: { barberiaId: { in: barberias } } });
  await prisma.conversacion.updateMany({
    where: { barberiaId: { in: barberias } },
    data: { propuesta: Prisma.DbNull },
  });
  // El tope vuelve a su valor: los tests de A22 lo mueven para probar que sale
  // de la base, y sin esto ese valor se lo lleva puesto lo que corra despues.
  await prisma.barberia.updateMany({
    where: { id: { in: barberias } },
    data: { maxTurnosFuturos: TOPE_DEL_PILOTO },
  });
});

afterAll(async () => {
  if (hayBase) await borrarBarberias([ids.barberia, ids.otra]);
  await prisma.$disconnect().catch(() => undefined);
});

/** Lo que dice el esquema, y lo que `schema.test.ts` fija (RF-7, A22). */
const TOPE_DEL_PILOTO = 3;

function prueba(nombre: string, fn: () => Promise<void>) {
  it(nombre, async (ctx) => {
    if (!hayBase) ctx.skip('falta Postgres: levantalo con `docker compose up -d`');
    await fn();
  });
}

function enFunes(fecha: string, hora: string): Date {
  return aUtc(fecha, hora, FUNES);
}

/** Una propuesta como la que deja `preparar_turno`, para poder variarla. */
function propuestaDe(sobre: Partial<PropuestaPendiente> = {}): PropuestaPendiente {
  return {
    servicioId: ids.corte,
    inicio: enFunes(MARTES, '14:00'),
    expiraEn: new Date(AHORA.getTime() + 6 * HORA_MS),
    ...sobre,
  };
}

function contexto(sobre: Record<string, unknown> = {}) {
  return {
    barberiaId: ids.barberia,
    clienteId: ids.cliente,
    clienteNombre: null,
    conversacionId: ids.conversacion,
    propuesta: propuestaDe(),
    ahora: AHORA,
    ...sobre,
  };
}

/**
 * El puerto del espejo (C17), que anota lo que se encoló.
 *
 * Qué hace el job no es asunto de este archivo: acá lo único que importa es
 * **cuándo** se encola, y que un encolado que falla no voltee la confirmación.
 */
function espejoFalso(alEncolar?: (turnoId: string) => Promise<void>) {
  const encolados: string[] = [];

  const puertos: PuertosDelEspejo = {
    encolarCreacion: async (turnoId) => {
      encolados.push(turnoId);
      if (alEncolar !== undefined) await alEncolar(turnoId);
    },
    encolarActualizacion: async () => undefined,
    encolarBorrado: async () => undefined,
  };

  return { encolados, puertos };
}

/**
 * El puerto de la verificación previa (C21), que anota con qué se lo llamó.
 *
 * `anotandoLosBloques` imita lo único que la implementación de verdad hace
 * además de leer: cuando el calendario dice que está ocupado, deja los bloques
 * escritos como ocupación externa. De eso depende que las alternativas que
 * salen en el mismo mensaje no ofrezcan el horario que se acaba de negar, así
 * que el doble tiene que hacerlo o el test probaría de menos.
 */
function calendarioQueDice(
  veredicto: VeredictoDelCalendario,
  opciones: { anotandoLosBloques?: boolean; tirando?: boolean } = {},
) {
  const llamadas: Parameters<VerificarEnElCalendario>[0][] = [];

  const verificar: VerificarEnElCalendario = async (args) => {
    llamadas.push(args);

    if (opciones.tirando === true) throw new Error('Google no contesta');

    if (veredicto === 'ocupado' && opciones.anotandoLosBloques === true) {
      await prisma.bloqueOcupado.createMany({
        data: Array.from({ length: args.bloques }, (_, i) => ({
          barberiaId: args.barberiaId,
          inicio: new Date(args.inicio.getTime() + i * args.bloqueMinutos * 60 * 1000),
          origen: 'calendar',
        })),
        skipDuplicates: true,
      });
    }

    return { veredicto };
  };

  return { llamadas, verificar };
}

async function confirmar(
  sobre: Record<string, unknown> = {},
  puertos: PuertosDelEspejo = espejoFalso().puertos,
  verificar: VerificarEnElCalendario = calendarioQueDice('libre').verificar,
) {
  return confirmarTurno(prisma, contexto(sobre), puertos, verificar);
}

/**
 * La misma base, pero ciega a la ocupación en su primera lectura.
 *
 * Es la única forma de ejercitar la rama de la colisión sin depender de que dos
 * escrituras caigan en el mismo milisegundo: la revalidación ve el horario
 * libre y el choque queda donde de verdad protege, en el índice único adentro
 * de la transacción. Miente una sola vez para que las alternativas que vienen
 * después se calculen contra la agenda real.
 *
 * Se puede armar así porque el ejecutor pide un `Pick` de Prisma y no el cliente
 * entero.
 */
function sinVerLaOcupacionUnaVez(): BaseDeConfirmacion {
  let yaMintio = false;
  const bloqueOcupado: PrismaClient['bloqueOcupado'] = {
    ...prisma.bloqueOcupado,
    findMany: ((args: never) => {
      if (yaMintio) return prisma.bloqueOcupado.findMany(args);
      yaMintio = true;

      return Promise.resolve([]);
    }) as PrismaClient['bloqueOcupado']['findMany'],
  };

  return {
    barberia: prisma.barberia,
    servicio: prisma.servicio,
    conversacion: prisma.conversacion,
    turno: prisma.turno,
    bloqueOcupado,
    // Ligado al cliente: `$transaction` usa su `this` para llegar al motor.
    $transaction: prisma.$transaction.bind(prisma),
  };
}

/** El recorrido real: preparar y después confirmar, con lo que quedó guardado. */
async function prepararYConfirmar(inicio = enFunes(MARTES, '14:00'), servicioId = ids.corte) {
  const preparada = await prepararTurno(
    prisma,
    {
      barberiaId: ids.barberia,
      clienteId: ids.cliente,
      conversacionId: ids.conversacion,
      ahora: AHORA,
      mudanza: null,
    },
    { servicio_id: servicioId, inicio: inicio.toISOString() },
  );

  if (preparada.resultado !== 'ok') {
    throw new Error(`preparar devolvió ${preparada.resultado}`);
  }

  const { propuesta } = await prisma.conversacion.findUniqueOrThrow({
    where: { id: ids.conversacion },
    select: { propuesta: true },
  });
  const guardada = propuesta as { servicioId: string; inicio: string; expiraEn: string };

  return confirmar({
    propuesta: {
      servicioId: guardada.servicioId,
      inicio: new Date(guardada.inicio),
      expiraEn: new Date(guardada.expiraEn),
    },
  });
}

async function propuestaGuardada(conversacionId = ids.conversacion) {
  const { propuesta } = await prisma.conversacion.findUniqueOrThrow({
    where: { id: conversacionId },
    select: { propuesta: true },
  });

  return propuesta;
}

describe('sin propuesta no se agenda nada (D3, RF-3.6)', () => {
  prueba('devuelve SIN_PROPUESTA', async () => {
    expect((await confirmar({ propuesta: null })).resultado).toBe('SIN_PROPUESTA');
  });

  prueba('y no crea ningún turno ni ocupa ningún bloque', async () => {
    // El candado de D3: por más que el modelo llame a `confirmar_turno` sin
    // haber mostrado el resumen, no hay dónde sacar el horario de.
    await confirmar({ propuesta: null });

    expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(0);
    expect(await prisma.bloqueOcupado.count({ where: { barberiaId: ids.barberia } })).toBe(0);
  });
});

describe('sin propuesta pero con turno: YA_CONFIRMADO', () => {
  /**
   * El toque del botón viejo, que es el caso real: en WhatsApp "Confirmar"
   * sigue ahí después de confirmar, y la propuesta ya se borró —si quedara, un
   * "dale" posterior agendaría dos veces—. Hasta T46 ese toque contestaba
   * `SIN_PROPUESTA`, o sea *"¿Qué turno querés que te confirme?"* a alguien que
   * acababa de agendar.
   *
   * El turno se lee con `turnoQueViene`, que ya estaba exportada para que
   * `cancelar_turno` la reusara: no hay consulta nueva, y la que hay cae solo
   * en este camino, que es el raro.
   */
  prueba('se le dice que ya lo tiene, con el turno adentro', async () => {
    const confirmada = await prepararYConfirmar();
    if (confirmada.resultado !== 'ok') throw new Error('se esperaba ok al confirmar');

    const devuelta = await confirmar({ propuesta: null });

    expect(devuelta.resultado).toBe('YA_CONFIRMADO');
    if (devuelta.resultado !== 'YA_CONFIRMADO') return;
    expect(devuelta.turno.id).toBe(confirmada.turno.id);
    expect(devuelta.turno.hora).toBe('14:00');
    expect(devuelta.turno.servicio.nombre).toBe('Corte de pelo');
  });

  prueba('no crea un segundo turno ni toca el que hay', async () => {
    await prepararYConfirmar();
    await confirmar({ propuesta: null });

    expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(1);
    expect(await prisma.bloqueOcupado.count({ where: { barberiaId: ids.barberia } })).toBe(1);
  });

  prueba('el precio es el del turno, no el que el servicio tenga hoy', async () => {
    // Lo que ya hace `turnoQueViene`: a quien tiene turno se le dice lo que
    // va a pagar él. Si el barbero sube el precio, este mensaje no cambia.
    await prepararYConfirmar();
    await prisma.servicio.update({ where: { id: ids.corte }, data: { precio: 99000 } });

    try {
      const devuelta = await confirmar({ propuesta: null });

      if (devuelta.resultado !== 'YA_CONFIRMADO') throw new Error('se esperaba YA_CONFIRMADO');
      expect(devuelta.turno.servicio.precio).toBe(17000);
    } finally {
      await prisma.servicio.update({ where: { id: ids.corte }, data: { precio: 17000 } });
    }
  });

  prueba('un turno de otro cliente no cuenta', async () => {
    // `turnoQueViene` sale de la conversación y no de lo que diga el modelo,
    // así que nadie puede ver el turno de otro.
    await prepararYConfirmar();

    const devuelta = await confirmarTurno(
      prisma,
      contexto({ propuesta: null, clienteId: 'otro' }),
      espejoFalso().puertos,
      calendarioQueDice('libre').verificar,
    );

    expect(devuelta.resultado).toBe('SIN_PROPUESTA');
  });
});

/**
 * **El candado del tope** (RF-7, A22).
 *
 * El aviso vive en `preparar_turno` —ahí es donde al cliente le sirve—, pero el
 * candado tiene que estar acá, que es el único lugar del sistema que agenda. Es
 * la misma repartija que la grilla usa desde T37, y por la misma razón: entre el
 * resumen y el sí puede entrar otro turno por otro camino —un botón, otra
 * conversación, el barbero cargándolo a mano— y el que decide si se escribe es
 * el que escribe.
 *
 * **Sin esto el tope no sería un tope**, sería un cartel.
 */
describe('el tope de turnos, del lado que escribe (RF-7, A22)', () => {
  async function darleTurnos(cuantos: number) {
    for (const hora of ['09:20', '10:00', '10:40'].slice(0, cuantos)) {
      await prisma.turno.create({
        data: {
          barberiaId: ids.barberia,
          clienteId: ids.cliente,
          servicioId: ids.corte,
          inicio: enFunes(MARTES, hora),
          fin: new Date(enFunes(MARTES, hora).getTime() + 40 * 60 * 1000),
          precio: 17000,
        },
      });
    }
  }

  prueba('con el tope alcanzado entre el resumen y el sí, no escribe el turno', async () => {
    // La propuesta se hizo cuando todavía había lugar; los turnos entran
    // después, que es justo el caso que `preparar_turno` no puede cubrir.
    await darleTurnos(3);

    const salida = await confirmar({
      propuesta: propuestaDe({ inicio: enFunes(MARTES, '14:00') }),
    });

    expect(salida.resultado).toBe('TOPE_DE_TURNOS');
    expect(await prisma.turno.count({ where: { inicio: enFunes(MARTES, '14:00') } })).toBe(0);
  });

  prueba('y la propuesta queda en pie: si cancela uno, el sí sigue sirviendo', async () => {
    // **No se la olvida, y es distinto de los otros "no" de este ejecutor.**
    // Cuando el horario venció o se lo ganaron, la propuesta ya no vale y
    // guardarla sería prometer algo que no está. Acá el horario sigue libre:
    // lo que falta es lugar, y eso el cliente lo arregla en un mensaje. Que
    // la propuesta sobreviva es lo que le ahorra volver a elegir el horario.
    await darleTurnos(3);
    // Sembrada en la fila, que es donde el despachador la deja: el helper de
    // aca la pasa por el contexto, asi que sin esto no hay nada que sobreviva.
    await prisma.conversacion.update({
      where: { id: ids.conversacion },
      data: {
        propuesta: {
          servicioId: ids.corte,
          inicio: enFunes(MARTES, '14:00').toISOString(),
          expiraEn: new Date(AHORA.getTime() + 6 * HORA_MS).toISOString(),
        },
      },
    });

    await confirmar({ propuesta: propuestaDe({ inicio: enFunes(MARTES, '14:00') }) });

    expect(await propuestaGuardada()).not.toBeNull();
  });

  prueba('dice cuáles tiene y cuál es el tope, igual que del lado del aviso', async () => {
    await darleTurnos(3);

    const salida = await confirmar({
      propuesta: propuestaDe({ inicio: enFunes(MARTES, '14:00') }),
    });

    if (salida.resultado !== 'TOPE_DE_TURNOS') throw new Error(salida.resultado);
    expect(salida.tope).toBe(3);
    expect(salida.turnos.map((turno) => turno.hora)).toEqual(['09:20', '10:00', '10:40']);
  });

  prueba('justo debajo del tope escribe el turno, como siempre', async () => {
    await darleTurnos(2);

    const salida = await confirmar({
      propuesta: propuestaDe({ inicio: enFunes(MARTES, '14:00') }),
    });

    expect(salida.resultado).toBe('ok');
  });

  prueba('y el tope sale de la barbería también acá (RNF-3)', async () => {
    await prisma.barberia.update({ where: { id: ids.barberia }, data: { maxTurnosFuturos: 1 } });
    await darleTurnos(1);

    expect(
      (await confirmar({ propuesta: propuestaDe({ inicio: enFunes(MARTES, '14:00') }) })).resultado,
    ).toBe('TOPE_DE_TURNOS');
  });

  prueba(
    'no cuenta el turno que se está por crear: con el tope en uno y cero turnos, agenda',
    async () => {
      // El borde del `>=`: con cero turnos y el tope en uno, el primero tiene
      // que entrar. Un `>` mal puesto dejaría la barbería sin poder agendar
      // nada, y un `>=` sobre la cuenta equivocada también.
      await prisma.barberia.update({ where: { id: ids.barberia }, data: { maxTurnosFuturos: 1 } });

      expect(
        (await confirmar({ propuesta: propuestaDe({ inicio: enFunes(MARTES, '14:00') }) }))
          .resultado,
      ).toBe('ok');
    },
  );
});

describe('el recorrido completo crea el turno y sus bloques (RF-3.2)', () => {
  prueba('un turno confirmado y un bloque', async () => {
    const salida = await prepararYConfirmar();

    expect(salida.resultado).toBe('ok');
    if (salida.resultado !== 'ok') return;

    const turnos = await prisma.turno.findMany({ where: { barberiaId: ids.barberia } });
    expect(turnos).toHaveLength(1);
    expect(turnos[0].estado).toBe('confirmado');
    expect(turnos[0].inicio.toISOString()).toBe(enFunes(MARTES, '14:00').toISOString());
    expect(turnos[0].clienteId).toBe(ids.cliente);

    const bloques = await prisma.bloqueOcupado.findMany({ where: { barberiaId: ids.barberia } });
    expect(bloques).toHaveLength(1);
    expect(bloques[0].turnoId).toBe(turnos[0].id);

    // El precio queda escrito en el turno y es el mismo que la salida le
    // muestra al cliente: de acá sale la ganancia del mes y la penalidad de una
    // cancelación tardía, y ninguna de las dos puede moverse si el barbero
    // cambia la lista de precios.
    expect(turnos[0].precio.toNumber()).toBe(17000);
    expect(salida.turno.servicio.precio).toBe(17000);
  });

  prueba('el fin es la duración del servicio, no lo que ocupa en la agenda', async () => {
    // La tintura dura 75 minutos y reserva 80: lo que ve el cliente son 75.
    await prepararYConfirmar(enFunes(MARTES, '09:20'), ids.tintura);

    const turno = await prisma.turno.findFirstOrThrow({ where: { barberiaId: ids.barberia } });
    expect(turno.fin.getTime() - turno.inicio.getTime()).toBe(75 * 60 * 1000);

    const bloques = await prisma.bloqueOcupado.findMany({
      where: { barberiaId: ids.barberia },
      orderBy: { inicio: 'asc' },
    });
    expect(bloques.map((bloque) => bloque.inicio.toISOString())).toEqual([
      enFunes(MARTES, '09:20').toISOString(),
      enFunes(MARTES, '10:00').toISOString(),
    ]);
  });

  prueba('devuelve el turno con todo lo que va en la confirmación (RF-3.3)', async () => {
    const salida = await prepararYConfirmar();

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.turno.fecha).toBe(MARTES);
    expect(salida.turno.hora).toBe('14:00');
    expect(salida.turno.servicio.nombre).toBe('Corte de pelo');
    expect(salida.turno.servicio.precio).toBe(17000);
    expect(salida.turno.servicio.duracionMin).toBe(40);
    expect(salida.turno.direccion).toBe('Guayacán 2271, Funes');
    expect(salida.turno.politica.horasCancelacionSinCargo).toBe(4);
  });

  prueba('borra la propuesta: ya no hay nada que confirmar', async () => {
    await prepararYConfirmar();

    expect(await propuestaGuardada()).toBeNull();
  });

  prueba('el horario queda tomado para el resto de la agenda', async () => {
    await prepararYConfirmar();

    const otra = await prepararTurno(
      prisma,
      {
        barberiaId: ids.barberia,
        clienteId: ids.conocido,
        conversacionId: ids.conversacionConocido,
        ahora: AHORA,
        mudanza: null,
      },
      { servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00').toISOString() },
    );

    expect(otra.resultado).toBe('SLOT_OCUPADO');
  });
});

describe('el turno para otra persona (RF-3.7)', () => {
  prueba('queda a nombre de quien escribe, con el tercero anotado', async () => {
    const preparada = await prepararTurno(
      prisma,
      {
        barberiaId: ids.barberia,
        clienteId: ids.cliente,
        conversacionId: ids.conversacion,
        ahora: AHORA,
        mudanza: null,
      },
      {
        servicio_id: ids.corte,
        inicio: enFunes(MARTES, '14:00').toISOString(),
        nombre_tercero: 'Benja',
      },
    );
    if (preparada.resultado !== 'ok') throw new Error('se esperaba ok al preparar');

    const salida = await confirmar({
      propuesta: propuestaDe({ nombreTercero: 'Benja' }),
    });

    if (salida.resultado !== 'ok') throw new Error(`se esperaba ok y llegó ${salida.resultado}`);
    const turno = await prisma.turno.findFirstOrThrow({ where: { barberiaId: ids.barberia } });
    expect(turno.clienteId).toBe(ids.cliente);
    expect(turno.nombreTercero).toBe('Benja');
    expect(salida.turno.nombreTercero).toBe('Benja');
  });
});

describe('el pedido de nombre no condiciona el turno (RF-1.3)', () => {
  prueba('al cliente sin nombre se le pide en la confirmación', async () => {
    const salida = await prepararYConfirmar();

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.pedirNombre).toBe(true);
  });

  prueba('al que ya está registrado, no', async () => {
    const salida = await confirmar({ clienteNombre: 'Mateo' });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.pedirNombre).toBe(false);
  });

  prueba('el turno queda confirmado aunque el cliente nunca dé su nombre', async () => {
    // El *Hecho cuando* de T37: nada del turno depende del nombre. El barbero lo
    // ve identificado por su teléfono y listo.
    const salida = await prepararYConfirmar();

    expect(salida.resultado).toBe('ok');
    const turno = await prisma.turno.findFirstOrThrow({ where: { barberiaId: ids.barberia } });
    expect(turno.estado).toBe('confirmado');

    const cliente = await prisma.cliente.findUniqueOrThrow({ where: { id: ids.cliente } });
    expect(cliente.nombre).toBeNull();
  });
});

describe('la propuesta venció', () => {
  prueba('devuelve PROPUESTA_VENCIDA y no agenda', async () => {
    const salida = await confirmar({
      propuesta: propuestaDe({ expiraEn: new Date(AHORA.getTime() - 1000) }),
    });

    expect(salida.resultado).toBe('PROPUESTA_VENCIDA');
    expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(0);
  });

  prueba('trae alternativas para no dejarlo sin salida', async () => {
    const salida = await confirmar({
      propuesta: propuestaDe({ expiraEn: new Date(AHORA.getTime() - 1000) }),
    });

    if (salida.resultado !== 'PROPUESTA_VENCIDA') throw new Error('se esperaba vencida');
    expect(salida.horarios.length).toBeGreaterThan(0);
  });

  prueba('y son varias: lo que venció es la propuesta, no el horario (A14)', async () => {
    // **El otro lado del cable de A14.** Estas alternativas se piden con la
    // fecha y la hora de la propuesta, y al vencer ese horario casi siempre
    // sigue libre: si esta búsqueda se pidiera como *el pedido del cliente*,
    // RF-3.1 la achicaría a ese único horario y el que se quedó sin turno
    // leería una sola opción, que es lo contrario de "no dejarlo sin salida".
    const salida = await confirmar({
      propuesta: propuestaDe({ expiraEn: new Date(AHORA.getTime() - 1000) }),
    });

    if (salida.resultado !== 'PROPUESTA_VENCIDA') throw new Error('se esperaba vencida');
    expect(salida.horarios.length).toBeGreaterThan(1);
  });

  prueba('el borde exacto todavía vale', async () => {
    // Vencer es haber pasado, no estar justo en el límite.
    const salida = await confirmar({ propuesta: propuestaDe({ expiraEn: AHORA }) });

    expect(salida.resultado).toBe('ok');
  });

  prueba('borra la propuesta vencida', async () => {
    await prisma.conversacion.update({
      where: { id: ids.conversacion },
      data: {
        propuesta: {
          servicioId: ids.corte,
          inicio: '2026-01-01T00:00:00.000Z',
          expiraEn: '2026-01-01T00:00:00.000Z',
        },
      },
    });

    await confirmar({ propuesta: propuestaDe({ expiraEn: new Date(AHORA.getTime() - 1000) }) });

    expect(await propuestaGuardada()).toBeNull();
  });
});

describe('el horario se ocupó entre el resumen y el sí (RF-3.4)', () => {
  prueba('devuelve SLOT_OCUPADO con alternativas cercanas', async () => {
    await prisma.bloqueOcupado.create({
      data: { barberiaId: ids.barberia, inicio: enFunes(MARTES, '14:00') },
    });

    const salida = await confirmar();

    expect(salida.resultado).toBe('SLOT_OCUPADO');
    if (salida.resultado !== 'SLOT_OCUPADO') return;
    // Lo más cercano a las 14:00, que es lo que el cliente quería.
    expect(salida.horarios.map((horario) => horario.hora)).toEqual(['12:00', '14:40', '15:20']);
  });

  prueba('no agenda nada y borra la propuesta', async () => {
    await prisma.bloqueOcupado.create({
      data: { barberiaId: ids.barberia, inicio: enFunes(MARTES, '14:00') },
    });

    await confirmar();

    expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(0);
    expect(await propuestaGuardada()).toBeNull();
  });

  prueba(
    'dos confirmaciones simultáneas: una crea y la otra avisa (prueba 2 del brief)',
    async () => {
      // El candado es el índice único `(barberiaId, inicio)` de `BloqueOcupado`,
      // no una validación: no hay ventana de carrera porque el chequeo es la
      // escritura.
      const [uno, otro] = await Promise.all([
        confirmar(),
        confirmar({ clienteId: ids.conocido, conversacionId: ids.conversacionConocido }),
      ]);

      const resultados = [uno.resultado, otro.resultado].sort();
      expect(resultados).toEqual(['SLOT_OCUPADO', 'ok']);
      expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(1);
      expect(await prisma.bloqueOcupado.count({ where: { barberiaId: ids.barberia } })).toBe(1);
    },
  );

  prueba('la carrera perdida en la escritura también avisa, y no agenda', async () => {
    // Las dos confirmaciones de arriba casi nunca llegan juntas a la escritura:
    // la que pierde suele ver el bloque tomado en la revalidación y salir por
    // ahí. Pero el candado real es el índice único adentro de la transacción
    // (D1), y esa rama hay que ejercitarla a propósito: con una base que no ve
    // la ocupación en la primera lectura, la revisión da por libre un horario
    // que ya está tomado y el choque pasa donde tiene que pasar, al escribir.
    expect((await confirmar()).resultado).toBe('ok');

    const salida = await confirmarTurno(
      sinVerLaOcupacionUnaVez(),
      contexto({ clienteId: ids.conocido, conversacionId: ids.conversacionConocido }),
      espejoFalso().puertos,
      calendarioQueDice('libre').verificar,
    );

    expect(salida.resultado).toBe('SLOT_OCUPADO');
    // Lo que importa: la transacción se deshizo entera. Un turno y un bloque,
    // los de la primera.
    expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(1);
    expect(await prisma.bloqueOcupado.count({ where: { barberiaId: ids.barberia } })).toBe(1);
    expect(await propuestaGuardada(ids.conversacionConocido)).toBeNull();
  });

  prueba('y la carrera perdida trae alternativas, sin el horario que se perdió', async () => {
    await confirmar();

    const salida = await confirmarTurno(
      sinVerLaOcupacionUnaVez(),
      contexto({ clienteId: ids.conocido, conversacionId: ids.conversacionConocido }),
      espejoFalso().puertos,
      calendarioQueDice('libre').verificar,
    );

    if (salida.resultado !== 'SLOT_OCUPADO') throw new Error('se esperaba SLOT_OCUPADO');
    const horas = salida.horarios.map((horario) => horario.hora);
    expect(horas.length).toBeGreaterThan(0);
    expect(horas).not.toContain('14:00');
  });

  prueba('confirmar dos veces la misma propuesta no crea dos turnos', async () => {
    // Puede pasar con un botón tocado dos veces. La segunda encuentra el
    // horario tomado por la primera.
    expect((await confirmar()).resultado).toBe('ok');
    expect((await confirmar()).resultado).toBe('SLOT_OCUPADO');

    expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(1);
  });
});

describe('el horario dejó de ser válido entre el resumen y el sí', () => {
  prueba('el barbero borró ese renglón de su grilla', async () => {
    const horario = await prisma.horarioServicio.findFirstOrThrow({
      where: { servicioId: ids.corte, diaSemana: 2, hora: '14:00' },
    });
    await prisma.horarioServicio.delete({ where: { id: horario.id } });

    try {
      const salida = await confirmar();

      expect(salida.resultado).toBe('SLOT_NO_VALIDO');
      if (salida.resultado !== 'SLOT_NO_VALIDO') return;
      expect(salida.porque).toBe('fuera_de_la_grilla');
      expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(0);
    } finally {
      await prisma.horarioServicio.create({
        data: { servicioId: ids.corte, diaSemana: 2, hora: '14:00' },
      });
    }
  });

  prueba('pasó tanto tiempo que ya no respeta la anticipación mínima', async () => {
    // La propuesta vale 6 horas y el turno es a las 14:00: confirmando a las
    // 13:30 falta media hora y la anticipación configurada es de una.
    const salida = await confirmar({ ahora: enFunes(MARTES, '13:30') });

    if (salida.resultado !== 'SLOT_NO_VALIDO') throw new Error('se esperaba SLOT_NO_VALIDO');
    expect(salida.porque).toBe('fuera_de_la_ventana');
  });

  prueba('el servicio se desactivó', async () => {
    await prisma.servicio.update({ where: { id: ids.corte }, data: { activo: false } });

    try {
      expect((await confirmar()).resultado).toBe('SERVICIO_INEXISTENTE');
    } finally {
      await prisma.servicio.update({ where: { id: ids.corte }, data: { activo: true } });
    }
  });

  prueba('una propuesta con un servicio de otra barbería no se puede confirmar', async () => {
    // El `where` lleva la barbería: una propuesta arrastrada no alcanza para
    // escribir en la agenda de otro inquilino.
    const salida = await confirmar({ propuesta: propuestaDe({ servicioId: ids.deLaOtra }) });

    expect(salida.resultado).toBe('SERVICIO_INEXISTENTE');
    expect(await prisma.turno.count({ where: { barberiaId: ids.otra } })).toBe(0);
  });
});

describe('el espejo del calendario (C17, D10)', () => {
  prueba('una confirmación ok encola el job con el id del turno que devolvió', async () => {
    const espejo = espejoFalso();

    const salida = await confirmar({}, espejo.puertos);

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(espejo.encolados).toEqual([salida.turno.id]);
  });

  prueba('lo que no se agendó no se encola', async () => {
    const espejo = espejoFalso();

    const salida = await confirmar(
      { propuesta: propuestaDe({ expiraEn: new Date(AHORA.getTime() - 1000) }) },
      espejo.puertos,
    );

    expect(salida.resultado).toBe('PROPUESTA_VENCIDA');
    expect(espejo.encolados).toEqual([]);
  });

  prueba('si el encolado falla, el turno sigue agendado y confirmado (D10)', async () => {
    // El turno **ya está en la base**: contestarle "no se pudo" a un cliente que
    // tiene el turno agendado es el peor de los dos errores, porque vuelve a
    // sacar otro. Es el mismo criterio de D10 aplicado a Redis en vez de a
    // Google.
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const espejo = espejoFalso(async () => {
      throw new Error('Redis no contesta');
    });

    const salida = await confirmar({}, espejo.puertos);

    expect(salida.resultado).toBe('ok');
    expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(1);
    expect(registro).toHaveBeenCalledTimes(1);
    expect(String(registro.mock.calls[0]?.[0])).toContain('[calendario]');
    registro.mockRestore();
  });
});

describe('la verificación previa contra el calendario (RF-6.2, RF-6.3, C21)', () => {
  prueba('se consulta con el horario de la propuesta y los bloques del servicio', async () => {
    const calendario = calendarioQueDice('libre');

    const salida = await confirmar({}, espejoFalso().puertos, calendario.verificar);

    expect(salida.resultado).toBe('ok');
    expect(calendario.llamadas).toEqual([
      {
        barberiaId: ids.barberia,
        inicio: enFunes(MARTES, '14:00'),
        bloques: 1,
        bloqueMinutos: 40,
      },
    ]);
  });

  prueba('un servicio de dos bloques se consulta por sus dos bloques', async () => {
    const calendario = calendarioQueDice('libre');

    await confirmar(
      { propuesta: propuestaDe({ servicioId: ids.tintura }) },
      espejoFalso().puertos,
      calendario.verificar,
    );

    expect(calendario.llamadas[0]?.bloques).toBe(2);
  });

  prueba('si el calendario dice que está ocupado, no se agenda nada', async () => {
    const espejo = espejoFalso();

    const salida = await confirmar({}, espejo.puertos, calendarioQueDice('ocupado').verificar);

    // El mismo resultado que cuando se lo ganaron en la base: el cliente lee el
    // texto de horario ocupado que ya existe, no uno nuevo que hable de Google.
    expect(salida.resultado).toBe('SLOT_OCUPADO');
    expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(0);
    expect(espejo.encolados).toEqual([]);
    expect(await propuestaGuardada()).toBeNull();
  });

  prueba('las alternativas no incluyen el horario que se acaba de negar', async () => {
    // Sin los bloques escritos, la grilla sigue creyendo que las 14:00 están
    // libres y la primera alternativa sería el mismo horario que se negó.
    const salida = await confirmar(
      {},
      espejoFalso().puertos,
      calendarioQueDice('ocupado', { anotandoLosBloques: true }).verificar,
    );

    if (salida.resultado !== 'SLOT_OCUPADO') throw new Error('se esperaba SLOT_OCUPADO');
    expect(salida.horarios.length).toBeGreaterThan(0);
    expect(salida.horarios.map((horario) => horario.hora)).not.toContain('14:00');
  });

  prueba('no se pudo verificar: el turno se confirma igual', async () => {
    const salida = await confirmar(
      {},
      espejoFalso().puertos,
      calendarioQueDice('no-se-pudo').verificar,
    );

    expect(salida.resultado).toBe('ok');
    expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(1);
  });

  prueba('si la verificación tira, el turno se confirma igual y queda el renglón', async () => {
    // Es RF-6.3 hasta el final: negarle el turno a un cliente porque Google no
    // contesta —o porque un bug nuestro en el camino de la verificación tira—
    // es el peor de los dos errores.
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});

    const salida = await confirmar(
      {},
      espejoFalso().puertos,
      calendarioQueDice('libre', { tirando: true }).verificar,
    );

    expect(salida.resultado).toBe('ok');
    expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(1);
    expect(registro).toHaveBeenCalledTimes(1);
    expect(String(registro.mock.calls[0]?.[0])).toContain('[calendario]');

    registro.mockRestore();
  });

  prueba('lo que no pasa la revalidación local no paga la llamada a Google', async () => {
    const calendario = calendarioQueDice('libre');

    const salida = await confirmar(
      { propuesta: propuestaDe({ expiraEn: new Date(AHORA.getTime() - 1000) }) },
      espejoFalso().puertos,
      calendario.verificar,
    );

    expect(salida.resultado).toBe('PROPUESTA_VENCIDA');
    expect(calendario.llamadas).toEqual([]);
  });

  prueba('un horario ya ocupado en la base tampoco la paga', async () => {
    await prisma.bloqueOcupado.create({
      data: { barberiaId: ids.barberia, inicio: enFunes(MARTES, '14:00') },
    });
    const calendario = calendarioQueDice('libre');

    const salida = await confirmar({}, espejoFalso().puertos, calendario.verificar);

    expect(salida.resultado).toBe('SLOT_OCUPADO');
    expect(calendario.llamadas).toEqual([]);
  });
});
