import { describe, expect, it } from 'vitest';
import { componer, type SalidaDeUnEjecutor } from '../../src/messages/compose';
import {
  esDeterminista,
  FALLOS_DE_LA_PRIMERA_VUELTA,
  type MensajeClasificable,
} from '../../src/messages/linea';
import { RESULTADO_ARGUMENTOS_INVALIDOS } from '../../src/agent/executors';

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
 * **Lo que este archivo no hace:** recorrer los dieciocho códigos. Eso es R14,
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

const PROPUESTA = {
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

const CONFIRMADO = {
  resultado: 'ok',
  turno: { ...TURNO, politica: LA_POLITICA },
  pedirNombre: false,
};

const EL_NOMBRE = { resultado: 'ok', nombre: 'Mateo' };

const DERIVADA = {
  resultado: 'DERIVADA',
  hasta: new Date('2026-11-22T01:00:00.000Z'),
  motivo: 'pidió hablar con una persona',
  telefonoDelBarbero: '+5493411111111',
  nombreDelBarbero: 'Nico',
  cliente: { nombre: 'Carlos Pérez', telefono: '5493415551234' },
};

/** El catálogo entero: dos servicios, así que abre la lista interactiva. */
const CATALOGO = { resultado: 'ok', servicios: EN_EL_CATALOGO, ofrecerDia: false };

/** El de un servicio solo, que es el caso del Anexo 3: dice el precio y no abre lista. */
const UN_SERVICIO = {
  resultado: 'ok',
  servicios: [EN_EL_CATALOGO[1]],
  ofrecerDia: true,
};

const LAS_ONCE = {
  inicio: new Date('2026-11-24T14:00:00.000Z'),
  fecha: '2026-11-24',
  hora: '11:00',
};

const CON_HORARIOS = {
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
    const activo = mensaje({ resultado: 'TURNO_ACTIVO', turno: TURNO });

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
   * cuenta de los dos lados sobre los dieciocho códigos la fija R14.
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
    ['TURNO_ACTIVO', { resultado: 'TURNO_ACTIVO', turno: TURNO }],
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
 * **No son los dieciocho códigos**: eso es R14, y es la verificación que RF-2.2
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
