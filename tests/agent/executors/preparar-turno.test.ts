import 'dotenv/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  prepararTurno,
  leApuntaba,
  preferenciaDeAlternativas,
  HORAS_PARA_CONFIRMAR,
  type ArgumentosPrepararTurno,
  type ContextoPrepararTurno,
} from '../../../src/agent/executors/preparar-turno';
import { aUtc } from '../../../src/domain/time';
import type { MudanzaPendiente } from '../../../src/conversation/state';
import { moldeDeHoy, SITUACIONES } from '../../../src/eval/situaciones';

/**
 * `preparar_turno` (T37): deja el turno listo para confirmar y **no agenda
 * nada**.
 *
 * Eso último es lo que más se prueba acá. RF-3.6 dice que nada se crea sin
 * confirmación explícita, y la mitad de ese requisito es que este ejecutor, por
 * más veces que se lo llame, deje `Turno` y `BloqueOcupado` en cero. La otra
 * mitad es que `confirmar_turno` no pueda correr sin haber pasado por acá, y eso
 * se prueba en `confirmar-turno.test.ts`.
 *
 * Va contra Postgres de verdad porque lo que se prueba es que el precio, la
 * duración, la dirección y la política salgan de la base y no de una constante,
 * y que un servicio de otro inquilino no se pueda preparar ni con el id exacto.
 *
 * El reloj viaja por parámetro: **martes 2026-10-20, 08:00 en Funes.**
 */

const prisma = new PrismaClient();
let hayBase = false;

const PREFIJO = 'test-preparar-';
const marca = `${PREFIJO}${Date.now()}`;

const FUNES = 'America/Argentina/Cordoba';
const AHORA = new Date('2026-10-20T11:00:00.000Z'); // martes 08:00 en Funes
const MARTES = '2026-10-20';
const SABADO = '2026-10-24';
const DOMINGO = '2026-10-25';
const MARTES_QUE_VIENE = '2026-10-27';

const DIRECCION = 'Guayacán 2271, Funes';
const PRECIO_CORTE = 17000;

/** Lo que dice el esquema, y lo que `schema.test.ts` fija (RF-7, A22). */
const TOPE_DEL_PILOTO = 3;

/** La grilla del piloto para el corte: pausa del mediodía entre 12:00 y 14:00. */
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
const SABADO_CORTE = ['09:20', '10:00', '10:40', '11:20', '12:00', '12:40', '13:20', '14:00'];

const ids = {
  barberia: '',
  cliente: '',
  conocido: '',
  conversacion: '',
  conversacionConocido: '',
  corte: '',
  tintura: '',
  sinHorarios: '',
  apagado: '',
  otra: '',
  otraConversacion: '',
  deLaOtra: '',
  vacia: '',
  clienteVacia: '',
  conversacionVacia: '',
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
  precio?: number;
  horarios: { diaSemana: number; hora: string }[];
}): Promise<string> {
  const servicio = await prisma.servicio.create({
    data: {
      barberiaId: args.barberiaId,
      nombre: args.nombre,
      nombreCorto: args.nombre.slice(0, 24),
      categoria: 'Cortes de pelo',
      precio: args.precio ?? PRECIO_CORTE,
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

  const nuevaBarberia = (sufijo: string, sobre: Record<string, unknown> = {}) =>
    prisma.barberia.create({
      data: {
        nombre: 'La del test',
        telefono: `${marca}-${sufijo}`,
        whatsappPhoneNumberId: `${marca}-${sufijo}`,
        telefonoAdmin: `${marca}-admin-${sufijo}`,
        direccion: DIRECCION,
        ...sobre,
      },
    });

  ids.barberia = (await nuevaBarberia('negocio')).id;

  // Sin nombre: es el cliente nuevo al que hay que pedírselo (RF-1.2).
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
    horarios: [...conHorarios([2], MARTES_CORTE), ...conHorarios([6], SABADO_CORTE)],
  });

  // 75 minutos en dos bloques: `fin` son 75 y la agenda reserva 80.
  ids.tintura = await crearServicio({
    barberiaId: ids.barberia,
    nombre: 'Global',
    bloques: 2,
    duracionMin: 75,
    precio: 25000,
    horarios: conHorarios([2], MARTES_CORTE),
  });

  ids.sinHorarios = await crearServicio({
    barberiaId: ids.barberia,
    nombre: 'El que nadie configuró',
    bloques: 1,
    horarios: [],
  });

  ids.apagado = await crearServicio({
    barberiaId: ids.barberia,
    nombre: 'El que ya no se hace',
    bloques: 1,
    horarios: conHorarios([2], MARTES_CORTE),
  });
  await prisma.servicio.update({ where: { id: ids.apagado }, data: { activo: false } });

  ids.otra = (await nuevaBarberia('otra')).id;
  const clienteOtra = await prisma.cliente.create({
    data: { barberiaId: ids.otra, telefono: `${marca}-c3` },
  });
  ids.otraConversacion = (
    await prisma.conversacion.create({
      data: { barberiaId: ids.otra, clienteId: clienteOtra.id },
    })
  ).id;
  ids.deLaOtra = await crearServicio({
    barberiaId: ids.otra,
    nombre: 'Corte de la otra',
    bloques: 1,
    horarios: conHorarios([2], MARTES_CORTE),
  });

  // Una barbería sin un solo servicio activo: es RF-2.14, y el mensaje es otro.
  ids.vacia = (await nuevaBarberia('vacia')).id;
  ids.clienteVacia = (
    await prisma.cliente.create({ data: { barberiaId: ids.vacia, telefono: `${marca}-c4` } })
  ).id;
  ids.conversacionVacia = (
    await prisma.conversacion.create({
      data: { barberiaId: ids.vacia, clienteId: ids.clienteVacia },
    })
  ).id;
}, 30000);

beforeEach(async () => {
  if (!hayBase) return;
  const barberias = [ids.barberia, ids.otra, ids.vacia];
  await prisma.bloqueOcupado.deleteMany({ where: { barberiaId: { in: barberias } } });
  await prisma.turno.deleteMany({ where: { barberiaId: { in: barberias } } });
  await prisma.conversacion.updateMany({
    where: { barberiaId: { in: barberias } },
    // La mudanza también: sin esto, la que deja un test se la encuentra el
    // siguiente y los asertos de “no quedó nada escrito” miran basura vieja.
    //
    // **`horariosOfrecidos` faltaba, y se descubrió en A2**: un test nuevo que
    // afirmaba que la hora de al lado quedaba anotada pasaba **en verde antes de
    // tocar el ejecutor**, con lo que había dejado otro test. Es el mismo defecto
    // que este comentario describe, en el campo que no se había incluido.
    data: {
      propuesta: Prisma.DbNull,
      mudanza: Prisma.DbNull,
      horariosOfrecidos: Prisma.DbNull,
    },
  });
  // **Y el tope vuelve a su valor** (A22). Es el mismo defecto que describe el
  // comentario de arriba, en el campo nuevo: los tests del tope lo bajan a 1
  // para probar que sale de la base, y sin esto ese 1 se lo lleva puesto todo
  // lo que corra despues.
  await prisma.barberia.updateMany({
    where: { id: { in: barberias } },
    data: { maxTurnosFuturos: TOPE_DEL_PILOTO },
  });
});

afterAll(async () => {
  if (hayBase) await borrarBarberias([ids.barberia, ids.otra, ids.vacia]);
  await prisma.$disconnect().catch(() => undefined);
});

function prueba(nombre: string, fn: () => Promise<void>) {
  it(nombre, async (ctx) => {
    if (!hayBase) ctx.skip('falta Postgres: levantalo con `docker compose up -d`');
    await fn();
  });
}

/**
 * `sobre` va tipado como el contexto y no como `Record<string, unknown>` desde
 * A13: lo que se pisa en los tests son campos de verdad —otro cliente, otra
 * barbería, el cambio a medio hacer—, y con el tipo puesto un campo mal escrito
 * no compila en vez de quedar ignorado en silencio.
 */
function contexto(sobre: Partial<ContextoPrepararTurno> = {}): ContextoPrepararTurno {
  return {
    barberiaId: ids.barberia,
    clienteId: ids.cliente,
    conversacionId: ids.conversacion,
    ahora: AHORA,
    // Sin cambio a medio hacer, que es el caso de casi todos los tests de acá.
    // El que lo necesita lo pone (RF-2.6, A13).
    mudanza: null,
    ...sobre,
  };
}

async function preparar(
  argumentos: ArgumentosPrepararTurno,
  sobre: Partial<ContextoPrepararTurno> = {},
) {
  return prepararTurno(prisma, contexto(sobre), argumentos);
}

