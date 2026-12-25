import 'dotenv/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancelarTurnoDelCliente,
  type BaseDeCancelacion,
} from '../../../src/agent/executors/cancelar-turno';
import type { PuertosDelEspejo } from '../../../src/agent/executors/espejo';
import { crearTurno } from '../../../src/domain/booking';
import { aUtc } from '../../../src/domain/time';

/**
 * `cancelar_turno` (T38): el aviso primero, la cancelación después.
 *
 * Son **dos llamadas y no una**, y eso es lo primero que se prueba: con
 * `confirmado: false` el turno tiene que quedar intacto —estado, bloques, todo—
 * y lo único que vuelve es cuánto costaría. RF-5.1 pide esa confirmación aunque
 * no haya cargo, así que el paso existe siempre.
 *
 * La cancelación de fondo es `cancelarTurno` del dominio (T17), probada ahí con
 * 17 mutantes. Lo que se prueba acá es lo que agrega el ejecutor: que el aviso
 * no escriba, que el monto que se avisa sea el mismo que después se cobra —la
 * regla es la misma función pura en los dos lados—, y la decisión del builder
 * para el caso en que el cargo **cambia entre el aviso y el sí**: se cancela
 * igual y se informa el monto real.
 *
 * Reloj fijo: **martes 2026-10-20, 08:00 en Funes.** El turno de las 14:00 está
 * a 6 horas (sin cargo) y el de las 11:00 a 3 (con cargo).
 */

const prisma = new PrismaClient();
let hayBase = false;

const PREFIJO = 'test-cancelar-';
const marca = `${PREFIJO}${Date.now()}`;

const FUNES = 'America/Argentina/Cordoba';
const AHORA = new Date('2026-10-20T11:00:00.000Z'); // martes 08:00 en Funes
const MARTES = '2026-10-20';
const MINUTO_MS = 60 * 1000;

const PRECIO_CORTE = 17000;
const PRECIO_TINTURA = 25000;

const ids = {
  barberia: '',
  cliente: '',
  otroCliente: '',
  corte: '',
  tintura: '',
  otra: '',
  clienteDeLaOtra: '',
  corteDeLaOtra: '',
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
        telefonoAdmin: `${marca}-admin`,
        direccion: 'Guayacán 2271, Funes',
        zonaHoraria: FUNES,
      },
    })
  ).id;

  // Otra política: 24 horas para cancelar sin cargo y 30 %. Es lo que distingue
  // "salió de la barbería del turno" de "quedó escrito en el código" (RNF-3).
  ids.otra = (
    await prisma.barberia.create({
      data: {
        nombre: 'La exigente',
        telefono: `${marca}-otra`,
        whatsappPhoneNumberId: `${marca}-otra`,
        telefonoAdmin: `${marca}-admin-otra`,
        direccion: 'Otra calle 1',
        zonaHoraria: FUNES,
        horasCancelacionSinCargo: 24,
        pctPenalidadCancelacion: 30,
      },
    })
  ).id;

  ids.cliente = (
    await prisma.cliente.create({ data: { barberiaId: ids.barberia, telefono: `${marca}-c1` } })
  ).id;
  ids.otroCliente = (
    await prisma.cliente.create({ data: { barberiaId: ids.barberia, telefono: `${marca}-c2` } })
  ).id;
  ids.clienteDeLaOtra = (
    await prisma.cliente.create({ data: { barberiaId: ids.otra, telefono: `${marca}-c3` } })
  ).id;

  const servicio = (barberiaId: string, nombre: string, precio: number, bloques: number) =>
    prisma.servicio.create({
      data: {
        barberiaId,
        nombre,
        nombreCorto: nombre.slice(0, 24),
        categoria: 'Cortes de pelo',
        precio,
        duracionMin: bloques * 40,
        bloques,
      },
    });

  ids.corte = (await servicio(ids.barberia, 'Corte de pelo', PRECIO_CORTE, 1)).id;
  ids.tintura = (await servicio(ids.barberia, 'Tintura', PRECIO_TINTURA, 2)).id;
  ids.corteDeLaOtra = (await servicio(ids.otra, 'Corte de la otra', PRECIO_CORTE, 1)).id;
}, 30000);

beforeEach(async () => {
  if (!hayBase) return;
  const where = { barberiaId: { in: [ids.barberia, ids.otra] } };
  await prisma.bloqueOcupado.deleteMany({ where });
  await prisma.turno.deleteMany({ where });
});

afterAll(async () => {
  if (hayBase) await borrarBarberias([ids.barberia, ids.otra]);
  await prisma.$disconnect().catch(() => undefined);
});

function prueba(nombre: string, fn: () => Promise<void>) {
  it(nombre, async (ctx) => {
    if (!hayBase) ctx.skip('falta Postgres: levantalo con `docker compose up -d`');
    await fn();
  });
}

function enFunes(fecha: string, hora: string): Date {
  return aUtc(fecha, hora, FUNES);
}

/**
 * Un turno como lo deja `confirmar_turno`: por el dominio, así los
 * `BloqueOcupado` existen de verdad y se puede ver si la cancelación los
 * libera.
 */
