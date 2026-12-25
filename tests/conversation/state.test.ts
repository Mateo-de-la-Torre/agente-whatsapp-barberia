import 'dotenv/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  abrirConversacion,
  contarRepregunta,
  derivar,
  esElHorarioQueSolto,
  reiniciarRepreguntas,
  guardarHorariosOfrecidos,
  guardarMudanza,
  guardarPropuesta,
  guardarTurnoDelQueHablamos,
  marcarTurnoOfrecido,
} from '../../src/conversation/state';

/**
 * El estado de la conversación en Postgres (RF-6.2, RF-6.5, RF-6.6, RF-6.10).
 *
 * Son tres cosas que pasan al abrir cada ciclo y que el plan junta a propósito:
 * la conversación se crea si no existía, la **derivación vencida se levanta**
 * (RF-6.6) y, si arranca una sesión nueva, **los contadores vuelven a cero**
 * (RF-6.10) —menos `derivadaHasta`, que tiene su propio reloj y que borrar ahí
 * sería volver a hablarle a alguien que pidió un humano (RF-6.5)—.
 *
 * Va contra Postgres de verdad y no contra un doble: lo que se prueba es el
 * `@@unique([barberiaId, clienteId])` que hace que dos ciclos no creen dos
 * conversaciones, el incremento atómico del contador y qué queda realmente
 * escrito en una columna `Json`. Un Prisma falso probaría el falso.
 *
 * Los datos son propios —una barbería de prueba con su cliente, que se borra al
 * final— y no se toca la barbería del piloto que carga el seed.
 */
const prisma = new PrismaClient();
let hayBase = false;

const PREFIJO = 'test-state-';
const marca = `${PREFIJO}${Date.now()}`;
const ids = { barberia: '', otraBarberia: '', cliente: '', clienteVecino: '' };

/** Un martes de 2027 a las 10:00 de Funes: lejos de cualquier dato real. */
const AHORA = new Date('2027-05-04T13:00:00.000Z');
const HORA = 60 * 60 * 1000;

async function borrarBarberias(barberias: string[]) {
  if (barberias.length === 0) return;
  const where = { barberiaId: { in: barberias } };
  await prisma.conversacion.deleteMany({ where });
  await prisma.cliente.deleteMany({ where });
  await prisma.barberia.deleteMany({ where: { id: { in: barberias } } });
}

/** La clave de la conversación del test. */
function clave(sobre: { barberiaId?: string; clienteId?: string } = {}) {
  return { barberiaId: ids.barberia, clienteId: ids.cliente, ...sobre };
}

/** La fila como está en la base, que es lo único que prueba qué se escribió. */
async function fila(id: string) {
  return prisma.conversacion.findUniqueOrThrow({ where: { id } });
}

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    hayBase = true;
  } catch {
    return; // Sin base: cada test se saltea solo.
  }

  // Una corrida anterior interrumpida deja sus filas acá, y el test del seed
  // cuenta las de la base: se limpian antes de empezar.
  const viejas = await prisma.barberia.findMany({
    where: { telefono: { startsWith: PREFIJO } },
    select: { id: true },
  });
  await borrarBarberias(viejas.map((b) => b.id));

  const nueva = (nombre: string) =>
    prisma.barberia.create({
      data: {
        nombre,
        telefono: `${marca}-${nombre}`,
        whatsappPhoneNumberId: `${marca}-${nombre}`,
        telefonoAdmin: `${marca}-admin`,
        direccion: 'Funes',
      },
    });

  ids.barberia = (await nueva('principal')).id;
  ids.otraBarberia = (await nueva('vecina')).id;

  const cliente = (barberiaId: string, telefono: string) =>
    prisma.cliente.create({ data: { barberiaId, telefono: `${marca}-${telefono}` } });

  ids.cliente = (await cliente(ids.barberia, 'cliente')).id;
  ids.clienteVecino = (await cliente(ids.otraBarberia, 'cliente')).id;
}, 30000);

beforeEach(async () => {
  // Cada test arranca sin conversaciones: lo que se mira es qué deja el ciclo.
  if (hayBase) await prisma.conversacion.deleteMany({ where: { barberiaId: ids.barberia } });
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (hayBase) await borrarBarberias([ids.barberia, ids.otraBarberia]);
  await prisma.$disconnect();
});

