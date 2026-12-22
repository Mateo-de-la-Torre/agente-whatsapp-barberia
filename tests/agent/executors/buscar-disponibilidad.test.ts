import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buscarDisponibilidad,
  MAX_HORARIOS_OFRECIDOS,
  type ArgumentosBuscarDisponibilidad,
} from '../../../src/agent/executors/buscar-disponibilidad';

/**
 * El ejecutor que conecta el dominio con la base (T36).
 *
 * El algoritmo ya está probado en `tests/domain/availability.test.ts` con datos
 * en la mano. Lo que se prueba acá es lo que un doble no puede mostrar: que la
 * grilla que se le pasa al dominio es la que el barbero declaró en
 * `HorarioServicio`, que los bloques consultados cubren lo que el descarte
 * necesita, que los parámetros salen de `Barberia` y no de una constante, y que
 * un servicio de otro inquilino no se puede consultar ni con el id exacto.
 *
 * El reloj viaja por parámetro, así que las fechas de acá son fijas:
 * **martes 2026-10-20, 08:00 en Funes.** La ventana de 14 días llega entonces
 * hasta el martes 2026-11-03 a las 08:00 locales, y los días con horarios
 * declarados que entran son los martes 20 y 27 y los sábados 24 y 31.
 */

const prisma = new PrismaClient();
let hayBase = false;

const PREFIJO = 'test-disponib-';
const marca = `${PREFIJO}${Date.now()}`;

const AHORA = new Date('2026-10-20T11:00:00.000Z'); // martes 08:00 en Funes
const MARTES = '2026-10-20';
const SABADO = '2026-10-24';
const DOMINGO = '2026-10-25';
const ULTIMO_DIA = '2026-11-03';

/** La grilla real del piloto para el corte, de `docs/datos-barberia.md`. */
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
const SABADO_CORTE = [
  '09:20',
  '10:00',
  '10:40',
  '11:20',
  '12:00',
  '12:40',
  '13:20',
  '14:00',
  '14:40',
];

/**
 * La grilla entera del sábado 24: nueve bloques, y ninguno libre.
 *
 * Acá arriba y no adentro de un `describe` porque la usan dos: el día pedido
 * sin lugar (RF-4.3) y la hora pedida que es de otro día (RF-3.1, A14).
 */
const SABADO_ENTERO = [
  '2026-10-24T12:20:00.000Z',
  '2026-10-24T13:00:00.000Z',
  '2026-10-24T13:40:00.000Z',
  '2026-10-24T14:20:00.000Z',
  '2026-10-24T15:00:00.000Z',
  '2026-10-24T15:40:00.000Z',
  '2026-10-24T16:20:00.000Z',
  '2026-10-24T17:00:00.000Z',
  '2026-10-24T17:40:00.000Z',
];

const ids = {
  barberia: '',
  cliente: '',
  conversacion: '',
  corte: '',
  tintura: '',
  sinHorarios: '',
  apagado: '',
  unSoloHorario: '',
  soloSabado: '',
  alBorde: '',
  otra: '',
  deLaOtra: '',
};

async function borrarBarberias(barberias: string[]) {
  if (barberias.length === 0) return;
  await prisma.bloqueOcupado.deleteMany({ where: { barberiaId: { in: barberias } } });
  await prisma.conversacion.deleteMany({ where: { barberiaId: { in: barberias } } });
  await prisma.cliente.deleteMany({ where: { barberiaId: { in: barberias } } });
  // Los horarios se van con el servicio por el `onDelete: Cascade` del schema.
  await prisma.servicio.deleteMany({ where: { barberiaId: { in: barberias } } });
  await prisma.barberia.deleteMany({ where: { id: { in: barberias } } });
}