async function agendar(
  sobre: {
    clienteId?: string;
    barberiaId?: string;
    servicioId?: string;
    inicio?: Date;
    bloques?: number;
    precio?: number;
  } = {},
) {
  const servicioId = sobre.servicioId ?? ids.corte;

  // El precio sale del servicio que se está agendando, como hace
  // `confirmar_turno`. Escribir `PRECIO_CORTE` por omisión haría que un turno
  // de tintura quede guardado con el precio del corte, y entonces el test de
  // "el monto sale del precio de ese turno" pasaría por el motivo equivocado.
  const precio =
    sobre.precio ??
    (await prisma.servicio.findUniqueOrThrow({ where: { id: servicioId } })).precio.toNumber();

  const creado = await crearTurno(prisma, {
    barberiaId: sobre.barberiaId ?? ids.barberia,
    clienteId: sobre.clienteId ?? ids.cliente,
    servicioId,
    inicio: sobre.inicio ?? enFunes(MARTES, '14:00'),
    duracionMin: 40,
    bloques: sobre.bloques ?? 1,
    bloqueMinutos: 40,
    precio,
  });

  if (!creado.ok) throw new Error('el fixture no pudo agendar');

  return creado.turno;
}

/**
 * El espejo del calendario (C19), que anota lo que le pidieron encolar.
 *
 * Es un doble: qué hace el job `borrar` lo prueba `escribir.test.ts`. Lo que se
 * verifica acá es **cuándo** se encola, que es la mitad que vive en el ejecutor.
 */
function espejoQueAnota(opciones: { alEncolar?: () => Promise<void> } = {}) {
  const encolados: string[] = [];
  const puertos: PuertosDelEspejo = {
    encolarCreacion: async () => undefined,
    encolarActualizacion: async () => undefined,
    encolarBorrado: async (turnoId) => {
      encolados.push(turnoId);
      if (opciones.alEncolar !== undefined) await opciones.alEncolar();
    },
  };

  return { puertos, encolados };
}

/**
 * `sobre` ajusta el contexto; `dijo` es el horario que el cliente nombro y que
 * el modelo manda como argumento (A20b), que es otra capa y por eso se separa.
 */
async function cancelar(
  confirmado: boolean,
  sobre: Record<string, unknown> & { dijo?: Date } = {},
  puertos: PuertosDelEspejo = espejoQueAnota().puertos,
) {
  const { dijo, ...delContexto } = sobre;

  return cancelarTurnoDelCliente(
    prisma,
    {
      barberiaId: ids.barberia,
      clienteId: ids.cliente,
      ahora: AHORA,
      mudanza: null,
      turnoDelQueHablamos: null,
      ...delContexto,
    },
    { confirmado, ...(dijo === undefined ? {} : { inicio: dijo.toISOString() }) },
    puertos,
  );
}

async function estadoDe(turnoId: string) {
  return prisma.turno.findUniqueOrThrow({
    where: { id: turnoId },
    select: { estado: true, penalidadAplicada: true, montoPenalidad: true, canceladoEn: true },
  });
}

async function bloquesEnPie() {
  return prisma.bloqueOcupado.count({ where: { barberiaId: ids.barberia } });
}

describe('el aviso: con `confirmado: false` no se cancela nada (RF-5.1)', () => {
  prueba('el turno queda intacto, con sus bloques puestos', async () => {
    // Es el corazón de los dos pasos: preguntar cuánto sale no puede costar el
    // turno. Si esto se rompe, el cliente que pregunta "¿me cobran?" se queda
    // sin turno por preguntar.
    const turno = await agendar();
    expect(await bloquesEnPie()).toBe(1);

    await cancelar(false);

    expect((await estadoDe(turno.id)).estado).toBe('confirmado');
    expect(await bloquesEnPie()).toBe(1);
  });

  prueba('con tiempo de sobra, avisa que no hay cargo', async () => {
    await agendar({ inicio: enFunes(MARTES, '14:00') }); // a 6 horas

    const salida = await cancelar(false);

    if (salida.resultado !== 'AVISO_DE_CANCELACION') throw new Error('se esperaba el aviso');
    expect(salida.penalidad.hayPenalidad).toBe(false);
    expect(salida.turno.hora).toBe('14:00');
  });

  prueba('cerca del turno, avisa el monto y el porcentaje (RF-5.2)', async () => {
    await agendar({ inicio: enFunes(MARTES, '11:00') }); // a 3 horas

    const salida = await cancelar(false);

    if (salida.resultado !== 'AVISO_DE_CANCELACION') throw new Error('se esperaba el aviso');
    expect(salida.penalidad.hayPenalidad).toBe(true);
    expect(salida.penalidad.porcentaje).toBe(50);
    expect(salida.penalidad.monto).toBe(PRECIO_CORTE * 0.5);
  });

  prueba('el aviso usa el precio del turno aunque el servicio ya valga otra cosa', async () => {
    // El aviso es lo único que el cliente lee antes de decidir, así que el
    // monto tiene que salir de lo que él aceptó y no del precio de hoy. El
    // dominio lo prueba del lado de la escritura; esto es del lado del aviso.
    await agendar({ inicio: enFunes(MARTES, '11:00'), precio: PRECIO_CORTE });
    await prisma.servicio.update({
      where: { id: ids.corte },
      data: { precio: PRECIO_CORTE * 2 },
    });

    try {
      const salida = await cancelar(false);

      if (salida.resultado !== 'AVISO_DE_CANCELACION') throw new Error('se esperaba el aviso');
      expect(salida.penalidad.monto).toBe(PRECIO_CORTE * 0.5);
    } finally {
      // El servicio se crea una vez para todo el archivo: queda como estaba.
      await prisma.servicio.update({ where: { id: ids.corte }, data: { precio: PRECIO_CORTE } });
    }
  });

  prueba('el borde: a las 4 horas justas todavía no hay cargo', async () => {
    // RF-5.1 dice "igual o mayor": el que llega justo no paga.
    await agendar({ inicio: enFunes(MARTES, '12:00') });

    const salida = await cancelar(false);

    if (salida.resultado !== 'AVISO_DE_CANCELACION') throw new Error('se esperaba el aviso');
    expect(salida.penalidad.hayPenalidad).toBe(false);
  });

  prueba('y un minuto más tarde sí', async () => {
    await agendar({ inicio: enFunes(MARTES, '12:00') });

    const salida = await cancelar(false, { ahora: new Date(AHORA.getTime() + MINUTO_MS) });

    if (salida.resultado !== 'AVISO_DE_CANCELACION') throw new Error('se esperaba el aviso');
    expect(salida.penalidad.hayPenalidad).toBe(true);
  });

  prueba('el monto sale del precio del servicio de ese turno', async () => {
    // Con un precio fijo en el código, este test y el de arriba no podrían dar
    // los dos.
    await agendar({ servicioId: ids.tintura, inicio: enFunes(MARTES, '11:00'), bloques: 2 });

    const salida = await cancelar(false);

    if (salida.resultado !== 'AVISO_DE_CANCELACION') throw new Error('se esperaba el aviso');
    expect(salida.penalidad.monto).toBe(PRECIO_TINTURA * 0.5);
    expect(salida.turno.servicio.nombre).toBe('Tintura');
  });

  prueba('y la política, de la barbería del turno (RNF-3)', async () => {
    // 24 horas y 30 %: un turno a 6 horas, que acá no tenía cargo, allá sí.
    await agendar({
      barberiaId: ids.otra,
      clienteId: ids.clienteDeLaOtra,
      servicioId: ids.corteDeLaOtra,
      inicio: enFunes(MARTES, '14:00'),
    });

    const salida = await cancelar(false, {
      barberiaId: ids.otra,
      clienteId: ids.clienteDeLaOtra,
    });

    if (salida.resultado !== 'AVISO_DE_CANCELACION') throw new Error('se esperaba el aviso');
    expect(salida.penalidad.hayPenalidad).toBe(true);
    expect(salida.penalidad.porcentaje).toBe(30);
    expect(salida.penalidad.monto).toBe(PRECIO_CORTE * 0.3);
  });

  prueba('sin ningún turno por delante, lo dice', async () => {
    const salida = await cancelar(false);

    expect(salida.resultado).toBe('SIN_TURNO');
  });
});

