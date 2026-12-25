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
import { abrirConversacion, guardarMudanza } from '../../../src/conversation/state';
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
 * Por eso este archivo prueba la **secuencia** —avisar, cancelar, preparar,
 * confirmar— y mira después de cada paso qué turnos tiene el cliente y qué le
 * dice el mensaje.
 *
 * **Desde A18 la mayoría de las secuencias arranca con el cambio anotado a
 * mano** (`anotarElCambio`). Hasta entonces el primer paso era un
 * `preparar_turno` que, teniendo turno, contestaba `YA_TIENE_TURNO` y escribía
 * la mudanza. RF-7.2 le sacó el freno a esa rama —ese mismo pedido ahora
 * prepara un segundo turno— y con el freno se fue el único productor que
 * había. **A24 le dio uno nuevo**, y el último recorrido de este archivo es el
 * que lo prueba de punta a punta sin escribir nada a mano: el horario que pide
 * lo ocupa un turno **suyo** (A23), que es el único caso donde su propio turno
 * sigue siendo lo que se interpone. Lo que los demás recorridos prueban es lo
 * que la lee: el `CANCELADO` que ofrece el horario nuevo (T52f), la
 * confirmación que A12 no vuelve a pedir, el arrepentido de A13 y el bloque
 * del prompt.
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

