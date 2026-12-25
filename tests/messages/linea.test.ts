import { describe, expect, it } from 'vitest';
import {
  componer,
  PREFIJO_DE_LA_REPETICION,
  type SalidaDeUnEjecutor,
} from '../../src/messages/compose';
import type { MensajeAlCliente } from '../../src/messages/mensaje';
import {
  esDeterminista,
  FALLOS_DE_LA_PRIMERA_VUELTA,
  type MensajeClasificable,
} from '../../src/messages/linea';
import { RESULTADO_ARGUMENTOS_INVALIDOS } from '../../src/agent/executors';
import { TECHO_DE_CARACTERES_DE_LA_REDACCION } from '../../src/conversation/orchestrator';

/**
 * La línea entre el molde y el modelo (RF-2.1), que es **puramente
 * estructural**: forma interactiva, afirmación de una escritura, los dos fallos
 * de la primera vuelta, y el caso sin hechos. Ni un juicio semántico.
 *
 * **Un test por término**, y cada uno con el mensaje que de verdad lo dispara.
 * Dos cosas hacen que eso cueste más de lo que parece y las dos están anotadas
 * donde pasan: varios mensajes reales caen por **dos** términos a la vez —la
 * derivación lleva la tarjeta *y* no lleva hechos—, así que para probar un
 * término solo hay que armar un mensaje mínimo; y los dos códigos del término 3
 * hoy **no traen hechos**, con lo cual el término 4 los alcanzaría igual: el
 * término 3 existe por el motivo (RF-2.4 y RF-2.5) y no por la forma de hoy.
 *
 * **Lo que este archivo no hace:** recorrer los diecinueve códigos. Eso es R14,
 * y es la verificación que RF-2.2 pide. Acá los mensajes se arman con
 * `componer`, no a mano, para que la clasificación corra sobre la forma real de
 * cada uno.
 *
 * **El término del monto no está, y D9 lo anuló.** Los dos tests del describe
 * del final son los que lo fijan: el catálogo de un servicio dice *$19.000* y
 * el aviso de cancelación informa un cargo de *$8.500*, y los dos los redacta
 * el modelo. Y el tipo del parámetro ayuda: la línea **no recibe el texto**,
 * así que un término que mire lo que el mensaje dice no tiene de dónde leerlo.
 */

const CORTE = { id: 'srv-1', nombre: 'Corte de pelo', precio: 17000, duracionMin: 40 };

/** Los dos como los devuelve `listar_servicios`, que pide dos campos más. */
const EN_EL_CATALOGO = [
  {
    id: 'srv-1',
    nombre: 'Corte de pelo',
    nombreCorto: 'Corte',
    categoria: 'Pelo',
    precio: 17000,
    duracionMin: 40,
  },
  {
    id: 'srv-2',
    nombre: 'Corte + barba',
    nombreCorto: 'Corte + barba',
    categoria: 'Pelo',
    precio: 19000,
    duracionMin: 70,
  },
];

const LA_POLITICA = {
  horasCancelacionSinCargo: 4,
  pctPenalidadCancelacion: 50,
  pctPenalidadNoShow: 100,
};

const TURNO = {
  id: 'turno-1',
  inicio: new Date('2026-11-21T12:20:00.000Z'),
  fecha: '2026-11-21',
  hora: '09:20',
  servicio: CORTE,
  direccion: 'Guayacán 2271, S2132 Funes, Santa Fe',
  nombreTercero: null,
};

const PENALIDAD = {
  hayPenalidad: true,
  porcentaje: 50,
  monto: 8500,
  horasDeAnticipacion: 2.5,
};

const SIN_CARGO = {
  hayPenalidad: false,
  porcentaje: 0,
  monto: 0,
  horasDeAnticipacion: 10,
};

/** El contexto del compositor: el instante entra por parámetro y no hay reloj. */
const CONTEXTO = {
  ahora: new Date('2026-11-21T15:00:00.000Z'),
  zonaHoraria: 'America/Argentina/Cordoba',
  yaHuboOferta: false,
  ultimoMensajeDelCliente: null,
  ultimoQueLeyoElCliente: null,
};

/** El mensaje tal como el ciclo lo va a tener en la mano, armado por `componer`. */
function mensaje(salida: unknown): MensajeClasificable {
  return componer(salida as SalidaDeUnEjecutor, CONTEXTO);
}

/** El texto que lee el cliente. Va aparte porque la línea no lo recibe. */
function texto(salida: unknown): string {
  return componer(salida as SalidaDeUnEjecutor, CONTEXTO).texto;
}

const PROPUESTA: SalidaDeUnEjecutor = {
  resultado: 'ok',
  propuesta: {
    servicio: CORTE,
    inicio: new Date('2026-11-21T12:20:00.000Z'),
    fecha: '2026-11-21',
    hora: '09:20',
    direccion: 'Guayacán 2271',
    politica: LA_POLITICA,
    nombreTercero: null,
    expiraEn: new Date('2026-11-21T18:20:00.000Z'),
  },
};

const CONFIRMADO: SalidaDeUnEjecutor = {
  resultado: 'ok',
  turno: { ...TURNO, politica: LA_POLITICA },
  pedirNombre: false,
};

const EL_NOMBRE: SalidaDeUnEjecutor = { resultado: 'ok', nombre: 'Mateo' };

const DERIVADA: SalidaDeUnEjecutor = {
  resultado: 'DERIVADA',
  hasta: new Date('2026-11-22T01:00:00.000Z'),
  motivo: 'pidió hablar con una persona',
  telefonoDelBarbero: '+5493411111111',
  nombreDelBarbero: 'Nico',
  cliente: { nombre: 'Carlos Pérez', telefono: '5493415551234' },
};

/** El catálogo entero: dos servicios, así que abre la lista interactiva. */
const CATALOGO: SalidaDeUnEjecutor = {
  resultado: 'ok',
  servicios: EN_EL_CATALOGO,
  ofrecerDia: false,
};

/** El de un servicio solo, que es el caso del Anexo 3: dice el precio y no abre lista. */
const UN_SERVICIO: SalidaDeUnEjecutor = {
  resultado: 'ok',
  servicios: [EN_EL_CATALOGO[1]],
  ofrecerDia: true,
};

const LAS_ONCE = {
  inicio: new Date('2026-11-24T14:00:00.000Z'),
  fecha: '2026-11-24',
  hora: '11:00',
};

const CON_HORARIOS: SalidaDeUnEjecutor = {
  resultado: 'ok',
  servicio: CORTE,
  horarios: [LAS_ONCE, { ...LAS_ONCE, hora: '11:40' }],
  pedida: null,
  sinNadaMasTarde: false,
  franjaVacia: null,
  diaSinLugar: null,
};

