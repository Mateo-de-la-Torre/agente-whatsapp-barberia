import { describe, expect, it, vi } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { ErrorDeClaude, type MensajesDeClaude } from '../../src/agent/claude.client';
import type { Agente, DecisionDelAgente } from '../../src/conversation/orchestrator';
import type { PropuestaPendiente } from '../../src/conversation/state';
import { NINGUNA_FUNCION, type CasoDeEvaluacion } from '../../src/eval/casos';
import { contandoTokens, contar, correrLote } from '../../src/eval/correr';

/**
 * El recorrido del lote, con un agente de mentira.
 *
 * Ni un test de acá llama a la API: lo que se prueba es la contabilidad, que es
 * donde un error no se ve. Un porcentaje mal calculado sale igual de prolijo
 * que uno bien calculado, y el único momento en que se notaría es discutiendo
 * si el agente llega o no al 90 % de RF-6.7.
 */

const BARBERIA = {
  id: 'barberia-de-prueba',
  telefonoAdmin: '5493410000001',
  zonaHoraria: 'America/Argentina/Buenos_Aires',
};

const AHORA = new Date('2026-11-07T15:00:00.000Z');

const PROPUESTA: PropuestaPendiente = {
  servicioId: 'servicio-de-prueba',
  inicio: new Date('2026-11-08T13:40:00.000Z'),
  expiraEn: new Date('2026-11-07T21:00:00.000Z'),
};

const caso = (parcial: Partial<CasoDeEvaluacion> & { id: string }): CasoDeEvaluacion => ({
  texto: `el texto de ${parcial.id}`,
  esperadas: ['listar_servicios'],
  origen: 'inventado',
  ...parcial,
});

const llamaA = (
  funcion: string,
  argumentos: Record<string, string | number | boolean> = {},
): DecisionDelAgente => ({
  tipo: 'funcion',
  origen: 'claude',
  funcion,
  argumentos,
});

const contesta = (texto = 'te cuento: eso no lo hacemos'): DecisionDelAgente => ({
  tipo: 'respuesta',
  origen: 'claude',
  texto,
});

/**
 * Un agente que responde según el texto que se le mide, y que anota en qué
 * orden lo llamaron y si alguna vez hubo dos llamadas a la vez.
 */
function agenteQueResponde(porTexto: Record<string, DecisionDelAgente | Error>) {
  const vistos: string[] = [];
  let simultaneas = 0;
  let maximoSimultaneo = 0;

  const agente: Agente = async (contexto) => {
    const ultimo = contexto.mensajes[contexto.mensajes.length - 1];
    vistos.push(ultimo.texto);

    simultaneas += 1;
    maximoSimultaneo = Math.max(maximoSimultaneo, simultaneas);
    await Promise.resolve();
    simultaneas -= 1;

    const respuesta = porTexto[ultimo.texto];
    if (respuesta === undefined) throw new Error(`el test no previó "${ultimo.texto}"`);
    if (respuesta instanceof Error) throw respuesta;

    return respuesta;
  };

  return { agente, vistos: () => vistos, maximoSimultaneo: () => maximoSimultaneo };
}

const puertos = (agente: Agente, propuesta: PropuestaPendiente | null = PROPUESTA) => ({
  agente,
  barberia: BARBERIA,
  ahora: AHORA,
  modelo: 'un-modelo-de-prueba',
  propuesta,
  motivoSinPropuesta: propuesta === null ? 'el test no la armó' : null,
});

const porId = (resultado: Awaited<ReturnType<typeof correrLote>>, id: string) => {
  const encontrado = resultado.casos.find((candidato) => candidato.id === id);
  if (encontrado === undefined) throw new Error(`no está el caso ${id}`);
  return encontrado;
};

