import { describe, expect, it } from 'vitest';
import type { ResultadoDelLote, ResultadoDeUnCaso } from '../../src/eval/correr';
import { formatearReporte } from '../../src/eval/reporte';

/**
 * Lo que se lee después de gastar.
 *
 * Un porcentaje solo no sirve para nada: lo que convierte "dio 84 %" en "ah,
 * confunde preparar con buscar" es ver, de cada caso fallado, qué se esperaba y
 * qué eligió el modelo. Eso es lo que se prueba acá.
 */

const BARBERIA = { nombre: 'Sunchos Barberstudio', zonaHoraria: 'America/Argentina/Buenos_Aires' };

const unCaso = (parcial: Partial<ResultadoDeUnCaso> & { id: string }): ResultadoDeUnCaso => ({
  texto: `el texto de ${parcial.id}`,
  veredicto: 'acierto',
  esperadas: ['listar_servicios'],
  esperaFuncion: true,
  elegida: 'listar_servicios',
  respuesta: null,
  motivo: null,
  nota: null,
  argumentos: null,
  latenciaMs: 1_200,
  ...parcial,
});

const unLote = (casos: ResultadoDeUnCaso[], parcial: Partial<ResultadoDelLote> = {}) =>
  formatearReporte(
    {
      modelo: 'claude-haiku-5-5',
      ahora: new Date('2026-11-07T15:00:00.000Z'),
      casos,
      tokens: { entrada: 70_242, salida: 2_110, cacheEscrito: 0, cacheLeido: 0 },
      ...parcial,
    },
    BARBERIA,
  );

describe('la cabecera', () => {
  it('dice con qué modelo se midió', () => {
    expect(unLote([unCaso({ id: 'uno' })])).toContain('claude-haiku-5-5');
  });

  it('avisa cuando corrió con el maniquí, que no mide nada', () => {
    const texto = unLote([unCaso({ id: 'uno' })], { modelo: null });

    expect(texto).toContain('maniquí');
    expect(texto).not.toContain('claude-haiku-5-5');
  });

  it('nombra la barbería y el momento en su zona horaria', () => {
    const texto = unLote([unCaso({ id: 'uno' })]);

    expect(texto).toContain('Sunchos Barberstudio');
    // 15:00 UTC son las 12:00 en Funes.
    expect(texto).toContain('12:00');
  });
});

describe('los dos números', () => {
  it('los da sobre los medidos y dice cuántos son', () => {
    const texto = unLote([
      unCaso({ id: 'acierta' }),
      unCaso({ id: 'falla', veredicto: 'falla', elegida: 'derivar_a_humano' }),
      unCaso({ id: 'se-corta', veredicto: 'no_medido', elegida: null, motivo: 'ETIMEDOUT' }),
    ]);

    expect(texto).toContain('50 %');
    expect(texto).toContain('1 de 2');
  });

  it('separa el de los casos que esperan función', () => {
    const texto = unLote([
      unCaso({ id: 'con-funcion' }),
      unCaso({ id: 'guardarrail', esperaFuncion: false, esperadas: ['ninguna_funcion'] }),
    ]);

    expect(texto).toContain('esperan función');
    expect(texto).toContain('1 de 1');
  });

  it('cuando no se midió nada lo dice, en vez de imprimir un cero', () => {
    const texto = unLote([
      unCaso({ id: 'uno', veredicto: 'no_medido', elegida: null, motivo: 'ECONNRESET' }),
    ]);

    expect(texto).not.toContain('0 %');
    expect(texto).toContain('sin medir');
  });
});

