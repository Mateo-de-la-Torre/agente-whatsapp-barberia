import { describe, expect, it } from 'vitest';
import {
  atrasoEnPalabras,
  componer,
  diaEnPalabras,
  PREFIJO_DE_LA_REPETICION,
  PREGUNTA_CUANDO,
  TEXTO_PEDIR_CUANDO,
  textoMensajeAtrasado,
  textoPedirCuando,
  type ContextoDelTexto,
  type SalidaDeUnEjecutor,
} from '../../src/messages/compose';
import type { BotonDeRespuesta, ListaInteractiva } from '../../src/messages/mensaje';
import type { ServicioDelCatalogo } from '../../src/agent/executors/listar-servicios';
import type { Penalidad, Politica } from '../../src/domain/policy';

/**
 * El compositor es una función pura: no toca Postgres, ni Redis, ni la red. Lo
 * que entra es la salida tipada de un ejecutor y lo que sale es lo que lee el
 * cliente, así que todo esto corre sin base.
 *
 * Los valores del piloto son dato de prueba y no la fuente: viven en `Barberia`
 * (RNF-3, principio 5). Varios tests pasan otra configuración a propósito para
 * verificar que ningún número esté fijo en el texto.
 */

const ZONA = 'America/Argentina/Cordoba';

/** Lunes 2026-10-26, 10:00 en Funes. La semana del piloto. */
const AHORA = new Date('2026-10-26T13:00:00.000Z');

const ULTIMO = 'la ultima vez me cobraron 20 lucas de mas';

const CONTEXTO: ContextoDelTexto = {
  ahora: AHORA,
  zonaHoraria: ZONA,
  ultimoMensajeDelCliente: ULTIMO,
  // Nada dicho antes, que es el caso de casi todos estos tests: con esto el
  // prefijo de la repetición no aparece donde no corresponde (T52m).
  ultimoQueLeyoElCliente: null,
  // La primera oferta de la sesión: es el caso que ve el cliente que recién
  // llega, y el que la mayoría de estos tests describe (T52b).
  yaHuboOferta: false,
};

const PILOTO: Politica = {
  horasCancelacionSinCargo: 4,
  pctPenalidadCancelacion: 50,
  pctPenalidadNoShow: 100,
};

const CORTE = { id: 'srv-corte', nombre: 'Corte de pelo', precio: 17000, duracionMin: 40 };

const DIRECCION = 'Guayacán 2271, Funes';

/** El martes 27 a las 14:00 de Funes, que es mañana respecto de `AHORA`. */
const MANANA = new Date('2026-10-27T17:00:00.000Z');

const PROPUESTA = {
  servicio: CORTE,
  inicio: MANANA,
  fecha: '2026-10-27',
  hora: '14:00',
  direccion: DIRECCION,
  politica: PILOTO,
  nombreTercero: null,
  expiraEn: new Date(AHORA.getTime() + 60 * 60 * 1000),
};

/** El que devuelve `confirmar_turno`: lleva la política, porque RF-3.3 va ahí. */
const TURNO_CONFIRMADO = {
  id: 'turno-1',
  inicio: MANANA,
  fecha: '2026-10-27',
  hora: '14:00',
  servicio: CORTE,
  direccion: DIRECCION,
  politica: PILOTO,
  nombreTercero: null,
};

/** El que devuelven `consultar_turno` y `cancelar_turno`: sin política. */
const TURNO_ACTIVO = {
  id: 'turno-1',
  inicio: MANANA,
  fecha: '2026-10-27',
  hora: '14:00',
  servicio: CORTE,
  direccion: DIRECCION,
  nombreTercero: null,
};

const HORARIOS = [
  { inicio: MANANA, fecha: '2026-10-27', hora: '14:00' },
  { inicio: new Date('2026-10-27T17:40:00.000Z'), fecha: '2026-10-27', hora: '14:40' },
];

const SIN_CARGO: Penalidad = {
  hayPenalidad: false,
  porcentaje: 0,
  monto: 0,
  horasDeAnticipacion: 28,
};

const CON_CARGO: Penalidad = {
  hayPenalidad: true,
  porcentaje: 50,
  monto: 8500,
  horasDeAnticipacion: 2,
};

/** El texto que le llega al cliente, sin el código de resultado. */
function texto(salida: SalidaDeUnEjecutor, contexto: ContextoDelTexto = CONTEXTO): string {
  return componer(salida, contexto).texto;
}

describe('diaEnPalabras: el día se nombra como lo diría una persona', () => {
  // RF-2.3 lo pide explícito para la oferta de horarios, y la decisión del
  // builder del 2026-10-29 lo extiende al resumen y a la confirmación: una
  // fecha en números no se lee, y si el modelo entendió otro día el cliente
  // tiene que poder verlo antes de confirmar.
  it('el mismo día es "hoy"', () => {
    expect(diaEnPalabras('2026-10-26', CONTEXTO)).toBe('hoy');
  });

  it('el día siguiente es "mañana"', () => {
    expect(diaEnPalabras('2026-10-27', CONTEXTO)).toBe('mañana');
  });

  it('dentro de la semana se nombra el día solo', () => {
    // Jueves 29: a tres días, no hace falta el número para ubicarlo.
    expect(diaEnPalabras('2026-10-29', CONTEXTO)).toBe('el jueves');
  });

  it('a más de una semana se agrega el número, porque "el jueves" sería ambiguo', () => {
    // Jueves 5 de noviembre: hay otro jueves antes, así que el día solo mentiría.
    expect(diaEnPalabras('2026-11-05', CONTEXTO)).toBe('el jueves 5');
  });

  it('una fecha ya pasada no se nombra en relativo', () => {
    // El turno que ya empezó (TURNO_YA_PASO) y la fecha pasada de la ventana:
    // decirle "hoy" o "el domingo" a algo que quedó atrás confunde.
    expect(diaEnPalabras('2026-10-25', CONTEXTO)).toBe('el domingo 25');
  });

  it('manda la zona de la barbería y no la del servidor', () => {
    // 2026-10-27T02:00Z es todavía el lunes 26 a las 23:00 en Funes, así que
    // para la barbería el martes 27 sigue siendo mañana. Contar en UTC diría
    // "hoy" y le daría al cliente un día equivocado.
    const deNoche: ContextoDelTexto = {
      ahora: new Date('2026-10-27T02:00:00.000Z'),
      zonaHoraria: ZONA,
      ultimoMensajeDelCliente: null,
      ultimoQueLeyoElCliente: null,
      yaHuboOferta: false,
    };

    expect(diaEnPalabras('2026-10-27', deNoche)).toBe('mañana');
  });
});

describe('la confirmación del turno (RF-3.1, RF-3.3, RF-1.2)', () => {
  const confirmado: SalidaDeUnEjecutor = {
    resultado: 'ok',
    turno: TURNO_CONFIRMADO,
    pedirNombre: false,
  };

  it('trae todo lo que RF-3.1 y RF-3.3 piden, en un solo mensaje', () => {
    const t = texto(confirmado);

    expect(t).toContain('Corte de pelo');
    expect(t).toContain('mañana');
    expect(t).toContain('14:00');
    expect(t).toContain('40 min');
    expect(t).toContain('$17.000');
    expect(t).toContain(DIRECCION);
  });

  it('la política sale de los parámetros y no está escrita en el texto', () => {
    // Una barbería con otros números tiene que producir otro mensaje: si el "4"
    // o el "50" estuvieran fijos, este test los delata (RNF-3).
    const t = texto({
      resultado: 'ok',
      pedirNombre: false,
      turno: {
        ...TURNO_CONFIRMADO,
        politica: {
          horasCancelacionSinCargo: 2,
          pctPenalidadCancelacion: 30,
          pctPenalidadNoShow: 0,
        },
      },
    });

    expect(t).toContain('2 horas');
    expect(t).toContain('30 %');
    // Sin penalidad por no presentarse, esa línea no aparece.
    expect(t).not.toMatch(/no venís/i);
  });

  it('al cliente nuevo le pide el nombre al final, con el turno ya agendado', () => {
    const t = texto({ resultado: 'ok', turno: TURNO_CONFIRMADO, pedirNombre: true });

    // RF-1.2: el pedido va al final y el turno ya quedó tomado. Que vaya último
    // es lo que evita que se lea como un requisito para agendar.
    expect(t).toMatch(/cómo te anoto/i);
    expect(t.trimEnd().endsWith('Te queda guardado para los próximos turnos.')).toBe(true);
  });

  it('al cliente que ya dio el nombre no se lo vuelve a pedir', () => {
    expect(texto(confirmado)).not.toMatch(/cómo te anoto/i);
  });

  it('cuando el turno es para otro, lo dice', () => {
    // RF-3.7: el turno es de quien escribe, y el nombre del tercero es para que
    // el barbero sepa quién se sienta en la silla.
    const t = texto({
      resultado: 'ok',
      pedirNombre: false,
      turno: { ...TURNO_CONFIRMADO, nombreTercero: 'Benja' },
    });

    expect(t).toContain('Benja');
  });
});

describe('el que vuelve a tocar "Confirmar" y ya tiene el turno', () => {
  /**
   * En WhatsApp el botón sigue ahí después de confirmar, y al confirmar la
   * propuesta se borra —si quedara, un "dale" posterior agendaría dos veces—.
   * Así que ese toque llegaba a `SIN_PROPUESTA` y leía *"¿Qué turno querés que
   * te confirme?"*, que para alguien que acaba de agendar es desconcertante y
   * encima lo invita a sacar otro (anotado en T45).
   */
  const yaEsta: SalidaDeUnEjecutor = { resultado: 'YA_CONFIRMADO', turno: TURNO_ACTIVO };

  it('le dice que ya lo tiene, con el servicio, el día y la hora', () => {
    const t = texto(yaEsta);

    expect(t).toContain('Corte de pelo');
    expect(t).toContain('mañana');
    expect(t).toContain('14:00');
  });

  it('no dice que ése es el turno que tiene, porque puede tener otros (A21)', () => {
    // **El artículo que mentía** (RF-7.3). Decía *"Ya tenés **el** turno
    // confirmado"*, que con dos en pie afirma de más: no es el turno que
    // tiene, es **ése**, el que acaba de confirmar. Es la única salida posible
    // acá, porque `YA_CONFIRMADO` no lleva la lista: nombra el que se
    // confirmó, así que lo que hay que arreglar es lo que insinúa del resto.
    const t = texto(yaEsta);

    expect(t).not.toContain('Ya tenés el turno');
    expect(t).toContain('Corte de pelo');
  });

  it('no le pregunta qué turno quiere ni le ofrece sacar uno', () => {
    // Es la diferencia entera con `SIN_PROPUESTA`: ahí ofrecerle sacar un
    // turno es la salida, y acá sería empujarlo a un segundo turno.
    const t = texto(yaEsta);

    expect(t).not.toMatch(/qué turno/i);
    expect(t).not.toMatch(/te paso los horarios/i);
  });

  it('el día va en palabras, no en números', () => {
    expect(texto(yaEsta)).not.toContain('2026-10-27');
  });

  it('sin propuesta y sin turno sigue diciendo lo de antes', () => {
    // El texto viejo no estaba mal: estaba mal el caso en el que salía. A
    // quien no tiene ningún turno, ofrecerle sacarlo es exactamente la salida.
    const t = texto({ resultado: 'SIN_PROPUESTA' });

    expect(t).toMatch(/qué turno/i);
  });
});

describe('el resumen de la propuesta (RF-3.1)', () => {
  const propuesta: SalidaDeUnEjecutor = { resultado: 'ok', propuesta: PROPUESTA };

  it('avisa que todavía no está reservado', () => {
    // El riesgo que esto evita es que el cliente lea el resumen, se olvide de
    // confirmar y se presente igual.
    expect(texto(propuesta)).toMatch(/no te lo reserv/i);
  });

  it('nombra el día en relativo, no en números', () => {
    const t = texto(propuesta);

    expect(t).toContain('mañana');
    expect(t).not.toContain('2026-10-27');
  });

  it('no pide el nombre: eso es de la confirmación', () => {
    // Pedirlo acá le agrega un paso al que escribe por primera vez, que al
    // principio son todos (decisión de T37, 2026-10-26).
    expect(texto(propuesta)).not.toMatch(/cómo te anot/i);
  });

  it('y le recuerda el turno que ya tiene, con día y hora (RF-7.2, A18)', () => {
    // **La otra mitad de RF-7.2.** Desde que tener un turno no frena, el que
    // pide un segundo lo recibe sin que nadie le diga que ahora tiene dos. Este
    // mensaje es el único del recorrido que puede avisárselo antes de que el
    // turno exista, y **tiene que decirlo el molde**: lleva los botones de
    // confirmar y cambiar, así que cae del lado determinista y la redacción no
    // lo toca.
    const t = texto({ resultado: 'ok', propuesta: PROPUESTA, turnos: [TURNO_ACTIVO] });

    expect(t).toContain('Ya tenés turno para Corte de pelo mañana a las 14:00.');
    // Y lo de siempre sigue estando: el resumen no se convirtió en otra cosa.
    expect(t).toMatch(/no te lo reserv/i);
  });

  it('con dos los nombra a los dos, en una sola línea', () => {
    const elLunes = { ...TURNO_ACTIVO, id: 'turno-2', fecha: '2026-11-02', hora: '10:00' };
    const t = texto({ resultado: 'ok', propuesta: PROPUESTA, turnos: [TURNO_ACTIVO, elLunes] });

    expect(t).toContain('Ya tenés turno para Corte de pelo mañana a las 14:00');
    expect(t).toContain('Corte de pelo el lunes 2 a las 10:00.');
  });

  it('y sin turnos no dice nada de eso: es el caso común', () => {
    expect(texto(propuesta)).not.toMatch(/ya tenés turno/i);
  });
});