describe('la cancelación: con `confirmado: true` (RF-5.1, RF-5.3)', () => {
  prueba('cancela, libera los bloques y deja el turno como historia', async () => {
    const turno = await agendar({ servicioId: ids.tintura, bloques: 2 });
    expect(await bloquesEnPie()).toBe(2);

    const salida = await cancelar(true);

    expect(salida.resultado).toBe('CANCELADO');
    // El turno no se borra: queda para la historia, sin bloques.
    expect((await estadoDe(turno.id)).estado).toBe('cancelado');
    expect(await bloquesEnPie()).toBe(0);
  });

  prueba('a tiempo no deja deuda: el monto queda en null y no en 0', async () => {
    const turno = await agendar({ inicio: enFunes(MARTES, '14:00') });

    const salida = await cancelar(true);

    if (salida.resultado !== 'CANCELADO') throw new Error('se esperaba CANCELADO');
    expect(salida.penalidad.hayPenalidad).toBe(false);

    const guardado = await estadoDe(turno.id);
    expect(guardado.penalidadAplicada).toBe(false);
    expect(guardado.montoPenalidad).toBeNull();
  });

  prueba('tarde queda marcada con el monto, sin que el barbero haga nada (RF-5.3)', async () => {
    const turno = await agendar({ inicio: enFunes(MARTES, '11:00') });

    const salida = await cancelar(true);

    if (salida.resultado !== 'CANCELADO') throw new Error('se esperaba CANCELADO');
    expect(salida.penalidad.monto).toBe(PRECIO_CORTE * 0.5);

    const guardado = await estadoDe(turno.id);
    expect(guardado.penalidadAplicada).toBe(true);
    expect(guardado.montoPenalidad?.toNumber()).toBe(PRECIO_CORTE * 0.5);
    expect(guardado.canceladoEn?.toISOString()).toBe(AHORA.toISOString());
  });

  prueba('con dos por delante y nada nombrado no cancela ninguno (A17 → A20)', async () => {
    // **La pregunta que el mutante de A17 dejó al descubierto, contestada.** Con
    // `consultar_turno` leyendo la lista por su cuenta, el `[0]` de
    // `turnoQueViene` quedó sirviendo nada más que a este camino —el único de la
    // spec que **borra** algo— y A17 lo fijó en *"el más próximo"* dejando dicho
    // que cuál se cancela de verdad lo decidía A20.
    //
    // **Y la respuesta de A20 es que no lo decide el sistema solo.** Cancelar el
    // más próximo le sacaba al cliente un turno que el mensaje no nombró, igual
    // que cancelar el más lejano: el problema no era cuál de los dos, era
    // elegir. Esta expectativa cambia a propósito (D6).
    const elQueViene = await agendar({ inicio: enFunes(MARTES, '14:00') });
    const elLejano = await agendar({ inicio: enFunes(MARTES, '20:00') });

    const salida = await cancelar(true);

    expect(salida.resultado).toBe('CUAL_TURNO');
    expect((await estadoDe(elQueViene.id)).estado).toBe('confirmado');
    expect((await estadoDe(elLejano.id)).estado).toBe('confirmado');
  });

  prueba('sin turno no cancela nada', async () => {
    const salida = await cancelar(true);

    expect(salida.resultado).toBe('SIN_TURNO');
  });

  prueba('y no cancela el turno de otro cliente', async () => {
    const ajeno = await agendar({ clienteId: ids.otroCliente });

    const salida = await cancelar(true);

    expect(salida.resultado).toBe('SIN_TURNO');
    expect((await estadoDe(ajeno.id)).estado).toBe('confirmado');
    expect(await bloquesEnPie()).toBe(1);
  });

  prueba('si el cargo cambió entre el aviso y el sí, cancela igual y dice el real', async () => {
    // Decisión del builder (2026-10-26). El turno está a 4 horas justas cuando
    // pregunta —sin cargo— y el sí llega un minuto después, ya dentro de las 4.
    // Se cancela y el monto que vuelve es el que de verdad quedó aplicado, no
    // el que se había avisado: lo que no puede pasar es que la respuesta diga
    // una cosa y la base guarde otra.
    const turno = await agendar({ inicio: enFunes(MARTES, '12:00') });

    const aviso = await cancelar(false);
    if (aviso.resultado !== 'AVISO_DE_CANCELACION') throw new Error('se esperaba el aviso');
    expect(aviso.penalidad.hayPenalidad).toBe(false);

    const salida = await cancelar(true, { ahora: new Date(AHORA.getTime() + MINUTO_MS) });

    if (salida.resultado !== 'CANCELADO') throw new Error('se esperaba CANCELADO');
    expect(salida.penalidad.hayPenalidad).toBe(true);
    expect(salida.penalidad.monto).toBe(PRECIO_CORTE * 0.5);
    expect((await estadoDe(turno.id)).montoPenalidad?.toNumber()).toBe(PRECIO_CORTE * 0.5);
  });

  prueba('encola el borrado del evento del turno que canceló (RF-2.4)', async () => {
    const turno = await agendar();
    const espejo = espejoQueAnota();

    const salida = await cancelar(true, {}, espejo.puertos);

    expect(salida.resultado).toBe('CANCELADO');
    expect(espejo.encolados).toEqual([turno.id]);
  });

  prueba('el aviso no encola nada: todavía no se canceló', async () => {
    await agendar();
    const espejo = espejoQueAnota();

    const salida = await cancelar(false, {}, espejo.puertos);

    expect(salida.resultado).toBe('AVISO_DE_CANCELACION');
    expect(espejo.encolados).toEqual([]);
  });

  prueba('sin turno tampoco', async () => {
    const espejo = espejoQueAnota();

    await cancelar(true, {}, espejo.puertos);

    expect(espejo.encolados).toEqual([]);
  });

  prueba('si el encolado falla, el turno sigue cancelado y la salida no cambia', async () => {
    // D10, igual que en C17 y C18: el turno **ya está cancelado en la base**, y
    // contestarle "no se pudo" a un cliente que ya perdió su turno es el peor de
    // los dos errores. Lo que se pierde es el evento en la pantalla del barbero.
    const turno = await agendar();
    const espejo = espejoQueAnota({
      alEncolar: async () => {
        throw new Error('Redis no contesta');
      },
    });
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});

    const salida = await cancelar(true, {}, espejo.puertos);

    expect(salida.resultado).toBe('CANCELADO');
    expect((await estadoDe(turno.id)).estado).toBe('cancelado');
    expect(String(registro.mock.calls[0]?.[0])).toContain(turno.id);
    registro.mockRestore();
  });
});

