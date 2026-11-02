import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { clasificarRemitente, esAdministrador } from '../../src/conversation/remitente';
import { abrirConversacion } from '../../src/conversation/state';

/**
 * De quién viene el mensaje (RF-6.12).
 *
 * Dos cosas distintas se prueban acá. `esAdministrador` es pura y corre sin
 * nada: lo que verifica es que el barbero se reconozca escrito de cualquiera de
 * las dos formas del número argentino (D12) y, sobre todo, que **nadie más** se
 * reconozca como él. `clasificarRemitente` va contra Postgres de verdad, porque
 * lo que hay que ver es qué filas quedan: el `@@unique([barberiaId, telefono])`
 * que hace que dos mensajes del mismo desconocido no creen dos clientes, y el
 * corte del administrador, que se mide por lo que **no** se escribió.
 *
 * Los datos son propios —dos barberías de prueba que se borran al final— y no
 * se toca la barbería del piloto que carga el seed.
 */
const prisma = new PrismaClient();
let hayBase = false;

const PREFIJO = 'test-remitente-';
const marca = `${PREFIJO}${Date.now()}`;
const ids = { barberia: '', otraBarberia: '' };

/**
 * Números ficticios del rango 341-555, en forma canónica. El del barbero y el
 * del negocio son distintos a propósito: son dos columnas distintas y confundir
 * una con la otra es uno de los mutantes.
 */
const ADMIN = '543415559001';
const ADMIN_VECINA = '543415559011';
const CLIENTE = '543415559002';
const OTRO_CLIENTE = '543415559003';

/** Un martes de 2027 a las 10:00 de Funes: lejos de cualquier dato real. */
const AHORA = new Date('2027-05-04T13:00:00.000Z');

async function borrarBarberias(barberias: string[]) {
  if (barberias.length === 0) return;
  const where = { barberiaId: { in: barberias } };
  await prisma.conversacion.deleteMany({ where });
  await prisma.cliente.deleteMany({ where });
  await prisma.barberia.deleteMany({ where: { id: { in: barberias } } });
}

/** La zona no la mira este módulo; viaja en `BarberiaDelMensaje` para el compositor (T41). */
const ZONA = 'America/Argentina/Cordoba';

/** Lo poco de la barbería que hace falta para saber quién escribe. */
const principal = () => ({ id: ids.barberia, telefonoAdmin: ADMIN, zonaHoraria: ZONA });
const vecina = () => ({ id: ids.otraBarberia, telefonoAdmin: ADMIN_VECINA, zonaHoraria: ZONA });

const contarClientes = (barberiaId = ids.barberia) =>
  prisma.cliente.count({ where: { barberiaId } });
const contarConversaciones = (barberiaId = ids.barberia) =>
  prisma.conversacion.count({ where: { barberiaId } });

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    hayBase = true;
  } catch {
    return; // Sin base: cada test que la necesita se saltea solo.
  }

  // Una corrida anterior interrumpida deja sus filas acá, y el test del seed
  // cuenta las de la base: se limpian antes de empezar.
  const viejas = await prisma.barberia.findMany({
    where: { telefono: { startsWith: PREFIJO } },
    select: { id: true },
  });
  await borrarBarberias(viejas.map((b) => b.id));

  const nueva = (nombre: string, telefonoAdmin: string) =>
    prisma.barberia.create({
      data: {
        nombre,
        // El número del negocio en la Cloud API, que no es el del barbero.
        telefono: `${marca}-${nombre}`,
        whatsappPhoneNumberId: `${marca}-${nombre}`,
        telefonoAdmin,
        direccion: 'Funes',
      },
    });

  ids.barberia = (await nueva('principal', ADMIN)).id;
  ids.otraBarberia = (await nueva('vecina', ADMIN_VECINA)).id;
}, 30000);

