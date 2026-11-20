import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { componer, listaDeServicios } from '../../src/messages/compose';

/**
 * Verifica que los datos del piloto hayan quedado cargados como dice
 * sdd-agent/docs/datos-barberia.md. Los números no son arbitrarios: salen de
 * expandir las 24 líneas de declaración del seed, y si alguno cambia es porque
 * se tocó un rango de horarios sin querer.
 *
 * Necesita la base levantada y el seed corrido (`npm run prisma:seed`).
 */
const prisma = new PrismaClient();
let hayBase = false;

describe('datos del piloto', () => {
  beforeAll(async () => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      hayBase = true;
    } catch {
      // Sin base: cada test se saltea solo.
    }
  });

  afterAll(async () => {
    await prisma.$disconnect().catch(() => undefined);
  });

  function pruebaConBase(nombre: string, fn: () => Promise<void>) {
    it(nombre, async (ctx) => {
      if (!hayBase) ctx.skip('no hay base: levantala con `docker compose up -d`');
      await fn();
    });
  }

  pruebaConBase('hay una sola barbería, con su configuración', async () => {
    const barberias = await prisma.barberia.findMany();
    expect(barberias, 'falta correr `npm run prisma:seed`').toHaveLength(1);

    const b = barberias[0];
    expect(b.zonaHoraria).toBe('America/Argentina/Cordoba');
    expect(b.direccion).toContain('Funes');
    // Los nueve parámetros de negocio, con los valores del piloto.
    expect(b.bloqueMinutos).toBe(40);
    expect(b.ventanaReservaDias).toBe(14);
    expect(b.anticipacionMinimaMin).toBe(60);
    expect(b.horasCancelacionSinCargo).toBe(4);
    expect(b.pctPenalidadCancelacion).toBe(50);
    expect(b.pctPenalidadNoShow).toBe(100);
    expect(b.horasDerivacion).toBe(12);
    expect(b.maxRepreguntas).toBe(10);
    expect(b.atrasoMaximoMin).toBe(10);
  });

  // El valor de relleno "pendiente-de-meta" dejaba roto el enrutamiento de
  // webhooks sin que nada fallara. Los identificadores de Meta son solo
  // dígitos, así que cualquier relleno que vuelva se cae acá.
  pruebaConBase('el identificador del número de Meta es real, no un relleno', async () => {
    const b = await prisma.barberia.findFirstOrThrow();
    expect(b.whatsappPhoneNumberId, 'falta el phone_number_id de Meta en .env').toMatch(/^\d+$/);
  });

  pruebaConBase('están los 8 servicios y ninguno más', async () => {
    const servicios = await prisma.servicio.findMany({ orderBy: { orden: 'asc' } });
    expect(servicios.map((s) => s.nombre)).toEqual([
      'Corte de pelo',
      'Corte de pelo a tijera',
      'Corte de pelo + barba',
      'Perfilado y arreglo de barba',
      'Afeitado de barba',
      'Global',
      'Mechas blancas/grises',
      'Mechas rubias',
    ]);
  });

  pruebaConBase('ningún nombre corto pasa el límite de una fila de lista', async () => {
    const servicios = await prisma.servicio.findMany();
    for (const s of servicios) {
      expect(
        s.nombreCorto.length,
        `"${s.nombreCorto}" tiene ${s.nombreCorto.length}`,
      ).toBeLessThanOrEqual(24);
    }
  });

  /**
   * El mensaje que se le manda al cliente, medido entero (T42, RF-2.2).
   *
   * El test de arriba mide un dato suelto; este arma la lista como va a salir
   * —con `listaDeServicios`, la misma función que corre en producción— y mide
   * cada pieza contra los límites de `restricciones-whatsapp.md`. Es acá y no
   * en el test del compositor porque los ocho servicios reales viven en la
   * base: el día que el barbero agregue el noveno, o una categoría de 25
   * caracteres, WhatsApp rechazaría el mensaje entero y esto falla primero.
   */
  pruebaConBase('la lista de servicios entra en los límites de WhatsApp', async () => {
    const servicios = await prisma.servicio.findMany({
      where: { activo: true },
      orderBy: { orden: 'asc' },
    });
    const lista = listaDeServicios(servicios.map((s) => ({ ...s, precio: s.precio.toNumber() })));

    expect(lista.boton.length, `el botón "${lista.boton}"`).toBeLessThanOrEqual(20);
    expect(lista.secciones.length, 'secciones').toBeLessThanOrEqual(10);

    const filas = lista.secciones.flatMap((seccion) => seccion.filas);
    expect(filas.length, 'filas en total').toBeLessThanOrEqual(10);

    for (const seccion of lista.secciones) {
      expect(
        seccion.titulo.length,
        `la sección "${seccion.titulo}" tiene ${seccion.titulo.length}`,
      ).toBeLessThanOrEqual(24);
    }

    for (const fila of filas) {
      expect(
        fila.titulo.length,
        `"${fila.titulo}" tiene ${fila.titulo.length}`,
      ).toBeLessThanOrEqual(24);
      expect(
        fila.descripcion.length,
        `"${fila.descripcion}" tiene ${fila.descripcion.length}`,
      ).toBeLessThanOrEqual(72);
    }
  });

  /**
   * El cuerpo del mensaje de la lista, contra el tope de un interactivo (T44).
   *
   * No es el mismo límite que el de un texto suelto: el cuerpo de un mensaje
   * interactivo tope en 1024 caracteres, y T42 decidió meter ahí los ocho
   * servicios con su precio para que el cliente que no toca la lista los vea
   * igual. Si se pasa, WhatsApp rechaza el mensaje **entero**, no la lista.
   * Entra cómodo hoy; el día que el barbero cargue nombres largos o un noveno
   * servicio, esto falla antes de que rebote un mensaje.
   */
  pruebaConBase('el cuerpo de la lista entra en el tope de un interactivo', async () => {
    const barberia = await prisma.barberia.findFirstOrThrow();
    const servicios = await prisma.servicio.findMany({
      where: { activo: true },
      orderBy: { orden: 'asc' },
    });

    const mensaje = componer(
      {
        resultado: 'ok',
        servicios: servicios.map((s) => ({ ...s, precio: s.precio.toNumber() })),
        ofrecerDia: false,
      },
      {
        ahora: new Date(),
        zonaHoraria: barberia.zonaHoraria,
        ultimoMensajeDelCliente: null,
        ultimoQueLeyoElCliente: null,
        yaHuboOferta: false,
      },
    );

    const largo = [...mensaje.texto].length;

    expect(mensaje.lista, 'los ocho servicios tienen que abrir la lista').toBeDefined();
    expect(largo, `el cuerpo mide ${largo}`).toBeLessThanOrEqual(1024);
  });

  pruebaConBase('solo las tinturas ocupan dos bloques', async () => {
    const servicios = await prisma.servicio.findMany();
    const dosBloques = servicios.filter((s) => s.bloques === 2).map((s) => s.nombre);
    expect(dosBloques.sort()).toEqual(['Global', 'Mechas blancas/grises', 'Mechas rubias']);
  });

  pruebaConBase('los precios son los de la lista del barbero', async () => {
    const servicios = await prisma.servicio.findMany();
    const porNombre = Object.fromEntries(servicios.map((s) => [s.nombre, Number(s.precio)]));
    expect(porNombre['Corte de pelo']).toBe(17000);
    expect(porNombre['Corte de pelo + barba']).toBe(19000);
    expect(porNombre['Afeitado de barba']).toBe(8000);
    expect(porNombre['Global']).toBe(75000);
  });

  // 474 filas desde 24 líneas de declaración. Cada número sale de expandir los
  // rangos de datos-barberia.md: si uno cambia, se movió un horario.
  pruebaConBase('se expandieron 474 horarios, repartidos como corresponde', async () => {
    expect(await prisma.horarioServicio.count()).toBe(474);

    const esperado: Record<string, number> = {
      'Corte de pelo': 63,
      'Corte de pelo a tijera': 63,
      'Corte de pelo + barba': 59,
      'Perfilado y arreglo de barba': 63,
      'Afeitado de barba': 64,
      Global: 54,
      'Mechas blancas/grises': 54,
      'Mechas rubias': 54,
    };

    const servicios = await prisma.servicio.findMany({
      include: { _count: { select: { horarios: true } } },
    });
    for (const s of servicios) {
      expect(s._count.horarios, `${s.nombre} tiene otra cantidad de horarios`).toBe(
        esperado[s.nombre],
      );
    }
  });

  pruebaConBase('domingo y lunes no tienen ningún horario', async () => {
    // Así se representa que no trabaja: con la ausencia de renglones, no con
    // un campo booleano.
    expect(await prisma.horarioServicio.count({ where: { diaSemana: { in: [0, 1] } } })).toBe(0);
  });

  pruebaConBase('la pausa del mediodía es la ausencia de horarios, no un dato', async () => {
    // Martes: el último de la mañana es 12:00 y el primero de la tarde 14:00.
    const corte = await prisma.servicio.findFirstOrThrow({ where: { nombre: 'Corte de pelo' } });
    const martes = await prisma.horarioServicio.findMany({
      where: { servicioId: corte.id, diaSemana: 2 },
      orderBy: { hora: 'asc' },
    });
    const horas = martes.map((h) => h.hora);
    expect(horas).toContain('12:00');
    expect(horas).not.toContain('12:40');
    expect(horas).not.toContain('13:20');
    expect(horas).toContain('14:00');
  });

  pruebaConBase('el afeitado tiene su turno extra del sábado a las 15:20', async () => {
    const afeitado = await prisma.servicio.findFirstOrThrow({
      where: { nombre: 'Afeitado de barba' },
    });
    const corte = await prisma.servicio.findFirstOrThrow({ where: { nombre: 'Corte de pelo' } });

    const tieneAfeitado = await prisma.horarioServicio.findFirst({
      where: { servicioId: afeitado.id, diaSemana: 6, hora: '15:20' },
    });
    const tieneCorte = await prisma.horarioServicio.findFirst({
      where: { servicioId: corte.id, diaSemana: 6, hora: '15:20' },
    });

    expect(tieneAfeitado, 'falta la excepción del sábado').not.toBeNull();
    expect(tieneCorte, 'el corte no debería tomar las 15:20 del sábado').toBeNull();
  });

  pruebaConBase('todos los horarios caen en la grilla de 40 minutos desde las 09:20', async () => {
    const horarios = await prisma.horarioServicio.findMany({
      select: { hora: true },
      distinct: ['hora'],
    });
    const base = 9 * 60 + 20;
    for (const { hora } of horarios) {
      const [h, m] = hora.split(':').map(Number);
      const minutos = h * 60 + m;
      expect((minutos - base) % 40, `${hora} no cae en la grilla`).toBe(0);
    }
  });
});