/**
 * Los hechos mínimos: el booleano del término 2 en `false` y nada más.
 *
 * Sirve para aislar un término de los otros, que es lo que los mensajes reales
 * no dejan hacer. `escrituraConfirmada` es obligatorio desde R11 justamente
 * para esto: la línea no tiene que distinguir *"no afirma"* de *"nadie lo
 * calculó"*.
 */
const HECHOS_PELADOS = { escrituraConfirmada: false };

describe('término 1: la forma interactiva, que es lo que se toca (RF-2.1)', () => {
  // Los tres campos ya existían en `mensaje.ts` antes de esta spec: la línea no
  // inventó ninguna estructura, solo los lee.
  it('la propuesta del turno, por sus botones de confirmar y cambiar', () => {
    const propuesta = mensaje(PROPUESTA);

    expect(propuesta.botones).toBeDefined();
    expect(esDeterminista(propuesta)).toBe(true);
  });

  it('el catálogo entero, por su lista interactiva', () => {
    const catalogo = mensaje(CATALOGO);

    expect(catalogo.lista).toBeDefined();
    expect(esDeterminista(catalogo)).toBe(true);
  });

  it('la derivación, por la tarjeta del barbero', () => {
    const derivada = mensaje(DERIVADA);

    expect(derivada.contacto).toBeDefined();
    expect(esDeterminista(derivada)).toBe(true);
  });

  // La derivación cae **también** por el término 4 —no lleva un solo hecho, y
  // eso es a propósito: arrastra dos teléfonos (RF-4.3)—. Así que la tarjeta
  // sola se prueba con un mensaje que sí tiene hechos.
  it('y la tarjeta alcanza sola, aunque el mensaje traiga hechos', () => {
    const conTarjeta: MensajeClasificable = {
      resultado: 'ok',
      contacto: { nombre: 'Nico', telefono: '+5493411111111' },
      datos: HECHOS_PELADOS,
    };

    expect(esDeterminista(conTarjeta)).toBe(true);
  });

  // El algoritmo del plan dice *"si mensaje.botones != vacío"*: un arreglo sin
  // un solo botón no es nada que el cliente pueda tocar.
  it('un arreglo de botones vacío no es una forma interactiva', () => {
    const sinBotones: MensajeClasificable = {
      resultado: 'ok',
      botones: [],
      datos: HECHOS_PELADOS,
    };

    expect(esDeterminista(sinBotones)).toBe(false);
  });
});

describe('término 2: el mensaje afirma una escritura que ya ocurrió (RF-2.1)', () => {
  it('el turno confirmado', () => {
    const confirmado = mensaje(CONFIRMADO);

    expect(confirmado.datos?.escrituraConfirmada).toBe(true);
    expect(esDeterminista(confirmado)).toBe(true);
  });

  // El nombre registrado es el que prueba que el término 2 hace falta: no lleva
  // botones, ni lista, ni tarjeta, y trae hechos. Sin este término caería del
  // lado del modelo.
  it('el nombre registrado, sin botones ni lista y determinista igual', () => {
    const nombre = mensaje(EL_NOMBRE);

    expect(nombre.botones).toBeUndefined();
    expect(nombre.lista).toBeUndefined();
    expect(nombre.contacto).toBeUndefined();
    expect(esDeterminista(nombre)).toBe(true);
  });

  // El caso que obliga a que la línea pregunte en vez de consultar una lista de
  // códigos: `CANCELADO` entra por el motivo —el turno dejó de existir en
  // Postgres— y no por lo que se cobre.
  it.each([
    ['con penalidad', PENALIDAD],
    ['sin cargo', SIN_CARGO],
  ])('CANCELADO, %s', (_caso, penalidad) => {
    const cancelado = mensaje({ resultado: 'CANCELADO', turno: TURNO, penalidad });

    expect(cancelado.datos?.escrituraConfirmada).toBe(true);
    expect(esDeterminista(cancelado)).toBe(true);
  });

  // El borde que fija el criterio: el dato **está** escrito en Postgres y el
  // mensaje no afirma ninguna escritura, porque consultar no escribe. Y es
  // justo el mensaje que el modelo tiene que poder redactar: el del 2026-11-19
  // que motivó la spec entera.
  it('no alcanza con que el turno exista: TURNO_ACTIVO no afirma ninguna escritura', () => {
    const activo = mensaje({ resultado: 'TURNO_ACTIVO', turno: TURNO, turnos: [TURNO] });

    expect(activo.datos?.escrituraConfirmada).toBe(false);
    expect(esDeterminista(activo)).toBe(false);
  });
});

describe('término 3: la primera vuelta ya falló (RF-2.4, RF-2.5)', () => {
  // `ARGUMENTOS_INVALIDOS` no pasa por `componer`: lo arma el despachador con
  // `TEXTO_ARGUMENTOS_INVALIDOS` y sin hechos, porque no hubo ejecución.
  it('ARGUMENTOS_INVALIDOS: pedirle que redacte es pedirle que arregle su error', () => {
    const invalidos: MensajeClasificable = { resultado: RESULTADO_ARGUMENTOS_INVALIDOS };

    expect(esDeterminista(invalidos)).toBe(true);
  });

  it('NEGOCIO_SIN_CONFIGURAR: no hay hechos que redactar (RF-2.5)', () => {
    const sinConfigurar = mensaje({ resultado: 'NEGOCIO_SIN_CONFIGURAR' });

    expect(esDeterminista(sinConfigurar)).toBe(true);
  });

  /**
   * **El término 3 está hoy tapado por el término 4**, y esto es lo que lo
   * prueba por separado.
   *
   * Ninguna de las dos salidas de hoy trae un solo campo de la lista blanca
   * —`{ resultado: 'NEGOCIO_SIN_CONFIGURAR' }` es literalmente eso—, así que
   * sin hechos el término 4 las alcanzaría igual. El término existe por el
   * **motivo**, que es lo que RF-2.4 dice: *"aunque no lleve botones ni afirme
   * ninguna escritura"*. El día que una de las dos llegue con hechos —un
   * `NEGOCIO_SIN_CONFIGURAR` que nombre el servicio que se pidió— sigue siendo
   * determinista, y esto es lo único que lo fija.
   */
  it.each(FALLOS_DE_LA_PRIMERA_VUELTA)('%s sigue siéndolo si algún día trae hechos', (codigo) => {
    const conHechos: MensajeClasificable = { resultado: codigo, datos: HECHOS_PELADOS };

    expect(esDeterminista(conHechos)).toBe(true);
  });

  // La lista es de **dos** y no de "los códigos que suenan a error": un
  // `SERVICIO_INEXISTENTE` con hechos lo redacta el modelo, que es lo que esta
  // spec vino a hacer con los mensajes conversacionales.
  it('y la lista es de dos: SERVICIO_INEXISTENTE con hechos cae del lado del modelo', () => {
    const inexistente: MensajeClasificable = {
      resultado: 'SERVICIO_INEXISTENTE',
      datos: HECHOS_PELADOS,
    };

    expect(FALLOS_DE_LA_PRIMERA_VUELTA).toHaveLength(2);
    expect(esDeterminista(inexistente)).toBe(false);
  });

  // La lista está copiada en `linea.ts` y no importada del despachador, para no
  // invertir la dirección de la dependencia: `src/messages/` no depende de
  // `src/agent/`. Esto es lo que impide que la copia se desincronice en
  // silencio, que es el mismo candado que `SalidaParaLosDatos` tiene en
  // `datos-de-la-salida.ts`.
  it('el código que el ciclo escribe en EventoAgente es el mismo que la línea mira', () => {
    expect(FALLOS_DE_LA_PRIMERA_VUELTA).toContain(RESULTADO_ARGUMENTOS_INVALIDOS);
  });
});