/**
 * **La confirmación que se saca, y la que no se saca nunca** (RF-2.1, RF-2.2,
 * D2, RNF-2, A12).
 *
 * **Lo medido el 2026-11-21, en el anexo de la spec.** De *"a las 4"* al turno
 * confirmado el cliente contestó cuatro veces, y el segundo *"si"* fue a esta
 * pregunta: *"Corte de pelo, el sábado a las 09:20. Estás a tiempo de
 * cancelarlo sin cargo. ¿Te lo cancelo?"* —veinte segundos después de haberle
 * dicho que sí a *"¿Lo querés cambiar por este?"*—. Es la misma decisión
 * partida en dos.
 *
 * **Por qué la regla es estrecha, y por qué eso no es timidez** (D2, RNF-2):
 * las confirmaciones de la 001 existen por **dos** motivos distintos —no perder
 * un turno por error, y no cobrarle sin avisar— y solo el primero sobra cuando
 * el cliente ya autorizó el cambio. Con cargo, lo que confirma no es una
 * cancelación: es **plata**. Por eso ahí la confirmación se queda, y está
 * escrito en la spec como *"no es negociable"*.
 *
 * **"Ya aceptó el cambio" es un dato, no una lectura del modelo** (DT7): es
 * `Conversacion.mudanza`, que escribe `preparar_turno` en el instante exacto en
 * que el cliente pide otro horario teniendo uno. Sin mudanza viva **y de este
 * turno**, la confirmación se queda.
 */