function pruebaConBase(nombre: string, fn: () => Promise<void>, timeout?: number) {
  it(
    nombre,
    async (ctx) => {
      if (!hayBase) ctx.skip('no hay Postgres: levantalo con `docker compose up -d`');
      await fn();
    },
    timeout,
  );
}

/** Una conversación ya empezada, con todo puesto, para ver qué se toca y qué no. */
async function conversacionEnCurso(sobre: Prisma.ConversacionUncheckedUpdateInput = {}) {
  const { id } = await abrirConversacion(prisma, clave(), { sesionNueva: false, ahora: AHORA });
  await prisma.conversacion.update({
    where: { id },
    data: {
      repreguntas: 2,
      turnoOfrecido: true,
      propuesta: {
        servicioId: 'srv-1',
        inicio: AHORA.toISOString(),
        expiraEn: AHORA.toISOString(),
      },
      horariosOfrecidos: [AHORA.toISOString()],
      turnoDelQueHablamos: 'turno-del-que-se-hablaba',
      ...sobre,
    },
  });
  return id;
}

describe('state.ts', () => {
  describe('lo que la tarea pide', () => {
    pruebaConBase('una sesión nueva pone los contadores en cero', async () => {
      const id = await conversacionEnCurso();

      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: true,
        ahora: AHORA,
      });

      expect(estado.id).toBe(id);
      expect(estado.repreguntas).toBe(0);
      expect(estado.turnoOfrecido).toBe(false);
      // Los otros dos del plan: una propuesta de hace dos días no se confirma.
      expect(estado.propuesta).toBeNull();
      expect(estado.horariosOfrecidos).toBeNull();
      // Y el turno del que se hablaba ayer tampoco es el de hoy (RF-7.4, A19):
      // el cliente abre la conversación sin nada a la vista, así que nombrarle
      // uno que no acaba de leer sería adivinar.
      expect(estado.turnoDelQueHablamos).toBeNull();
      // Y lo que vale es lo que quedó en la base, no lo que se devolvió.
      const guardada = await fila(id);
      expect(guardada.repreguntas).toBe(0);
      expect(guardada.turnoOfrecido).toBe(false);
      expect(guardada.propuesta).toBeNull();
      expect(guardada.horariosOfrecidos).toBeNull();
      expect(guardada.turnoDelQueHablamos).toBeNull();
    });

    pruebaConBase('una sesión nueva no toca derivadaHasta', async () => {
      // El campo que alguien borraría por descuido. Si el reseteo lo limpiara,
      // un cliente derivado volvería a ser atendido por el agente apenas pase
      // medio día sin escribir, que es lo que RF-6.5 prohíbe.
      const hasta = new Date(AHORA.getTime() + 6 * HORA);
      const id = await conversacionEnCurso({ derivadaHasta: hasta });

      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: true,
        ahora: AHORA,
      });

      expect(estado.derivada).toBe(true);
      expect(estado.derivadaHasta).toEqual(hasta);
      expect((await fila(id)).derivadaHasta).toEqual(hasta);
    });
  });

  describe('abrir la conversación', () => {
    pruebaConBase('la crea si no existía, con todo en cero', async () => {
      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: true,
        ahora: AHORA,
      });

      expect(estado).toEqual({
        id: expect.any(String),
        derivada: false,
        derivadaHasta: null,
        repreguntas: 0,
        turnoOfrecido: false,
        propuesta: null,
        horariosOfrecidos: null,
        turnoDelQueHablamos: null,
        mudanza: null,
      });
      const guardada = await fila(estado.id);
      expect(guardada.barberiaId).toBe(ids.barberia);
      expect(guardada.clienteId).toBe(ids.cliente);
    });

    pruebaConBase('dos ciclos de la misma conversación no crean dos filas', async () => {
      // Lo hace el `@@unique([barberiaId, clienteId])`: sin un upsert, el
      // segundo mensaje de un cliente reventaría contra el índice.
      const primero = await abrirConversacion(prisma, clave(), {
        sesionNueva: true,
        ahora: AHORA,
      });
      const segundo = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: new Date(AHORA.getTime() + 60_000),
      });

      expect(segundo.id).toBe(primero.id);
      expect(await prisma.conversacion.count({ where: { barberiaId: ids.barberia } })).toBe(1);
    });

    pruebaConBase('una sesión que no es nueva deja los contadores como estaban', async () => {
      const id = await conversacionEnCurso();

      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });

      expect(estado.repreguntas).toBe(2);
      expect(estado.turnoOfrecido).toBe(true);
      expect(estado.propuesta).toEqual({
        servicioId: 'srv-1',
        inicio: AHORA,
        expiraEn: AHORA,
        // La propuesta que dejó la fila de prueba no trae tercero, y las
        // guardadas antes de que esa clave existiera tampoco: se leen como null.
        nombreTercero: null,
      });
      expect(estado.horariosOfrecidos).toEqual([AHORA]);
      expect((await fila(id)).repreguntas).toBe(2);
    });

    pruebaConBase('anota cuándo escribió el cliente, que es la ventana de Meta', async () => {
      // `ultimoMensajeEn` abre las 24 h en las que se puede mandar un mensaje
      // libre. Lo abre el mensaje del cliente, no el nuestro.
      const despues = new Date(AHORA.getTime() + 5 * 60_000);

      const { id } = await abrirConversacion(prisma, clave(), {
        sesionNueva: true,
        ahora: AHORA,
      });
      expect((await fila(id)).ultimoMensajeEn).toEqual(AHORA);

      await abrirConversacion(prisma, clave(), { sesionNueva: false, ahora: despues });
      expect((await fila(id)).ultimoMensajeEn).toEqual(despues);
    });

    pruebaConBase('el mismo cliente en dos barberías son dos conversaciones', async () => {
      const una = await abrirConversacion(prisma, clave(), { sesionNueva: true, ahora: AHORA });
      const otra = await abrirConversacion(
        prisma,
        clave({ barberiaId: ids.otraBarberia, clienteId: ids.clienteVecino }),
        { sesionNueva: true, ahora: AHORA },
      );

      expect(otra.id).not.toBe(una.id);
      await prisma.conversacion.deleteMany({ where: { barberiaId: ids.otraBarberia } });
    });
  });

  describe('la derivación vencida se levanta sola (RF-6.6)', () => {
    pruebaConBase('vencida: vuelve a responder y la fila queda limpia', async () => {
      const id = await conversacionEnCurso({
        derivadaHasta: new Date(AHORA.getTime() - 1000),
      });

      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });

      expect(estado.derivada).toBe(false);
      expect(estado.derivadaHasta).toBeNull();
      // Queda en null y no solo en el valor devuelto: si no, el ciclo siguiente
      // la volvería a levantar y el campo quedaría mintiendo para siempre.
      expect((await fila(id)).derivadaHasta).toBeNull();
    });

    pruebaConBase('vigente: no se responde nada (RF-6.5)', async () => {
      const hasta = new Date(AHORA.getTime() + 1000);
      const id = await conversacionEnCurso({ derivadaHasta: hasta });

      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });

      expect(estado.derivada).toBe(true);
      expect(estado.derivadaHasta).toEqual(hasta);
      expect((await fila(id)).derivadaHasta).toEqual(hasta);
    });

    pruebaConBase('justo en el límite ya se levanta', async () => {
      // El plazo es "hasta": cumplido, se atiende. Con `<` en vez de `<=` el
      // cliente tendría que esperar al mensaje siguiente.
      await conversacionEnCurso({ derivadaHasta: AHORA });

      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });

      expect(estado.derivada).toBe(false);
    });

    pruebaConBase('levantarla no borra los contadores', async () => {
      // Son dos relojes distintos: el de la derivación venció, pero la sesión
      // sigue viva y el cliente está en medio de una charla.
      const id = await conversacionEnCurso({
        derivadaHasta: new Date(AHORA.getTime() - 1000),
      });

      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });

      expect(estado.repreguntas).toBe(2);
      expect((await fila(id)).repreguntas).toBe(2);
    });
  });

  describe('repreguntas (RF-6.2)', () => {
    pruebaConBase('cada repregunta suma una y devuelve el total', async () => {
      const { id } = await abrirConversacion(prisma, clave(), {
        sesionNueva: true,
        ahora: AHORA,
      });

      expect(await contarRepregunta(prisma, id)).toBe(1);
      expect(await contarRepregunta(prisma, id)).toBe(2);
      expect((await fila(id)).repreguntas).toBe(2);
    });

    pruebaConBase('dos repreguntas a la vez no se pisan', async () => {
      // El contador se incrementa en la base y no leyendo-sumando-escribiendo:
      // así dos ciclos encimados no cuentan uno. Con el lock no debería pasar,
      // pero el que se apoya en eso para contar mal lo descubre el día que el
      // lock vence a mitad de un ciclo.
      const { id } = await abrirConversacion(prisma, clave(), {
        sesionNueva: true,
        ahora: AHORA,
      });

      await Promise.all([contarRepregunta(prisma, id), contarRepregunta(prisma, id)]);

      expect((await fila(id)).repreguntas).toBe(2);
    });

    pruebaConBase('reiniciar la deja en cero sin tocar nada más', async () => {
      // La racha se corta cuando la conversación avanza (RF-6.2, T48). Lo que
      // no puede hacer es llevarse puesta la derivación ni la propuesta: es
      // el mismo descuido que el reseteo por sesión tiene prohibido.
      const hasta = new Date(AHORA.getTime() + HORA);
      const id = await conversacionEnCurso({ derivadaHasta: hasta, repreguntas: 7 });

      await reiniciarRepreguntas(prisma, id);

      const guardada = await fila(id);
      expect(guardada.repreguntas).toBe(0);
      expect(guardada.derivadaHasta).toEqual(hasta);
      expect(guardada.turnoOfrecido).toBe(true);
      expect(guardada.propuesta).not.toBeNull();
    });

    pruebaConBase('no toca nada más de la conversación', async () => {
      // `turnoOfrecido` arranca en false a propósito: si el test lo mirara ya
      // puesto en true, no podría notar que contar una repregunta lo prende.
      const hasta = new Date(AHORA.getTime() + HORA);
      const id = await conversacionEnCurso({ derivadaHasta: hasta, turnoOfrecido: false });

      await contarRepregunta(prisma, id);

      const guardada = await fila(id);
      expect(guardada.turnoOfrecido).toBe(false);
      expect(guardada.derivadaHasta).toEqual(hasta);
      expect(guardada.propuesta).not.toBeNull();
    });
  });

  describe('derivar', () => {
    pruebaConBase('las horas salen de la barbería, no de una constante', async () => {
      // RNF-3: el tiempo de derivación es configurable por barbería (12 h en el
      // piloto). Si estuviera hardcodeado acá, cambiarlo en la base no haría
      // nada.
      const { id } = await abrirConversacion(prisma, clave(), {
        sesionNueva: true,
        ahora: AHORA,
      });

      const hasta = await derivar(prisma, id, { horasDerivacion: 3, ahora: AHORA });

      expect(hasta).toEqual(new Date(AHORA.getTime() + 3 * HORA));
      expect((await fila(id)).derivadaHasta).toEqual(hasta);
      // Y el ciclo siguiente la ve derivada.
      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });
      expect(estado.derivada).toBe(true);
    });

    pruebaConBase('con las 12 horas del piloto', async () => {
      const { id } = await abrirConversacion(prisma, clave(), {
        sesionNueva: true,
        ahora: AHORA,
      });

      const hasta = await derivar(prisma, id, { horasDerivacion: 12, ahora: AHORA });

      expect(hasta).toEqual(new Date(AHORA.getTime() + 12 * HORA));
    });

    pruebaConBase('no borra los contadores ni la propuesta', async () => {
      // Derivar no es empezar de nuevo: si el barbero la levanta, lo que había
      // sigue ahí. Y si arranca una sesión nueva, el reseteo ya lo hace.
      const id = await conversacionEnCurso();

      await derivar(prisma, id, { horasDerivacion: 12, ahora: AHORA });

      const guardada = await fila(id);
      expect(guardada.repreguntas).toBe(2);
      expect(guardada.propuesta).not.toBeNull();
    });

    pruebaConBase('un tiempo de derivación de cero o negativo no se acepta', async () => {
      // Una derivación que nace vencida no deriva nada: el cliente pide un
      // humano y el agente le sigue contestando. Mejor que falle acá que en
      // producción sin que nadie lo note.
      const { id } = await abrirConversacion(prisma, clave(), {
        sesionNueva: true,
        ahora: AHORA,
      });

      await expect(derivar(prisma, id, { horasDerivacion: 0, ahora: AHORA })).rejects.toThrow(
        /derivación/i,
      );
      await expect(derivar(prisma, id, { horasDerivacion: -1, ahora: AHORA })).rejects.toThrow();
      expect((await fila(id)).derivadaHasta).toBeNull();
    });
  });

  describe('la oferta de turno (RF-6.10)', () => {
    pruebaConBase('marcarTurnoOfrecido deja dicho que no se insiste', async () => {
      const { id } = await abrirConversacion(prisma, clave(), {
        sesionNueva: true,
        ahora: AHORA,
      });

      await marcarTurnoOfrecido(prisma, id);

      expect((await fila(id)).turnoOfrecido).toBe(true);
      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });
      expect(estado.turnoOfrecido).toBe(true);
    });
  });

  describe('la propuesta pendiente', () => {
    pruebaConBase('se guarda y vuelve con fechas, no con cadenas', async () => {
      const { id } = await abrirConversacion(prisma, clave(), {
        sesionNueva: true,
        ahora: AHORA,
      });
      const propuesta = {
        servicioId: 'srv-corte',
        inicio: new Date('2027-05-05T13:00:00.000Z'),
        expiraEn: new Date('2027-05-04T13:10:00.000Z'),
        nombreTercero: null,
      };

      await guardarPropuesta(prisma, id, propuesta);

      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });
      expect(estado.propuesta).toEqual(propuesta);
    });

    pruebaConBase('el nombre del tercero va y vuelve con la propuesta (RF-3.7)', async () => {
      // `confirmar_turno` no tiene argumentos (D3), así que si el tercero no
      // viajara acá se perdería entre el resumen y el sí del cliente, y el
      // barbero vería un turno sin saber de quién es.
      const { id } = await abrirConversacion(prisma, clave(), {
        sesionNueva: true,
        ahora: AHORA,
      });

      await guardarPropuesta(prisma, id, {
        servicioId: 'srv-corte',
        inicio: new Date('2027-05-05T13:00:00.000Z'),
        expiraEn: new Date('2027-05-04T13:10:00.000Z'),
        nombreTercero: 'Benja',
      });

      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });
      expect(estado.propuesta?.nombreTercero).toBe('Benja');
    });

    pruebaConBase('guardar null la borra', async () => {
      const id = await conversacionEnCurso();

      await guardarPropuesta(prisma, id, null);

      expect((await fila(id)).propuesta).toBeNull();
      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });
      expect(estado.propuesta).toBeNull();
    });

    pruebaConBase('una propuesta ilegible se lee como que no hay', async () => {
      // La columna es `Json`: lo que hay lo escribimos nosotros, pero un
      // despliegue que cambie el formato se encuentra con lo que dejó el
      // anterior. Con una propuesta a medio leer, `confirmar_turno` agendaría
      // cualquier cosa; sin propuesta, pide que se elija de nuevo (D3).
      const aviso = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const id = await conversacionEnCurso();
      await prisma.conversacion.update({
        where: { id },
        data: { propuesta: { servicioId: 'srv-1', inicio: 'el sábado' } },
      });

      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });

      expect(estado.propuesta).toBeNull();
      expect(aviso).toHaveBeenCalledOnce();
    });
  });

  describe('la mudanza a medio hacer (T52f)', () => {
    const MUDANZA = {
      servicioId: 'srv-corte',
      inicio: new Date('2027-05-07T15:00:00.000Z'),
      nombreTercero: null,
      turnoId: 'trn-el-que-bloquea',
      inicioViejo: new Date('2027-05-05T15:00:00.000Z'),
      viejoCancelado: false,
      expiraEn: new Date('2027-05-04T19:00:00.000Z'),
    };

    pruebaConBase('se guarda y vuelve con fechas, no con cadenas', async () => {
      // Es lo que hace que la cancelación sepa que era media mudanza. El
      // 2026-11-14 esa intención vivía solo adentro del modelo y se perdió:
      // el cliente terminó sin ningún turno.
      const { id } = await abrirConversacion(prisma, clave(), {
        sesionNueva: true,
        ahora: AHORA,
      });

      await guardarMudanza(prisma, id, MUDANZA);

      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });
      expect(estado.mudanza).toEqual(MUDANZA);
    });

    pruebaConBase(
      'lleva el turno que la bloqueaba, que es lo que ata las dos mitades',
      async () => {
        // Sin el `turnoId`, cualquier cancelación posterior cerraría un círculo
        // que no se abrió: se le ofrecería preparar un turno que el cliente no
        // pidió mover.
        const id = await conversacionEnCurso();

        await guardarMudanza(prisma, id, MUDANZA);

        const estado = await abrirConversacion(prisma, clave(), {
          sesionNueva: false,
          ahora: AHORA,
        });
        expect(estado.mudanza?.turnoId).toBe('trn-el-que-bloquea');
      },
    );

    pruebaConBase('el nombre del tercero va y vuelve', async () => {
      const id = await conversacionEnCurso();

      await guardarMudanza(prisma, id, { ...MUDANZA, nombreTercero: 'Benja' });

      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });
      expect(estado.mudanza?.nombreTercero).toBe('Benja');
    });

    pruebaConBase('lleva el horario que el cliente suelta (RF-2.6, A13)', async () => {
      // El otro extremo del cambio. `inicio` es el horario al que se muda y
      // `inicioViejo` el que deja: sin este segundo, el que se arrepiente
      // —*"mejor dejame el de antes"*— no tiene cómo ser reconocido, porque
      // el turno que lo tenía ya está cancelado y el sistema solo se acuerda
      // de su id.
      const id = await conversacionEnCurso();

      await guardarMudanza(prisma, id, MUDANZA);

      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });
      expect(estado.mudanza?.inicioViejo).toEqual(new Date('2027-05-05T15:00:00.000Z'));
    });

    pruebaConBase('lleva cuál de las dos mitades ya está hecha (A24)', async () => {
      // El cambio tiene dos mitades —cancelar el viejo y preparar el nuevo— y
      // hasta A24 la fila no decía en cuál estaba, porque el único que la
      // escribía lo hacía siempre en la misma: con el turno viejo en pie y a un
      // ciclo de cancelarlo. Ahora la escribe `preparar_turno` cuando el
      // horario pedido se pisa con un turno del propio cliente (A23), así que
      // entre la anotación y la cancelación puede pasar cualquier cosa y el
      // bloque del prompt necesita saber cuál de las dos cuenta.
      const id = await conversacionEnCurso();

      await guardarMudanza(prisma, id, MUDANZA);

      const primera = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });
      expect(primera.mudanza?.viejoCancelado).toBe(false);

      await guardarMudanza(prisma, id, { ...MUDANZA, viejoCancelado: true });

      const segunda = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });
      expect(segunda.mudanza?.viejoCancelado).toBe(true);
    });

    pruebaConBase('una mudanza escrita antes de A24 se lee como segunda mitad', async () => {
      // El mismo criterio que `inicioViejo`: la columna es `Json` y el
      // despliegue se encuentra con lo que dejó el anterior. Las de antes de
      // A24 se escribían con el viejo en pie y se cancelaban en el ciclo
      // siguiente, así que la mitad que las describe es la segunda —es la que
      // el bloque del prompt venía diciendo—, y leerlas como ilegibles sería
      // perder el cambio entero, que es el agujero del 2026-11-14.
      const id = await conversacionEnCurso();
      await prisma.conversacion.update({
        where: { id },
        data: {
          mudanza: {
            servicioId: 'srv-corte',
            inicio: '2027-05-07T15:00:00.000Z',
            nombreTercero: null,
            turnoId: 'trn-el-que-bloquea',
            inicioViejo: '2027-05-05T15:00:00.000Z',
            expiraEn: '2027-05-04T19:00:00.000Z',
          },
        },
      });

      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });

      expect(estado.mudanza?.turnoId).toBe('trn-el-que-bloquea');
      expect(estado.mudanza?.viejoCancelado).toBe(true);
    });

    pruebaConBase('una mudanza escrita antes de A13 se lee igual, sin ese horario', async () => {
      // La columna es `Json` y el despliegue se encuentra con lo que dejó el
      // anterior: una mudanza guardada ayer no trae `inicioViejo`. Lo que no
      // puede pasar es que se lea como ilegible, porque entonces el cambio a
      // medio hacer se pierde entero y volvemos al agujero del 2026-11-14.
      const id = await conversacionEnCurso();
      await prisma.conversacion.update({
        where: { id },
        data: {
          mudanza: {
            servicioId: 'srv-corte',
            inicio: '2027-05-07T15:00:00.000Z',
            nombreTercero: null,
            turnoId: 'trn-el-que-bloquea',
            expiraEn: '2027-05-04T19:00:00.000Z',
          },
        },
      });

      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });

      expect(estado.mudanza?.turnoId).toBe('trn-el-que-bloquea');
      expect(estado.mudanza?.inicioViejo).toBeNull();
    });

    pruebaConBase('guardar null la borra', async () => {
      const id = await conversacionEnCurso();
      await guardarMudanza(prisma, id, MUDANZA);

      await guardarMudanza(prisma, id, null);

      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });
      expect(estado.mudanza).toBeNull();
    });

    pruebaConBase('una sesión nueva la borra, como a la propuesta', async () => {
      // Una intención de anoche que reaparezca a la mañana le ofrecería
      // preparar un turno que el cliente no tiene a la vista, que es el mismo
      // motivo por el que se resetea la propuesta (T27).
      const id = await conversacionEnCurso();
      await guardarMudanza(prisma, id, MUDANZA);

      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: true,
        ahora: AHORA,
      });

      expect(estado.mudanza).toBeNull();
    });

    pruebaConBase('una mudanza ilegible se lee como que no hay', async () => {
      // La columna es `Json` y un despliegue que cambie el formato se
      // encuentra con lo que dejó el anterior. Con una mudanza a medio leer se
      // le ofrecería al cliente un horario inventado; sin mudanza, el mensaje
      // de la cancelación es el de siempre.
      const aviso = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const id = await conversacionEnCurso();
      await prisma.conversacion.update({
        where: { id },
        data: { mudanza: { servicioId: 'srv-1', inicio: 'el viernes' } },
      });

      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });

      expect(estado.mudanza).toBeNull();
      expect(aviso).toHaveBeenCalledOnce();
    });
  });

  describe('los horarios ofrecidos', () => {
    pruebaConBase('se guardan y vuelven como fechas', async () => {
      // Los guarda `buscar_disponibilidad` para que el atajo del botón se pueda
      // cotejar contra lo que el cliente vio (D6, T45).
      const { id } = await abrirConversacion(prisma, clave(), {
        sesionNueva: true,
        ahora: AHORA,
      });
      const horarios = [new Date('2027-05-05T13:00:00.000Z'), new Date('2027-05-05T15:40:00.000Z')];

      await guardarHorariosOfrecidos(prisma, id, horarios);

      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });
      expect(estado.horariosOfrecidos).toEqual(horarios);
    });

    pruebaConBase('guardar null los borra', async () => {
      const id = await conversacionEnCurso();

      await guardarHorariosOfrecidos(prisma, id, null);

      expect((await fila(id)).horariosOfrecidos).toBeNull();
    });

    pruebaConBase('una lista ilegible se lee como que no hay', async () => {
      const aviso = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const id = await conversacionEnCurso();
      await prisma.conversacion.update({
        where: { id },
        data: { horariosOfrecidos: ['10:00', '12:00'] },
      });

      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });

      expect(estado.horariosOfrecidos).toBeNull();
      expect(aviso).toHaveBeenCalledOnce();
    });
  });

  /**
   * El turno del que se viene hablando (RF-7.4, A19, DT5).
   *
   * Es hermano de `horariosOfrecidos` y eso no es una analogía suelta: los dos
   * guardan **lo que el cliente acaba de leer**, para que el ciclo siguiente no
   * tenga que confiar en la memoria del modelo. Allá es *"estas horas te
   * mostré"* y acá es *"de este turno te hablé"*, y las dos se borran cuando
   * arranca una sesión nueva por el mismo motivo: lo de anteayer el cliente no
   * lo tiene a la vista.
   *
   * Acá se prueba el campo y su escritura. Quién lo escribe en cada ciclo es
   * del despachador —`index.test.ts`— y quién lo lee es A20.
   */
  describe('el turno del que se viene hablando (RF-7.4, A19)', () => {
    pruebaConBase('se guarda y vuelve en el estado', async () => {
      const { id } = await abrirConversacion(prisma, clave(), {
        sesionNueva: true,
        ahora: AHORA,
      });

      await guardarTurnoDelQueHablamos(prisma, id, 'turno-del-martes');

      const estado = await abrirConversacion(prisma, clave(), {
        sesionNueva: false,
        ahora: AHORA,
      });
      expect(estado.turnoDelQueHablamos).toBe('turno-del-martes');
      expect((await fila(id)).turnoDelQueHablamos).toBe('turno-del-martes');
    });

    pruebaConBase('el último nombrado pisa al anterior', async () => {
      // No es un historial: la pregunta que contesta es *"¿de cuál estamos
      // hablando?"*, y esa tiene una sola respuesta por vez. Si el cliente
      // consultó los dos y después se le avisó por el del jueves, el que tiene
      // a la vista es el del jueves.
      const id = await conversacionEnCurso();

      await guardarTurnoDelQueHablamos(prisma, id, 'turno-del-jueves');

      expect((await fila(id)).turnoDelQueHablamos).toBe('turno-del-jueves');
    });

    pruebaConBase('guardar null lo borra', async () => {
      // Es lo que pasa cuando el turno nombrado deja de existir: el mensaje que
      // dice *"listo, te lo cancelé"* no deja a nadie de quien hablar.
      const id = await conversacionEnCurso();

      await guardarTurnoDelQueHablamos(prisma, id, null);

      expect((await fila(id)).turnoDelQueHablamos).toBeNull();
    });

    pruebaConBase('no es una clave foránea: guarda el id que se le dé', async () => {
      // **El id de un turno que ya no está tiene que poder entrar**, porque el
      // caso existe: entre que el mensaje lo nombra y el cliente contesta, el
      // turno puede haberse cancelado de cualquier otro lado. Si la base lo
      // rechazara, el ciclo se caería con un error de integridad en vez de
      // leerlo después como que no hay ninguno, que es el estado previsto.
      const id = await conversacionEnCurso();

      await guardarTurnoDelQueHablamos(prisma, id, 'ningun-turno-tiene-este-id');

      expect((await fila(id)).turnoDelQueHablamos).toBe('ningun-turno-tiene-este-id');
    });
  });
});

