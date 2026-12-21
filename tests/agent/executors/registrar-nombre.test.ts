import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PuertosDelEspejo } from '../../../src/agent/executors/espejo';
import { capitalizar, registrarNombre } from '../../../src/agent/executors/registrar-nombre';

/**
 * Guardar cómo se llama el cliente (RF-1.4) y cambiarlo cuando lo pide
 * (RF-1.5).
 *
 * Es el primer ejecutor que **escribe**, así que va contra Postgres: lo que hay
 * que ver es que la fila quede modificada, y que el `clienteId` de otra
 * barbería no se toque aunque llegue hasta acá.
 */

const prisma = new PrismaClient();
let hayBase = false;

const PREFIJO = 'test-nombre-';
const marca = `${PREFIJO}${Date.now()}`;
const ids = {
  barberia: '',
  otra: '',
  sinNombre: '',
  conNombre: '',
  deLaOtra: '',
  servicio: '',
};

/** Un martes de 2027, lejos de cualquier dato real. */
const AHORA = new Date('2027-05-04T13:00:00.000Z');
const DIA_MS = 24 * 60 * 60 * 1000;

/**
 * El puerto del espejo (C18), que anota lo que se encoló.
 *
 * Qué hace el job no es asunto de este archivo: acá importa **cuáles** turnos se
 * encolan, y que un encolado que falla no voltee el nombre que ya se guardó.
 */
function espejoFalso(alEncolar?: (turnoId: string) => Promise<void>) {
  const encolados: string[] = [];

  const puertos: PuertosDelEspejo = {
    encolarCreacion: async () => undefined,
    encolarActualizacion: async (turnoId) => {
      encolados.push(turnoId);
      if (alEncolar !== undefined) await alEncolar(turnoId);
    },
    encolarBorrado: async () => undefined,
  };

  return { encolados, puertos };
}

async function borrarBarberias(barberias: string[]) {
  if (barberias.length === 0) return;
  const where = { barberiaId: { in: barberias } };
  await prisma.bloqueOcupado.deleteMany({ where });
  await prisma.turno.deleteMany({ where });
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
        telefonoAdmin: '543415559201',
        direccion: 'San Martín 1234, Funes',
      },
    })
  ).id;

  ids.otra = (
    await prisma.barberia.create({
      data: {
        nombre: 'La otra',
        telefono: `${marca}-otra`,
        whatsappPhoneNumberId: `${marca}-otra`,
        telefonoAdmin: '543415559202',
        direccion: 'Otra calle 1',
      },
    })
  ).id;

  ids.sinNombre = (
    await prisma.cliente.create({
      data: { barberiaId: ids.barberia, telefono: '543415550001' },
    })
  ).id;

  ids.conNombre = (
    await prisma.cliente.create({
      data: { barberiaId: ids.barberia, telefono: '543415550002', nombre: 'Juan' },
    })
  ).id;

  ids.deLaOtra = (
    await prisma.cliente.create({
      data: { barberiaId: ids.otra, telefono: '543415550003', nombre: 'Intocable' },
    })
  ).id;

  ids.servicio = (
    await prisma.servicio.create({
      data: {
        barberiaId: ids.barberia,
        nombre: 'Corte de pelo',
        nombreCorto: 'Corte',
        categoria: 'Cortes de pelo',
        precio: 12000,
        duracionMin: 50,
        bloques: 2,
      },
      select: { id: true },
    })
  ).id;
}, 30000);

beforeEach(async () => {
  if (!hayBase) return;
  await prisma.turno.deleteMany({ where: { barberiaId: { in: [ids.barberia, ids.otra] } } });

  // **Los nombres también, y esto se encontró con A6.** El `beforeEach` limpiaba
  // los turnos y nada más, así que el nombre que escribía un test se lo
  // encontraba el siguiente: para cuando corrían los del espejo, `sinNombre` ya
  // se llamaba "Mateo" y volvían a escribirle el mismo valor sin que se notara.
  // Desde que el ejecutor no reescribe lo que ya está, eso dejaba dos tests en
  // rojo diciendo la verdad. Cada uno arranca de la fila como la declara el
  // fixture.
  await prisma.cliente.update({ where: { id: ids.sinNombre }, data: { nombre: null } });
  await prisma.cliente.update({ where: { id: ids.conNombre }, data: { nombre: 'Juan' } });
});