/** El horario local de la barbería como lo manda el modelo: ISO con huso. */
function enFunes(fecha: string, hora: string): string {
  return aUtc(fecha, hora, FUNES).toISOString();
}

async function mudanzaGuardada(conversacionId = ids.conversacion) {
  const { mudanza } = await prisma.conversacion.findUniqueOrThrow({
    where: { id: conversacionId },
    select: { mudanza: true },
  });

  return mudanza as {
    servicioId: string;
    inicio: string;
    nombreTercero: string | null;
    turnoId: string;
    inicioViejo: string | null;
    viejoCancelado: boolean;
    expiraEn: string;
  } | null;
}

async function horariosGuardados(conversacionId = ids.conversacion) {
  const { horariosOfrecidos } = await prisma.conversacion.findUniqueOrThrow({
    where: { id: conversacionId },
    select: { horariosOfrecidos: true },
  });

  return horariosOfrecidos as string[] | null;
}

async function propuestaGuardada(conversacionId = ids.conversacion) {
  const { propuesta } = await prisma.conversacion.findUniqueOrThrow({
    where: { id: conversacionId },
    select: { propuesta: true },
  });

  return propuesta as {
    servicioId: string;
    inicio: string;
    expiraEn: string;
    nombreTercero: string | null;
  } | null;
}

async function ocupar(inicios: string[]) {
  await prisma.bloqueOcupado.createMany({
    data: inicios.map((inicio) => ({ barberiaId: ids.barberia, inicio: new Date(inicio) })),
  });
}

describe('el resumen, con todo lo que el cliente tiene que leer (RF-3.1)', () => {
  prueba('trae el servicio, el horario, la duración, el precio y la dirección', async () => {
    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    expect(salida.resultado).toBe('ok');
    if (salida.resultado !== 'ok') return;

    expect(salida.propuesta.servicio).toEqual({
      id: ids.corte,
      nombre: 'Corte de pelo',
      precio: PRECIO_CORTE,
      duracionMin: 40,
    });
    expect(salida.propuesta.inicio.toISOString()).toBe(enFunes(MARTES, '14:00'));
    expect(salida.propuesta.fecha).toBe(MARTES);
    expect(salida.propuesta.hora).toBe('14:00');
    expect(salida.propuesta.direccion).toBe(DIRECCION);
  });

  prueba('el precio y la duración salen de la base, no del código', async () => {
    const salida = await preparar({ servicio_id: ids.tintura, inicio: enFunes(MARTES, '09:20') });

    if (salida.resultado !== 'ok') throw new Error(`se esperaba ok y llegó ${salida.resultado}`);
    // 75 minutos y $25.000 son los de la tintura, que no es el corte.
    expect(salida.propuesta.servicio.duracionMin).toBe(75);
    expect(salida.propuesta.servicio.precio).toBe(25000);
  });

  prueba('la política de cancelación sale de la barbería (RF-3.3)', async () => {
    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    // Los defaults del schema son los del piloto: 4 h, 50 %, 100 %.
    expect(salida.propuesta.politica).toEqual({
      horasCancelacionSinCargo: 4,
      pctPenalidadCancelacion: 50,
      pctPenalidadNoShow: 100,
    });
  });

  prueba('si el barbero cambia su política, el resumen cambia con ella', async () => {
    await prisma.barberia.update({
      where: { id: ids.barberia },
      data: { horasCancelacionSinCargo: 24, pctPenalidadCancelacion: 0 },
    });

    try {
      const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

      if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
      expect(salida.propuesta.politica.horasCancelacionSinCargo).toBe(24);
      expect(salida.propuesta.politica.pctPenalidadCancelacion).toBe(0);
    } finally {
      await prisma.barberia.update({
        where: { id: ids.barberia },
        data: { horasCancelacionSinCargo: 4, pctPenalidadCancelacion: 50 },
      });
    }
  });

  prueba('la hora que se muestra es la local y el instante es UTC', async () => {
    // Funes está en UTC−3: confundirlos son tres horas y otro turno.
    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.propuesta.inicio.toISOString()).toBe('2026-10-20T17:00:00.000Z');
    expect(salida.propuesta.hora).toBe('14:00');
  });

  prueba('acepta el horario sin segundos, como lo copia el modelo', async () => {
    const salida = await preparar({ servicio_id: ids.corte, inicio: '2026-10-20T17:00Z' });

    expect(salida.resultado).toBe('ok');
  });

  prueba('acepta el horario con el huso de la barbería en vez de Z', async () => {
    const salida = await preparar({ servicio_id: ids.corte, inicio: '2026-10-20T14:00:00-03:00' });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.propuesta.hora).toBe('14:00');
  });
});

describe('preparar no es agendar (RF-3.6)', () => {
  prueba('no crea ningún turno ni ocupa ningún bloque', async () => {
    await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });
    await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '15:20') });
    await preparar({ servicio_id: ids.tintura, inicio: enFunes(MARTES, '09:20') });

    // Tres resúmenes y la agenda intacta: es la mitad de RF-3.6 que vive acá.
    expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(0);
    expect(await prisma.bloqueOcupado.count({ where: { barberiaId: ids.barberia } })).toBe(0);
  });

  prueba('el mismo horario se puede preparar dos veces para dos clientes', async () => {
    // Preparar no reserva, así que no hay nada que colisione. El que gana es el
    // primero que confirme, y eso lo decide la base.
    const primero = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });
    const segundo = await preparar(
      { servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') },
      { clienteId: ids.conocido, conversacionId: ids.conversacionConocido },
    );

    expect(primero.resultado).toBe('ok');
    expect(segundo.resultado).toBe('ok');
  });
});

describe('la propuesta queda guardada en la conversación (D3)', () => {
  prueba('con el servicio, el instante y su vencimiento', async () => {
    await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    const propuesta = await propuestaGuardada();
    expect(propuesta?.servicioId).toBe(ids.corte);
    expect(propuesta?.inicio).toBe(enFunes(MARTES, '14:00'));
    expect(new Date(propuesta?.expiraEn ?? 0).getTime()).toBe(
      AHORA.getTime() + HORAS_PARA_CONFIRMAR * 60 * 60 * 1000,
    );
  });

  prueba('el vencimiento que se devuelve es el que se guardó', async () => {
    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.propuesta.expiraEn.toISOString()).toBe(
      (await propuestaGuardada())?.expiraEn ?? '',
    );
  });

  prueba('una propuesta nueva reemplaza la anterior', async () => {
    await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });
    await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '18:40') });

    expect((await propuestaGuardada())?.inicio).toBe(enFunes(MARTES, '18:40'));
  });

  prueba('un pedido que falla borra la propuesta anterior', async () => {
    // Si no se borrara, el cliente que pidió otro horario y recibió "ese está
    // ocupado" podría decir "dale" y confirmar el anterior, que no es el que
    // está mirando. Lo que tiene a la vista son las alternativas.
    await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });
    await ocupar([enFunes(MARTES, '18:40')]);

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '18:40') });

    expect(salida.resultado).toBe('SLOT_OCUPADO');
    expect(await propuestaGuardada()).toBeNull();
  });

  prueba('la propuesta va a la conversación que se le pasa y no a otra', async () => {
    await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    expect(await propuestaGuardada(ids.conversacionConocido)).toBeNull();
  });
});

describe('el nombre no se pide con la propuesta (RF-1.2)', () => {
  prueba('la salida no trae con qué pedirlo, ni para el cliente sin nombre', async () => {
    // Lo trajo hasta que el builder vio el resumen: *"El turno es para Benja"*
    // seguido de *"decime cómo te anotamos"* se lee como si faltara el nombre
    // del tercero, y el que contesta "Benja" queda registrado él con ese
    // nombre. RF-1.2 lo pide al final del mensaje de **confirmación**, con el
    // turno ya agendado: así el que escribe por primera vez —que al principio
    // son todos— llega al turno en los mismos pasos que el ya registrado.
    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    expect(salida.resultado).toBe('ok');
    expect(salida).not.toHaveProperty('pedirNombre');
  });
});

