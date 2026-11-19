import { describe, expect, it } from 'vitest';
import { nombraUnServicio, type ServicioNombrable } from '../../src/domain/servicio-nombrado';

/**
 * El catálogo del piloto, con los tres campos que se miran. Está acá como dato
 * de prueba y no como constante del código: los nombres salen de `Servicio`
 * (RNF-3), y hay un test más abajo con otro catálogo justamente para que eso no
 * se pueda olvidar.
 */
const FUNES: ServicioNombrable[] = [
  { nombre: 'Corte de pelo', nombreCorto: 'Corte de pelo', categoria: 'Cortes de pelo' },
  { nombre: 'Corte de pelo a tijera', nombreCorto: 'Corte a tijera', categoria: 'Cortes de pelo' },
  { nombre: 'Corte de pelo + barba', nombreCorto: 'Corte + barba', categoria: 'Cortes de pelo' },
  {
    nombre: 'Perfilado y arreglo de barba',
    nombreCorto: 'Perfilado de barba',
    categoria: 'Emprolijamiento de barba',
  },
  {
    nombre: 'Afeitado de barba',
    nombreCorto: 'Afeitado de barba',
    categoria: 'Emprolijamiento de barba',
  },
  { nombre: 'Global', nombreCorto: 'Tintura global', categoria: 'Tintura' },
  { nombre: 'Mechas blancas/grises', nombreCorto: 'Mechas blancas/grises', categoria: 'Tintura' },
  { nombre: 'Mechas rubias', nombreCorto: 'Mechas rubias', categoria: 'Tintura' },
];

describe('nombraUnServicio: el cliente que no dijo qué quiere', () => {
  // Es el caso que manda la lista, y el que originó la tarea.
  it('un saludo pelado no nombra nada', () => {
    expect(nombraUnServicio('hola', FUNES)).toBe(false);
  });

  it('pedir un turno sin decir de qué tampoco', () => {
    expect(nombraUnServicio('necesito un turno', FUNES)).toBe(false);
  });

  it('ni pedirlo con día pero sin servicio', () => {
    expect(nombraUnServicio('hola, quiero un turno para el jueves a la tarde', FUNES)).toBe(false);
  });

  it('un texto vacío no nombra nada', () => {
    expect(nombraUnServicio('   ', FUNES)).toBe(false);
  });

  // Si la barbería no tiene nada cargado no hay con qué comparar. No es un caso
  // hipotético: `listar_servicios` tiene su propio `NEGOCIO_SIN_CONFIGURAR`.
  it('sin servicios cargados no nombra nada', () => {
    expect(nombraUnServicio('quiero un corte', [])).toBe(false);
  });
});

describe('nombraUnServicio: el cliente que sí lo dijo', () => {
  // La corrección del builder del 2026-11-19: a este la lista no le llega.
  it('"hola, quiero un corte" nombra el corte', () => {
    expect(nombraUnServicio('hola, quiero un corte', FUNES)).toBe(true);
  });

  it('decirlo con el nombre entero también', () => {
    expect(nombraUnServicio('quiero un corte de pelo a tijera', FUNES)).toBe(true);
  });

  // Alcanza con una palabra del nombre: "pelo" está en "Corte de pelo".
  it('"cortarme el pelo" nombra el corte por el pelo', () => {
    expect(nombraUnServicio('me quiero cortar el pelo', FUNES)).toBe(true);
  });

  // La categoría es una forma más de decir lo mismo, y es como habla el cliente
  // que quiere teñirse: no dice "Global", dice "tintura".
  it('la categoría cuenta como haberlo nombrado', () => {
    expect(nombraUnServicio('hacés tintura?', FUNES)).toBe(true);
  });

  it('y el nombre corto también', () => {
    expect(nombraUnServicio('quiero corte + barba', FUNES)).toBe(true);
  });

  // Mayúsculas y signos no cambian lo que el cliente dijo.
  it('las mayúsculas y la puntuación no tapan el nombre', () => {
    expect(nombraUnServicio('¡Hola! Quiero un CORTE.', FUNES)).toBe(true);
  });

  // El plural de la categoría contra el singular del nombre, o al revés: los
  // dos están en el catálogo, así que cualquiera de los dos pega.
  it('el plural de la categoría también', () => {
    expect(nombraUnServicio('hacen cortes?', FUNES)).toBe(true);
  });
});

describe('nombraUnServicio: dónde está el borde', () => {
  // La decisión escrita en el módulo: se comparan palabras enteras. "cortar" no
  // es "corte", así que este cliente **sí** recibe la lista. El error caro es el
  // otro —darlo por nombrado y dejarlo sin la lista—, así que el borde cae de
  // este lado. Si alguna vez se decide aflojarlo, es acá.
  it('"me quiero cortar", sin decir el pelo, no alcanza', () => {
    expect(nombraUnServicio('me quiero cortar', FUNES)).toBe(false);
  });

  // La otra cara de comparar palabras enteras, y la que lo justifica: por
  // pedazos, "barbaridad" contendría "barba".
  it('una palabra que contiene a otra no la nombra', () => {
    expect(nombraUnServicio('qué barbaridad lo que salió', FUNES)).toBe(false);
  });

  // Las palabras que no nombran nada no pueden disparar el reconocimiento. Sin
  // esto, cualquier mensaje con "de" o "a" pegaría con "Corte de pelo".
  it('"de" y "a" no nombran ningún servicio', () => {
    expect(nombraUnServicio('vengo de la casa de un amigo a verte', FUNES)).toBe(false);
  });
});

describe('nombraUnServicio: el catálogo es de cada barbería (RNF-3)', () => {
  const OTRA: ServicioNombrable[] = [
    { nombre: 'Corte para niños', nombreCorto: 'Corte niños', categoria: 'Para niños' },
    { nombre: 'Depilación con cera', nombreCorto: 'Depilación', categoria: 'Estética' },
  ];

  // El caso que justifica la lista de palabras sin significado: con una
  // categoría "Para niños", "para" aparece en el catálogo, y sin sacarla
  // cualquier "turno para mañana" quedaría como servicio nombrado.
  it('"para" no nombra nada aunque esté en el nombre de un servicio', () => {
    expect(nombraUnServicio('quiero un turno para mañana', OTRA)).toBe(false);
  });

  it('pero el servicio de esa barbería sí se reconoce', () => {
    expect(nombraUnServicio('es para los niños', OTRA)).toBe(true);
  });

  // Los acentos se sacan de los dos lados: en WhatsApp se escribe sin tildes.
  it('un nombre con tilde se reconoce escrito sin ella', () => {
    expect(nombraUnServicio('hacen depilacion?', OTRA)).toBe(true);
  });

  // La eñe no es una vocal acentuada y no se toca, como ya hace `normalizarFranja`.
  it('la eñe sobrevive y sigue siendo la misma palabra', () => {
    expect(nombraUnServicio('turno para niños', OTRA)).toBe(true);
  });

  // Ninguno de los nombres del piloto está escrito en el código: contra este
  // catálogo, las palabras que allá reconocen un servicio no reconocen nada.
  it('un catálogo ajeno no reconoce los servicios del piloto', () => {
    expect(nombraUnServicio('quiero mechas rubias y perfilado de barba', OTRA)).toBe(false);
  });
});