describe('la derivación (RF-6.3, RF-6.4)', () => {
  const derivada: SalidaDeUnEjecutor = {
    resultado: 'DERIVADA',
    hasta: new Date('2026-10-27T01:00:00.000Z'), // lunes 22:00 en Funes
    motivo: 'insultó y pidió hablar con una persona',
    telefonoDelBarbero: '+5493411111111',
    nombreDelBarbero: 'Nico',
    cliente: { nombre: 'Carlos Pérez', telefono: '5493415551234' },
  };

  /** El mensaje que va al barbero, que es el otro texto de la derivación. */
  function aviso(salida: SalidaDeUnEjecutor = derivada, contexto = CONTEXTO) {
    const puesto = componer(salida, contexto).aviso;
    if (puesto === undefined) throw new Error('la derivación no dejó aviso al barbero');
    return puesto;
  }

  describe('lo que lee el cliente', () => {
    it('le dice a dónde escribir, aunque además vaya la tarjeta (RNF-5)', () => {
      // La tarjeta es un atajo y nunca la única vía (constitución): si el
      // número sale solo en la tarjeta, el que no la puede tocar queda sin
      // nada. Por eso sigue estando en el texto.
      expect(texto(derivada)).toContain('+5493411111111');
    });

    it('manda la tarjeta de contacto del barbero (RF-6.3)', () => {
      expect(componer(derivada, CONTEXTO).contacto).toEqual({
        nombre: 'Nico',
        telefono: '+5493411111111',
      });
    });

    it('no le repite el motivo al cliente', () => {
      // El motivo es para el barbero (RF-6.4) y puede traer el nombre de una
      // persona o lo que el cliente escribió de mal modo.
      expect(texto(derivada)).not.toContain('insultó');
    });

    it('no le devuelve sus propios datos ni el mensaje del barbero', () => {
      // Los dos textos se arman en la misma rama y se pueden cruzar: el del
      // cliente no lleva su teléfono, ni lo último que escribió, ni la
      // instrucción de agendar, que es para el barbero.
      const t = texto(derivada);

      expect(t).not.toContain('5493415551234');
      expect(t).not.toContain(ULTIMO);
      expect(t).not.toMatch(/agend/i);
    });
  });

  describe('lo que lee el barbero (RF-6.4)', () => {
    it('va a su teléfono, el mismo que se le dio al cliente', () => {
      // El destino sale de la fila de la barbería que leyó el ejecutor, no de
      // una segunda fuente: si discreparan, el cliente le escribiría a un
      // número y el aviso llegaría a otro.
      expect(aviso().telefono).toBe('+5493411111111');
    });

    it('lleva nombre, número y el último mensaje del cliente', () => {
      const { texto: t } = aviso().mensaje;

      expect(t).toContain('Carlos Pérez');
      expect(t).toContain('5493415551234');
      expect(t).toContain(ULTIMO);
    });

    it('lleva el motivo tal como lo escribió el modelo', () => {
      // Es lo único que le dice de qué se trata antes de abrir el chat, y T39
      // ya fijó que va con las palabras del cliente y sin agregados.
      expect(aviso().mensaje.texto).toContain('insultó y pidió hablar con una persona');
    });

    it('le avisa que el turno lo tiene que agendar él', () => {
      expect(aviso().mensaje.texto).toMatch(/agend/i);
    });

    it('le dice hasta cuándo la conversación es suya', () => {
      // El plazo sale de `hasta`, que el ejecutor calculó con las horas de la
      // barbería: acá no hay ningún 12 escrito.
      expect(aviso().mensaje.texto).toContain('22:00');
    });

    it('no manda tarjeta ni botones: es un aviso, no una conversación', () => {
      expect(aviso().mensaje.contacto).toBeUndefined();
      expect(aviso().mensaje.botones).toBeUndefined();
      expect(aviso().mensaje.lista).toBeUndefined();
    });

    it('sin nombre todavía, lo dice en vez de dejar el renglón vacío', () => {
      // Pasa siempre que el cliente no llegó a confirmar un turno: el nombre se
      // pide después (RF-1.2), así que el caso normal de una derivación
      // temprana es justo este.
      const sinNombre = { ...derivada, cliente: { nombre: null, telefono: '5493415551234' } };
      const t = aviso(sinNombre).mensaje.texto;

      expect(t).toMatch(/no sé su nombre|sin nombre|no me dijo/i);
      expect(t).toContain('5493415551234');
    });

    it('sin último mensaje legible, no inventa el renglón', () => {
      // El historial puede no tener nada que se pueda leer (`interpretar`
      // saltea las entradas ilegibles): el aviso sale igual, con lo que hay.
      const t = aviso(derivada, { ...CONTEXTO, ultimoMensajeDelCliente: null }).mensaje.texto;

      expect(t).not.toMatch(/escribió:\s*$/m);
      expect(t).toContain('Carlos Pérez');
      expect(t).toContain('insultó y pidió hablar con una persona');
    });

    it('tampoco lleva Markdown, que WhatsApp no entiende (RNF-4)', () => {
      const t = aviso().mensaje.texto;

      expect(t).not.toContain('**');
      expect(t).not.toContain('##');
    });
  });

  it('ninguna otra salida manda tarjeta ni aviso', () => {
    // La tarjeta y el aviso son de la derivación y de nada más: una tarjeta
    // colgada de un mensaje cualquiera le mandaría al cliente el teléfono
    // personal del barbero sin que nadie lo haya derivado.
    const mensaje = componer({ resultado: 'SIN_TURNO' }, CONTEXTO);

    expect(mensaje.contacto).toBeUndefined();
    expect(mensaje.aviso).toBeUndefined();
  });
});

describe('lo que respalda el texto ante el modelo (T52n)', () => {
  // El eslabón que une las dos mitades: la proyección tiene su propio archivo
  // de tests, pero nada probaba que `componer` la llamara. Es la lección de
  // T52j —un test del armado no cubre el cableado— puesta del lado del
  // compositor, que es el único punto donde pasan las ocho funciones.
  it('componer los llena, y dicen lo mismo que el texto', () => {
    const mensaje = componer(
      { resultado: 'TURNO_ACTIVO', turno: TURNO_ACTIVO, turnos: [TURNO_ACTIVO] },
      CONTEXTO,
    );

    expect(mensaje.datos?.turno?.fecha).toBe(TURNO_ACTIVO.fecha);
    expect(mensaje.datos?.turno?.hora).toBe(TURNO_ACTIVO.hora);
    expect(mensaje.texto).toContain(TURNO_ACTIVO.hora);
  });

  it('con dos turnos los hechos llevan los dos, y el molde también (A17 → A21)', () => {
    // **Cambio de expectativa a propósito** (D6). A17 dejó esto escrito así:
    // *"el molde sigue en singular a propósito, ponerlo en plural es A21"*, y
    // el `not.toContain('10:00')` era el precio asumido de que la segunda
    // vuelta al modelo se cayera. A21 lo paga: ahora los dos lados nombran los
    // dos turnos, cada uno a su manera —los hechos para que el modelo escriba,
    // el molde para cuando no puede—.
    const elLunes = { ...TURNO_ACTIVO, id: 'turno-2', fecha: '2026-11-02', hora: '10:00' };
    const mensaje = componer(
      { resultado: 'TURNO_ACTIVO', turno: TURNO_ACTIVO, turnos: [TURNO_ACTIVO, elLunes] },
      CONTEXTO,
    );

    expect(mensaje.datos?.turnos?.map((turno) => turno.hora)).toEqual(['14:00', '10:00']);
    expect(mensaje.texto).toContain('14:00');
    expect(mensaje.texto).toContain('10:00');
  });

  it('y no viajan cuando el texto no afirma ningún dato', () => {
    expect(componer({ resultado: 'SIN_TURNO' }, CONTEXTO).datos).toBeUndefined();
  });
});

/**
 * **El molde de `TURNO_ACTIVO`, en plural** (RF-7.3, A21).
 *
 * Es el texto que sale **cuando la segunda vuelta al modelo falla**, así que su
 * trabajo es decir la verdad sin ayuda. Hasta A21 nombraba uno solo: con dos
 * turnos, el cliente que preguntaba cuáles tenía leía uno y se iba creyendo que
 * tenía ese. El de A17 fue un precio asumido a sabiendas; éste es el pago.
 *
 * **El camino de siempre no se toca.** Con un turno el texto es exactamente el
 * de antes, letra por letra: el 99 % de las veces hay uno solo, y un molde que
 * cambia de forma para un caso raro empeora el común.
 */
describe('el molde dice cuántos turnos tiene (RF-7.3, A21)', () => {
  const EL_LUNES = {
    ...TURNO_ACTIVO,
    id: 'turno-2',
    fecha: '2026-11-02',
    hora: '10:00',
    servicio: { id: 'srv-barba', nombre: 'Barba', precio: 9000, duracionMin: 20 },
  };

  function consultando(turnos: unknown[]): string {
    return texto({
      resultado: 'TURNO_ACTIVO',
      turno: turnos[0],
      turnos,
    } as SalidaDeUnEjecutor);
  }

  it('con uno solo el texto es el de siempre, letra por letra', () => {
    // **La prueba de que el camino común no se movió.** No es una formalidad:
    // el molde plural es la tentación de reescribir el singular de paso.
    expect(consultando([TURNO_ACTIVO])).toBe(
      'Tenés Corte de pelo mañana a las 14:00.\n40 min, $17.000. Guayacán 2271, Funes.',
    );
  });

  it('con dos los nombra a los dos, con servicio, día y hora', () => {
    const t = consultando([TURNO_ACTIVO, EL_LUNES]);

    expect(t).toContain('Corte de pelo');
    expect(t).toContain('mañana');
    expect(t).toContain('14:00');
    expect(t).toContain('Barba');
    expect(t).toContain('el lunes');
    expect(t).toContain('10:00');
  });

  it('y dice cuántos son, que es lo que vuelve la lista contestable', () => {
    // Sin el número, dos renglones son dos renglones: el cliente no sabe si
    // está leyendo todos sus turnos o los que entraron en el mensaje.
    expect(consultando([TURNO_ACTIVO, EL_LUNES])).toContain('2 turnos');
  });

  it('con tres los nombra a los tres', () => {
    const elMartes = { ...EL_LUNES, id: 'turno-3', fecha: '2026-11-03', hora: '16:00' };
    const t = consultando([TURNO_ACTIVO, EL_LUNES, elMartes]);

    expect(t).toContain('3 turnos');
    expect(t).toContain('14:00');
    expect(t).toContain('10:00');
    expect(t).toContain('16:00');
  });

  it('no pierde la duración ni el precio de ninguno', () => {
    // **El respaldo no se puede dar el lujo de resumir.** Con un turno el
    // cliente lee cuánto dura y cuánto sale; si con dos eso desaparece, el
    // plural arregla una mentira creando una peor —que es justo lo que el
    // molde de la segunda vuelta no puede hacer—.
    const t = consultando([TURNO_ACTIVO, EL_LUNES]);

    expect(t).toContain('40 min, $17.000');
    expect(t).toContain('20 min, $9.000');
  });

  it('la dirección sale una sola vez: los turnos son de la misma barbería', () => {
    const t = consultando([TURNO_ACTIVO, EL_LUNES]);

    expect(t.split('Guayacán 2271, Funes')).toHaveLength(2);
  });

  it('el turno de un tercero se nombra en su renglón y no en el del otro', () => {
    // RF-3.7 con varios: con dos turnos y uno para otra persona, la línea
    // suelta de antes —"El turno es para Juan"— no decía cuál de los dos.
    const paraJuan = { ...EL_LUNES, nombreTercero: 'Juan' };
    const t = consultando([TURNO_ACTIVO, paraJuan]);

    const renglones = t.split('\n');
    const suyo = renglones.find((renglon) => renglon.includes('Corte de pelo'));
    const deJuan = renglones.find((renglon) => renglon.includes('Barba'));

    expect(deJuan).toContain('Juan');
    expect(suyo).not.toContain('Juan');
  });

  it('y con uno solo sigue siendo la línea de siempre', () => {
    const t = consultando([{ ...TURNO_ACTIVO, nombreTercero: 'Juan' }]);

    expect(t).toContain('El turno es para Juan.');
  });
});

/**
 * **El tope alcanzado** (RF-7, A22).
 *
 * Es un *"no"*, y los *"no"* de este sistema tienen una regla: ninguno se va
 * solo. Lo que tiene que decir son tres cosas —por qué no, cuáles tiene con día
 * y hora (RF-7.3), y qué puede hacer— y la tercera es la que lo convierte en
 * algo que el cliente puede resolver en un mensaje en vez de en una pared.
 */
describe('el tope de turnos alcanzado (RF-7, A22)', () => {
  const EL_LUNES = { ...TURNO_ACTIVO, id: 'turno-2', fecha: '2026-11-02', hora: '10:00' };
  const EL_MARTES = { ...TURNO_ACTIVO, id: 'turno-3', fecha: '2026-11-03', hora: '16:00' };

  function enElTope(turnos: unknown[], tope = turnos.length): string {
    return texto({ resultado: 'TOPE_DE_TURNOS', turnos, tope } as SalidaDeUnEjecutor);
  }

  it('dice cuántos puede tener, que es el porqué del no', () => {
    // El número sale de la base (RNF-3), así que el texto lo dice con lo que le
    // llega y no con un literal: con el tope en 2 tiene que decir 2.
    expect(enElTope([TURNO_ACTIVO, EL_LUNES])).toContain('2');
    expect(enElTope([TURNO_ACTIVO, EL_LUNES, EL_MARTES])).toContain('3');
  });

  it('los nombra a todos, con día y hora (RF-7.3)', () => {
    const t = enElTope([TURNO_ACTIVO, EL_LUNES, EL_MARTES]);

    expect(t).toContain('14:00');
    expect(t).toContain('10:00');
    expect(t).toContain('16:00');
  });

  it('y ofrece cancelar alguno, que es la salida', () => {
    // Sin esto el mensaje es una pared: el cliente sabe que no puede y no sabe
    // qué hacer. Es la misma regla que T46b dejó escrita para el horario que no
    // se puede —ningún "no" se va solo—.
    expect(enElTope([TURNO_ACTIVO, EL_LUNES, EL_MARTES]).toLowerCase()).toContain('cancel');
  });

  it('no dice que agendó nada, porque no agendó nada', () => {
    const t = enElTope([TURNO_ACTIVO, EL_LUNES, EL_MARTES]).toLowerCase();

    expect(t).not.toContain('listo');
    expect(t).not.toContain('confirmado');
  });
});

/**
 * **El horario que se pisa con el suyo** (RF-7, A23).
 *
 * La tercera duda abierta de RF-7 era un mensaje y nada más: que dos turnos no
 * se solapen ya lo garantiza el índice único de `BloqueOcupado`. Lo que el
 * cliente leía hasta acá era *"justo me lo ganaron"*, y para su propio turno eso
 * es falso dos veces —no se lo ganó nadie, y el que ocupa esa hora es él—, así
 * que lo dejaba sin lo único que necesita para resolverlo: cuál de sus turnos
 * está en el medio.
 */
