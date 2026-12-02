import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ClienteDeCalendario } from '../../src/calendar/google.client';
import type { BaseDeSincronizacion } from '../../src/calendar/sincronizar';
import { sincronizarCalendario } from '../../src/calendar/sincronizar';
import { rangoDeOcupacion } from '../../src/domain/availability';

/**
 * El invariante de la ventana sincronizada (RF-3.1).
 *
 * Son dos números que viven en lugares distintos y tienen que mantener una
 * relación: `Barberia.ventanaSincronizacionDias`, que es hasta dónde el ciclo
 * escribe filas `origen = 'calendar'`, y lo que `rangoDeOcupacion` le pide a la
 * base cuando se busca un horario. Si el primero queda corto, la última franja
 * de la ventana de reserva se ofrece **sin ocupación externa**: vendible encima
 * de un turno de Fresha, y ningún otro test de la suite se pone rojo.
 *
 * Por qué la comparación es estricta: la ventana sincronizada es semiabierta
 * —`construirGrilla` recorta `>= desde && < hasta`— y el rango consultado es
 * inclusive —`availability.ts` descarta con `> hasta`—, así que con los dos
 * extremos iguales el instante del borde se consulta y nunca se escribe.
 */
const MINUTO_MS = 60 * 1000;
const DIA_MS = 24 * 60 * MINUTO_MS;

const FUNES = 'America/Argentina/Cordoba';
const AHORA = new Date('2027-05-03T12:00:00.000Z');

interface Config {
  ventanaSincronizacionDias: number;
  ventanaReservaDias: number;
  bloqueMinutos: number;
  bloques: number;
  anticipacionMinimaMin?: number;
}

/** Los números del piloto (`datos-barberia.md`): la tintura ocupa dos bloques. */
const PILOTO: Config = {
  ventanaSincronizacionDias: 15,
  ventanaReservaDias: 14,
  bloqueMinutos: 40,
  bloques: 2,
};

function ventanas(config: Config) {
  const consultado = rangoDeOcupacion({
    servicio: { bloques: config.bloques, horarios: [] },
    parametros: {
      zonaHoraria: FUNES,
      bloqueMinutos: config.bloqueMinutos,
      ventanaReservaDias: config.ventanaReservaDias,
      anticipacionMinimaMin: config.anticipacionMinimaMin ?? 60,
      maxOfrecidos: 3,
    },
    ahora: AHORA,
  });

  return {
    consultado,
    sincronizado: {
      desde: new Date(AHORA.getTime()),
      hasta: new Date(AHORA.getTime() + config.ventanaSincronizacionDias * DIA_MS),
    },
  };
}

/**
 * Cuánto le sobra a la ventana sincronizada por arriba del rango que se
 * consulta. Positivo es cubrir; cero y negativo, no.
 */
function sobra(config: Config): number {
  const { consultado, sincronizado } = ventanas(config);
  return sincronizado.hasta.getTime() - consultado.hasta.getTime();
}

function cubre(config: Config): boolean {
  return sobra(config) > 0;
}

describe('el invariante, con los números sobre la mesa', () => {
  it('los números del piloto cubren, y sobran 23 h 20 min', () => {
    expect(cubre(PILOTO)).toBe(true);
    expect(sobra(PILOTO)).toBe(1400 * MINUTO_MS);
  });

  it('bajar la ventana sincronizada a 14 días deja afuera el margen del último horario', () => {
    const config = { ...PILOTO, ventanaSincronizacionDias: 14 };

    expect(cubre(config)).toBe(false);
    expect(sobra(config)).toBe(-40 * MINUTO_MS);
  });

  it('con servicios de un bloque, igualar las dos ventanas tampoco alcanza', () => {
    const config: Config = {
      ventanaSincronizacionDias: 14,
      ventanaReservaDias: 14,
      bloqueMinutos: 40,
      bloques: 1,
    };

    expect(sobra(config)).toBe(0);
    expect(cubre(config)).toBe(false);
  });

  it('subir la ventana de reserva sin subir la sincronizada rompe igual', () => {
    const config = { ...PILOTO, ventanaReservaDias: 15 };

    expect(cubre(config)).toBe(false);
    expect(sobra(config)).toBe(-40 * MINUTO_MS);
  });

  it('el margen sale de los bloques y del tamaño del bloque, no de un número fijo', () => {
    expect(sobra({ ...PILOTO, ventanaSincronizacionDias: 14 })).toBe(-40 * MINUTO_MS);
    expect(
      sobra({
        ventanaSincronizacionDias: 14,
        ventanaReservaDias: 14,
        bloqueMinutos: 60,
        bloques: 3,
      }),
    ).toBe(-120 * MINUTO_MS);
  });

  it.each([0, 60, 24 * 60])(
    'el extremo de abajo está cubierto con %i minutos de anticipación mínima',
    (anticipacionMinimaMin) => {
      const { consultado, sincronizado } = ventanas({ ...PILOTO, anticipacionMinimaMin });

      expect(sincronizado.desde).toEqual(AHORA);
      expect(consultado.desde.getTime()).toBeGreaterThanOrEqual(sincronizado.desde.getTime());
    },
  );
});