async function crearServicio(args: {
  barberiaId: string;
  nombre: string;
  bloques: number;
  horarios: { diaSemana: number; hora: string }[];
}): Promise<string> {
  const servicio = await prisma.servicio.create({
    data: {
      barberiaId: args.barberiaId,
      nombre: args.nombre,
      nombreCorto: args.nombre.slice(0, 24),
      categoria: 'Cortes de pelo',
      precio: 17000,
      duracionMin: args.bloques * 40,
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

  ids.barberia = (
    await prisma.barberia.create({
      data: {
        nombre: 'La del test',
        telefono: `${marca}-negocio`,
        whatsappPhoneNumberId: `${marca}-negocio`,
        telefonoAdmin: '543415559401',
        direccion: 'San Martín 1234, Funes',
      },
    })
  ).id;

  ids.cliente = (
    await prisma.cliente.create({
      data: { barberiaId: ids.barberia, telefono: '543415550401' },
    })
  ).id;

  ids.conversacion = (
    await prisma.conversacion.create({
      data: { barberiaId: ids.barberia, clienteId: ids.cliente },
    })
  ).id;

  ids.corte = await crearServicio({
    barberiaId: ids.barberia,
    nombre: 'Corte de pelo',
    bloques: 1,
    horarios: [...conHorarios([2], MARTES_CORTE), ...conHorarios([6], SABADO_CORTE)],
  });

  // Dos bloques, para el descarte hacia atrás de RF-2.7.
  ids.tintura = await crearServicio({
    barberiaId: ids.barberia,
    nombre: 'Global',
    bloques: 2,
    horarios: conHorarios([2], MARTES_CORTE),
  });

  ids.sinHorarios = await crearServicio({
    barberiaId: ids.barberia,
    nombre: 'El que nadie configuró',
    bloques: 1,
    horarios: [],
  });

  ids.unSoloHorario = await crearServicio({
    barberiaId: ids.barberia,
    nombre: 'El de un solo turno',
    bloques: 1,
    horarios: conHorarios([2], ['09:20']),
  });

  ids.soloSabado = await crearServicio({
    barberiaId: ids.barberia,
    nombre: 'El de los sabados',
    bloques: 1,
    horarios: conHorarios([6], ['09:20']),
  });

  // Dos bloques y un horario a las 08:00: su inicio cae exactamente en el final
  // de la ventana (son las 08:00 de hoy mas 14 dias) y su segundo bloque queda
  // mas alla. Es el caso que justifica el margen de `rangoDeOcupacion`.
  ids.alBorde = await crearServicio({
    barberiaId: ids.barberia,
    nombre: 'El del borde',
    bloques: 2,
    horarios: conHorarios([2], ['08:00']),
  });

  ids.apagado = await crearServicio({
    barberiaId: ids.barberia,
    nombre: 'El que ya no se hace',
    bloques: 1,
    horarios: conHorarios([2], MARTES_CORTE),
  });
  await prisma.servicio.update({ where: { id: ids.apagado }, data: { activo: false } });

  ids.otra = (
    await prisma.barberia.create({
      data: {
        nombre: 'La otra',
        telefono: `${marca}-otra`,
        whatsappPhoneNumberId: `${marca}-otra`,
        telefonoAdmin: '543415559402',
        direccion: 'Otra calle 1',
      },
    })
  ).id;

  ids.deLaOtra = await crearServicio({
    barberiaId: ids.otra,
    nombre: 'Corte de la otra',
    bloques: 1,
    horarios: conHorarios([2], MARTES_CORTE),
  });
}, 30000);

afterAll(async () => {
  if (hayBase) await borrarBarberias([ids.barberia, ids.otra]);
  await prisma.$disconnect();
});

function prueba(nombre: string, fn: () => Promise<void>) {
  it(nombre, async (ctx) => {
    if (!hayBase) ctx.skip('falta Postgres: levantalo con `docker compose up -d`');
    await fn();
  });
}

function contexto(barberiaId = ids.barberia, ahora = AHORA, esElPedidoDelCliente = true) {
  return { barberiaId, conversacionId: ids.conversacion, ahora, esElPedidoDelCliente };
}

async function buscar(argumentos: ArgumentosBuscarDisponibilidad, barberiaId = ids.barberia) {
  return buscarDisponibilidad(prisma, contexto(barberiaId), argumentos);
}

/**
 * La misma búsqueda, pero juntando alternativas para otro mensaje (A14).
 *
 * Es como la llaman `preparar_turno` y `confirmar_turno` por `alternativasA`:
 * el resultado no es la respuesta a un pedido del cliente sino la lista que
 * otro mensaje va a ofrecer.
 */
async function buscarComoAlternativa(argumentos: ArgumentosBuscarDisponibilidad) {
  return buscarDisponibilidad(prisma, contexto(ids.barberia, AHORA, false), argumentos);
}

/** Lo mismo, pero con el reloj corrido: la franja de hoy que ya pasó (T52g). */
async function buscarA(ahora: Date, argumentos: ArgumentosBuscarDisponibilidad) {
  return buscarDisponibilidad(prisma, contexto(ids.barberia, ahora), argumentos);
}

/** Las horas locales de lo que se ofreció, que es lo que el cliente va a leer. */
async function horasDe(argumentos: ArgumentosBuscarDisponibilidad): Promise<string[]> {
  const salida = await buscar(argumentos);
  if (salida.resultado !== 'ok') throw new Error(`se esperaba ok y llegó ${salida.resultado}`);

  return salida.horarios.map((horario) => horario.hora);
}

async function ocupar(inicios: string[]) {
  await prisma.bloqueOcupado.createMany({
    data: inicios.map((inicio) => ({ barberiaId: ids.barberia, inicio: new Date(inicio) })),
  });
}

async function liberarTodo() {
  await prisma.bloqueOcupado.deleteMany({ where: { barberiaId: ids.barberia } });
}

describe('el pedido sin ninguna preferencia (RF-2.16)', () => {
  prueba('reparte el día más próximo con lugar, que puede ser hoy', async () => {
    // Hoy es martes y el martes se atiende, así que el día más próximo es hoy.
    // Repartidos y no los tres primeros de la mañana: eso es D18.
    expect(await horasDe({ servicio_id: ids.corte })).toEqual(['09:20', '14:00', '19:20']);
  });

  prueba('nunca más de lo que entra en un mensaje', async () => {
    const salida = await buscar({ servicio_id: ids.corte });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.horarios.length).toBeLessThanOrEqual(MAX_HORARIOS_OFRECIDOS);
  });

  prueba('siempre en orden cronológico, que es como se leen', async () => {
    const salida = await buscar({ servicio_id: ids.corte });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    const instantes = salida.horarios.map((horario) => horario.inicio.getTime());
    expect([...instantes].sort((a, b) => a - b)).toEqual(instantes);
  });

  prueba('cada horario trae el instante UTC y la hora local, que no son lo mismo', async () => {
    // El `inicio` es lo que viaja a `preparar_turno`; la hora local es lo que el
    // cliente lee. Funes está en UTC-3, así que confundirlos son tres horas.
    const salida = await buscar({ servicio_id: ids.corte });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.horarios[0]).toEqual({
      inicio: new Date('2026-10-20T12:20:00.000Z'),
      fecha: MARTES,
      hora: '09:20',
    });
  });

  prueba('dice de qué servicio habla, con su precio y su duración', async () => {
    // **Esto cambió en R11 de la 007, y la decisión de antes era la contraria:**
    // hasta acá viajaba solo el nombre, porque era lo único que el mensaje dice
    // ("para Corte de pelo tengo…") y repetir el precio parecía una segunda
    // fuente. No lo es —sale de la misma fila de `Servicio`—, y lo que lo
    // volvió necesario es que los hechos lo necesitan: RF-4.2 pide que el
    // servicio viaje entero, y con el nombre pelado no había dónde ponerlo. El
    // plan de la 007 lo autoriza explícitamente —los ejecutores se tocan "salvo
    // para **entregar** más hechos"— y es lo único que cambia: ni lo que este
    // ejecutor decide ni lo que el mensaje escribe.
    const salida = await buscar({ servicio_id: ids.corte });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.servicio).toEqual({
      id: ids.corte,
      nombre: 'Corte de pelo',
      precio: 17000,
      duracionMin: 40,
    });
  });
});