describe('el horario que se pisa con su propio turno (RF-7, A23)', () => {
  function pisando(turno: unknown, horarios: unknown[] = HORARIOS): string {
    return texto({
      resultado: 'SE_PISA_CON_EL_SUYO',
      turno,
      servicio: CORTE,
      horarios,
    } as SalidaDeUnEjecutor);
  }

  it('nombra el turno que ya tiene, con día y hora (RF-7.3)', () => {
    expect(pisando(TURNO_ACTIVO)).toContain('Corte de pelo mañana a las 14:00');
  });

  it('no dice que se lo ganó otro, porque el que lo tiene es él', () => {
    // El texto genérico de ocupado, que es justo lo que esta tarea vino a sacar
    // de este camino.
    expect(pisando(TURNO_ACTIVO)).not.toMatch(/ganaron|agarró/i);
  });

  it('y ofrece lo que hay cerca: ningún "no" se va solo', () => {
    expect(pisando(TURNO_ACTIVO)).toContain('14:40');
  });

  it('no dice que agendó ni que canceló nada, porque no tocó nada', () => {
    const t = pisando(TURNO_ACTIVO).toLowerCase();

    expect(t).not.toContain('listo');
    expect(t).not.toContain('cancelé');
  });

  it('los hechos llevan ese turno, que es desde donde se redacta', () => {
    // Cae del lado del modelo —no hay botones ni escritura afirmada—, así que
    // el turno que no viaje en los hechos es uno que la redacción no puede
    // nombrar (RF-7.3).
    const mensaje = componer(
      {
        resultado: 'SE_PISA_CON_EL_SUYO',
        turno: TURNO_ACTIVO,
        servicio: CORTE,
        horarios: HORARIOS,
      } as SalidaDeUnEjecutor,
      CONTEXTO,
    );

    expect(mensaje.datos?.turno?.hora).toBe('14:00');
    expect(mensaje.datos?.escrituraConfirmada).toBe(false);
  });

  it('y sin nada cerca igual explica por qué, y deja la puerta abierta', () => {
    const t = pisando(TURNO_ACTIVO, []);

    expect(t).toContain('Corte de pelo mañana a las 14:00');
    expect(t).toMatch(/no me queda nada cerca/i);
  });
});

/**
 * La pregunta de cuál cancelar (RF-7.4, A20).
 *
 * Es el mensaje de un ejecutor que **no escribió nada** porque no podía saber
 * de cuál le hablaban. Lo que tiene que decir son dos cosas: cuáles son —con
 * día y hora, RF-7.3— y que falta elegir.
 */
describe('cuál de los turnos (RF-7.4, A20)', () => {
  const EL_LUNES = { ...TURNO_ACTIVO, id: 'turno-2', fecha: '2026-11-02', hora: '10:00' };

  function preguntando(turnos: unknown[]): string {
    return texto({ resultado: 'CUAL_TURNO', turnos } as SalidaDeUnEjecutor);
  }

  it('los nombra a los dos, con día y hora, y pregunta cuál', () => {
    const t = preguntando([TURNO_ACTIVO, EL_LUNES]);

    expect(t).toContain('Corte de pelo mañana a las 14:00');
    expect(t).toContain('Corte de pelo el lunes 2 a las 10:00');
    expect(t).toMatch(/cuál/i);
  });

  it('no dice que canceló nada, porque no canceló nada', () => {
    // El molde de un camino que **no escribe** no puede sonar a uno que sí: el
    // cliente que lee *"listo"* deja de mirar la agenda.
    const t = preguntando([TURNO_ACTIVO, EL_LUNES]);

    expect(t).not.toMatch(/cancelé|listo/i);
  });

  it('los hechos llevan los dos, que es desde donde se redacta', () => {
    // Cae del lado del modelo —no hay botones ni escritura afirmada—, así que
    // lo que el cliente lee se escribe desde los hechos. Un turno que no viaje
    // acá es uno que el modelo no puede nombrar (RF-7.3).
    const mensaje = componer(
      { resultado: 'CUAL_TURNO', turnos: [TURNO_ACTIVO, EL_LUNES] } as SalidaDeUnEjecutor,
      CONTEXTO,
    );

    expect(mensaje.datos?.turnos?.map((turno) => turno.hora)).toEqual(['14:00', '10:00']);
    // Y **no** lleva `turno`: no hay uno del que este mensaje hable, que es
    // justo lo que la pregunta dice.
    expect(mensaje.datos?.turno).toBeUndefined();
  });

  it('con tres los nombra a los tres', () => {
    const elMartes = { ...TURNO_ACTIVO, id: 'turno-3', fecha: '2026-11-03', hora: '16:00' };
    const t = preguntando([TURNO_ACTIVO, EL_LUNES, elMartes]);

    expect(t).toContain('14:00');
    expect(t).toContain('10:00');
    expect(t).toContain('16:00');
  });
});

describe('la cancelación que es media mudanza (T52f)', () => {
  /** El viernes 30 a las 12:00, que es lo que el cliente quiso mover. */
  const QUERIA = new Date('2026-10-30T15:00:00.000Z');

  const MUDANZA = {
    servicioId: CORTE.id,
    inicio: QUERIA,
    nombreTercero: null,
    turnoId: TURNO_ACTIVO.id,
    /** El que suelta: el turno que se está cancelando en este mismo mensaje. */
    inicioViejo: TURNO_ACTIVO.inicio,
    /**
     * En la primera mitad, y es lo que el compositor de verdad recibe (A24): el
     * estado le llega como estaba al arrancar el ciclo, y la mitad la cierra el
     * despachador recién con esta salida en la mano. Este texto no la mira —lo
     * que decide si ofrece es que la mudanza apunte a este turno y esté viva—,
     * así que ponerla en `true` taparía esa diferencia sin cambiar nada.
     */
    viejoCancelado: false,
    expiraEn: new Date(AHORA.getTime() + 60 * 60 * 1000),
  };

  function cancelandoCon(mudanza: typeof MUDANZA | null): string {
    return texto(
      { resultado: 'CANCELADO', turno: TURNO_ACTIVO, penalidad: SIN_CARGO },
      { ...CONTEXTO, mudanza },
    );
  }

  it('cierra el círculo: ofrece preparar el que el cliente quería', () => {
    // El 2026-11-14 acá se terminó todo: se canceló el turno del martes y el
    // del viernes nunca se preparó. El cliente quedó **sin ninguno**. Con la
    // mudanza anotada, el mensaje de la cancelación pregunta por el nuevo y
    // el *sí* lo prepara: nunca se queda con cero.
    const t = cancelandoCon(MUDANZA);

    expect(t).toContain('cancelé ese turno');
    expect(t).toMatch(/¿Te preparo el .*12:00\?/);
  });

  it('sin mudanza, el mensaje es el de siempre', () => {
    const t = cancelandoCon(null);

    expect(t).toContain('cancelé ese turno');
    expect(t).not.toMatch(/¿Te preparo/);
  });

  it('no cierra un círculo que no se abrió: otro turno no la dispara', () => {
    // La mudanza quedó anotada contra **el turno que la bloqueaba**. Si el
    // cliente cancela otro, ofrecerle preparar aquello sería ofrecerle un
    // turno que no pidió mover.
    const t = cancelandoCon({ ...MUDANZA, turnoId: 'otro-turno' });

    expect(t).not.toMatch(/¿Te preparo/);
  });

  it('una mudanza vencida tampoco', () => {
    // Mismo motivo que la propuesta: una intención vieja le ofrece un horario
    // que el cliente no tiene a la vista.
    const t = cancelandoCon({ ...MUDANZA, expiraEn: new Date(AHORA.getTime() - 1000) });

    expect(t).not.toMatch(/¿Te preparo/);
  });

  it('el cargo sigue estando cuando corresponde', () => {
    // Cerrar el círculo no puede tapar lo que el cliente va a pagar (RF-5.3).
    const t = texto(
      { resultado: 'CANCELADO', turno: TURNO_ACTIVO, penalidad: CON_CARGO },
      { ...CONTEXTO, mudanza: MUDANZA },
    );

    expect(t).toMatch(/cargo/i);
    expect(t).toMatch(/¿Te preparo/);
  });
});

describe('la cancelación (RF-5.1, RF-5.2, RF-5.3)', () => {
  it('el aviso dice el cargo antes de preguntar, y no canceló nada', () => {
    const t = texto({
      resultado: 'AVISO_DE_CANCELACION',
      turno: TURNO_ACTIVO,
      penalidad: CON_CARGO,
    });

    expect(t).toContain('$8.500');
    expect(t).toContain('50 %');
    // La pregunta va última: que no diga que sí sin haber leído cuánto sale.
    // **Cuál** es esa pregunta ya no se fija acá: desde A9 ofrece las dos salidas
    // de RF-1.2 y la fija su propio describe. Lo que este test cuida es el
    // orden, que es lo que RF-5.2 pide.
    expect(t.trimEnd().endsWith('?')).toBe(true);
    expect(t.lastIndexOf('¿')).toBeGreaterThan(t.indexOf('$8.500'));
  });

  it('sin cargo lo dice en vez de callarse', () => {
    const t = texto({
      resultado: 'AVISO_DE_CANCELACION',
      turno: TURNO_ACTIVO,
      penalidad: SIN_CARGO,
    });

    expect(t).toMatch(/sin cargo/i);
    expect(t).not.toContain('$');
  });

  it('cancelado con cargo deja el monto a la vista', () => {
    const t = texto({ resultado: 'CANCELADO', turno: TURNO_ACTIVO, penalidad: CON_CARGO });

    expect(t).toMatch(/cancel/i);
    expect(t).toContain('$8.500');
  });
});

/**
 * **Las dos salidas en un solo mensaje** (002, RF-1.2, A9).
 *
 * A8 arregló el mapeo: *"no voy a poder ir"* ya llega a `cancelar_turno` y no
 * a `consultar_turno`. Lo que quedaba es la respuesta. Hasta acá el aviso
 * terminaba en *"¿Te lo cancelo?"*, que es **una** salida: el cliente que
 * quería mover tenía que decirlo él, y eso le costaba el mensaje que la spec
 * vino a ahorrarle —el recorrido medido del anexo, `22:04:23` *"mejor un
 * cambio"*—.
 *
 * **Y el cargo alcanza a las dos, que es la parte que se puede mentir sin que
 * nadie se entere.** Mover no tiene función propia: es cancelar y volver a
 * reservar (001, RF-5.4), así que pasa por la misma `cancelarTurno` y paga la
 * misma penalidad. Ofrecer el cambio como si fuera gratis sería una política
 * inventada, y el guardia de fidelidad **no la agarraría**: no es una cifra,
 * es prosa. Por eso el molde lo dice y los hechos lo respaldan.
 */
describe('la cancelación no insinúa que era el único (RF-7.3, A21)', () => {
  // **El mismo artículo que en `YA_CONFIRMADO`, y el mismo arreglo de una
  // palabra.** *"Listo, cancelé **el** turno: el martes a las 14:00"* le dice a
  // alguien con dos en pie que canceló el que tenía. Y acá importa más que
  // en ningún otro molde, porque es el único mensaje que informa un borrado:
  // el que lo lee deja de mirar la agenda.
  //
  // `CANCELADO` tampoco lleva la lista —el turno que nombra ya no está entre
  // los activos—, así que la salida es la misma: nombrar **ése** y no afirmar
  // nada del resto. Y el día y la hora, que ya estaban, son los que lo
  // identifican (RF-7.3).
  const cancelado = {
    resultado: 'CANCELADO',
    turno: TURNO_ACTIVO,
    penalidad: SIN_CARGO,
  } as SalidaDeUnEjecutor;

  it('nombra ese turno, con su día y su hora, y no "el turno"', () => {
    const t = texto(cancelado);

    expect(t).toContain('cancelé ese turno');
    expect(t).not.toContain('cancelé el turno');
    expect(t).toContain('mañana a las 14:00');
  });

  it('y lo demás del mensaje no se movió', () => {
    // El cargo y el círculo de la mudanza son de otras tareas: esto cambia
    // una palabra del encabezado y nada más.
    expect(texto({ ...cancelado, penalidad: CON_CARGO } as SalidaDeUnEjecutor)).toContain('$8.500');
  });
});

describe('el aviso ofrece cancelar o mover (002, RF-1.2, A9)', () => {
  const CON = {
    resultado: 'AVISO_DE_CANCELACION',
    turno: TURNO_ACTIVO,
    penalidad: CON_CARGO,
  } as const;

  const SIN = {
    resultado: 'AVISO_DE_CANCELACION',
    turno: TURNO_ACTIVO,
    penalidad: SIN_CARGO,
  } as const;

  it('la pregunta del final ofrece las dos y no solo cancelar', () => {
    const t = texto(CON);

    expect(t.trimEnd().endsWith('¿Te lo cancelo o te busco otro horario?')).toBe(true);
  });

  it('se puede contestar escribiendo, que es el límite de la 001 (RNF-5)', () => {
    // No hay botones todavía —son A10— y cuando lleguen el texto tiene que
    // seguir ofreciendo lo mismo. Las dos salidas están nombradas en palabras
    // y ninguna depende de tocar nada.
    const mensaje = componer(CON, CONTEXTO);

    expect(mensaje.botones).toBeUndefined();
    expect(mensaje.texto).toMatch(/cancelo/i);
    expect(mensaje.texto).toMatch(/otro horario/i);
  });

  it('con cargo dice que cambiar de horario también lo paga', () => {
    const t = texto(CON);

    // El monto y el porcentaje salen una sola vez: el cargo es el mismo, no son
    // dos cargos.
    expect(t).toContain('Cancelarlo ahora tiene un cargo de $8.500, el 50 % del servicio.');
    expect(t).toMatch(/Cambiarlo de horario también/);
    expect(t.match(/\$8\.500/g)).toHaveLength(1);
  });

  it('y el porqué, que es lo único que lo vuelve creíble', () => {
    // Sin el motivo, *"cambiarlo también"* se lee como un recargo arbitrario.
    // Mover cancela este turno primero: eso es lo que lo explica.
    expect(texto(CON)).toMatch(/se libera igual/);
  });

  it('sin cargo las dos salidas siguen, y no aparece ningún monto', () => {
    const t = texto(SIN);

    expect(t).toMatch(/sin cargo/i);
    expect(t).not.toContain('$');
    expect(t.trimEnd().endsWith('¿Te lo cancelo o te busco otro horario?')).toBe(true);
  });

  it('el turno del que se habla sigue adelante del cargo', () => {
    // El orden no cambió: de qué turno se habla, cuánto sale, y recién ahí la
    // pregunta (001, RF-5.2).
    const t = texto(CON);

    expect(t.indexOf('Corte de pelo')).toBeLessThan(t.indexOf('$8.500'));
    expect(t.indexOf('$8.500')).toBeLessThan(t.indexOf('¿Te lo cancelo'));
  });

  it('el molde dice lo mismo que el modelo puede decir: los hechos lo respaldan', () => {
    // Es el *Hecho cuando* de A9. El molde es el respaldo y el modelo redacta
    // desde los hechos: si el molde ofreciera una salida que los hechos no
    // nombran, la redacción la perdería y el cliente leería una cosa u otra
    // según quién escribió el mensaje.
    for (const salida of [CON, SIN]) {
      const mensaje = componer(salida, CONTEXTO);

      expect(mensaje.datos?.sePuedeMover, salida.penalidad.hayPenalidad ? 'con' : 'sin').toBe(true);
      expect(mensaje.datos?.moverCuestaLoMismo).toBe(true);
    }
  });

  it('cancelado no ofrece mover: el turno ya no está', () => {
    const mensaje = componer(
      { resultado: 'CANCELADO', turno: TURNO_ACTIVO, penalidad: CON_CARGO },
      CONTEXTO,
    );

    expect(mensaje.datos?.sePuedeMover).toBeUndefined();
    expect(mensaje.texto).not.toMatch(/otro horario/i);
  });
});