describe('el turno para otra persona (RF-3.7)', () => {
  prueba('el nombre del tercero queda en el resumen', async () => {
    const salida = await preparar({
      servicio_id: ids.corte,
      inicio: enFunes(MARTES, '14:00'),
      nombre_tercero: 'Benja',
    });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.propuesta.nombreTercero).toBe('Benja');
  });

  prueba('y también viaja en la propuesta guardada, no solo en el resumen', async () => {
    // `confirmar_turno` no tiene argumentos (D3): lo único que sabe del tercero
    // es lo que quedó guardado acá. Si el nombre llegara al resumen y no a la
    // propuesta, el cliente leería "el turno es para Benja" y el barbero vería
    // un turno sin saber de quién es (RF-3.7).
    await preparar({
      servicio_id: ids.corte,
      inicio: enFunes(MARTES, '14:00'),
      nombre_tercero: 'Benja',
    });

    expect((await propuestaGuardada())?.nombreTercero).toBe('Benja');
  });

  prueba('sin tercero el campo queda en null, no en una cadena vacía', async () => {
    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.propuesta.nombreTercero).toBeNull();
    expect((await propuestaGuardada())?.nombreTercero).toBeNull();
  });
});

describe('un horario que no se puede preparar', () => {
  prueba('una hora que el barbero no declaró', async () => {
    // Las 13:00 de un martes caen en la pausa del mediodía.
    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '13:00') });

    expect(salida.resultado).toBe('SLOT_NO_VALIDO');
    if (salida.resultado !== 'SLOT_NO_VALIDO') return;
    expect(salida.porque).toBe('fuera_de_la_grilla');
  });

  prueba('un día en que no se atiende', async () => {
    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(DOMINGO, '10:00') });

    if (salida.resultado !== 'SLOT_NO_VALIDO') throw new Error('se esperaba SLOT_NO_VALIDO');
    expect(salida.porque).toBe('fuera_de_la_grilla');
  });

  prueba('un horario que ya pasó', async () => {
    // Son las 08:00 del martes: las 09:20 del martes pasado ya no existen.
    const salida = await preparar({
      servicio_id: ids.corte,
      inicio: enFunes('2026-10-13', '09:20'),
    });

    if (salida.resultado !== 'SLOT_NO_VALIDO') throw new Error('se esperaba SLOT_NO_VALIDO');
    expect(salida.porque).toBe('fuera_de_la_ventana');
  });

  prueba('un horario más allá de la ventana de reserva', async () => {
    const salida = await preparar({
      servicio_id: ids.corte,
      inicio: enFunes('2026-11-10', '09:20'),
    });

    if (salida.resultado !== 'SLOT_NO_VALIDO') throw new Error('se esperaba SLOT_NO_VALIDO');
    expect(salida.porque).toBe('fuera_de_la_ventana');
  });

  prueba('un instante que no es una fecha', async () => {
    const salida = await preparar({ servicio_id: ids.corte, inicio: 'el martes a la tarde' });

    if (salida.resultado !== 'SLOT_NO_VALIDO') throw new Error('se esperaba SLOT_NO_VALIDO');
    expect(salida.porque).toBe('fuera_de_la_grilla');
  });

  prueba('un instante con segundos, que desalinearía el bloque', async () => {
    const salida = await preparar({ servicio_id: ids.corte, inicio: '2026-10-20T17:00:30Z' });

    if (salida.resultado !== 'SLOT_NO_VALIDO') throw new Error('se esperaba SLOT_NO_VALIDO');
    expect(salida.porque).toBe('fuera_de_la_grilla');
  });

  prueba('la hora de al lado **queda escrita** en el estado (T52f)', async () => {
    // Viene de T52e: el modelo ve el rechazo y una frase ajena que ofrece las
    // 09:20, y prepara **4 de 7 veces**; las otras vuelve a buscar o se
    // desdice. Es lo mismo que la propuesta y los horarios ofrecidos: lo que
    // el sistema prometió no se le confía a la memoria del modelo.
    //
    // **Solo esa hora**, y no la tanda de alternativas que `alternativasA`
    // acaba de guardar: el mensaje que la propone no lista nada más, así que
    // es lo único que el cliente tiene a la vista (D6).
    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '09:30') });

    if (salida.resultado !== 'SLOT_NO_VALIDO') throw new Error('se esperaba SLOT_NO_VALIDO');
    const guardados = await horariosGuardados();
    expect(guardados).toHaveLength(1);
    expect(guardados?.[0]).toBe(salida.alQueApuntaba?.horario.inicio.toISOString());
  });

  prueba('sin hora de al lado no se pisa lo que se le ofreció', async () => {
    // Las 13:00 de un martes, con la pausa del mediodía: ahí no hay nada que
    // proponer y lo que el cliente ve es la tanda de alternativas, que es lo
    // que el atajo tiene que poder cotejar.
    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '13:00') });

    if (salida.resultado !== 'SLOT_NO_VALIDO') throw new Error('se esperaba SLOT_NO_VALIDO');
    expect(salida.alQueApuntaba).toBeNull();
    expect((await horariosGuardados())?.length).toBe(salida.horarios.length);
  });

  prueba('la hora que no cae en la grilla trae el horario de al lado (T52d)', async () => {
    // Lo que el cliente escribió el 2026-11-13: *"9:30"*, con la grilla saltando
    // de las 09:20 a las 10:00. Antes de esto el ejecutor devolvía las
    // alternativas y nada más, y la propuesta de las 09:20 la **improvisaba el
    // modelo** dos mensajes después.
    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '09:30') });

    if (salida.resultado !== 'SLOT_NO_VALIDO') throw new Error('se esperaba SLOT_NO_VALIDO');
    expect(salida.porque).toBe('fuera_de_la_grilla');
    expect(salida.alQueApuntaba?.pedida).toBe('09:30');
    expect(salida.alQueApuntaba?.horario.hora).toBe('09:20');
    // Y lo que propone está entre las alternativas: no es una hora nueva.
    expect(salida.horarios.map((horario) => horario.hora)).toContain('09:20');
  });

  prueba('propone el más cercano, no el primero de la tanda', async () => {
    // Las 10:30 están a diez minutos de las 10:40 y a treinta de las 10:00, y la
    // tanda sale en orden cronológico, así que la primera es la **lejana**.
    // Tomar la primera y llamarla "lo más cerca" le ofrece al cliente una hora
    // que no es la que tenía al lado: un mutante sobrevivió justo por acá.
    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '10:30') });

    if (salida.resultado !== 'SLOT_NO_VALIDO') throw new Error('se esperaba SLOT_NO_VALIDO');
    expect(salida.horarios[0]?.hora).toBe('10:00');
    expect(salida.alQueApuntaba?.horario.hora).toBe('10:40');
  });

  prueba('la pausa del mediodía no le apunta a ninguno', async () => {
    // Las 13:00 están a una hora de las 12:00 y de las 14:00, los dos horarios
    // declarados más cercanos: nadie que pide las 13:00 le apuntaba a esos.
    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '13:00') });

    if (salida.resultado !== 'SLOT_NO_VALIDO') throw new Error('se esperaba SLOT_NO_VALIDO');
    expect(salida.alQueApuntaba).toBeNull();
  });

  prueba('fuera de la ventana no se propone ningún horario', async () => {
    // Una hora que **sí** está en la grilla, en un día que no entra: si la hora
    // también fallara, el motivo sería `fuera_de_la_grilla` y este caso no
    // existiría. El aviso acá es otro —*"para tan lejos no puedo"*— y una
    // propuesta de horario le contestaría algo que no preguntó.
    const salida = await preparar({
      servicio_id: ids.corte,
      inicio: enFunes('2026-11-10', '09:20'),
    });

    if (salida.resultado !== 'SLOT_NO_VALIDO') throw new Error('se esperaba SLOT_NO_VALIDO');
    expect(salida.porque).toBe('fuera_de_la_ventana');
    expect(salida.alQueApuntaba).toBeNull();
  });

  prueba('un horario inválido trae alternativas, no solo un no', async () => {
    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '13:00') });

    if (salida.resultado !== 'SLOT_NO_VALIDO') throw new Error('se esperaba SLOT_NO_VALIDO');
    expect(salida.horarios.length).toBeGreaterThan(0);
    expect(salida.servicio.nombre).toBe('Corte de pelo');
  });
});