describe('la franja que quedó vacía (T52g)', () => {
  /** Sábado 24, 13:00 en Funes: la mañana de hoy ya pasó. */
  const SABADO_A_LA_TARDE = new Date('2026-10-24T16:00:00.000Z');

  prueba('la marca cuando la franja pedida ya pasó, y ofrece igual', async () => {
    // El caso medido el 2026-11-17 a las 13:47: el cliente pidió *“mostrame a
    // la mañana”* y recibió tres horarios de la tarde **sin una palabra** de
    // que eran de otra parte del día. Los horarios estaban bien; lo que
    // faltaba era decirlo.
    const salida = await buscarA(SABADO_A_LA_TARDE, {
      servicio_id: ids.corte,
      fecha_preferida: SABADO,
      franja: 'mañana',
    });

    expect(salida.resultado).toBe('ok');
    if (salida.resultado !== 'ok') return;
    expect(salida.franjaVacia).toEqual({ franja: 'mañana', fecha: SABADO });
    // Y lo que se ofrece **no cambia**: la marca es una lectura, no un filtro.
    // La lista va entera y a mano, porque el criterio de falla de esta tarea es
    // justamente que la oferta se mueva. Las 10:00 son del martes siguiente: la
    // búsqueda se derrama cuando el día pedido no alcanza, y ese horario **sí**
    // es de la mañana pero no del sábado que el cliente preguntó.
    expect(salida.horarios.map((horario) => horario.hora)).toEqual(['14:00', '14:40', '10:00']);
  });

  prueba('la marca cuando esa franja no existe ese día', async () => {
    // El servicio de un solo turno a las 09:20: para `tramoDeLaFranja` ese
    // único horario cae del lado de la tarde, así que la **mañana** de ese día
    // no existe. Pedirla no es un
    // error —ya estaba probado que no rechaza el pedido— pero el cliente
    // tampoco se enteraba de que lo que le llega es de otra parte del día.
    const salida = await buscar({ servicio_id: ids.unSoloHorario, franja: 'mañana' });

    expect(salida.resultado).toBe('ok');
    if (salida.resultado !== 'ok') return;
    expect(salida.franjaVacia).toEqual({ franja: 'mañana', fecha: null });
    expect(salida.horarios[0]?.hora).toBe('09:20');
  });

  prueba('no la marca cuando la franja pedida sí tenía lugar', async () => {
    const salida = await buscar({
      servicio_id: ids.corte,
      fecha_preferida: SABADO,
      franja: 'mañana',
    });

    expect(salida.resultado).toBe('ok');
    if (salida.resultado !== 'ok') return;
    expect(salida.franjaVacia).toBeNull();
  });

  prueba('un horario justo en el borde del tramo cuenta como de la franja', async () => {
    // La mañana del sábado va de 09:20 a 11:20. Con los tres primeros tomados,
    // lo único que queda de la mañana es **el último**, que es el borde exacto
    // del tramo: ahí la franja **no** está vacía. Con los extremos excluidos,
    // el cliente leería que no le queda nada a la mañana mientras se le
    // ofrecen las 11:20.
    await ocupar([
      '2026-10-24T12:20:00.000Z',
      '2026-10-24T13:00:00.000Z',
      '2026-10-24T13:40:00.000Z',
    ]);

    try {
      const salida = await buscar({
        servicio_id: ids.corte,
        fecha_preferida: SABADO,
        franja: 'mañana',
      });

      expect(salida.resultado).toBe('ok');
      if (salida.resultado !== 'ok') return;
      expect(salida.horarios.map((horario) => horario.hora)).toContain('11:20');
      expect(salida.franjaVacia).toBeNull();
    } finally {
      await liberarTodo();
    }
  });

  prueba('no la marca cuando el cliente pidió una hora y no una franja', async () => {
    // Sin franja no hay franja vacía que avisar, por más lejos que caiga lo
    // que se ofrece de lo que pidió: eso ya lo cubre el borde del día de T52b.
    const salida = await buscarA(SABADO_A_LA_TARDE, {
      servicio_id: ids.corte,
      fecha_preferida: SABADO,
      hora_preferida: '09:20',
    });

    expect(salida.resultado).toBe('ok');
    if (salida.resultado !== 'ok') return;
    expect(salida.franjaVacia).toBeNull();
  });

  prueba('tampoco cuando la hora concreta le gana a la franja', async () => {
    // Si mandó las dos, la franja no se usó para buscar: avisar que “quedó
    // vacía” sería hablar de algo que no se miró.
    const salida = await buscar({
      servicio_id: ids.corte,
      fecha_preferida: SABADO,
      franja: 'mañana',
      hora_preferida: '14:00',
    });

    expect(salida.resultado).toBe('ok');
    if (salida.resultado !== 'ok') return;
    expect(salida.franjaVacia).toBeNull();
  });

  prueba('una franja que no existe en el contrato no marca nada', async () => {
    // “noche” se ignora (principio 3), así que el pedido queda como si no
    // hubiera traído franja y no hay nada que avisar.
    const salida = await buscar({
      servicio_id: ids.corte,
      fecha_preferida: SABADO,
      franja: 'noche',
    });

    expect(salida.resultado).toBe('ok');
    if (salida.resultado !== 'ok') return;
    expect(salida.franjaVacia).toBeNull();
  });
});

describe('la franja, que es lo que esta tarea vino a cerrar', () => {
  prueba('"el sábado a la tarde" cae en la tarde del sábado, que cierra 14:40', async () => {
    // El *hecho cuando* de T36. El sábado no tiene pausa, así que el límite es
    // el medio del día declarado: las 12:00. Y la tarde de ese día termina a las
    // 14:40, no a las 19:20 como de martes a viernes.
    expect(
      await horasDe({ servicio_id: ids.corte, fecha_preferida: SABADO, franja: 'tarde' }),
    ).toEqual(['12:40', '13:20', '14:00']);
  });

  prueba('"el sábado a la mañana" cae en la mañana', async () => {
    expect(
      await horasDe({ servicio_id: ids.corte, fecha_preferida: SABADO, franja: 'mañana' }),
    ).toEqual(['09:20', '10:00', '10:40']);
  });

  prueba('la tarde del martes llega hasta la nochecita, porque ese día cierra 19:20', async () => {
    // El mismo servicio y la misma franja dan horarios distintos según el día,
    // porque el límite sale de los horarios de **ese** día y no de una constante.
    expect(
      await horasDe({ servicio_id: ids.corte, fecha_preferida: MARTES, franja: 'tarde' }),
    ).toEqual(['16:00', '16:40', '17:20']);
  });

  prueba('la franja acerca y no reparte (RF-2.16)', async () => {
    // Sin preferencia el martes devuelve 09:20, 14:00 y 19:20 —repartido—; con
    // franja devuelve tres seguidos de esa parte del día. Son los dos modos.
    const conFranja = await horasDe({
      servicio_id: ids.corte,
      fecha_preferida: MARTES,
      franja: 'tarde',
    });

    expect(conFranja).not.toContain('09:20');
    expect(conFranja).not.toContain('19:20');
  });

  prueba('la franja sin día también sirve', async () => {
    // "a la tarde" sin decir qué día: el límite se deduce de todos los horarios
    // declarados del servicio, y el día lo elige la cercanía.
    const salida = await buscar({ servicio_id: ids.corte, franja: 'tarde' });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    for (const horario of salida.horarios) {
      expect(horario.hora >= '12:00', horario.hora).toBe(true);
    }
  });

  prueba('una hora concreta le gana a la franja', async () => {
    // Si dijo las dos cosas, la hora es más específica. Pasa cuando el modelo
    // manda "a la tarde, tipo 5" como franja y hora a la vez.
    //
    // **Desde A14 la respuesta es la hora sola** y no las tres de alrededor
    // —`['13:20', '14:00', '14:40']` hasta el 2026-12-22—: las 14:00 del
    // sábado están libres, así que se las ofrece y listo (RF-3.1). Lo que este
    // test fija sigue siendo lo mismo y se ve mejor: si hubiera ganado la
    // franja, lo que volvería es la mañana.
    expect(
      await horasDe({
        servicio_id: ids.corte,
        fecha_preferida: SABADO,
        franja: 'mañana',
        hora_preferida: '14:00',
      }),
    ).toEqual(['14:00']);
  });

  prueba('una franja que ese día no tiene nada no rechaza el pedido', async () => {
    // El servicio de un solo turno a las 09:20: para `tramoDeLaFranja` ese
    // único horario cae del lado de la tarde, así que la **mañana** de ese día
    // no existe. Pedirla no es un error,
    // es un pedido que no se puede acotar. Se le ofrece lo que hay.
    const salida = await buscar({ servicio_id: ids.unSoloHorario, franja: 'tarde' });

    expect(salida.resultado).toBe('ok');
    if (salida.resultado !== 'ok') return;
    expect(salida.horarios[0]?.hora).toBe('09:20');
  });

  prueba('"manana" sin eñe se entiende igual', async () => {
    // Por el enum de `tools.ts` no entra, pero por los atajos de T45 sí.
    expect(
      await horasDe({ servicio_id: ids.corte, fecha_preferida: SABADO, franja: 'manana' }),
    ).toEqual(['09:20', '10:00', '10:40']);
  });

  prueba('una franja que no existe se ignora, no se adivina', async () => {
    // "noche" no es ninguna de las dos del contrato. Mapearla a `tarde` sería
    // decidir por el cliente algo que no dijo (principio 3): se la ignora y el
    // pedido queda como si no hubiera traído franja.
    expect(
      await horasDe({ servicio_id: ids.corte, fecha_preferida: MARTES, franja: 'noche' }),
    ).toEqual(await horasDe({ servicio_id: ids.corte, fecha_preferida: MARTES }));
  });
});