/**
 * **Los botones del aviso** (002, RF-1.2.1, D8, A10).
 *
 * A9 puso las dos salidas en el texto; acá se les pone encima el atajo nativo.
 * Dos cosas gobiernan esta parte y las dos vienen de la 001, que no se tocan:
 *
 * 1. **El texto ofrece lo mismo que los botones** (RNF-5), así que el recorrido
 *    se completa escribiendo y el botón es un atajo. Por eso el texto no cambia
 *    cuando los botones salen: es el mismo que escribió A9.
 * 2. **Los botones nunca son el primer mensaje de la conversación** —principio 1
 *    de la constitución—, y acá eso **importa de verdad**: el caso común del
 *    aviso es el cliente que escribe *"no voy a poder ir"* después de dos días
 *    de silencio, y ahí es lo primero que lee. El mismo límite que la
 *    bienvenida de T52l respeta mandando la lista en el **segundo** mensaje.
 *
 * **El toque no cancela solo, y es a propósito.** No hay atajo para estos dos
 * ids: caen al modelo, que lee el título en el historial (T24). Es lo que deja
 * en pie la decisión del 2026-11-04 —en WhatsApp un botón no vence— sin
 * resignar RF-1.2.1. Lo fija `tests/conversation/shortcuts.test.ts`.
 */
describe('los botones del aviso (002, RF-1.2.1, D8, A10)', () => {
  const EL_AVISO = {
    resultado: 'AVISO_DE_CANCELACION',
    turno: TURNO_ACTIVO,
    penalidad: CON_CARGO,
  } as const;

  /**
   * La conversación ya venía: el cliente leyó algo nuestro antes.
   *
   * El texto es otro a propósito —si fuera el del aviso, `sinRepetir` le
   * pondría el prefijo adelante y estaríamos midiendo dos cosas a la vez—.
   */
  const EN_CURSO: ContextoDelTexto = {
    ...CONTEXTO,
    ultimoQueLeyoElCliente: 'Tenés Corte de pelo mañana a las 14:00.',
  };

  it('las dos salidas salen como botones cuando la conversación ya venía', () => {
    expect(componer(EL_AVISO, EN_CURSO).botones).toEqual([
      { id: 'cancelar', titulo: 'Sí, cancelalo' },
      { id: 'mover', titulo: 'Cambiar el horario' },
    ]);
  });

  it('pero no cuando el aviso es lo primero que el cliente lee', () => {
    // `ultimoQueLeyoElCliente === null` es "todavía no leyó nada nuestro", y el
    // historial que lo contesta es el de la sesión: es exactamente la condición
    // de RF-1.2.1.
    expect(componer(EL_AVISO, CONTEXTO).botones).toBeUndefined();
  });

  it('y el texto no cambia por eso: ofrece lo mismo con botones y sin ellos', () => {
    // Es la mitad de RNF-5 que se puede medir de un lado solo: si el texto
    // cambiara según si hay botones, el que escribe leería otra cosa que el que
    // toca.
    expect(componer(EL_AVISO, EN_CURSO).texto).toBe(componer(EL_AVISO, CONTEXTO).texto);
  });

  it('cada botón ofrece algo que el texto también ofrece (RNF-5)', () => {
    const mensaje = componer(EL_AVISO, EN_CURSO);

    expect(mensaje.texto).toMatch(/cancelo/i);
    expect(mensaje.texto).toMatch(/otro horario/i);
    expect(mensaje.botones).toHaveLength(2);
  });

  it('entran en los límites de WhatsApp: 3 botones y 20 caracteres de título', () => {
    // restricciones-whatsapp.md: 3 botones, título de 20.
    const botones = componer(EL_AVISO, EN_CURSO).botones ?? [];

    expect(botones.length).toBeLessThanOrEqual(3);
    for (const boton of botones) {
      expect(boton.titulo.length, `"${boton.titulo}"`).toBeLessThanOrEqual(20);
    }
  });

  it('y el cuerpo entra en los 1024 de un mensaje interactivo', () => {
    // El mismo tope que T42 mide sobre el catálogo: si se pasara, WhatsApp
    // rechaza el mensaje **entero** y no solo los botones.
    expect(componer(EL_AVISO, EN_CURSO).texto.length).toBeLessThanOrEqual(1024);
  });

  it('sin cargo lleva los mismos dos, que no dependen de la penalidad', () => {
    const sinCargo = componer(
      { resultado: 'AVISO_DE_CANCELACION', turno: TURNO_ACTIVO, penalidad: SIN_CARGO },
      EN_CURSO,
    );

    expect(sinCargo.botones).toEqual(componer(EL_AVISO, EN_CURSO).botones);
  });

  it('los ids no se pisan con los de la propuesta', () => {
    // `cambiar` ya existe y significa "ver otros horarios **de esta
    // propuesta**": reusarlo acá lo mandaría a una rama que pide una propuesta
    // que en el aviso no hay.
    const ids = (componer(EL_AVISO, EN_CURSO).botones ?? []).map((boton) => boton.id);

    expect(ids).not.toContain('confirmar');
    expect(ids).not.toContain('cambiar');
  });

  it('ningún otro mensaje ganó botones con esto', () => {
    // El único par que había es el de la propuesta, y sigue siendo el mismo
    // aunque la conversación venga de antes.
    for (const salida of [
      { resultado: 'CANCELADO', turno: TURNO_ACTIVO, penalidad: CON_CARGO },
      { resultado: 'TURNO_ACTIVO', turno: TURNO_ACTIVO, turnos: [TURNO_ACTIVO] },
      { resultado: 'SIN_TURNO' },
      { resultado: 'TURNO_YA_PASO' },
    ] satisfies SalidaDeUnEjecutor[]) {
      expect(componer(salida, EN_CURSO).botones, salida.resultado).toBeUndefined();
    }
  });
});

describe('cuando no hay alternativas cerca (T46b)', () => {
  /**
   * El texto prometía *"te paso con el barbero"* y **nadie derivaba**: lo
   * compone `buscar_disponibilidad` o `preparar_turno`, que no derivan. El
   * cliente leía que lo pasaban con el barbero y al mensaje siguiente le
   * contestaba el agente igual. Lo encontró la pasada adversaria de T46b, al
   * pedir un turno para una fecha lejana.
   */
  const sinNada: SalidaDeUnEjecutor = {
    resultado: 'SLOT_NO_VALIDO',
    porque: 'fuera_de_la_ventana',
    servicio: CORTE,
    horarios: [],
    alQueApuntaba: null,
  };

  it('no promete una derivación que no va a pasar', () => {
    const t = texto(sinNada);

    expect(t).not.toMatch(/te paso con el barbero|te atiende él/i);
  });

  it('le deja la salida abierta, que es lo único que le queda', () => {
    expect(texto(sinNada)).toMatch(/otro día|otro horario/i);
  });

  it('y sigue diciendo que no hay nada cerca', () => {
    // La parte que no cambia: no inventarle un horario que no existe.
    expect(texto(sinNada)).toMatch(/nada cerca/i);
  });
});

describe('los códigos que ofrecen alternativas', () => {
  it('cuando hay horarios, los muestra', () => {
    const t = texto({ resultado: 'SLOT_OCUPADO', servicio: CORTE, horarios: HORARIOS });

    expect(t).toContain('14:00');
    expect(t).toContain('14:40');
  });

  it('cuando no queda nada, no inventa ninguno', () => {
    // Principio 3: nunca inventar disponibilidad. Esa mitad no cambió.
    //
    // La que cambió es el final: este test pedía que el texto nombrara al
    // barbero, porque la idea era que ese caso derivara. **Nunca derivó:** lo
    // compone `buscar_disponibilidad` o `preparar_turno`, que no tienen
    // derivación, así que el mensaje prometía algo que no pasaba (T46b). Y con
    // la política de RF-6.1 tampoco correspondería.
    const t = texto({ resultado: 'SLOT_OCUPADO', servicio: CORTE, horarios: [] });

    expect(t).toMatch(/nada cerca/i);
    expect(t).not.toMatch(/14:00|14:40/);
  });
});

/**
 * RF-2.6: el horario que el cliente soltó, cuando vuelve a pedirlo (A13, D9).
 *
 * Los dos mensajes son el mismo par de siempre —la propuesta y el ocupado— y
 * lo único que cambia es la primera línea. Esa línea existe porque para el
 * cliente no es un horario cualquiera: es **el suyo**, el que acaba de soltar
 * creyendo que se mudaba. Sin ella lee el resumen de un turno nuevo y no sabe
 * si recuperó el que tenía.
 *
 * La marca la pone el ejecutor y no se infiere acá: el compositor no consulta
 * la base ni adivina nada (principio 3).
 */
describe('el horario que soltó, cuando lo pide de vuelta (RF-2.6, A13)', () => {
  it('si sigue libre lo dice, y sigue sin reservarlo', () => {
    // Las dos mitades del mensaje tienen que convivir: *"sigue libre"* no es
    // *"es tuyo"*. El aviso de RF-3.6 queda igual que siempre, porque esto es
    // una propuesta como cualquier otra.
    const t = texto({ resultado: 'ok', propuesta: PROPUESTA, vuelveAlViejo: true });

    expect(t).toMatch(/sigue libre/i);
    expect(t).toContain('14:00');
    expect(t).toContain('Todavía NO te lo reservé');
  });

  it('sin la marca, el resumen es el de siempre', () => {
    const t = texto({ resultado: 'ok', propuesta: PROPUESTA, vuelveAlViejo: false });

    expect(t).not.toMatch(/sigue libre/i);
  });

  it('si se lo llevaron, se lo dice con todas las letras', () => {
    // Lo contrario de darlo por recuperado: entre la cancelación y el
    // arrepentimiento ese horario volvió al mundo, y acá se cuenta qué pasó.
    const t = texto({
      resultado: 'SLOT_OCUPADO',
      servicio: CORTE,
      horarios: HORARIOS,
      vuelveAlViejo: true,
    });

    expect(t).toMatch(/lo soltamos/i);
    // Y no se queda en el "no": las alternativas salen igual.
    expect(t).toContain('14:40');
  });

  it('y el ocupado de siempre no cambió', () => {
    // El que pidió un horario cualquiera y se lo ganaron lee lo de siempre:
    // *"justo me lo ganaron"*. Contarle que *"lo soltamos"* sería contarle
    // una cancelación que no hubo.
    const t = texto({
      resultado: 'SLOT_OCUPADO',
      servicio: CORTE,
      horarios: HORARIOS,
      vuelveAlViejo: false,
    });

    expect(t).toMatch(/me lo ganaron/i);
    expect(t).not.toMatch(/lo soltamos/i);
  });
});

/**
 * RF-3.1: la hora que pidió, cuando está libre (A14).
 *
 * El mensaje medido el 2026-11-20 a las `22:05:52` contestó *"algo a las 4"*
 * con la grilla del día, y el cliente tuvo que volver a elegir la hora que
 * acababa de pedir. Lo que va es contestarle que sí.
 *
 * **La marca la pone el ejecutor y acá no se calcula nada** (principio 3): que
 * ese horario sea el que pidió depende del día, y el día pedido no viaja en la
 * salida. El compositor solo decide cómo se dice.
 */
describe('la hora pedida, cuando está libre (RF-3.1, A14)', () => {
  /** El primero de `HORARIOS`: mañana a las 14:00. */
  const LA_PEDIDA = { inicio: MANANA, fecha: '2026-10-27', hora: '14:00' };

  it('se la ofrece sola: el día, la hora y una pregunta', () => {
    const t = texto({
      resultado: 'ok',
      servicio: CORTE,
      horarios: [LA_PEDIDA],
      pedida: '14:00',
      pedidaLibre: LA_PEDIDA,
      sinNadaMasTarde: false,
      franjaVacia: null,
      diaSinLugar: null,
    });

    expect(t).toBe('Sí, tengo mañana a las 14:00. ¿Te lo tomo?');
  });

  it('la lista no va al lado: la propuesta no compite con su alternativa', () => {
    // El ejecutor no devuelve esta combinación —cuando la pedida está libre,
    // es lo único que ofrece—, pero el molde tiene que sostenerlo igual: es el
    // mismo criterio de T52d, donde pegarle los otros horarios a una propuesta
    // concreta devuelve el formulario que esto vino a sacar.
    const t = texto({
      resultado: 'ok',
      servicio: CORTE,
      horarios: HORARIOS,
      pedida: '14:00',
      pedidaLibre: LA_PEDIDA,
      sinNadaMasTarde: false,
      franjaVacia: null,
      diaSinLugar: null,
    });

    expect(t).not.toContain('14:40');
    expect(t).not.toMatch(/tengo:/);
  });

  it('sin la marca, la oferta es la de siempre', () => {
    const t = texto({
      resultado: 'ok',
      servicio: CORTE,
      horarios: HORARIOS,
      pedida: '14:00',
      pedidaLibre: null,
      sinNadaMasTarde: false,
      franjaVacia: null,
      diaSinLugar: null,
    });

    expect(t).toContain('Para Corte de pelo tengo:');
    expect(t).toContain('14:40');
  });

  it('le gana al aviso del borde del día', () => {
    // Los dos pueden ser ciertos a la vez —la hora que pidió es la última del
    // día—, y ahí decirle las dos cosas es un aviso de más sobre un mensaje
    // que ya contesta lo que preguntó. El ejecutor además no manda el borde en
    // ese caso; la precedencia vive acá igual, que es donde viven las otras.
    const t = texto({
      resultado: 'ok',
      servicio: CORTE,
      horarios: [LA_PEDIDA],
      pedida: '14:00',
      pedidaLibre: LA_PEDIDA,
      sinNadaMasTarde: true,
      franjaVacia: null,
      diaSinLugar: null,
    });

    expect(t).toBe('Sí, tengo mañana a las 14:00. ¿Te lo tomo?');
    expect(t).not.toMatch(/más tarde/);
  });
});