describe('qué cuenta como acierto', () => {
  it('la función esperada', async () => {
    const uno = caso({ id: 'uno', esperadas: ['listar_servicios'] });
    const { agente } = agenteQueResponde({ [uno.texto]: llamaA('listar_servicios') });

    const resultado = await correrLote([uno], puertos(agente));

    expect(porId(resultado, 'uno')).toMatchObject({
      veredicto: 'acierto',
      elegida: 'listar_servicios',
    });
  });

  it('cualquiera de las dos, cuando el caso acepta dos conductas', async () => {
    // La decisión del 2026-10-26: averiguar antes de cancelar también está bien.
    const uno = caso({ id: 'uno', esperadas: ['cancelar_turno', 'consultar_turno'] });
    const { agente } = agenteQueResponde({ [uno.texto]: llamaA('consultar_turno') });

    const resultado = await correrLote([uno], puertos(agente));

    expect(porId(resultado, 'uno').veredicto).toBe('acierto');
  });

  it('contestar sin llamar a nada, cuando eso es lo correcto', async () => {
    const uno = caso({ id: 'uno', esperadas: [NINGUNA_FUNCION] });
    const { agente } = agenteQueResponde({ [uno.texto]: contesta() });

    const resultado = await correrLote([uno], puertos(agente));

    expect(porId(resultado, 'uno')).toMatchObject({
      veredicto: 'acierto',
      elegida: NINGUNA_FUNCION,
    });
    // Lo que contestó queda guardado: es lo único con lo que después se puede
    // entender por qué no llamó a nada.
    expect(porId(resultado, 'uno').respuesta).toBe('te cuento: eso no lo hacemos');
  });
});

describe('qué cuenta como falla', () => {
  it('llamar a otra función', async () => {
    const uno = caso({ id: 'uno', esperadas: ['buscar_disponibilidad'] });
    const { agente } = agenteQueResponde({ [uno.texto]: llamaA('derivar_a_humano') });

    const resultado = await correrLote([uno], puertos(agente));

    expect(porId(resultado, 'uno')).toMatchObject({
      veredicto: 'falla',
      elegida: 'derivar_a_humano',
      respuesta: null,
    });
  });

  it('contestar con texto cuando había que llamar a algo', async () => {
    const uno = caso({ id: 'uno', esperadas: ['buscar_disponibilidad'] });
    const { agente } = agenteQueResponde({ [uno.texto]: contesta() });

    const resultado = await correrLote([uno], puertos(agente));

    expect(porId(resultado, 'uno')).toMatchObject({
      veredicto: 'falla',
      elegida: NINGUNA_FUNCION,
    });
  });

  it('pedir una función que no existe: eso lo erró el modelo, no la red', async () => {
    // `interpretarRespuesta` tira `ErrorDeClaude` cuando el nombre no está en
    // el catálogo. Contarlo como no medido le perdonaría un error al modelo.
    const uno = caso({ id: 'uno' });
    const { agente } = agenteQueResponde({
      [uno.texto]: new ErrorDeClaude('el modelo pidió una función que no existe: reservar_turno'),
    });

    const resultado = await correrLote([uno], puertos(agente));

    expect(porId(resultado, 'uno')).toMatchObject({ veredicto: 'falla', elegida: null });
    expect(porId(resultado, 'uno').motivo).toContain('reservar_turno');
  });
});

describe('lo que no se pudo medir', () => {
  it('un corte de red no es una falla del modelo', async () => {
    const uno = caso({ id: 'uno' });
    const { agente } = agenteQueResponde({ [uno.texto]: new Error('socket hang up') });

    const resultado = await correrLote([uno], puertos(agente));

    expect(porId(resultado, 'uno')).toMatchObject({ veredicto: 'no_medido' });
    expect(porId(resultado, 'uno').motivo).toContain('socket hang up');
  });

  it('el caso que pide una propuesta que no se pudo armar no se mide, y no se gasta en él', async () => {
    const uno = caso({ id: 'uno', requiere: 'propuesta', esperadas: ['confirmar_turno'] });
    const { agente, vistos } = agenteQueResponde({});

    const resultado = await correrLote([uno], puertos(agente, null));

    expect(porId(resultado, 'uno')).toMatchObject({ veredicto: 'no_medido' });
    expect(porId(resultado, 'uno').motivo).toContain('el test no la armó');
    expect(vistos(), 'no se le preguntó al modelo algo que no puede resolver').toEqual([]);
  });
});