describe('la hora pedida (RF-2.11, RF-2.12)', () => {
  prueba('una hora que no cae en la grilla da el bloque más cercano', async () => {
    // 15:00 no existe en la grilla de 40 minutos; 15:20 sí.
    const horas = await horasDe({
      servicio_id: ids.corte,
      fecha_preferida: MARTES,
      hora_preferida: '15:00',
    });

    expect(horas).toContain('15:20');
  });

  prueba('el día pedido pesa más que la hora', async () => {
    // Si pidió el sábado y el sábado hay lugar, no se le ofrece el martes aunque
    // la hora caiga mejor: el sábado cierra 14:40 y pidió las 19:00.
    const salida = await buscar({
      servicio_id: ids.corte,
      fecha_preferida: SABADO,
      hora_preferida: '19:00',
    });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    for (const horario of salida.horarios) {
      expect(horario.fecha).toBe(SABADO);
    }
  });
});

/**
 * RF-3.1: la hora puntual que está libre se ofrece sola (A14).
 *
 * **Lo medido, `22:05:52` del anexo.** El cliente escribió *"algo a las 4"*, el
 * modelo lo leyó bien —`hora_preferida: "16:00"`, que es uno de los tres
 * aciertos que D1 protege y nadie toca— y lo que volvió fue la grilla del día,
 * donde el cliente tuvo que elegir de nuevo la hora que acababa de pedir. Lo
 * que faltaba no era entender: era **contestar**.
 *
 * **La decisión es del ejecutor y no del texto**, por lo mismo que
 * `sinNadaMasTarde` y `franjaVacia`: el dato de la agenda lo da el dominio y
 * cuándo corresponde usarlo es política. Y acá hace falta algo que ningún
 * lector de la salida tiene a mano: **qué día pidió**. Sin eso, la hora suelta
 * coincide con la de cualquier otro día y el mensaje le diría *"sí, tengo las
 * 14:00"* a quien preguntó por un sábado que está tapado.
 */