describe('término 4: sin hechos no hay nada que redactar (RF-4.5)', () => {
  /**
   * **Un hallazgo de R13, y conviene que esté escrito acá.** Estos dos códigos
   * están nombrados en la spec, en el párrafo que lista qué cae de cada lado,
   * **del lado del modelo**: *"lo que el cliente ya tiene (`TURNO_ACTIVO`,
   * `SIN_TURNO`, `TURNO_YA_PASO`, `YA_CONFIRMADO`)"*. Dos de los cuatro caen del
   * lado determinista, y no por un término que alguien agregó de más: caen
   * porque sus salidas no traen **un solo** campo de la lista blanca, y sus
   * textos son preguntas peladas sin un dato adentro. `TURNO_ACTIVO` y
   * `YA_CONFIRMADO` sí llevan el turno, y esos quedan del lado del modelo.
   *
   * Ese párrafo de la spec es una ayuda de lectura escrita **antes** de que
   * RF-4.5 existiera, así que lo que corresponde es medirlo y no forzarlo. La
   * cuenta de los dos lados sobre los diecinueve códigos la fija R14.
   */
  it.each(['SIN_TURNO', 'TURNO_YA_PASO'])(
    '%s no lleva un solo hecho, así que sale el molde',
    (codigo) => {
      const pelado = mensaje({ resultado: codigo });

      expect(pelado.datos).toBeUndefined();
      expect(esDeterminista(pelado)).toBe(true);
    },
  );

  // Y es el término 4 el que lo decidió, no otro: el mismo código con hechos
  // cae del lado del modelo.
  it('y el mismo código con hechos cae del lado del modelo', () => {
    const conHechos: MensajeClasificable = { resultado: 'SIN_TURNO', datos: HECHOS_PELADOS };

    expect(esDeterminista(conHechos)).toBe(false);
  });
});

describe('del lado del modelo: lo que esta spec vino a redactar', () => {
  const DEL_MODELO: Array<[string, unknown]> = [
    // El del 2026-11-19: el modelo desmintió este mensaje, y por eso existe la
    // spec. Tiene que poder redactarlo.
    ['TURNO_ACTIVO', { resultado: 'TURNO_ACTIVO', turno: TURNO, turnos: [TURNO] }],
    ['la oferta de horarios', CON_HORARIOS],
    ['el catálogo de un servicio solo', UN_SERVICIO],
    ['AGENDA_LLENA', { resultado: 'AGENDA_LLENA', servicio: CORTE }],
    // El aviso de cancelación: **no se canceló nada todavía** y la 002 lo manda
    // sin botones cuando abre la conversación.
    [
      'AVISO_DE_CANCELACION',
      { resultado: 'AVISO_DE_CANCELACION', turno: TURNO, penalidad: PENALIDAD },
    ],
  ];

  it.each(DEL_MODELO)('%s', (_caso, salida) => {
    expect(esDeterminista(mensaje(salida))).toBe(false);
  });

  it('y ninguno lleva forma interactiva ni afirma una escritura', () => {
    for (const [, salida] of DEL_MODELO) {
      const compuesto = mensaje(salida);

      expect(compuesto.botones).toBeUndefined();
      expect(compuesto.lista).toBeUndefined();
      expect(compuesto.contacto).toBeUndefined();
      expect(compuesto.datos?.escrituraConfirmada).toBe(false);
    }
  });
});

/**
 * El término *"lleva un monto"* quedó **anulado** (D9, 2026-12-08).
 *
 * La línea es estructural: los cinco mensajes que comprometen plata siguen
 * deterministas por los términos 1 y 2 —el resumen y el aviso de cancelación
 * por sus botones, el comprobante y `CANCELADO` por la escritura, el catálogo
 * por su lista—, así que lo que se perdió no es protección sino un juicio
 * semántico que había que reinterpretar en cada código nuevo.
 *
 * Lo que sí queda descubierto es el **monto de la penalidad en un mensaje sin
 * botones**, que es la primera duda abierta de la spec y lo que cuida el
 * guardia de R16.
 */
describe('el término del monto está anulado (D9)', () => {
  it('el catálogo de un servicio dice $19.000 y lo redacta el modelo', () => {
    const anexo3 = mensaje(UN_SERVICIO);

    expect(texto(UN_SERVICIO)).toContain('$19.000');
    // Uno solo viaja igual en `servicios`, que es el campo de `listar_servicios`.
    expect(anexo3.datos?.servicios?.[0]?.precioEnPesos).toBe('$19.000');
    expect(esDeterminista(anexo3)).toBe(false);
  });

  // El caso que D9 destapó: informa un cargo de $8.500 y sale **sin** botones.
  it('el aviso de cancelación informa un cargo de $8.500 y lo redacta el modelo', () => {
    const aviso = mensaje({
      resultado: 'AVISO_DE_CANCELACION',
      turno: TURNO,
      penalidad: PENALIDAD,
    });

    expect(aviso.datos?.penalidad?.montoEnPesos).toBe('$8.500');
    expect(aviso.botones).toBeUndefined();
    expect(esDeterminista(aviso)).toBe(false);
  });

  // El tipo del parámetro es lo que impide volver a escribir el término como
  // estaba escrito: la línea no recibe `texto`, así que un término que mire lo
  // que el mensaje **dice** no tiene de dónde leerlo. Esto compila, y es la
  // prueba.
  it('la línea no recibe el texto del mensaje', () => {
    const sinTexto: MensajeClasificable = { resultado: 'TURNO_ACTIVO', datos: HECHOS_PELADOS };

    expect(esDeterminista(sinTexto)).toBe(false);
  });
});

