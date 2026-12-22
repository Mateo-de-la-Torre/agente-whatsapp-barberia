import 'dotenv/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prepararTurno } from '../../../src/agent/executors/preparar-turno';
import { cancelarTurnoDelCliente } from '../../../src/agent/executors/cancelar-turno';
import {
  confirmarTurno,
  type VerificarEnElCalendario,
} from '../../../src/agent/executors/confirmar-turno';
import { componer } from '../../../src/messages/compose';
import { abrirConversacion } from '../../../src/conversation/state';
import { crearTurno } from '../../../src/domain/booking';
import { aUtc } from '../../../src/domain/time';

/**
 * El recorrido completo de una mudanza (T52f), contra la base de verdad.
 *
 * **Ninguna unidad suelta habría mostrado el fallo.** El 2026-11-14 el cliente
 * pidió pasar su turno del martes al viernes y terminó sin ninguno: los cuatro
 * pasos salieron bien por separado y lo que se rompió fue la cadena, porque
 * entre cancelar y preparar hay un turno de conversación entero y la intención
 * vivía solo adentro del modelo.
 *
 * Por eso este archivo prueba la **secuencia** —preparar, avisar, cancelar,
 * preparar, confirmar— y mira después de cada paso qué turnos tiene el cliente
 * y qué le dice el mensaje.
 *
 * Reloj fijo: martes 2026-10-20, 08:00 en Funes.
 */

const prisma = new PrismaClient();
let hayBase = false;

const PREFIJO = 'test-mudanza-';
const marca = `${PREFIJO}${Date.now()}`;

const FUNES = 'America/Argentina/Cordoba';
const AHORA = new Date('2026-10-20T11:00:00.000Z');
const MARTES = '2026-10-20';
const VIERNES = '2026-10-23';
const PRECIO = 17000;

const ids = { barberia: '', cliente: '', conversacion: '', corte: '' };

/**
 * El espejo del calendario: acá solo tiene que existir. Lo que esta secuencia
 * mira es qué turnos le quedan al cliente, y los jobs los prueban sus archivos.
 */
const ESPEJO_FALSO = {
  encolarCreacion: async () => undefined,
  encolarActualizacion: async () => undefined,
  encolarBorrado: async () => undefined,
};

/**
 * La verificación previa del calendario (C21): acá dice que está libre, que es
 * lo que hace falta para que la secuencia llegue hasta el final. Lo que decide
 * cada veredicto lo prueba `confirmar-turno.test.ts`.
 */
const CALENDARIO_LIBRE: VerificarEnElCalendario = async () => ({ veredicto: 'libre' });

function enFunes(fecha: string, hora: string): Date {
  return aUtc(fecha, hora, FUNES);
}

async function borrar(barberias: string[]) {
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
  await borrar(viejas.map((barberia) => barberia.id));

  ids.barberia = (
    await prisma.barberia.create({
      data: {
        nombre: 'La del test',
        telefono: `${marca}-negocio`,
        whatsappPhoneNumberId: `${marca}-negocio`,
        telefonoAdmin: `${marca}-admin`,
        direccion: 'Guayacán 2271, Funes',
        zonaHoraria: FUNES,
      },
    })
  ).id;

  ids.corte = (
    await prisma.servicio.create({
      data: {
        barberiaId: ids.barberia,
        nombre: 'Corte de pelo',
        nombreCorto: 'Corte de pelo',
        categoria: 'Cortes de pelo',
        precio: PRECIO,
        duracionMin: 40,
        bloques: 1,
        horarios: {
          create: [2, 3, 4, 5, 6].flatMap((diaSemana) =>
            ['10:00', '12:00', '14:00', '16:00'].map((hora) => ({ diaSemana, hora })),
          ),
        },
      },
    })
  ).id;

  ids.cliente = (
    await prisma.cliente.create({ data: { barberiaId: ids.barberia, telefono: `${marca}-c1` } })
  ).id;
  ids.conversacion = (
    await prisma.conversacion.create({
      data: { barberiaId: ids.barberia, clienteId: ids.cliente },
    })
  ).id;
}, 30000);