describe('el horario se ocupó (RF-3.4, decisión 4 de T37)', () => {
  prueba('devuelve SLOT_OCUPADO con alternativas', async () => {
    await ocupar([enFunes(MARTES, '14:00')]);

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    expect(salida.resultado).toBe('SLOT_OCUPADO');
    if (salida.resultado !== 'SLOT_OCUPADO') return;
    expect(salida.horarios.length).toBeGreaterThan(0);
  });

  prueba('las alternativas son las más cercanas al horario que se perdió', async () => {
    // Lo que pidió el barbero: "turno para jueves a las 11:00 ocupado, ofrecerle
    // lo más cercano a eso". Las 14:00 tomadas devuelven las 14:40 y las 15:20
    // del mismo día, no las 09:20 de la mañana.
    await ocupar([enFunes(MARTES, '14:00')]);

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    if (salida.resultado !== 'SLOT_OCUPADO') throw new Error('se esperaba SLOT_OCUPADO');
    expect(salida.horarios.map((horario) => horario.hora)).toEqual(['12:00', '14:40', '15:20']);
    expect(salida.horarios.every((horario) => horario.fecha === MARTES)).toBe(true);
  });

  prueba('mira todos los bloques del servicio, no solo el primero (RF-2.7)', async () => {
    // La tintura de las 09:20 necesita también las 10:00: con las 10:00 tomadas
    // por un corte, su primer bloque está libre y el turno no entra igual.
    await ocupar([enFunes(MARTES, '10:00')]);

    const salida = await preparar({ servicio_id: ids.tintura, inicio: enFunes(MARTES, '09:20') });

    expect(salida.resultado).toBe('SLOT_OCUPADO');
  });

  prueba('la ocupación de otra barbería no lo afecta', async () => {
    await prisma.bloqueOcupado.create({
      data: { barberiaId: ids.otra, inicio: new Date(enFunes(MARTES, '14:00')) },
    });

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    expect(salida.resultado).toBe('ok');
  });

  prueba('no deja ninguna propuesta guardada', async () => {
    await ocupar([enFunes(MARTES, '14:00')]);
    await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    expect(await propuestaGuardada()).toBeNull();
  });
});

/**
 * **RF-7.2: tener un turno dejó de frenar** (A18).
 *
 * Hasta acá, el que pedía un horario teniendo otro turno leía *"ya tenés turno
 * para Corte de pelo el sábado a las 10:00, ¿lo querés cambiar por este?"* y no
 * había forma de sacar un segundo: era RF-3.5 de la 001, deliberado y escrito.
 * El 2026-11-19 el builder quiso una tintura teniendo un corte y el agente se
 * mareó, y de ahí salió T52p y después RF-7.
 *
 * Lo que este bloque fija es la conducta nueva: el pedido **sigue de largo**,
 * se prepara el segundo turno y la salida dice cuáles tiene para que el mensaje
 * los pueda nombrar. Lo que se fue con el freno es la escritura de la mudanza
 * (T52f): era su único productor, y quién la escribe de ahora en más lo decide
 * A24. Lo que la **lee** —A12, A13, el molde de `CANCELADO` y el bloque del
 * prompt— no se tocó.
 */
describe('el cliente ya tiene un turno: ya no lo frena (RF-7.2, A18)', () => {
  async function darleUnTurno(inicio = enFunes(SABADO, '10:00')) {
    return prisma.turno.create({
      data: {
        barberiaId: ids.barberia,
        clienteId: ids.cliente,
        servicioId: ids.corte,
        inicio: new Date(inicio),
        fin: new Date(new Date(inicio).getTime() + 40 * 60 * 1000),
        precio: PRECIO_CORTE,
      },
    });
  }

  prueba('lo toma como uno más: le prepara el segundo', async () => {
    await darleUnTurno();

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    expect(salida.resultado).toBe('ok');
    // Y lo deja esperando el sí, igual que el de cualquier otro cliente: antes
    // esta misma llamada no guardaba nada porque no había nada que confirmar.
    expect(await propuestaGuardada()).not.toBeNull();
  });

  prueba('y la salida dice cuáles tiene, con día y hora (RF-7.2)', async () => {
    // La otra mitad del requisito, y la que hace falta para que el mensaje no
    // lo deje con dos turnos sin avisarle. Los hechos salen de acá (A16) y el
    // molde también.
    await darleUnTurno();

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.turnos?.map((turno) => [turno.fecha, turno.hora])).toEqual([[SABADO, '10:00']]);
    expect(salida.turnos?.[0]?.servicio.nombre).toBe('Corte de pelo');
  });

  prueba('con dos por delante los nombra a los dos, el más próximo primero', async () => {
    await darleUnTurno(enFunes(MARTES_QUE_VIENE, '11:00'));
    await darleUnTurno(enFunes(SABADO, '10:00'));

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.turnos?.map((turno) => turno.hora)).toEqual(['10:00', '11:00']);
  });

  prueba('sin ninguno por delante, la lista no viaja', async () => {
    // Es el caso común —el que saca su primer turno— y por eso el campo es
    // opcional: un `[]` en cada propuesta no le dice nada a nadie.
    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.turnos).toBeUndefined();
  });

  prueba('el que ya pasó y el cancelado no entran en la lista', async () => {
    // Los mismos que antes no frenaban. Lo que cambia es dónde se nota: antes
    // el error se veía en el resultado y ahora en la lista.
    await darleUnTurno(enFunes('2026-10-13', '10:00'));
    const cancelado = await darleUnTurno(enFunes(SABADO, '16:00'));
    await prisma.turno.update({ where: { id: cancelado.id }, data: { estado: 'cancelado' } });
    await darleUnTurno(enFunes(SABADO, '10:00'));

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.turnos?.map((turno) => turno.hora)).toEqual(['10:00']);
  });

  prueba('y el de otro cliente no es suyo', async () => {
    await darleUnTurno();

    const salida = await preparar(
      { servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') },
      { clienteId: ids.conocido, conversacionId: ids.conversacionConocido },
    );

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.turnos).toBeUndefined();
  });

  prueba('ya no anota ninguna mudanza, que era lo que hacía el freno (A18)', async () => {
    // **El candado de la decisión.** La mudanza de T52f se escribía justo acá:
    // era el instante en que el sistema interpretaba *"quiso otro horario
    // teniendo uno"* como *"se quiere mudar"*. Con el segundo turno permitido
    // esa lectura dejó de ser cierta —lo normal es que quiera otro turno, no
    // mover el que tiene— y el mismo ciclo ahora llega hasta la propuesta, así
    // que escribirla sería escribirla y borrarla en la misma llamada.
    await darleUnTurno();

    await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    expect(await mudanzaGuardada()).toBeNull();
  });

  prueba('un horario que la grilla no tiene sigue contestando que no existe (A2)', async () => {
    // RF-5.1 no se movió: la grilla contesta antes que nada y el turno vigente
    // ya no tiene nada que decir acá.
    await darleUnTurno();

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '13:00') });

    expect(salida.resultado).toBe('SLOT_NO_VALIDO');
  });

  prueba('y el ocupado ahora ofrece alternativas en vez de frenar', async () => {
    // **La asimetría de A2 se fue sola, como estaba anotado.** `OCUPADO` no
    // subía con la grilla porque su respuesta son alternativas para un segundo
    // turno que el cliente no podía sacar. Ahora lo puede sacar, así que las
    // alternativas son la respuesta correcta y no hace falta subir nada: sin
    // freno en el medio, el pedido llega solo hasta la rama que las ofrece.
    await darleUnTurno();
    await ocupar([enFunes(MARTES, '14:00')]);

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    expect(salida.resultado).toBe('SLOT_OCUPADO');
    if (salida.resultado !== 'SLOT_OCUPADO') return;
    expect(salida.horarios.length).toBeGreaterThan(0);
  });
});

/**
 * RF-2.6: el que se arrepiente después de que se le canceló el viejo (A13, D9).
 *
 * El borde que abrió A12. Ahora la cancelación del viejo sale de una, así que
 * entre *"dale, movelo"* y *"uy, no, mejor dejame el de antes"* el turno viejo
 * **ya no existe** y su horario volvió al mundo. Lo que este bloque fija es que
 * el sistema no diga ninguna de las dos mentiras posibles: ni darlo por
 * recuperado sin mirar, ni darlo por perdido sin mirar. Lo que hay es un
 * horario como cualquier otro, con la única diferencia de que el mensaje sabe
 * que es **el suyo** y lo nombra así.
 *
 * El dato que lo hace posible es `mudanza.inicioViejo`, y es del sistema y no
 * una lectura del modelo, igual que todo lo demás de T52f.
 */
/**
 * **El tope de turnos futuros** (RF-7, A22).
 *
 * Es la primera duda abierta de RF-7 contestada: hasta A18 el límite era uno y
 * lo imponía el freno de `preparar_turno`; A18 lo sacó y quedó **ninguno**, así
 * que nada frenaba a alguien que reservara diez.
 *
 * **El aviso llega acá y el candado está en `confirmar_turno`**, que es la misma
 * repartija que la grilla usa desde T37: éste es el que le ahorra al cliente
 * elegir un horario para que después le digan que no, y el otro es el que
 * garantiza que no se escriba de más —entre el resumen y el sí puede entrar otro
 * turno por otro camino—.
 */