/**
 * Las dos invariantes de RF-2.1, sobre los mensajes de este archivo.
 *
 * **No son los diecinueve códigos**: eso es R14, y es la verificación que RF-2.2
 * pide. Acá valen como el candado del mutante (b) —un mensaje con botones
 * mandado al modelo— sobre las tres formas interactivas a la vez.
 */
describe('la invariante: nada que se toque o que afirme una escritura va al modelo', () => {
  const CON_FORMA_O_ESCRITURA: Array<[string, unknown]> = [
    ['la propuesta (botones)', PROPUESTA],
    ['el catálogo (lista)', CATALOGO],
    ['la derivación (contacto)', DERIVADA],
    ['el turno confirmado (escritura)', CONFIRMADO],
    ['el nombre registrado (escritura)', EL_NOMBRE],
    ['CANCELADO (escritura)', { resultado: 'CANCELADO', turno: TURNO, penalidad: PENALIDAD }],
  ];

  it.each(CON_FORMA_O_ESCRITURA)('%s no cae del lado del modelo', (_caso, salida) => {
    const compuesto = mensaje(salida);
    const seToca =
      compuesto.botones !== undefined ||
      compuesto.lista !== undefined ||
      compuesto.contacto !== undefined;

    expect(seToca || compuesto.datos?.escrituraConfirmada === true).toBe(true);
    expect(esDeterminista(compuesto)).toBe(true);
  });
});

/** Los veintiún valores que `resultado` puede tomar, leídos del tipo. */
type CodigoDeResultado = SalidaDeUnEjecutor['resultado'];

const HORARIOS = [LAS_ONCE, { ...LAS_ONCE, hora: '11:40' }];

/**
 * Una salida por código, y más de una donde el código compone mensajes
 * distintos.
 *
 * `ok` lleva **seis**, porque lo devuelven cinco ejecutores y `listar_servicios`
 * compone dos mensajes según cuántos servicios haya. Los demás llevan dos
 * cuando la salida tiene una variante que el texto distingue: la fecha pasada
 * y la muy lejana, el horario que le apunta a uno de la grilla y el que no, y
 * la cancelación con cargo y sin cargo.
 */
const LAS_SALIDAS: Record<CodigoDeResultado, SalidaDeUnEjecutor[]> = {
  ok: [CON_HORARIOS, PROPUESTA, CONFIRMADO, EL_NOMBRE, CATALOGO, UN_SERVICIO],
  NEGOCIO_SIN_CONFIGURAR: [{ resultado: 'NEGOCIO_SIN_CONFIGURAR' }],
  SERVICIO_INEXISTENTE: [{ resultado: 'SERVICIO_INEXISTENTE' }],
  NOMBRE_INVALIDO: [{ resultado: 'NOMBRE_INVALIDO' }],
  AGENDA_LLENA: [{ resultado: 'AGENDA_LLENA', servicio: CORTE }],
  FECHA_FUERA_DE_VENTANA: [
    { resultado: 'FECHA_FUERA_DE_VENTANA', cuando: 'pasada', ultimaFecha: '2026-12-05' },
    { resultado: 'FECHA_FUERA_DE_VENTANA', cuando: 'muy_lejana', ultimaFecha: '2026-12-05' },
  ],
  DIA_SIN_ATENCION: [
    {
      resultado: 'DIA_SIN_ATENCION',
      servicio: CORTE,
      horarios: HORARIOS,
      vigente: [{ dias: [2, 3], desde: '09:20', hasta: '19:20' }],
    },
  ],
  SLOT_NO_VALIDO: [
    {
      resultado: 'SLOT_NO_VALIDO',
      porque: 'fuera_de_la_grilla',
      servicio: CORTE,
      horarios: HORARIOS,
      alQueApuntaba: null,
    },
    {
      resultado: 'SLOT_NO_VALIDO',
      porque: 'fuera_de_la_grilla',
      servicio: CORTE,
      horarios: HORARIOS,
      alQueApuntaba: { pedida: '10:50', horario: LAS_ONCE },
    },
  ],
  SLOT_OCUPADO: [{ resultado: 'SLOT_OCUPADO', servicio: CORTE, horarios: HORARIOS }],
  // El mismo horario ocupado, pero por un turno **suyo** (A23): es otro mensaje
  // porque es otra causa, y el molde lo nombra.
  SE_PISA_CON_EL_SUYO: [
    { resultado: 'SE_PISA_CON_EL_SUYO', turno: TURNO, servicio: CORTE, horarios: HORARIOS },
  ],
  SIN_PROPUESTA: [{ resultado: 'SIN_PROPUESTA' }],
  YA_CONFIRMADO: [{ resultado: 'YA_CONFIRMADO', turno: TURNO }],
  PROPUESTA_VENCIDA: [{ resultado: 'PROPUESTA_VENCIDA', servicio: CORTE, horarios: HORARIOS }],
  SIN_TURNO: [{ resultado: 'SIN_TURNO' }],
  TURNO_YA_PASO: [{ resultado: 'TURNO_YA_PASO' }],
  TURNO_ACTIVO: [{ resultado: 'TURNO_ACTIVO', turno: TURNO, turnos: [TURNO] }],
  CUAL_TURNO: [{ resultado: 'CUAL_TURNO', turnos: [TURNO, { ...TURNO, hora: '15:20' }] }],
  // Tres turnos con el tope en tres: el caso del piloto, que es el que mide de
  // verdad el largo de este molde contra el techo (A22).
  TOPE_DE_TURNOS: [
    {
      resultado: 'TOPE_DE_TURNOS',
      turnos: [TURNO, { ...TURNO, hora: '15:20' }, { ...TURNO, hora: '16:40' }],
      tope: 3,
    },
  ],
  AVISO_DE_CANCELACION: [
    { resultado: 'AVISO_DE_CANCELACION', turno: TURNO, penalidad: PENALIDAD },
    { resultado: 'AVISO_DE_CANCELACION', turno: TURNO, penalidad: SIN_CARGO },
  ],
  CANCELADO: [
    { resultado: 'CANCELADO', turno: TURNO, penalidad: PENALIDAD },
    { resultado: 'CANCELADO', turno: TURNO, penalidad: SIN_CARGO },
  ],
  DERIVADA: [DERIVADA],
};

/**
 * Las treinta salidas con su nombre, **derivado** del código y no escrito a
 * mano: una lista de nombres al lado de la de salidas es otra lista que
 * envejece.
 *
 * Está en el módulo y no adentro de un describe porque la recorren **dos**: el
 * de los veintiún códigos (R14) y el del prefijo de la repetición (R15), que
 * necesita las salidas y no los mensajes ya compuestos —compone cada una dos
 * veces, con otro contexto—.
 */
const CON_NOMBRE: Array<[string, SalidaDeUnEjecutor]> = Object.entries(LAS_SALIDAS).flatMap(
  ([codigo, salidas]) =>
    salidas.map((salida, i): [string, SalidaDeUnEjecutor] => [
      salidas.length === 1 ? codigo : `${codigo} #${i + 1}`,
      salida,
    ]),
);