beforeEach(async () => {
  if (!hayBase) return;
  const where = { barberiaId: ids.barberia };
  await prisma.bloqueOcupado.deleteMany({ where });
  await prisma.turno.deleteMany({ where });
  await prisma.conversacion.updateMany({
    where,
    data: { propuesta: Prisma.DbNull, mudanza: Prisma.DbNull, horariosOfrecidos: Prisma.DbNull },
  });
});

afterAll(async () => {
  if (hayBase) await borrar([ids.barberia]);
  await prisma.$disconnect().catch(() => undefined);
});

function prueba(nombre: string, fn: () => Promise<void>) {
  it(nombre, async (ctx) => {
    if (!hayBase) ctx.skip('falta Postgres: levantalo con `docker compose up -d`');
    await fn();
  });
}

const contexto = () => ({
  barberiaId: ids.barberia,
  clienteId: ids.cliente,
  conversacionId: ids.conversacion,
  ahora: AHORA,
  // Sin cambio a medio hacer. El paso que lo necesita usa el helper de abajo,
  // que lo lee de la base (A12).
  mudanza: null,
});

/**
 * El contexto de cancelar, con el cambio aceptado leído del estado (A12).
 *
 * **Se lee de la base y no se arma a mano**, que es lo que hace de esto una
 * prueba de la cadena: la mudanza que mira el ejecutor es la que
 * `preparar_turno` escribió unos pasos antes, igual que la que le llega al
 * compositor. El despachador hace exactamente esto con `contexto.estado`.
 */
async function contextoDeCancelar() {
  return { ...contexto(), mudanza: (await elEstado()).mudanza };
}

/** Cuántos turnos por delante tiene el cliente. Es el número que importa. */
async function turnosActivos(): Promise<number> {
  return prisma.turno.count({
    where: { clienteId: ids.cliente, estado: 'confirmado', inicio: { gte: AHORA } },
  });
}

async function elEstado() {
  return abrirConversacion(
    prisma,
    { barberiaId: ids.barberia, clienteId: ids.cliente },
    { sesionNueva: false, ahora: AHORA },
  );
}

/** El texto que le llega al cliente, con el estado de la conversación puesto. */
async function textoDe(salida: Parameters<typeof componer>[0]): Promise<string> {
  const estado = await elEstado();

  return componer(salida, {
    ahora: AHORA,
    zonaHoraria: FUNES,
    ultimoMensajeDelCliente: 'lo quiero cambiar',
    ultimoQueLeyoElCliente: null,
    yaHuboOferta: false,
    mudanza: estado.mudanza,
  }).texto;
}

async function darleElDelMartes(hora = '16:00') {
  const creado = await crearTurno(prisma, {
    barberiaId: ids.barberia,
    clienteId: ids.cliente,
    servicioId: ids.corte,
    inicio: enFunes(MARTES, hora),
    duracionMin: 40,
    bloques: 1,
    bloqueMinutos: 40,
    precio: PRECIO,
  });
  if (!creado.ok) throw new Error('el fixture no pudo agendar');

  return creado.turno;
}