beforeEach(async () => {
  // Cada test arranca sin clientes ni conversaciones: lo que se mira es qué
  // dejó escrito este mensaje y nada más.
  if (!hayBase) return;
  const where = { barberiaId: { in: [ids.barberia, ids.otraBarberia] } };
  await prisma.conversacion.deleteMany({ where });
  await prisma.cliente.deleteMany({ where });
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

/**
 * El tramo del ciclo que esta tarea habilita: clasificar y, **solo si es un
 * cliente**, abrir su conversación. Es el orden que fija el plan —quién escribe
 * es el paso 3 y guardar es el 5— y es lo mínimo del orquestador (T29) que hace
 * falta para que el "hecho cuando" se pueda medir: sin este tramo, "no crea
 * `Cliente` ni `Conversacion`" lo cumpliría también un archivo vacío.
 */
async function tramoDelCiclo(telefono: string, barberia = principal()) {
  const remitente = await clasificarRemitente(prisma, barberia, telefono);
  if (remitente.tipo === 'administrador') return remitente;

  await abrirConversacion(
    prisma,
    { barberiaId: barberia.id, clienteId: remitente.clienteId },
    { sesionNueva: true, ahora: AHORA },
  );
  return remitente;
}

describe('remitente.ts', () => {
  describe('lo que la tarea pide', () => {
    pruebaConBase('un mensaje desde el telefonoAdmin no crea Cliente ni Conversacion', async () => {
      const remitente = await tramoDelCiclo(ADMIN);

      expect(remitente.tipo).toBe('administrador');
      expect(await contarClientes()).toBe(0);
      expect(await contarConversaciones()).toBe(0);
    });

    pruebaConBase('el mismo tramo, para un cliente, sí crea las dos', async () => {
      // El contraste es lo que hace que el test de arriba signifique algo: si
      // este tramo no escribiera nunca, aquel pasaría por el motivo equivocado.
      const remitente = await tramoDelCiclo(CLIENTE);

      expect(remitente.tipo).toBe('cliente');
      expect(await contarClientes()).toBe(1);
      expect(await contarConversaciones()).toBe(1);
    });
  });

  describe('esAdministrador: reconocer al barbero', () => {
    it('reconoce al barbero escrito con el 9 de los celulares', () => {
      // Es el escenario que pide la tabla de tests del plan: el barbero
      // reconocido escrito de las dos maneras.
      expect(esAdministrador(principal(), '5493415559001')).toBe(true);
      expect(esAdministrador(principal(), '543415559001')).toBe(true);
    });

    it('reconoce al barbero guardado con el 9, con + y con separadores', () => {
      // La columna la carga una persona al dar de alta la barbería: el seed del
      // piloto guarda `+549…` tal como viene del entorno.
      const comoLoCargaron = {
        id: ids.barberia,
        telefonoAdmin: '+54 9 341 555-9001',
        zonaHoraria: ZONA,
      };

      expect(esAdministrador(comoLoCargaron, ADMIN)).toBe(true);
      expect(esAdministrador(comoLoCargaron, '5493415559001')).toBe(true);
    });

    it('un cliente cualquiera no es el barbero', () => {
      expect(esAdministrador(principal(), CLIENTE)).toBe(false);
    });

    it('un número que difiere en un dígito no es el barbero', () => {
      expect(esAdministrador(principal(), '543415559000')).toBe(false);
    });

    it('un número de otro país que termina igual no es el barbero', () => {
      // Sin el ancla de T19 este número se convertiría exactamente en el del
      // barbero. Acá se verifica que no pase desde este lado.
      expect(esAdministrador(principal(), '495493415559001')).toBe(false);
    });

    it('el barbero de una barbería no es administrador de la otra', () => {
      expect(esAdministrador(vecina(), ADMIN)).toBe(false);
      expect(esAdministrador(principal(), ADMIN_VECINA)).toBe(false);
      expect(esAdministrador(vecina(), ADMIN_VECINA)).toBe(true);
    });
  });

  describe('esAdministrador: lo que no puede pasar nunca', () => {
    it('un telefonoAdmin ilegible no convierte a nadie en administrador', () => {
      // El caso catastrófico: si un `telefonoAdmin` mal cargado devolviera la
      // cadena vacía, cualquier cliente la igualaría y pasaría a ser el barbero.
      const malCargada = {
        id: ids.barberia,
        telefonoAdmin: 'preguntarle al barbero',
        zonaHoraria: ZONA,
      };
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      expect(esAdministrador(malCargada, CLIENTE)).toBe(false);
      expect(esAdministrador(malCargada, '')).toBe(false);
    });

    it('un telefonoAdmin vacío tampoco', () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      expect(esAdministrador({ id: ids.barberia, telefonoAdmin: '', zonaHoraria: ZONA }, '')).toBe(
        false,
      );
    });

    it('un telefonoAdmin ilegible queda registrado, sin el número en el log', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const malCargada = { id: 'brb-1', telefonoAdmin: '0341 15 555-9001', zonaHoraria: ZONA };

      esAdministrador(malCargada, CLIENTE);

      expect(warn).toHaveBeenCalledTimes(1);
      const escrito = String(warn.mock.calls[0]?.[0]);
      expect(escrito).toContain('brb-1');
      expect(escrito).not.toContain('555');
    });

    it('no tira con un telefonoAdmin ilegible: una barbería mal cargada no deja a todos sin atención', () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      expect(() =>
        esAdministrador({ id: 'brb-1', telefonoAdmin: 'x', zonaHoraria: ZONA }, CLIENTE),
      ).not.toThrow();
    });

    it('no tira con un remitente ilegible, y no es administrador', () => {
      // El parser ya lo normalizó en el borde, así que esto no debería llegar;
      // preguntar quién escribe no puede ser lo que voltee el ciclo.
      expect(esAdministrador(principal(), 'hola')).toBe(false);
      expect(esAdministrador(principal(), '')).toBe(false);
    });
  });

  describe('clasificarRemitente: el barbero', () => {
    pruebaConBase('devuelve administrador y no toca la base', async () => {
      const remitente = await clasificarRemitente(prisma, principal(), ADMIN);

      expect(remitente).toEqual({ tipo: 'administrador' });
      expect(await contarClientes()).toBe(0);
    });

    pruebaConBase('tampoco lo toca escrito con el 9', async () => {
      const remitente = await clasificarRemitente(prisma, principal(), '5493415559001');

      expect(remitente.tipo).toBe('administrador');
      expect(await contarClientes()).toBe(0);
    });

    pruebaConBase('no lo convierte en cliente aunque ya tenga una fila', async () => {
      // Puede tenerla: se la creó una versión anterior, o se cargó a mano un
      // turno a su nombre. El corte vale igual.
      await prisma.cliente.create({ data: { barberiaId: ids.barberia, telefono: ADMIN } });

      const remitente = await clasificarRemitente(prisma, principal(), ADMIN);

      expect(remitente.tipo).toBe('administrador');
      expect(await contarClientes()).toBe(1);
    });

    pruebaConBase('el barbero de otra barbería es un cliente como cualquiera', async () => {
      // Pasa de verdad: el barbero le escribe al agente de un colega.
      const remitente = await clasificarRemitente(prisma, principal(), ADMIN_VECINA);

      expect(remitente.tipo).toBe('cliente');
      expect(await contarClientes()).toBe(1);
      expect(await contarClientes(ids.otraBarberia)).toBe(0);
    });
  });

  describe('clasificarRemitente: el cliente', () => {
    pruebaConBase('un desconocido queda registrado con su teléfono y sin nombre', async () => {
      const remitente = await clasificarRemitente(prisma, principal(), CLIENTE);

      expect(remitente).toEqual({ tipo: 'cliente', clienteId: expect.any(String), nombre: null });
      const fila = await prisma.cliente.findUniqueOrThrow({
        where: { barberiaId_telefono: { barberiaId: ids.barberia, telefono: CLIENTE } },
      });
      expect(fila.nombre).toBeNull();
      // Es la fila que se devolvió, no otra.
      expect(remitente.tipo === 'cliente' && remitente.clienteId).toBe(fila.id);
    });

    pruebaConBase('un cliente que ya existe no se duplica y vuelve con su nombre', async () => {
      const { id } = await prisma.cliente.create({
        data: { barberiaId: ids.barberia, telefono: CLIENTE, nombre: 'Rodrigo' },
      });

      const remitente = await clasificarRemitente(prisma, principal(), CLIENTE);

      expect(remitente).toEqual({ tipo: 'cliente', clienteId: id, nombre: 'Rodrigo' });
      expect(await contarClientes()).toBe(1);
    });

    pruebaConBase('el cliente guardado con el 9 es el mismo que escribe sin él', async () => {
      // Es la mitad de D12 que mira a RF-1.2: si no se reconociera, entraría
      // como nuevo y se le volvería a pedir el nombre.
      const { id } = await prisma.cliente.create({
        data: { barberiaId: ids.barberia, telefono: CLIENTE, nombre: 'Rodrigo' },
      });

      const remitente = await clasificarRemitente(prisma, principal(), '5493415559002');

      expect(remitente).toEqual({ tipo: 'cliente', clienteId: id, nombre: 'Rodrigo' });
      expect(await contarClientes()).toBe(1);
    });

    pruebaConBase('el teléfono se guarda en forma canónica, no como vino', async () => {
      await clasificarRemitente(prisma, principal(), '+54 9 341 555-9002');

      const filas = await prisma.cliente.findMany({ where: { barberiaId: ids.barberia } });
      expect(filas).toHaveLength(1);
      expect(filas[0]?.telefono).toBe(CLIENTE);
    });

    pruebaConBase('dos mensajes del mismo desconocido dejan un solo cliente', async () => {
      // El lock (T25) debería impedir que pasen juntos, pero el `@@unique`
      // rechaza la segunda inserción y eso no puede volar el ciclo.
      const [uno, dos] = await Promise.all([
        clasificarRemitente(prisma, principal(), CLIENTE),
        clasificarRemitente(prisma, principal(), CLIENTE),
      ]);

      expect(await contarClientes()).toBe(1);
      expect(uno.tipo === 'cliente' && uno.clienteId).toBe(dos.tipo === 'cliente' && dos.clienteId);
    });

    pruebaConBase('el mismo teléfono en otra barbería es otro cliente', async () => {
      const aca = await clasificarRemitente(prisma, principal(), CLIENTE);
      const alla = await clasificarRemitente(prisma, vecina(), CLIENTE);

      expect(aca.tipo === 'cliente' && aca.clienteId).not.toBe(
        alla.tipo === 'cliente' && alla.clienteId,
      );
      expect(await contarClientes()).toBe(1);
      expect(await contarClientes(ids.otraBarberia)).toBe(1);
    });

    pruebaConBase('dos clientes distintos de la misma barbería no se mezclan', async () => {
      const uno = await clasificarRemitente(prisma, principal(), CLIENTE);
      const otro = await clasificarRemitente(prisma, principal(), OTRO_CLIENTE);

      expect(uno.tipo === 'cliente' && uno.clienteId).not.toBe(
        otro.tipo === 'cliente' && otro.clienteId,
      );
      expect(await contarClientes()).toBe(2);
    });

    pruebaConBase('no abre la conversación: eso es de state.ts', async () => {
      // Abrirla necesita saber si la sesión es nueva, y eso lo sabe el historial
      // (T24). Clasificar no es el momento.
      await clasificarRemitente(prisma, principal(), CLIENTE);

      expect(await contarConversaciones()).toBe(0);
    });

    pruebaConBase('un remitente ilegible tira en vez de guardar basura', async () => {
      // Acá sí tira, al revés que `esAdministrador`: un `telefonoAdmin` mal
      // cargado afecta a toda la barbería, pero un remitente ilegible es este
      // mensaje y nada más, y guardarlo mal deja una fila que no coincide con
      // nada (D12). El error no lleva el número: termina en un log.
      const error = await clasificarRemitente(prisma, principal(), '0341 15 555-9002').then(
        () => null,
        (e: unknown) => e,
      );

      expect(error).toBeInstanceOf(Error);
      // El mensaje de T19 trae un `+54 9 341 555-1234` de ejemplo; lo que no
      // puede traer son los dígitos de quien escribió.
      expect(String(error)).not.toContain('9002');
      expect(await contarClientes()).toBe(0);
    });
  });
});