describe('el tope de turnos futuros (RF-7, A22)', () => {
  async function darleTurnos(cuantos: number) {
    const horas = ['09:00', '11:00', '15:00', '16:00', '17:00'];

    for (const hora of horas.slice(0, cuantos)) {
      await prisma.turno.create({
        data: {
          barberiaId: ids.barberia,
          clienteId: ids.cliente,
          servicioId: ids.corte,
          inicio: new Date(enFunes(SABADO, hora)),
          fin: new Date(new Date(enFunes(SABADO, hora)).getTime() + 40 * 60 * 1000),
          precio: PRECIO_CORTE,
        },
      });
    }
  }

  async function conTope(tope: number) {
    await prisma.barberia.update({
      where: { id: ids.barberia },
      data: { maxTurnosFuturos: tope },
    });
  }

  prueba('con el tope alcanzado no prepara nada', async () => {
    await conTope(3);
    await darleTurnos(3);

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    expect(salida.resultado).toBe('TOPE_DE_TURNOS');
  });

  prueba('y no deja ninguna propuesta: no hay nada que confirmar', async () => {
    // Si quedara guardada, un "dale" posterior la tomaría y el candado de
    // `confirmar_turno` sería lo único entre el cliente y un cuarto turno.
    await conTope(3);
    await darleTurnos(3);

    await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    expect(await propuestaGuardada()).toBeNull();
  });

  prueba('la salida dice cuáles tiene y cuál es el tope, para que el mensaje lo diga', async () => {
    // Las dos cosas que el texto necesita: el número —para explicar por qué
    // no— y los turnos con día y hora (RF-7.3), para que pueda elegir cuál
    // cancelar sin tener que preguntar cuáles tiene.
    await conTope(3);
    await darleTurnos(3);

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    if (salida.resultado !== 'TOPE_DE_TURNOS') throw new Error(salida.resultado);
    expect(salida.tope).toBe(3);
    expect(salida.turnos.map((turno) => turno.hora)).toEqual(['09:00', '11:00', '15:00']);
  });

  prueba('justo debajo del tope sí prepara: el borde todavía entra', async () => {
    await conTope(3);
    await darleTurnos(2);

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    expect(salida.resultado).toBe('ok');
    expect(await propuestaGuardada()).not.toBeNull();
  });

  prueba('el tope sale de la barbería y no del código: con uno, uno ya frena', async () => {
    // **RNF-3 y principio 5.** Es el test que falla el día que alguien escriba
    // el número en `src/`: con el tope en 1 el comportamiento vuelve a ser el
    // de la 001, y sin tocar una línea de código.
    await conTope(1);
    await darleTurnos(1);

    expect(
      (await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') })).resultado,
    ).toBe('TOPE_DE_TURNOS');
  });

  prueba('y con el tope en cinco, tres no frenan', async () => {
    await conTope(5);
    await darleTurnos(3);

    expect(
      (await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') })).resultado,
    ).toBe('ok');
  });

  prueba('los turnos de otro cliente no cuentan para su tope', async () => {
    // El `where` de la lectura lleva el cliente, igual que todas las de A17.
    await conTope(1);
    await prisma.turno.create({
      data: {
        barberiaId: ids.barberia,
        clienteId: ids.conocido,
        servicioId: ids.corte,
        inicio: new Date(enFunes(SABADO, '09:00')),
        fin: new Date(new Date(enFunes(SABADO, '09:00')).getTime() + 40 * 60 * 1000),
        precio: PRECIO_CORTE,
      },
    });

    expect(
      (await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') })).resultado,
    ).toBe('ok');
  });
});

/**
 * **Dos turnos que se solapan** (RF-7, A23).
 *
 * La tercera duda abierta de RF-7, y la agenda ya la tenía contestada por el
 * lado que importa: `BloqueOcupado` tiene su índice único por barbería y
 * horario, así que dos turnos en el mismo bloque **no se pueden escribir**. Lo
 * que faltaba era el mensaje. Hasta acá el cliente que pedía la hora de su
 * propio turno leía *"justo me lo ganaron"*, que es falso dos veces: no se lo
 * ganó nadie, y lo que ocupa esa hora es suyo.
 *
 * **El caso nació con A18.** Mientras tener un turno frenaba el segundo, pedir
 * la hora del propio no llegaba nunca hasta esta rama: contestaba el freno.
 * Desde que el freno se fue, llega.
 *
 * **Quién ocupa el bloque lo contesta `BloqueOcupado.turnoId`, y no una cuenta
 * de duraciones.** Es la misma fila que hizo decir "ocupado", así que las dos
 * respuestas no se pueden contradecir. Con `duracionMin` habría que suponer que
 * los bloques de un servicio son `ceil(duración / bloque)`, y el barbero puede
 * declarar dos bloques para cuarenta minutos.
 */
describe('dos turnos que se solapan (RF-7, A23)', () => {
  /** Un turno suyo de verdad: la fila y los bloques que ocupa en la agenda. */
  async function darleUnTurno(hora: string, sobre: { de?: string; bloques?: number } = {}) {
    const inicio = new Date(enFunes(MARTES, hora));
    const turno = await prisma.turno.create({
      data: {
        barberiaId: ids.barberia,
        clienteId: sobre.de ?? ids.cliente,
        servicioId: ids.corte,
        inicio,
        fin: new Date(inicio.getTime() + 40 * 60 * 1000),
        precio: PRECIO_CORTE,
      },
    });

    await prisma.bloqueOcupado.createMany({
      data: Array.from({ length: sobre.bloques ?? 1 }, (_, k) => ({
        barberiaId: ids.barberia,
        inicio: new Date(inicio.getTime() + k * 40 * 60 * 1000),
        turnoId: turno.id,
      })),
    });

    return turno;
  }

  prueba('pedir la hora del turno que ya tiene no es "me lo ganaron"', async () => {
    await darleUnTurno('14:00');

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    expect(salida.resultado).toBe('SE_PISA_CON_EL_SUYO');
  });

  prueba('y la salida dice cuál es el turno que está en el medio (RF-7.3)', async () => {
    // Sin esto el mensaje no se puede escribir: *"se te pisa con uno que
    // tenés"* sin decir con cuál le deja al cliente el mismo trabajo que antes.
    await darleUnTurno('14:00');

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    if (salida.resultado !== 'SE_PISA_CON_EL_SUYO') throw new Error(salida.resultado);
    expect(salida.turno.fecha).toBe(MARTES);
    expect(salida.turno.hora).toBe('14:00');
    expect(salida.turno.servicio.nombre).toBe('Corte de pelo');
  });

  prueba('ofrece alternativas igual: ningún "no" se va solo', async () => {
    await darleUnTurno('14:00');

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    if (salida.resultado !== 'SE_PISA_CON_EL_SUYO') throw new Error(salida.resultado);
    expect(salida.horarios.length).toBeGreaterThan(0);
    // Y nunca la que se pisa: esa hora no está libre para nadie.
    expect(salida.horarios.map((horario) => horario.hora)).not.toContain('14:00');
  });

  prueba('y borra la propuesta anterior, como todo camino que no propone', async () => {
    await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '15:20') });
    await darleUnTurno('14:00');

    await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    expect(await propuestaGuardada()).toBeNull();
  });

  prueba('el solapamiento parcial también: alcanza con que se pise un bloque', async () => {
    // **El caso que una comparación de horas de inicio no ve.** El turno suyo
    // es a las 10:00 y lo que pide arranca a las 09:20: el primer bloque está
    // libre y el segundo es el suyo (RF-2.7).
    await darleUnTurno('10:00');

    const salida = await preparar({ servicio_id: ids.tintura, inicio: enFunes(MARTES, '09:20') });

    if (salida.resultado !== 'SE_PISA_CON_EL_SUYO') throw new Error(salida.resultado);
    expect(salida.turno.hora).toBe('10:00');
  });

  prueba('con varios turnos nombra el que se pisa, no el primero que tiene', async () => {
    // **El turno que está en el medio y no uno cualquiera suyo.** Con el tope
    // en tres puede tener dos por delante, así que *"se te pisa con un turno
    // que tenés"* tiene que señalar el de esa hora: nombrar el más próximo le
    // haría cancelar el que no era.
    await darleUnTurno('09:20');
    await darleUnTurno('14:00');

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    if (salida.resultado !== 'SE_PISA_CON_EL_SUYO') throw new Error(salida.resultado);
    expect(salida.turno.hora).toBe('14:00');
  });

  prueba('el turno de otro cliente sigue siendo ocupado y no suyo', async () => {
    // El aislamiento de siempre: quién ocupa esa hora no es asunto suyo, y
    // decirle que es su turno sería contarle que otro tiene uno.
    await darleUnTurno('14:00', { de: ids.conocido });

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    expect(salida.resultado).toBe('SLOT_OCUPADO');
  });

  prueba('la ocupación externa también sigue siendo ocupado', async () => {
    // Fresha o el propio barbero, que entran sin `turnoId` (spec 003): ahí sí
    // *"justo me lo ganaron"* es la verdad.
    await ocupar([enFunes(MARTES, '14:00')]);

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    expect(salida.resultado).toBe('SLOT_OCUPADO');
  });

  prueba('tener turnos no alcanza: lo que decide es cuál ocupa ese bloque', async () => {
    // El que tiene un turno a las 09:20 y pide las 14:00, que se las ganó
    // alguien de afuera, lee lo mismo que cualquiera.
    await darleUnTurno('09:20');
    await ocupar([enFunes(MARTES, '14:00')]);

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    expect(salida.resultado).toBe('SLOT_OCUPADO');
  });
});