const ids = { barberia: '', cliente: '', conversacion: '', corte: '', tintura: '' };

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

  // **Dos bloques, y por eso está acá** (A24): es el servicio que puede pisar
  // el turno que el cliente ya tiene empezando a otra hora. Con todo de un
  // bloque y la grilla cada dos horas, un horario solo se pisa con el suyo
  // cuando es exactamente el mismo, y eso no es un cambio: es el turno que ya
  // tiene.
  ids.tintura = (
    await prisma.servicio.create({
      data: {
        barberiaId: ids.barberia,
        nombre: 'Tintura',
        nombreCorto: 'Tintura',
        categoria: 'Color',
        precio: PRECIO,
        duracionMin: 80,
        bloques: 2,
        horarios: {
          create: [2, 3, 4, 5, 6].flatMap((diaSemana) =>
            ['10:00', '12:00', '13:20', '14:00', '16:00'].map((hora) => ({ diaSemana, hora })),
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
  // Sin cambio a medio hacer. El paso que lo necesita usa los dos helpers de
  // abajo, que lo leen de la base (A12, A13).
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
  const estado = await elEstado();

  // Los dos salen del estado leído y no de un armado a mano, que es lo que hace
  // el despachador: la mudanza desde A12 y el turno del que se viene hablando
  // desde A20. Fijarlos acá probaría el doble y no la cadena.
  return {
    ...contexto(),
    mudanza: estado.mudanza,
    turnoDelQueHablamos: estado.turnoDelQueHablamos,
  };
}

/**
 * El de preparar, con la mudanza leída de la base (A13).
 *
 * Lo mismo y por lo mismo: el que se arrepiente se reconoce por el horario que
 * la mudanza anotó cuando el cambio empezó, dos pasos antes. Armarla a mano
 * acá probaría el doble y no la cadena.
 */
async function contextoDePreparar() {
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

/**
 * El cambio que el cliente ya aceptó, escrito a mano (A18).
 *
 * Es lo que hacía `preparar_turno` cuando frenaba: a dónde quiere ir, de dónde
 * viene y cuál era el turno que lo tenía. Se escribe con la misma función que
 * usaba el ejecutor, así que lo que leen los pasos de abajo es exactamente la
 * misma fila de `Conversacion.mudanza`.
 */
async function anotarElCambio(viejo: { id: string; inicio: Date }, hora = '12:00') {
  await guardarMudanza(prisma, ids.conversacion, {
    servicioId: ids.corte,
    inicio: enFunes(VIERNES, hora),
    nombreTercero: null,
    turnoId: viejo.id,
    inicioViejo: viejo.inicio,
    // El viejo todavía está en pie, que es como lo anota el productor de A24:
    // la segunda mitad la escribe el despachador cuando se cancela.
    viejoCancelado: false,
    expiraEn: new Date(AHORA.getTime() + 24 * 60 * 60 * 1000),
  });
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

    // (1) El cambio ya aceptado: quiere el viernes a las 12:00 en lugar del
    //     martes. Hasta A18 esto lo escribía `preparar_turno`; ver el docblock.
    await anotarElCambio(viejo);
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

    // Y **no anota mudanza**: desde A18 no la anota ningun pedido, y antes
    // tampoco anotaba esta, que es lo que su guardia siempre hizo bien.
    // Prometer las 20:00 seria inventar disponibilidad.
    expect((await elEstado()).mudanza).toBeNull();
    expect(await turnosActivos()).toBe(1);

    // (2) Y el cambio que el cliente si acepto, sobre una hora que existe: es
    //     el paso que el 2026-11-21 no ocurrio.
    await anotarElCambio(viejo);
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
    //
    // **Y desde A18 son dos.** La pregunta 1 era *"¿Lo querés cambiar por
    // este?"*, que la escribia `YA_TIENE_TURNO`: RF-7.2 saco ese freno, asi que
    // el recorrido empieza con el cambio ya anotado. Lo que este test sigue
    // midiendo es lo de A12: que entre el cambio aceptado y el turno nuevo no
    // haya una confirmacion de mas.
    const viejo = await darleElDelMartes();
    const contestaciones: string[] = [];

    await anotarElCambio(viejo);

    // Lo que antes era la pregunta 2 ya no pregunta: cancela.
    const cancelado = await cancelarTurnoDelCliente(
      prisma,
      await contextoDeCancelar(),
      { confirmado: false },
      ESPEJO_FALSO,
    );
    expect(cancelado.resultado).toBe('CANCELADO');
    expect(await turnosActivos()).toBe(0);

    // Pregunta 1 (era la 3): "¿Te preparo el del viernes a las 12:00?"
    expect(await textoDe(cancelado)).toMatch(/¿Te preparo el .*12:00\?/);
    contestaciones.push('si');

    const nuevo = await prepararTurno(prisma, contexto(), {
      servicio_id: ids.corte,
      inicio: enFunes(VIERNES, '12:00').toISOString(),
    });
    expect(nuevo.resultado).toBe('ok');

    // Pregunta 2 (era la 4): el resumen, que RF-2.3 mantiene.
    contestaciones.push('Confirmar');

    const confirmado = await confirmarTurno(
      prisma,
      { ...contexto(), clienteNombre: 'Mateo', propuesta: (await elEstado()).propuesta },
      ESPEJO_FALSO,
      CALENDARIO_LIBRE,
    );
    expect(confirmado.resultado).toBe('ok');

    expect(contestaciones).toEqual(['si', 'Confirmar']);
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

    await anotarElCambio(viejo);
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

  prueba('el recorrido entero sin anotar nada a mano (A24)', async () => {
    // **El productor que A18 dejó vacante, probado en la cadena.** Acá no se
    // escribe ninguna mudanza a mano: la anota `preparar_turno` cuando el
    // horario que el cliente pide lo ocupa un turno **suyo** (A23), que es el
    // único caso que quedó donde su propio turno es lo que se interpone.
    //
    // El cliente tiene un corte el martes a las 14:00 y quiere una tintura a
    // las 13:20: son dos bloques, así que el segundo cae justo sobre su corte.
    // Lo que el recorrido mide es que de ahí al turno nuevo no haya ni un
    // mensaje de más —RF-2.1— y que no quede con los dos.
    const viejo = await darleElDelMartes('14:00');
    expect(await turnosActivos()).toBe(1);

    // (1) El pedido. No es "me lo ganaron" ni un segundo turno: es su propio
    //     turno el que está en el medio, y el sistema lo anota.
    const pisado = await prepararTurno(prisma, contexto(), {
      servicio_id: ids.tintura,
      inicio: enFunes(MARTES, '13:20').toISOString(),
    });
    expect(pisado.resultado).toBe('SE_PISA_CON_EL_SUYO');

    const anotado = (await elEstado()).mudanza;
    expect(anotado?.turnoId).toBe(viejo.id);
    expect(anotado?.inicio).toEqual(enFunes(MARTES, '13:20'));
    expect(anotado?.viejoCancelado).toBe(false);
    expect(await turnosActivos()).toBe(1);

    // (2) *"Dale, cancelame ese"*: con el cambio anotado y sin cargo, cancela
    //     de una (RF-2.1). Antes de A24 esta misma llamada contestaba
    //     *"¿Te lo cancelo?"* y hacían falta dos.
    const cancelado = await cancelarTurnoDelCliente(
      prisma,
      await contextoDeCancelar(),
      { confirmado: false },
      ESPEJO_FALSO,
    );
    expect(cancelado.resultado).toBe('CANCELADO');
    expect(await turnosActivos()).toBe(0);

    // (3) Y el mensaje cierra el círculo con el horario que pidió (RF-2.4).
    expect(await textoDe(cancelado)).toMatch(/¿Te preparo el .*13:20\?/);

    // (4) El sí. Con el corte cancelado, esos bloques volvieron a estar libres.
    const nuevo = await prepararTurno(prisma, contexto(), {
      servicio_id: ids.tintura,
      inicio: enFunes(MARTES, '13:20').toISOString(),
    });
    expect(nuevo.resultado).toBe('ok');
    expect((await elEstado()).mudanza).toBeNull();

    const confirmado = await confirmarTurno(
      prisma,
      { ...contexto(), clienteNombre: 'Mateo', propuesta: (await elEstado()).propuesta },
      ESPEJO_FALSO,
      CALENDARIO_LIBRE,
    );
    expect(confirmado.resultado).toBe('ok');

    // (5) Uno solo, y es el nuevo: el cambio terminó siendo un cambio.
    expect(await turnosActivos()).toBe(1);
    const final = await prisma.turno.findFirstOrThrow({
      where: { clienteId: ids.cliente, estado: 'confirmado' },
    });
    expect(final.inicio).toEqual(enFunes(MARTES, '13:20'));
    expect(final.id).not.toBe(viejo.id);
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

/**
 * El arrepentimiento, de punta a punta (RF-2.6, A13, D9).
 *
 * **Es el borde que abrió A12.** Ahora el viejo se cancela en el mismo paso en
 * que el cliente acepta el cambio, así que entre *"dale, movelo"* y *"uy no,
 * mejor dejame el de antes"* el turno ya no existe y su horario volvió al
 * mundo. Las dos salidas que la spec pide son las dos de acá: si sigue libre se
 * le vuelve a ofrecer, y si se lo llevaron se le dice.
 *
 * Igual que el recorrido de T52f, esto no lo habría mostrado ninguna unidad
 * suelta: lo que se prueba es que el horario que la mudanza anotó tres pasos
 * antes sea el que el ejecutor reconoce y el que el mensaje nombra.
 */
describe('el que se arrepiente del cambio (RF-2.6, A13)', () => {
  /** Los tres pasos previos: tenía el martes, aceptó el viernes, se canceló. */
  async function hastaElArrepentimiento() {
    const viejo = await darleElDelMartes();

    await anotarElCambio(viejo);

    const cancelado = await cancelarTurnoDelCliente(
      prisma,
      await contextoDeCancelar(),
      { confirmado: false },
      ESPEJO_FALSO,
    );
    expect(cancelado.resultado).toBe('CANCELADO');
    expect(await turnosActivos()).toBe(0);

    return viejo;
  }

  prueba('si su horario sigue libre, vuelve a tenerlo a mano', async () => {
    const viejo = await hastaElArrepentimiento();

    // *"Uy no, mejor dejame el de antes."* El modelo vuelve a preparar **ese**
    // horario, que es lo que el bloque del prompt le dice que haga.
    const vuelta = await prepararTurno(prisma, await contextoDePreparar(), {
      servicio_id: ids.corte,
      inicio: enFunes(MARTES, '16:00').toISOString(),
    });

    expect(vuelta.resultado).toBe('ok');
    if (vuelta.resultado !== 'ok') return;
    expect(vuelta.vuelveAlViejo).toBe(true);

    // El mensaje lo nombra como lo que es: el suyo, todavía libre. Y **sin
    // darlo por reservado**, que es la mitad que no se negocia.
    const texto = await textoDe(vuelta);
    expect(texto).toMatch(/sigue libre/i);
    expect(texto).toContain('16:00');
    expect(texto).toContain('Todavía NO te lo reservé');
    expect(await turnosActivos()).toBe(0);

    // Y recién el sí lo agenda, por el camino de siempre. Es otra fila: el
    // turno viejo quedó cancelado y no se resucita.
    const confirmado = await confirmarTurno(
      prisma,
      { ...contexto(), clienteNombre: 'Mateo', propuesta: (await elEstado()).propuesta },
      ESPEJO_FALSO,
      CALENDARIO_LIBRE,
    );
    expect(confirmado.resultado).toBe('ok');
    expect(await turnosActivos()).toBe(1);

    const final = await prisma.turno.findFirstOrThrow({
      where: { clienteId: ids.cliente, estado: 'confirmado' },
    });
    expect(final.inicio).toEqual(enFunes(MARTES, '16:00'));
    expect(final.id).not.toBe(viejo.id);
  });

  prueba('si se lo llevaron en el medio, no se da por recuperado', async () => {
    // **El Hecho cuando de A13, textual.** Entre la cancelación y el
    // arrepentimiento el horario estuvo en venta, y acá lo agarró otro. El
    // bloque ocupado es la forma en que llega cualquiera de los dos casos
    // reales: otro cliente que lo tomó, o Fresha escribiendo en el mismo
    // calendario y la relectura trayéndolo (C13).
    await hastaElArrepentimiento();
    await prisma.bloqueOcupado.create({
      data: { barberiaId: ids.barberia, inicio: enFunes(MARTES, '16:00') },
    });

    const vuelta = await prepararTurno(prisma, await contextoDePreparar(), {
      servicio_id: ids.corte,
      inicio: enFunes(MARTES, '16:00').toISOString(),
    });

    expect(vuelta.resultado).toBe('SLOT_OCUPADO');
    if (vuelta.resultado !== 'SLOT_OCUPADO') return;
    expect(vuelta.vuelveAlViejo).toBe(true);

    // Se lo dice, y no lo deja sin salida: las alternativas son las de siempre.
    const texto = await textoDe(vuelta);
    expect(texto).toMatch(/lo soltamos/i);
    expect(vuelta.horarios.length).toBeGreaterThan(0);
    expect(await turnosActivos()).toBe(0);
  });

  prueba('y si elige un tercer horario, es un turno como cualquier otro', async () => {
    // No todo lo que viene después de la cancelación es un arrepentimiento: el
    // que elige otra hora está eligiendo. Decirle *"ese sigue libre"* sobre un
    // horario que nunca tuvo es contarle una historia que no pasó.
    await hastaElArrepentimiento();

    const otro = await prepararTurno(prisma, await contextoDePreparar(), {
      servicio_id: ids.corte,
      inicio: enFunes(MARTES, '14:00').toISOString(),
    });

    expect(otro.resultado).toBe('ok');
    if (otro.resultado !== 'ok') return;
    expect(otro.vuelveAlViejo).toBe(false);
    expect(await textoDe(otro)).not.toMatch(/sigue libre/i);
  });
});