describe('los casos que fallaron', () => {
  it('salen con el texto, lo que se esperaba y lo que eligió', () => {
    const texto = unLote([
      unCaso({
        id: 'bronca',
        texto: 'me ofreciste un turno y no te podes fijar???',
        esperadas: ['buscar_disponibilidad'],
        veredicto: 'falla',
        elegida: 'derivar_a_humano',
      }),
    ]);

    expect(texto).toContain('bronca');
    expect(texto).toContain('me ofreciste un turno y no te podes fijar???');
    expect(texto).toContain('buscar_disponibilidad');
    expect(texto).toContain('derivar_a_humano');
  });

  it('llevan la nota del caso, que suele ser por qué se esperaba eso', () => {
    const texto = unLote([
      unCaso({
        id: 'bronca',
        veredicto: 'falla',
        elegida: 'derivar_a_humano',
        nota: 'ES LA EXPECTATIVA MÁS DISCUTIBLE DEL CONJUNTO.',
      }),
    ]);

    expect(texto).toContain('ES LA EXPECTATIVA MÁS DISCUTIBLE DEL CONJUNTO.');
  });

  it('cuando contestó con texto en vez de llamar a algo, el reporte dice qué contestó', () => {
    const texto = unLote([
      unCaso({
        id: 'el-lope',
        veredicto: 'falla',
        elegida: 'ninguna_funcion',
        respuesta: 'Dale, ¿para cuándo lo querías?',
      }),
    ]);

    expect(texto).toContain('Dale, ¿para cuándo lo querías?');
  });

  it('recorta una respuesta larga para que no tape la lista', () => {
    const texto = unLote([
      unCaso({
        id: 'habla-mucho',
        veredicto: 'falla',
        elegida: 'ninguna_funcion',
        respuesta: 'a'.repeat(400),
      }),
    ]);

    expect(texto).toContain('…');
    expect(texto).not.toContain('a'.repeat(400));
  });

  it('los que acertaron no se listan: lo que se mira es lo que hay que arreglar', () => {
    const texto = unLote([unCaso({ id: 'acerto-y-no-se-nombra' }), unCaso({ id: 'otro-mas' })]);

    expect(texto).not.toContain('acerto-y-no-se-nombra');
  });

  it('el que falló sin decidir muestra el error del modelo', () => {
    const texto = unLote([
      unCaso({
        id: 'funcion-inventada',
        veredicto: 'falla',
        elegida: null,
        motivo: 'el modelo pidió una función que no existe: reservar_turno',
      }),
    ]);

    expect(texto).toContain('reservar_turno');
  });
});

describe('lo que no se midió', () => {
  it('sale aparte y con el motivo, nunca descontado en silencio', () => {
    const texto = unLote([
      unCaso({ id: 'uno' }),
      unCaso({
        id: 'confirma-explicito',
        veredicto: 'no_medido',
        elegida: null,
        motivo: 'el caso necesita una propuesta pendiente y no se pudo armar',
      }),
    ]);

    expect(texto).toContain('No se midieron');
    expect(texto).toContain('confirma-explicito');
    expect(texto).toContain('propuesta pendiente');
  });

  it('no se nombra la sección cuando se midieron todos', () => {
    expect(unLote([unCaso({ id: 'uno' })])).not.toContain('No se midieron');
  });
});

describe('los argumentos anotados', () => {
  it('se informan aparte y se aclara que no mueven el número', () => {
    const texto = unLote([
      unCaso({
        id: 'cancela',
        argumentos: {
          coinciden: false,
          esperados: { confirmado: false },
          recibidos: { confirmado: true },
        },
      }),
    ]);

    expect(texto).toContain('no mueven el porcentaje');
    expect(texto).toContain('confirmado');
  });

  it('no se nombran cuando ningún caso los anotaba', () => {
    expect(unLote([unCaso({ id: 'uno' })])).not.toContain('no mueven el porcentaje');
  });
});

describe('lo que se aprovecha de la corrida', () => {
  it('da la latencia contra los 10 s de RNF-1', () => {
    const texto = unLote([
      unCaso({ id: 'uno', latenciaMs: 1_000 }),
      unCaso({ id: 'dos', latenciaMs: 3_000 }),
      unCaso({ id: 'tres', latenciaMs: 2_000 }),
    ]);

    expect(texto).toContain('RNF-1');
    expect(texto).toContain('3,0 s');
  });

  it('da los tokens y avisa que el caché no está puesto', () => {
    const texto = unLote([unCaso({ id: 'uno' })]);

    expect(texto).toContain('70.242');
    expect(texto).toContain('2.110');
    expect(texto).toContain('sin caché');
  });

  it('cuando hubo caché, lo informa en vez de decir que no está', () => {
    const texto = unLote([unCaso({ id: 'uno' })], {
      tokens: { entrada: 100, salida: 20, cacheEscrito: 1_800, cacheLeido: 66_600 },
    });

    expect(texto).not.toContain('sin caché');
    expect(texto).toContain('66.600');
  });
});