describe('la confirmación que se saca, y la que no se saca nunca (RF-2.1, RF-2.2, A12)', () => {
  /** Un cambio ya aceptado sobre ese turno: lo que `preparar_turno` deja escrito. */
  function cambioAceptado(turnoId: string, sobre: { expiraEn?: Date } = {}) {
    return {
      mudanza: {
        servicioId: ids.corte,
        inicio: enFunes(MARTES, '16:00'),
        nombreTercero: null,
        turnoId,
        // El horario del turno que estos tests cancelan: lo lee A13 y a la
        // regla de acá no la toca, pero una mudanza de mentira sin él sería
        // una que ya no se escribe.
        inicioViejo: enFunes(MARTES, '14:00'),
        // La primera mitad: el turno viejo es el que esta llamada cancela (A24).
        viejoCancelado: false,
        expiraEn: sobre.expiraEn ?? new Date(AHORA.getTime() + 60 * MINUTO_MS),
      },
    };
  }

  prueba('sin cargo y con el cambio aceptado, el primer paso ya cancela (RF-2.1)', async () => {
    const turno = await agendar({ inicio: enFunes(MARTES, '14:00') }); // a 6 horas
    expect(await bloquesEnPie()).toBe(1);

    const salida = await cancelar(false, cambioAceptado(turno.id));

    expect(salida.resultado).toBe('CANCELADO');
    expect((await estadoDe(turno.id)).estado).toBe('cancelado');
    expect(await bloquesEnPie()).toBe(0);
  });

  prueba('**con cargo se queda, y con el monto**: RF-2.2, que no es negociable', async () => {
    // La mitad que no se toca. Acá el cliente no estaría confirmando una
    // cancelación sino un cargo, y eso no se le saca aunque haya aceptado el
    // cambio: es lo único que separa avisarle de cobrarle sin avisar (RNF-2).
    const turno = await agendar({ inicio: enFunes(MARTES, '11:00') }); // a 3 horas

    const salida = await cancelar(false, cambioAceptado(turno.id));

    if (salida.resultado !== 'AVISO_DE_CANCELACION') throw new Error('se esperaba el aviso');
    expect(salida.penalidad.hayPenalidad).toBe(true);
    expect(salida.penalidad.monto).toBe(PRECIO_CORTE * 0.5);
    // Y el turno sigue en pie: con cargo, el primer paso no escribe nunca.
    expect((await estadoDe(turno.id)).estado).toBe('confirmado');
    expect(await bloquesEnPie()).toBe(1);
  });

  prueba('sin cambio aceptado la confirmación se queda, aunque no haya cargo (D2)', async () => {
    // **D2 dice "no se saca en general"**, y este es el test que lo fija. El
    // cliente que escribe *"cancelame el turno"* sin haber pedido mover nada
    // sigue teniendo su pregunta: ahí la confirmación sí protege algo.
    const turno = await agendar({ inicio: enFunes(MARTES, '14:00') });

    const salida = await cancelar(false);

    expect(salida.resultado).toBe('AVISO_DE_CANCELACION');
    expect((await estadoDe(turno.id)).estado).toBe('confirmado');
  });

  prueba('una mudanza vencida no es un cambio aceptado', async () => {
    // El mismo límite que la propuesta y que el texto que cierra el círculo:
    // lo de anoche no autoriza lo de esta mañana.
    const turno = await agendar({ inicio: enFunes(MARTES, '14:00') });

    const salida = await cancelar(
      false,
      cambioAceptado(turno.id, { expiraEn: new Date(AHORA.getTime() - MINUTO_MS) }),
    );

    expect(salida.resultado).toBe('AVISO_DE_CANCELACION');
    expect((await estadoDe(turno.id)).estado).toBe('confirmado');
  });

  prueba('y una mudanza de otro turno tampoco: no se suelta lo que no aceptó', async () => {
    // **El candado que más importa de los tres.** Lo que el cliente autorizó
    // fue cambiar **ese** turno; si la mudanza apunta a otro, cancelar sin
    // preguntar le saca uno que nunca puso sobre la mesa. Es la misma atadura
    // por `turnoId` con la que el mensaje decide si ofrece el nuevo, y la que
    // RF-7 va a tener que mirar cuando haya más de un turno vivo.
    const turno = await agendar({ inicio: enFunes(MARTES, '14:00') });

    const salida = await cancelar(false, cambioAceptado(`${turno.id}-otro`));

    expect(salida.resultado).toBe('AVISO_DE_CANCELACION');
    expect((await estadoDe(turno.id)).estado).toBe('confirmado');
  });

  prueba('el atajo encola el borrado del evento, como la cancelación larga (RF-2.4)', async () => {
    // Sacar un paso no puede dejar el evento en pie en el calendario del
    // barbero: sería un horario que volvió a estar en venta y sigue ocupado.
    const turno = await agendar({ inicio: enFunes(MARTES, '14:00') });
    const espejo = espejoQueAnota();

    await cancelar(false, cambioAceptado(turno.id), espejo.puertos);

    expect(espejo.encolados).toEqual([turno.id]);
  });

  prueba('el atajo no deja deuda: lo que no tiene cargo no la inventa', async () => {
    const turno = await agendar({ inicio: enFunes(MARTES, '14:00') });

    const salida = await cancelar(false, cambioAceptado(turno.id));

    if (salida.resultado !== 'CANCELADO') throw new Error('se esperaba la cancelación');
    expect(salida.penalidad.hayPenalidad).toBe(false);
    const fila = await estadoDe(turno.id);
    expect(fila.penalidadAplicada).toBe(false);
    expect(fila.montoPenalidad).toBeNull();
  });

  prueba('sin ningún turno, el cambio aceptado no cambia nada', async () => {
    // Una mudanza viva apuntando a un turno que ya no está no puede volverse
    // una cancelación de otra cosa: antes de mirar nada se lee el turno.
    const salida = await cancelar(false, cambioAceptado('cualquiera'));

    expect(salida.resultado).toBe('SIN_TURNO');
  });

  prueba('y con `confirmado: true` el camino es el de siempre', async () => {
    const turno = await agendar({ inicio: enFunes(MARTES, '14:00') });

    const salida = await cancelar(true, cambioAceptado(turno.id));

    expect(salida.resultado).toBe('CANCELADO');
    expect((await estadoDe(turno.id)).estado).toBe('cancelado');
  });
});