/** Un turno de este cliente, corrido respecto de AHORA. */
async function nuevoTurno(
  clienteId: string,
  desplazamientoMs: number,
  estado: 'confirmado' | 'cancelado' = 'confirmado',
): Promise<string> {
  const inicio = new Date(AHORA.getTime() + desplazamientoMs);

  const turno = await prisma.turno.create({
    data: {
      barberiaId: ids.barberia,
      clienteId,
      servicioId: ids.servicio,
      inicio,
      fin: new Date(inicio.getTime() + 50 * 60 * 1000),
      precio: 12000,
      estado,
    },
    select: { id: true },
  });

  return turno.id;
}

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

async function nombreDe(clienteId: string): Promise<string | null> {
  const cliente = await prisma.cliente.findUnique({
    where: { id: clienteId },
    select: { nombre: true },
  });

  return cliente?.nombre ?? null;
}

describe('cómo queda escrito (lo que el barbero lee en el Calendar)', () => {
  // Sin base: es una función pura. Lo que se guarda es lo que el barbero ve en
  // el Calendar y lo que el agente usa para saludar, y en el celular casi nadie
  // arranca con mayúscula.
  it('la primera en mayúscula, que es como nadie escribe en el celular', () => {
    expect(capitalizar('juan')).toBe('Juan');
    expect(capitalizar('juan manuel')).toBe('Juan Manuel');
  });

  it('un nombre entero en mayúsculas se baja', () => {
    // Pasa seguido entre los clientes más grandes, que son los que el barbero
    // nombró como el caso difícil.
    expect(capitalizar('JUAN')).toBe('Juan');
    expect(capitalizar('JUAN CARLOS')).toBe('Juan Carlos');
  });

  it('las partículas de adentro quedan en minúscula', () => {
    expect(capitalizar('juan de la torre')).toBe('Juan de la Torre');
    expect(capitalizar('MARIA DEL CARMEN')).toBe('Maria del Carmen');
  });

  it('lo que vino con forma propia no se toca', () => {
    // Una mayúscula adentro es una decisión de su dueño, no el teclado.
    expect(capitalizar('McCarthy')).toBe('McCarthy');
    expect(capitalizar('JP')).toBe('JP');
    expect(capitalizar('Ana María')).toBe('Ana María');
  });

  it('el acento y la eñe también', () => {
    expect(capitalizar('josé')).toBe('José');
    expect(capitalizar('ñoño')).toBe('Ñoño');
  });
});

describe('guardar el nombre (RF-1.4)', () => {
  prueba('lo deja en la fila del cliente', async () => {
    const salida = await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.sinNombre, ahora: AHORA },
      { nombre: 'Mateo' },
      espejoFalso().puertos,
    );

    expect(salida).toEqual({ resultado: 'ok', nombre: 'Mateo' });
    expect(await nombreDe(ids.sinNombre)).toBe('Mateo');
  });

  prueba('se guarda capitalizado, no como vino del teclado', async () => {
    const salida = await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.sinNombre, ahora: AHORA },
      { nombre: 'juan' },
      espejoFalso().puertos,
    );

    expect(salida).toEqual({ resultado: 'ok', nombre: 'Juan' });
    expect(await nombreDe(ids.sinNombre)).toBe('Juan');
  });

  prueba('devuelve el nombre guardado, que es lo que el mensaje va a usar', async () => {
    // El compositor (T41) saluda con este valor. Si devolviera el crudo, el
    // cliente leería su nombre escrito distinto a como quedó registrado.
    const salida = await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.sinNombre, ahora: AHORA },
      { nombre: '  Ana   María  ' },
      espejoFalso().puertos,
    );

    if (salida.resultado !== 'ok') throw new Error('se esperaba ok');
    expect(salida.nombre).toBe(await nombreDe(ids.sinNombre));
  });

  prueba('junta los espacios de adentro, no solo los de las puntas', async () => {
    // El teclado del celular mete espacios de más. "Ana   María" guardado tal
    // cual se lee mal en el saludo y en la agenda del barbero.
    await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.sinNombre, ahora: AHORA },
      { nombre: '  Ana   María  ' },
      espejoFalso().puertos,
    );

    expect(await nombreDe(ids.sinNombre)).toBe('Ana María');
  });
});