/**
 * **Los veintiún códigos, clasificados por la función y no por una lista
 * escrita acá** (RF-2.2, D4). Es el patrón de C24: se verifica, no se promete.
 *
 * **El candado es el tipo, y es lo que vuelve esto una verificación y no una
 * tabla que alguien tenga que mantener.** `LAS_SALIDAS` es un
 * `Record<CodigoDeResultado, ...>` donde `CodigoDeResultado` sale de
 * `SalidaDeUnEjecutor['resultado']`: el día que un ejecutor gane un código
 * diecinueve, **este archivo deja de compilar** hasta que alguien le dé su
 * salida, y el día que un código se vaya, la clave huérfana tampoco compila.
 * Nadie tiene que acordarse de nada.
 *
 * **Qué repite el test y qué no.** Repite la **propiedad** —qué mensajes llevan
 * forma interactiva o afirman una escritura—, que es justamente lo que hay que
 * repetir para que la afirmación sea una comprobación y no una tautología. No
 * repite la **clasificación**: qué lado le toca a cada código lo contesta
 * `esDeterminista` y nada más.
 *
 * **Y la barrida se prueba a sí misma.** Una afirmación de la forma *"ninguno
 * de estos cae mal"* pasa igual si la premisa no se cumple nunca, así que hay
 * un test que le pasa **una línea rota** —la que mandaría todo al modelo— y
 * exige que caigan exactamente los siete que tienen forma o escritura. Sin ese
 * test, el de arriba podría estar verde por vacío.
 */
describe('los veintiún códigos (RF-2.2, D4)', () => {
  const TODOS: Array<[string, MensajeClasificable]> = CON_NOMBRE.map(([nombre, salida]) => [
    nombre,
    mensaje(salida),
  ]);

  /** Lo que la línea no deja pasar: algo que se toca, o una escritura afirmada. */
  function noLoPuedeEscribirElModelo(compuesto: MensajeClasificable): boolean {
    const seToca =
      (compuesto.botones?.length ?? 0) > 0 ||
      compuesto.lista !== undefined ||
      compuesto.contacto !== undefined;

    return seToca || compuesto.datos?.escrituraConfirmada === true;
  }

  /** Los que violarían RF-2.1 con la línea que se le pase. */
  function losQueCaenMal(
    mensajes: Array<[string, MensajeClasificable]>,
    clasificar: (compuesto: MensajeClasificable) => boolean,
  ): string[] {
    return mensajes
      .filter(([, compuesto]) => noLoPuedeEscribirElModelo(compuesto) && !clasificar(compuesto))
      .map(([nombre]) => nombre);
  }

  const DEL_MOLDE = TODOS.filter(([, compuesto]) => esDeterminista(compuesto)).map(([n]) => n);
  const DEL_MODELO = TODOS.filter(([, compuesto]) => !esDeterminista(compuesto)).map(([n]) => n);

  it('están los veintiún valores de `resultado`, y ninguno sin salida', () => {
    const codigos = Object.keys(LAS_SALIDAS);

    // Veinte con nombre más `ok`. El número va con el literal **y** con la
    // cuenta, porque comparar la cuenta contra sí misma pasa con cualquier valor.
    expect(codigos).toHaveLength(21);
    expect(codigos.filter((codigo) => codigo !== 'ok')).toHaveLength(20);

    // El `Record` exige la clave; que la lista no esté vacía lo exige esto.
    for (const [codigo, salidas] of Object.entries(LAS_SALIDAS)) {
      expect(salidas.length, `${codigo} no trae una sola salida`).toBeGreaterThan(0);
    }
  });

  it('las treinta salidas componen un mensaje de verdad', () => {
    expect(TODOS).toHaveLength(30);

    for (const [nombre, compuesto] of TODOS) {
      expect(compuesto.resultado, `${nombre} compuso un mensaje vacío`).not.toBe('');
    }
    for (const [nombre, salidas] of Object.entries(LAS_SALIDAS)) {
      for (const salida of salidas) {
        expect(texto(salida).length, `${nombre} compuso un texto vacío`).toBeGreaterThan(0);
      }
    }
  });

  // La invariante de RF-2.2, sobre los veintiún códigos y no sobre una muestra.
  it('ninguno con botones, lista, contacto o escrituraConfirmada cae del lado del modelo', () => {
    expect(losQueCaenMal(TODOS, esDeterminista)).toEqual([]);
  });

  /**
   * Y la barrida muerde: con una línea que mandara todo al modelo caen estos
   * siete, que son los que tienen forma interactiva o escritura confirmada.
   *
   * Sin este test el de arriba podría estar verde porque la premisa no se
   * cumple nunca —un cambio en los fixtures que les sacara los botones lo
   * dejaría pasando y sin medir nada—.
   */
  it('la barrida muerde: con la línea rota caen los siete que no se pueden redactar', () => {
    expect(losQueCaenMal(TODOS, () => false)).toEqual([
      'ok #2',
      'ok #3',
      'ok #4',
      'ok #5',
      'CANCELADO #1',
      'CANCELADO #2',
      'DERIVADA',
    ]);
  });

  /**
   * La cuenta de cada lado, **medida** y no deducida.
   *
   * Es el renglón que R13 dejó anotado: `SIN_TURNO` y `TURNO_YA_PASO` caen del
   * lado del molde, aunque el párrafo de la spec que lista qué cae de cada lado
   * los nombre del lado del modelo. Caen por el término 4 —sus salidas no traen
   * un solo campo de la lista blanca— y lo mismo `NOMBRE_INVALIDO`,
   * `SIN_PROPUESTA` y `SERVICIO_INEXISTENTE`, que ese párrafo no nombraba. Los
   * dos que sí llevan el turno —`TURNO_ACTIVO` y `YA_CONFIRMADO`— quedan del
   * lado del modelo, y el primero es el del 2026-11-19 que motivó la spec.
   */
  it('la cuenta de cada lado es la esperada', () => {
    expect(DEL_MOLDE).toEqual([
      'ok #2',
      'ok #3',
      'ok #4',
      'ok #5',
      'NEGOCIO_SIN_CONFIGURAR',
      'SERVICIO_INEXISTENTE',
      'NOMBRE_INVALIDO',
      'SIN_PROPUESTA',
      'SIN_TURNO',
      'TURNO_YA_PASO',
      'CANCELADO #1',
      'CANCELADO #2',
      'DERIVADA',
    ]);
    expect(DEL_MODELO).toEqual([
      'ok #1',
      'ok #6',
      'AGENDA_LLENA',
      'FECHA_FUERA_DE_VENTANA #1',
      'FECHA_FUERA_DE_VENTANA #2',
      'DIA_SIN_ATENCION',
      'SLOT_NO_VALIDO #1',
      'SLOT_NO_VALIDO #2',
      'SLOT_OCUPADO',
      'SE_PISA_CON_EL_SUYO',
      'YA_CONFIRMADO',
      'PROPUESTA_VENCIDA',
      'TURNO_ACTIVO',
      'CUAL_TURNO',
      'TOPE_DE_TURNOS',
      'AVISO_DE_CANCELACION #1',
      'AVISO_DE_CANCELACION #2',
    ]);
    expect(DEL_MOLDE.length + DEL_MODELO.length).toBe(30);
  });

  // `CANCELADO` es el caso que obliga a que la línea pregunte y no consulte una
  // lista: entra por el motivo —el turno dejó de existir— y no por el cargo.
  it('CANCELADO es determinista siempre, con cargo y sin cargo', () => {
    for (const salida of LAS_SALIDAS.CANCELADO) {
      expect(esDeterminista(mensaje(salida))).toBe(true);
    }
    expect(LAS_SALIDAS.CANCELADO).toHaveLength(2);
  });

  /**
   * **Lo que una tabla de códigos no puede decir.** `ok` cae de los dos lados, y
   * no por dos ejecutores distintos: `listar_servicios` solo compone **el mismo
   * código** de los dos lados según cuántos servicios haya —con varios abre la
   * lista interactiva y es determinista, con uno solo es el mensaje del Anexo 3
   * y lo redacta el modelo—. Un `Set` de códigos deterministas (lo que DT-2
   * descartó) tendría que elegir uno de los dos y se equivocaría en el otro.
   */
  it('`ok` cae de los dos lados, y `listar_servicios` solo también', () => {
    const lados = LAS_SALIDAS.ok.map((salida) => esDeterminista(mensaje(salida)));

    expect(lados).toContain(true);
    expect(lados).toContain(false);
    expect(esDeterminista(mensaje(CATALOGO))).toBe(true);
    expect(esDeterminista(mensaje(UN_SERVICIO))).toBe(false);
  });

  /**
   * El código veintiuno, que es D4 entero.
   *
   * Un código que no existe en ningún ejecutor y que lleva botones queda del
   * lado determinista **sin que nadie lo anote en ninguna parte**, porque la
   * línea pregunta por la forma. Con un `Set` de códigos caería del lado del
   * modelo hasta que alguien se acordara de agregarlo, que es el bug que esta
   * decisión evita.
   */
  it('un código veintiuno con botones queda del lado determinista sin que nadie lo anote', () => {
    const inventado: MensajeClasificable = {
      resultado: 'TURNO_MOVIDO',
      botones: [{ id: 'confirmar', titulo: 'Confirmar' }],
      datos: HECHOS_PELADOS,
    };

    expect(Object.keys(LAS_SALIDAS)).not.toContain('TURNO_MOVIDO');
    expect(esDeterminista(inventado)).toBe(true);
  });

  it('y la barrida lo mira igual: con la línea rota, el ficticio también cae', () => {
    const inventado: MensajeClasificable = {
      resultado: 'TURNO_MOVIDO',
      botones: [{ id: 'confirmar', titulo: 'Confirmar' }],
      datos: HECHOS_PELADOS,
    };
    const conElFicticio: Array<[string, MensajeClasificable]> = [
      ...TODOS,
      ['TURNO_MOVIDO', inventado],
    ];

    expect(losQueCaenMal(conElFicticio, () => false)).toContain('TURNO_MOVIDO');
    expect(losQueCaenMal(conElFicticio, esDeterminista)).toEqual([]);
  });
});