describe('la oferta de horarios (RF-2.3, RF-2.4)', () => {
  /** Escrita acá a propósito: si el texto del cierre cambia, este test avisa. */
  const SALIDA_ABIERTA_ESPERADA = 'Si te viene mejor otro día u otro horario, decime y me fijo.';

  /** Dos del martes 27 y dos del jueves 29: una tanda que cruza días. */
  const DOS_DIAS = [
    ...HORARIOS,
    { inicio: new Date('2026-10-29T12:20:00.000Z'), fecha: '2026-10-29', hora: '09:20' },
    { inicio: new Date('2026-10-29T17:00:00.000Z'), fecha: '2026-10-29', hora: '14:00' },
  ];

  /** Los cinco mensajes que ofrecen horarios. El `ok` es el camino feliz. */
  const LOS_CINCO: SalidaDeUnEjecutor[] = [
    {
      resultado: 'ok',
      servicio: CORTE,
      horarios: HORARIOS,
      pedida: null,
      sinNadaMasTarde: false,
      franjaVacia: null,
      diaSinLugar: null,
    },
    {
      resultado: 'DIA_SIN_ATENCION',
      servicio: CORTE,
      horarios: HORARIOS,
      vigente: [
        { dias: [2, 3], desde: '09:20', hasta: '19:20' },
        { dias: [6], desde: '09:20', hasta: '14:40' },
      ],
    },
    {
      resultado: 'SLOT_NO_VALIDO',
      servicio: CORTE,
      porque: 'fuera_de_la_grilla',
      horarios: HORARIOS,
      alQueApuntaba: null,
    },
    { resultado: 'SLOT_OCUPADO', servicio: CORTE, horarios: HORARIOS },
    { resultado: 'FECHA_FUERA_DE_VENTANA', cuando: 'muy_lejana', ultimaFecha: '2026-11-09' },
  ];

  it('el fallo de T39 no vuelve: el día se nombra y la fecha cruda no aparece', () => {
    // En la pasada adversaria de T39 este mensaje contestó "Ese día no atiendo.
    // Lo que tengo: 2026-10-27 09:20 · …" y dos mensajes después **el modelo se
    // corrigió solo**: "me equivoqué antes: los horarios que te pasé son del
    // martes 27, no del lunes". Si al modelo lo desorienta, al cliente también.
    const t = texto({
      resultado: 'DIA_SIN_ATENCION',
      servicio: CORTE,
      horarios: HORARIOS,
      vigente: [
        { dias: [2, 3], desde: '09:20', hasta: '19:20' },
        { dias: [6], desde: '09:20', hasta: '14:40' },
      ],
    });

    expect(t).toContain('mañana');
    expect(t).not.toContain('2026-');
  });

  it('ninguno nombra el precio, aunque desde R11 lo lleve en los hechos', () => {
    // La mitad que **no** cambió de la decisión que R11 dio vuelta:
    // `buscar_disponibilidad` pasó a entregar el precio del servicio porque los
    // hechos lo necesitan (RF-4.2), y la oferta sigue sin decirlo. Nombrarlo es
    // de `listar_servicios`.
    for (const salida of LOS_CINCO) {
      expect(texto(salida), `${salida.resultado} nombra el precio`).not.toContain('17.000');
      expect(texto(salida), `${salida.resultado} nombra el precio`).not.toContain('$');
    }
  });

  it('ningún mensaje que ofrece horarios muestra una fecha en números', () => {
    for (const salida of LOS_CINCO) {
      expect(texto(salida), `${salida.resultado} trae una fecha cruda`).not.toContain('2026-');
    }
  });

  it('nombra el día como corresponda: hoy, mañana o el día de la semana', () => {
    const hoy = [{ inicio: AHORA, fecha: '2026-10-26', hora: '18:00' }];
    const enTresDias = [
      { inicio: new Date('2026-10-29T12:20:00.000Z'), fecha: '2026-10-29', hora: '09:20' },
    ];

    expect(
      texto({
        resultado: 'ok',
        servicio: CORTE,
        horarios: hoy,
        pedida: null,
        sinNadaMasTarde: false,
        franjaVacia: null,
        diaSinLugar: null,
      }),
    ).toContain('hoy');
    expect(
      texto({
        resultado: 'ok',
        servicio: CORTE,
        horarios: HORARIOS,
        pedida: null,
        sinNadaMasTarde: false,
        franjaVacia: null,
        diaSinLugar: null,
      }),
    ).toContain('mañana');
    expect(
      texto({
        resultado: 'ok',
        servicio: CORTE,
        horarios: enTresDias,
        pedida: null,
        sinNadaMasTarde: false,
        franjaVacia: null,
        diaSinLugar: null,
      }),
    ).toContain('el jueves');
  });

  it('una tanda que cruza días va en un renglón por día, cada hora con el suyo', () => {
    const t = texto({
      resultado: 'ok',
      servicio: CORTE,
      horarios: DOS_DIAS,
      pedida: null,
      sinNadaMasTarde: false,
      franjaVacia: null,
      diaSinLugar: null,
    });
    const renglones = t.split('\n').filter((linea) => /\d\d:\d\d/.test(linea));

    expect(renglones).toHaveLength(2);
    // Cada renglón nombra su día y solo sus horas.
    const [primero, segundo] = renglones as [string, string];
    expect(primero).toContain('mañana');
    expect(primero).toContain('14:00');
    expect(primero).toContain('14:40');
    expect(primero).not.toContain('09:20');
    expect(segundo).toContain('el jueves');
    expect(segundo).toContain('09:20');
    expect(segundo).not.toContain('14:40');
  });

  it('las horas de un día se leen como las diría una persona, con "y" al final', () => {
    const t = texto({
      resultado: 'ok',
      servicio: CORTE,
      horarios: HORARIOS,
      pedida: null,
      sinNadaMasTarde: false,
      franjaVacia: null,
      diaSinLugar: null,
    });

    expect(t).toContain('14:00 y 14:40');
  });

  it('cierra dejando abierta la salida de otro día u otro horario', () => {
    // RF-2.4: el cliente nunca queda atrapado en la tanda que se le ofreció.
    for (const salida of LOS_CINCO) {
      expect(texto(salida), `${salida.resultado} no deja salida`).toMatch(/otro día|otro horario/i);
    }
  });

  it('la salida abierta va separada por un renglón en blanco, en todos', () => {
    // Este test existe porque el espaciado se arregló **leyendo** los seis
    // mensajes y no corriendo los tests: los que pasaban por `conLoQueHay`
    // dejaban el blanco y los otros no. Un test no ve cómo se lee un mensaje,
    // pero sí puede fijar lo que ya se vio.
    for (const salida of LOS_CINCO) {
      expect(texto(salida), `${salida.resultado} pega la salida a la oferta`).toContain(
        `\n\n${SALIDA_ABIERTA_ESPERADA}`,
      );
    }
  });

  it('cuando no queda nada SÍ se ofrece otro día (T46b)', () => {
    // Al revés de lo que pedía antes, y por un motivo: la premisa era "ya lo
    // mandamos con el barbero, no le pidamos que siga hablando". Pero no se lo
    // mandaba con nadie —el ejecutor no deriva—, así que el cliente quedaba
    // con un mensaje que no le ofrecía nada y con una derivación inventada.
    const t = texto({ resultado: 'SLOT_OCUPADO', servicio: CORTE, horarios: [] });

    expect(t).not.toMatch(/barbero/i);
    expect(t).toMatch(/me fijo/i);
  });

  it('la fecha fuera de ventana dice el último día en palabras', () => {
    // Decisión del builder del 2026-11-02: este mensaje empieza a salir de
    // verdad desde T46, cuando el límite deje de explicarlo el modelo.
    const t = texto({
      resultado: 'FECHA_FUERA_DE_VENTANA',
      cuando: 'muy_lejana',
      ultimaFecha: '2026-11-09',
    });

    expect(t).toContain('el lunes 9');
    expect(t).not.toContain('2026-11-09');
  });

  it('aguanta cinco horarios, aunque hoy el tope sea tres', () => {
    // El tope vive en MAX_HORARIOS_OFRECIDOS y queda en 3 por si vuelven los
    // botones, que aceptan 3 como máximo (decisión del builder, 2026-11-03).
    // El texto no tiene que cambiar el día que suba.
    const cinco = [
      ...HORARIOS,
      { inicio: new Date('2026-10-27T18:20:00.000Z'), fecha: '2026-10-27', hora: '15:20' },
      { inicio: new Date('2026-10-27T19:00:00.000Z'), fecha: '2026-10-27', hora: '16:00' },
      { inicio: new Date('2026-10-27T19:40:00.000Z'), fecha: '2026-10-27', hora: '16:40' },
    ];
    const t = texto({
      resultado: 'ok',
      servicio: CORTE,
      horarios: cinco,
      pedida: null,
      sinNadaMasTarde: false,
      franjaVacia: null,
      diaSinLugar: null,
    });

    for (const horario of cinco) {
      expect(t, `falta ${horario.hora}`).toContain(horario.hora);
    }
    expect(t).toContain('16:00 y 16:40');
  });
});

describe('el horario vigente del día cerrado (RF-2.10)', () => {
  /** El corte del piloto: martes a viernes hasta las 19:20, sábado hasta las 14:40. */
  const PILOTO_VIGENTE = [
    { dias: [2, 3, 4, 5], desde: '09:20' as const, hasta: '19:20' as const },
    { dias: [6], desde: '09:20' as const, hasta: '14:40' as const },
  ];

  function delDomingo(vigente = PILOTO_VIGENTE): string {
    return texto({
      resultado: 'DIA_SIN_ATENCION',
      servicio: CORTE,
      horarios: HORARIOS,
      vigente,
    });
  }

  it('nombra los días que sí atiende', () => {
    // La mitad de RF-2.10 que T43 dejó anotada y ninguna tarea gastó: el dato
    // llegaba en la salida y el texto solo decía "ese día no atiendo".
    const t = delDomingo();

    expect(t).toContain('martes');
    expect(t).toContain('viernes');
    expect(t).toContain('sábados');
  });

  it('la frase entera se lee como la diría el barbero', () => {
    // Fijada completa a propósito: los tests de arriba miran una palabra cada
    // uno y ninguno ve cómo queda la frase —el enumerado, el plural y el orden
    // de los tramos—, que es justo lo que el cliente lee.
    expect(delDomingo()).toContain(
      'Trabajo los martes, miércoles, jueves y viernes de 09:20 a 19:20 y ' +
        'los sábados de 09:20 a 14:40.',
    );
  });

  it('dice de qué hora a qué hora, que es lo que el requisito pide', () => {
    // "los sábados atiendo de 9 a 15" es el ejemplo del requisito. Las horas
    // son los extremos declarados de cada tramo.
    expect(delDomingo()).toContain('de 09:20 a 19:20');
    expect(delDomingo()).toContain('de 09:20 a 14:40');
  });

  it('no nombra un día que la barbería no abre', () => {
    // Principio 3 en el texto: lo que se dice sale de la grilla y nada más.
    const soloSabado = [{ dias: [6], desde: '09:20' as const, hasta: '14:40' as const }];
    const t = delDomingo(soloSabado);

    expect(t).toContain('sábados');
    for (const dia of ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'domingo']) {
      expect(t, `nombró el ${dia}, que está cerrado`).not.toContain(dia);
    }
  });

  it('sin renglones declarados no arma la frase a medias', () => {
    // No puede pasar —un servicio sin horarios es NEGOCIO_SIN_CONFIGURAR—, y si
    // pasara, media frase es peor que ninguna.
    const t = delDomingo([]);

    expect(t).not.toMatch(/trabajo\s*\.|de\s+a\s/i);
    expect(t).toContain('Ese día no atiendo');
  });

  it('sigue ofreciendo alternativas, que es la otra mitad del requisito', () => {
    // RF-2.10 pide las dos cosas a la vez: el horario vigente **y** algo
    // adentro de él. Decirle el horario y no ofrecerle nada lo deja sin salida.
    const t = delDomingo();

    expect(t).toContain('14:00');
    expect(t).toMatch(/otro día u otro horario/);
  });
});

describe('los botones que quedaron después de D18 (RF-3.1, RF-5.2)', () => {
  /** Los botones del mensaje, o `undefined` si ese mensaje no lleva. */
  function botones(salida: SalidaDeUnEjecutor): BotonDeRespuesta[] | undefined {
    return componer(salida, CONTEXTO).botones;
  }

  const LA_PROPUESTA = { resultado: 'ok', propuesta: PROPUESTA } as const;
  const EL_AVISO = {
    resultado: 'AVISO_DE_CANCELACION',
    turno: TURNO_ACTIVO,
    penalidad: CON_CARGO,
  } as const;

  it('la propuesta ofrece confirmar y cambiar', () => {
    expect(botones(LA_PROPUESTA)).toEqual([
      { id: 'confirmar', titulo: 'Confirmar' },
      { id: 'cambiar', titulo: 'Ver otros horarios' },
    ]);
  });

  it('el aviso de cancelación no ofrece botones', () => {
    // **Tenía el par sí/no desde T43 y se fue —decisión del builder,
    // 2026-11-04.** En WhatsApp un botón no vence: un "Sí, cancelar" de hace
    // tres días se sigue pudiendo tocar, y ese toque cancelaría el turno de
    // hoy —otro turno, con un cargo del que nunca se le avisó—. Con
    // `confirmar` el mismo toque viejo es inofensivo; cancelar no perdona
    // igual. La cancelación se confirma por texto, y el aviso pregunta
    // "¿Te lo cancelo…?", así que no falta nada (RF-5.2).
    //
    // **Sigue sin botones después de A9**, que le sumó la segunda salida: los
    // botones de las dos son A10, y llegan con el límite de que el aviso que
    // abre la conversación sale sin ellos (002, RF-1.2.1).
    expect(botones(EL_AVISO)).toBeUndefined();
    expect(componer(EL_AVISO, CONTEXTO).texto).toContain('¿Te lo cancelo');
  });

  it('ningún mensaje pasa los límites de WhatsApp', () => {
    // 3 botones y 20 caracteres de título: restricciones-whatsapp.md.
    for (const salida of [LA_PROPUESTA]) {
      const delMensaje = botones(salida) ?? [];
      expect(delMensaje.length, salida.resultado).toBeLessThanOrEqual(3);
      for (const boton of delMensaje) {
        expect(
          boton.titulo.length,
          `"${boton.titulo}" tiene ${boton.titulo.length}`,
        ).toBeLessThanOrEqual(20);
      }
    }
  });

  it('el texto sigue pidiendo lo mismo, para el que escribe en vez de tocar', () => {
    // RNF-5: el botón es un atajo y nunca la única vía.
    expect(texto(LA_PROPUESTA)).toMatch(/confirmame/i);
    // Desde A9 son **dos** las que pide por escrito, y las dos tienen que
    // seguir ahí cuando A10 les ponga botones encima (002, RF-1.2.1).
    expect(texto(EL_AVISO)).toContain('¿Te lo cancelo');
    expect(texto(EL_AVISO)).toMatch(/otro horario/i);
  });

  it('los mensajes que no piden una decisión no llevan botones', () => {
    expect(
      botones({
        resultado: 'ok',
        servicio: CORTE,
        horarios: HORARIOS,
        pedida: null,
        sinNadaMasTarde: false,
        franjaVacia: null,
        diaSinLugar: null,
      }),
    ).toBeUndefined();
    expect(
      botones({ resultado: 'CANCELADO', turno: TURNO_ACTIVO, penalidad: SIN_CARGO }),
    ).toBeUndefined();
    expect(botones({ resultado: 'SIN_TURNO' })).toBeUndefined();
  });
});