/**
 * **Cuál se cancela cuando hay varios** (RF-7.4, A20).
 *
 * Es la duda abierta de la spec —*"¿cómo elige el sistema cuál turno cancelar
 * sin darle un id al modelo?"*— y el único camino de la spec que **borra** algo
 * que el cliente ya tiene. La respuesta es la que A19 dejó puesta: el turno sale
 * de `Conversacion.turnoDelQueHablamos`, que escribió el sistema cuando armó el
 * mensaje anterior. El modelo no puede nombrar un turno que el cliente no haya
 * visto, y eso es la garantía entera.
 *
 * Tres caminos y los tres importan: el que se nombró, el único que tiene cuando
 * no hay ambigüedad, y **no escribir** cuando tiene varios y nada dice de cuál.
 */
describe('cuál se cancela cuando hay varios (RF-7.4, A20)', () => {
  /** El segundo turno: el jueves a las 11:00, dos días después del martes. */
  const JUEVES = '2026-10-22';

  async function losDos() {
    const elMartes = await agendar({ inicio: enFunes(MARTES, '14:00') });
    const elJueves = await agendar({ inicio: enFunes(JUEVES, '11:00') });

    return { elMartes, elJueves };
  }

  prueba('cancela el que se nombró, y no el más próximo', async () => {
    // **El test que de verdad fija RF-7.4.** Antes de A20 este ejecutor
    // arrancaba con `turnoQueViene` y el más próximo era el del martes: el
    // cliente que venía hablando del jueves perdía el del martes.
    const { elMartes, elJueves } = await losDos();

    const salida = await cancelar(true, { turnoDelQueHablamos: elJueves.id });

    expect(salida.resultado).toBe('CANCELADO');
    expect((await estadoDe(elJueves.id)).estado).toBe('cancelado');
    expect((await estadoDe(elMartes.id)).estado).toBe('confirmado');
  });

  prueba('y el aviso habla de ese mismo, no del más próximo', async () => {
    // El aviso es lo que el cliente lee antes de decir que sí, así que el
    // turno que nombra tiene que ser el mismo que después se cancela: si el
    // aviso dijera el martes y el sí borrara el jueves, el cargo avisado sería
    // el del turno equivocado.
    const { elJueves } = await losDos();

    const salida = await cancelar(false, { turnoDelQueHablamos: elJueves.id });

    if (salida.resultado !== 'AVISO_DE_CANCELACION') throw new Error(salida.resultado);
    expect(salida.turno.id).toBe(elJueves.id);
    expect(salida.turno.hora).toBe('11:00');
  });

  prueba('con dos y nada anotado no cancela nada: pregunta cuál', async () => {
    // **El Hecho cuando de la tarea.** Un ejecutor que no puede saber de cuál
    // le hablan no escribe: la respuesta correcta no es cancelar el más
    // próximo, es preguntar.
    const { elMartes, elJueves } = await losDos();

    const salida = await cancelar(true, { turnoDelQueHablamos: null });

    expect(salida.resultado).toBe('CUAL_TURNO');
    expect((await estadoDe(elMartes.id)).estado).toBe('confirmado');
    expect((await estadoDe(elJueves.id)).estado).toBe('confirmado');
    expect(await bloquesEnPie()).toBe(2);
  });

  prueba('y devuelve los dos, del más próximo al más lejano, para nombrarlos', async () => {
    // Con día y hora, que es lo que RF-7.3 pide: una pregunta que diga *"¿cuál
    // de los dos?"* sin decir cuáles son no se puede contestar.
    await losDos();

    const salida = await cancelar(false, { turnoDelQueHablamos: null });

    if (salida.resultado !== 'CUAL_TURNO') throw new Error(salida.resultado);
    expect(salida.turnos.map((turno) => turno.hora)).toEqual(['14:00', '11:00']);
    expect(salida.turnos.map((turno) => turno.fecha)).toEqual([MARTES, JUEVES]);
  });

  prueba('con uno solo no pregunta nada, aunque no haya nada anotado', async () => {
    // **El caso común, y el que no puede cambiar.** Con un solo turno no hay
    // ambigüedad que resolver: el único que tiene es el que tiene a la vista.
    // Preguntar acá sería un mensaje de más en el camino de siempre.
    const turno = await agendar({ inicio: enFunes(MARTES, '14:00') });

    const salida = await cancelar(true, { turnoDelQueHablamos: null });

    expect(salida.resultado).toBe('CANCELADO');
    expect((await estadoDe(turno.id)).estado).toBe('cancelado');
  });

  prueba('un id anotado que ya no está no lo frena si le queda uno solo', async () => {
    // El puntero vence solo: entre el mensaje que lo nombró y el sí del
    // cliente, ese turno pudo cancelarse desde cualquier otro lado. Con uno
    // solo por delante no hay nada que preguntar, así que el id viejo se
    // ignora en vez de convertirse en una pregunta sin motivo.
    const turno = await agendar({ inicio: enFunes(MARTES, '14:00') });

    const salida = await cancelar(true, { turnoDelQueHablamos: 'un-turno-que-ya-no-esta' });

    expect(salida.resultado).toBe('CANCELADO');
    expect((await estadoDe(turno.id)).estado).toBe('cancelado');
  });

  prueba('pero con dos sí: un id que no está entre los suyos pregunta', async () => {
    const { elMartes, elJueves } = await losDos();

    const salida = await cancelar(true, { turnoDelQueHablamos: 'un-turno-que-ya-no-esta' });

    expect(salida.resultado).toBe('CUAL_TURNO');
    expect((await estadoDe(elMartes.id)).estado).toBe('confirmado');
    expect((await estadoDe(elJueves.id)).estado).toBe('confirmado');
  });

  prueba('el id anotado se busca entre los suyos, así que no alcanza al de otro', async () => {
    // **El candado de la garantía, y no es teórico.** Lo anotado es un id
    // pelado sin clave foránea: si el ejecutor lo usara para ir a buscar el
    // turno a la base, un valor equivocado podría apuntar al de otra persona.
    // La búsqueda se hace **dentro de la lista del cliente**, que ya viene
    // filtrada por él, así que el peor caso es que no lo encuentre.
    // Inicios distintos: el indice unico de `BloqueOcupado` es por barberia y
    // hora, asi que dos turnos a la misma hora no pueden convivir ni siendo de
    // clientes distintos.
    const delOtro = await agendar({ clienteId: ids.otroCliente, inicio: enFunes(JUEVES, '11:00') });
    const suyo = await agendar({ inicio: enFunes(MARTES, '14:00') });

    const salida = await cancelar(true, { turnoDelQueHablamos: delOtro.id });

    expect(salida.resultado).toBe('CANCELADO');
    expect((await estadoDe(suyo.id)).estado).toBe('cancelado');
    expect((await estadoDe(delOtro.id)).estado).toBe('confirmado');
  });

  prueba('sin ningún turno sigue siendo SIN_TURNO y no la pregunta', async () => {
    const salida = await cancelar(true, { turnoDelQueHablamos: 'cualquiera' });

    expect(salida.resultado).toBe('SIN_TURNO');
  });

  prueba('el día y la hora que nombró lo resuelven, sin ningún id (A20b)', async () => {
    // **El camino que cierra RF-7.4.** El cliente leyó la pregunta, contestó
    // *"el del jueves"*, y el modelo manda **el día y la hora que estaban en
    // ese mensaje**. No es un id: es un dato que el cliente tuvo en pantalla,
    // y se resuelve adentro de sus propios turnos.
    const { elMartes, elJueves } = await losDos();

    const salida = await cancelar(true, {
      turnoDelQueHablamos: null,
      dijo: enFunes(JUEVES, '11:00'),
    });

    expect(salida.resultado).toBe('CANCELADO');
    expect((await estadoDe(elJueves.id)).estado).toBe('cancelado');
    expect((await estadoDe(elMartes.id)).estado).toBe('confirmado');
  });

  prueba('y el aviso nombra ese mismo, que es lo que el cliente confirma', async () => {
    // **Es la protección del borde que el plan dejó anotado**: *"cancelá el del
    // jueves"* con dos el jueves. El sistema no tiene que adivinar cuál quiso,
    // porque el aviso nombra **el que se resolvió** con su día y su hora, y el
    // sí llega después de leerlo. Si el modelo erró de turno, el cliente lo ve
    // escrito y dice que no (RF-5.1).
    const { elJueves } = await losDos();

    const salida = await cancelar(false, {
      turnoDelQueHablamos: null,
      dijo: enFunes(JUEVES, '11:00'),
    });

    if (salida.resultado !== 'AVISO_DE_CANCELACION') throw new Error(salida.resultado);
    expect(salida.turno.id).toBe(elJueves.id);
    expect(salida.turno.hora).toBe('11:00');
  });

  prueba('lo que dijo pesa más que lo anotado: es lo último que dijo', async () => {
    // Lo anotado viene de un mensaje anterior; lo que acaba de decir, de éste.
    const { elMartes, elJueves } = await losDos();

    const salida = await cancelar(true, {
      turnoDelQueHablamos: elMartes.id,
      dijo: enFunes(JUEVES, '11:00'),
    });

    expect(salida.resultado).toBe('CANCELADO');
    expect((await estadoDe(elJueves.id)).estado).toBe('cancelado');
    expect((await estadoDe(elMartes.id)).estado).toBe('confirmado');
  });

  prueba('una hora que no es la de ninguno de los suyos no cancela nada', async () => {
    // **El candado del camino nuevo.** Un horario inventado no resuelve nada:
    // se lo trata igual que a un id anotado que ya no existe —como si no
    // hubiera llegado— y con dos por delante eso termina en la pregunta.
    const { elMartes, elJueves } = await losDos();

    const salida = await cancelar(true, {
      turnoDelQueHablamos: null,
      dijo: enFunes(JUEVES, '19:00'),
    });

    expect(salida.resultado).toBe('CUAL_TURNO');
    expect((await estadoDe(elMartes.id)).estado).toBe('confirmado');
    expect((await estadoDe(elJueves.id)).estado).toBe('confirmado');
  });

  prueba('y la hora del turno de otro tampoco: se resuelve entre los suyos', async () => {
    // **La garantía entera, puesta a prueba por el lado nuevo.** El `inicio`
    // llega del modelo, así que podría ser el de cualquier turno de la
    // barbería; como se busca adentro de la lista del cliente, el peor caso
    // sigue siendo que no lo encuentre.
    const delOtro = await agendar({
      clienteId: ids.otroCliente,
      inicio: enFunes(MARTES, '09:00'),
    });
    const { elMartes, elJueves } = await losDos();

    const salida = await cancelar(true, {
      turnoDelQueHablamos: null,
      dijo: enFunes(MARTES, '09:00'),
    });

    expect(salida.resultado).toBe('CUAL_TURNO');
    expect((await estadoDe(delOtro.id)).estado).toBe('confirmado');
    expect((await estadoDe(elMartes.id)).estado).toBe('confirmado');
    expect((await estadoDe(elJueves.id)).estado).toBe('confirmado');
  });

  prueba('con uno solo, una hora que no coincide no lo frena', async () => {
    // Mismo criterio que con el id viejo: con un solo turno no hay ambigüedad
    // que resolver, así que un horario que no coincide no crea una pregunta
    // que tiene una sola respuesta posible.
    const turno = await agendar({ inicio: enFunes(MARTES, '14:00') });

    const salida = await cancelar(true, { dijo: enFunes(JUEVES, '19:00') });

    expect(salida.resultado).toBe('CANCELADO');
    expect((await estadoDe(turno.id)).estado).toBe('cancelado');
  });

  prueba('la pregunta no encola ningún borrado en el calendario', async () => {
    // Lo mismo que el aviso: lo que no se cancela no se borra del calendario.
    await losDos();
    const { puertos, encolados } = espejoQueAnota();

    await cancelar(true, { turnoDelQueHablamos: null }, puertos);

    expect(encolados).toEqual([]);
  });
});

