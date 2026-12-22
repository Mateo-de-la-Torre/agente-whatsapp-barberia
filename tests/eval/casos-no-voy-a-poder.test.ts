import { describe, expect, it } from 'vitest';
import {
  CASOS_NO_VOY_A_PODER,
  MINIMO_DEL_CORPUS,
  MINIMO_DE_CLIENTE_MAYOR,
} from '../../src/eval/casos-no-voy-a-poder';
import { CASOS } from '../../src/eval/casos';

/**
 * El corpus de RF-1.1 (A7, D10): las 30 redacciones del *"no voy a poder ir"*.
 *
 * Lo que se puede probar sin gastar un peso es la **forma** del corpus: que
 * tenga el tamaño que D10 fijó, que todos midan lo mismo, que ninguno repita a
 * otro y que no se haya colado un teléfono. Lo que contesta el modelo se mide
 * aparte y cuesta plata.
 */

describe('el tamaño que fijó D10', () => {
  it('son 30 o más', () => {
    expect(CASOS_NO_VOY_A_PODER.length).toBeGreaterThanOrEqual(MINIMO_DEL_CORPUS);
  });

  it('ocho o más están escritos como los escribiría un cliente mayor', () => {
    const mayores = CASOS_NO_VOY_A_PODER.filter((caso) => caso.clienteMayor === true);

    expect(mayores.length).toBeGreaterThanOrEqual(MINIMO_DE_CLIENTE_MAYOR);
  });
});

describe('todos miden lo mismo, que es lo que lo hace un corpus y no una bolsa', () => {
  it('todos esperan cancelar_turno, y solo eso', () => {
    // **La diferencia con el corpus de T50.** Allá "cancelá mi turno" acepta
    // `consultar_turno` como primera conducta. Acá no: RF-1.1 dice "y no como
    // una consulta", así que esa es justamente la falla que se cuenta.
    for (const caso of CASOS_NO_VOY_A_PODER) {
      expect(caso.esperadas, caso.id).toEqual(['cancelar_turno']);
    }
  });

  it('ninguno acepta consultar_turno, que es la falla que se está midiendo', () => {
    for (const caso of CASOS_NO_VOY_A_PODER) {
      expect(caso.esperadas, caso.id).not.toContain('consultar_turno');
    }
  });

  it('todos anotan confirmado: false', () => {
    // Con `true` el turno se cancela sin haberle avisado el cargo (001, RF-5.2).
    for (const caso of CASOS_NO_VOY_A_PODER) {
      expect(caso.argumentosEsperados, caso.id).toEqual({ confirmado: false });
    }
  });
});

describe('cada caso', () => {
  it('tiene un id único', () => {
    const ids = CASOS_NO_VOY_A_PODER.map((caso) => caso.id);

    expect(new Set(ids).size).toBe(ids.length);
  });

  it('no repite el texto de otro', () => {
    const textos = CASOS_NO_VOY_A_PODER.map((caso) => caso.texto);

    expect(new Set(textos).size).toBe(textos.length);
  });

  it('no repite ningún texto del corpus de T50 tampoco', () => {
    // Si un mensaje estuviera en los dos, los dos porcentajes dejarían de ser
    // independientes sin que se note.
    const deT50 = new Set(CASOS.map((caso) => caso.texto));

    for (const caso of CASOS_NO_VOY_A_PODER) {
      expect(deT50.has(caso.texto), caso.id).toBe(false);
    }
  });

  it('tiene texto de verdad, sin espacios de sobra en los bordes', () => {
    for (const caso of CASOS_NO_VOY_A_PODER) {
      expect(caso.texto.trim(), caso.id).toBe(caso.texto);
      expect(caso.texto.length, caso.id).toBeGreaterThan(2);
    }
  });

  it('no siembra contexto previo, que es lo que lo haría fácil', () => {
    // Lo que se mide es si el mensaje **solo** alcanza. Una tarjeta delante le
    // daría al modelo la mitad de la respuesta.
    for (const caso of CASOS_NO_VOY_A_PODER) {
      expect(caso.previos, caso.id).toBeUndefined();
    }
  });
});

describe('de dónde salen los mensajes', () => {
  it('cada uno dice su origen', () => {
    for (const caso of CASOS_NO_VOY_A_PODER) {
      expect(['real', 'plan', 'inventado'], caso.id).toContain(caso.origen);
    }
  });

  it('las tres formas que nombra RF-1.1 están medidas', () => {
    const textos = CASOS_NO_VOY_A_PODER.map((caso) => caso.texto.toLowerCase());

    for (const forma of ['se me complic', 'no voy a llegar', 'no puedo']) {
      expect(
        textos.some((texto) => texto.includes(forma)),
        forma,
      ).toBe(true);
    }
  });

  it('el que ya está en el prompt queda marcado como tal', () => {
    // R23 de la 007 metió "uy me re colgué, no llego hoy" como ejemplo de tono.
    // Que acierte no prueba que generalice, y el corpus lo tiene que decir.
    const elDelPrompt = CASOS_NO_VOY_A_PODER.find((caso) => caso.texto.includes('me re colgué'));

    expect(elDelPrompt?.nota ?? '').toMatch(/est[aá] en el prompt/i);
  });

  it('ni un teléfono adentro: este archivo se commitea', () => {
    for (const caso of CASOS_NO_VOY_A_PODER) {
      expect(caso.texto, caso.id).not.toMatch(/\d{8,}/);
    }
  });
});