describe('el catálogo (RF-6.8, RF-6.9)', () => {
  const corte = {
    id: 'srv-corte',
    nombre: 'Corte de pelo',
    nombreCorto: 'Corte',
    categoria: 'Pelo',
    precio: 17000,
    duracionMin: 40,
  };

  const barba = {
    id: 'srv-barba',
    nombre: 'Barba',
    nombreCorto: 'Barba',
    categoria: 'Barba',
    precio: 9000,
    duracionMin: 40,
  };

  it('un solo servicio responde el precio y la duración, sin abrir la lista', () => {
    // RF-6.8: preguntó por uno concreto, así que no se le muestra el catálogo.
    const t = texto({ resultado: 'ok', servicios: [corte], ofrecerDia: true });

    expect(t).toContain('$17.000');
    expect(t).toContain('40');
    expect(t).not.toContain('Barba');
  });

  it('el precio puntual ofrece el día en el mismo mensaje (RF-6.8)', () => {
    // La mitad que faltaba: el que pregunta un precio casi siempre pregunta
    // para sacar turno, y el mensaje cerraba sin ofrecerle nada.
    const t = texto({ resultado: 'ok', servicios: [corte], ofrecerDia: true });

    expect(t).toContain(PREGUNTA_CUANDO);
  });

  it('no le vuelve a pedir que elija el servicio (RF-6.8)', () => {
    // "El servicio ya quedó determinado por la pregunta": ni la lista ni una
    // repregunta por el servicio.
    const mensaje = componer({ resultado: 'ok', servicios: [corte], ofrecerDia: true }, CONTEXTO);

    expect(mensaje.lista).toBeUndefined();
    expect(mensaje.texto).not.toContain('Cuál');
  });

  it('con la oferta ya hecha contesta el precio y no la repite (RF-6.10)', () => {
    // Lo decidió el ejecutor, que es el que vio el estado; acá solo se
    // escribe. No insistir no es dejar de contestar: el precio sigue saliendo.
    const t = texto({ resultado: 'ok', servicios: [corte], ofrecerDia: false });

    expect(t).toContain('$17.000');
    expect(t).not.toContain(PREGUNTA_CUANDO);
  });

  it('varios servicios se agrupan por categoría', () => {
    const t = texto({ resultado: 'ok', servicios: [corte, barba], ofrecerDia: false });

    expect(t).toContain('Pelo');
    expect(t).toContain('Barba');
    expect(t).toContain('$9.000');
  });

  it('el catálogo entero cierra preguntando cuál quiere (RF-6.9)', () => {
    // RF-6.9 pide "esperar a que elija uno", y un mensaje que termina en el
    // último precio no le dice que puede elegir. Es la misma regla que T43
    // puso en la oferta de horarios: ningún mensaje cierra sin salida.
    const t = texto({ resultado: 'ok', servicios: [corte, barba], ofrecerDia: false });

    expect(t.trimEnd().endsWith('?')).toBe(true);
  });
});

describe('la lista interactiva de servicios (RF-2.2)', () => {
  /**
   * Los ocho del piloto, con sus tres categorías, copiados de `prisma/seed.ts`.
   * Son dato de prueba y no la fuente —viven en `Servicio`— pero importa que
   * sean estos ocho y con estos valores: la forma de
   * la lista (tres secciones, 3+2+3) es la del negocio real, y el perfilado es
   * el único servicio cuyo `nombre` no entra en una fila y por eso tiene un
   * `nombreCorto` distinto.
   */
  const OCHO: ServicioDelCatalogo[] = [
    {
      id: 'srv-1',
      nombre: 'Corte de pelo',
      nombreCorto: 'Corte de pelo',
      categoria: 'Cortes de pelo',
      precio: 17000,
      duracionMin: 40,
    },
    {
      id: 'srv-2',
      nombre: 'Corte de pelo a tijera',
      nombreCorto: 'Corte a tijera',
      categoria: 'Cortes de pelo',
      precio: 17000,
      duracionMin: 40,
    },
    {
      id: 'srv-3',
      nombre: 'Corte de pelo + barba',
      nombreCorto: 'Corte + barba',
      categoria: 'Cortes de pelo',
      precio: 19000,
      duracionMin: 40,
    },
    {
      id: 'srv-4',
      nombre: 'Perfilado y arreglo de barba',
      nombreCorto: 'Perfilado de barba',
      categoria: 'Emprolijamiento de barba',
      precio: 11000,
      duracionMin: 30,
    },
    {
      id: 'srv-5',
      nombre: 'Afeitado de barba',
      nombreCorto: 'Afeitado de barba',
      categoria: 'Emprolijamiento de barba',
      precio: 8000,
      duracionMin: 10,
    },
    {
      id: 'srv-6',
      nombre: 'Global',
      nombreCorto: 'Tintura global',
      categoria: 'Tintura',
      precio: 75000,
      duracionMin: 75,
    },
    {
      id: 'srv-7',
      nombre: 'Mechas blancas/grises',
      nombreCorto: 'Mechas blancas/grises',
      categoria: 'Tintura',
      precio: 60000,
      duracionMin: 75,
    },
    {
      id: 'srv-8',
      nombre: 'Mechas rubias',
      nombreCorto: 'Mechas rubias',
      categoria: 'Tintura',
      precio: 60000,
      duracionMin: 75,
    },
  ];

  /** La lista que viaja con el mensaje, o `undefined` si ese mensaje no lleva. */
  function lista(salida: SalidaDeUnEjecutor): ListaInteractiva | undefined {
    return componer(salida, CONTEXTO).lista;
  }

  const DE_LOS_OCHO = { resultado: 'ok', servicios: OCHO, ofrecerDia: false } as const;

  it('son tres secciones, con las categorías como título y en el orden que vienen', () => {
    const l = lista(DE_LOS_OCHO);

    expect(l?.secciones.map((seccion) => seccion.titulo)).toEqual([
      'Cortes de pelo',
      'Emprolijamiento de barba',
      'Tintura',
    ]);
    expect(l?.secciones.map((seccion) => seccion.filas.length)).toEqual([3, 2, 3]);
  });

  it('el título de la fila es el nombre corto, que no siempre es el nombre', () => {
    // El motivo de que `nombreCorto` exista (D11): "Perfilado y arreglo de
    // barba" son 28 caracteres y una fila acepta 24. Si acá apareciera el
    // nombre largo, WhatsApp rechazaría el mensaje entero.
    const perfilado = lista(DE_LOS_OCHO)
      ?.secciones.flatMap((seccion) => seccion.filas)
      .find((fila) => fila.id.endsWith('srv-4'));

    expect(perfilado?.titulo).toBe('Perfilado de barba');
    expect(perfilado?.titulo).not.toBe('Perfilado y arreglo de barba');
  });

  it('el id de cada fila lleva el prefijo que resuelve el atajo', () => {
    // `srv:<id>` es lo que T45 resuelve sin pasar por Claude.
    const filas = lista(DE_LOS_OCHO)?.secciones.flatMap((seccion) => seccion.filas) ?? [];

    expect(filas).toHaveLength(8);
    expect(filas.map((fila) => fila.id)).toEqual(OCHO.map((servicio) => `srv:${servicio.id}`));
  });

  it('la descripción de la fila dice duración y precio, leídos del servicio', () => {
    const primera = lista(DE_LOS_OCHO)?.secciones[0]?.filas[0];

    expect(primera?.descripcion).toContain('40 min');
    expect(primera?.descripcion).toContain('$17.000');
  });

  it('el botón que la abre no es un mensaje: es una etiqueta corta', () => {
    expect(lista(DE_LOS_OCHO)?.boton).toBe('Ver servicios');
  });

  it('el cuerpo del mensaje sigue teniendo los ocho con su precio', () => {
    // Decisión del builder del 2026-11-03: los precios de una lista viven
    // detrás del botón, así que el que no toca nada no ve ninguno. El cuerpo
    // los lleva igual — la lista es un atajo y nunca la única vía (RNF-5).
    const t = texto(DE_LOS_OCHO);

    for (const servicio of OCHO) {
      expect(t, `falta ${servicio.nombre}`).toContain(servicio.nombre);
    }
    expect(t).toContain('$17.000');
    expect(t).toContain('$75.000');
  });

  it('un solo servicio no abre la lista', () => {
    // RF-6.8: preguntó por uno concreto, el servicio ya quedó elegido por la
    // propia pregunta y abrirle el catálogo sería hacerlo elegir de nuevo.
    expect(
      lista({ resultado: 'ok', servicios: OCHO.slice(0, 1), ofrecerDia: true }),
    ).toBeUndefined();
  });

  it('ningún otro mensaje lleva lista', () => {
    expect(lista({ resultado: 'SLOT_OCUPADO', servicio: CORTE, horarios: [] })).toBeUndefined();
    expect(lista({ resultado: 'NEGOCIO_SIN_CONFIGURAR' })).toBeUndefined();
  });
});

describe('RNF-4: el texto es para WhatsApp, que no entiende Markdown', () => {
  const todas: SalidaDeUnEjecutor[] = [
    { resultado: 'NEGOCIO_SIN_CONFIGURAR' },
    { resultado: 'SERVICIO_INEXISTENTE' },
    { resultado: 'NOMBRE_INVALIDO' },
    { resultado: 'ok', nombre: 'Mateo' },
    { resultado: 'ok', propuesta: PROPUESTA },
    { resultado: 'ok', turno: TURNO_CONFIRMADO, pedirNombre: true },
    { resultado: 'TURNO_ACTIVO', turno: TURNO_ACTIVO, turnos: [TURNO_ACTIVO] },
    { resultado: 'SIN_TURNO' },
    { resultado: 'TURNO_YA_PASO' },
    { resultado: 'SIN_PROPUESTA' },
    { resultado: 'YA_CONFIRMADO', turno: TURNO_ACTIVO },
    { resultado: 'AGENDA_LLENA', servicio: CORTE },
    {
      resultado: 'ok',
      servicio: CORTE,
      horarios: HORARIOS,
      pedida: null,
      sinNadaMasTarde: false,
      franjaVacia: null,
      diaSinLugar: null,
    },
    { resultado: 'AVISO_DE_CANCELACION', turno: TURNO_ACTIVO, penalidad: CON_CARGO },
    { resultado: 'CANCELADO', turno: TURNO_ACTIVO, penalidad: SIN_CARGO },
    {
      resultado: 'DERIVADA',
      hasta: AHORA,
      motivo: 'una queja',
      telefonoDelBarbero: '+5493411111111',
      nombreDelBarbero: 'Nico',
      cliente: { nombre: null, telefono: '5493415551234' },
    },
  ];

  it('ninguna salida trae asteriscos, almohadillas ni links entre corchetes', () => {
    for (const salida of todas) {
      const t = texto(salida);

      // Un `**texto**` le llega al cliente con los cuatro asteriscos a la vista,
      // y lo mismo pasa con `##` y con los links entre corchetes.
      expect(t, salida.resultado).not.toContain('**');
      expect(t, salida.resultado).not.toContain('##');
      expect(t, salida.resultado).not.toMatch(/\[.+\]\(.+\)/);
      expect(t.trim().length, salida.resultado).toBeGreaterThan(0);
    }
  });

  it('el código de resultado viaja intacto, porque es lo que se registra', () => {
    // `EventoAgente.resultado` es lo que después se lee para saber qué pasó
    // (RNF-6): el compositor cambia el texto, nunca el código.
    for (const salida of todas) {
      expect(componer(salida, CONTEXTO).resultado).toBe(salida.resultado);
    }
  });
});

describe('el cierre que no se repite (RNF-4, T52b)', () => {
  /**
   * Cuatro mensajes seguidos cerrando con la misma frase es lo que hizo que la
   * primera conversación real sonara a máquina (T52, 2026-11-12). La frase
   * entera se dice **una vez**: es la que le enseña que puede pedir otra cosa
   * (RF-2.4). De ahí en más, el mensaje cierra corto y sin repetirla.
   *
   * La señal no es nueva: `Conversacion.horariosOfrecidos` ya dice si en esta
   * sesión hubo una oferta, y `RESETEO` la borra cuando arranca otra.
   */
  const OFERTA: SalidaDeUnEjecutor = {
    resultado: 'ok',
    servicio: CORTE,
    horarios: [
      { inicio: MANANA, fecha: '2026-10-27', hora: '14:00' },
      { inicio: new Date('2026-10-27T18:00:00.000Z'), fecha: '2026-10-27', hora: '15:00' },
    ],
    pedida: null,
    sinNadaMasTarde: false,
    franjaVacia: null,
    diaSinLugar: null,
  };

  function ofertaCon(yaHuboOferta: boolean, salida: SalidaDeUnEjecutor = OFERTA): string {
    return componer(salida, { ...CONTEXTO, yaHuboOferta }).texto;
  }

  it('la primera oferta de la sesión lleva la frase entera', () => {
    expect(ofertaCon(false)).toContain(
      'Si te viene mejor otro día u otro horario, decime y me fijo.',
    );
  });

  it('la segunda no la repite', () => {
    expect(ofertaCon(true)).not.toContain('Si te viene mejor otro día');
  });

  it('pero no termina en una lista pelada: cierra con una pregunta', () => {
    const texto = ofertaCon(true);

    expect(texto.trimEnd().endsWith('?')).toBe(true);
    expect(texto).toMatch(/\?$/);
  });

  it('los dos cierres son distintos', () => {
    expect(ofertaCon(false)).not.toBe(ofertaCon(true));
  });

  it('el día cerrado también deja de repetir la frase', () => {
    // RF-2.10 pasa por el mismo ayudante que la oferta feliz, así que lo que se
    // arregla en uno tiene que verse en los seis.
    const delDomingo: SalidaDeUnEjecutor = {
      resultado: 'DIA_SIN_ATENCION',
      servicio: CORTE,
      horarios: OFERTA.resultado === 'ok' ? OFERTA.horarios : [],
      vigente: [{ dias: [2, 3], desde: '09:20', hasta: '19:20' }],
    };

    expect(ofertaCon(false, delDomingo)).toContain('Si te viene mejor otro día');
    expect(ofertaCon(true, delDomingo)).not.toContain('Si te viene mejor otro día');
  });
});

