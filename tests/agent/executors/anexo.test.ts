import 'dotenv/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { crearEjecutor } from '../../../src/agent/executors';
import { catalogoDelSaludo } from '../../../src/conversation/bienvenida';
import type { EntradaDelHistorial } from '../../../src/conversation/historial';
import type { ContextoDelAgente } from '../../../src/conversation/orchestrator';
import { abrirConversacion } from '../../../src/conversation/state';
import { crearTurno } from '../../../src/domain/booking';
import { aUtc } from '../../../src/domain/time';
import type { MensajeAlCliente } from '../../../src/messages/mensaje';

/**
 * Los tres recorridos del anexo, repetidos enteros (A25).
 *
 * **De dónde sale esta spec es de tres conversaciones de WhatsApp de verdad**,
 * y las tres están transcriptas en `spec.md` con hora, función, argumentos y
 * resultado: el **2026-11-19** —el cambio de día que le costó al cliente cuatro
 * respuestas seguidas—, el **2026-11-21** —la hora que no existía contestada
 * con una pregunta sobre el turno vigente— y el **2026-11-24** —el saludo sin
 * los servicios—. Esta tarea los vuelve a correr **con los mismos argumentos**
 * y mira qué contesta el sistema hoy.
 *
 * **Por qué es un archivo aparte y no tests más en los nueve que ya existen.**
 * Cada requisito de esta spec tiene sus tests en la tarea que lo escribió, y
 * todos pasan; lo que ninguno contesta es la pregunta del criterio de
 * finalización, que no es sobre una rama sino sobre un **recorrido**: cuántas
 * veces le preguntamos al cliente algo antes de que su turno se mueva. Eso solo
 * se puede medir corriendo la cadena, y es lo mismo que motivó
 * `mudanza.test.ts` el 2026-11-14: los cuatro pasos salían bien por separado y
 * lo que se rompía era la cadena.
 *
 * **La diferencia con `mudanza.test.ts`**, que también es de recorridos: allá lo
 * que se prueba es **la mudanza** —el cambio anotado, quién lo lee y quién lo
 * cierra— y los pasos entran por los ejecutores. Acá entran por **el
 * despachador**, que es el que el ciclo usa de verdad: con él viajan el
 * `turnoDelQueHablamos` que decide cuál se cancela (A19, A20), la mitad del
 * cambio que se cierra al cancelar (A24) y el historial que hace que el mismo
 * texto no salga dos veces (T52m). Un recorrido medido contra ejecutores
 * sueltos no es el recorrido.
 *
 * **La grilla y los precios son los del piloto**, literales de
 * `datos-barberia.md`, porque las tres conversaciones pasaron contra ella: las
 * 17:00 de un martes no existen y las 20:00 de un viernes tampoco, y ese es
 * justamente el hecho que se está midiendo.
 */

const prisma = new PrismaClient();
let hayBase = false;

const PREFIJO = 'test-anexo-';
const marca = `${PREFIJO}${Date.now()}`;

const FUNES = 'America/Argentina/Cordoba';

/** Jueves 2026-11-19, 22:03 en Funes: el primer mensaje del recorrido medido. */
const EL_19 = new Date('2026-11-20T01:03:00.000Z');
/** Sábado 2026-11-21, 19:21: el arranque del segundo. */
const EL_21 = new Date('2026-11-21T22:21:00.000Z');
/** Martes 2026-11-24, 18:16: el *"hola"* del tercero. */
const EL_24 = new Date('2026-11-24T21:16:00.000Z');

const VIERNES_20 = '2026-11-20';
const SABADO_21 = '2026-11-21';
const MARTES_24 = '2026-11-24';
const VIERNES_27 = '2026-11-27';

const PRECIO_CORTE = 17000;
const PRECIO_BARBA = 19000;

/**
 * La grilla del piloto, de `datos-barberia.md`.
 *
 * Los dos tramos del día por separado porque el corte simple toma las 12:00 de
 * martes, miércoles y viernes y el jueves no, y porque el corte + barba termina
 * un bloque antes a la tarde —preferencia del barbero, no una consecuencia de
 * la duración—. De esas dos asimetrías salen las dos horas que los recorridos
 * piden y no existen.
 */
