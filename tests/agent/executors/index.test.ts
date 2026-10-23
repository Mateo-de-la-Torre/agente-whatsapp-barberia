import 'dotenv/config';
import { type Prisma, PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crearEjecutor, RESULTADO_ARGUMENTOS_INVALIDOS } from '../../../src/agent/executors';
import { resultadoNoImplementada } from '../../../src/agent/executors/pendientes';
import type { ContextoDelAgente, DecisionDelAgente } from '../../../src/conversation/orchestrator';

/**
 * El despachador: lo que separa "el modelo pidió algo" de "se hizo".
 *
 * Es el último borde antes de escribir, y por eso **vuelve a validar** los
 * argumentos aunque el cliente de Claude ya los haya validado (T34): por acá
 * también van a entrar los atajos de botón de T45, que no pasan por el modelo,
 * y el día que entren nadie se va a acordar de que la validación estaba del
 * otro lado.
 *
 * Va contra Postgres porque los ejecutores escriben de verdad; lo que no hay
 * acá es ninguna llamada a la API.
 */

const prisma = new PrismaClient();
let hayBase = false;

const PREFIJO = 'test-despacho-';
const marca = `${PREFIJO}${Date.now()}`;
const ids = { barberia: '', cliente: '', conversacion: '', corte: '' };

async function borrarBarberias(barberias: string[]) {
  if (barberias.length === 0) return;
  await prisma.conversacion.deleteMany({ where: { barberiaId: { in: barberias } } });
  await prisma.servicio.deleteMany({ where: { barberiaId: { in: barberias } } });
  await prisma.cliente.deleteMany({ where: { barberiaId: { in: barberias } } });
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
        telefonoAdmin: '543415559301',
        direccion: 'San Martín 1234, Funes',
      },
    })
  ).id;

  ids.cliente = (
    await prisma.cliente.create({
      data: { barberiaId: ids.barberia, telefono: '543415550101' },
    })
  ).id;

  // Una conversacion de verdad y no un id inventado: el ejecutor de
  // buscar_disponibilidad deja guardado lo que ofrecio (RF-2.4), asi que el
  // despachador necesita una fila donde escribirlo.
  ids.conversacion = (
    await prisma.conversacion.create({
      data: { barberiaId: ids.barberia, clienteId: ids.cliente },
    })
  ).id;

  ids.corte = (
    await prisma.servicio.create({
      data: {
        barberiaId: ids.barberia,
        nombre: 'Corte de pelo',
        nombreCorto: 'Corte',
        categoria: 'Cortes de pelo',
        precio: 17000,
        duracionMin: 40,
        bloques: 1,
        orden: 1,
        // Los siete dias, para que el test no dependa de en que dia de la
        // semana cae el 'ahora' fijo del contexto.
        horarios: {
          create: [0, 1, 2, 3, 4, 5, 6].flatMap((diaSemana) =>
            ['09:20', '14:00', '18:40'].map((hora) => ({ diaSemana, hora })),
          ),
        },
      },
    })
  ).id;
}, 30000);

afterAll(async () => {
  if (hayBase) await borrarBarberias([ids.barberia]);
  await prisma.$disconnect();
});

function prueba(nombre: string, fn: () => Promise<void>) {
  it(nombre, async (ctx) => {
    if (!hayBase) ctx.skip('falta Postgres: levantalo con `docker compose up -d`');
    await fn();
  });
}

function contexto(): ContextoDelAgente {
  return {
    barberia: { id: ids.barberia, telefonoAdmin: '543415559301' },
    cliente: { id: ids.cliente, nombre: null },
    estado: {
      id: ids.conversacion,
      derivada: false,
      derivadaHasta: null,
      repreguntas: 0,
      turnoOfrecido: false,
      propuesta: null,
      horariosOfrecidos: null,
    },
    mensajes: [],
    ahora: new Date('2027-05-04T13:00:00.000Z'),
  };
}