describe('el borde del día en el texto (T52b)', () => {
  /**
   * *"algo mas tarde?"* se contestó con otra tanda de horarios y el cliente
   * tuvo que insistir para enterarse de que el sábado cerraba a las 14:40. El
   * dato sale del ejecutor; acá se verifica que el mensaje **lo diga primero**
   * y recién después ofrezca.
   */
  const SABADO_14_40 = new Date('2026-10-31T17:40:00.000Z');

  const ELULTIMO: SalidaDeUnEjecutor = {
    resultado: 'ok',
    servicio: CORTE,
    horarios: [
      { inicio: new Date('2026-10-31T16:20:00.000Z'), fecha: '2026-10-31', hora: '13:20' },
      { inicio: SABADO_14_40, fecha: '2026-10-31', hora: '14:40' },
    ],
    pedida: null,
    sinNadaMasTarde: true,
    franjaVacia: null,
    diaSinLugar: null,
  };

  it('dice que no hay nada más tarde, y cuál es el último', () => {
    // La hora va **en la frase** y no solo en la lista de abajo: pedir que el
    // mensaje "contenga 14:40" lo cumple la oferta sola, y entonces el aviso
    // podría quedarse sin el dato que lo hace útil. Lo encontró un mutante.
    const [primera] = componer(ELULTIMO, { ...CONTEXTO, yaHuboOferta: true }).texto.split('\n');

    expect(primera).toMatch(/no tengo nada más tarde/i);
    expect(primera).toContain('14:40');
  });

  it('el encabezado dice de qué habla y no se lee como "esto es todo" (T52d)', () => {
    // Hallazgo (2) de la segunda conversación real: el encabezado cerraba con
    // *"Lo que me queda:"*, y un cliente lee ahí *"esto es todo lo que tengo"*.
    // El mensaje siguiente lo desmintió solo: a *"a la mañana nada?"*
    // aparecieron las 09:20, 10:00 y 10:40. Lo que queda **más tarde** no es
    // todo lo que queda.
    const texto = componer(ELULTIMO, { ...CONTEXTO, yaHuboOferta: true }).texto;

    expect(texto).toContain('Lo más tarde que me queda:');
    expect(texto).not.toContain('. Lo que me queda:');
  });

  it('lo dice antes de ofrecer, no después', () => {
    const texto = componer(ELULTIMO, { ...CONTEXTO, yaHuboOferta: true }).texto;

    expect(texto.indexOf('más tarde')).toBeLessThan(texto.indexOf('13:20'));
  });

  it('nombra el día del que habla', () => {
    const texto = componer(ELULTIMO, { ...CONTEXTO, yaHuboOferta: true }).texto;

    expect(texto).toMatch(/sábado/);
  });

  it('con el borde vuelve a invitarlo a otro día', () => {
    // Es justo el momento en que "otro día" es lo único que le queda por
    // pedir, así que el cierre corto no alcanza: la invitación tiene que
    // estar.
    expect(componer(ELULTIMO, { ...CONTEXTO, yaHuboOferta: true }).texto).toMatch(/otro día/);
  });

  it('pero no con la misma frase que el mensaje anterior', () => {
    // La relectura de la conversación del 2026-11-12 mostró la frase entera
    // **dos mensajes seguidos**, palabra por palabra: la oferta y, atrás, el
    // borde. Eso es exactamente lo que esta tarea vino a sacar, así que acá la
    // invitación se dice de nuevo y distinto.
    expect(componer(ELULTIMO, { ...CONTEXTO, yaHuboOferta: true }).texto).not.toContain(
      'Si te viene mejor otro día u otro horario, decime y me fijo.',
    );
  });

  it('si el borde cae en la primera oferta, la frase entera igual va', () => {
    // Nada que repetir todavía: si la primera cosa que le llega es que el día
    // se terminó, la frase que le enseña que puede pedir otra cosa (RF-2.4) no
    // se dijo nunca, y esa sí va completa.
    expect(componer(ELULTIMO, { ...CONTEXTO, yaHuboOferta: false }).texto).toContain(
      'Si te viene mejor otro día u otro horario, decime y me fijo.',
    );
  });

  it('los tres cierres son distintos entre sí', () => {
    const borde = componer(ELULTIMO, { ...CONTEXTO, yaHuboOferta: true }).texto;
    const primera = componer(
      { ...ELULTIMO, sinNadaMasTarde: false, franjaVacia: null },
      { ...CONTEXTO, yaHuboOferta: false },
    ).texto;
    const segunda = componer(
      { ...ELULTIMO, sinNadaMasTarde: false, franjaVacia: null },
      { ...CONTEXTO, yaHuboOferta: true },
    ).texto;

    expect(new Set([borde, primera, segunda]).size).toBe(3);
  });

  it('sin el borde, el mensaje no lo menciona', () => {
    const sinBorde = { ...ELULTIMO, sinNadaMasTarde: false, franjaVacia: null };

    expect(componer(sinBorde, { ...CONTEXTO, yaHuboOferta: false }).texto).not.toMatch(
      /más tarde/i,
    );
  });
});

describe('la franja que quedó vacía (T52g)', () => {
  const DE_LA_TARDE = [
    { inicio: new Date('2026-10-27T18:20:00.000Z'), fecha: '2026-10-27', hora: '15:20' },
    { inicio: new Date('2026-10-27T19:00:00.000Z'), fecha: '2026-10-27', hora: '16:00' },
  ];
  const DE_LA_MANANA = [
    { inicio: new Date('2026-10-27T13:00:00.000Z'), fecha: '2026-10-27', hora: '10:00' },
    { inicio: new Date('2026-10-27T14:20:00.000Z'), fecha: '2026-10-27', hora: '11:20' },
  ];

  function conFranjaVacia(
    franja: 'mañana' | 'tarde',
    horarios = DE_LA_TARDE,
    sinNadaMasTarde = false,
    fecha: string | null = '2026-10-27',
  ): string {
    return texto({
      resultado: 'ok',
      servicio: CORTE,
      horarios,
      pedida: null,
      sinNadaMasTarde,
      franjaVacia: { franja, fecha },
      diaSinLugar: null,
    });
  }

  it('avisa que esa franja no tiene nada **antes** de la lista', () => {
    // El caso del 2026-11-17: pidió la mañana y recibió tres horarios de la
    // tarde sin una palabra. El orden es el de T43b con el día cerrado: el
    // aviso primero, los horarios después. Al revés el cliente lee la lista
    // creyendo que es lo que pidió.
    const t = conFranjaVacia('mañana');

    expect(t).toMatch(/a la mañana no me queda nada/i);
    expect(t.indexOf('mañana no me queda nada')).toBeLessThan(t.indexOf('15:20'));
  });

  it('con la mañana vacía, lo que hay es más tarde', () => {
    expect(conFranjaVacia('mañana')).toMatch(/lo más temprano que tengo es a las 15:20/i);
  });

  it('con la tarde vacía, lo que hay es más temprano', () => {
    // La frase se da vuelta: decirle “lo más temprano” a quien pidió la tarde
    // y recibe la mañana no le dice nada útil.
    expect(conFranjaVacia('tarde', DE_LA_MANANA)).toMatch(/lo más tarde que tengo es a las 11:20/i);
  });

  it('igual ofrece los horarios: no se le niega nada', () => {
    const t = conFranjaVacia('mañana');

    expect(t).toContain('15:20');
    expect(t).toContain('16:00');
  });

  it('cuando también es el borde del día, gana la franja y el otro aviso se calla', () => {
    // Decisión del 2026-11-18. La franja explica **por qué** los horarios no
    // son los que pidió, que es lo que le falta saber; que no haya nada más
    // tarde ya se deduce de la lista. Dos avisos antes de ver un horario es
    // el formulario que RNF-4 evita.
    const t = conFranjaVacia('mañana', DE_LA_TARDE, true);

    expect(t).toMatch(/a la mañana no me queda nada/i);
    expect(t).not.toMatch(/no tengo nada más tarde/i);
  });

  it('nombra el día que pidió, no el del horario que le ofrece', () => {
    // La búsqueda se derrama al día siguiente cuando el pedido no entra, así
    // que los horarios pueden ser de otra fecha. Nombrar la del horario le
    // diría *“para mañana a la mañana no me queda nada”* a quien preguntó por
    // pasado mañana, que es otra afirmación falsa —justo lo que T52g vino a
    // sacar—.
    const t = conFranjaVacia('mañana', DE_LA_TARDE, false, '2026-10-28');

    expect(t).toMatch(/miércoles/i);
    expect(t).not.toMatch(/para mañana a la mañana/i);
  });

  it('si no queda nada ese día, no dice “lo más temprano” de otro', () => {
    // Medido con `--claude` el 2026-11-18 a las 18:42: a *“tenés algo hoy a la
    // tarde?”* contestó *“Para hoy a la tarde no me queda nada. Lo más tarde
    // que tengo es a las 16:40”* y debajo mañana, el viernes y el martes, los
    // tres a las 16:40. La frase no es falsa pero insinúa un marco de ese día
    // que no existe: cuando lo que queda es de **otros días**, el aviso solo y
    // la lista abajo dicen más.
    const deOtroDia = [
      { inicio: new Date('2026-10-28T19:40:00.000Z'), fecha: '2026-10-28', hora: '16:40' },
    ];
    const t = conFranjaVacia('tarde', deOtroDia, false, '2026-10-27');

    expect(t).toMatch(/a la tarde no me queda nada/i);
    expect(t).not.toMatch(/lo más tarde que tengo|lo más temprano que tengo/i);
    expect(t).toContain('16:40');
  });

  it('sin franja vacía el mensaje es el de siempre', () => {
    const t = texto({
      resultado: 'ok',
      servicio: CORTE,
      horarios: DE_LA_TARDE,
      pedida: null,
      sinNadaMasTarde: false,
      franjaVacia: null,
      diaSinLugar: null,
    });

    expect(t).toContain('Para Corte de pelo tengo:');
    expect(t).not.toMatch(/no me queda nada/i);
  });
});

describe('la hora que no cae en la grilla (RF-2.9, T52d)', () => {
  /**
   * El cliente escribió *"9:30"* y el agente le contestó *"Ese horario no lo
   * tengo"* con la misma tanda de tres debajo. Recién cuando insistió —*"es lo
   * mismo"*— el modelo **improvisó** *"¿Lo querés a las 09:20?"*. De las cuatro
   * cosas que mostró esa conversación, es la única que deja al cliente **sin
   * turno**: la propuesta tenía que salir del dominio y decirse de una.
   *
   * Acá se propone y **no se agenda nada**: el turno sigue necesitando que el
   * cliente acepte esa hora, que es la regla que esta tarea no puede romper.
   */
  const NUEVE_VEINTE = {
    inicio: new Date('2026-10-27T12:20:00.000Z'),
    fecha: '2026-10-27',
    hora: '09:20',
  };

  const LE_ERRO: SalidaDeUnEjecutor = {
    resultado: 'SLOT_NO_VALIDO',
    porque: 'fuera_de_la_grilla',
    servicio: CORTE,
    horarios: [NUEVE_VEINTE],
    alQueApuntaba: { pedida: '09:30', horario: NUEVE_VEINTE },
  };

  it('nombra la hora que pidió y la que tiene al lado', () => {
    const t = texto(LE_ERRO);

    expect(t).toContain('09:30');
    expect(t).toContain('09:20');
  });

  it('nombra el día, que es el único dato que no estaba a la vista', () => {
    // Lo que se reserva es un instante, no una hora: el día tiene que estar en
    // el mensaje que el cliente acepta. Es el mismo fallo de T39, que acá
    // costaría un turno en el día equivocado.
    expect(texto(LE_ERRO)).toMatch(/mañana/);
  });

  it('no afirma nada sobre el horario de apertura (T52g)', () => {
    // Decía *“A las 09:30 no arranco”*, y eso **solo es cierto si la hora
    // pedida cae antes de que abra**. Con “10:30” o “16:15” el local está
    // abierto y la frase es falsa: lo que no existe es un **inicio de turno** a
    // esa hora, no la atención. El mensaje tiene que decir solo lo que sabe.
    const t = texto(LE_ERRO);

    expect(t).not.toMatch(/no arranco/i);
    expect(t).not.toMatch(/no abro|no atiendo|cerrado/i);
  });

  it('se lo pregunta, no se lo da por hecho', () => {
    // El dominio propone y el cliente confirma. Sin la pregunta, el mensaje
    // anuncia un turno que nadie aceptó.
    expect(texto(LE_ERRO).trimEnd().endsWith('?')).toBe(true);
  });

  it('no le vuelve a listar la tanda', () => {
    // La queja de fondo era la repetición: si ya hay una propuesta concreta,
    // la lista de abajo compite con ella y el mensaje vuelve a sonar a
    // formulario (RNF-4).
    expect(texto(LE_ERRO)).not.toContain('Lo que tengo:');
  });

  it('cuando no le apuntaba a ninguno, el mensaje es el de siempre', () => {
    // Las 13:00 de un martes, con la pausa del mediodía: ahí no hay nada que
    // proponer y lo que corresponde es mostrarle lo que hay.
    const t = texto({ ...LE_ERRO, alQueApuntaba: null, horarios: HORARIOS });

    expect(t).toContain('Ese horario no lo tengo.');
    expect(t).toContain('Lo que tengo:');
  });
});