describe('la hora pedida que está libre se ofrece sola (RF-3.1, A14)', () => {
  prueba('el caso medido: pide las 16:00 del martes y vuelve esa, sin grilla', async () => {
    const salida = await buscar({
      servicio_id: ids.corte,
      fecha_preferida: MARTES,
      hora_preferida: '16:00',
    });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.horarios.map((horario) => horario.hora)).toEqual(['16:00']);
    expect(salida.pedidaLibre?.hora).toBe('16:00');
    expect(salida.pedidaLibre?.fecha).toBe(MARTES);
  });

  prueba('y lo guardado es eso mismo: lo ofrecido es lo que el cliente vio (RF-2.4)', async () => {
    // Guardar la grilla que no se mostró rompe los atajos de T45 por el lado
    // más silencioso: los horarios salen en orden cronológico, así que "la
    // primera" de las tres **no** es la que pidió, y el cliente terminaría con
    // un turno a una hora que nunca leyó.
    await prisma.conversacion.update({
      where: { id: ids.conversacion },
      data: { horariosOfrecidos: [] },
    });

    const salida = await buscar({
      servicio_id: ids.corte,
      fecha_preferida: MARTES,
      hora_preferida: '16:00',
    });
    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');

    const conversacion = await prisma.conversacion.findUnique({
      where: { id: ids.conversacion },
      select: { horariosOfrecidos: true },
    });
    expect(conversacion?.horariosOfrecidos).toEqual([salida.horarios[0]?.inicio.toISOString()]);
  });

  prueba('si esa hora está tomada, sigue valiendo la grilla (RF-3.2)', async () => {
    await ocupar(['2026-10-20T19:00:00.000Z']); // martes 16:00 local

    try {
      const salida = await buscar({
        servicio_id: ids.corte,
        fecha_preferida: MARTES,
        hora_preferida: '16:00',
      });

      if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
      expect(salida.pedidaLibre).toBeNull();
      expect(salida.horarios).toHaveLength(MAX_HORARIOS_OFRECIDOS);
      expect(salida.horarios.map((horario) => horario.hora)).not.toContain('16:00');
    } finally {
      await liberarTodo();
    }
  });

  prueba('una hora que no existe en la grilla tampoco es la suya (T52d intacto)', async () => {
    // Las 15:00 no son un inicio de turno, así que no hay ninguna hora pedida
    // que ofrecer: lo que corresponde es la de al lado, que es lo que ya hacía
    // T52d y lo que RF-3.2 deja en pie.
    const salida = await buscar({
      servicio_id: ids.corte,
      fecha_preferida: MARTES,
      hora_preferida: '15:00',
    });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.pedidaLibre).toBeNull();
    expect(salida.horarios.map((horario) => horario.hora)).toContain('15:20');
  });

  prueba('la misma hora, pero de otro día, no es la que pidió', async () => {
    // **El caso que obliga a decidirlo en el ejecutor.** Con el sábado entero
    // tomado, lo que se le ofrece es de otros días, y entre esos hay un 14:00
    // —que el sábado también existe—. Darlo por suyo sería contestarle "sí,
    // tengo las 14:00" justo el día que no hay ni una.
    await ocupar(SABADO_ENTERO);

    try {
      const salida = await buscar({
        servicio_id: ids.corte,
        fecha_preferida: SABADO,
        hora_preferida: '14:00',
      });

      if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
      expect(salida.horarios.map((horario) => horario.hora)).toContain('14:00');
      expect(salida.horarios.some((horario) => horario.fecha === SABADO)).toBe(false);
      expect(salida.pedidaLibre).toBeNull();
    } finally {
      await liberarTodo();
    }
  });

  prueba('sin hora pedida no se achica nada', async () => {
    const salida = await buscar({ servicio_id: ids.corte, fecha_preferida: MARTES });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.pedidaLibre).toBeNull();
    expect(salida.horarios).toHaveLength(MAX_HORARIOS_OFRECIDOS);
  });

  prueba('una franja no es una hora puntual, aunque lo que ofrezca esté libre', async () => {
    // "A la tarde" se traduce a una hora para **buscar**, no para contestar: el
    // que pidió una parte del día no pidió una hora, y achicarle la oferta a
    // una sola sería elegir por él (principio 3).
    const salida = await buscar({
      servicio_id: ids.corte,
      fecha_preferida: MARTES,
      franja: 'tarde',
    });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.pedidaLibre).toBeNull();
    expect(salida.horarios.map((horario) => horario.hora)).toEqual(['16:00', '16:40', '17:20']);
  });

  prueba('con la pedida libre no se le avisa que no queda nada más tarde', async () => {
    // El sábado cierra 14:40 y pidió exactamente las 14:40. El borde del día
    // (T52b) es para el que empuja contra el final y se queda sin saberlo, y
    // este no empuja contra nada: le estamos dando la hora que pidió. Los dos
    // avisos juntos son el formulario que RNF-4 viene sacando desde T52b.
    const salida = await buscar({
      servicio_id: ids.corte,
      fecha_preferida: SABADO,
      hora_preferida: '14:40',
    });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.pedidaLibre?.hora).toBe('14:40');
    expect(salida.sinNadaMasTarde).toBe(false);
  });

  prueba('buscando alternativas para otro mensaje, la grilla no se achica', async () => {
    // **El candado del cableado.** `preparar_turno` y `confirmar_turno` llaman
    // a este mismo ejecutor por `alternativasA` para juntar lo que otro mensaje
    // va a listar. Una propuesta vencida que vuelve con un solo horario le saca
    // opciones justo al que se quedó sin la suya.
    const salida = await buscarComoAlternativa({
      servicio_id: ids.corte,
      fecha_preferida: MARTES,
      hora_preferida: '16:00',
    });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.pedidaLibre).toBeNull();
    expect(salida.horarios).toHaveLength(MAX_HORARIOS_OFRECIDOS);
  });
});

describe('la ocupación sale de BloqueOcupado (RF-2.7, RF-2.9)', () => {
  prueba('un horario tomado no se ofrece', async () => {
    await ocupar(['2026-10-20T13:00:00.000Z']); // martes 10:00 local

    try {
      const horas = await horasDe({
        servicio_id: ids.corte,
        fecha_preferida: MARTES,
        hora_preferida: '10:00',
      });

      expect(horas).not.toContain('10:00');
    } finally {
      await liberarTodo();
    }
  });

  prueba('un corte a las 10:00 saca las 09:20 de una tintura de dos bloques', async () => {
    // La prueba de RF-2.7, que es la que justifica el margen de
    // `rangoDeOcupacion`: la tintura necesita 09:20 **y** 10:00.
    await ocupar(['2026-10-20T13:00:00.000Z']); // martes 10:00 local

    try {
      const horas = await horasDe({
        servicio_id: ids.tintura,
        fecha_preferida: MARTES,
        hora_preferida: '09:30',
      });

      expect(horas).not.toContain('09:20');
      expect(horas).not.toContain('10:00');
      expect(horas[0]).toBe('10:40');
    } finally {
      await liberarTodo();
    }
  });

  prueba('el bloque de otra barbería no ocupa nada acá', async () => {
    // La consulta de bloques se acota por `barberiaId`: sin eso, el turno de un
    // inquilino taparía el horario de otro.
    await prisma.bloqueOcupado.create({
      data: { barberiaId: ids.otra, inicio: new Date('2026-10-20T12:20:00.000Z') },
    });

    try {
      const horas = await horasDe({
        servicio_id: ids.corte,
        fecha_preferida: MARTES,
        hora_preferida: '09:20',
      });

      expect(horas).toContain('09:20');
    } finally {
      await prisma.bloqueOcupado.deleteMany({ where: { barberiaId: ids.otra } });
    }
  });

  prueba('un bloque pasado el final de la ventana igual descarta el horario', async () => {
    // Lo que protege el margen de `rangoDeOcupacion`: el ultimo horario
    // ofrecible cae justo en el borde de la ventana, y un servicio de dos
    // bloques necesita tambien el siguiente, que ya quedo afuera. Sin el
    // margen ese bloque no se consulta, el horario parece libre y se ofrece
    // encima de otro turno, que es la doble reserva que RF-2.9 prohibe.
    await ocupar(['2026-11-03T11:40:00.000Z']); // el segundo bloque del 3-nov 08:00

    try {
      const salida = await buscar({ servicio_id: ids.alBorde });

      if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
      expect(salida.horarios.map((horario) => horario.fecha)).not.toContain(ULTIMO_DIA);
    } finally {
      await liberarTodo();
    }
  });

  prueba('con todo tomado en la ventana entera da AGENDA_LLENA (RF-2.13)', async () => {
    // El servicio de un solo turno los martes: con los dos martes de la ventana
    // ocupados no queda nada, y eso es un mensaje propio que además deriva.
    await ocupar(['2026-10-20T12:20:00.000Z', '2026-10-27T12:20:00.000Z']);

    try {
      const salida = await buscar({ servicio_id: ids.unSoloHorario });

      expect(salida.resultado).toBe('AGENDA_LLENA');
    } finally {
      await liberarTodo();
    }
  });
});