/**
 * **El prefijo de la repetición, detrás de la línea** (RF-5.3).
 *
 * El *"Te decía:"* de T52m existe porque el 2026-11-19 dos ciclos llegaron al
 * mismo resultado y el cliente leyó dos veces el mismo texto, letra por letra.
 * RF-5.3 lo deja **solo del lado determinista**, con el argumento de que del
 * lado del modelo no hay repetición literal que tapar: dos redacciones de los
 * mismos hechos no salen iguales.
 *
 * **Lo que este describe contesta es la duda abierta de la spec** —*"¿se borran
 * o se quedan?"*— y la contesta con el dato: se compone cada una de las
 * treinta salidas **dos veces**, la segunda con lo primero ya leído, y se
 * cuenta de qué lado de la línea caen las que se prefijan.
 *
 * **Y `sinRepetir` no se condiciona a la línea, que es la decisión fina de esta
 * tarea.** El prefijo se calcula sobre el molde, y el molde **es** el texto
 * determinista: cuando el mensaje es del lado del modelo, el molde es el piso al
 * que se cae (RF-2.3, RF-3.3), y ahí el que escribe es el código. Condicionarlo
 * a `esDeterminista` reabriría T52m justo en ese camino: la segunda vuelta falla
 * dos ciclos seguidos y el cliente vuelve a leer el mismo texto dos veces. Así
 * que el prefijo queda **detrás** de la línea y no **dentro** de ella.
 */
/**
 * El techo de caracteres de la redacción (R20), medido **acá** porque es acá
 * donde están los treinta moldes.
 *
 * **La propiedad: ningún molde de hoy pasa el techo.** Si uno lo pasara, el
 * código estaría escribiendo algo que a la redacción le estaría prohibido
 * decir, y el molde —que es el piso, RF-2.3— sería ilegal. El número salió de
 * medir esta misma población el 2026-12-09: el más largo de los de entonces tiene
 * **274** caracteres y el más largo de los que caen del lado del modelo, **169**.
 *
 * El test se calcula sobre los moldes y no contra un literal, así que el día que
 * un molde crezca —o que alguien baje el techo— se entera sin que nadie tenga
 * que volver a medir a mano.
 */
describe('el techo de la redacción contra los moldes de hoy (R20)', () => {
  const LARGOS = CON_NOMBRE.map(([nombre, salida]): [string, number] => [
    nombre,
    texto(salida).length,
  ]);

  it.each(LARGOS)('el molde de %s entra en el techo (%i caracteres)', (_nombre, largo) => {
    expect(largo).toBeLessThanOrEqual(TECHO_DE_CARACTERES_DE_LA_REDACCION);
  });

  it('y el techo le deja lugar al más largo que la redacción puede reemplazar', () => {
    const delModelo = CON_NOMBRE.filter(([, salida]) => !esDeterminista(mensaje(salida))).map(
      ([, salida]) => texto(salida).length,
    );

    // Holgura de sobra sobre el molde más largo del lado del modelo: es lo que
    // le deja reaccionar a lo que el cliente trajo antes de ir al trámite
    // (RF-1.3) en vez de obligarla a ser más corta que el código.
    expect(Math.max(...delModelo) * 1.5).toBeLessThan(TECHO_DE_CARACTERES_DE_LA_REDACCION);
  });
});