describe('la carrera contra el reloj', () => {
  /**
   * La misma base, pero con un turno futuro que ya no es futuro.
   *
   * `turnosFuturosActivos` filtra por `inicio >= ahora`, así que por el camino
   * normal un turno pasado sale como `SIN_TURNO` antes de llegar al dominio.
   * La rama `TURNO_YA_PASO` existe para la carrera: lo leyó cuando todavía
   * faltaba y para cuando la transacción corre, ya empezó. Se arma porque el
   * ejecutor pide un `Pick` de Prisma y no el cliente entero.
   *
   * El doble es de `findMany` y no de `findFirst` desde A15: la consulta del
   * dominio devuelve la lista de turnos que el cliente tiene por delante
   * (RF-7.1), y acá adentro esa lista tiene uno solo.
   */
  function conUnTurnoQueYaEmpezo(inicio: Date, id: string): BaseDeCancelacion {
    const turno: PrismaClient['turno'] = {
      ...prisma.turno,
      findMany: (() =>
        Promise.resolve([
          {
            id,
            inicio,
            fin: new Date(inicio.getTime() + 40 * MINUTO_MS),
            nombreTercero: null,
            // El precio vive en el turno, no en el servicio: es la forma que
            // devuelve el `select` de `turnosFuturosActivos`.
            precio: new Prisma.Decimal(PRECIO_CORTE),
            servicio: {
              id: ids.corte,
              nombre: 'Corte de pelo',
              duracionMin: 40,
            },
          },
          // Doble vuelta por el tipo de Prisma: `findMany` no devuelve una
          // promesa pelada sino su propio cliente, con los métodos para
          // encadenar relaciones. Lo único que se usa acá es el `await`.
        ])) as unknown as PrismaClient['turno']['findMany'],
    };

    return {
      barberia: prisma.barberia,
      turno,
      // Ligado al cliente: `$transaction` usa su `this` para llegar al motor.
      $transaction: prisma.$transaction.bind(prisma),
    };
  }

  prueba('un turno que arrancó mientras se decidía no se cancela', async () => {
    const inicio = enFunes(MARTES, '07:00');
    const turno = await agendar({ inicio });

    const espejo = espejoQueAnota();

    const salida = await cancelarTurnoDelCliente(
      conUnTurnoQueYaEmpezo(inicio, turno.id),
      {
        barberiaId: ids.barberia,
        clienteId: ids.cliente,
        ahora: AHORA,
        mudanza: null,
        // El doble devuelve un solo turno, así que no hay cuál que elegir
        // (A20): lo que se prueba acá es la guarda del dominio.
        turnoDelQueHablamos: null,
      },
      { confirmado: true },
      espejo.puertos,
    );

    expect(salida.resultado).toBe('TURNO_YA_PASO');
    expect((await estadoDe(turno.id)).estado).toBe('confirmado');
    // Nada se canceló, así que no hay ningún evento que sacar del calendario.
    expect(espejo.encolados).toEqual([]);
  });

  prueba('y el atajo de A12 tampoco lo cancela: pasa por la misma guarda', async () => {
    // **El único lugar donde A12 podía colarse.** El camino corto se saltea la
    // pregunta, no la transacción.
    //
    // **El doble miente con la hora a propósito, y eso es lo que prueba la
    // guarda.** Con el turno empezado la penalidad lo taparía todo —hay cargo,
    // así que RF-2.2 cierra la puerta antes— y el test pasaría por el motivo
    // equivocado. Acá el doble le informa al ejecutor un horario a seis horas
    // —sin cargo, atajo habilitado— mientras la fila de verdad arrancó a las
    // 07:00, que es lo que lee la transacción. Así el atajo llega hasta el
    // fondo y lo frena el dominio, que es quien tiene que frenarlo.
    const yaEmpezo = enFunes(MARTES, '07:00');
    const turno = await agendar({ inicio: yaEmpezo });
    const espejo = espejoQueAnota();

    const salida = await cancelarTurnoDelCliente(
      conUnTurnoQueYaEmpezo(enFunes(MARTES, '14:00'), turno.id),
      {
        barberiaId: ids.barberia,
        clienteId: ids.cliente,
        ahora: AHORA,
        turnoDelQueHablamos: null,
        mudanza: {
          servicioId: ids.corte,
          inicio: enFunes(MARTES, '16:00'),
          nombreTercero: null,
          turnoId: turno.id,
          inicioViejo: enFunes(MARTES, '07:00'),
          viejoCancelado: false,
          expiraEn: new Date(AHORA.getTime() + 60 * MINUTO_MS),
        },
      },
      { confirmado: false },
      espejo.puertos,
    );

    expect(salida.resultado).toBe('TURNO_YA_PASO');
    expect((await estadoDe(turno.id)).estado).toBe('confirmado');
    expect(espejo.encolados).toEqual([]);
  });
});