describe('el día que no se atiende (RF-2.10)', () => {
  prueba('pedir un domingo lo dice y ofrece alternativas igual', async () => {
    const salida = await buscar({ servicio_id: ids.corte, fecha_preferida: DOMINGO });

    expect(salida.resultado).toBe('DIA_SIN_ATENCION');
    if (salida.resultado !== 'DIA_SIN_ATENCION') return;
    expect(salida.horarios.length).toBeGreaterThan(0);
  });

  prueba('dice el horario vigente del requisito, con las horas y no solo los días', async () => {
    // RF-2.10 pide responder *con el horario vigente*. Sale de los renglones
    // declarados de ese servicio: el martes (2) va hasta las 19:20 y el sábado
    // (6) hasta las 14:40, así que son dos tramos y no uno.
    const salida = await buscar({ servicio_id: ids.corte, fecha_preferida: DOMINGO });

    if (salida.resultado !== 'DIA_SIN_ATENCION') throw new Error('se esperaba DIA_SIN_ATENCION');
    expect(salida.vigente).toEqual([
      { dias: [2], desde: '09:20', hasta: '19:20' },
      { dias: [6], desde: '09:20', hasta: '14:40' },
    ]);
  });

  prueba('el horario vigente es del servicio pedido y no del negocio', async () => {
    // La grilla es por servicio (RF-2.5): el de un solo horario de los martes
    // no puede contestar el horario del corte.
    const salida = await buscar({ servicio_id: ids.unSoloHorario, fecha_preferida: DOMINGO });

    if (salida.resultado !== 'DIA_SIN_ATENCION') throw new Error('se esperaba DIA_SIN_ATENCION');
    expect(salida.vigente.flatMap((tramo) => tramo.dias)).toEqual([2]);
  });

  prueba('las alternativas no son del día que no se atiende', async () => {
    const salida = await buscar({ servicio_id: ids.corte, fecha_preferida: DOMINGO });

    if (salida.resultado !== 'DIA_SIN_ATENCION') throw new Error('se esperaba DIA_SIN_ATENCION');
    for (const horario of salida.horarios) {
      expect(horario.fecha).not.toBe(DOMINGO);
    }
  });

  prueba('sin ninguna alternativa gana AGENDA_LLENA, que es el que deriva', async () => {
    // Pidio un domingo **y** no quedo nada en toda la ventana. Decirle 'los
    // domingos no abro' y no ofrecerle nada lo deja sin salida: lo que
    // corresponde es el caso que deriva (RF-2.13).
    await ocupar(['2026-10-24T12:20:00.000Z', '2026-10-31T12:20:00.000Z']);

    try {
      const salida = await buscar({ servicio_id: ids.soloSabado, fecha_preferida: DOMINGO });

      expect(salida.resultado).toBe('AGENDA_LLENA');
    } finally {
      await liberarTodo();
    }
  });
});

describe('la fecha fuera de la ventana de reserva', () => {
  prueba('un día que ya pasó se dice, no se ignora', async () => {
    // Sin esto, pedir "el 10 de octubre" devolvería horarios de mañana sin que
    // nadie le explique al cliente por qué no es lo que pidió.
    const salida = await buscar({ servicio_id: ids.corte, fecha_preferida: '2026-10-19' });

    expect(salida.resultado).toBe('FECHA_FUERA_DE_VENTANA');
    if (salida.resultado !== 'FECHA_FUERA_DE_VENTANA') return;
    expect(salida.cuando).toBe('pasada');
  });

  prueba('hoy no es un día que ya pasó', async () => {
    // Son las 08:00 y el primer turno es a las 09:20: el borde está en el día
    // local, no en el instante.
    const salida = await buscar({ servicio_id: ids.corte, fecha_preferida: MARTES });

    expect(salida.resultado).toBe('ok');
  });

  prueba('un día más allá de la ventana dice hasta cuándo se puede', async () => {
    const salida = await buscar({ servicio_id: ids.corte, fecha_preferida: '2026-12-01' });

    expect(salida.resultado).toBe('FECHA_FUERA_DE_VENTANA');
    if (salida.resultado !== 'FECHA_FUERA_DE_VENTANA') return;
    expect(salida.cuando).toBe('muy_lejana');
    expect(salida.ultimaFecha).toBe(ULTIMO_DIA);
  });

  prueba('el último día de la ventana todavía entra', async () => {
    const salida = await buscar({ servicio_id: ids.corte, fecha_preferida: ULTIMO_DIA });

    expect(salida.resultado).not.toBe('FECHA_FUERA_DE_VENTANA');
  });
});

describe('lo que no se puede consultar', () => {
  prueba('un servicio de otra barbería no se lee ni con el id exacto', async () => {
    const salida = await buscar({ servicio_id: ids.deLaOtra });

    expect(salida.resultado).toBe('SERVICIO_INEXISTENTE');
  });

  prueba('un servicio desactivado tampoco (RF-2.5)', async () => {
    const salida = await buscar({ servicio_id: ids.apagado });

    expect(salida.resultado).toBe('SERVICIO_INEXISTENTE');
  });

  prueba('un id inventado da SERVICIO_INEXISTENTE y no una lista vacía', async () => {
    const salida = await buscar({ servicio_id: 'no-existe' });

    expect(salida.resultado).toBe('SERVICIO_INEXISTENTE');
  });

  prueba('un servicio sin horarios cargados es NEGOCIO_SIN_CONFIGURAR (RF-2.14)', async () => {
    // No es "está lleno": es que el barbero no declaró cuándo lo hace, y además
    // hay que avisarle a él.
    const salida = await buscar({ servicio_id: ids.sinHorarios });

    expect(salida.resultado).toBe('NEGOCIO_SIN_CONFIGURAR');
  });

  prueba('una barbería sin ningún servicio activo también', async () => {
    const vacia = await prisma.barberia.create({
      data: {
        nombre: 'Sin nada',
        telefono: `${marca}-vacia`,
        whatsappPhoneNumberId: `${marca}-vacia`,
        telefonoAdmin: '543415559403',
        direccion: 'Ninguna 0',
      },
    });

    try {
      const salida = await buscar({ servicio_id: ids.corte }, vacia.id);

      expect(salida.resultado).toBe('NEGOCIO_SIN_CONFIGURAR');
    } finally {
      await borrarBarberias([vacia.id]);
    }
  });

  prueba('una barbería que no existe es un bug nuestro y corta', async () => {
    // El id sale del webhook, que lo resolvió por `whatsappPhoneNumberId`: si
    // acá no está, el ciclo lo registra como ERROR_INTERNO en vez de devolver
    // un código que nadie va a mirar.
    await expect(buscar({ servicio_id: ids.corte }, 'no-existe')).rejects.toThrow();
  });
});