describe('lo que no es un nombre', () => {
  prueba('en blanco da NOMBRE_INVALIDO y no pisa el que ya había', async () => {
    // Por el camino de Claude no llega: el esquema de T32 lo rechaza antes.
    // La rama existe porque a este ejecutor también lo van a llamar los atajos
    // de T45, y escribir un nombre vacío dejaría al barbero con un cliente sin
    // identificar en la agenda.
    await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.sinNombre, ahora: AHORA },
      { nombre: 'Valido' },
      espejoFalso().puertos,
    );

    const salida = await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.sinNombre, ahora: AHORA },
      { nombre: '   ' },
      espejoFalso().puertos,
    );

    expect(salida.resultado).toBe('NOMBRE_INVALIDO');
    expect(await nombreDe(ids.sinNombre)).toBe('Valido');
  });
});

describe('cambiar el nombre (RF-1.5)', () => {
  prueba('pisa el que ya estaba, sin pedir ningún otro dato', async () => {
    const salida = await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.conNombre, ahora: AHORA },
      { nombre: 'Juan Carlos' },
      espejoFalso().puertos,
    );

    expect(salida.resultado).toBe('ok');
    expect(await nombreDe(ids.conNombre)).toBe('Juan Carlos');
  });
});

describe('el aislamiento entre barberías', () => {
  prueba('un cliente de otra barbería no se toca', async () => {
    // El `clienteId` lo pone el backend desde la conversación, no el modelo,
    // así que llegar acá con uno ajeno sería un bug nuestro. Que falle fuerte
    // y no escriba es lo que hace que ese bug se vea en vez de corromper datos
    // de otro inquilino en silencio.
    await expect(
      registrarNombre(
        prisma,
        { barberiaId: ids.barberia, clienteId: ids.deLaOtra, ahora: AHORA },
        { nombre: 'Pisado' },
        espejoFalso().puertos,
      ),
    ).rejects.toThrow();

    expect(await nombreDe(ids.deLaOtra)).toBe('Intocable');
  });

  prueba('un cliente que no existe tampoco pasa en silencio', async () => {
    await expect(
      registrarNombre(
        prisma,
        { barberiaId: ids.barberia, clienteId: 'no-existe', ahora: AHORA },
        { nombre: 'Nadie' },
        espejoFalso().puertos,
      ),
    ).rejects.toThrow();
  });
});

describe('el nombre que ya estaba (A6)', () => {
  /**
   * **Medido dos veces: el 2026-11-21 y en el Anexo 3.** El primer ciclo de la
   * sesion fue `19:21:02 registrar_nombre -> ok` y le escribio a la fila el
   * nombre que ya estaba guardado desde el 2026-11-12. No rompia nada --el
   * valor es el mismo-- pero se gastaba el ciclo del saludo, que es justo el
   * que RF-6 quiere.
   *
   * Y cuesta mas que un ciclo: el ejecutor encola un job de calendario **por
   * cada turno futuro**, asi que una escritura redundante manda a reescribir
   * eventos de Google que no cambian en nada.
   */
  async function ponerleDeNombre(clienteId: string, nombre: string): Promise<void> {
    await prisma.cliente.update({ where: { id: clienteId }, data: { nombre } });
  }

  prueba('el mismo nombre no encola un solo job de calendario', async () => {
    await ponerleDeNombre(ids.conNombre, 'Mateo');
    await nuevoTurno(ids.conNombre, DIA_MS);
    const espejo = espejoFalso();

    const salida = await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.conNombre, ahora: AHORA },
      { nombre: 'Mateo' },
      espejo.puertos,
    );

    expect(salida.resultado).toBe('ok');
    expect(espejo.encolados).toEqual([]);
  });

  prueba('y tampoco toca la fila', async () => {
    await ponerleDeNombre(ids.conNombre, 'Mateo');
    const escribir = vi.spyOn(prisma.cliente, 'updateMany');

    try {
      await registrarNombre(
        prisma,
        { barberiaId: ids.barberia, clienteId: ids.conNombre, ahora: AHORA },
        { nombre: 'Mateo' },
        espejoFalso().puertos,
      );

      expect(escribir).not.toHaveBeenCalled();
    } finally {
      escribir.mockRestore();
    }
  });

  prueba('el mismo nombre escrito de otra manera tampoco, que es el caso fino', async () => {
    // La comparacion va **despues** de normalizar: "  mateo " es el mismo
    // nombre que "Mateo", y compararlo crudo lo haria escribir igual.
    await ponerleDeNombre(ids.conNombre, 'Mateo');
    await nuevoTurno(ids.conNombre, DIA_MS);
    const espejo = espejoFalso();

    const salida = await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.conNombre, ahora: AHORA },
      { nombre: '  mateo  ' },
      espejo.puertos,
    );

    expect(salida.resultado).toBe('ok');
    expect(await nombreDe(ids.conNombre)).toBe('Mateo');
    expect(espejo.encolados).toEqual([]);
  });

  prueba('pero uno distinto se escribe y encola, que es RF-1.5 intacto', async () => {
    await ponerleDeNombre(ids.conNombre, 'Mateo');
    const turno = await nuevoTurno(ids.conNombre, DIA_MS);
    const espejo = espejoFalso();

    const salida = await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.conNombre, ahora: AHORA },
      { nombre: 'Lucas' },
      espejo.puertos,
    );

    expect(salida.resultado).toBe('ok');
    expect(await nombreDe(ids.conNombre)).toBe('Lucas');
    expect(espejo.encolados).toEqual([turno]);
  });

  prueba('el cliente de otra barberia sigue sin tocarse y avisa', async () => {
    // La guardia del inquilino no se puede haber aflojado con la comparacion
    // nueva: si la fila no es de esta barberia, no se lee ni se escribe nada.
    await expect(
      registrarNombre(
        prisma,
        { barberiaId: ids.barberia, clienteId: ids.deLaOtra, ahora: AHORA },
        { nombre: 'Intocable' },
        espejoFalso().puertos,
      ),
    ).rejects.toThrow(/no es de la barber/i);

    expect(await nombreDe(ids.deLaOtra)).toBe('Intocable');
  });
});