function pedido(funcion: string, argumentos: Prisma.InputJsonObject = {}): DecisionDelAgente {
  return { tipo: 'funcion', origen: 'claude', funcion, argumentos };
}

async function despachar(funcion: string, argumentos: Prisma.InputJsonObject = {}) {
  const decision = pedido(funcion, argumentos);
  if (decision.tipo !== 'funcion') throw new Error('imposible');

  return crearEjecutor(prisma)(decision, contexto());
}

async function nombreDelCliente(): Promise<string | null> {
  const cliente = await prisma.cliente.findUnique({
    where: { id: ids.cliente },
    select: { nombre: true },
  });

  return cliente?.nombre ?? null;
}

describe('lo que llega bien se ejecuta', () => {
  prueba('listar_servicios devuelve ok y un texto con el servicio adentro', async () => {
    const salida = await despachar('listar_servicios');

    expect(salida.resultado).toBe('ok');
    expect(salida.texto).toContain('Corte de pelo');
  });

  prueba('buscar_disponibilidad ofrece horarios de la grilla declarada', async () => {
    const salida = await despachar('buscar_disponibilidad', { servicio_id: ids.corte });

    expect(salida.resultado).toBe('ok');
    expect(salida.texto).toContain('09:20');
  });

  prueba('buscar_disponibilidad deja guardado lo que ofrecio (RF-2.4)', async () => {
    // Lo que se ofrecio es lo que despues hay que poder cotejar cuando el
    // cliente conteste 'las 10' o 'la primera' (D6, T45).
    await prisma.conversacion.update({
      where: { id: ids.conversacion },
      data: { horariosOfrecidos: [] },
    });

    await despachar('buscar_disponibilidad', { servicio_id: ids.corte });

    const conversacion = await prisma.conversacion.findUnique({
      where: { id: ids.conversacion },
      select: { horariosOfrecidos: true },
    });
    expect(conversacion?.horariosOfrecidos).toHaveLength(3);
  });

  prueba('registrar_nombre escribe en la base', async () => {
    const salida = await despachar('registrar_nombre', { nombre: 'Mateo' });

    expect(salida.resultado).toBe('ok');
    expect(await nombreDelCliente()).toBe('Mateo');
  });

  prueba('los argumentos llegan ya recortados al ejecutor', async () => {
    // El recorte lo hace el esquema de T32, y es el valor recortado el que
    // tiene que ejecutarse: validar una cosa y ejecutar otra es la forma más
    // silenciosa de que una validación no sirva para nada.
    await despachar('registrar_nombre', { nombre: '  Lucía  ' });

    expect(await nombreDelCliente()).toBe('Lucía');
  });
});