describe('los parámetros salen de Barberia, no del código (principio 5)', () => {
  prueba('cambiar la anticipación mínima cambia lo que se ofrece', async () => {
    // Son las 08:00 y con 60 minutos el 09:20 entra. Con 180 ya no.
    await prisma.barberia.update({
      where: { id: ids.barberia },
      data: { anticipacionMinimaMin: 180 },
    });

    try {
      const horas = await horasDe({ servicio_id: ids.corte, fecha_preferida: MARTES });

      expect(horas).not.toContain('09:20');
    } finally {
      await prisma.barberia.update({
        where: { id: ids.barberia },
        data: { anticipacionMinimaMin: 60 },
      });
    }
  });

  prueba('cambiar la ventana de reserva cambia hasta cuándo se puede pedir', async () => {
    await prisma.barberia.update({
      where: { id: ids.barberia },
      data: { ventanaReservaDias: 2 },
    });

    try {
      const salida = await buscar({ servicio_id: ids.corte, fecha_preferida: SABADO });

      expect(salida.resultado).toBe('FECHA_FUERA_DE_VENTANA');
    } finally {
      await prisma.barberia.update({
        where: { id: ids.barberia },
        data: { ventanaReservaDias: 14 },
      });
    }
  });

  prueba('la ventana tambien acota lo que se ofrece sin fecha pedida', async () => {
    // El servicio de los sabados con una ventana de 3 dias: hoy es martes, el
    // sabado queda afuera y no hay nada que ofrecer. Sin esto, la ventana solo
    // estaria validando la fecha que pidio el cliente y el agente ofreceria
    // turnos mas alla de donde el barbero toma reservas.
    await prisma.barberia.update({
      where: { id: ids.barberia },
      data: { ventanaReservaDias: 3 },
    });

    try {
      const salida = await buscar({ servicio_id: ids.soloSabado });

      expect(salida.resultado).toBe('AGENDA_LLENA');
    } finally {
      await prisma.barberia.update({
        where: { id: ids.barberia },
        data: { ventanaReservaDias: 14 },
      });
    }
  });

  prueba('cambiar la zona horaria mueve la hora local, no el instante', async () => {
    // La misma fila de `HorarioServicio` dice "09:20": lo que cambia es a qué
    // instante UTC corresponde. Si la zona estuviera fija, esto no se movería.
    // Se usa el sábado y no hoy porque en Madrid ya son las 13:00 y la
    // anticipación mínima se habría comido la mañana del martes.
    const enFunes = await buscar({ servicio_id: ids.corte, fecha_preferida: SABADO });

    await prisma.barberia.update({
      where: { id: ids.barberia },
      data: { zonaHoraria: 'Europe/Madrid' },
    });

    try {
      const enMadrid = await buscar({ servicio_id: ids.corte, fecha_preferida: SABADO });

      if (enFunes.resultado !== 'ok' || enMadrid.resultado !== 'ok') {
        throw new Error('se esperaban las dos ok');
      }
      expect(enMadrid.horarios[0]?.hora).toBe(enFunes.horarios[0]?.hora);
      expect(enMadrid.horarios[0]?.inicio).not.toEqual(enFunes.horarios[0]?.inicio);
    } finally {
      await prisma.barberia.update({
        where: { id: ids.barberia },
        data: { zonaHoraria: 'America/Argentina/Cordoba' },
      });
    }
  });
});

describe('los horarios ofrecidos quedan guardados (RF-2.4)', () => {
  async function ofrecidosEnLaBase(): Promise<unknown> {
    const conversacion = await prisma.conversacion.findUnique({
      where: { id: ids.conversacion },
      select: { horariosOfrecidos: true },
    });

    return conversacion?.horariosOfrecidos ?? null;
  }

  prueba('después de ofrecer, están en la conversación', async () => {
    // Es lo que deja cotejar "las 10" o "la primera" contra lo que se ofreció
    // de verdad, en vez de volver a preguntarle al modelo (D6, T45).
    await prisma.conversacion.update({
      where: { id: ids.conversacion },
      data: { horariosOfrecidos: [] },
    });

    const salida = await buscar({ servicio_id: ids.corte });
    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');

    expect(await ofrecidosEnLaBase()).toEqual(
      salida.horarios.map((horario) => horario.inicio.toISOString()),
    );
  });

  prueba('cuando no hay nada que ofrecer no se borra la oferta anterior', async () => {
    // Un pedido que no encontró nada —otro servicio, otro día— no invalida lo
    // que el cliente tiene a la vista en el mensaje anterior.
    //
    // Va por AGENDA_LLENA y no por un servicio sin horarios a propósito: ese
    // corta antes de llegar al guardado, así que no probaría nada. Lo encontró
    // un mutante que borraba siempre y pasaba igual.
    await buscar({ servicio_id: ids.corte });
    const antes = await ofrecidosEnLaBase();
    expect(antes).toHaveLength(MAX_HORARIOS_OFRECIDOS);

    await ocupar(['2026-10-20T12:20:00.000Z', '2026-10-27T12:20:00.000Z']);
    try {
      const salida = await buscar({ servicio_id: ids.unSoloHorario });
      expect(salida.resultado).toBe('AGENDA_LLENA');

      expect(await ofrecidosEnLaBase()).toEqual(antes);
    } finally {
      await liberarTodo();
    }
  });
});

