import 'dotenv/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crearEjecutor, RESULTADO_ARGUMENTOS_INVALIDOS } from '../../../src/agent/executors';
import type { ContextoDelAgente, DecisionDelAgente } from '../../../src/conversation/orchestrator';
import type { EntradaDelHistorial } from '../../../src/conversation/historial';
import { guardarMudanza, type MudanzaPendiente } from '../../../src/conversation/state';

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
  await prisma.bloqueOcupado.deleteMany({ where: { barberiaId: { in: barberias } } });
  await prisma.turno.deleteMany({ where: { barberiaId: { in: barberias } } });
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

/** Martes 10:00 en Funes. La grilla del fixture tiene los siete días. */
const AHORA = new Date('2027-05-04T13:00:00.000Z');

function contexto(sobre: Partial<ContextoDelAgente> = {}): ContextoDelAgente {
  return {
    barberia: {
      id: ids.barberia,
      telefonoAdmin: '543415559301',
      zonaHoraria: 'America/Argentina/Cordoba',
    },
    cliente: { id: ids.cliente, nombre: null },
    estado: {
      id: ids.conversacion,
      derivada: false,
      derivadaHasta: null,
      repreguntas: 0,
      turnoOfrecido: false,
      propuesta: null,
      horariosOfrecidos: null,
      mudanza: null,
      turnoDelQueHablamos: null,
    },
    mensajes: [],
    idRespuesta: null,
    ahora: AHORA,
    ...sobre,
  };
}

function pedido(funcion: string, argumentos: Prisma.InputJsonObject = {}): DecisionDelAgente {
  return { tipo: 'funcion', origen: 'claude', funcion, argumentos };
}