/**
 * El predicado del arrepentimiento (RF-2.6, A13). Es puro: no necesita base.
 *
 * Vive en este módulo y no en el ejecutor por lo mismo que `mudanzaDelTurno`:
 * la mudanza es un dato del estado y quien decide qué significa es quien la
 * define. Lo que contesta es una sola pregunta —*"¿el horario que me están
 * pidiendo es el que este cliente acaba de soltar?"*—, y de ahí sale la
 * diferencia entre un turno cualquiera y el que vuelve.
 */
describe('esElHorarioQueSolto (RF-2.6, A13)', () => {
  const AHORA_PURO = new Date('2027-05-04T13:00:00.000Z');
  const VIEJO = new Date('2027-05-05T15:00:00.000Z');

  const MUDANZA = {
    servicioId: 'srv-corte',
    inicio: new Date('2027-05-07T15:00:00.000Z'),
    nombreTercero: null,
    turnoId: 'trn-el-que-bloquea',
    inicioViejo: VIEJO,
    viejoCancelado: true,
    expiraEn: new Date('2027-05-04T19:00:00.000Z'),
  };

  it('el horario que soltó es el que soltó', () => {
    expect(esElHorarioQueSolto(MUDANZA, VIEJO, AHORA_PURO)).toBe(true);
  });

  it('otro horario no lo es, aunque el cambio esté vivo', () => {
    // El que después de cancelar pide un tercer horario no se está
    // arrepintiendo: está eligiendo. Si esto dijera que sí, el mensaje le
    // diría *"ese sigue libre"* sobre un horario que nunca tuvo.
    const otro = new Date('2027-05-06T15:00:00.000Z');

    expect(esElHorarioQueSolto(MUDANZA, otro, AHORA_PURO)).toBe(false);
  });

  it('sin mudanza no hay nada que soltar', () => {
    expect(esElHorarioQueSolto(null, VIEJO, AHORA_PURO)).toBe(false);
  });

  it('una mudanza vencida tampoco, como en todo el resto', () => {
    // El mismo criterio que la propuesta y que `mudanzaDelTurno`: lo de anoche
    // no explica lo de esta mañana, y un cliente que escribe de nuevo al otro
    // día pidiendo ese horario está sacando un turno, no volviendo atrás.
    const vencida = { ...MUDANZA, expiraEn: new Date(AHORA_PURO.getTime() - 1) };

    expect(esElHorarioQueSolto(vencida, VIEJO, AHORA_PURO)).toBe(false);
  });

  it('una mudanza sin el horario viejo no inventa cuál era', () => {
    // Las de antes de A13, que siguen en la columna `Json`. Sin el dato, el
    // cliente lee el resumen de siempre: es una función de menos, no una
    // afirmación falsa.
    const vieja = { ...MUDANZA, inicioViejo: null };

    expect(esElHorarioQueSolto(vieja, VIEJO, AHORA_PURO)).toBe(false);
  });
});