const MANANA = ['09:20', '10:00', '10:40', '11:20'];
const TARDE = ['14:00', '14:40', '15:20', '16:00', '16:40', '17:20', '18:00', '18:40'];
const SABADO = [...MANANA, '12:00', '12:40', '13:20', '14:00', '14:40'];

/** Los horarios del corte simple: hasta 19:20 de martes a viernes. */
function grillaDelCorte(): { diaSemana: number; hora: string }[] {
  return [
    ...[2, 3, 5].flatMap((diaSemana) =>
      [...MANANA, '12:00', ...TARDE, '19:20'].map((hora) => ({ diaSemana, hora })),
    ),
    ...[...MANANA, ...TARDE].map((hora) => ({ diaSemana: 4, hora })),
    ...SABADO.map((hora) => ({ diaSemana: 6, hora })),
  ];
}

/** Los del corte + barba: **lo último del viernes son las 18:40**. */
function grillaDeLaBarba(): { diaSemana: number; hora: string }[] {
  return [
    ...[2, 3, 5].flatMap((diaSemana) =>
      [...MANANA, '12:00', ...TARDE].map((hora) => ({ diaSemana, hora })),
    ),
    ...[...MANANA, ...TARDE.slice(0, -1)].map((hora) => ({ diaSemana: 4, hora })),
    ...SABADO.map((hora) => ({ diaSemana: 6, hora })),
  ];
}

const ids = { barberia: '', cliente: '', conversacion: '', corte: '', tijera: '', barba: '' };

