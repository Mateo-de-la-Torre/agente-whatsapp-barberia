import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import {
  catalogoDelSaludo,
  type BaseDeBienvenida,
  type CicloDelSaludo,
} from '../../src/conversation/bienvenida';
import type { EntradaDelHistorial } from '../../src/conversation/historial';

/**
 * La lista de servicios abajo del saludo (T52l).
 *
 * Sin base y sin Redis: lo que se decide acá es una condición de tres partes y
 * una comparación de texto, y las dos se prueban con las filas en la mano. Que
 * el ciclo mande **dos** mensajes y los deje los dos en el historial se prueba
 * en `orchestrator.test.ts`, que es el que tiene la plomería.
 */

const SERVICIOS = [
  {
    id: 'srv-corte',
    nombre: 'Corte de pelo',
    nombreCorto: 'Corte de pelo',
    categoria: 'Cortes de pelo',
    precio: 17000,
    duracionMin: 40,
  },
  {
    id: 'srv-barba',
    nombre: 'Afeitado de barba',
    nombreCorto: 'Afeitado de barba',
    categoria: 'Emprolijamiento de barba',
    precio: 9000,
    duracionMin: 30,
  },
];

/**
 * Una base con estos servicios y nada más.
 *
 * El doble lleva un `findMany` espía porque hay tests que verifican que la
 * consulta **no se haga**: las dos condiciones baratas van antes justamente
 * para no ir a Postgres en todos los ciclos. El `as unknown as` es el borde del
 * tipo de Prisma —`findMany` tiene una decena de sobrecargas— y es lo único que
 * hay que mentir: `leerCatalogo` solo usa esta.
 */
function baseCon(servicios: typeof SERVICIOS) {
  const findMany = vi.fn(async () =>
    servicios.map((servicio) => ({ ...servicio, precio: new Prisma.Decimal(servicio.precio) })),
  );
  return { db: { servicio: { findMany } } as unknown as BaseDeBienvenida, findMany };
}

function delCliente(...textos: string[]): EntradaDelHistorial[] {
  return textos.map((texto, posicion) => ({
    rol: 'cliente' as const,
    texto,
    en: 1_700_000_000_000 + posicion,
  }));
}

function ciclo(sobre: Partial<CicloDelSaludo> = {}): CicloDelSaludo {
  return {
    barberiaId: 'una-barberia',
    sesionNueva: true,
    funcion: null,
    mensajes: delCliente('hola'),
    ...sobre,
  };
}

describe('catalogoDelSaludo: el que no dijo qué quiere', () => {
  it('al saludo pelado le sale la lista', async () => {
    const { db } = baseCon(SERVICIOS);

    const catalogo = await catalogoDelSaludo(db, ciclo());

    expect(catalogo).not.toBeNull();
    // Las filas son las que resuelve el atajo de T45 sin pasar por Claude.
    expect(catalogo?.lista?.secciones.flatMap((seccion) => seccion.filas).map((f) => f.id)).toEqual(
      ['srv:srv-corte', 'srv:srv-barba'],
    );
  });

  // RNF-5: en una lista de WhatsApp el precio vive detrás del botón, así que el
  // cliente que no toca nada no ve ninguno. El cuerpo los dice.
  it('y el texto dice los precios, no solo la lista', async () => {
    const { db } = baseCon(SERVICIOS);

    const catalogo = await catalogoDelSaludo(db, ciclo());

    expect(catalogo?.texto).toContain('$17.000');
    expect(catalogo?.texto).toContain('$9.000');
  });

  // El pedido sin servicio ni día es el otro caso que arrancaba de cero: es el
  // que el renglón del prompt atendía antes de T52l.
  it('al que pide un turno sin decir de qué también', async () => {
    const { db } = baseCon(SERVICIOS);

    const catalogo = await catalogoDelSaludo(
      db,
      ciclo({ mensajes: delCliente('necesito un turno') }),
    );

    expect(catalogo).not.toBeNull();
  });
});

describe('catalogoDelSaludo: cualquiera sea la función del primer ciclo (RF-6.1)', () => {
  /**
   * **El caso medido del 2026-11-21.** El primer ciclo de la sesión fue
   * `19:21:02 registrar_nombre -> ok` y el catálogo no apareció hasta las
   * `19:29:45`, ocho minutos después y porque el cliente lo pidió. La condición
   * vieja pedía que el agente hubiera contestado **sin** función, y registrar el
   * nombre es una función.
   */
  it('la sesión que arranca registrando el nombre lo recibe', async () => {
    const { db } = baseCon(SERVICIOS);

    const catalogo = await catalogoDelSaludo(db, ciclo({ funcion: 'registrar_nombre' }));

    expect(catalogo).not.toBeNull();
    expect(catalogo?.lista).toBeDefined();
  });

  it('y la que arranca buscando horarios también, que es el "cualquiera sea"', async () => {
    const { db } = baseCon(SERVICIOS);

    expect(await catalogoDelSaludo(db, ciclo({ funcion: 'buscar_disponibilidad' }))).not.toBeNull();
  });

  it('y la que arranca derivando', async () => {
    const { db } = baseCon(SERVICIOS);

    expect(await catalogoDelSaludo(db, ciclo({ funcion: 'derivar' }))).not.toBeNull();
  });

  it('pero el que dijo qué quiere sigue sin recibirlo, haya función o no', async () => {
    // `nombraUnServicio` es el filtro que importa de verdad, y no se tocó: con
    // la condición nueva tiene que seguir ganando.
    const { db } = baseCon(SERVICIOS);

    const catalogo = await catalogoDelSaludo(
      db,
      ciclo({
        funcion: 'registrar_nombre',
        mensajes: delCliente('hola, soy Mateo, quiero un corte'),
      }),
    );

    expect(catalogo).toBeNull();
  });
});