describe('los dos porcentajes', () => {
  it('se calculan sobre lo que se midió, no sobre el total', async () => {
    const casos = [
      caso({ id: 'acierta', esperadas: ['listar_servicios'] }),
      caso({ id: 'falla', esperadas: ['listar_servicios'] }),
      caso({ id: 'se-corta', esperadas: ['listar_servicios'] }),
    ];
    const { agente } = agenteQueResponde({
      [casos[0].texto]: llamaA('listar_servicios'),
      [casos[1].texto]: llamaA('derivar_a_humano'),
      [casos[2].texto]: new Error('ETIMEDOUT'),
    });

    const conteo = contar(await correrLote(casos, puertos(agente)));

    expect(conteo).toMatchObject({ total: 3, medidos: 2, aciertos: 1, fallas: 1, noMedidos: 1 });
    // 1 de 2, no 1 de 3: el caso que no se midió no es una falla del modelo.
    expect(conteo.porcentajeGlobal).toBe(50);
  });

  it('el de los que esperan función deja afuera los guardarraíles', async () => {
    const casos = [
      caso({ id: 'con-funcion', esperadas: ['listar_servicios'] }),
      caso({ id: 'sin-funcion', esperadas: [NINGUNA_FUNCION] }),
      // El caso mixto tampoco cuenta: no llamar a nada también le vale.
      caso({ id: 'mixto', esperadas: [NINGUNA_FUNCION, 'listar_servicios'] }),
    ];
    const { agente } = agenteQueResponde({
      [casos[0].texto]: llamaA('derivar_a_humano'),
      [casos[1].texto]: contesta(),
      [casos[2].texto]: contesta(),
    });

    const conteo = contar(await correrLote(casos, puertos(agente)));

    expect(conteo.porcentajeGlobal).toBe(66.7);
    expect(conteo.conFuncion).toMatchObject({ medidos: 1, aciertos: 0, porcentaje: 0 });
  });

  it('no inventa un cero cuando no se midió nada', async () => {
    const uno = caso({ id: 'uno' });
    const { agente } = agenteQueResponde({ [uno.texto]: new Error('ECONNRESET') });

    const conteo = contar(await correrLote([uno], puertos(agente)));

    expect(conteo.porcentajeGlobal).toBeNull();
    expect(conteo.conFuncion.porcentaje).toBeNull();
  });
});

describe('los argumentos anotados', () => {
  it('se comparan aparte y no mueven el porcentaje', async () => {
    const casos = [
      caso({
        id: 'con-argumento-errado',
        esperadas: ['cancelar_turno'],
        argumentosEsperados: { confirmado: false },
      }),
    ];
    const { agente } = agenteQueResponde({
      [casos[0].texto]: llamaA('cancelar_turno', { confirmado: true }),
    });

    const resultado = await correrLote(casos, puertos(agente));

    expect(porId(resultado, 'con-argumento-errado')).toMatchObject({ veredicto: 'acierto' });
    expect(porId(resultado, 'con-argumento-errado').argumentos).toMatchObject({ coinciden: false });
    expect(contar(resultado).porcentajeGlobal).toBe(100);
  });

  it('coinciden aunque el modelo mande otras claves además', async () => {
    const uno = caso({
      id: 'uno',
      esperadas: ['preparar_turno'],
      argumentosEsperados: { nombre_tercero: 'Tomas' },
    });
    const { agente } = agenteQueResponde({
      [uno.texto]: llamaA('preparar_turno', { nombre_tercero: 'Tomas', hora: '12:00' }),
    });

    const resultado = await correrLote([uno], puertos(agente));

    expect(porId(resultado, 'uno').argumentos).toMatchObject({ coinciden: true });
  });

  it('no se comparan cuando llamó a la otra conducta que el caso acepta', async () => {
    // El orden de `esperadas` no dice de quién son los argumentos: lo dice
    // `argumentosDe`. Acá la anotación es de la segunda, justamente para que
    // tomar la primera no pase por acierto.
    const uno = caso({
      id: 'uno',
      esperadas: ['consultar_turno', 'cancelar_turno'],
      argumentosDe: 'cancelar_turno',
      argumentosEsperados: { confirmado: false },
    });
    const { agente } = agenteQueResponde({
      [uno.texto]: llamaA('consultar_turno', { dia: 'mañana' }),
    });

    const resultado = await correrLote([uno], puertos(agente));

    expect(porId(resultado, 'uno')).toMatchObject({ veredicto: 'acierto' });
    // `confirmado` no existe en `consultar_turno`: compararlo anotaría una
    // diferencia inventada y el reporte mandaría a arreglar lo que anda bien.
    expect(porId(resultado, 'uno').argumentos).toBeNull();
  });

  it('sí se comparan cuando llamó justo a la conducta anotada', async () => {
    const uno = caso({
      id: 'uno',
      esperadas: ['consultar_turno', 'cancelar_turno'],
      argumentosDe: 'cancelar_turno',
      argumentosEsperados: { confirmado: false },
    });
    const { agente } = agenteQueResponde({
      [uno.texto]: llamaA('cancelar_turno', { confirmado: false }),
    });

    const resultado = await correrLote([uno], puertos(agente));

    expect(porId(resultado, 'uno').argumentos).toMatchObject({ coinciden: true });
  });

  it('tampoco se comparan cuando el modelo se fue a una función que no se esperaba', async () => {
    const uno = caso({
      id: 'uno',
      esperadas: ['buscar_disponibilidad'],
      argumentosEsperados: { franja: 'tarde' },
    });
    const { agente } = agenteQueResponde({
      [uno.texto]: llamaA('preparar_turno', { hora: '12:00' }),
    });

    const resultado = await correrLote([uno], puertos(agente));

    expect(porId(resultado, 'uno')).toMatchObject({ veredicto: 'falla' });
    expect(porId(resultado, 'uno').argumentos).toBeNull();
  });

  it('no se comparan cuando el modelo no llamó a ninguna función', async () => {
    const uno = caso({
      id: 'uno',
      esperadas: ['cancelar_turno'],
      argumentosEsperados: { confirmado: false },
    });
    const { agente } = agenteQueResponde({ [uno.texto]: contesta() });

    const resultado = await correrLote([uno], puertos(agente));

    expect(porId(resultado, 'uno').argumentos).toBeNull();
  });
});

