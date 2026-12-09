import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CANTIDAD_DE_SITUACIONES,
  moldeDeHoy,
  SITUACIONES,
  type SituacionMedida,
} from '../../src/eval/situaciones';

/**
 * El corpus del juez (R2, spec 007 RF-6.4 y D13).
 *
 * Esto **no mide el tono**: medirlo cuesta plata y es R6. Lo que se prueba acá
 * es el corpus en sí, que es la única parte de R2 que puede estar roja o verde
 * por sí misma. Es la misma separación que `casos.ts` hizo entre T50 —el
 * conjunto— y T51 —medirlo—, y existe por el mismo motivo: el día que alguien
 * agregue o saque una situación, el piso se tiene que romper acá y no aparecer
 * como un puntaje raro cuando R6 esté gastando tokens.
 *
 * El test que de verdad protege algo es el de la reproducción: el fixture tiene
 * que producir, palabra por palabra, el texto que el cliente leyó en el
 * recorrido. Sin eso, un fixture aproximado mediría el tono de un mensaje que
 * nadie recibió.
 *
 * Los números van con el literal **y** con la constante, por el motivo que dejó
 * escrito `casos.test.ts`: comparar la constante contra sí misma pasa con
 * cualquier valor, incluido el 1.
 */

const fuente = readFileSync(join(process.cwd(), 'src', 'eval', 'situaciones.ts'), 'utf8');

/** Las que salen del recorrido del 2026-11-24, que R2 pide que citen su hora. */
const DEL_ANEXO_3: Record<string, string> = {
  saludo: '18:16:46',
  atajo: '18:23:52',
  precio: '18:25:11',
};

/**
 * La tabla del Anexo aplanó los saltos de línea, porque una tabla de markdown
 * no puede contener uno: `juntar` une con `\n` y el documento lo transcribió
 * con un espacio. La comparación normaliza **esa** diferencia y ninguna otra,
 * así que el texto se sigue fijando palabra por palabra, con su puntuación y
 * sus cifras.
 */
function enUnaLinea(texto: string): string {
  return texto.replace(/\n/g, ' ');
}

function porId(id: string): SituacionMedida {
  const situacion = SITUACIONES.find((s) => s.id === id);
  if (situacion === undefined) throw new Error(`no hay situación "${id}"`);

  return situacion;
}

describe('el piso del Hecho cuando', () => {
  it('son las cinco situaciones de D13', () => {
    expect(SITUACIONES).toHaveLength(5);
    expect(SITUACIONES).toHaveLength(CANTIDAD_DE_SITUACIONES);
  });

  it('están las cinco que D13 nombró, y ninguna más', () => {
    expect(SITUACIONES.map((s) => s.id).sort()).toEqual([
      'atajo',
      'hora-que-no-existe',
      'no-llega',
      'precio',
      'saludo',
    ]);
  });

  it('no entró la que D13 dejó afuera: se arrepiente después de cancelar', () => {
    // Sale de la D9 de la 002 y no de un recorrido medido. RF-6.4 pide lo
    // medido, así que entra el día que el piloto produzca uno. Se mira la
    // situación y el mensaje, y no el archivo entero: el comentario que explica
    // por qué está afuera también nombra el caso, y eso es documentación.
    for (const s of SITUACIONES) {
      expect(`${s.situacion} ${s.mensajeDelCliente}`, s.id).not.toMatch(/arrepi/i);
    }
  });
});

