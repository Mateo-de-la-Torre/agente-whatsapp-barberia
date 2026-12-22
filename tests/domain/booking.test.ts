import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type ParametrosAgenda,
  type ServicioAgenda,
  horariosOfrecibles,
} from '../../src/domain/availability';
import {
  type DatosTurno,
  cancelarTurno,
  cerrarTurnosVencidos,
  crearTurno,
  turnosFuturosActivos,
} from '../../src/domain/booking';

/**
 * Crear y cancelar el turno (RF-3.2, RF-3.4, RF-5.1 a RF-5.3). Acá viven dos
 * pruebas de aceptación del brief: la **2**, dos confirmaciones simultáneas
 * sobre el mismo horario terminan con un turno creado y la otra avisando que el
 * horario se ocupó; y la **4**, una cancelación tardía queda con la penalidad
 * aplicada y su monto, y el horario vuelve a ofrecerse.
 *
 * Va contra Postgres de verdad y no contra un doble, porque lo que se prueba es
 * justamente el índice único `(barberiaId, inicio)` de `BloqueOcupado` y el
 * rollback de la transacción (D1). Un Prisma falso probaría el falso.
 *
 * Los datos son propios: una barbería de prueba con su cliente y sus servicios,
 * que se borra al final. No se toca la barbería del piloto que carga el seed.
 */
const prisma = new PrismaClient();
let hayBase = false;

const BLOQUE_MINUTOS = 40;
/** Un martes de 2027 a las 10:00 de Funes: lejos de cualquier dato real. */
const INICIO = new Date('2027-05-04T13:00:00.000Z');
const SIGUIENTE = new Date(INICIO.getTime() + BLOQUE_MINUTOS * 60 * 1000);

const PREFIJO = 'test-booking-';
const marca = `${PREFIJO}${Date.now()}`;
const ids = {
  barberia: '',
  otraBarberia: '',
  cliente: '',
  otroCliente: '',
  corte: '',
  tintura: '',
  clienteVecino: '',
  corteVecino: '',
};

/** Borra barberías de prueba con todo lo que les cuelga, en orden de claves. */
async function borrarBarberias(barberias: string[]) {
  if (barberias.length === 0) return;
  const where = { barberiaId: { in: barberias } };
  await prisma.bloqueOcupado.deleteMany({ where });
  await prisma.turno.deleteMany({ where });
  await prisma.cliente.deleteMany({ where });
  await prisma.servicio.deleteMany({ where });
  await prisma.barberia.deleteMany({ where: { id: { in: barberias } } });
}

/** El corte: 40 minutos, un bloque. */
function corte(sobre: Partial<DatosTurno> = {}): DatosTurno {
  return {
    barberiaId: ids.barberia,
    clienteId: ids.cliente,
    servicioId: ids.corte,
    inicio: INICIO,
    duracionMin: 40,
    bloques: 1,
    bloqueMinutos: BLOQUE_MINUTOS,
    // El precio que el cliente aceptó, igual al del servicio en la base. Van
    // por parámetro los dos y no se leen acá: el turno guarda el suyo.
    precio: 10000,
    ...sobre,
  };
}

/** La tintura: 75 minutos, dos bloques. No es lo mismo que 80. */
function tintura(sobre: Partial<DatosTurno> = {}): DatosTurno {
  return {
    ...corte(),
    servicioId: ids.tintura,
    duracionMin: 75,
    bloques: 2,
    precio: 25000,
    ...sobre,
  };
}

/** El mismo corte, pero en la barbería vecina y con su cliente. */
function vecino(sobre: Partial<DatosTurno> = {}): DatosTurno {
  return {
    ...corte(),
    barberiaId: ids.otraBarberia,
    clienteId: ids.clienteVecino,
    servicioId: ids.corteVecino,
    ...sobre,
  };
}