describe('el mensaje que llegó viejo (T52c)', () => {
  describe('atrasoEnPalabras', () => {
    it('abajo de una hora cuenta minutos', () => {
      expect(atrasoEnPalabras(12)).toBe('12 minutos');
      expect(atrasoEnPalabras(59)).toBe('59 minutos');
    });

    it('el singular no dice "1 minutos"', () => {
      expect(atrasoEnPalabras(1)).toBe('1 minuto');
      expect(atrasoEnPalabras(60)).toBe('1 hora');
      expect(atrasoEnPalabras(60 * 24)).toBe('1 día');
    });

    it('de una hora a un día cuenta horas', () => {
      expect(atrasoEnPalabras(90)).toBe('1 hora');
      expect(atrasoEnPalabras(180)).toBe('3 horas');
      expect(atrasoEnPalabras(60 * 23)).toBe('23 horas');
    });

    // El caso del 2026-11-13: diez horas con el túnel caído.
    it('el de diez horas dice "10 horas"', () => {
      expect(atrasoEnPalabras(600)).toBe('10 horas');
    });

    // El caso del 2026-11-17: cinco días. Es el que `enTiempo` del prompt
    // escupiría como "120 horas", y el motivo de que este ayudante exista.
    it('el de cinco días dice "5 días" y no "120 horas"', () => {
      expect(atrasoEnPalabras(5 * 24 * 60)).toBe('5 días');
    });

    it('no mezcla unidades', () => {
      expect(atrasoEnPalabras(5 * 24 * 60 + 4 * 60 + 37)).toBe('5 días');
      expect(atrasoEnPalabras(185)).toBe('3 horas');
    });
  });

  describe('textoMensajeAtrasado', () => {
    it('dice de cuándo es el mensaje', () => {
      expect(textoMensajeAtrasado(5 * 24 * 60)).toContain('de hace 5 días');
    });

    // La parte que importa: el que escribió "cancelalo" hace cinco días
    // necesita saber que su turno sigue en pie.
    it('aclara que no se hizo nada con él', () => {
      expect(textoMensajeAtrasado(600)).toContain('no hice nada con él');
    });

    it('pregunta si todavía lo necesita, así el cliente puede seguir', () => {
      expect(textoMensajeAtrasado(600)).toMatch(/\?$/);
    });

    // RNF-4, y la lección de T52d: el atraso es real, pero no es nuestro.
    // Disculparse por el camino que hizo el mensaje suena a call center.
    it('no pide perdón', () => {
      const texto = textoMensajeAtrasado(600);
      expect(texto).not.toMatch(/perdón|disculp|lamento/i);
    });

    it('no lleva Markdown, que WhatsApp no entiende', () => {
      expect(textoMensajeAtrasado(600)).not.toMatch(/\*\*|##|\[.*\]\(/);
    });
  });
});

describe('el mismo texto, dos veces seguidas (T52m)', () => {
  // El 2026-11-19 a las 07:15 el cliente escribió `hola`, `tengo turno?` y
  // `o no?`, y leyó **dos veces exactamente** *"No te encuentro ningún turno
  // reservado. ¿Querés que te busque uno?"*. Fueron dos ciclos de la bandeja
  // separados por 10,8 s: el `o no?` entró después de que el primero ya se
  // había llevado los pendientes, así que merecía respuesta (RNF-2) y la
  // respuesta salió idéntica. Lo que está mal no es que haya dos ciclos: es
  // que la segunda salga igual.
  const sinTurno: SalidaDeUnEjecutor = { resultado: 'SIN_TURNO' };

  /** Lo que lee el cliente la primera vez que se le dice. */
  const PRIMERA = texto(sinTurno);

  function conLoUltimo(ultimo: string | null, salida: SalidaDeUnEjecutor = sinTurno) {
    return componer(salida, { ...CONTEXTO, ultimoQueLeyoElCliente: ultimo });
  }

  it('lo que se acaba de decir no sale igual la segunda vez', () => {
    expect(conLoUltimo(PRIMERA).texto).not.toBe(PRIMERA);
  });

  it('el prefijo va en su propio renglón y el mensaje de abajo queda literal', () => {
    // Que el de abajo quede intacto es lo que hace que esta cura pueda ser
    // general: es el texto que validó el barbero, y un prefijo dentro de la
    // oración —*"Te decía que ¿cómo te anotamos?"*— se rompe con la mitad.
    const [primer, ...resto] = conLoUltimo(PRIMERA).texto.split('\n');

    expect(primer).toBe(PREFIJO_DE_LA_REPETICION);
    expect(resto.join('\n')).toBe(PRIMERA);
  });

  it('un texto distinto de lo último sale limpio', () => {
    expect(conLoUltimo('Tenés Corte de pelo mañana a las 14:00.').texto).toBe(PRIMERA);
  });

  it('sin nada dicho antes, sale limpio', () => {
    // La primera vuelta de la conversación: el historial no tiene nada del
    // agente y `ultimoDelAgente` devuelve `null`.
    expect(conLoUltimo(null).texto).toBe(PRIMERA);
  });

  it('al tercer ciclo vuelve el texto pelado, y los prefijos no se encadenan', () => {
    // Comparar contra lo último y nada más alcanza para esto: el segundo ciclo
    // mandó el prefijado, que es distinto del pelado, así que el tercero manda
    // el pelado. Alterna, nunca manda dos iguales seguidos, y un
    // *"Te decía: Te decía: …"* no puede pasar.
    const segunda = conLoUltimo(PRIMERA).texto;
    const tercera = conLoUltimo(segunda).texto;

    expect(tercera).toBe(PRIMERA);
    expect(tercera).not.toBe(segunda);
  });

  it('mira lo que el cliente leyó y no lo que escribió', () => {
    // Son dos campos distintos del contexto y el que manda acá es el de la
    // salida: el que copia y pega el mensaje del agente no tiene por qué
    // recibir el prefijo.
    const t = componer(sinTurno, {
      ...CONTEXTO,
      ultimoMensajeDelCliente: PRIMERA,
      ultimoQueLeyoElCliente: null,
    }).texto;

    expect(t).toBe(PRIMERA);
  });

  it('también tapa los textos con datos adentro, que salen idénticos letra por letra', () => {
    // Dos `consultar_turno` del mismo turno componen el mismo texto: el agujero
    // no es solo de los textos fijos, y por eso la cura no puede ser caso por
    // caso.
    const activo: SalidaDeUnEjecutor = {
      resultado: 'TURNO_ACTIVO',
      turno: TURNO_ACTIVO,
      turnos: [TURNO_ACTIVO],
    };
    const primera = texto(activo);

    expect(conLoUltimo(primera, activo).texto).not.toBe(primera);
  });

  it('el prefijo no se mete en el aviso al barbero', () => {
    // La derivación tiene dos destinatarios y el prefijo es del cliente. El
    // aviso de RF-6.4 no se repite nunca —una conversación derivada deja de
    // recibir respuestas por 12 h (RF-6.5)—, así que si aparece ahí es porque
    // el prefijo se aplicó donde no va.
    const derivada: SalidaDeUnEjecutor = {
      resultado: 'DERIVADA',
      hasta: new Date('2026-10-27T01:00:00.000Z'),
      motivo: 'insultó y pidió hablar con una persona',
      telefonoDelBarbero: '+5493411111111',
      nombreDelBarbero: 'Nico',
      cliente: { nombre: 'Carlos Pérez', telefono: '5493415551234' },
    };
    const mensaje = conLoUltimo(texto(derivada), derivada);

    expect(mensaje.texto.startsWith(PREFIJO_DE_LA_REPETICION)).toBe(true);
    expect(mensaje.aviso?.mensaje.texto).not.toContain(PREFIJO_DE_LA_REPETICION);
  });

  it('la lista y los botones salen igual cuando el texto se repite', () => {
    // El prefijo cambia el texto y nada más: lo interactivo sigue siendo el
    // atajo del mismo mensaje (RNF-5).
    const propuesta: SalidaDeUnEjecutor = { resultado: 'ok', propuesta: PROPUESTA };
    const mensaje = conLoUltimo(texto(propuesta), propuesta);

    expect(mensaje.texto).not.toBe(texto(propuesta));
    expect(mensaje.botones).toBeDefined();
  });

  it('el prefijo dice algo: un renglón en blanco no avisa nada', () => {
    // Sin esto, un prefijo vacío pasaría todo lo de arriba —el texto cambia y
    // el de abajo queda literal— y el cliente leería el mismo mensaje con un
    // renglón vacío encima.
    expect(PREFIJO_DE_LA_REPETICION.trim().length).toBeGreaterThan(0);
  });

  it('el prefijo no lleva Markdown, que WhatsApp no entiende (RNF-4)', () => {
    expect(PREFIJO_DE_LA_REPETICION).not.toMatch(/\*\*|##|\[.*\]\(/);
  });

  it('y no le echa la culpa al cliente', () => {
    // El que escribió de nuevo lo hizo porque todavía no le había llegado la
    // respuesta. *"Ya te dije"* o *"te lo repito"* suenan a reto y el barbero
    // no habla así (RNF-4).
    expect(PREFIJO_DE_LA_REPETICION).not.toMatch(/ya te dij|repito|otra vez/i);
  });
});

describe('el servicio que el cliente tocó (T52o)', () => {
  /**
   * El atajo de la lista contestaba un texto fijo que no nombraba lo elegido
   * (`shortcuts.ts`), así que el que tocaba dos filas leía dos veces lo mismo y
   * no sabía cuál había quedado vivo. Esto es la mitad del arreglo que vive en
   * el compositor: decidir qué se le dice al cliente es trabajo de esta capa, y
   * el atajo solo trae el título.
   */

  const CORTE = 'Corte de pelo';
  const TINTURA = 'Tintura global';

  it('nombra el servicio que tocó', () => {
    expect(textoPedirCuando(CORTE)).toContain(CORTE);
  });

  it('dos filas distintas dan dos textos distintos', () => {
    // El *Hecho cuando* literal: es el caso medido del 2026-11-19, donde el
    // cliente tocó "Corte de pelo" y "Tintura global" y leyó lo mismo dos
    // veces.
    expect(textoPedirCuando(CORTE)).not.toBe(textoPedirCuando(TINTURA));
  });

  it('la pregunta del barbero queda literal', () => {
    // Lo que se agrega es el nombre: la frase es la de `datos-barberia.md` y no
    // se reescribe. Misma regla que el prefijo de T52m.
    expect(textoPedirCuando(CORTE)).toContain(PREGUNTA_CUANDO);
  });

  it('sin servicio sale el texto de siempre', () => {
    // No es un caso teórico: Meta puede no mandar el `title` de la fila, y el
    // parser pone `''` cuando no viene.
    expect(textoPedirCuando(null)).toBe(TEXTO_PEDIR_CUANDO);
  });

  it('un título vacío o en blanco tampoco inventa un nombre', () => {
    // Lo que esto impide es un *"Dale, . ¿Qué día..."*, que es peor que el
    // texto de hoy.
    expect(textoPedirCuando('')).toBe(TEXTO_PEDIR_CUANDO);
    expect(textoPedirCuando('   ')).toBe(TEXTO_PEDIR_CUANDO);
  });

  it('el nombre va tal cual lo leyó el cliente', () => {
    // El título de la fila es `Servicio.nombreCorto`, una columna que eligió el
    // barbero (D11): no se le cambia la mayúscula ni se lo acorta. Repetirle el
    // título es repetirle lo que vio en la pantalla.
    expect(textoPedirCuando(TINTURA)).toContain('Tintura global');
    expect(textoPedirCuando(TINTURA)).not.toContain('tintura global');
  });

  it('el nombre más largo que permite una fila entra entero', () => {
    // El tope de `nombreCorto` son 24 caracteres —el de una fila de lista de
    // WhatsApp— y lo valida el seed. El texto no lo puede recortar de nuevo.
    const largo = 'Corte de pelo y barba XL';

    expect(largo).toHaveLength(24);
    expect(textoPedirCuando(largo)).toContain(largo);
  });

  it('no mete Markdown (RNF-4)', () => {
    expect(textoPedirCuando(CORTE)).not.toMatch(/[*_~`]/);
  });
});

describe('el día pedido que quedó sin lugar (RF-4.3)', () => {
  /** Lo que se ofrece es de mañana: el día pedido no aporta ni un horario. */
  const DE_OTRO_DIA = [
    { inicio: new Date('2026-10-27T13:00:00.000Z'), fecha: '2026-10-27', hora: '10:00' },
    { inicio: new Date('2026-10-27T18:00:00.000Z'), fecha: '2026-10-27', hora: '15:00' },
  ];

  /** El jueves 29, que `diaEnPalabras` dice como "el jueves". */
  const JUEVES = '2026-10-29';

  function conDiaSinLugar(
    diaSinLugar: string | null,
    sobre: {
      sinNadaMasTarde?: boolean;
      franjaVacia?: { franja: 'mañana' | 'tarde'; fecha: string | null } | null;
    } = {},
  ): string {
    return texto({
      resultado: 'ok',
      servicio: CORTE,
      horarios: DE_OTRO_DIA,
      pedida: null,
      sinNadaMasTarde: sobre.sinNadaMasTarde ?? false,
      franjaVacia: sobre.franjaVacia ?? null,
      diaSinLugar,
    });
  }

  it('avisa que ese día no tiene nada **antes** de la lista', () => {
    const t = conDiaSinLugar(JUEVES);

    expect(t).toMatch(/Para el jueves no me queda nada/i);
    expect(t.indexOf('no me queda nada')).toBeLessThan(t.indexOf('10:00'));
  });

  it('nombra el día que el cliente pidió y no el de los horarios que se le ofrecen', () => {
    // Los dos horarios son de mañana, el 27. Nombrar ese día diría "para mañana
    // no me queda nada" justo arriba de dos horarios de mañana.
    const t = conDiaSinLugar(JUEVES);

    expect(t).toContain('Para el jueves no me queda nada.');
    expect(t).not.toContain('Para mañana no me queda nada');
  });

  it('no le dice que el negocio no atiende ese día', () => {
    // Es la mitad de RF-4.3 que está escrita en negativo, y el motivo por el
    // que el requisito se reescribió: "Ese día no atiendo" es una política
    // fija, y al que la lee no se le ocurre volver a preguntar por un jueves.
    expect(conDiaSinLugar(JUEVES)).not.toContain('Ese día no atiendo');
  });

  it('le gana al aviso de la franja, que diría menos de lo que pasó', () => {
    // El jueves entero está tapado, no solo su mañana: con el aviso de la
    // franja el cliente pregunta por la tarde y se encuentra con lo mismo.
    const t = conDiaSinLugar(JUEVES, { franjaVacia: { franja: 'mañana', fecha: JUEVES } });

    expect(t).toContain('Para el jueves no me queda nada.');
    expect(t).not.toMatch(/a la mañana no me queda nada/i);
  });

  it('le gana al borde del día, que nombraba el día equivocado', () => {
    // Lo que salía antes de esta tarea al que pedía una hora de un día tapado:
    // `elFinalDelDia` sale del **último horario ofrecido**, que es de otro día,
    // así que decía "no tengo nada más tarde mañana" a quien preguntó por el
    // jueves.
    const t = conDiaSinLugar(JUEVES, { sinNadaMasTarde: true });

    expect(t).toContain('Para el jueves no me queda nada.');
    expect(t).not.toMatch(/no tengo nada más tarde/i);
  });

  it('arriba de la lista hay un solo aviso, con los tres ciertos a la vez', () => {
    // RNF-4: dos avisos antes de ver un horario es el formulario que T52b vino
    // a sacar. La regla completa es día → franja → borde.
    const t = conDiaSinLugar(JUEVES, {
      sinNadaMasTarde: true,
      franjaVacia: { franja: 'mañana', fecha: JUEVES },
    });

    expect(t.match(/no me queda nada/g)).toHaveLength(1);
    expect(t).not.toMatch(/no tengo nada más tarde/i);
  });

  it('sin el aviso, el mensaje no lo menciona', () => {
    expect(conDiaSinLugar(null)).not.toMatch(/no me queda nada/i);
  });
});