/**
 * El cambio que queda anotado cuando el turno que pisa es suyo (RF-2.1, A24).
 *
 * **Es el productor que A18 dejó sin reemplazo.** La mudanza de T52f se
 * escribía en la rama del freno —*"quiso otro horario teniendo uno"* leído como
 * *"se quiere mudar"*—, y RF-7.2 sacó esa rama porque esa lectura dejó de ser
 * cierta: con el segundo turno permitido, lo normal es que quiera otro turno.
 * Queda **un** caso donde sigue siendo literal, y es el que A23 aisló: el
 * horario que pidió lo ocupa un turno **suyo**. Ahí su propio turno es lo único
 * que se interpone, que es palabra por palabra lo que la mudanza guarda —*"el
 * turno que quiso cuando ya tenía uno, y cuál se lo bloqueaba"*—.
 *
 * Lo que eso le compra al cliente es el paso que A12 sacó: si pide que le
 * cancelen ese turno y no hay cargo, se cancela sin volver a preguntarle, y el
 * mensaje de la cancelación le ofrece el horario nuevo (RF-2.1, RF-2.4).
 */
describe('el cambio que queda anotado (RF-2.1, A24)', () => {
  /** Un turno suyo con los bloques que de verdad ocupa en la agenda. */
  async function suTurnoDe(hora: string, bloques = 1) {
    const inicio = new Date(enFunes(MARTES, hora));
    const turno = await prisma.turno.create({
      data: {
        barberiaId: ids.barberia,
        clienteId: ids.cliente,
        servicioId: ids.corte,
        inicio,
        fin: new Date(inicio.getTime() + bloques * 40 * 60 * 1000),
        precio: PRECIO_CORTE,
      },
    });

    await prisma.bloqueOcupado.createMany({
      data: Array.from({ length: bloques }, (_, k) => ({
        barberiaId: ids.barberia,
        inicio: new Date(inicio.getTime() + k * 40 * 60 * 1000),
        turnoId: turno.id,
      })),
    });

    return turno;
  }

  prueba('el horario que pisa un turno suyo queda anotado como cambio', async () => {
    const suyo = await suTurnoDe('14:00');

    await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    const anotado = await mudanzaGuardada();
    expect(anotado).not.toBeNull();
    expect(anotado?.servicioId).toBe(ids.corte);
    expect(anotado?.inicio).toBe(new Date(enFunes(MARTES, '14:00')).toISOString());
    expect(anotado?.turnoId).toBe(suyo.id);
  });

  prueba('con el horario que suelta, que es el del turno y no el que pidió', async () => {
    // RF-2.6 lo necesita: el arrepentido —*"mejor dejame el de antes"*— se
    // reconoce por `inicioViejo`, y cuando lo que se pisa es el segundo bloque
    // el turno empieza antes que la hora pedida. Guardar la pedida dejaría al
    // que vuelve atrás sin que nadie le reconozca el horario.
    const suyo = await suTurnoDe('15:20', 2);

    await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '16:00') });

    const anotado = await mudanzaGuardada();
    expect(anotado?.turnoId).toBe(suyo.id);
    expect(anotado?.inicioViejo).toBe(new Date(enFunes(MARTES, '15:20')).toISOString());
    expect(anotado?.inicio).toBe(new Date(enFunes(MARTES, '16:00')).toISOString());
  });

  prueba('y en la primera mitad: el turno viejo todavía está en pie', async () => {
    // **La mitad es el dato que A24 agrega.** El productor viejo anotaba
    // siempre a un ciclo de la cancelación; éste anota con el turno entero y
    // puede no cancelarse nunca. El bloque del prompt dice *"el turno que tenía
    // ya se canceló"*, y eso acá todavía no pasó.
    await suTurnoDe('14:00');

    await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    expect((await mudanzaGuardada())?.viejoCancelado).toBe(false);
  });

  prueba('el nombre del tercero viaja, como en la propuesta (RF-3.7)', async () => {
    await suTurnoDe('14:00');

    await preparar({
      servicio_id: ids.corte,
      inicio: enFunes(MARTES, '14:00'),
      nombre_tercero: 'Benja',
    });

    expect((await mudanzaGuardada())?.nombreTercero).toBe('Benja');
  });

  prueba('el horario que ocupa otro no anota ningún cambio', async () => {
    // El candado de T52f que A4 volvió a defender: *"una cancelación que no es
    // mudanza no ofrece nada"*. Si esto anotara, cualquier cancelación
    // posterior le ofrecería preparar un horario que nunca pidió mover —y
    // encima se la cancelaría sin preguntar, que es lo que A12 ató a este
    // mismo dato—.
    await ocupar([enFunes(MARTES, '14:00')]);

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    expect(salida.resultado).toBe('SLOT_OCUPADO');
    expect(await mudanzaGuardada()).toBeNull();
  });

  prueba('tomar una de las alternativas cierra el cambio', async () => {
    // El que elige otro horario de la lista no se está mudando: se está
    // sacando el turno que quería. La propuesta cierra el círculo sola y una
    // mudanza viva le ofrecería después un horario que ya no pidió.
    await suTurnoDe('14:00');
    await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });
    expect(await mudanzaGuardada()).not.toBeNull();

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '15:20') });

    expect(salida.resultado).toBe('ok');
    expect(await mudanzaGuardada()).toBeNull();
  });
});