describe('cada situación', () => {
  it('tiene un id único', () => {
    expect(new Set(SITUACIONES.map((s) => s.id)).size).toBe(SITUACIONES.length);
  });

  it('dice qué hace el cliente, con qué mensaje y por qué está medida', () => {
    for (const s of SITUACIONES) {
      expect(s.situacion.trim(), s.id).not.toBe('');
      expect(s.mensajeDelCliente.trim(), s.id).not.toBe('');
      expect(s.porQueEstaMedida.trim(), s.id).not.toBe('');
    }
  });

  it('cita el recorrido del que sale, con fecha, hora y anexo', () => {
    for (const s of SITUACIONES) {
      expect(s.medidaEn.fecha, s.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(s.medidaEn.hora, s.id).toMatch(/^\d{2}:\d{2}:\d{2}$/);
      expect(s.medidaEn.anexo.trim(), s.id).not.toBe('');
    }
  });

  it('lleva el instante del recorrido en el contexto, y no uno cualquiera', () => {
    // `diaEnPalabras` y `sinRepetir` dependen de `ahora`: con un contexto
    // inventado el texto no reproduce, y el corpus mediría otra cosa.
    for (const s of SITUACIONES) {
      const delRecorrido = `${s.medidaEn.fecha}T${s.medidaEn.hora}-03:00`;

      expect(s.contexto.ahora.toISOString(), s.id).toBe(new Date(delRecorrido).toISOString());
      expect(s.contexto.zonaHoraria, s.id).toBe('America/Argentina/Cordoba');
    }
  });
});

describe('las tres del recorrido del 2026-11-24 (Anexo 3)', () => {
  it('son tres, y son las que D13 trajo de ahí', () => {
    const delAnexo3 = SITUACIONES.filter((s) => s.medidaEn.anexo.includes('3'));

    expect(delAnexo3.map((s) => s.id).sort()).toEqual(['atajo', 'precio', 'saludo']);
  });

  it.each(Object.entries(DEL_ANEXO_3))('%s cita su hora exacta: %s', (id, hora) => {
    const s = porId(id);

    expect(s.medidaEn.fecha).toBe('2026-11-24');
    expect(s.medidaEn.hora).toBe(hora);
  });
});

describe('el molde de hoy sale del código', () => {
  it('reproduce el texto que el cliente leyó, donde quedó guardado', () => {
    const conTexto = SITUACIONES.filter((s) => s.textoQueLeyo !== undefined);

    // Tres de las cinco. Las otras dos no tienen el texto guardado y eso se
    // declara abajo: exigir las cinco obligaría a inventar dos.
    expect(conTexto).toHaveLength(3);

    for (const s of conTexto) {
      expect(enUnaLinea(moldeDeHoy(s).texto), s.id).toBe(s.textoQueLeyo);
    }
  });

  it('las dos sin texto guardado lo declaran, y dicen por qué', () => {
    const sinTexto = SITUACIONES.filter((s) => s.textoQueLeyo === undefined);

    expect(sinTexto.map((s) => s.id).sort()).toEqual(['no-llega', 'saludo']);
    for (const s of sinTexto) {
      expect(s.porQueEstaMedida, s.id).toMatch(/Redis|no (quedó|está) guardado|rotaron?/i);
    }
  });

  it('no depende del reloj: dos llamadas dan lo mismo', () => {
    for (const s of SITUACIONES) {
      expect(moldeDeHoy(s), s.id).toEqual(moldeDeHoy(s));
    }
  });

  it('nunca sale vacío', () => {
    for (const s of SITUACIONES) {
      expect(moldeDeHoy(s).texto.trim(), s.id).not.toBe('');
    }
  });
});

describe('el agujero medido del atajo', () => {
  const atajo = () => moldeDeHoy(porId('atajo'));

  it('el molde del atajo no lleva el precio del servicio que el cliente tocó', () => {
    // Es la evidencia del Anexo 3: a las 18:23:52 el cliente tocó *Corte +
    // barba* ($19.000) viniendo de dos servicios de $17.000, y el molde
    // contestó sin el precio, que era el único dato que importaba.
    expect(atajo().texto).not.toContain('$19.000');
    expect(atajo().texto).not.toContain('$');
  });

  it('y no lleva hechos: el atajo no pasa por componer', () => {
    // `textoPedirCuando` devuelve una cadena pelada, sin `datos`. Esto se
    // invierte en R11, y cuando se invierta este test tiene que cambiar de
    // signo a propósito y no por descuido.
    expect(atajo().hechos).toBeUndefined();
  });

  it('no abre botones ni lista', () => {
    expect(atajo().interactivo).toBe(false);
  });
});

describe('la pregunta por el precio, que es el mismo dato por el otro camino', () => {
  const precio = () => moldeDeHoy(porId('precio'));

  it('el molde sí lleva el $19.000', () => {
    expect(precio().texto).toContain('$19.000');
  });

  it('y los hechos traen el servicio con su precio y su duración', () => {
    const servicios = precio().hechos?.servicios;

    expect(servicios).toHaveLength(1);
    expect(servicios?.[0]).toEqual({
      nombre: 'Corte de pelo + barba',
      precio: 19000,
      duracionMin: 40,
      // Los dos que R9 agregó: el valor renderizado al lado del número, que es
      // lo que vuelve verificable un "$19.000" del texto (DT-4).
      precioEnPesos: '$19.000',
      duracionTexto: '40 min',
    });
  });

  it('y el precio renderizado de los hechos es el mismo que el del texto', () => {
    // La situación medida del Anexo 3, que es donde R9 se nota: el molde dice
    // "$19.000" y los hechos ahora pueden mostrar de dónde salió. Antes de R9 el
    // guardia de R16 habría tenido que comparar "$19.000" contra 19000.
    const { texto, hechos } = precio();

    expect(texto).toContain(hechos?.servicios?.[0]?.precioEnPesos);
  });
});

describe('lo que no puede viajar en los hechos', () => {
  const hechos = () => SITUACIONES.map((s) => ({ id: s.id, datos: moldeDeHoy(s).hechos }));

  it('ni un id de la base', () => {
    for (const { id, datos } of hechos()) {
      expect(JSON.stringify(datos ?? {}), id).not.toMatch(/"id"/);
    }
  });

  it('ni un instante en UTC: las salidas ya traen fecha y hora locales', () => {
    for (const { id, datos } of hechos()) {
      expect(JSON.stringify(datos ?? {}), id).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    }
  });

  it('ni un teléfono: este archivo se commitea', () => {
    // El mismo cuidado que `casos.test.ts`. Se mira el archivo entero y no
    // solo los hechos, porque lo que se commitea es el archivo.
    expect(fuente).not.toMatch(/\+?54\s?9?\s?\d{6,}/);
    expect(fuente).not.toMatch(/\d{10,}/);
  });
});