describe('la mudanza, de punta a punta (T52f)', () => {
  prueba('el cliente termina con el turno nuevo y sin el viejo', async () => {
    const viejo = await darleElDelMartes();
    expect(await turnosActivos()).toBe(1);

    // (1) Pide el viernes teniendo el martes. No se crea un segundo turno: se
    //     le informa, y **acá queda anotada la mudanza**.
    const pedido = await prepararTurno(prisma, contexto(), {
      servicio_id: ids.corte,
      inicio: enFunes(VIERNES, '12:00').toISOString(),
    });
    expect(pedido.resultado).toBe('YA_TIENE_TURNO');
    expect(await turnosActivos()).toBe(1);
    expect((await elEstado()).mudanza?.turnoId).toBe(viejo.id);

    // (2) **Y acá A12 sacó un paso.** Hasta el 2026-12-22 esta misma llamada
    //     devolvía `AVISO_DE_CANCELACION` —*"¿Te lo cancelo?"*— y hacía falta
    //     una tercera con `confirmado: true`. Con el cambio ya aceptado y sin
    //     cargo, cancela de una (RF-2.1). **Acá es donde el 2026-11-14 se
    //     terminó todo**, y sigue siendo el paso que hay que mirar.
    const cancelado = await cancelarTurnoDelCliente(
      prisma,
      await contextoDeCancelar(),
      { confirmado: false },
      ESPEJO_FALSO,
    );
    expect(cancelado.resultado).toBe('CANCELADO');
    expect(await turnosActivos()).toBe(0);

    // Y acá está el arreglo: en cero, sí, pero **no sin salida**. El mensaje
    // que el cliente lee ofrece el turno nuevo, y el estado se acuerda de
    // cuál es. Eso es lo que el 14 no existía.
    const mensaje = await textoDe(cancelado);
    expect(mensaje).toMatch(/¿Te preparo el .*12:00\?/);
    expect((await elEstado()).mudanza).not.toBeNull();

    // (4) El "sí" del cliente: el eslabón que faltaba.
    const nuevo = await prepararTurno(prisma, contexto(), {
      servicio_id: ids.corte,
      inicio: enFunes(VIERNES, '12:00').toISOString(),
    });
    expect(nuevo.resultado).toBe('ok');
    // La mudanza se cierra sola: ya no hay nada que recordar.
    expect((await elEstado()).mudanza).toBeNull();

    // (5) Y queda tomado.
    const confirmado = await confirmarTurno(
      prisma,
      {
        ...contexto(),
        clienteNombre: 'Mateo',
        propuesta: (await elEstado()).propuesta,
      },
      ESPEJO_FALSO,
      CALENDARIO_LIBRE,
    );
    expect(confirmado.resultado).toBe('ok');
    expect(await turnosActivos()).toBe(1);

    const final = await prisma.turno.findFirstOrThrow({
      where: { clienteId: ids.cliente, estado: 'confirmado' },
    });
    expect(final.inicio).toEqual(enFunes(VIERNES, '12:00'));
    expect(final.id).not.toBe(viejo.id);
  });

  prueba('el recorrido del 2026-11-21: pidio una hora imposible y despues una buena', async () => {
    // **El tramo que RF-2.5 nombra.** El 2026-11-21 a las 19:45:34 la
    // cancelacion salio pelada --*"Listo, cancele el turno: el martes a las
    // 18:00."*-- aunque el cliente habia elegido las 18:40 treinta y seis
    // segundos antes, y tuvo que escribir *"y tengo turno?"* tres minutos mas
    // tarde para que apareciera algo.
    //
    // Lo que lo destraba es A2: la primera hora, la imposible, ya no contesta
    // con una pregunta sobre cambiar el turno, asi que el cliente llega a
    // elegir una hora de verdad **sin haber dicho que si a nada**.
    const viejo = await darleElDelMartes();

    // (1) Las 20:00 de un viernes, que esta grilla no tiene. Antes de A2 esto
    //     contestaba YA_TIENE_TURNO; ahora dice que esa hora no existe.
    const imposible = await prepararTurno(prisma, contexto(), {
      servicio_id: ids.corte,
      inicio: enFunes(VIERNES, '20:00').toISOString(),
    });
    expect(imposible.resultado).toBe('SLOT_NO_VALIDO');

    // Y **no anota mudanza**, que es lo que su guardia siempre hizo bien:
    // prometer las 20:00 seria inventar disponibilidad.
    expect((await elEstado()).mudanza).toBeNull();
    expect(await turnosActivos()).toBe(1);

    // (2) Ahora si elige una que existe. Teniendo turno, esto no crea nada:
    //     informa, y **aca queda anotado el cambio**. Es el paso que el
    //     2026-11-21 no ocurrio.
    const buena = await prepararTurno(prisma, contexto(), {
      servicio_id: ids.corte,
      inicio: enFunes(VIERNES, '12:00').toISOString(),
    });
    expect(buena.resultado).toBe('YA_TIENE_TURNO');
    expect((await elEstado()).mudanza?.turnoId).toBe(viejo.id);

    // (3) La cancelacion, **con algo que ofrecer**: es RF-2.5 entero, el
    //     circulo lo cierra la hora que el cliente si eligio y no la que pidio
    //     primero. Un solo llamado desde A12: el aviso que iba en el medio se
    //     fue con RF-2.1, porque el cambio ya estaba aceptado y no hay cargo.
    const cancelado = await cancelarTurnoDelCliente(
      prisma,
      await contextoDeCancelar(),
      { confirmado: false },
      ESPEJO_FALSO,
    );
    expect(cancelado.resultado).toBe('CANCELADO');
    expect(await turnosActivos()).toBe(0);

    const mensaje = await textoDe(cancelado);
    expect(mensaje).toMatch(/¿Te preparo el .*12:00\?/);
    // Y no nombra la hora que no existia: eso seria prometer las 20:00.
    expect(mensaje).not.toContain('20:00');

    // (4) El si cierra el recorrido.
    const nuevo = await prepararTurno(prisma, contexto(), {
      servicio_id: ids.corte,
      inicio: enFunes(VIERNES, '12:00').toISOString(),
    });
    expect(nuevo.resultado).toBe('ok');
  });

  prueba('el recorrido del anexo: tres respuestas del cliente y no cuatro (A12)', async () => {
    // **El Hecho cuando de A12, contado como lo contó el builder.** El anexo de
    // la 002 mide el recorrido del 2026-11-21 de *"a las 4"* al turno
    // confirmado: **cuatro** preguntas y cuatro respuestas. El segundo *"si"*
    // iba a *"¿Te lo cancelo?"*, veinte segundos después del *"si"* a
    // *"¿Lo querés cambiar por este?"*. Ese es el que se va.
    //
    // **Son tres y no dos, y el que queda lo bendice la spec.** El
    // `CANCELADO` que ofrece el turno nuevo *"el builder lo da por bueno si se
    // saca el segundo"*: es la mudanza cerrando el círculo y cumple RF-2.4. Y
    // el resumen antes de tomarlo lo mantiene RF-2.3 con todas las letras.
    // Juntar esos dos sería otra tarea y otro requisito.
    const viejo = await darleElDelMartes();
    const contestaciones: string[] = [];

    // Pregunta 1: "¿Lo querés cambiar por este?"
    const pedido = await prepararTurno(prisma, contexto(), {
      servicio_id: ids.corte,
      inicio: enFunes(VIERNES, '12:00').toISOString(),
    });
    expect(pedido.resultado).toBe('YA_TIENE_TURNO');
    contestaciones.push('si');

    // Lo que antes era la pregunta 2 ya no pregunta: cancela.
    const cancelado = await cancelarTurnoDelCliente(
      prisma,
      await contextoDeCancelar(),
      { confirmado: false },
      ESPEJO_FALSO,
    );
    expect(cancelado.resultado).toBe('CANCELADO');
    expect(await turnosActivos()).toBe(0);

    // Pregunta 2 (era la 3): "¿Te preparo el del viernes a las 12:00?"
    expect(await textoDe(cancelado)).toMatch(/¿Te preparo el .*12:00\?/);
    contestaciones.push('si');

    const nuevo = await prepararTurno(prisma, contexto(), {
      servicio_id: ids.corte,
      inicio: enFunes(VIERNES, '12:00').toISOString(),
    });
    expect(nuevo.resultado).toBe('ok');

    // Pregunta 3 (era la 4): el resumen, que RF-2.3 mantiene.
    contestaciones.push('Confirmar');

    const confirmado = await confirmarTurno(
      prisma,
      { ...contexto(), clienteNombre: 'Mateo', propuesta: (await elEstado()).propuesta },
      ESPEJO_FALSO,
      CALENDARIO_LIBRE,
    );
    expect(confirmado.resultado).toBe('ok');

    expect(contestaciones).toEqual(['si', 'si', 'Confirmar']);
    expect(await turnosActivos()).toBe(1);
    const final = await prisma.turno.findFirstOrThrow({
      where: { clienteId: ids.cliente, estado: 'confirmado' },
    });
    expect(final.id).not.toBe(viejo.id);
  });

  prueba('el mismo recorrido con penalidad conserva su confirmacion y su monto', async () => {
    // **La otra mitad del Hecho cuando, y la que no se negocia** (RF-2.2). Con
    // cargo el cliente no confirma una cancelacion: confirma **plata**. Mismo
    // recorrido, mismo cambio aceptado, y la pregunta sigue ahi con el monto
    // adelante. Si esto cae, A12 se convirtio en cobrarle sin avisar (RNF-2).
    const viejo = await darleElDelMartes('10:00'); // a 2 horas: 50 %

    const pedido = await prepararTurno(prisma, contexto(), {
      servicio_id: ids.corte,
      inicio: enFunes(VIERNES, '12:00').toISOString(),
    });
    expect(pedido.resultado).toBe('YA_TIENE_TURNO');
    expect((await elEstado()).mudanza?.turnoId).toBe(viejo.id);

    const aviso = await cancelarTurnoDelCliente(
      prisma,
      await contextoDeCancelar(),
      { confirmado: false },
      ESPEJO_FALSO,
    );
    if (aviso.resultado !== 'AVISO_DE_CANCELACION') throw new Error('se esperaba el aviso');
    expect(aviso.penalidad.monto).toBe(PRECIO * 0.5);
    expect(await turnosActivos()).toBe(1);

    // Y el monto va **en el texto**, antes de que conteste nada.
    const texto = await textoDe(aviso);
    expect(texto).toContain('8.500');

    // Recien con el si se cancela, igual que antes de A12.
    const cancelado = await cancelarTurnoDelCliente(
      prisma,
      await contextoDeCancelar(),
      { confirmado: true },
      ESPEJO_FALSO,
    );
    expect(cancelado.resultado).toBe('CANCELADO');
    expect(await turnosActivos()).toBe(0);
  });

  prueba('sin pasar por preparar, la cancelacion sigue saliendo pelada (DT3)', async () => {
    // **La decision de DT3, fijada como test.** Si el cliente elige la hora
    // buena y el modelo cancela sin preparar nada, no hay cambio anotado y la
    // cancelacion no ofrece: el sistema no inventa una intencion de mover a
    // partir de una busqueda. Lo que hace que esto no pase es el orden del
    // prompt, no un segundo lugar donde escribir la mudanza.
    await darleElDelMartes();

    const imposible = await prepararTurno(prisma, contexto(), {
      servicio_id: ids.corte,
      inicio: enFunes(VIERNES, '20:00').toISOString(),
    });
    expect(imposible.resultado).toBe('SLOT_NO_VALIDO');

    const cancelado = await cancelarTurnoDelCliente(
      prisma,
      await contextoDeCancelar(),
      { confirmado: true },
      ESPEJO_FALSO,
    );

    expect(cancelado.resultado).toBe('CANCELADO');
    expect(await textoDe(cancelado)).not.toMatch(/¿Te preparo/);
  });

  prueba('una cancelación que no es mudanza no ofrece nada', async () => {
    // El cliente que cancela porque no puede ir no tiene que recibir una
    // oferta de un turno que nunca pidió mover.
    await darleElDelMartes();

    const cancelado = await cancelarTurnoDelCliente(
      prisma,
      await contextoDeCancelar(),
      { confirmado: true },
      ESPEJO_FALSO,
    );

    expect(cancelado.resultado).toBe('CANCELADO');
    expect(await textoDe(cancelado)).not.toMatch(/¿Te preparo/);
  });
});