describe('el que se arrepiente del cambio (RF-2.6, A13)', () => {
  /** El cambio que el cliente ya aceptó: soltó el martes a las 14:00. */
  function elCambioAceptado(sobre: Partial<MudanzaPendiente> = {}): MudanzaPendiente {
    return {
      servicioId: ids.corte,
      inicio: new Date(enFunes(SABADO, '10:00')),
      nombreTercero: null,
      turnoId: 'trn-el-que-ya-se-cancelo',
      inicioViejo: new Date(enFunes(MARTES, '14:00')),
      // El arrepentido llega con el viejo ya cancelado: es la mitad que A13
      // mide, y el nombre del turno de arriba lo dice solo.
      viejoCancelado: true,
      expiraEn: new Date(AHORA.getTime() + 60 * 60 * 1000),
      ...sobre,
    };
  }

  prueba('si el horario que soltó sigue libre, vuelve marcado como suyo', async () => {
    const salida = await preparar(
      { servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') },
      { mudanza: elCambioAceptado() },
    );

    expect(salida.resultado).toBe('ok');
    if (salida.resultado !== 'ok') return;
    expect(salida.vuelveAlViejo).toBe(true);
    // Y sigue siendo una propuesta: recuperarlo no lo reserva. Que el horario
    // estuviera libre hace un segundo no es un turno (RF-3.6).
    expect(salida.propuesta.hora).toBe('14:00');
    expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(0);
  });

  prueba('si lo tomó otro en el medio, no se da por recuperado', async () => {
    // **El caso que la tarea pide textual.** Entre la cancelación y el
    // arrepentimiento ese horario volvió al mundo, y lo pudo agarrar
    // cualquiera —incluso Fresha, que escribe en el mismo calendario y entra
    // por `BloqueOcupado` cuando la relectura lo trae—. La respuesta no es la
    // de siempre: lo que mira es la agenda, no la memoria.
    await ocupar([enFunes(MARTES, '14:00')]);

    const salida = await preparar(
      { servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') },
      { mudanza: elCambioAceptado() },
    );

    expect(salida.resultado).toBe('SLOT_OCUPADO');
    if (salida.resultado !== 'SLOT_OCUPADO') return;
    expect(salida.vuelveAlViejo).toBe(true);
    // Y no lo deja sin salida: las alternativas son las de siempre.
    expect(salida.horarios.length).toBeGreaterThan(0);
  });

  prueba('otro horario cualquiera no es una vuelta atrás', async () => {
    // El que después de cancelar elige un tercer horario está eligiendo, no
    // arrepintiéndose. Decirle *"ese sigue libre"* sobre un horario que nunca
    // tuvo es contarle una historia que no pasó.
    const salida = await preparar(
      { servicio_id: ids.corte, inicio: enFunes(MARTES, '15:20') },
      { mudanza: elCambioAceptado() },
    );

    expect(salida.resultado).toBe('ok');
    if (salida.resultado !== 'ok') return;
    expect(salida.vuelveAlViejo).toBe(false);
  });

  prueba('sin cambio a medio hacer, el mismo horario no se marca', async () => {
    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    expect(salida.resultado).toBe('ok');
    if (salida.resultado !== 'ok') return;
    expect(salida.vuelveAlViejo).toBe(false);
  });

  prueba('un cambio vencido no vuelve nada atrás', async () => {
    // Mismo criterio que la propuesta y que `mudanzaDelTurno`: el que escribe
    // al otro día pidiendo ese horario está sacando un turno nuevo.
    const salida = await preparar(
      { servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') },
      { mudanza: elCambioAceptado({ expiraEn: new Date(AHORA.getTime() - 1) }) },
    );

    expect(salida.resultado).toBe('ok');
    if (salida.resultado !== 'ok') return;
    expect(salida.vuelveAlViejo).toBe(false);
  });

  prueba('al volver atrás, el cambio se cierra: no queda mudanza viva', async () => {
    // Si quedara, la próxima cancelación le ofrecería preparar el horario al
    // que ya decidió no mudarse.
    await preparar(
      { servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') },
      { mudanza: elCambioAceptado() },
    );

    expect(await mudanzaGuardada()).toBeNull();
  });
});

/**
 * RF-5.1: la hora que no existe se dice que no existe, **antes** de cualquier
 * pregunta sobre el turno que ya tiene (A2, D6).
 *
 * El defecto medido el 2026-11-21: el cliente pidió las 20:00 de un viernes
 * —que en esa agenda no existen, lo último es 18:40— y leyó *"Ya tenés turno
 * para Corte de pelo el martes a las 18:00. ¿Lo querés cambiar por este?"*. Una
 * pregunta sobre cambiar su turno **por un horario que no existe**.
 *
 * **Sube solo la grilla, y la asimetría es el punto de este bloque.**
 * `revisarInicio` devuelve en una sola llamada los motivos de grilla y el
 * `OCUPADO`, así que *"subir la validación"* no era una sola cosa. Sube
 * `fuera_de_la_grilla` y `fuera_de_la_ventana`, que es lo que RF-5.1 pide
 * textualmente —*"decírselo y ofrecerle lo que sí hay"*—; **no** sube `OCUPADO`,
 * porque ahí la respuesta es una lista de alternativas para un segundo turno que
 * hoy el cliente no puede sacar, que es lo que el test de arriba defiende desde
 * T37. Y **no** sube el `inicio` ilegible, por el mismo motivo y porque un
 * instante que no se puede leer no es *"una hora en la que la barbería no
 * atiende"*: no es una hora.
 *
 * La asimetría se va sola en la fase 3: cuando RF-7 permita más de un turno,
 * ofrecer alternativas pasa a ser la respuesta correcta y `OCUPADO` puede subir.
 */
describe('la hora que no existe le gana al turno vigente (RF-5.1, A2)', () => {
  async function darleUnTurno(inicio = enFunes(SABADO, '10:00')) {
    return prisma.turno.create({
      data: {
        barberiaId: ids.barberia,
        clienteId: ids.cliente,
        servicioId: ids.corte,
        inicio: new Date(inicio),
        fin: new Date(new Date(inicio).getTime() + 40 * 60 * 1000),
        precio: PRECIO_CORTE,
      },
    });
  }

  prueba('una hora que el día no tiene: el recorrido del 2026-11-21', async () => {
    // Las 20:00 de un martes, con el último turno del día a las 19:20. Es el
    // caso medido, con la agenda de este fixture en vez de la del piloto.
    await darleUnTurno();

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '20:00') });

    expect(salida.resultado).toBe('SLOT_NO_VALIDO');
    if (salida.resultado !== 'SLOT_NO_VALIDO') return;
    expect(salida.porque).toBe('fuera_de_la_grilla');
  });

  prueba('y el corpus del juez fija lo mismo, que es por donde se despegó', async () => {
    // El agujero que obligó a la mudanza del 2026-12-21: `situaciones.ts` fija
    // la salida **a mano** y `moldeDeHoy` compone sobre ella, así que cuando A2
    // cambió el orden el corpus siguió midiendo el mensaje viejo durante tres
    // días sin que un solo test se pusiera rojo —R2 había anotado que se iba a
    // poner—. Acá es donde se entera, porque acá corre el ejecutor de verdad.
    //
    // Se comparan los **resultados** y no los textos: la agenda de este fixture
    // no es la del piloto —acá el último del martes es 19:20—, así que los
    // horarios que se ofrecen son otros. Lo que tiene que coincidir es por qué
    // rama sale, que es justamente lo que se desincronizó.
    const delCorpus = SITUACIONES.find((s) => s.id === 'hora-que-no-existe');
    if (delCorpus === undefined) throw new Error('el corpus perdió `hora-que-no-existe`');

    await darleUnTurno();

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '20:00') });

    expect(moldeDeHoy(delCorpus).resultado).toBe(salida.resultado);
  });

  prueba('la pausa del mediodía también, teniendo turno', async () => {
    await darleUnTurno();

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '13:00') });

    expect(salida.resultado).toBe('SLOT_NO_VALIDO');
    if (salida.resultado !== 'SLOT_NO_VALIDO') return;
    expect(salida.porque).toBe('fuera_de_la_grilla');
  });

  prueba('fuera de la ventana de reserva, teniendo turno', async () => {
    await darleUnTurno();

    const salida = await preparar({
      servicio_id: ids.corte,
      inicio: enFunes('2026-11-10', '09:20'),
    });

    expect(salida.resultado).toBe('SLOT_NO_VALIDO');
    if (salida.resultado !== 'SLOT_NO_VALIDO') return;
    expect(salida.porque).toBe('fuera_de_la_ventana');
  });

  prueba('y le ofrece lo que sí hay, que es la otra mitad del requisito', async () => {
    // RF-5.1 pide las dos cosas: decirle que no existe **y** ofrecerle lo que
    // hay. Un `SLOT_NO_VALIDO` con la lista vacía cumpliría la mitad.
    await darleUnTurno();

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '13:00') });

    if (salida.resultado !== 'SLOT_NO_VALIDO') throw new Error('se esperaba SLOT_NO_VALIDO');
    expect(salida.horarios.length).toBeGreaterThan(0);
  });

  prueba('la hora de al lado se anota igual que sin turno vigente (T52d)', async () => {
    // El mensaje que la propone no lista las alternativas, así que el sistema
    // tiene que saber que prometió esa hora: sin esto el atajo del botón no la
    // puede cotejar. No había motivo para que el cliente con turno la perdiera.
    await darleUnTurno();

    await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '13:00') });

    expect(await horariosGuardados()).not.toBeNull();
  });

  prueba('el ocupado no subió, y con A18 ya no hace falta que suba', async () => {
    // **El candado de la asimetría, al día siguiente.** `OCUPADO` se quedó
    // abajo porque su respuesta son alternativas, y mientras el turno vigente
    // frenaba eran alternativas para un segundo turno que el cliente no podía
    // sacar. RF-7.2 sacó el freno: ahora el pedido baja solo hasta la rama que
    // las ofrece y el resultado es el correcto **sin haber movido la llamada**.
    await darleUnTurno();
    await ocupar([enFunes(MARTES, '14:00')]);

    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

    expect(salida.resultado).toBe('SLOT_OCUPADO');
  });

  prueba('un inicio ilegible tampoco subió: no es una hora', async () => {
    // Un instante que no se puede leer es un error del modelo, no un pedido del
    // cliente. Sigue contestándose abajo, con las alternativas sin preferencia,
    // y desde A18 ése es el resultado que ve el cliente con turno y sin turno.
    await darleUnTurno();

    const salida = await preparar({ servicio_id: ids.corte, inicio: 'el viernes a la tarde' });

    expect(salida.resultado).toBe('SLOT_NO_VALIDO');
    if (salida.resultado !== 'SLOT_NO_VALIDO') return;
    expect(salida.porque).toBe('fuera_de_la_grilla');
  });

  prueba('sin turno vigente nada de esto cambia', async () => {
    // El reorden no puede haberle movido el piso al cliente sin turno: es el
    // camino que ya andaba y el que más tests tiene.
    const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '13:00') });

    expect(salida.resultado).toBe('SLOT_NO_VALIDO');
    if (salida.resultado !== 'SLOT_NO_VALIDO') return;
    expect(salida.porque).toBe('fuera_de_la_grilla');
  });
});