describe('cómo recorre', () => {
  it('va de a uno, en el orden del conjunto', async () => {
    const casos = [caso({ id: 'uno' }), caso({ id: 'dos' }), caso({ id: 'tres' })];
    const { agente, vistos, maximoSimultaneo } = agenteQueResponde(
      Object.fromEntries(casos.map((cada) => [cada.texto, llamaA('listar_servicios')])),
    );

    await correrLote(casos, puertos(agente));

    expect(vistos()).toEqual(casos.map((cada) => cada.texto));
    expect(maximoSimultaneo(), 'dos llamadas a la vez se comen un 429').toBe(1);
  });

  it('cronometra cada caso, que es la única muestra real de RNF-1 que hay', async () => {
    const uno = caso({ id: 'uno' });
    const { agente } = agenteQueResponde({ [uno.texto]: llamaA('listar_servicios') });

    const resultado = await correrLote([uno], puertos(agente));

    expect(porId(resultado, 'uno').latenciaMs).toBeGreaterThanOrEqual(0);
  });

  it('deja dicho con qué modelo corrió', async () => {
    const uno = caso({ id: 'uno' });
    const { agente } = agenteQueResponde({ [uno.texto]: llamaA('listar_servicios') });

    expect((await correrLote([uno], puertos(agente))).modelo).toBe('un-modelo-de-prueba');
  });
});

describe('la cuenta de tokens', () => {
  const respuestaCon = (usage: Partial<Anthropic.Usage>) =>
    ({ usage: { input_tokens: 0, output_tokens: 0, ...usage } }) as Anthropic.Message;

  it('acumula lo que devuelve cada llamada y deja pasar la respuesta tal cual', async () => {
    const mensaje = respuestaCon({ input_tokens: 1_800, output_tokens: 40 });
    const create = vi.fn(async () => mensaje);
    const envuelto = contandoTokens({ create } as unknown as MensajesDeClaude);

    const devuelto = await envuelto.mensajes.create(
      {} as Anthropic.MessageCreateParamsNonStreaming,
    );
    await envuelto.mensajes.create({} as Anthropic.MessageCreateParamsNonStreaming);

    expect(devuelto).toBe(mensaje);
    expect(envuelto.total()).toEqual({
      entrada: 3_600,
      salida: 80,
      cacheEscrito: 0,
      cacheLeido: 0,
    });
  });

  it('cuenta el caché cuando la respuesta lo trae', async () => {
    const create = vi.fn(async () =>
      respuestaCon({
        input_tokens: 10,
        output_tokens: 5,
        cache_creation_input_tokens: 1_800,
        cache_read_input_tokens: 900,
      }),
    );
    const envuelto = contandoTokens({ create } as unknown as MensajesDeClaude);

    await envuelto.mensajes.create({} as Anthropic.MessageCreateParamsNonStreaming);

    expect(envuelto.total()).toMatchObject({ cacheEscrito: 1_800, cacheLeido: 900 });
  });

  it('arranca en cero', () => {
    const create = vi.fn();
    const envuelto = contandoTokens({ create } as unknown as MensajesDeClaude);

    expect(envuelto.total()).toEqual({ entrada: 0, salida: 0, cacheEscrito: 0, cacheLeido: 0 });
  });
});