describe('crearTurno', () => {
  beforeAll(async () => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      hayBase = true;
    } catch {
      return; // Sin base: cada test se saltea solo.
    }

    // Si una corrida anterior se interrumpió, sus filas siguen acá, y el test
    // del seed cuenta *todos* los servicios de la base: un "Corte" de prueba
    // olvidado le rompe la cuenta de horarios al piloto. Se limpian antes de
    // empezar, así una sesión cortada a la mitad no deja la base sucia.
    const viejas = await prisma.barberia.findMany({
      where: { telefono: { startsWith: PREFIJO } },
      select: { id: true },
    });
    await borrarBarberias(viejas.map((b) => b.id));

    const nueva = (nombre: string, politica: Record<string, number> = {}) =>
      prisma.barberia.create({
        data: {
          nombre,
          telefono: `${marca}-${nombre}`,
          whatsappPhoneNumberId: `${marca}-${nombre}`,
          telefonoAdmin: `${marca}-admin`,
          direccion: 'Funes',
          bloqueMinutos: BLOQUE_MINUTOS,
          ...politica,
        },
      });

    // La principal con la política del piloto (4 h, 50 %, que son los defaults
    // del schema) y la vecina con otra: con eso se ve que la penalidad sale de
    // la barbería del turno y no de una constante (RNF-3).
    ids.barberia = (await nueva('principal')).id;
    ids.otraBarberia = (
      await nueva('vecina', { horasCancelacionSinCargo: 24, pctPenalidadCancelacion: 30 })
    ).id;

    ids.cliente = (
      await prisma.cliente.create({
        data: { barberiaId: ids.barberia, telefono: `${marca}-cliente`, nombre: 'Mateo' },
      })
    ).id;

    // Un segundo cliente de la **misma** barbería, que entró con T52q: es la
    // única forma de ver que el cierre acotado a un cliente no le toca los
    // turnos a los demás.
    ids.otroCliente = (
      await prisma.cliente.create({
        data: { barberiaId: ids.barberia, telefono: `${marca}-otro-cliente`, nombre: 'Lucas' },
      })
    ).id;

    const servicio = (nombre: string, duracionMin: number, bloques: number, precio = 10000) =>
      prisma.servicio.create({
        data: {
          barberiaId: ids.barberia,
          nombre,
          nombreCorto: nombre,
          categoria: 'Cortes de pelo',
          precio,
          duracionMin,
          bloques,
        },
      });

    ids.corte = (await servicio('Corte', 40, 1)).id;
    // Otro precio, para que se vea de qué servicio sale la penalidad.
    ids.tintura = (await servicio('Tintura', 75, 2, 25000)).id;

    ids.clienteVecino = (
      await prisma.cliente.create({
        data: { barberiaId: ids.otraBarberia, telefono: `${marca}-cliente-vecino` },
      })
    ).id;
    ids.corteVecino = (
      await prisma.servicio.create({
        data: {
          barberiaId: ids.otraBarberia,
          nombre: 'Corte',
          nombreCorto: 'Corte',
          categoria: 'Cortes de pelo',
          precio: 10000,
          duracionMin: 40,
          bloques: 1,
        },
      })
    ).id;
  });

  beforeEach(async () => {
    if (!hayBase) return;
    // Cada test arranca con la agenda vacía, no con lo que dejó el anterior.
    await prisma.bloqueOcupado.deleteMany({
      where: { barberiaId: { in: [ids.barberia, ids.otraBarberia] } },
    });
    await prisma.turno.deleteMany({
      where: { barberiaId: { in: [ids.barberia, ids.otraBarberia] } },
    });
  });

  afterAll(async () => {
    if (hayBase) {
      await borrarBarberias([ids.barberia, ids.otraBarberia].filter(Boolean));
    }
    await prisma.$disconnect().catch(() => undefined);
  });

  function pruebaConBase(nombre: string, fn: () => Promise<void>) {
    it(nombre, async (ctx) => {
      if (!hayBase) ctx.skip('no hay base: levantala con `docker compose up -d`');
      await fn();
    });
  }

  /** Los bloques ocupados de la barbería de prueba, en orden. */
  async function bloquesOcupados(barberiaId = ids.barberia) {
    return prisma.bloqueOcupado.findMany({ where: { barberiaId }, orderBy: { inicio: 'asc' } });
  }

  describe('crearTurno', () => {
    pruebaConBase('crea el turno confirmado y el bloque que ocupa', async () => {
      const r = await crearTurno(prisma, corte());

      expect(r.ok).toBe(true);
      if (!r.ok) return;

      expect(r.turno.inicio.toISOString()).toBe(INICIO.toISOString());
      // RF-3.2: queda confirmado, no "pendiente de algo".
      expect(r.turno.estado).toBe('confirmado');
      expect(r.turno.clienteId).toBe(ids.cliente);
      expect(r.turno.servicioId).toBe(ids.corte);
      expect(r.turno.canceladoEn).toBeNull();
      expect(r.turno.penalidadAplicada).toBe(false);

      const bloques = await bloquesOcupados();
      expect(bloques).toHaveLength(1);
      expect(bloques[0].inicio.toISOString()).toBe(INICIO.toISOString());
      // Atado al turno y marcado como propio: de eso depende poder liberarlo al
      // cancelar, y distinguirlo de la ocupación externa del calendario.
      expect(bloques[0].turnoId).toBe(r.turno.id);
      expect(bloques[0].origen).toBe('turno');
    });

    pruebaConBase('un servicio de dos bloques reserva los dos', async () => {
      const r = await crearTurno(prisma, tintura());
      expect(r.ok).toBe(true);

      const bloques = await bloquesOcupados();
      expect(bloques.map((b) => b.inicio.toISOString())).toEqual([
        INICIO.toISOString(),
        SIGUIENTE.toISOString(),
      ]);
      expect(new Set(bloques.map((b) => b.turnoId)).size).toBe(1);
    });

    pruebaConBase('el fin es la duración del servicio, no lo que ocupa en la agenda', async () => {
      // La tintura dura 75 minutos y ocupa 80: el cliente tiene que ver 75, y la
      // agenda reservar 80. Si `fin` saliera de los bloques, el turno diría que
      // dura 80 y el precio por minuto, los recordatorios y el calendario
      // heredarían ese error.
      const r = await crearTurno(prisma, tintura());
      expect(r.ok).toBe(true);
      if (!r.ok) return;

      expect(r.turno.fin.getTime() - r.turno.inicio.getTime()).toBe(75 * 60 * 1000);
    });

    pruebaConBase('el nombre del tercero queda en el turno (RF-3.7)', async () => {
      const r = await crearTurno(prisma, corte({ nombreTercero: 'Mi hermano' }));
      expect(r.ok).toBe(true);
      if (!r.ok) return;

      expect(r.turno.nombreTercero).toBe('Mi hermano');
      // El turno sigue siendo de quien escribe: el tercero es un dato del turno,
      // no otro cliente.
      expect(r.turno.clienteId).toBe(ids.cliente);
    });

    pruebaConBase('sin tercero el campo queda en null y no en vacío', async () => {
      const r = await crearTurno(prisma, corte());
      expect(r.ok).toBe(true);
      if (!r.ok) return;

      expect(r.turno.nombreTercero).toBeNull();
    });

    pruebaConBase('guarda el precio del servicio, que es el que el cliente aceptó', async () => {
      const r = await crearTurno(prisma, corte({ precio: 10000 }));
      expect(r.ok).toBe(true);
      if (!r.ok) return;

      expect(r.turno.precio.toNumber()).toBe(10000);
    });

    pruebaConBase('un precio negativo no se guarda: corta antes de escribir', async () => {
      await expect(crearTurno(prisma, corte({ precio: -1 }))).rejects.toThrow(/precio/i);

      // Lo que importa del caso: no quedó un turno a medio crear.
      expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(0);
    });

    pruebaConBase('el mismo horario dos veces no se agenda dos veces (RF-3.4)', async () => {
      expect((await crearTurno(prisma, corte())).ok).toBe(true);

      const segundo = await crearTurno(prisma, corte());
      expect(segundo).toEqual({ ok: false, error: 'SLOT_OCUPADO' });

      expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(1);
      expect(await bloquesOcupados()).toHaveLength(1);
    });

    pruebaConBase(
      'dos confirmaciones concurrentes: una agenda y la otra recibe SLOT_OCUPADO',
      async () => {
        // La prueba 2 del brief, y lo que valida D1. No hay ventana de carrera
        // entre el chequeo y la escritura porque el chequeo *es* la escritura: el
        // índice único es el que decide, no un `if` que alguien puede olvidarse.
        const resultados = await Promise.all([
          crearTurno(prisma, corte()),
          crearTurno(prisma, corte()),
        ]);

        expect(resultados.filter((r) => r.ok)).toHaveLength(1);
        expect(resultados.filter((r) => !r.ok && r.error === 'SLOT_OCUPADO')).toHaveLength(1);

        expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(1);
        expect(await bloquesOcupados()).toHaveLength(1);
      },
    );

    pruebaConBase('cinco confirmaciones simultáneas dejan un solo turno', async () => {
      const resultados = await Promise.all(
        Array.from({ length: 5 }, () => crearTurno(prisma, corte())),
      );

      expect(resultados.filter((r) => r.ok)).toHaveLength(1);
      expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(1);
    });

    pruebaConBase('un solo bloque tomado tira toda la transacción', async () => {
      // Un corte en el segundo bloque de la tintura: el primer bloque está libre
      // y el segundo no. Sin transacción, el turno de tintura quedaría creado con
      // un solo bloque reservado y pisaría al corte.
      expect((await crearTurno(prisma, corte({ inicio: SIGUIENTE }))).ok).toBe(true);

      const r = await crearTurno(prisma, tintura());
      expect(r).toEqual({ ok: false, error: 'SLOT_OCUPADO' });

      // Queda el corte y nada más: ni el turno de tintura ni su primer bloque.
      const turnos = await prisma.turno.findMany({ where: { barberiaId: ids.barberia } });
      expect(turnos).toHaveLength(1);
      expect(turnos[0].servicioId).toBe(ids.corte);

      const bloques = await bloquesOcupados();
      expect(bloques.map((b) => b.inicio.toISOString())).toEqual([SIGUIENTE.toISOString()]);
    });

    pruebaConBase('la ocupación externa del calendario también ocupa el horario', async () => {
      // Un bloque sin turno es lo que la spec 003 escribe al leer el calendario:
      // un turno de Fresha o un rato personal del barbero. Para este lado es un
      // instante tomado y el índice único no distingue de quién es.
      await prisma.bloqueOcupado.create({
        data: { barberiaId: ids.barberia, inicio: INICIO, origen: 'calendar' },
      });

      expect(await crearTurno(prisma, corte())).toEqual({ ok: false, error: 'SLOT_OCUPADO' });
      expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(0);
    });

    pruebaConBase('el mismo instante en otra barbería no choca', async () => {
      // El índice único es por barbería: dos barberías distintas atienden a la
      // misma hora. Si fuera global, la segunda barbería que vendas no podría
      // agendar nada a las horas en punto.
      expect((await crearTurno(prisma, corte())).ok).toBe(true);

      const r = await crearTurno(prisma, vecino());

      expect(r.ok).toBe(true);
      expect(await bloquesOcupados(ids.otraBarberia)).toHaveLength(1);
    });

    pruebaConBase('un error que no es el horario tomado no se disfraza', async () => {
      // Un `clienteId` que no existe viola una clave foránea, no la unicidad del
      // horario. Traducir cualquier error a SLOT_OCUPADO le haría creer al
      // cliente que el horario se ocupó y taparía el bug para siempre.
      await expect(crearTurno(prisma, corte({ clienteId: 'no-existe' }))).rejects.toThrow();

      expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(0);
      expect(await bloquesOcupados()).toHaveLength(0);
    });

    describe('entradas que no pueden pasar', () => {
      pruebaConBase('rechaza un inicio con segundos o milisegundos', async () => {
        // La misma trampa que corta `bloquesQueOcupa`: con segundos, el bloque
        // deja de ser igual a cualquier otro de la grilla y el índice único no
        // detecta la colisión. Acá es el lado de la escritura.
        for (const sucio of ['2027-05-04T13:00:30.000Z', '2027-05-04T13:00:00.500Z']) {
          await expect(crearTurno(prisma, corte({ inicio: new Date(sucio) }))).rejects.toThrow(
            /segundo/i,
          );
        }
        expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(0);
      });

      pruebaConBase('rechaza una duración que no sea un entero positivo', async () => {
        for (const duracionMin of [0, -40, 40.5]) {
          await expect(crearTurno(prisma, corte({ duracionMin }))).rejects.toThrow(/duración/i);
        }
      });

      pruebaConBase('rechaza bloques o tamaño de bloque inválidos', async () => {
        await expect(crearTurno(prisma, corte({ bloques: 0 }))).rejects.toThrow(/bloque/i);
        await expect(crearTurno(prisma, corte({ bloqueMinutos: 0 }))).rejects.toThrow(/bloque/i);
      });

      pruebaConBase('rechaza un servicio cuyos bloques no alcanzan su duración', async () => {
        // Un servicio de 90 minutos cargado con 2 bloques de 40 sobrevende la
        // agenda: el turno corre 90 minutos y la base reserva 80, así que el
        // turno siguiente arranca mientras este todavía está en la silla. Es un
        // error de carga, no algo que contarle al cliente.
        await expect(crearTurno(prisma, tintura({ duracionMin: 90 }))).rejects.toThrow(/bloque/i);

        expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(0);
        expect(await bloquesOcupados()).toHaveLength(0);
      });

      pruebaConBase('la duración puede no llenar el último bloque', async () => {
        // El caso legítimo del anterior: 75 minutos en 2 bloques de 40 deja 5
        // minutos de aire, y eso está bien.
        expect((await crearTurno(prisma, tintura())).ok).toBe(true);
      });
    });
  });

  /**
   * Cancelación (RF-5.1 a RF-5.3). Tres cosas a la vez, y las tres tienen que
   * pasar juntas o ninguna: el turno queda cancelado, sus bloques se liberan
   * —si no, el horario no vuelve nunca— y la penalidad queda registrada con su
   * monto.
   */
  describe('cancelarTurno', () => {
    /** Lo que se le pasa siempre: de quién es el turno y cuándo se cancela. */
    function quien(ahora: Date, sobre: Record<string, unknown> = {}) {
      return { barberiaId: ids.barberia, clienteId: ids.cliente, ahora, ...sobre };
    }

    /** Un rato antes del turno, en milisegundos. */
    function antes(horas: number): Date {
      return new Date(INICIO.getTime() - horas * 60 * 60 * 1000);
    }

    pruebaConBase('cancela el turno, lo marca y libera el bloque', async () => {
      const creado = await crearTurno(prisma, corte());
      expect(creado.ok).toBe(true);
      if (!creado.ok) return;

      const ahora = antes(25);
      const r = await cancelarTurno(prisma, quien(ahora));

      expect(r.ok).toBe(true);
      if (!r.ok) return;

      expect(r.turno.id).toBe(creado.turno.id);
      expect(r.turno.estado).toBe('cancelado');
      expect(r.turno.canceladoEn?.toISOString()).toBe(ahora.toISOString());
      // Veinticinco horas antes: sin cargo (RF-5.1).
      expect(r.penalidad.hayPenalidad).toBe(false);
      expect(r.turno.penalidadAplicada).toBe(false);
      // Null y no 0: no hay nada que cobrar, que no es lo mismo que cobrar cero.
      expect(r.turno.montoPenalidad).toBeNull();

      // El turno no se borra: queda como historia, sin bloques.
      expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(1);
      expect(await bloquesOcupados()).toHaveLength(0);
    });

    pruebaConBase(
      'la penalidad sale del precio del turno y no del que el servicio tenga hoy',
      async () => {
        // El caso que motivó la columna: el cliente saca el turno a 10.000, el
        // barbero sube el corte a 20.000 y recién después el cliente cancela
        // tarde. Lo que se cobra es la mitad de lo que él aceptó, no la del
        // precio nuevo, que nunca vio.
        const creado = await crearTurno(prisma, corte({ precio: 10000 }));
        expect(creado.ok).toBe(true);
        if (!creado.ok) return;

        await prisma.servicio.update({ where: { id: ids.corte }, data: { precio: 20000 } });

        try {
          const r = await cancelarTurno(prisma, quien(antes(1)));
          expect(r.ok).toBe(true);
          if (!r.ok) return;

          expect(r.penalidad.hayPenalidad).toBe(true);
          expect(r.penalidad.monto).toBe(5000);
          expect(r.turno.montoPenalidad?.toNumber()).toBe(5000);
        } finally {
          // El precio vuelve a lo que esperan los demás tests del archivo: los
          // servicios se crean una sola vez, en el `beforeAll`.
          await prisma.servicio.update({ where: { id: ids.corte }, data: { precio: 10000 } });
        }
      },
    );

    pruebaConBase('el horario vuelve a ofrecerse (prueba 4 del brief)', async () => {
      // El círculo completo: lo que libera la cancelación es exactamente lo que
      // `availability.ts` mira para decidir qué ofrecer. El servicio declara el
      // horario del turno —el martes a las 10:00 de Funes— y los bloques se le
      // pasan tal como están en la base.
      const servicio: ServicioAgenda = { bloques: 1, horarios: [{ diaSemana: 2, hora: '10:00' }] };
      const parametros: ParametrosAgenda = {
        zonaHoraria: 'America/Argentina/Cordoba',
        bloqueMinutos: BLOQUE_MINUTOS,
        ventanaReservaDias: 14,
        anticipacionMinimaMin: 60,
        maxOfrecidos: 3,
      };
      const ahora = antes(25);
      const ofrecidos = async () =>
        horariosOfrecibles({
          servicio,
          ocupados: (await bloquesOcupados()).map((b) => b.inicio),
          parametros,
          ahora,
        }).map((h) => h.toISOString());

      // La ventana de 14 días alcanza también el martes siguiente, así que lo
      // que importa es si *ese* horario está entre los ofrecidos.
      expect(await ofrecidos()).toContain(INICIO.toISOString());

      expect((await crearTurno(prisma, corte())).ok).toBe(true);
      expect(await ofrecidos()).not.toContain(INICIO.toISOString());

      expect((await cancelarTurno(prisma, quien(ahora))).ok).toBe(true);
      expect(await ofrecidos()).toContain(INICIO.toISOString());
    });

    pruebaConBase('una cancelación tardía queda con penalidad y monto (RF-5.3)', async () => {
      // La prueba 4 del brief: una hora antes, con la política del piloto, es el
      // 50 % de los 10.000 del corte. Sin intervención del barbero.
      expect((await crearTurno(prisma, corte())).ok).toBe(true);

      const r = await cancelarTurno(prisma, quien(antes(1)));
      expect(r.ok).toBe(true);
      if (!r.ok) return;

      expect(r.penalidad.hayPenalidad).toBe(true);
      expect(r.penalidad.porcentaje).toBe(50);
      expect(r.penalidad.monto).toBe(5000);

      // Y queda escrito en el turno, que es lo que lee la 001b para cobrarlo.
      expect(r.turno.penalidadAplicada).toBe(true);
      expect(Number(r.turno.montoPenalidad)).toBe(5000);

      // El horario se libera igual: la penalidad no es una razón para seguir
      // ocupando la silla.
      expect(await bloquesOcupados()).toHaveLength(0);
    });

    pruebaConBase('el monto sale del precio del servicio de ese turno', async () => {
      // La tintura sale 25.000 y el corte 10.000. Si el precio llegara por
      // parámetro en vez de salir de la fila, acá se cobraría cualquier cosa.
      expect((await crearTurno(prisma, tintura())).ok).toBe(true);

      const r = await cancelarTurno(prisma, quien(antes(1)));
      expect(r.ok).toBe(true);
      if (!r.ok) return;

      expect(r.penalidad.monto).toBe(12500);
      expect(await bloquesOcupados()).toHaveLength(0); // los dos bloques
    });

    pruebaConBase('el borde de las 4 horas no tiene cargo, un minuto menos sí', async () => {
      // RF-5.1 dice "igual o mayor a la configurada", así que el borde exacto
      // es sin cargo. Es el minuto que decide si el cliente paga o no.
      expect((await crearTurno(prisma, corte())).ok).toBe(true);
      const justo = await cancelarTurno(prisma, quien(antes(4)));
      expect(justo.ok && justo.penalidad.hayPenalidad).toBe(false);

      expect((await crearTurno(prisma, corte())).ok).toBe(true);
      const tarde = await cancelarTurno(prisma, quien(new Date(antes(4).getTime() + 60 * 1000)));
      expect(tarde.ok && tarde.penalidad.hayPenalidad).toBe(true);
    });

    pruebaConBase('usa la política de la barbería del turno y no una fija', async () => {
      // La vecina cancela sin cargo hasta 24 h antes y cobra el 30 %. Con cinco
      // horas de anticipación, en la principal no habría cargo y acá sí.
      expect((await crearTurno(prisma, vecino())).ok).toBe(true);

      const r = await cancelarTurno(prisma, {
        barberiaId: ids.otraBarberia,
        clienteId: ids.clienteVecino,
        ahora: antes(5),
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;

      expect(r.penalidad.porcentaje).toBe(30);
      expect(r.penalidad.monto).toBe(3000);
    });

    pruebaConBase('una tintura libera los dos bloques', async () => {
      expect((await crearTurno(prisma, tintura())).ok).toBe(true);
      expect(await bloquesOcupados()).toHaveLength(2);

      expect((await cancelarTurno(prisma, quien(antes(25)))).ok).toBe(true);
      expect(await bloquesOcupados()).toHaveLength(0);
    });

    pruebaConBase('sin turno activo no hay nada que cancelar', async () => {
      expect(await cancelarTurno(prisma, quien(antes(25)))).toEqual({
        ok: false,
        error: 'SIN_TURNO',
      });
    });

    pruebaConBase('un turno ya cancelado no se cancela dos veces', async () => {
      expect((await crearTurno(prisma, corte())).ok).toBe(true);

      const primera = await cancelarTurno(prisma, quien(antes(1)));
      expect(primera.ok).toBe(true);
      if (!primera.ok) return;

      // El cliente dice que sí dos veces: la segunda no vuelve a aplicar la
      // penalidad ni mueve la fecha de cancelación.
      expect(await cancelarTurno(prisma, quien(antes(1)))).toEqual({
        ok: false,
        error: 'SIN_TURNO',
      });

      const enLaBase = await prisma.turno.findUniqueOrThrow({
        where: { id: primera.turno.id },
      });
      expect(enLaBase.canceladoEn?.toISOString()).toBe(primera.turno.canceladoEn?.toISOString());
      expect(Number(enLaBase.montoPenalidad)).toBe(5000);
    });

    pruebaConBase('dos cancelaciones simultáneas aplican la penalidad una sola vez', async () => {
      expect((await crearTurno(prisma, corte())).ok).toBe(true);

      const resultados = await Promise.all([
        cancelarTurno(prisma, quien(antes(1))),
        cancelarTurno(prisma, quien(antes(1))),
      ]);

      expect(resultados.filter((r) => r.ok)).toHaveLength(1);
      expect(resultados.filter((r) => !r.ok && r.error === 'SIN_TURNO')).toHaveLength(1);
      expect(await bloquesOcupados()).toHaveLength(0);
    });

    pruebaConBase('un turno que ya pasó no se cancela', async () => {
      expect((await crearTurno(prisma, corte())).ok).toBe(true);

      // Dos horas después del turno: cancelarlo no tiene sentido, y la
      // penalidad del que no se presenta es otra cosa (la 001b).
      const despues = new Date(INICIO.getTime() + 2 * 60 * 60 * 1000);
      expect(await cancelarTurno(prisma, quien(despues))).toEqual({
        ok: false,
        error: 'TURNO_YA_PASO',
      });

      // No se tocó nada: el turno sigue confirmado y su bloque ocupado.
      const enLaBase = await prisma.turno.findFirstOrThrow({
        where: { barberiaId: ids.barberia },
      });
      expect(enLaBase.estado).toBe('confirmado');
      expect(await bloquesOcupados()).toHaveLength(1);
    });

    pruebaConBase('con varios turnos activos cancela el más próximo', async () => {
      // RF-3.5 dice que no debería haber dos, pero la base los permite y el
      // cliente que escribe "cancelá" se refiere al que viene.
      const despues = new Date(INICIO.getTime() + 4 * 60 * 60 * 1000);
      expect((await crearTurno(prisma, corte())).ok).toBe(true);
      expect((await crearTurno(prisma, corte({ inicio: despues }))).ok).toBe(true);

      const r = await cancelarTurno(prisma, quien(antes(25)));
      expect(r.ok).toBe(true);
      if (!r.ok) return;

      expect(r.turno.inicio.toISOString()).toBe(INICIO.toISOString());
      // El otro queda intacto, con su bloque.
      const bloques = await bloquesOcupados();
      expect(bloques.map((b) => b.inicio.toISOString())).toEqual([despues.toISOString()]);
    });

    pruebaConBase('nadie puede cancelar el turno de otro', async () => {
      // El ejecutor inyecta el `clienteId` desde la conversación, así que esto
      // es el cerrojo final: ni el modelo ni un argumento inventado alcanzan
      // para tocar el turno de otra persona.
      const creado = await crearTurno(prisma, corte());
      expect(creado.ok).toBe(true);
      if (!creado.ok) return;

      const otro = await prisma.cliente.create({
        data: { barberiaId: ids.barberia, telefono: `${marca}-otro` },
      });

      expect(
        await cancelarTurno(prisma, {
          barberiaId: ids.barberia,
          clienteId: otro.id,
          ahora: antes(25),
        }),
      ).toEqual({ ok: false, error: 'SIN_TURNO' });

      // Y tampoco pidiéndolo por id desde otra barbería.
      expect(
        await cancelarTurno(prisma, {
          barberiaId: ids.otraBarberia,
          clienteId: ids.clienteVecino,
          turnoId: creado.turno.id,
          ahora: antes(25),
        }),
      ).toEqual({ ok: false, error: 'SIN_TURNO' });

      expect(await bloquesOcupados()).toHaveLength(1);
    });

    pruebaConBase('se puede pedir un turno puntual por id', async () => {
      const despues = new Date(INICIO.getTime() + 4 * 60 * 60 * 1000);
      expect((await crearTurno(prisma, corte())).ok).toBe(true);
      const segundo = await crearTurno(prisma, corte({ inicio: despues }));
      expect(segundo.ok).toBe(true);
      if (!segundo.ok) return;

      const r = await cancelarTurno(prisma, quien(antes(25), { turnoId: segundo.turno.id }));
      expect(r.ok).toBe(true);
      if (!r.ok) return;

      expect(r.turno.inicio.toISOString()).toBe(despues.toISOString());
      const bloques = await bloquesOcupados();
      expect(bloques.map((b) => b.inicio.toISOString())).toEqual([INICIO.toISOString()]);
    });

    pruebaConBase('rechaza un ahora inválido', async () => {
      expect((await crearTurno(prisma, corte())).ok).toBe(true);
      await expect(cancelarTurno(prisma, quien(new Date('no es una fecha')))).rejects.toThrow();
    });
  });

  /**
   * Los turnos que el cliente tiene por delante (T37, en plural desde A15).
   *
   * Lo necesita `preparar_turno` para RF-3.5 —"ya tenés turno el jueves a las
   * 11, ¿lo querés cambiar por este?"— y `consultar_turno` para RF-4.1, así que
   * vive acá y no adentro de un ejecutor.
   *
   * **Nació en singular y pasó a lista con RF-7.1.** Un cliente puede tener más
   * de un turno futuro, y con la función en singular el sistema no tenía cómo
   * enterarse del segundo: la base lo permitía y nadie lo miraba. Los dos
   * llamadores todavía se quedan con el primero —eso lo cambian A16 y A17—, y
   * eso se prueba en los tests de ellos; lo que cambia acá es de dónde sale el
   * dato. **DT6:** la singular no sobrevive al lado de la plural.
   */
  describe('turnosFuturosActivos (RF-3.5, RF-4.1, RF-7.1)', () => {
    /** Un rato antes del turno. Negativo para caer después. */
    const antesDel = (horas: number) => new Date(INICIO.getTime() - horas * 60 * 60 * 1000);
    const desde = (ahora: Date) => ({ barberiaId: ids.barberia, clienteId: ids.cliente, ahora });
    const enDias = (dias: number) => new Date(INICIO.getTime() + dias * 24 * 60 * 60 * 1000);
    /** El segundo turno de RF-7.1: una semana después del de siempre. */
    const LA_SEMANA_QUE_VIENE = enDias(7);

    pruebaConBase('sin ningún turno la lista viene vacía', async () => {
      // Vacía y no `null`: el que pregunta recorre, y no tiene que acordarse de
      // preguntar antes si hay algo.
      expect(await turnosFuturosActivos(prisma, desde(antesDel(1)))).toEqual([]);
    });

    pruebaConBase('devuelve el turno con los datos del servicio', async () => {
      await crearTurno(prisma, corte());

      const turnos = await turnosFuturosActivos(prisma, desde(antesDel(5)));

      expect(turnos).toHaveLength(1);
      const turno = turnos[0];
      if (turno === undefined) return;
      expect(turno.inicio.toISOString()).toBe(INICIO.toISOString());
      // El nombre, la duración y el precio salen de la base: son lo que el
      // ejecutor le muestra al cliente para que decida si lo cambia.
      expect(turno.servicio.nombre).toBe('Corte');
      expect(turno.servicio.duracionMin).toBe(40);
      expect(turno.precio).toBe(10000);
      expect(turno.nombreTercero).toBeNull();
    });

    pruebaConBase('con dos por delante vienen los dos, el más próximo primero', async () => {
      // **El corazón de RF-7.1**, y el test que cambió de expectativa: hasta
      // A15 decía "con dos turnos futuros devuelve el más próximo", porque la
      // función devolvía uno y el segundo era algo que la base permitía y el
      // sistema no sabía mirar. El orden es el del cliente: lo primero que
      // tiene por delante va primero.
      await crearTurno(prisma, corte({ inicio: LA_SEMANA_QUE_VIENE }));
      await crearTurno(prisma, corte());

      const turnos = await turnosFuturosActivos(prisma, desde(antesDel(5)));

      expect(turnos.map((turno) => turno.inicio.toISOString())).toEqual([
        INICIO.toISOString(),
        LA_SEMANA_QUE_VIENE.toISOString(),
      ]);
    });

    pruebaConBase('el precio es un número en todos y no solo en el primero', async () => {
      // `Turno.precio` es `Decimal` en la base y de este lado nadie quiere eso.
      // Con un turno la conversión se ve igual de bien hecha que mal hecha; el
      // que convierte solo el primero se delata recién con el segundo.
      await crearTurno(prisma, corte({ inicio: LA_SEMANA_QUE_VIENE }));
      await crearTurno(prisma, corte());

      const turnos = await turnosFuturosActivos(prisma, desde(antesDel(5)));

      expect(turnos.map((turno) => turno.precio)).toEqual([10000, 10000]);
      expect(turnos.every((turno) => typeof turno.precio === 'number')).toBe(true);
    });

    pruebaConBase('el cancelado no se cuela entre los que quedan', async () => {
      const masLejos = enDias(14);
      await crearTurno(prisma, corte());
      await crearTurno(prisma, corte({ inicio: LA_SEMANA_QUE_VIENE }));
      await crearTurno(prisma, corte({ inicio: masLejos }));
      // Cancela el más próximo, que es el de `INICIO`: los otros dos siguen.
      await cancelarTurno(prisma, {
        barberiaId: ids.barberia,
        clienteId: ids.cliente,
        ahora: antesDel(10),
      });

      const turnos = await turnosFuturosActivos(prisma, desde(antesDel(5)));

      expect(turnos.map((turno) => turno.inicio.toISOString())).toEqual([
        LA_SEMANA_QUE_VIENE.toISOString(),
        masLejos.toISOString(),
      ]);
    });

    pruebaConBase('un turno que ya pasó no cuenta', async () => {
      await crearTurno(prisma, corte());

      // Una hora después del turno: ya ocurrió, así que no impide sacar otro.
      expect(await turnosFuturosActivos(prisma, desde(antesDel(-1)))).toEqual([]);
    });

    pruebaConBase('el turno que arranca justo ahora todavía cuenta', async () => {
      await crearTurno(prisma, corte());

      // Mismo criterio que `cancelarTurno`: el turno de este minuto es el de
      // ahora, no uno que pasó.
      expect(await turnosFuturosActivos(prisma, desde(INICIO))).toHaveLength(1);
    });

    pruebaConBase('un turno cancelado no cuenta', async () => {
      await crearTurno(prisma, corte());
      await cancelarTurno(prisma, {
        barberiaId: ids.barberia,
        clienteId: ids.cliente,
        ahora: antesDel(10),
      });

      expect(await turnosFuturosActivos(prisma, desde(antesDel(5)))).toEqual([]);
    });

    pruebaConBase('el turno de otro cliente no cuenta', async () => {
      await crearTurno(prisma, vecino());

      expect(
        await turnosFuturosActivos(prisma, {
          barberiaId: ids.otraBarberia,
          clienteId: ids.cliente,
          ahora: antesDel(5),
        }),
      ).toEqual([]);
    });

    pruebaConBase('el turno del mismo cliente en otra barbería no cuenta', async () => {
      // El aislamiento no es cosmético: sin la barbería en el filtro, el turno
      // que alguien tiene en otro negocio le impediría sacar uno acá.
      await crearTurno(prisma, vecino());

      expect(
        await turnosFuturosActivos(prisma, {
          barberiaId: ids.barberia,
          clienteId: ids.clienteVecino,
          ahora: antesDel(5),
        }),
      ).toEqual([]);
    });

    pruebaConBase('trae el nombre del tercero cuando el turno es para otro', async () => {
      await crearTurno(prisma, corte({ nombreTercero: 'Benja' }));

      const turnos = await turnosFuturosActivos(prisma, desde(antesDel(5)));

      expect(turnos[0]?.nombreTercero).toBe('Benja');
    });

    pruebaConBase('rechaza un ahora inválido antes de consultar la base', async () => {
      // El mensaje, y no un `toThrow()` pelado: sin la validación, Prisma
      // también lanza al recibir un `Invalid Date` en el filtro, y el test
      // pasaría igual sin que nadie haya revisado nada.
      await expect(
        turnosFuturosActivos(prisma, desde(new Date('no es una fecha'))),
      ).rejects.toThrow(/no es una fecha válida/i);
    });
  });

  describe('cerrarTurnosVencidos (T52q)', () => {
    /**
     * El umbral es `fin`, no `inicio`: el turno del corte termina 40 minutos
     * después de `INICIO`, así que `despuesDel(1)` es una hora después del fin.
     */
    const despuesDel = (horas: number) => new Date(INICIO.getTime() + horas * 60 * 60 * 1000);
    const alcance = (ahora: Date, clienteId?: string) => ({
      barberiaId: ids.barberia,
      ...(clienteId === undefined ? {} : { clienteId }),
      ahora,
    });

    /** Los estados de los turnos de una barbería, del más viejo al más nuevo. */
    async function estados(barberiaId = ids.barberia) {
      const turnos = await prisma.turno.findMany({
        where: { barberiaId },
        orderBy: { inicio: 'asc' },
      });

      return turnos.map((turno) => turno.estado);
    }

    pruebaConBase('el turno que ya terminó pasa a completado', async () => {
      await crearTurno(prisma, corte());

      expect(await cerrarTurnosVencidos(prisma, alcance(despuesDel(1)))).toEqual({ marcados: 1 });
      expect(await estados()).toEqual(['completado']);
    });

    pruebaConBase('el turno que empezó y todavía no terminó no se toca', async () => {
      // No es un detalle de borde: mientras ese turno siga en `confirmado`, la
      // rama `TURNO_YA_PASO` de `cancelarTurno` sigue siendo alcanzable. Con el
      // umbral en `inicio` en vez de `fin`, el turno se cerraría en medio del
      // corte y cancelar contestaría `SIN_TURNO`.
      await crearTurno(prisma, corte());
      const enMedioDelCorte = new Date(INICIO.getTime() + 10 * 60 * 1000);

      expect(await cerrarTurnosVencidos(prisma, alcance(enMedioDelCorte))).toEqual({ marcados: 0 });
      expect(await estados()).toEqual(['confirmado']);
    });

    pruebaConBase('el turno que todavía no empezó no se toca', async () => {
      await crearTurno(prisma, corte());

      expect(await cerrarTurnosVencidos(prisma, alcance(despuesDel(-1)))).toEqual({ marcados: 0 });
      expect(await estados()).toEqual(['confirmado']);
    });

    pruebaConBase('el cancelado se queda cancelado', async () => {
      // Cerrar no es un repaso de todo lo viejo: el que se canceló ya tiene su
      // historia escrita, con su penalidad y su `canceladoEn`.
      await crearTurno(prisma, corte());
      await cancelarTurno(prisma, {
        barberiaId: ids.barberia,
        clienteId: ids.cliente,
        ahora: despuesDel(-10),
      });

      expect(await cerrarTurnosVencidos(prisma, alcance(despuesDel(1)))).toEqual({ marcados: 0 });
      expect(await estados()).toEqual(['cancelado']);
    });

    pruebaConBase('el turno vencido de la barbería vecina no se toca', async () => {
      await crearTurno(prisma, vecino());

      expect(await cerrarTurnosVencidos(prisma, alcance(despuesDel(1)))).toEqual({ marcados: 0 });
      expect(await estados(ids.otraBarberia)).toEqual(['confirmado']);
    });

    pruebaConBase('con un cliente cierra solo los suyos', async () => {
      // Es el alcance que usa el ciclo: el cliente que escribió. Los turnos de
      // los demás los cierra el barrido de la barbería, en el export.
      await crearTurno(prisma, corte());
      await crearTurno(prisma, corte({ clienteId: ids.otroCliente, inicio: SIGUIENTE }));

      expect(await cerrarTurnosVencidos(prisma, alcance(despuesDel(2), ids.cliente))).toEqual({
        marcados: 1,
      });
      expect(await estados()).toEqual(['completado', 'confirmado']);
    });

    pruebaConBase('sin cliente cierra todos los de la barbería, y dice cuántos', async () => {
      await crearTurno(prisma, corte());
      await crearTurno(prisma, corte({ clienteId: ids.otroCliente, inicio: SIGUIENTE }));

      expect(await cerrarTurnosVencidos(prisma, alcance(despuesDel(2)))).toEqual({ marcados: 2 });
      expect(await estados()).toEqual(['completado', 'completado']);
    });

    pruebaConBase('correrlo dos veces no cambia nada la segunda', async () => {
      await crearTurno(prisma, corte());
      await cerrarTurnosVencidos(prisma, alcance(despuesDel(1)));

      expect(await cerrarTurnosVencidos(prisma, alcance(despuesDel(1)))).toEqual({ marcados: 0 });
      expect(await estados()).toEqual(['completado']);
    });

    pruebaConBase('no libera la agenda: el horario que pasó no vuelve a ofrecerse', async () => {
      // Cerrar el turno escribe un dato y nada más. Los bloques se borran solo
      // al cancelar (RF-5.1): si esto los borrara, la agenda de ayer cambiaría
      // sola y el turno que ocurrió dejaría su horario libre.
      await crearTurno(prisma, corte());
      await cerrarTurnosVencidos(prisma, alcance(despuesDel(1)));

      expect(await bloquesOcupados()).toHaveLength(1);
    });

    pruebaConBase('rechaza un ahora inválido antes de tocar la base', async () => {
      // El mensaje y no un `toThrow()` pelado, por lo mismo que en
      // `turnosFuturosActivos`: sin la validación, Prisma también lanza con un
      // `Invalid Date` en el filtro y el test pasaría sin probar nada.
      await expect(
        cerrarTurnosVencidos(prisma, alcance(new Date('no es una fecha'))),
      ).rejects.toThrow(/no es una fecha válida/i);
    });
  });
});