describe('catalogoDelSaludo: cuando no va', () => {
  // La corrección del builder del 2026-11-19: *"si el cliente ya dijo que
  // quiere un corte lo ideal sería que no mande la lista"*.
  it('el que ya dijo qué quiere no la recibe', async () => {
    const { db } = baseCon(SERVICIOS);

    const catalogo = await catalogoDelSaludo(
      db,
      ciclo({ mensajes: delCliente('hola, quiero un corte') }),
    );

    expect(catalogo).toBeNull();
  });

  // En WhatsApp la gente escribe como habla: el saludo va en un mensaje y el
  // pedido en el siguiente, y la bandeja de T52h los junta en un solo ciclo.
  // Mirar solo el último dejaría a este cliente sin su servicio reconocido.
  it('tampoco el que lo dijo en un segundo mensaje', async () => {
    const { db } = baseCon(SERVICIOS);

    const catalogo = await catalogoDelSaludo(
      db,
      ciclo({ mensajes: delCliente('hola', 'quiero un corte') }),
    );

    expect(catalogo).toBeNull();
  });

  // El que de verdad discrimina, y lo encontró un mutante: el de arriba pasa
  // igual mirando solo el último mensaje, porque el servicio está justamente en
  // el último. Acá el servicio va en el **primero** y el último habla de otra
  // cosa, que es como escribe el que arranca diciendo a qué viene y después
  // agrega el día.
  it('ni el que lo dijo primero y después habló de otra cosa', async () => {
    const { db } = baseCon(SERVICIOS);

    const catalogo = await catalogoDelSaludo(
      db,
      ciclo({ mensajes: delCliente('quiero un corte', 'para el jueves si se puede') }),
    );

    expect(catalogo).toBeNull();
  });

  it('solo va en el primer ciclo de la sesión', async () => {
    const { db, findMany } = baseCon(SERVICIOS);

    const catalogo = await catalogoDelSaludo(db, ciclo({ sesionNueva: false }));

    expect(catalogo).toBeNull();
    // Y ni se consulta la base: la condición barata va antes.
    expect(findMany).not.toHaveBeenCalled();
  });

  // Si el modelo llamó a una herramienta es porque sabía qué hacer. Y
  // `listar_servicios` manda la lista él mismo: sin esta condición, el que
  // pregunta los precios la recibiría dos veces. **Es la única de las tres
  // exclusiones que no habla de un turno**, y la que D7 no nombra: se queda
  // igual, porque el motivo no era que hubiera función sino cuál.
  it('no va cuando el ciclo listó los servicios, que ya mandan la lista', async () => {
    const { db, findMany } = baseCon(SERVICIOS);

    const catalogo = await catalogoDelSaludo(db, ciclo({ funcion: 'listar_servicios' }));

    expect(catalogo).toBeNull();
    expect(findMany).not.toHaveBeenCalled();
  });

  it('ni cuando el ciclo fue a ver el turno que ya tiene (D7)', async () => {
    const { db, findMany } = baseCon(SERVICIOS);

    const catalogo = await catalogoDelSaludo(db, ciclo({ funcion: 'consultar_turno' }));

    expect(catalogo).toBeNull();
    // La consulta se corta antes de leer el catálogo: es una de las dos baratas.
    expect(findMany).not.toHaveBeenCalled();
  });

  it('ni cuando arrancó cancelando (D7)', async () => {
    const { db } = baseCon(SERVICIOS);

    expect(await catalogoDelSaludo(db, ciclo({ funcion: 'cancelar_turno' }))).toBeNull();
  });

  it('con un solo servicio no hay nada que elegir', async () => {
    const { db } = baseCon([SERVICIOS[0]!]);

    expect(await catalogoDelSaludo(db, ciclo())).toBeNull();
  });

  // `listar_servicios` tiene su propio `NEGOCIO_SIN_CONFIGURAR`: una barbería
  // sin nada cargado no tiene lista que mandar.
  it('sin servicios cargados tampoco', async () => {
    const { db } = baseCon([]);

    expect(await catalogoDelSaludo(db, ciclo())).toBeNull();
  });
});

describe('catalogoDelSaludo: qué cuenta como lo que dijo el cliente', () => {
  // Lo que dijo **el cliente**, no lo que diga el historial alrededor: si el
  // texto de una herramienta contara, el nombre del servicio que el agente ya
  // nombró le taparía la lista a quien nunca lo dijo.
  it('el texto de una herramienta no es algo que el cliente haya dicho', async () => {
    const { db } = baseCon(SERVICIOS);
    const mensajes: EntradaDelHistorial[] = [
      ...delCliente('hola'),
      {
        rol: 'herramienta',
        funcion: 'listar_servicios',
        argumentos: {},
        resultado: 'ok',
        texto: 'Corte de pelo sale $17.000',
        en: 1_700_000_000_100,
      },
    ];

    expect(await catalogoDelSaludo(db, ciclo({ mensajes }))).not.toBeNull();
  });

  it('ni lo que haya dicho el agente', async () => {
    const { db } = baseCon(SERVICIOS);
    const mensajes: EntradaDelHistorial[] = [
      ...delCliente('hola'),
      { rol: 'agente', texto: '¿Querés un corte de pelo?', en: 1_700_000_000_100 },
    ];

    expect(await catalogoDelSaludo(db, ciclo({ mensajes }))).not.toBeNull();
  });
});