async function despachar(
  funcion: string,
  argumentos: Prisma.InputJsonObject = {},
  sobre: Partial<ContextoDelAgente> = {},
) {
  const decision = pedido(funcion, argumentos);
  if (decision.tipo !== 'funcion') throw new Error('imposible');

  return crearEjecutor(prisma, {
    espejo: {
      encolarCreacion: async () => undefined,
      encolarActualizacion: async () => undefined,
      encolarBorrado: async () => undefined,
    },
    // La verificación previa (C21) no es asunto de este archivo: que diga
    // libre es lo que deja llegar a `confirmar_turno` al camino que escribe.
    verificarEnElCalendario: async () => ({ veredicto: 'libre' }),
  })(decision, contexto(sobre));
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

  prueba('un precio puntual ofrece el día y lo deja anotado (RF-6.8, RF-6.10)', async () => {
    // Que esto pase por el despachador es el punto: el ejecutor necesita la
    // conversación y la marca, y las dos salen de `contexto.estado`, que es lo
    // único que el despachador tiene a mano.
    await prisma.conversacion.update({
      where: { id: ids.conversacion },
      data: { turnoOfrecido: false },
    });

    const salida = await despachar('listar_servicios', { servicio_id: ids.corte });

    expect(salida.resultado).toBe('ok');
    expect(salida.texto).toContain('$');
    expect(salida.texto).toMatch(/qué día/i);

    const conversacion = await prisma.conversacion.findUnique({
      where: { id: ids.conversacion },
      select: { turnoOfrecido: true },
    });
    expect(conversacion?.turnoOfrecido).toBe(true);
  });

  prueba('con la marca puesta el precio sale sin la oferta (RF-6.10)', async () => {
    const salida = await despachar(
      'listar_servicios',
      { servicio_id: ids.corte },
      { estado: { ...contexto().estado, turnoOfrecido: true } },
    );

    expect(salida.texto).toContain('$');
    expect(salida.texto).not.toMatch(/qué día/i);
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

  prueba('la hora libre que pidió se la ofrece sola (RF-3.1, A14)', async () => {
    // **El cableado, que es lo único que este archivo prueba de A14.** La
    // regla vive en el ejecutor y el texto en el compositor; lo que se mira
    // acá es que el despachador diga que esta búsqueda **es el pedido del
    // cliente** y no la junta de alternativas que hacen `preparar_turno` y
    // `confirmar_turno` por el mismo camino.
    //
    // Es el mismo test que A12 y A13 necesitaron: el campo es obligatorio, así
    // que el compilador obliga a poner algo, y un `false` cableado compila y
    // deja todo lo demás en verde mientras la función desaparece.
    const salida = await despachar('buscar_disponibilidad', {
      servicio_id: ids.corte,
      fecha_preferida: '2027-05-04',
      hora_preferida: '14:00',
    });

    expect(salida.resultado).toBe('ok');
    expect(salida.texto).toMatch(/Sí, tengo hoy a las 14:00/);
    expect(salida.texto).not.toContain('18:40');
  });

  prueba('la primera oferta de la sesión explica que puede pedir otra cosa (T52b)', async () => {
    // El cable que los mutantes encontraron suelto: `yaHuboOferta` sale del
    // estado que el ciclo leyó **antes** de ejecutar, y de él depende cómo
    // cierra el mensaje. Sin estos dos tests, el despachador podía mandar
    // siempre `true` o siempre `false` y nadie se enteraba.
    await prisma.conversacion.update({
      where: { id: ids.conversacion },
      data: { horariosOfrecidos: Prisma.DbNull },
    });

    const salida = await despachar('buscar_disponibilidad', { servicio_id: ids.corte });

    expect(salida.texto).toContain('Si te viene mejor otro día u otro horario');
  });

  prueba('la segunda no repite la misma frase (T52b)', async () => {
    // El estado llega con una oferta anterior, que es lo que pasa en cuanto el
    // cliente contesta "¿y más tarde?": el mensaje cierra corto.
    const salida = await despachar(
      'buscar_disponibilidad',
      { servicio_id: ids.corte },
      {
        estado: {
          ...contexto().estado,
          horariosOfrecidos: [new Date('2027-05-04T13:20:00.000Z')],
        },
      },
    );

    expect(salida.texto).not.toContain('Si te viene mejor otro día');
    expect(salida.texto).toContain('¿Te sirve alguno?');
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

describe('derivar a un humano (T39)', () => {
  /** Las otras pruebas del archivo no mirarían el plazo, pero sí lo heredarían. */
  async function sinDerivar() {
    await prisma.conversacion.update({
      where: { id: ids.conversacion },
      data: { derivadaHasta: null },
    });
  }

  prueba('derivar_a_humano deja la conversación derivada de verdad (RF-6.1)', async () => {
    await sinDerivar();

    const salida = await despachar('derivar_a_humano', { motivo: 'se queja del precio' });

    expect(salida.resultado).toBe('DERIVADA');
    const conversacion = await prisma.conversacion.findUniqueOrThrow({
      where: { id: ids.conversacion },
    });
    // Doce horas después del martes 10:00 de Funes, que es el reloj del archivo.
    expect(conversacion.derivadaHasta).toEqual(new Date('2027-05-05T01:00:00.000Z'));
    await sinDerivar();
  });

  prueba('el texto le dice a dónde escribir, y no le repite el motivo', async () => {
    await sinDerivar();

    const salida = await despachar('derivar_a_humano', {
      motivo: 'insultó y pidió hablar con una persona',
    });

    expect(salida.texto).toContain('543415559301');
    expect(salida.texto).not.toContain('insultó');
    await sinDerivar();
  });

  prueba('el aviso lleva lo último que escribió el cliente, no lo último que se dijo', async () => {
    // Lo saca del historial el despachador, porque vive en Redis y los
    // ejecutores no lo ven. Si tomara la última entrada sin mirar el rol, el
    // barbero leería "lo último que me escribió" seguido de una frase del
    // propio agente.
    await sinDerivar();
    const mensajes: EntradaDelHistorial[] = [
      { rol: 'cliente', texto: 'hola, una consulta', en: 1 },
      { rol: 'cliente', texto: 'la ultima vez me cobraron 20 lucas de mas', en: 2 },
      { rol: 'agente', texto: 'Eso lo tiene que ver el barbero.', en: 3 },
    ];

    const salida = await despachar(
      'derivar_a_humano',
      { motivo: 'reclama por plata' },
      { mensajes },
    );

    const aviso = salida.aviso?.mensaje.texto ?? '';
    expect(aviso).toContain('la ultima vez me cobraron 20 lucas de mas');
    expect(aviso).not.toContain('Eso lo tiene que ver el barbero.');
    expect(aviso).not.toContain('hola, una consulta');
    await sinDerivar();
  });

  prueba('si el cliente no dijo nada legible, el aviso sale igual', async () => {
    // El historial saltea las entradas ilegibles, así que se puede leer sin
    // nada del cliente. El aviso no puede ponerle en la boca lo que dijo el
    // agente ni quedarse sin salir.
    await sinDerivar();
    const mensajes: EntradaDelHistorial[] = [
      { rol: 'agente', texto: 'Eso lo tiene que ver el barbero.', en: 1 },
    ];

    const salida = await despachar('derivar_a_humano', { motivo: 'una queja' }, { mensajes });

    const aviso = salida.aviso?.mensaje.texto ?? '';
    expect(aviso).toContain('una queja');
    expect(aviso).not.toContain('Eso lo tiene que ver el barbero.');
    await sinDerivar();
  });

  prueba('sin el motivo no valida y no deriva nada', async () => {
    await sinDerivar();

    const salida = await despachar('derivar_a_humano', {});

    expect(salida.resultado).toBe(RESULTADO_ARGUMENTOS_INVALIDOS);
    const conversacion = await prisma.conversacion.findUniqueOrThrow({
      where: { id: ids.conversacion },
    });
    expect(conversacion.derivadaHasta).toBeNull();
  });
});

describe('las dos mitades del turno (T37)', () => {
  const INICIO = new Date('2027-05-04T17:00:00.000Z'); // martes 14:00 en Funes

  /** El estado tal como lo lee el ciclo siguiente, con la propuesta adentro. */
  function conPropuesta(sobre: { nombreTercero?: string } = {}) {
    return {
      id: ids.conversacion,
      derivada: false,
      derivadaHasta: null,
      repreguntas: 0,
      turnoOfrecido: false,
      propuesta: {
        servicioId: ids.corte,
        inicio: INICIO,
        expiraEn: new Date(AHORA.getTime() + 60 * 60 * 1000),
        ...sobre,
      },
      horariosOfrecidos: null,
      mudanza: null,
      turnoDelQueHablamos: null,
    };
  }

  async function limpiarAgenda() {
    await prisma.bloqueOcupado.deleteMany({ where: { barberiaId: ids.barberia } });
    await prisma.turno.deleteMany({ where: { barberiaId: ids.barberia } });
    await prisma.conversacion.update({
      where: { id: ids.conversacion },
      data: { propuesta: Prisma.DbNull },
    });
  }

  prueba('preparar_turno devuelve el resumen y no agenda nada', async () => {
    await limpiarAgenda();

    const salida = await despachar('preparar_turno', {
      servicio_id: ids.corte,
      inicio: INICIO.toISOString(),
    });

    expect(salida.resultado).toBe('ok');
    // El texto provisorio tiene que avisar que todavía no está reservado: es la
    // decisión que el barbero pidió, y el mensaje definitivo es de T41.
    expect(salida.texto).toContain('NO te lo reservé');
    expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(0);
  });

  prueba('y si es el horario que soltó, el texto lo dice (RF-2.6, A13)', async () => {
    // **El cableado, que es lo único que este archivo prueba de A13.** La
    // regla vive en el ejecutor y el texto en el compositor; lo que se mira
    // acá es que el despachador le pase a `preparar_turno` la mudanza **del
    // estado** y no un `null`.
    //
    // Es el mismo test que A12 necesitó y que no era obvio: el campo es
    // obligatorio, así que el compilador obliga a poner algo, **y `null`
    // compila**. Con `mudanza: null` cableado a mano, todo lo demás sigue en
    // verde y la función entera desaparece en producción.
    await limpiarAgenda();

    const salida = await despachar(
      'preparar_turno',
      { servicio_id: ids.corte, inicio: INICIO.toISOString() },
      {
        estado: {
          ...contexto().estado,
          mudanza: {
            servicioId: ids.corte,
            inicio: new Date(INICIO.getTime() + 24 * 60 * 60 * 1000),
            nombreTercero: null,
            turnoId: 'trn-el-que-ya-se-cancelo',
            inicioViejo: INICIO,
            viejoCancelado: true,
            expiraEn: new Date(AHORA.getTime() + 60 * 60 * 1000),
          },
        },
      },
    );

    expect(salida.resultado).toBe('ok');
    expect(salida.texto).toMatch(/sigue libre/i);
    // Y recuperarlo tampoco lo reserva: es una propuesta como cualquier otra.
    expect(salida.texto).toContain('NO te lo reservé');
  });

  prueba('el resumen no pide el nombre: eso es del mensaje de confirmación (RF-1.2)', async () => {
    await limpiarAgenda();

    // El cliente de este contexto no tiene nombre cargado y aun así la
    // propuesta no se lo pide. Pedirlo antes de que el turno exista le agrega
    // un paso al que escribe por primera vez, y RF-1.2 lo pone al final del
    // mensaje de confirmación, cuando el turno ya está agendado.
    const salida = await despachar('preparar_turno', {
      servicio_id: ids.corte,
      inicio: INICIO.toISOString(),
    });

    expect(salida.resultado).toBe('ok');
    expect(salida.texto).not.toMatch(/anot/i);
  });

  prueba('al confirmar sí lo pide, y dice para qué (RF-1.2)', async () => {
    await limpiarAgenda();

    const salida = await despachar('confirmar_turno', {}, { estado: conPropuesta() });

    expect(salida.resultado).toBe('ok');
    expect(salida.texto).toMatch(/cómo te anoto/i);
    // El para qué: es la única vez que se lo vamos a preguntar.
    expect(salida.texto).toMatch(/próximos turnos/i);
  });

  prueba('y la confirmación dice para quién es el turno (RF-3.7)', async () => {
    await limpiarAgenda();

    // El dato lo devuelve `confirmar_turno` desde la fila recién creada. Si el
    // mensaje no lo nombra, el que sacó el turno para su hijo no tiene cómo
    // saber que quedó así.
    const salida = await despachar(
      'confirmar_turno',
      {},
      { estado: conPropuesta({ nombreTercero: 'Benja' }) },
    );

    expect(salida.resultado).toBe('ok');
    expect(salida.texto).toContain('El turno es para Benja.');
  });

  prueba('confirmar_turno sin propuesta no agenda (D3)', async () => {
    await limpiarAgenda();

    // La herramienta no tiene argumentos: por más que el modelo la pida, no hay
    // dónde sacar el horario de.
    const salida = await despachar('confirmar_turno');

    expect(salida.resultado).toBe('SIN_PROPUESTA');
    expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(0);
  });

  prueba('la propuesta sale del estado del ciclo, no de los argumentos', async () => {
    await limpiarAgenda();

    // Un `inicio` colado en los argumentos no agenda nada: el esquema de
    // `confirmar_turno` no lo tiene y el horario viene de la conversación.
    const colado = await despachar('confirmar_turno', { inicio: INICIO.toISOString() });
    expect(colado.resultado).toBe('SIN_PROPUESTA');

    const salida = await despachar(
      'confirmar_turno',
      {},
      {
        estado: {
          id: ids.conversacion,
          derivada: false,
          derivadaHasta: null,
          repreguntas: 0,
          turnoOfrecido: false,
          propuesta: {
            servicioId: ids.corte,
            inicio: INICIO,
            expiraEn: new Date(AHORA.getTime() + 60 * 60 * 1000),
          },
          horariosOfrecidos: null,
          mudanza: null,
          turnoDelQueHablamos: null,
        },
      },
    );

    expect(salida.resultado).toBe('ok');
    expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(1);
    expect(await prisma.bloqueOcupado.count({ where: { barberiaId: ids.barberia } })).toBe(1);
  });

  prueba('el recorrido completo: preparar, leer la propuesta y confirmar', async () => {
    await limpiarAgenda();
    const nombreAntes = await nombreDelCliente();

    const preparada = await despachar('preparar_turno', {
      servicio_id: ids.corte,
      inicio: INICIO.toISOString(),
    });
    expect(preparada.resultado).toBe('ok');

    // Lo que hace el orquestador en el ciclo siguiente: el estado se vuelve a
    // leer, y ahí está la propuesta.
    const { propuesta } = await prisma.conversacion.findUniqueOrThrow({
      where: { id: ids.conversacion },
      select: { propuesta: true },
    });
    const guardada = propuesta as { servicioId: string; inicio: string; expiraEn: string };

    const salida = await despachar(
      'confirmar_turno',
      {},
      {
        estado: {
          id: ids.conversacion,
          derivada: false,
          derivadaHasta: null,
          repreguntas: 0,
          turnoOfrecido: false,
          propuesta: {
            servicioId: guardada.servicioId,
            inicio: new Date(guardada.inicio),
            expiraEn: new Date(guardada.expiraEn),
          },
          horariosOfrecidos: null,
          mudanza: null,
          turnoDelQueHablamos: null,
        },
      },
    );

    expect(salida.resultado).toBe('ok');
    const turno = await prisma.turno.findFirstOrThrow({ where: { barberiaId: ids.barberia } });
    expect(turno.inicio.toISOString()).toBe(INICIO.toISOString());
    expect(turno.estado).toBe('confirmado');
    // Agendar no toca el nombre del cliente en ningún sentido: no lo exige para
    // confirmar y no lo escribe (RF-1.3). Quien lo escribe es `registrar_nombre`.
    expect(await nombreDelCliente()).toBe(nombreAntes);
  });

  prueba('preparar_turno sin el inicio no valida y no toca nada', async () => {
    await limpiarAgenda();

    const salida = await despachar('preparar_turno', { servicio_id: ids.corte });

    expect(salida.resultado).toBe(RESULTADO_ARGUMENTOS_INVALIDOS);
    expect(await prisma.turno.count({ where: { barberiaId: ids.barberia } })).toBe(0);
  });
});

describe('el turno que ya existe (T38)', () => {
  const INICIO_T38 = new Date('2027-05-04T17:00:00.000Z'); // martes 14:00 en Funes
  /** El segundo turno de RF-7.2: el miercoles a las 09:20 en Funes (A18). */
  const SEGUNDO_T38 = new Date('2027-05-05T12:20:00.000Z');

  async function limpiar() {
    await prisma.bloqueOcupado.deleteMany({ where: { barberiaId: ids.barberia } });
    await prisma.turno.deleteMany({ where: { barberiaId: ids.barberia } });
  }

  /**
   * Un turno confirmado del cliente del contexto, con su bloque.
   *
   * Desde A17 acepta otro inicio y puede no limpiar antes: es lo que deja
   * darle **dos** turnos al mismo cliente, que es el caso de RF-7.
   */
  async function agendar(inicio: Date = INICIO_T38, limpiarAntes = true) {
    if (limpiarAntes) await limpiar();
    const turno = await prisma.turno.create({
      data: {
        barberiaId: ids.barberia,
        clienteId: ids.cliente,
        servicioId: ids.corte,
        inicio,
        fin: new Date(inicio.getTime() + 40 * 60 * 1000),
        precio: 17000, // el del corte de este archivo
        estado: 'confirmado',
      },
    });
    await prisma.bloqueOcupado.create({
      data: { barberiaId: ids.barberia, inicio, turnoId: turno.id },
    });

    return turno;
  }

  prueba('consultar_turno cuenta el que tiene, con dia y hora local (RF-4.1)', async () => {
    await agendar();

    const salida = await despachar('consultar_turno');

    expect(salida.resultado).toBe('TURNO_ACTIVO');
    expect(salida.texto).toContain('Corte de pelo');
    expect(salida.texto).toContain('14:00');
  });

  prueba('y con dos turnos los cuenta los dos, cada uno con dia y hora (RF-7.3)', async () => {
    // **El cableado de A17**, que es lo que la tarea pide: el ejecutor junta
    // los dos y los hechos del mensaje los llevan. La lista de arriba —la del
    // ejecutor solo— prueba que los junta; esta prueba que llegan hasta donde
    // el modelo los lee, que es la unica capa desde la que el cliente los
    // puede recibir mientras el molde siga en singular (A21).
    await agendar();
    await agendar(new Date(INICIO_T38.getTime() + 25 * 60 * 60 * 1000), false);

    const salida = await despachar('consultar_turno');

    expect(salida.resultado).toBe('TURNO_ACTIVO');
    expect(salida.datos?.turnos?.map((turno) => [turno.fecha, turno.hora])).toEqual([
      ['2027-05-04', '14:00'],
      ['2027-05-05', '15:00'],
    ]);
    // Y los dos con el dia en palabras, que es con lo que el texto los nombra.
    expect(salida.datos?.turnos?.every((turno) => turno.dia.length > 0)).toBe(true);
    expect(salida.datos?.turnos?.every((turno) => turno.diaConNumero.length > 0)).toBe(true);
  });

  prueba('y sin turno lo dice y ofrece sacar uno (RF-4.2)', async () => {
    await limpiar();

    const salida = await despachar('consultar_turno');

    expect(salida.resultado).toBe('SIN_TURNO');
    expect(salida.texto).toMatch(/busque uno/i);
  });

  prueba('pide un segundo turno teniendo uno y termina con los dos (RF-7.2)', async () => {
    // **El Hecho cuando de A18, que es el caso del 2026-11-19**: el builder
    // quiso una tintura teniendo un corte y el agente se mareo. Ahora el pedido
    // no frena, el resumen le avisa cual es el que ya tiene, y el si lo deja
    // con los dos.
    await agendar();

    const resumen = await despachar('preparar_turno', {
      servicio_id: ids.corte,
      inicio: SEGUNDO_T38.toISOString(),
    });

    expect(resumen.resultado).toBe('ok');
    expect(resumen.texto).toContain('Ya tenés turno para Corte de pelo');
    expect(resumen.texto).toContain('14:00');
    // Y los hechos los llevan igual, para cuando el mensaje se redacte (A16).
    expect(resumen.datos?.turnos).toHaveLength(1);

    // El estado va a mano, como en el resto de este archivo: lo que el ciclo
    // le pasa al ejecutor es `contexto.estado.propuesta`, y que `preparar_turno`
    // la haya guardado lo prueba su propio archivo.
    const confirmado = await despachar(
      'confirmar_turno',
      {},
      {
        estado: {
          ...contexto().estado,
          propuesta: {
            servicioId: ids.corte,
            inicio: SEGUNDO_T38,
            expiraEn: new Date(AHORA.getTime() + 60 * 60 * 1000),
          },
        },
      },
    );

    expect(confirmado.resultado).toBe('ok');
    const suyos = await prisma.turno.findMany({
      where: { clienteId: ids.cliente, estado: 'confirmado' },
      orderBy: { inicio: 'asc' },
    });
    expect(suyos.map((turno) => turno.inicio)).toEqual([INICIO_T38, SEGUNDO_T38]);
  });

  /**
   * Lo anotado en la conversación, que es lo único que prueba qué se escribió.
   *
   * Va contra la fila y no contra el estado devuelto: el despachador no
   * devuelve el estado, y la pregunta de A19 es justamente qué quedó escrito
   * para el ciclo siguiente.
   */
  async function deCualSeHabla(): Promise<string | null> {
    const fila = await prisma.conversacion.findUniqueOrThrow({
      where: { id: ids.conversacion },
      select: { turnoDelQueHablamos: true },
    });

    return fila.turnoDelQueHablamos;
  }

  /** Deja anotado algo, para ver si el ciclo lo pisa, lo borra o no lo toca. */
  async function anotar(turnoId: string | null): Promise<void> {
    await prisma.conversacion.update({
      where: { id: ids.conversacion },
      data: { turnoDelQueHablamos: turnoId },
    });
  }

  /**
   * De qué turno habla el mensaje (RF-7.4, A19, DT5).
   *
   * **Es la precondición de A20 y por eso se escribe antes y aparte.** Cancelar
   * con varios turnos necesita saber de cuál le están hablando, y la única
   * respuesta que no le pide al modelo que elija es *"del que le nombramos
   * nosotros"*: el id lo escribió el sistema cuando armó el mensaje anterior,
   * así que el modelo no puede nombrar un turno que el cliente no haya visto.
   *
   * **Lo anota el despachador y no cada ejecutor**, que es lo que prueban estos
   * tests entrando por `despachar` y no por la función. Hay un solo punto que
   * ve las ocho salidas tipadas —el mismo por el que pasa `componer`—, así que
   * una salida nueva que nombre un turno queda cubierta sin que nadie se
   * acuerde; repartido por ejecutor, el que se olvide se descubre el día que un
   * cliente cancele el turno equivocado.
   */
  describe('de qué turno habla el mensaje (RF-7.4, A19)', () => {
    prueba('la consulta deja anotado el que nombró', async () => {
      const turno = await agendar();
      await anotar(null);

      await despachar('consultar_turno');

      expect(await deCualSeHabla()).toBe(turno.id);
    });

    prueba('el aviso de cancelación también, que es donde el cliente lo lee', async () => {
      // El caso que lo vuelve necesario: el cliente escribe *"no voy a poder"*,
      // se le avisa el cargo **de un turno concreto**, y el sí que llega
      // después tiene que caer sobre ese y no sobre el más próximo.
      const turno = await agendar();
      await anotar(null);

      await despachar('cancelar_turno', { confirmado: false });

      expect(await deCualSeHabla()).toBe(turno.id);
    });

    prueba('el turno recién confirmado queda anotado', async () => {
      await limpiar();
      await anotar(null);

      const confirmado = await despachar(
        'confirmar_turno',
        {},
        {
          estado: {
            ...contexto().estado,
            propuesta: {
              servicioId: ids.corte,
              inicio: SEGUNDO_T38,
              expiraEn: new Date(AHORA.getTime() + 60 * 60 * 1000),
            },
          },
        },
      );

      expect(confirmado.resultado).toBe('ok');
      const suyo = await prisma.turno.findFirstOrThrow({
        where: { clienteId: ids.cliente, estado: 'confirmado' },
      });
      expect(await deCualSeHabla()).toBe(suyo.id);
    });

    prueba('cancelarlo de verdad lo borra: el turno que nombra dejó de existir', async () => {
      // **El mensaje lo nombra igual** —*"listo, te cancelé el del martes"*—,
      // así que la regla de arriba sola dejaría anotado un turno cancelado. Un
      // puntero a algo que ya no está es peor que no tener ninguno: el que lo
      // lea después tiene que adivinar que no sirve.
      const turno = await agendar();
      await anotar(turno.id);

      const salida = await despachar('cancelar_turno', { confirmado: true });

      expect(salida.resultado).toBe('CANCELADO');
      expect(await deCualSeHabla()).toBeNull();
    });

    prueba('el resumen de la propuesta no lo toca, aunque nombre los que tiene', async () => {
      // **`turno` y no `turnos`**, que es la distinción que ya está escrita en
      // `datos-de-la-salida.ts`: `turno` es de cuál habla **este** mensaje y
      // `turnos` es cuáles tiene. El resumen de A18 le recuerda los que tiene
      // —puede nombrar dos—, pero de lo que habla es del que le está
      // proponiendo, que todavía no existe y no tiene id. Pisar lo anotado con
      // uno de la lista sería elegir por él.
      const turno = await agendar();
      await anotar(turno.id);

      const resumen = await despachar('preparar_turno', {
        servicio_id: ids.corte,
        inicio: SEGUNDO_T38.toISOString(),
      });

      expect(resumen.resultado).toBe('ok');
      expect(resumen.texto).toContain('Ya tenés turno para Corte de pelo');
      expect(await deCualSeHabla()).toBe(turno.id);
    });

    prueba('la consulta que nombra dos no elige por él (RF-7.4, A20)', async () => {
      // **El mismo criterio de `turno` contra `turnos`, visto desde el otro
      // lado.** `TURNO_ACTIVO` lleva los dos campos: el molde nombra uno hasta
      // A21 y los hechos llevan todos, así que un mensaje con dos turnos
      // adentro no dice de cuál se está hablando. Anotar el primero sería
      // elegir por el cliente, y el que elige después paga: lo que viene
      // atrás es el unico camino que borra algo que ya tiene.
      await agendar();
      await agendar(SEGUNDO_T38, false);
      await anotar(null);

      const salida = await despachar('consultar_turno');

      expect(salida.resultado).toBe('TURNO_ACTIVO');
      expect(salida.datos?.turnos).toHaveLength(2);
      expect(await deCualSeHabla()).toBeNull();
    });

    prueba('y con uno solo la consulta sí lo anota', async () => {
      // El contraste que hace que el de arriba no pase por vacío.
      const turno = await agendar();
      await anotar(null);

      await despachar('consultar_turno');

      expect(await deCualSeHabla()).toBe(turno.id);
    });

    prueba('y un mensaje que no habla de ningún turno tampoco', async () => {
      // La regla completa es **nombra uno, lo anota; cancela el que nombra, lo
      // borra; todo lo demás lo deja como está**. Que listar servicios no lo
      // limpie es lo que deja que el cliente pregunte un precio en el medio y
      // el sí que viene después siga cayendo donde tiene que caer.
      const turno = await agendar();
      await anotar(turno.id);

      await despachar('listar_servicios');

      expect(await deCualSeHabla()).toBe(turno.id);
    });
  });

  prueba(
    'cancelar_turno cancela el que estaba anotado, no el más próximo (RF-7.4, A20)',
    async () => {
      // **El cableado, que es lo único que este archivo prueba de A20.** La
      // regla vive en el ejecutor y sus caminos los prueba su propio archivo; lo
      // que se mira acá es que el despachador le baje
      // `contexto.estado.turnoDelQueHablamos` y no un `null` cableado, que es el
      // mismo descuido que A12 midió: el campo es obligatorio, así que el
      // compilador obliga a poner algo, y `null` compila dejando todo en verde
      // mientras la funcionalidad desaparece en producción.
      const elMartes = await agendar();
      const elMiercoles = await agendar(SEGUNDO_T38, false);

      const salida = await despachar(
        'cancelar_turno',
        { confirmado: true },
        { estado: { ...contexto().estado, turnoDelQueHablamos: elMiercoles.id } },
      );

      expect(salida.resultado).toBe('CANCELADO');
      expect((await prisma.turno.findUniqueOrThrow({ where: { id: elMiercoles.id } })).estado).toBe(
        'cancelado',
      );
      expect((await prisma.turno.findUniqueOrThrow({ where: { id: elMartes.id } })).estado).toBe(
        'confirmado',
      );
    },
  );

  prueba('y con dos turnos y nada anotado pregunta cuál, sin tocar la agenda', async () => {
    await agendar();
    await agendar(SEGUNDO_T38, false);

    const salida = await despachar('cancelar_turno', { confirmado: true });

    expect(salida.resultado).toBe('CUAL_TURNO');
    expect(salida.texto).toContain('14:00');
    expect(salida.texto).toContain('09:20');
    expect(
      await prisma.turno.count({ where: { clienteId: ids.cliente, estado: 'confirmado' } }),
    ).toBe(2);
  });

  prueba('el día y la hora que el cliente nombró llegan hasta el ejecutor (A20b)', async () => {
    // **El cableado de A20b**: el argumento nuevo tiene que viajar del esquema
    // al ejecutor. Con dos turnos y nada anotado, lo único que puede resolver
    // cuál es lo que el cliente dijo en este mensaje.
    const elMartes = await agendar();
    const elMiercoles = await agendar(SEGUNDO_T38, false);

    const salida = await despachar('cancelar_turno', {
      confirmado: true,
      inicio: SEGUNDO_T38.toISOString(),
    });

    expect(salida.resultado).toBe('CANCELADO');
    expect((await prisma.turno.findUniqueOrThrow({ where: { id: elMiercoles.id } })).estado).toBe(
      'cancelado',
    );
    expect((await prisma.turno.findUniqueOrThrow({ where: { id: elMartes.id } })).estado).toBe(
      'confirmado',
    );
  });

  prueba('cancelar_turno con confirmado false avisa y NO cancela (RF-5.1)', async () => {
    const turno = await agendar();

    const salida = await despachar('cancelar_turno', { confirmado: false });

    expect(salida.resultado).toBe('AVISO_DE_CANCELACION');
    // El turno sigue en pie: preguntar cuanto sale no puede costar el turno.
    const guardado = await prisma.turno.findUniqueOrThrow({ where: { id: turno.id } });
    expect(guardado.estado).toBe('confirmado');
    expect(await prisma.bloqueOcupado.count({ where: { barberiaId: ids.barberia } })).toBe(1);
  });

  prueba('y con confirmado true cancela y libera el bloque', async () => {
    const turno = await agendar();

    const salida = await despachar('cancelar_turno', { confirmado: true });

    expect(salida.resultado).toBe('CANCELADO');
    const guardado = await prisma.turno.findUniqueOrThrow({ where: { id: turno.id } });
    expect(guardado.estado).toBe('cancelado');
    expect(await prisma.bloqueOcupado.count({ where: { barberiaId: ids.barberia } })).toBe(0);
  });

  prueba('con el cambio ya aceptado, ese mismo false cancela (RF-2.1, A12)', async () => {
    // **El cableado, que es lo único que este archivo puede probar de A12.**
    // La regla y sus tres condiciones las prueba `cancelar-turno.test.ts`; lo
    // que se mira acá es que el despachador le pase la mudanza **del estado**
    // y no un `null`.
    //
    // **Hacía falta un test acá y no era obvio.** El campo es obligatorio, así
    // que el compilador obliga a poner algo —y `null` compila: con
    // `mudanza: null` cableado, los 3.151 tests seguían pasando y la
    // funcionalidad entera desaparecía en producción. El candado del tipo
    // cuida que nadie se **olvide** del campo, no que nadie lo **anule**.
    const turno = await agendar();

    const salida = await despachar(
      'cancelar_turno',
      { confirmado: false },
      {
        estado: {
          ...contexto().estado,
          mudanza: {
            servicioId: ids.corte,
            inicio: new Date(INICIO_T38.getTime() + 24 * 60 * 60 * 1000),
            nombreTercero: null,
            turnoId: turno.id,
            inicioViejo: INICIO_T38,
            // El viejo sigue en pie: es el turno que esta misma llamada
            // cancela, y lo que A24 mira es qué queda anotado después.
            viejoCancelado: false,
            expiraEn: new Date(AHORA.getTime() + 60 * 60 * 1000),
          },
        },
      },
    );

    expect(salida.resultado).toBe('CANCELADO');
    const guardado = await prisma.turno.findUniqueOrThrow({ where: { id: turno.id } });
    expect(guardado.estado).toBe('cancelado');
    // Y el mensaje cierra el círculo: cancelar sin preguntar **y** sin ofrecer
    // nada sería el peor de los dos mundos (el agujero del 2026-11-14).
    expect(salida.texto).toMatch(/¿Te preparo el /);
  });

  /** El cambio a medio hacer que apunta a ese turno, con el viejo todavía en pie. */
  function elCambioDe(turnoId: string): MudanzaPendiente {
    return {
      servicioId: ids.corte,
      inicio: new Date(INICIO_T38.getTime() + 24 * 60 * 60 * 1000),
      nombreTercero: null,
      turnoId,
      inicioViejo: INICIO_T38,
      viejoCancelado: false,
      expiraEn: new Date(AHORA.getTime() + 60 * 60 * 1000),
    };
  }

  /** Lo deja en la fila con la misma función que usa el ciclo, no a mano. */
  async function anotarElCambio(cambio: MudanzaPendiente): Promise<void> {
    await guardarMudanza(prisma, ids.conversacion, cambio);
  }

  /** Cómo quedó anotado el cambio, que es lo que lee el ciclo siguiente. */
  async function elCambioAnotado() {
    const fila = await prisma.conversacion.findUniqueOrThrow({
      where: { id: ids.conversacion },
      select: { mudanza: true },
    });

    return fila.mudanza as { turnoId: string; viejoCancelado: boolean } | null;
  }

  prueba('y al cancelarlo, el cambio pasa a su segunda mitad (A24)', async () => {
    // **Lo escribe el despachador y no el ejecutor**, por el mismo motivo por
    // el que escribe de cuál turno se habla (A19): es el único punto del ciclo
    // que ve la salida tipada, y `CANCELADO` solo sale cuando la transacción
    // cerró. Repartido por ejecutor, esto lo tendría que recordar el próximo
    // que cancele algo.
    //
    // Y lo que cambia con la mitad escrita es el bloque del prompt: mientras
    // el turno viejo está en pie, *"el turno que tenía ya se canceló"* es
    // falso, así que ese bloque no sale. Recién acá pasa a ser verdad.
    const turno = await agendar();
    const cambio = elCambioDe(turno.id);
    await anotarElCambio(cambio);

    const salida = await despachar(
      'cancelar_turno',
      { confirmado: true },
      { estado: { ...contexto().estado, mudanza: cambio } },
    );

    expect(salida.resultado).toBe('CANCELADO');
    const anotado = await elCambioAnotado();
    expect(anotado?.turnoId).toBe(turno.id);
    expect(anotado?.viejoCancelado).toBe(true);
  });

  prueba('cancelar otro turno no toca el cambio anotado (A24)', async () => {
    // La atadura al `turnoId` otra vez: lo que el cliente aceptó soltar fue
    // ese turno, no cualquiera que tenga por delante. Si esto cerrara la
    // mitad igual, el bloque del prompt empezaría a decir que el viejo ya no
    // está mientras el cliente lo sigue teniendo.
    const turno = await agendar();
    const cambio = elCambioDe('trn-de-otro-cambio');
    await anotarElCambio(cambio);

    const salida = await despachar(
      'cancelar_turno',
      { confirmado: true },
      { estado: { ...contexto().estado, mudanza: cambio } },
    );

    expect(salida.resultado).toBe('CANCELADO');
    expect(turno.id).not.toBe('trn-de-otro-cambio');
    expect((await elCambioAnotado())?.viejoCancelado).toBe(false);
  });

  prueba('cancelar_turno sin el confirmado no valida y no toca nada', async () => {
    const turno = await agendar();

    const salida = await despachar('cancelar_turno', {});

    expect(salida.resultado).toBe(RESULTADO_ARGUMENTOS_INVALIDOS);
    const guardado = await prisma.turno.findUniqueOrThrow({ where: { id: turno.id } });
    expect(guardado.estado).toBe('confirmado');
  });

  prueba('un cliente_id colado no deja cancelar el turno de otro', async () => {
    // El aislamiento sale del contexto del ciclo, nunca de los argumentos.
    const turno = await agendar();

    const salida = await despachar('cancelar_turno', {
      confirmado: true,
      cliente_id: 'otro-cliente',
    });

    expect(salida.resultado).toBe('CANCELADO');
    const guardado = await prisma.turno.findUniqueOrThrow({ where: { id: turno.id } });
    expect(guardado.estado).toBe('cancelado');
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

describe('el mismo texto, dos veces seguidas (T52m)', () => {
  // El cableado, que es lo que ningún test del compositor cubre. El prefijo lo
  // pone `componer`, pero el dato que lo dispara —lo último que el cliente
  // leyó— vive en Redis y solo lo tiene el ciclo: si el despachador no lo
  // pasa, la cura no existe y los tests del compositor siguen verdes igual.
  // Es la lección de T52j, donde los tests probaban que el prompt ponía el
  // nombre y nada probaba que el cliente se lo pasara.
  async function sinTurnos() {
    await prisma.bloqueOcupado.deleteMany({ where: { barberiaId: ids.barberia } });
    await prisma.turno.deleteMany({ where: { barberiaId: ids.barberia } });
  }

  prueba('el despachador le pasa al compositor lo último que el cliente leyó', async () => {
    await sinTurnos();
    const primera = (await despachar('consultar_turno')).texto;

    // El historial del caso del 2026-11-19: la respuesta del primer ciclo ya
    // está guardada y entró un mensaje nuevo del cliente.
    const mensajes: EntradaDelHistorial[] = [
      { rol: 'cliente', texto: 'tengo turno?', en: 1 },
      {
        rol: 'herramienta',
        funcion: 'consultar_turno',
        argumentos: {},
        resultado: 'SIN_TURNO',
        texto: primera,
        en: 2,
      },
      { rol: 'cliente', texto: 'o no?', en: 3 },
    ];

    const segunda = await despachar('consultar_turno', {}, { mensajes });

    expect(segunda.resultado).toBe('SIN_TURNO');
    expect(segunda.texto).not.toBe(primera);
    expect(segunda.texto).toContain(primera);
  });

  prueba('también lo saca de una entrada del agente, no solo de una llamada', async () => {
    // Las dos formas del historial son textos que el cliente leyó: un
    // `agente` suelto sale de una respuesta directa o del catálogo (T52l).
    await sinTurnos();
    const primera = (await despachar('consultar_turno')).texto;
    const mensajes: EntradaDelHistorial[] = [{ rol: 'agente', texto: primera, en: 1 }];

    expect((await despachar('consultar_turno', {}, { mensajes })).texto).not.toBe(primera);
  });

  prueba('sin nada del agente en el historial, el texto sale pelado', async () => {
    await sinTurnos();
    const primera = (await despachar('consultar_turno')).texto;
    const mensajes: EntradaDelHistorial[] = [{ rol: 'cliente', texto: 'tengo turno?', en: 1 }];

    expect((await despachar('consultar_turno', {}, { mensajes })).texto).toBe(primera);
  });
});