describe('lo que llega mal no se ejecuta', () => {
  prueba('un nombre vacío no escribe nada', async () => {
    await despachar('registrar_nombre', { nombre: 'Previo' });

    const salida = await despachar('registrar_nombre', { nombre: '   ' });

    expect(salida.resultado).toBe(RESULTADO_ARGUMENTOS_INVALIDOS);
    expect(await nombreDelCliente()).toBe('Previo');
  });

  prueba('un nombre que son puros dígitos tampoco (RF-1.4)', async () => {
    // El caso real: a "¿cómo te anotamos?" hay quien contesta su teléfono.
    const salida = await despachar('registrar_nombre', { nombre: '3415551234' });

    expect(salida.resultado).toBe(RESULTADO_ARGUMENTOS_INVALIDOS);
  });

  prueba('buscar_disponibilidad sin servicio_id no consulta nada', async () => {
    // servicio_id es el unico argumento obligatorio de la herramienta.
    const salida = await despachar('buscar_disponibilidad', { franja: 'tarde' });

    expect(salida.resultado).toBe(RESULTADO_ARGUMENTOS_INVALIDOS);
  });

  prueba('buscar_disponibilidad con una franja que no es del enum tampoco', async () => {
    // El enum de tools.ts exige la enie. El ejecutor igual normaliza por su
    // cuenta, porque por ahi van a entrar los atajos de T45.
    const salida = await despachar('buscar_disponibilidad', {
      servicio_id: ids.corte,
      franja: 'manana',
    });

    expect(salida.resultado).toBe(RESULTADO_ARGUMENTOS_INVALIDOS);
  });

  prueba('un argumento obligatorio que falta no se inventa', async () => {
    const salida = await despachar('registrar_nombre', {});

    expect(salida.resultado).toBe(RESULTADO_ARGUMENTOS_INVALIDOS);
  });

  prueba('el error que se le devuelve al cliente no nombra el valor', async () => {
    // Un argumento puede traer el nombre de una persona, y el texto de este
    // resultado puede terminar en un log o en un mensaje. Vale decir qué campo
    // estaba mal, no qué decía.
    const salida = await despachar('registrar_nombre', { nombre: '3415551234' });

    expect(salida.texto).not.toContain('3415551234');
  });

  prueba('una función que no existe corta el ciclo en vez de inventar', async () => {
    // Llegar acá con un nombre que no es herramienta sería un bug nuestro: el
    // cliente de Claude ya lo rechaza (T34) y los atajos de T45 se arman con
    // nombres del catálogo. Que tire deja la fila con ERROR_INTERNO (RNF-6) y
    // el aviso al cliente (RNF-2), en vez de un silencio.
    await expect(despachar('borrar_todo')).rejects.toThrow(/borrar_todo/);
  });
});

describe('lo que todavía no existe lo dice', () => {
  for (const funcion of [
    'preparar_turno',
    'confirmar_turno',
    'consultar_turno',
    'cancelar_turno',
    'derivar_a_humano',
  ]) {
    prueba(`${funcion} contesta que falta, sin tocar la base`, async () => {
      const salida = await despachar(funcion, { servicio_id: ids.corte, confirmado: false });

      expect(salida.resultado).toBe(resultadoNoImplementada(funcion));
      expect(salida.texto.length).toBeGreaterThan(0);
    });
  }

  prueba('el resultado dice cuál falta, para que se vea en EventoAgente', async () => {
    // Las filas de estas corridas se van a mezclar con las reales cuando se
    // mida T51. Un resultado genérico las volvería indistinguibles de un ok.
    const salida = await despachar('consultar_turno');

    expect(salida.resultado).toContain('consultar_turno');
  });
});

describe('el aislamiento no sale de los argumentos', () => {
  prueba('un barberia_id colado en los argumentos se ignora', async () => {
    // Las herramientas no tienen ese parámetro (T32) y el esquema descarta lo
    // que sobra. La barbería sale del contexto del ciclo, siempre.
    const salida = await despachar('listar_servicios', { barberia_id: 'otra-barberia' });

    expect(salida.resultado).toBe('ok');
    expect(salida.texto).toContain('Corte de pelo');
  });

  prueba('un cliente_id colado tampoco cambia a quién se le escribe el nombre', async () => {
    await despachar('registrar_nombre', { nombre: 'Correcto', cliente_id: 'otro-cliente' });

    expect(await nombreDelCliente()).toBe('Correcto');
  });
});

describe('el texto es provisorio, pero no puede estar roto', () => {
  prueba('ninguna salida llega al cliente sin texto (RNF-2)', async () => {
    for (const salida of [
      await despachar('listar_servicios'),
      await despachar('registrar_nombre', { nombre: 'Ana' }),
      await despachar('registrar_nombre', { nombre: '' }),
      await despachar('consultar_turno'),
    ]) {
      expect(salida.texto.trim().length, salida.resultado).toBeGreaterThan(0);
    }
  });

  prueba('no usa la negrita de Markdown, que WhatsApp no entiende', async () => {
    // Lo mismo que se le pidió al modelo en el prompt: un `**texto**` le llega
    // al cliente con los cuatro asteriscos a la vista.
    const salida = await despachar('listar_servicios');

    expect(salida.texto).not.toContain('**');
  });
});