/**
 * Lo de arriba compara contra una fórmula escrita en este archivo, así que acá
 * se la pide al código: con la lista de calendarios vacía, `sincronizarCalendario`
 * devuelve el resumen en cero pero con `desde` y `hasta` de verdad, y sin abrir
 * la transacción. El `as unknown as` es el borde del tipo de Prisma, como en
 * `tests/conversation/bienvenida.test.ts`: lo único que se miente es el
 * `findUniqueOrThrow` de `barberia`, que es lo único que esta rama usa.
 */
describe('la ventana que sincroniza el ciclo', () => {
  function baseCon(ventanaSincronizacionDias: number) {
    const findUniqueOrThrow = vi.fn(async () => ({
      zonaHoraria: FUNES,
      bloqueMinutos: PILOTO.bloqueMinutos,
      ventanaSincronizacionDias,
      googleCalendariosLectura: [] as string[],
      tiposEventoQueOcupan: ['default'],
    }));

    return { barberia: { findUniqueOrThrow } } as unknown as BaseDeSincronizacion;
  }

  const noDeberia = (que: string) => () => Promise.reject(new Error(`no se llama a ${que}`));
  const calendario: ClienteDeCalendario = {
    listarEventos: vi.fn(noDeberia('listarEventos')),
    crearEvento: vi.fn(noDeberia('crearEvento')),
    actualizarEvento: vi.fn(noDeberia('actualizarEvento')),
    borrarEvento: vi.fn(noDeberia('borrarEvento')),
  };

  it.each([14, 15, 30])('con %i en la columna, arranca en ahora y mide esos días', async (dias) => {
    const resultado = await sincronizarCalendario(
      { db: baseCon(dias), calendario },
      { barberiaId: 'da-igual', ahora: AHORA },
    );

    expect(resultado.desde).toEqual(AHORA);
    expect(resultado.hasta.getTime() - resultado.desde.getTime()).toBe(dias * DIA_MS);
    expect(resultado.hasta).toEqual(
      ventanas({ ...PILOTO, ventanaSincronizacionDias: dias }).sincronizado.hasta,
    );
  });
});

/**
 * El único test que se entera de un `UPDATE`. Lo de arriba protege contra un
 * cambio en el código; esto, contra un cambio en la configuración, que es como
 * de verdad se cambian estos números (RNF-3). **No crea ni borra nada**: si
 * trajera sus propios datos estaría afirmando sobre un fixture y no sobre la
 * barbería que atiende clientes.
 */
describe('el invariante contra la configuración de la base', () => {
  const prisma = new PrismaClient();
  let hayBase = false;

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

  pruebaConBase(
    'cada barbería sincroniza más de lo que hace consultar cada uno de sus servicios',
    async () => {
      const barberias = await prisma.barberia.findMany({
        select: {
          nombre: true,
          bloqueMinutos: true,
          ventanaReservaDias: true,
          anticipacionMinimaMin: true,
          ventanaSincronizacionDias: true,
          servicios: { select: { nombre: true, bloques: true, activo: true } },
        },
      });

      expect(barberias.length, 'falta correr `npm run prisma:seed`').toBeGreaterThan(0);

      let revisados = 0;

      for (const barberia of barberias) {
        // Los apagados también: activar un servicio largo no puede ser lo que
        // rompa la ventana.
        for (const servicio of barberia.servicios) {
          const sobrante = sobra({
            ventanaSincronizacionDias: barberia.ventanaSincronizacionDias,
            ventanaReservaDias: barberia.ventanaReservaDias,
            bloqueMinutos: barberia.bloqueMinutos,
            anticipacionMinimaMin: barberia.anticipacionMinimaMin,
            bloques: servicio.bloques,
          });

          expect(
            sobrante,
            `"${barberia.nombre}" sincroniza ${barberia.ventanaSincronizacionDias} días y reserva ${barberia.ventanaReservaDias}, y "${servicio.nombre}"${servicio.activo ? '' : ' (apagado)'} ocupa ${servicio.bloques} bloques de ${barberia.bloqueMinutos} min: hace consultar ${-sobrante / MINUTO_MS} minutos más allá de lo que se sincroniza`,
          ).toBeGreaterThan(0);

          revisados += 1;
        }
      }

      expect(revisados, 'ningún servicio en la base: el recorrido pasó en falso').toBeGreaterThan(
        0,
      );
    },
  );

  pruebaConBase('los números del test puro son los de una barbería de verdad', async () => {
    const comoElPiloto = await prisma.barberia.count({
      where: {
        ventanaSincronizacionDias: PILOTO.ventanaSincronizacionDias,
        ventanaReservaDias: PILOTO.ventanaReservaDias,
        bloqueMinutos: PILOTO.bloqueMinutos,
        servicios: { some: { bloques: PILOTO.bloques } },
      },
    });

    expect(
      comoElPiloto,
      'PILOTO ya no es la configuración de ninguna barbería: los números de arriba quedaron viejos',
    ).toBeGreaterThan(0);
  });
});