/**
 * **El molde que crece con los datos** (RF-7.3, A21).
 *
 * El de arriba mide los treinta moldes con **un** turno cada uno, que es lo
 * que la tabla de población trae. `TURNO_ACTIVO` dejó de ser de largo fijo en
 * A21: con varios turnos escribe un renglón por turno, así que es el primer
 * molde cuyo largo depende de **cuántos datos** hay y no sólo del texto. La
 * propiedad de arriba —ninguno pasa el techo— por ahí se podía escapar sin que
 * nadie se enterara.
 *
 * **Lo que el test fija son los dos lados, medidos.** Con cuatro turnos de
 * nombre largo —el peor caso que se puede construir con los servicios del
 * piloto— el molde entra: **318** caracteres. Con cinco, **388**, y ya no: cada
 * renglón pesa unos setenta, así que a partir del quinto el molde pasaría el
 * techo y sería ilegal por la misma razón que dice el docblock de arriba.
 *
 * El test mide los dos y no uno: así, el día que alguien alargue el renglón, se
 * entera por el lado que entra, y el día que alguien suba el techo, por el otro.
 *
 * **Y eso es lo que el tope de A22 tiene que sostener**, que es exactamente la
 * primera duda abierta de RF-7: hoy nada frena a alguien que reserve diez. No
 * es un bug que A21 deja: es la segunda razón por la que el tope hace falta, y
 * acá queda escrita con el número medido en vez de a ojo.
 */
describe('el molde plural y el techo (RF-7.3, A21)', () => {
  // Nombres largos a propósito: es el peor caso, no el del piloto.
  const LARGO = {
    id: 'srv-x',
    nombre: 'Corte de pelo y barba completa',
    precio: 17000,
    duracionMin: 40,
  };

  function conTurnos(cuantos: number): string {
    const turnos = Array.from({ length: cuantos }, (_, i) => ({
      ...TURNO,
      id: `turno-${i}`,
      servicio: LARGO,
    }));

    return texto({ resultado: 'TURNO_ACTIVO', turno: turnos[0], turnos });
  }

  it('con cuatro turnos de nombre largo todavía entra en el techo', () => {
    expect(conTurnos(4).length).toBeLessThanOrEqual(TECHO_DE_CARACTERES_DE_LA_REDACCION);
  });

  it('y con cinco ya no entra: es el numero que el tope de A22 tiene que sostener', () => {
    // **No es una expectativa de que esto esté bien.** Es el límite medido,
    // escrito para que la tarea del tope lo tenga delante en vez de tener que
    // volver a medirlo —y para que, si alguien acorta el renglón, el test
    // avise de que el límite se corrió—.
    expect(conTurnos(5).length).toBeGreaterThan(TECHO_DE_CARACTERES_DE_LA_REDACCION);
  });

  it('y crece con cada turno, que es por qué el tope de A22 lo sostiene', () => {
    // Si esto dejara de crecer, el molde estaría resumiendo y perdiendo datos,
    // que es lo que A21 vino a arreglar.
    expect(conTurnos(3).length).toBeGreaterThan(conTurnos(2).length);
  });
});

/**
 * **El aviso de cancelación tiene dos formas, y la línea las separa** (002,
 * RF-1.2.1, A10).
 *
 * Es la consecuencia más grande de A10 y conviene tenerla escrita en el archivo
 * de la línea, que es donde se decide. Los botones son el término 1: lo que el
 * cliente toca compromete algo, así que el texto tiene que decir exactamente lo
 * que dicen los botones y eso no se delega. Entonces:
 *
 * - **Abriendo la conversación** —sin botones, por el principio 1 de la
 *   constitución— lo **redacta el modelo**, y el monto de la penalidad lo cuida
 *   el guardia de R16. Es el caso que D9 destapó y es el **común**: el cliente
 *   que escribe *"no voy a poder ir"* después de dos días de silencio.
 * - **En medio de la charla** —con botones— lo **escribe el código**.
 *
 * Las dos tienen que ofrecer las dos salidas, y de eso se encarga A9: el molde
 * las dice y los hechos las respaldan. Sin A9, esta partición hubiera dejado la
 * mitad de los avisos ofreciendo una sola.
 */
describe('las dos formas del aviso de cancelación (002, RF-1.2.1, A10)', () => {
  const EL_AVISO = { resultado: 'AVISO_DE_CANCELACION', turno: TURNO, penalidad: PENALIDAD };

  /** El mismo aviso, en medio de una conversación que ya venía. */
  function enCurso(): MensajeClasificable {
    return componer(EL_AVISO as SalidaDeUnEjecutor, {
      ...CONTEXTO,
      ultimoQueLeyoElCliente: 'Tenés Corte de pelo el sábado a las 09:20.',
    });
  }

  it('abriendo la conversación no lleva botones y lo redacta el modelo', () => {
    const abriendo = mensaje(EL_AVISO);

    expect(abriendo.botones).toBeUndefined();
    expect(esDeterminista(abriendo)).toBe(false);
  });

  it('en medio de la charla lleva botones, y por eso lo escribe el código', () => {
    const conBotones = enCurso();

    expect(conBotones.botones).toHaveLength(2);
    expect(esDeterminista(conBotones)).toBe(true);
  });

  it('lo que lo mueve de lado son los botones y no el código de resultado', () => {
    // La línea no tiene una tabla de códigos (DT-2): el mismo
    // `AVISO_DE_CANCELACION` cae de los dos lados según qué trae el mensaje. Es
    // el mismo caso que `ok` con uno o varios servicios.
    expect(mensaje(EL_AVISO).resultado).toBe(enCurso().resultado);
    expect(esDeterminista(mensaje(EL_AVISO))).not.toBe(esDeterminista(enCurso()));
  });

  it('y los hechos son los mismos de los dos lados: el monto viaja igual', () => {
    // Que el código lo escriba no es motivo para dejar de respaldarlo: el día
    // que el aviso con botones vuelva al modelo, los hechos ya están.
    expect(enCurso().datos).toEqual(mensaje(EL_AVISO).datos);
    expect(enCurso().datos?.penalidad?.montoEnPesos).toBe('$8.500');
  });

  it('las dos salidas están en el texto de las dos formas (RNF-5)', () => {
    for (const compuesto of [mensaje(EL_AVISO), enCurso()]) {
      expect(compuesto.datos?.sePuedeMover).toBe(true);
      expect(compuesto.datos?.moverCuestaLoMismo).toBe(true);
    }
  });
});