describe('el servicio y el aislamiento entre barberías', () => {
  prueba('un servicio que no existe', async () => {
    const salida = await preparar({
      servicio_id: '11111111-1111-1111-1111-111111111111',
      inicio: enFunes(MARTES, '14:00'),
    });

    expect(salida.resultado).toBe('SERVICIO_INEXISTENTE');
  });

  prueba('un servicio de otra barbería, ni con el id exacto', async () => {
    const salida = await preparar({ servicio_id: ids.deLaOtra, inicio: enFunes(MARTES, '14:00') });

    expect(salida.resultado).toBe('SERVICIO_INEXISTENTE');
  });

  prueba('un servicio desactivado no se puede pedir', async () => {
    const salida = await preparar({ servicio_id: ids.apagado, inicio: enFunes(MARTES, '14:00') });

    expect(salida.resultado).toBe('SERVICIO_INEXISTENTE');
  });

  prueba('una barbería sin servicios activos avisa que falta configurar (RF-2.14)', async () => {
    const salida = await preparar(
      { servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') },
      {
        barberiaId: ids.vacia,
        clienteId: ids.clienteVacia,
        conversacionId: ids.conversacionVacia,
      },
    );

    expect(salida.resultado).toBe('NEGOCIO_SIN_CONFIGURAR');
  });

  prueba('un servicio sin horarios cargados, también', async () => {
    const salida = await preparar({
      servicio_id: ids.sinHorarios,
      inicio: enFunes(MARTES, '14:00'),
    });

    expect(salida.resultado).toBe('NEGOCIO_SIN_CONFIGURAR');
  });

  prueba('la barbería que no existe corta, no devuelve un código', async () => {
    // Llegar acá con una barbería inexistente es un bug nuestro: lo resolvió el
    // webhook. Que tire es lo que lo registra como ERROR_INTERNO (RNF-2).
    await expect(
      preparar(
        { servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') },
        { barberiaId: '22222222-2222-2222-2222-222222222222' },
      ),
    ).rejects.toThrow();
  });
});

describe('los parámetros de agenda salen de la barbería, no del código', () => {
  prueba('la anticipación mínima', async () => {
    // Son las 08:00 del martes. Con 60 minutos de anticipación las 09:20 entran;
    // con 180 ya no, y sin tocar una línea de código.
    expect(
      (await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '09:20') })).resultado,
    ).toBe('ok');

    await prisma.barberia.update({
      where: { id: ids.barberia },
      data: { anticipacionMinimaMin: 180 },
    });

    try {
      const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '09:20') });

      if (salida.resultado !== 'SLOT_NO_VALIDO') throw new Error('se esperaba SLOT_NO_VALIDO');
      expect(salida.porque).toBe('fuera_de_la_ventana');
    } finally {
      await prisma.barberia.update({
        where: { id: ids.barberia },
        data: { anticipacionMinimaMin: 60 },
      });
    }
  });

  prueba('la ventana de reserva', async () => {
    expect(
      (await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES_QUE_VIENE, '09:20') }))
        .resultado,
    ).toBe('ok');

    await prisma.barberia.update({
      where: { id: ids.barberia },
      data: { ventanaReservaDias: 3 },
    });

    try {
      const salida = await preparar({
        servicio_id: ids.corte,
        inicio: enFunes(MARTES_QUE_VIENE, '09:20'),
      });

      if (salida.resultado !== 'SLOT_NO_VALIDO') throw new Error('se esperaba SLOT_NO_VALIDO');
      expect(salida.porque).toBe('fuera_de_la_ventana');
    } finally {
      await prisma.barberia.update({
        where: { id: ids.barberia },
        data: { ventanaReservaDias: 14 },
      });
    }
  });

  prueba('la zona horaria', async () => {
    // El mismo instante en otra zona es otra hora local, y entonces otro
    // renglón de la grilla. Las 14:00 de Funes son las 18:00 en Madrid.
    await prisma.barberia.update({
      where: { id: ids.barberia },
      data: { zonaHoraria: 'Europe/Madrid' },
    });

    try {
      const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

      expect(salida.resultado).toBe('SLOT_NO_VALIDO');
    } finally {
      await prisma.barberia.update({
        where: { id: ids.barberia },
        data: { zonaHoraria: FUNES },
      });
    }
  });

  prueba('y la hora del resumen se lee en esa zona, no en la de Funes', async () => {
    // El de arriba nunca llega al resumen: el pedido se rechaza antes. Pero la
    // zona viaja dos veces —una para validar y otra para mostrar— y una zona
    // fija en el código se vería igual que la de la base mientras la barbería
    // esté en Funes. Acá el martes a las 14:00 UTC son las 16:00 de Madrid, que
    // es un renglón de la grilla, y las 11:00 de Funes, que no lo es.
    await prisma.barberia.update({
      where: { id: ids.barberia },
      data: { zonaHoraria: 'Europe/Madrid' },
    });

    try {
      const salida = await preparar({
        servicio_id: ids.corte,
        inicio: new Date(`${MARTES}T14:00:00.000Z`).toISOString(),
      });

      if (salida.resultado !== 'ok') throw new Error(`se esperaba ok y llegó ${salida.resultado}`);
      expect(salida.propuesta.hora).toBe('16:00');
      expect(salida.propuesta.fecha).toBe(MARTES);
    } finally {
      await prisma.barberia.update({
        where: { id: ids.barberia },
        data: { zonaHoraria: FUNES },
      });
    }
  });

  prueba('la dirección', async () => {
    // Que salga de la base y no de una constante que hoy coincide con el piloto.
    await prisma.barberia.update({
      where: { id: ids.barberia },
      data: { direccion: 'Mitre 450, Rosario' },
    });

    try {
      const salida = await preparar({ servicio_id: ids.corte, inicio: enFunes(MARTES, '14:00') });

      if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
      expect(salida.propuesta.direccion).toBe('Mitre 450, Rosario');
    } finally {
      await prisma.barberia.update({
        where: { id: ids.barberia },
        data: { direccion: DIRECCION },
      });
    }
  });
});

describe('leApuntaba: solo el que le erró a la grilla (T52d)', () => {
  const PARAMETROS = {
    zonaHoraria: FUNES,
    bloqueMinutos: 40,
    ventanaReservaDias: 14,
    anticipacionMinimaMin: 60,
    maxOfrecidos: 3,
  };

  const NUEVE_VEINTE = {
    inicio: aUtc(MARTES, '09:20', FUNES),
    fecha: MARTES,
    hora: '09:20',
  };

  function conPorque(porque: 'fuera_de_la_grilla' | 'fuera_de_la_ventana') {
    return leApuntaba({
      pedido: aUtc(MARTES, '09:30', FUNES),
      pedida: '09:30',
      porque,
      alternativas: [NUEVE_VEINTE],
      parametros: PARAMETROS,
    });
  }

  it('con la hora fuera de la grilla, propone el de al lado', () => {
    expect(conPorque('fuera_de_la_grilla')?.horario.hora).toBe('09:20');
  });

  it('fuera de la ventana no propone nada, aunque haya uno al lado', () => {
    // El guardia se prueba acá porque con la grilla del piloto la combinación no
    // se puede armar contra la base: una hora que no está declarada sale por
    // `fuera_de_la_grilla` antes de que la ventana opine. Pero con otra grilla
    // sí pasa —un barbero que abre 08:00 y una anticipación de una hora— y ahí
    // *"a las 08:30 no arranco"* sería mentira: arranca, pero para hoy ya no
    // llega. Ese mensaje es otro.
    expect(conPorque('fuera_de_la_ventana')).toBeNull();
  });
});

describe('preferenciaDeAlternativas: a qué se acercan las alternativas', () => {
  const local = { fecha: '2026-11-10', hora: '16:00' };

  it('fuera de la grilla se acerca al día y a la hora que pidió', () => {
    expect(preferenciaDeAlternativas(local, 'fuera_de_la_grilla')).toEqual({
      fecha_preferida: '2026-11-10',
      hora_preferida: '16:00',
    });
  });

  it('fuera de la ventana se acerca solo a la hora', () => {
    // La fecha que pidió está más allá de la ventana: pedir alternativas de ese
    // día es pedir lo que no se puede ofrecer. La hora sí sirve, porque es a la
    // hora que puede venir.
    expect(preferenciaDeAlternativas(local, 'fuera_de_la_ventana')).toEqual({
      hora_preferida: '16:00',
    });
  });
});