describe('el borde del día (T52b)', () => {
  /**
   * El que pide algo más tarde que el último turno del día tiene que enterarse
   * a la primera. La salida lleva el dato ya resuelto —pidió hora **y** no
   * queda nada más tarde—, porque la política de cuándo decirlo es del ejecutor
   * y no del texto.
   */
  prueba(
    'pidiendo las 19:00 un sábado, que cierra 14:40, avisa que no hay nada más tarde',
    async () => {
      const salida = await buscar({
        servicio_id: ids.corte,
        fecha_preferida: SABADO,
        hora_preferida: '19:00',
      });

      if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
      expect(salida.horarios.at(-1)?.hora).toBe('14:40');
      expect(salida.sinNadaMasTarde).toBe(true);
    },
  );

  prueba('pidiendo temprano el mismo sábado, no avisa nada', async () => {
    const salida = await buscar({
      servicio_id: ids.corte,
      fecha_preferida: SABADO,
      hora_preferida: '09:20',
    });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.sinNadaMasTarde).toBe(false);
  });

  prueba('sin pedir hora no avisa, aunque la oferta termine en el último del día', async () => {
    // El que no pidió ninguna hora no está empujando contra el borde: decirle
    // que no hay nada más tarde es ruido, y sacar ruido es de lo que se trata
    // esta tarea.
    const salida = await buscar({ servicio_id: ids.corte, fecha_preferida: SABADO });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.sinNadaMasTarde).toBe(false);
  });

  prueba('"a la tarde" no es "lo más tarde posible", y no dispara el aviso', async () => {
    // La franja se traduce al **centro** de su tramo, que el sábado es 13:20, y
    // desde ahí todavía queda 14:40 por delante. Decirle que no hay nada más
    // tarde sería mentirle: no llegó a ningún borde, pidió una parte del día.
    const salida = await buscar({
      servicio_id: ids.corte,
      fecha_preferida: SABADO,
      franja: 'tarde',
    });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.horarios.at(-1)?.hora).toBe('14:00');
    expect(salida.sinNadaMasTarde).toBe(false);
  });

  prueba('pidiendo una hora del medio tampoco avisa: la oferta trae uno de cada lado', async () => {
    // `conLosDosLados` mete a propósito un horario anterior al pedido, así que
    // una oferta centrada en el medio del día no llega al final ni de casualidad.
    // Es el motivo por el que el aviso sale poco: solo cuando el cliente empuja
    // de verdad contra el borde.
    const salida = await buscar({
      servicio_id: ids.corte,
      fecha_preferida: SABADO,
      hora_preferida: '12:00',
    });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.sinNadaMasTarde).toBe(false);
  });
});

describe('el día pedido que quedó sin lugar (RF-4.3)', () => {
  async function conElSabadoTapado(argumentos: ArgumentosBuscarDisponibilidad) {
    await ocupar(SABADO_ENTERO);
    try {
      return await buscar(argumentos);
    } finally {
      await liberarTodo();
    }
  }

  prueba('lo marca con el día que pidió, y ofrece lo más cercano de otros días', async () => {
    const salida = await conElSabadoTapado({ servicio_id: ids.corte, fecha_preferida: SABADO });

    expect(salida.resultado).toBe('ok');
    if (salida.resultado !== 'ok') return;
    expect(salida.diaSinLugar).toBe(SABADO);
    expect(salida.horarios.length).toBeGreaterThan(0);
    for (const horario of salida.horarios) expect(horario.fecha).not.toBe(SABADO);
  });

  prueba('no es DIA_SIN_ATENCION: el sábado se atiende, lo que pasó es que se llenó', async () => {
    // Es la mitad del hallazgo que creó esta tarea: `diaPedidoSinAtencion` mira
    // el día de la semana contra los horarios declarados y no la ocupación, así
    // que un sábado tapado entero no es un sábado en que no se atiende.
    const salida = await conElSabadoTapado({ servicio_id: ids.corte, fecha_preferida: SABADO });

    expect(salida.resultado).not.toBe('DIA_SIN_ATENCION');
  });

  prueba('DIA_SIN_ATENCION sigue saliendo solo cuando el día no tiene horarios', async () => {
    // La otra mitad, y lo que de verdad significa ese resultado: el domingo no
    // tiene ni un renglón declarado. Lo que no puede pasar es que el día tapado
    // y el día cerrado se contesten igual, que es lo que pedía RF-4.3 antes de
    // reescribirse.
    const domingo = await buscar({ servicio_id: ids.corte, fecha_preferida: DOMINGO });
    const tapado = await conElSabadoTapado({ servicio_id: ids.corte, fecha_preferida: SABADO });

    expect(domingo.resultado).toBe('DIA_SIN_ATENCION');
    expect(tapado.resultado).toBe('ok');
  });

  prueba('la oferta no se mueve: el campo es una lectura y no un filtro', async () => {
    // El criterio de falla de esta tarea es que la oferta cambie, así que la
    // lista va entera y a mano: es el reparto del martes, que es el día más
    // próximo con lugar, y es la misma lista que sale sin pedir ningún día.
    const salida = await conElSabadoTapado({ servicio_id: ids.corte, fecha_preferida: SABADO });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.horarios.map((horario) => horario.hora)).toEqual(['09:20', '14:00', '19:20']);
  });

  prueba('con lugar en el día pedido no lo marca', async () => {
    const salida = await buscar({ servicio_id: ids.corte, fecha_preferida: SABADO });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.diaSinLugar).toBeNull();
  });

  prueba('con un solo horario libre en el día pedido, tampoco', async () => {
    // El borde: ocho de los nueve tomados. Mientras quede uno, ese día tiene
    // lugar y lo que corresponde es la oferta normal.
    await ocupar(SABADO_ENTERO.slice(0, 8));

    try {
      const salida = await buscar({ servicio_id: ids.corte, fecha_preferida: SABADO });

      if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
      expect(salida.diaSinLugar).toBeNull();
      expect(salida.horarios.map((horario) => horario.hora)).toContain('14:40');
    } finally {
      await liberarTodo();
    }
  });

  prueba('sin día pedido no hay nada que avisar', async () => {
    const salida = await conElSabadoTapado({ servicio_id: ids.corte });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.diaSinLugar).toBeNull();
  });

  prueba('también lo marca cuando pidió una hora de ese día', async () => {
    // RF-4.3 habla del día que pidió, y que además haya dicho una hora no lo
    // cambia. Es el caso en que `sinNadaMasTarde` nombraba el día equivocado.
    const salida = await conElSabadoTapado({
      servicio_id: ids.corte,
      fecha_preferida: SABADO,
      hora_preferida: '13:00',
    });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.diaSinLugar).toBe(SABADO);
  });

  prueba('con una franja de ese día, los dos avisos salen ciertos', async () => {
    // Los dos campos son ciertos y los dos se devuelven: cuál se le dice al
    // cliente lo decide `compose.ts`, que es donde ya vive la precedencia de la
    // franja sobre el borde del día.
    const salida = await conElSabadoTapado({
      servicio_id: ids.corte,
      fecha_preferida: SABADO,
      franja: 'mañana',
    });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.diaSinLugar).toBe(SABADO);
    expect(salida.franjaVacia).toEqual({ franja: 'mañana', fecha: SABADO });
  });
});