describe('el espejo del calendario (C18, RF-2.3)', () => {
  prueba('encola un job por cada turno futuro confirmado', async () => {
    // Decisión del builder: todos y no solo el próximo. RF-3.5 dice que hay uno,
    // pero la base permite dos, y el segundo se quedaría con el teléfono en vez
    // del nombre para siempre.
    const primero = await nuevoTurno(ids.sinNombre, DIA_MS);
    const segundo = await nuevoTurno(ids.sinNombre, 2 * DIA_MS);
    const espejo = espejoFalso();

    await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.sinNombre, ahora: AHORA },
      { nombre: 'Mateo' },
      espejo.puertos,
    );

    expect([...espejo.encolados].sort()).toEqual([primero, segundo].sort());
  });

  prueba('no encola los pasados, ni los cancelados, ni los de otro cliente', async () => {
    await nuevoTurno(ids.sinNombre, -DIA_MS);
    await nuevoTurno(ids.sinNombre, DIA_MS, 'cancelado');
    await nuevoTurno(ids.conNombre, DIA_MS);
    const suyo = await nuevoTurno(ids.sinNombre, DIA_MS);
    const espejo = espejoFalso();

    await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.sinNombre, ahora: AHORA },
      { nombre: 'Mateo' },
      espejo.puertos,
    );

    expect(espejo.encolados).toEqual([suyo]);
  });

  prueba('sin turnos por delante no encola nada', async () => {
    const espejo = espejoFalso();

    const salida = await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.sinNombre, ahora: AHORA },
      { nombre: 'Mateo' },
      espejo.puertos,
    );

    expect(salida.resultado).toBe('ok');
    expect(espejo.encolados).toEqual([]);
  });

  prueba('un nombre que no es un nombre no encola nada', async () => {
    await nuevoTurno(ids.sinNombre, DIA_MS);
    const espejo = espejoFalso();

    const salida = await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.sinNombre, ahora: AHORA },
      { nombre: '   ' },
      espejo.puertos,
    );

    expect(salida.resultado).toBe('NOMBRE_INVALIDO');
    expect(espejo.encolados).toEqual([]);
  });

  prueba('si el encolado falla, el nombre sigue guardado y la salida sigue ok (D10)', async () => {
    // El nombre **ya se escribió**. Un Redis caído no puede hacer que el cliente
    // reciba un error por algo que sí quedó guardado.
    await nuevoTurno(ids.sinNombre, DIA_MS);
    const registro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const espejo = espejoFalso(async () => {
      throw new Error('Redis no contesta');
    });

    const salida = await registrarNombre(
      prisma,
      { barberiaId: ids.barberia, clienteId: ids.sinNombre, ahora: AHORA },
      { nombre: 'Mateo' },
      espejo.puertos,
    );

    expect(salida.resultado).toBe('ok');
    expect(await nombreDe(ids.sinNombre)).toBe('Mateo');
    expect(registro).toHaveBeenCalledTimes(1);
    expect(String(registro.mock.calls[0]?.[0])).toContain('[calendario]');
    registro.mockRestore();
  });
});
