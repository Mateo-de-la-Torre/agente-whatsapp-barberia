import { describe, expect, it } from 'vitest';
import {
  interpretarArgumentos,
  RUTA_DE_LA_LINEA_BASE,
  type OpcionesDelJuez,
} from '../../src/eval/juez.entrada';

/**
 * Los argumentos de `npm run juez` (R5, spec 007 DT-8).
 *
 * Mismo reparto que `export/entrada.ts` y `simulador/entrada.ts`: lo que se
 * puede probar vive acá y el `.cli.ts` es cableado.
 *
 * Lo que de verdad protege este archivo es **una sola cosa**: que el maniquí sea
 * el modo por omisión. Si `--claude` se prendiera solo, una corrida distraída
 * gastaría tokens sin que nadie lo haya pedido, y eso es justo lo que RNF-5
 * prohíbe. Todo lo demás son opciones; esta es la que cuesta plata.
 */

function opciones(argv: string[]): OpcionesDelJuez {
  const leido = interpretarArgumentos(argv);
  if (!leido.ok) throw new Error(`esperaba que entrara: ${leido.error}`);

  return leido.opciones;
}

function error(argv: string[]): string {
  const leido = interpretarArgumentos(argv);
  if (leido.ok) throw new Error('esperaba un error y entró');

  return leido.error;
}

describe('el maniquí es el modo por omisión (DT-8, RNF-5)', () => {
  it('sin argumentos no habla con Claude', () => {
    expect(opciones([]).claude).toBe(false);
  });

  it('ninguna otra opción prende Claude de rebote', () => {
    const todas = ['--linea-base', '--json', '--situacion', 'precio'];

    expect(opciones(todas).claude).toBe(false);
  });

  it('`--claude` lo prende, y es la única forma', () => {
    expect(opciones(['--claude']).claude).toBe(true);
  });
});

describe('sin argumentos, todo lo demás apagado', () => {
  it('no guarda, no compara, no filtra y no imprime JSON', () => {
    expect(opciones([])).toEqual({
      claude: false,
      json: false,
      situacion: null,
      caso: null,
      guardar: null,
      comparar: false,
    });
  });
});

describe('la línea base', () => {
  it('`--linea-base` guarda en la ruta por omisión', () => {
    expect(opciones(['--linea-base']).guardar).toBe(RUTA_DE_LA_LINEA_BASE);
  });

  it('`--guardar <ruta>` guarda donde se le diga', () => {
    expect(opciones(['--guardar', 'otra/ruta.json']).guardar).toBe('otra/ruta.json');
  });

  it('la ruta explícita le gana a la de omisión', () => {
    expect(opciones(['--linea-base', '--guardar', 'otra/ruta.json']).guardar).toBe(
      'otra/ruta.json',
    );
  });

  it('la ruta por omisión queda dentro de la spec, que es donde se revisa', () => {
    expect(RUTA_DE_LA_LINEA_BASE).toContain('007-tono');
  });

  it('`--comparar` no guarda nada', () => {
    expect(opciones(['--comparar'])).toMatchObject({ comparar: true, guardar: null });
  });

  it('escribir la línea base y leerla en la misma corrida no va', () => {
    expect(error(['--linea-base', '--comparar'])).toMatch(/juntas/);
  });
});

describe('los dos filtros', () => {
  it('`--situacion <id>` queda guardado tal cual', () => {
    expect(opciones(['--situacion', 'precio']).situacion).toBe('precio');
  });

  it('`--caso <id>` queda guardado tal cual', () => {
    expect(opciones(['--caso', 'atajo-molde']).caso).toBe('atajo-molde');
  });

  it('los dos juntos se permiten: el filtro se compone', () => {
    expect(opciones(['--situacion', 'precio', '--caso', 'precio-molde'])).toMatchObject({
      situacion: 'precio',
      caso: 'precio-molde',
    });
  });
});

describe('los argumentos mal escritos no se adivinan', () => {
  it('una opción que no existe se nombra en el error', () => {
    expect(error(['--linea-vase'])).toContain('--linea-vase');
  });

  it('y el error dice qué opciones hay', () => {
    expect(error(['--linea-vase'])).toContain('--claude');
  });

  it('a `--situacion` sin valor le falta el valor, y lo dice', () => {
    expect(error(['--situacion'])).toContain('--situacion');
  });

  it('la opción siguiente no se toma como valor de la anterior', () => {
    expect(error(['--caso', '--json'])).toContain('--caso');
  });

  it('nunca tira: un argumento mal escrito es un resultado, no una excepción', () => {
    expect(() => interpretarArgumentos(['--lo-que-sea'])).not.toThrow();
  });
});

describe('`--json`', () => {
  it('se prende solo', () => {
    expect(opciones(['--json']).json).toBe(true);
  });

  it('y convive con el resto', () => {
    expect(opciones(['--claude', '--json'])).toMatchObject({ claude: true, json: true });
  });
});