describe('el prefijo de la repetición, detrás de la línea (RF-5.3)', () => {
  /** El mismo mensaje dos veces: la segunda con el primero ya leído. */
  function repetido(salida: SalidaDeUnEjecutor): MensajeAlCliente {
    const primera = componer(salida, CONTEXTO);

    return componer(salida, { ...CONTEXTO, ultimoQueLeyoElCliente: primera.texto });
  }

  function sePrefija(salida: SalidaDeUnEjecutor): boolean {
    return repetido(salida).texto.startsWith(PREFIJO_DE_LA_REPETICION);
  }

  const SE_PREFIJAN = CON_NOMBRE.filter(([, salida]) => sePrefija(salida)).map(
    ([nombre]) => nombre,
  );

  const DEL_MOLDE_Y_CON_PREFIJO = CON_NOMBRE.filter(
    ([, salida]) => sePrefija(salida) && esDeterminista(repetido(salida)),
  ).map(([nombre]) => nombre);

  // `componer` es pura, así que el mismo contexto compone el mismo texto: los
  // treinta se repiten letra por letra y el prefijo les aplica a todos. Es
  // lo que ya decía la cura de T52m —*"también tapa los textos con datos
  // adentro"*— ahora medido sobre los veintiún códigos.
  it('los treinta moldes se repiten letra por letra, así que el prefijo les aplica a todos', () => {
    expect(SE_PREFIJAN).toHaveLength(30);
  });

  /**
   * **La duda abierta, contestada: `sinRepetir` se queda.**
   *
   * Del lado determinista el prefijo aparece en **quince** de los treinta,
   * así que no es código muerto y no se borra. La spec lo dejaba atado a este
   * dato: *"si del lado determinista tampoco aparecen nunca, el código se va"*.
   *
   * **Eran trece hasta A10**, y los dos que entraron son los dos avisos de
   * cancelación. No es casualidad: un mensaje repetido es, por definición, un
   * mensaje que no abre la conversación —el cliente ya leyó el primero—, así
   * que el aviso repetido **siempre** lleva botones y siempre cae del lado del
   * código. Es el mismo dato visto dos veces.
   */
  it('y quince son del lado del molde, así que `sinRepetir` no es código muerto', () => {
    expect(DEL_MOLDE_Y_CON_PREFIJO).toHaveLength(15);
    expect(DEL_MOLDE_Y_CON_PREFIJO).toContain('SIN_TURNO');
    expect(DEL_MOLDE_Y_CON_PREFIJO).toContain('AVISO_DE_CANCELACION #1');
  });

  // El caso que creó el prefijo: `hola` y `tengo turno?` se juntaron, los dos
  // ciclos llegaron a `SIN_TURNO` y el cliente leyó el mismo texto dos veces.
  // Ese código cae del lado del molde por el término 4 —no trae un solo hecho—,
  // así que la cura sigue cubriendo el caso que la motivó.
  it('el caso que lo creó sigue del lado del molde: dos SIN_TURNO seguidos', () => {
    const sinTurno = LAS_SALIDAS.SIN_TURNO[0];

    expect(sePrefija(sinTurno)).toBe(true);
    expect(esDeterminista(repetido(sinTurno))).toBe(true);
  });

  /**
   * **El prefijo no puede aparecer en un mensaje que redactó el modelo**, y lo
   * que lo garantiza es dónde vive: en `texto` y en ningún otro campo.
   *
   * La segunda vuelta recibe **los hechos** (R19) y devuelve un borrador que
   * reemplaza `texto` entero (R20). Si el prefijo viajara en los hechos, el
   * modelo podría copiarlo de ahí y el *"Te decía:"* saldría sobre un texto que
   * nadie repitió. No viaja, y esto lo fija sobre las treinta.
   */
  it('no viaja en los hechos de ninguna de las treinta', () => {
    for (const [nombre, salida] of CON_NOMBRE) {
      const compuesto = repetido(salida);

      expect(compuesto.texto, `${nombre} no se prefijó`).toContain(PREFIJO_DE_LA_REPETICION);
      expect(
        JSON.stringify(compuesto.datos ?? {}),
        `${nombre} filtra el prefijo a los hechos`,
      ).not.toContain(PREFIJO_DE_LA_REPETICION);
    }
  });

  it('ni en la lista, los botones, la tarjeta o el aviso al barbero', () => {
    for (const [nombre, salida] of CON_NOMBRE) {
      const { lista, botones, contacto, datos, aviso } = repetido(salida);

      expect(
        JSON.stringify({ lista, botones, contacto, datos, aviso }),
        `${nombre} lleva el prefijo fuera del texto`,
      ).not.toContain(PREFIJO_DE_LA_REPETICION);
    }
  });

  // Lo que R20 va a hacer cuando la segunda vuelta contesta: el borrador
  // reemplaza `texto` y nada más. El prefijo se va con él **sin que nadie tenga
  // que acordarse de sacarlo**, y los hechos quedan intactos para el guardia.
  it('un borrador reemplaza el texto entero, así que el prefijo se va con él', () => {
    const molde = repetido(LAS_SALIDAS.TURNO_ACTIVO[0]);
    const redactado: MensajeAlCliente = {
      ...molde,
      texto: 'Sí, tenés el corte el sábado a las 09:20.',
    };

    expect(molde.texto).toContain(PREFIJO_DE_LA_REPETICION);
    expect(JSON.stringify(redactado)).not.toContain(PREFIJO_DE_LA_REPETICION);
    expect(redactado.datos).toEqual(molde.datos);
  });

  // La línea no lee el texto (R13), así que el prefijo no puede mover a nadie
  // de lado. Vale la pena fijarlo: si alguna vez se clasificara por lo que el
  // mensaje dice, un *"Te decía:"* adelante cambiaría la clasificación del mismo
  // mensaje según si se repitió o no.
  //
  // **El contra-ejemplo lleva algo leído y no `null`, y desde A10 eso importa.**
  // `ultimoQueLeyoElCliente` decide dos cosas a la vez: si el texto se prefija y
  // si el aviso abre la conversación (RF-1.2.1). Comparando contra `null`
  // estaríamos midiendo los botones y no el prefijo, que es lo único que este
  // test quiere aislar.
  it('y no mueve a nadie de lado, porque la línea no lee el texto', () => {
    const OTRA_COSA = 'Dale, Corte + barba. ¿Qué día y a qué hora te viene bien?';

    for (const [nombre, salida] of CON_NOMBRE) {
      const sinPrefijo = componer(salida, { ...CONTEXTO, ultimoQueLeyoElCliente: OTRA_COSA });

      expect(sinPrefijo.texto, `${nombre} se prefijó de más`).not.toContain(
        PREFIJO_DE_LA_REPETICION,
      );
      expect(esDeterminista(repetido(salida)), nombre).toBe(esDeterminista(sinPrefijo));
    }
  });
});