/** El espejo del calendario: acá solo tiene que existir, como en `mudanza.test.ts`. */
const PUERTOS = {
  espejo: {
    encolarCreacion: async () => undefined,
    encolarActualizacion: async () => undefined,
    encolarBorrado: async () => undefined,
  },
  /** La verificación previa (C21) dice libre: es lo que deja llegar al final. */
  verificarEnElCalendario: async () => ({ veredicto: 'libre' as const }),
};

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

  // Los tres del Anexo 3, con sus precios: dos de $17.000 y el de $19.000 que
  // el molde se comió. El catálogo del saludo necesita al menos dos.
  ids.corte = (
    await prisma.servicio.create({
      data: {
        barberiaId: ids.barberia,
        nombre: 'Corte de pelo',
        nombreCorto: 'Corte de pelo',
        categoria: 'Cortes de pelo',
        precio: PRECIO_CORTE,
        duracionMin: 40,
        bloques: 1,
        horarios: { create: grillaDelCorte() },
      },
    })
  ).id;

  ids.tijera = (
    await prisma.servicio.create({
      data: {
        barberiaId: ids.barberia,
        nombre: 'Corte de pelo a tijera',
        nombreCorto: 'Corte a tijera',
        categoria: 'Cortes de pelo',
        precio: PRECIO_CORTE,
        duracionMin: 40,
        bloques: 1,
        horarios: { create: grillaDelCorte() },
      },
    })
  ).id;

  ids.barba = (
    await prisma.servicio.create({
      data: {
        barberiaId: ids.barberia,
        nombre: 'Corte de pelo + barba',
        nombreCorto: 'Corte + barba',
        categoria: 'Cortes de pelo',
        precio: PRECIO_BARBA,
        duracionMin: 40,
        bloques: 1,
        horarios: { create: grillaDeLaBarba() },
      },
    })
  ).id;

  ids.cliente = (
    await prisma.cliente.create({
      data: { barberiaId: ids.barberia, telefono: `${marca}-c1`, nombre: 'Mateo' },
    })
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
    data: {
      propuesta: Prisma.DbNull,
      mudanza: Prisma.DbNull,
      horariosOfrecidos: Prisma.DbNull,
      turnoDelQueHablamos: null,
    },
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

/** Un paso del recorrido: lo que escribió el cliente y lo que le volvió. */
interface Paso {
  cliente: string;
  funcion: string;
  mensaje: MensajeAlCliente;
}

/**
 * El recorrido, paso a paso y por el despachador.
 *
 * Cada paso hace lo que hace un ciclo: **lee el estado de la base** —la
 * propuesta, la mudanza y de qué turno se viene hablando—, despacha la función
 * que el modelo eligió y guarda en el historial las dos puntas del intercambio.
 * Nada se arma a mano entre un paso y el siguiente, que es lo único que hace de
 * esto un recorrido y no cinco tests pegados.
 *
 * El reloj queda fijo adentro de un recorrido: lo que se mide es cuántos
 * mensajes cuesta, no cuánto tarda.
 */
function recorrido(ahora: Date) {
  const pasos: Paso[] = [];
  const mensajes: EntradaDelHistorial[] = [];
  let reloj = ahora.getTime();

  return {
    pasos,
    async paso(
      cliente: string,
      funcion: string,
      argumentos: Prisma.InputJsonObject = {},
    ): Promise<MensajeAlCliente> {
      const estado = await abrirConversacion(
        prisma,
        { barberiaId: ids.barberia, clienteId: ids.cliente },
        { sesionNueva: false, ahora },
      );

      reloj += 1000;
      mensajes.push({ rol: 'cliente', texto: cliente, en: reloj });

      const contexto: ContextoDelAgente = {
        barberia: { id: ids.barberia, telefonoAdmin: `${marca}-admin`, zonaHoraria: FUNES },
        cliente: { id: ids.cliente, nombre: 'Mateo' },
        estado,
        mensajes,
        idRespuesta: null,
        ahora,
      };

      const mensaje = await crearEjecutor(prisma, PUERTOS)(
        { tipo: 'funcion', origen: 'claude', funcion, argumentos },
        contexto,
      );

      reloj += 1000;
      mensajes.push({
        rol: 'herramienta',
        funcion,
        argumentos,
        resultado: mensaje.resultado,
        texto: mensaje.texto,
        en: reloj,
      });
      pasos.push({ cliente, funcion, mensaje });

      return mensaje;
    },
  };
}

/**
 * Este mensaje **no deja avanzar** hasta que el cliente conteste.
 *
 * Es la unidad que el anexo midió —*"cuatro preguntas y cuatro respuestas del
 * cliente"*— y se deduce del mensaje, no se anota a mano: un test que contara
 * su propia contabilidad no mediría nada.
 *
 * Son los tres lugares donde el sistema pregunta, y los cuatro renglones de la
 * tabla del `22:07` caen en ellos:
 *
 * 1. **Los botones**, que salen exactamente donde hay una decisión que tomar:
 *    el resumen antes de agendar (RF-2.3) y el aviso antes de cancelar.
 * 2. **El aviso que abre la conversación**, que sale sin botones a propósito
 *    (RF-1.2.1) y pregunta igual.
 * 3. **El `CANCELADO` que cierra el círculo** ofreciendo el turno nuevo (T52f,
 *    RF-2.4). El builder lo dio por bueno, pero cuesta una respuesta y por eso
 *    se cuenta.
 */
function pideConfirmacion(paso: Paso): boolean {
  if (paso.mensaje.botones !== undefined) return true;
  if (paso.mensaje.resultado === 'AVISO_DE_CANCELACION') return true;

  return paso.mensaje.texto.includes('¿Te preparo ');
}

/**
 * Qué le preguntó el sistema, en orden. Devuelve los códigos y no un número
 * para que, el día que se rompa, la falla diga **cuál** sobra.
 */
function confirmacionesPedidas(pasos: Paso[]): string[] {
  return pasos.filter(pideConfirmacion).map((paso) => paso.mensaje.resultado);
}

/** Cuántos turnos por delante tiene. Es el número que importa al final. */
async function turnosActivos(ahora: Date): Promise<number> {
  return prisma.turno.count({
    where: { clienteId: ids.cliente, estado: 'confirmado', inicio: { gte: ahora } },
  });
}

async function darleUnTurno(servicioId: string, fecha: string, hora: string, precio: number) {
  const creado = await crearTurno(prisma, {
    barberiaId: ids.barberia,
    clienteId: ids.cliente,
    servicioId,
    inicio: enFunes(fecha, hora),
    duracionMin: 40,
    bloques: 1,
    bloqueMinutos: 40,
    precio,
  });
  if (!creado.ok) throw new Error(`el fixture no pudo agendar: ${creado.error}`);

  return creado.turno;
}

describe('el recorrido del 2026-11-19: el cambio de dia', () => {
  prueba('el que avisa que no va a poder recibe las dos salidas (RF-1)', async () => {
    // **Lo medido:** `22:03:00` y `22:03:11`, dos `consultar_turno` seguidos.
    // El cliente había dicho que no iba y que se le había complicado, y el
    // agente le recitó el turno que tenía. Dos veces.
    await darleUnTurno(ids.corte, SABADO_21, '09:20', PRECIO_CORTE);
    const r = recorrido(EL_19);

    const aviso = await r.paso('uy me re colgué, no llego', 'cancelar_turno', {
      confirmado: false,
    });

    expect(aviso.resultado).toBe('AVISO_DE_CANCELACION');
    // Las dos salidas, y el cargo de las dos: mover paga lo mismo porque no
    // tiene función propia (RF-1.2).
    expect(aviso.texto).toContain('cancelarlo o cambiarlo de horario sin cargo');
    expect(aviso.texto).toContain('¿Te lo cancelo o te busco otro horario?');
    expect(aviso.datos?.sePuedeMover).toBe(true);
    // **Y sale sin botones, que es el límite de RF-1.2.1 en vivo.** Éste es el
    // primer mensaje de la conversación —el recorrido medido arrancó así, con
    // el cliente avisando— y los botones nunca abren una conversación. Por eso
    // las dos salidas tienen que estar en el texto y en los hechos: acá no hay
    // nada más. Los botones del aviso que llega en el medio los mide el
    // recorrido de abajo.
    expect(aviso.botones).toBeUndefined();
    // **No se canceló nada**: el aviso es lo que cuesta, no lo que hace.
    expect(await turnosActivos(EL_19)).toBe(1);
  });

  prueba('la hora pedida, si esta libre, se ofrece sola (RF-3.1)', async () => {
    // **Lo medido:** `22:05:52` → `hora_preferida: "16:00"`,
    // `fecha_preferida: "2026-11-20"` → `ok`. El agente entendió bien *"algo a
    // las 4"* y contestó con la grilla del día, donde el cliente volvió a
    // elegirla.
    await darleUnTurno(ids.corte, SABADO_21, '09:20', PRECIO_CORTE);
    const r = recorrido(EL_19);

    const buscado = await r.paso('tenés algo a las 4 mañana?', 'buscar_disponibilidad', {
      servicio_id: ids.corte,
      fecha_preferida: VIERNES_20,
      hora_preferida: '16:00',
    });

    expect(buscado.resultado).toBe('ok');
    expect(buscado.datos?.horarios?.map((horario) => horario.hora)).toEqual(['16:00']);
    expect(buscado.datos?.pedidaEstaLibre).toBe(true);
  });

  prueba('el cambio entero: dos confirmaciones y no cuatro (RF-2, RF-7)', async () => {
    const elSabado = await darleUnTurno(ids.corte, SABADO_21, '09:20', PRECIO_CORTE);
    const r = recorrido(EL_19);

    // (1) *"algo a las 4"*. **No se cuenta**, igual que en el anexo: la tabla
    //     de las cuatro preguntas arranca después, y lo que se compara tiene
    //     que ser lo mismo de los dos lados.
    await r.paso('tenés algo a las 4 mañana?', 'buscar_disponibilidad', {
      servicio_id: ids.corte,
      fecha_preferida: VIERNES_20,
      hora_preferida: '16:00',
    });

    // (2) **Acá estaba la primera de las cuatro.** El `22:07:08` contestaba
    //     `YA_TIENE_TURNO` —*"Ya tenés turno para Corte de pelo el sábado a las
    //     09:20. ¿Lo querés cambiar por este?"*— y el cliente tenía que decir
    //     que sí. RF-7.2 le sacó el freno: hoy el resumen sale igual y el
    //     mensaje le dice **cuáles tiene** (RF-7.3), que es la otra mitad.
    const preparado = await r.paso('dale', 'preparar_turno', {
      servicio_id: ids.corte,
      inicio: enFunes(VIERNES_20, '16:00').toISOString(),
    });
    expect(preparado.resultado).toBe('ok');
    expect(preparado.datos?.turnos?.map((turno) => turno.hora)).toEqual(['09:20']);
    // Prepararlo **todavía no agenda nada** (RF-3.6): sigue teniendo uno solo.
    expect(await turnosActivos(EL_19)).toBe(1);

    // (3) El resumen con precio y política, que es la confirmación que **se
    //     queda** (RF-2.3): es la única pantalla donde ve día, hora, precio y
    //     política juntos.
    const confirmado = await r.paso('Confirmar', 'confirmar_turno', {});
    expect(confirmado.resultado).toBe('ok');
    expect(await turnosActivos(EL_19)).toBe(2);

    // (4) Y ahora suelta el viejo. **El día y la hora que nombró resuelven cuál**
    //     (A20b), y eso importa justo acá: el sistema venía hablando del turno
    //     nuevo —lo acaba de confirmar—, así que sin ese dato cancelaría el que
    //     el cliente quiere conservar.
    const aviso = await r.paso('cancelame el del sábado', 'cancelar_turno', {
      confirmado: false,
      inicio: enFunes(SABADO_21, '09:20').toISOString(),
    });
    expect(aviso.resultado).toBe('AVISO_DE_CANCELACION');
    expect(aviso.datos?.turno?.hora).toBe('09:20');
    // **Y acá sí salen los botones** (RF-1.2.1, D8): este aviso llega en el
    // medio de la conversación, no la abre. Son el atajo de escritura, y el
    // texto de arriba sigue ofreciendo lo mismo (RNF-5).
    expect(aviso.botones?.map((boton) => boton.titulo)).toEqual([
      'Sí, cancelalo',
      'Cambiar el horario',
    ]);

    // (5) El *"sí"*, **sin volver a nombrar el horario**: el mensaje anterior
    //     dejó anotado de qué turno se habla (A19), así que el modelo no tiene
    //     que elegir ningún id (RF-7.4).
    const cancelado = await r.paso('si', 'cancelar_turno', { confirmado: true });
    expect(cancelado.resultado).toBe('CANCELADO');
    expect(await turnosActivos(EL_19)).toBe(1);

    const final = await prisma.turno.findFirstOrThrow({
      where: { clienteId: ids.cliente, estado: 'confirmado' },
    });
    expect(final.inicio).toEqual(enFunes(VIERNES_20, '16:00'));
    expect(final.id).not.toBe(elSabado.id);

    // **La medición, que es para lo que existe esta tarea.** El anexo contó
    // cuatro: `YA_TIENE_TURNO`, `AVISO_DE_CANCELACION`, el `CANCELADO` que
    // ofrecía el de mañana y el resumen. Quedan **dos**, y ninguna de las dos
    // es la que el builder señaló: el resumen es RF-2.3 y el aviso es RF-2.2,
    // el cargo —acá cero— que no se cancela sin mostrar.
    expect(confirmacionesPedidas(r.pasos)).toEqual(['ok', 'AVISO_DE_CANCELACION']);
    // Y cinco mensajes del cliente contra los seis del anexo.
    expect(r.pasos.map((paso) => paso.cliente)).toEqual([
      'tenés algo a las 4 mañana?',
      'dale',
      'Confirmar',
      'cancelame el del sábado',
      'si',
    ]);

    // **Y acá está lo que todavía no alcanza, medido y no escondido.** El
    // criterio de finalización pide que un cambio sin penalidad se complete con
    // **dos** mensajes del cliente: el pedido y la confirmación final. Se
    // cumple para la mitad que **toma** el turno nuevo y no para la que
    // **suelta** el viejo, que cuesta otros dos: el cambio común no pisa ningún
    // turno, así que no hay de dónde saber que el pedido era un cambio y la
    // mudanza no tiene quién la escriba (A24). El día que eso se resuelva, el
    // que falla es este renglón, y eso es lo que tiene que pasar.
    expect(r.pasos.slice(1, 3).map((paso) => paso.cliente)).toEqual(['dale', 'Confirmar']);
    expect(r.pasos.slice(3).map((paso) => paso.cliente)).toEqual(['cancelame el del sábado', 'si']);
  });
});

describe('el recorrido del 2026-11-21: la hora que no existe', () => {
  prueba('las 20:00 de un viernes se dicen que no existen (RF-5.1)', async () => {
    // **Lo medido:** `19:31:40` → `preparar_turno` con
    // `inicio: "2026-11-27T20:00"` → `YA_TIENE_TURNO`. El cliente pidió una
    // hora que esta agenda no tiene —lo último del viernes son las 18:40— y le
    // contestaron por el turno que ya tenía.
    await darleUnTurno(ids.corte, MARTES_24, '18:00', PRECIO_CORTE);
    const r = recorrido(EL_21);

    const imposible = await r.paso('el viernes a las 8 de la noche', 'preparar_turno', {
      servicio_id: ids.barba,
      inicio: enFunes(VIERNES_27, '20:00').toISOString(),
    });

    expect(imposible.resultado).toBe('SLOT_NO_VALIDO');
    // Y lo que sí hay, que es la otra mitad: ningún *"no"* de este sistema se
    // va solo.
    expect(imposible.datos?.horarios?.map((horario) => horario.hora)).toContain('18:40');
    // El turno del martes no aparece en el mensaje: no es de lo que se habló.
    expect(imposible.datos?.turnos).toBeUndefined();
  });

  prueba('el recorrido entero, y el cliente no pregunta por el turno preparado', async () => {
    const r = recorrido(EL_21);

    // (1) *"el martes a las 5"*. Las 17:00 no están en la grilla, y el de al
    //     lado sí (T52d). En el anexo esto salió dos veces seguidas con el
    //     prefijo *"Te decía:"* encima (`19:24:45` y `19:24:56`).
    const erroLaGrilla = await r.paso('el martes a las 5', 'preparar_turno', {
      servicio_id: ids.corte,
      inicio: enFunes(MARTES_24, '17:00').toISOString(),
    });
    expect(erroLaGrilla.resultado).toBe('SLOT_NO_VALIDO');
    // **16:40 y no 17:20, y es la regla y no un azar**: las 17:00 están a
    // veinte minutos de las dos, y el empate lo gana la más temprana
    // (`horarioAlQueApuntaba`). El dato que importa es que le proponga la de al
    // lado y no la grilla entera.
    expect(erroLaGrilla.datos?.alternativa?.hora).toBe('16:40');
    expect(erroLaGrilla.datos?.pedida).toBe('17:00');

    // (2) y (3) El turno del martes, tomado.
    const primero = await r.paso('mejor a las 6', 'preparar_turno', {
      servicio_id: ids.corte,
      inicio: enFunes(MARTES_24, '18:00').toISOString(),
    });
    expect(primero.resultado).toBe('ok');
    await r.paso('Confirmar', 'confirmar_turno', {});
    expect(await turnosActivos(EL_21)).toBe(1);

    // (4) **El hallazgo del 21**: con un turno en pie pide una hora que no
    //     existe. Hoy se le contesta eso, y por eso llega a elegir una hora de
    //     verdad **sin haber dicho que sí a nada**.
    const imposible = await r.paso('el viernes a las 8 de la noche', 'preparar_turno', {
      servicio_id: ids.barba,
      inicio: enFunes(VIERNES_27, '20:00').toISOString(),
    });
    expect(imposible.resultado).toBe('SLOT_NO_VALIDO');

    // (5) *"18:40 entonces"* —el mensaje de las `19:44:58`—, y el turno nuevo
    //     sale **con el viejo en pie** (RF-7.2), diciéndole cuál tiene.
    const segundo = await r.paso('18:40 entonces', 'preparar_turno', {
      servicio_id: ids.barba,
      inicio: enFunes(VIERNES_27, '18:40').toISOString(),
    });
    expect(segundo.resultado).toBe('ok');
    expect(segundo.datos?.turnos?.map((turno) => turno.hora)).toEqual(['18:00']);

    // (6) Y queda tomado. **Acá se cierra el agujero del anexo**: el turno
    //     nuevo existe *antes* de soltar el viejo, así que no queda nada que
    //     preguntar. El 21 el orden fue al revés —cancelar y después
    //     preparar—, y entre las dos cosas el cliente tuvo que escribir *"y
    //     tengo turno?"* tres minutos después.
    await r.paso('Confirmar', 'confirmar_turno', {});
    expect(await turnosActivos(EL_21)).toBe(2);

    // (7) El viejo, soltado al final.
    const aviso = await r.paso('cancelame el del martes', 'cancelar_turno', {
      confirmado: false,
      inicio: enFunes(MARTES_24, '18:00').toISOString(),
    });
    expect(aviso.resultado).toBe('AVISO_DE_CANCELACION');
    const cancelado = await r.paso('si', 'cancelar_turno', { confirmado: true });
    expect(cancelado.resultado).toBe('CANCELADO');

    const final = await prisma.turno.findFirstOrThrow({
      where: { clienteId: ids.cliente, estado: 'confirmado' },
    });
    expect(final.inicio).toEqual(enFunes(VIERNES_27, '18:40'));
    expect(await turnosActivos(EL_21)).toBe(1);

    // **Ningún mensaje del cliente pregunta por el turno que preparó**, que es
    // el criterio de finalización. El del anexo —*"y tengo turno?"*— no tiene
    // dónde aparecer: cuando cancela, el nuevo ya está confirmado.
    expect(r.pasos.map((paso) => paso.cliente)).not.toContain('y tengo turno?');
    // Dos confirmaciones por turno nuevo y nada más: los dos resúmenes y el
    // aviso del único turno que se cancela.
    expect(confirmacionesPedidas(r.pasos)).toEqual(['ok', 'ok', 'AVISO_DE_CANCELACION']);
  });
});

describe('el recorrido del 2026-11-24: el saludo', () => {
  prueba('el "hola" que registra el nombre recibe los servicios (RF-6.1)', async () => {
    // **Lo medido dos veces:** el `19:21:02` del 21 y el `18:16:46` del 24,
    // los dos `registrar_nombre` sobre un primer mensaje que no decía a qué
    // venía. El catálogo no salió ninguna de las dos, porque la condición vieja
    // era *"el agente contestó sin función"* y registrar el nombre es una.
    const catalogo = await catalogoDelSaludo(prisma, {
      barberiaId: ids.barberia,
      sesionNueva: true,
      funcion: 'registrar_nombre',
      mensajes: [{ rol: 'cliente', texto: 'hola', en: EL_24.getTime() }],
    });

    expect(catalogo).not.toBeNull();
    // Los tres servicios, con los tres precios: es el dato que el 24 el cliente
    // tuvo que pedir cinco minutos después (`18:21:49 listar_servicios`).
    expect(catalogo?.texto).toContain('Corte de pelo + barba');
    expect(catalogo?.texto).toContain('19.000');
    expect(catalogo?.texto).toContain('17.000');
    // Y la lista dice lo mismo que el texto, que es lo que deja completarlo
    // escribiendo (RNF-5).
    expect(catalogo?.lista?.secciones.flatMap((seccion) => seccion.filas)).toHaveLength(3);
  });

  prueba('y el que abre preguntando por su turno sigue sin recibirlo (D7)', async () => {
    // La otra mitad de la condición, y la que la decisión del builder agregó:
    // el que arranca preguntando por el turno que ya tiene no vino a elegir un
    // servicio, y la lista de precios ahí es ruido arriba de otra cosa.
    const catalogo = await catalogoDelSaludo(prisma, {
      barberiaId: ids.barberia,
      sesionNueva: true,
      funcion: 'consultar_turno',
      mensajes: [{ rol: 'cliente', texto: 'tengo turno?', en: EL_24.getTime() }],
    });

    expect(catalogo).toBeNull();
  });
});
