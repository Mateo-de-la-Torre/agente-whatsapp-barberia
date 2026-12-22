import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BARBERIA_DEL_CORPUS,
  CANTIDAD_DE_SITUACIONES,
  moldeDeHoy,
  SERVICIOS_DEL_CORPUS,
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
  it('reproduce el texto que el cliente leyó, donde quedó guardado y el código no cambió', () => {
    const conTexto = SITUACIONES.filter(
      (s) => s.textoQueLeyo !== undefined && s.moldeMudado === undefined,
    );

    // Dos de las cinco. De las tres que quedan afuera, dos no tienen el texto
    // guardado y una se mudó: las tres cosas se declaran, cada una en su test.
    // Exigir las cinco obligaría a inventar dos, y exigir la mudada sería
    // exigir que el código siga produciendo lo que A2 vino a sacar.
    expect(conTexto).toHaveLength(2);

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

/**
 * La situación que se mudó porque el código cambió debajo (RF-5.1, A2 de la 002).
 *
 * **Por qué hace falta un test con el signo al revés.** La deuda quedó anotada en
 * R2 y en el `tasks.md` de la 007 así: *"se muda cuando entre RF-5 de la 002, y
 * el test de reproducción se pone rojo y avisa"*. **No se puso rojo.** El
 * fixture fija la `salida` a mano y `moldeDeHoy` compone sobre ella, así que
 * nunca llama al ejecutor: el 2026-12-18 A2 subió la validación de la grilla,
 * el mismo pedido pasó a devolver `SLOT_NO_VALIDO`, y acá no se enteró nadie.
 * El aviso llegó por afuera, del juez de A7, que puntuó este caso con un
 * *"el mensaje no dice que a esa hora la barbería no atiende"* por cuarta vez.
 *
 * Por eso la mudanza no borra el texto histórico ni afloja la reproducción: la
 * **invierte**. `textoQueLeyo` se queda como evidencia de lo que se arregló, y
 * lo que se exige es que el molde de hoy **ya no lo produzca**. Así el día que
 * alguien revierta el orden de A2 este test se pone rojo, que es lo que la
 * primera vez no pasó.
 */
describe('el molde que se mudó porque el código cambió (RF-5.1, A2)', () => {
  const mudadas = () => SITUACIONES.filter((s) => s.moldeMudado !== undefined);

  it('es una sola, y es la hora que no existe', () => {
    expect(mudadas().map((s) => s.id)).toEqual(['hora-que-no-existe']);
  });

  it('el texto histórico no se borró: es la evidencia de lo que se arregló', () => {
    expect(porId('hora-que-no-existe').textoQueLeyo).toBe(
      'Ya tenés turno para Corte de pelo el martes a las 18:00. ¿Lo querés cambiar por este?',
    );
  });

  it('y el molde de hoy ya no lo produce: si lo produjera, A2 se perdió', () => {
    for (const s of mudadas()) {
      expect(enUnaLinea(moldeDeHoy(s).texto), s.id).not.toBe(s.textoQueLeyo);
    }
  });

  it('cada mudanza declara de qué resultado salió y a cuál entró', () => {
    for (const s of mudadas()) {
      expect(s.moldeMudado, s.id).toMatch(/YA_TIENE_TURNO/);
      expect(s.moldeMudado, s.id).toMatch(/SLOT_NO_VALIDO/);
    }
  });

  it('contesta lo que el cliente preguntó: que esa hora no la tiene', () => {
    expect(moldeDeHoy(porId('hora-que-no-existe')).texto).toContain('Ese horario no lo tengo.');
  });

  it('y le ofrece los tres horarios que el recorrido midió a las 19:32:06', () => {
    // Los del `buscar_disponibilidad` con `hora_preferida: "20:00"` del Anexo 2,
    // que es la misma preferencia con que `elHorarioQueNoExiste` las pide.
    expect(moldeDeHoy(porId('hora-que-no-existe')).texto).toContain(
      'el viernes 17:20, 18:00 y 18:40',
    );
  });

  it('ya no habla del turno del martes, que es lo que el juez marcó cuatro veces', () => {
    expect(moldeDeHoy(porId('hora-que-no-existe')).texto).not.toMatch(/Ya tenés turno|cambiar/);
  });

  it('los hechos respaldan los horarios que el texto nombra (RF-4.2)', () => {
    const { hechos } = moldeDeHoy(porId('hora-que-no-existe'));

    expect(hechos?.horarios?.map((h) => h.hora)).toEqual(['17:20', '18:00', '18:40']);
  });

  it('sigue yendo al modelo: la mudanza no la sacó de la redacción', () => {
    // Si hubiera salido, R23 perdería una de las cuatro que mide y la vara del
    // lado del modelo se armaría sobre tres.
    expect(moldeDeHoy(porId('hora-que-no-existe')).redactable).toBe(true);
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

  it('pero sí lleva hechos, desde que R11 le dio la fila del servicio tocado', () => {
    // **El cambio de signo anunciado.** La versión de R2 de este test exigía
    // `hechos === undefined` y dejaba escrito que *"esto se invierte en R11, y
    // cuando se invierta este test tiene que cambiar de signo a propósito y no
    // por descuido"*. R11 le dio hechos al atajo en producción y R23 trajo esa
    // fila al corpus, que es lo que hace que el caso del Anexo 3 tenga de dónde
    // sacar el precio cuando lo redacte el modelo.
    const hechos = atajo().hechos;

    expect(hechos).toBeDefined();
    expect(hechos?.servicio).toEqual({
      nombre: 'Corte de pelo + barba',
      precio: 19000,
      precioEnPesos: '$19.000',
      duracionMin: 40,
      duracionTexto: '40 min',
    });
  });

  it('y el mensaje no afirma ninguna escritura: tocar una fila no agenda nada', () => {
    // Si entrara por el término 2 de la línea no se redactaría nunca y el
    // precio seguiría sin decirse, que es el agujero entero.
    expect(atajo().hechos?.escrituraConfirmada).toBe(false);
  });

  it('el molde seguía sin hechos hasta R11, y eso quedó medido acá', () => {
    // El registro de por qué este describe existe: el texto es el mismo de
    // noviembre y los hechos son nuevos. Lo único que falta es que alguien los
    // use para escribir la oración, que es R23 y lo mide el juez.
    expect(atajo().texto).toBe('Dale, Corte + barba. ¿Qué día y a qué hora te viene bien?');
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
/**
 * Qué situaciones puede redactar el modelo, y cuál no (R23).
 *
 * **Lo contesta la línea de R13 y no una lista escrita acá**: `moldeDeHoy`
 * llama a `esDeterminista`, así que el corpus mide exactamente lo que
 * producción redacta. El hallazgo que esto destapa es grande y está anotado en
 * la tarea: **el `saludo`, que es la tesis de la spec y el peor puntaje de la
 * línea base, cae del lado del código** —afirma una escritura que ya ocurrió,
 * el nombre quedó en Postgres— y por lo tanto RF-1 no lo puede mejorar.
 */
describe('qué se redacta del corpus (R23, RF-2.1)', () => {
  const LA_LINEA: Array<[string, boolean]> = [
    ['saludo', false],
    ['atajo', true],
    ['precio', true],
    ['hora-que-no-existe', true],
    // **Era `true` hasta A10**, y lo que lo movió son los botones de RF-1.2.1.
    // Este recorrido es de **media conversación** —el cliente ya había leído
    // el detalle de su turno a las 22:03:11—, así que el aviso sale con
    // botones y el término 1 de la línea se lo lleva al lado del código. No es
    // que el aviso haya dejado de redactarse: **abriendo** la conversación
    // sigue yendo al modelo, y ese es el caso común. Lo que esta fila dice es
    // que el instante medido cayó del otro lado.
    ['no-llega', false],
  ];

  it.each(LA_LINEA)('%s: redactable %s', (id, redactable) => {
    expect(moldeDeHoy(porId(id)).redactable).toBe(redactable);
  });

  it('tres de las cinco van al modelo', () => {
    const redactables = SITUACIONES.filter((s) => moldeDeHoy(s).redactable);

    expect(redactables).toHaveLength(3);
  });

  it('y la que se cayó fue por los botones, no por perder los hechos', () => {
    // El motivo importa tanto como el número: si `no-llega` hubiera salido de
    // la redacción por quedarse sin hechos (término 4) sería una pérdida; salió
    // por el término 1, que es una garantía. Los hechos siguen enteros, con la
    // penalidad adentro.
    const molde = moldeDeHoy(porId('no-llega'));

    expect(molde.interactivo).toBe(true);
    expect(molde.hechos?.penalidad).toBeDefined();
    expect(molde.hechos?.escrituraConfirmada).toBe(false);
  });

  it('el saludo no se redacta porque afirma una escritura, no por ser corto', () => {
    // El motivo importa: si fuera por el largo, R23 podría discutirlo. Es el
    // término 2 de la línea, que es una garantía y no una preferencia.
    expect(moldeDeHoy(porId('saludo')).hechos?.escrituraConfirmada).toBe(true);
  });

  it('todo lo redactable trae hechos: sin hechos no hay nada que redactar', () => {
    // El término 4 de la línea, visto desde el corpus (RF-4.5).
    for (const situacion of SITUACIONES) {
      const molde = moldeDeHoy(situacion);
      if (molde.redactable) expect(molde.hechos, situacion.id).toBeDefined();
    }
  });

  it('el resultado sale del código y no de una copia', () => {
    expect(moldeDeHoy(porId('hora-que-no-existe')).resultado).toBe('SLOT_NO_VALIDO');
    expect(moldeDeHoy(porId('no-llega')).resultado).toBe('AVISO_DE_CANCELACION');
  });
});

/**
 * La barbería del corpus (R23): con qué se arma el prompt cuando el juez le
 * pide un borrador al modelo.
 *
 * `npm run juez` **no toca Postgres** —está escrito en `AGENTS.md` y es lo que
 * lo vuelve corrible en cualquier máquina—, así que la barbería contra la que
 * se midieron las cinco situaciones entra como dato del corpus, igual que los
 * precios de los servicios. **No es configuración**: es el registro de lo que
 * había en la base el día del recorrido, y por eso vive al lado de las
 * situaciones y no en `src/config/`.
 */
describe('la barbería del corpus (R23)', () => {
  it('es la del piloto, en la zona en que se midieron las cinco', () => {
    expect(BARBERIA_DEL_CORPUS.zonaHoraria).toBe('America/Argentina/Cordoba');
    for (const situacion of SITUACIONES) {
      expect(situacion.contexto.zonaHoraria, situacion.id).toBe(BARBERIA_DEL_CORPUS.zonaHoraria);
    }
  });

  it('trae los dos servicios de los que hablan las cinco situaciones', () => {
    const nombres = SERVICIOS_DEL_CORPUS.map((servicio) => servicio.nombre);

    expect(nombres).toContain('Corte de pelo');
    expect(nombres).toContain('Corte de pelo + barba');
  });

  it('los servicios del prompt van sin precio ni duración (T51b)', () => {
    // La regla del prompt: el precio no se nombra ahí porque ahí invita a
    // inventarlo. Los hechos lo traen por el `tool_result`, que es verificable.
    for (const servicio of SERVICIOS_DEL_CORPUS) {
      expect(Object.keys(servicio).sort()).toEqual(['categoria', 'id', 'nombre']);
    }
  });

  it('la política es la del piloto: 4 horas, 50 % y 100 %', () => {
    expect(BARBERIA_DEL_CORPUS.horasCancelacionSinCargo).toBe(4);
    expect(BARBERIA_DEL_CORPUS.pctPenalidadCancelacion).toBe(50);
    expect(BARBERIA_DEL_CORPUS.pctPenalidadNoShow).toBe(100);
  });

  it('ni un teléfono adentro', () => {
    // El mismo candado que el resto del archivo: esto se commitea.
    expect(JSON.stringify(BARBERIA_DEL_CORPUS)).not.toMatch(/\d{10,}/);
  });
});
