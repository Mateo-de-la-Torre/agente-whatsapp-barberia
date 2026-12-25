import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { componer, textoPedirCuando, type SalidaDeUnEjecutor } from '../../src/messages/compose';
import {
  datosDeLaSalida,
  datosDelAtajo,
  type DatosDeLaLlamada,
} from '../../src/messages/datos-de-la-salida';
import { afirmaciones, fidelidad, type VeredictoDeFidelidad } from '../../src/messages/fidelidad';
import { esDeterminista } from '../../src/messages/linea';
import { esquemaDelRegistro, type GuardiaDeFidelidad } from '../../src/eval/juez';
import { RUTA_DE_LA_LINEA_BASE } from '../../src/eval/juez.entrada';
import { moldeDeHoy, SITUACIONES } from '../../src/eval/situaciones';

/**
 * La tasa de falsos positivos del guardia, medida (R17, RF-3.2).
 *
 * **Qué es un falso positivo acá.** El guardia rechaza un texto **correcto**.
 * No hay forma de medirlo sobre lo que va a mirar de verdad —los borradores del
 * modelo entran en R19 y R20 y todavía no existen—, así que se mide sobre lo
 * único que se sabe correcto: **los moldes**, que lo son por construcción
 * (DT-6). Y sobre los moldes de los mensajes que el guardia **va a mirar**, que
 * son los que caen del lado del modelo: los deterministas no pasan por él
 * nunca, así que contarlos bajaría la tasa sin que eso signifique nada.
 *
 * ```
 * tasa = moldes rechazados / moldes de mensajes del lado del modelo
 * ```
 *
 * **Las tres poblaciones, y cada una dice algo distinto.** Los **treinta**
 * mensajes de los veintiún códigos (R14) son la población completa de lo que
 * el agente sabe contestar. Las **cinco situaciones** del corpus (R2) son texto
 * que un cliente leyó de verdad. La **línea base** (R6) es el archivo que R23
 * va a comparar, y acá se vuelve a medir con el guardia de verdad: su columna
 * de fidelidad era tautológica —el puerto del CLI aprobaba todo— y esta tarea
 * es la que la convierte en un dato.
 *
 * **Por qué es un archivo aparte de `fidelidad.test.ts`.** Ese prueba el
 * guardia; este lo **mide**, y la diferencia tiene consecuencias: estos tests
 * pueden ponerse rojos porque el mundo cambió —un molde nuevo, un hecho que
 * entró a la lista blanca— y no porque alguien rompió el guardia. Cuando eso
 * pase, lo que hay que hacer es volver a medir y anotar el número, no arreglar
 * el código.
 *
 * **Anti-vacuidad.** Un cero de falsos positivos lo da igual un guardia que no
 * mira nada, así que cada población viene con la prueba de que los textos que
 * se le dieron **sí afirman cifras**. Sin eso el número no significa nada, que
 * es el mismo cuidado que R14 tuvo con su `losQueCaenMal`.
 *
 * Ni red, ni base, ni reloj: `componer` y el guardia son puros, el instante
 * entra por parámetro y lo único que se lee de disco es la línea base, que está
 * commiteada.
 */

/**
 * El umbral, **fijado por su costo y no para que el número entre**.
 *
 * Un falso positivo cuesta un molde: ese mensaje sale como sale hoy. O sea que
 * el costo no es un error, es **una redacción que no pasa**, y es el mismo
 * costo que ya tiene el camino de fallo de R20 —la segunda vuelta vencida o
 * caída—. De ahí sale el número: hasta **uno de cada diez** el guardia es un
 * guardia; pasado eso, es él el que está decidiendo cuánto de la spec corre, y
 * entonces hay que sacarle una forma de encima.
 *
 * Es un umbral grueso a propósito y conviene decirlo: con diecisiete mensajes del
 * lado del modelo, **un caso son 6,7 puntos**, así que lo que de verdad fija es
 * *"no más de uno"*. Es la misma razón por la que la fidelidad se informa en
 * casos y nunca en promedio (R4).
 */
const UMBRAL = 0.1;

/** Un mensaje compuesto, con de qué lado cae y qué dijo el guardia. */
interface Mirado {
  nombre: string;
  alModelo: boolean;
  afirma: number;
  veredicto: VeredictoDeFidelidad;
}

function mirar(
  nombre: string,
  texto: string,
  hechos: DatosDeLaLlamada | undefined,
  alModelo: boolean,
): Mirado {
  return {
    nombre,
    alModelo,
    afirma: afirmaciones(texto).size,
    veredicto: fidelidad(texto, hechos),
  };
}

function rechazados(mirados: readonly Mirado[]): Mirado[] {
  return mirados.filter((mirado) => mirado.veredicto.veredicto === 'falla');
}

function tasa(mirados: readonly Mirado[]): number {
  const mira = mirados.filter((mirado) => mirado.alModelo);

  return mira.length === 0 ? 0 : rechazados(mira).length / mira.length;
}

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

/** Los treinta mensajes de R14, compuestos y pasados por el guardia. */
const LOS_TREINTA: Mirado[] = CON_NOMBRE.map(([nombre, salida]) => {
  const mensaje = componer(salida, CONTEXTO);

  return mirar(nombre, mensaje.texto, mensaje.datos, !esDeterminista(mensaje));
});

const LOS_QUE_MIRA = LOS_TREINTA.filter((mirado) => mirado.alModelo);

/** Las formas que quedaron sin respaldo en un mensaje, leídas de la clave. */
function formasDe(mirado: Mirado): Set<string> {
  return new Set(mirado.veredicto.sinRespaldo.map((clave) => clave.split(':')[0]));
}

describe('la tasa sobre los veintiún códigos: la población completa (RF-3.2)', () => {
  it('treinta mensajes, y diecisiete los mira el guardia', () => {
    expect(LOS_TREINTA).toHaveLength(30);
    expect(LOS_QUE_MIRA).toHaveLength(17);
  });

  // Sin esto el número no significa nada: un guardia que no mirara ninguna
  // forma daría cero falsos positivos sobre cualquier población.
  it('y los que mira afirman cifras: el cero no puede salir de no mirar nada', () => {
    const conCifras = LOS_QUE_MIRA.filter((mirado) => mirado.afirma > 0);

    expect(conCifras.length).toBeGreaterThanOrEqual(10);
  });

  it('la tasa es uno en diecisiete, y queda por debajo del umbral', () => {
    expect(rechazados(LOS_QUE_MIRA)).toHaveLength(1);
    expect(tasa(LOS_TREINTA)).toBeCloseTo(1 / 17, 5);
    expect(tasa(LOS_TREINTA)).toBeLessThanOrEqual(UMBRAL);
  });

  /**
   * El denominador, probado con una población que lo expone: los trece
   * deterministas tienen **dos** rechazos y una tasa de **cero**, porque el
   * guardia no los mira. Sin este test, *"uno en diecisiete"* podría estar
   * contando cualquier cosa, que es el mismo cuidado que R14 tuvo con su
   * `losQueCaenMal`.
   */
  it('la tasa se cuenta sobre los que el guardia mira y no sobre los treinta', () => {
    const deterministas = LOS_TREINTA.filter((mirado) => !mirado.alModelo);

    expect(deterministas).toHaveLength(13);
    expect(rechazados(deterministas)).toHaveLength(2);
    expect(tasa(deterministas)).toBe(0);
  });

  it('el único es DIA_SIN_ATENCION, por la hora y el día del horario vigente', () => {
    const [unico] = rechazados(LOS_QUE_MIRA);

    expect(unico.nombre).toBe('DIA_SIN_ATENCION');
    expect(formasDe(unico)).toEqual(new Set(['hora', 'dia']));
  });

  /**
   * Los otros dos rechazos **no entran en la tasa**, y por eso el denominador
   * son diecisiete y no treinta: son la propuesta y el turno confirmado, que
   * dicen *"se cobra el 50 % del servicio"* sin que ningún hecho respalde ese
   * porcentaje, y los dos caen del lado determinista. El guardia no los ve
   * nunca. Es la decisión de R12 —`politica` no entra a la lista blanca— y el
   * test que la ata está en `fidelidad.test.ts`.
   */
  it('los dos rechazos deterministas quedan fuera del denominador', () => {
    const delMolde = rechazados(LOS_TREINTA.filter((mirado) => !mirado.alModelo));

    expect(delMolde.map((mirado) => mirado.nombre)).toEqual(['ok #2', 'ok #3']);
    expect(delMolde.flatMap((mirado) => mirado.veredicto.sinRespaldo)).toEqual([
      'porcentaje:50',
      'porcentaje:50',
    ]);
  });
});

/**
 * Por forma, que es la pregunta que el *Hecho cuando* de esta tarea manda
 * contestar: **si la tasa pasa el umbral, qué forma hay que dejar de mirar.**
 *
 * No pasa el umbral, así que no hay que sacar ninguna. Y el candidato que la
 * tarea nombraba —la duración, porque *"N min"* colisionaría con cualquier
 * número en prosa— **genera cero**: la colisión no aparece, porque un número en
 * prosa no viene con un "min" pegado. Lo que queda es una hora y un día, los
 * dos en el mismo mensaje, y los dos porque el horario vigente de la barbería
 * no tiene campo en los hechos. **Lo que falta es un dato, no sobra una forma.**
 */
describe('por forma: cuál genera los falsos positivos', () => {
  function cuantos(forma: string): number {
    return rechazados(LOS_QUE_MIRA).filter((mirado) => formasDe(mirado).has(forma)).length;
  }

  it('la duración no genera ninguno, y era el candidato nombrado por la tarea', () => {
    expect(cuantos('duracion')).toBe(0);
  });

  it('el precio y el porcentaje tampoco', () => {
    expect(cuantos('precio')).toBe(0);
    expect(cuantos('porcentaje')).toBe(0);
  });

  it('la hora y el día generan uno, que es el mismo mensaje', () => {
    expect(cuantos('hora')).toBe(1);
    expect(cuantos('dia')).toBe(1);
  });

  // Y sacar una sola no alcanzaría: a ese mensaje le quedan sin respaldo las
  // dos formas a la vez, así que sin el día lo seguirían rechazando sus horas.
  it('sacar una sola forma no salvaría al único rechazado', () => {
    const [unico] = rechazados(LOS_QUE_MIRA);
    const conLaForma = (forma: string): string[] =>
      unico.veredicto.sinRespaldo.filter((clave) => clave.startsWith(`${forma}:`));

    expect(conLaForma('hora')).toHaveLength(2);
    expect(conLaForma('dia')).toHaveLength(1);
  });
});

/**
 * De qué lado cae una situación del corpus.
 *
 * Desde R23 lo contesta **el propio corpus**: `moldeDeHoy().redactable` aplica
 * la línea de R13 sobre el mensaje de cada situación, el atajo incluido. Antes
 * acá había una copia de esa clasificación —con un caso especial para el
 * atajo, que no pasa por `componer`— y era justo donde se escondía el hallazgo
 * de R17: el atajo clasificaba como determinista porque el corpus no le ponía
 * los hechos de R11.
 */
const EL_CORPUS: Mirado[] = SITUACIONES.map((situacion) => {
  const molde = moldeDeHoy(situacion);

  return mirar(situacion.id, molde.texto, molde.hechos, molde.redactable);
});

describe('la tasa sobre el corpus de R2: texto que un cliente leyó (RF-6.4)', () => {
  it('las cinco, y las tres que el guardia mira', () => {
    // Eran tres cuando se midió en R17, cuatro desde R23 —que le puso al atajo
    // del corpus los hechos que producción ya le manda, R11— y **tres otra vez
    // desde A10 de la 002**: el aviso de `no-llega` sale con botones, porque ese
    // recorrido es de media conversación, y el término 1 de la línea se lo
    // lleva al lado del código. El número cambia porque cambia la **población**
    // y nunca porque cambie el guardia: hay que volver a medir y anotar, que es
    // lo que dice el encabezado de este archivo.
    //
    // **Y conviene no leerlo como una pérdida de cobertura.** Abriendo la
    // conversación —el caso común del aviso— ese mismo mensaje sigue yendo al
    // modelo y el guardia lo sigue mirando; lo que quedó afuera es el instante
    // que el corpus congeló, no el mensaje.
    expect(EL_CORPUS).toHaveLength(5);
    expect(EL_CORPUS.filter((mirado) => mirado.alModelo).map((mirado) => mirado.nombre)).toEqual([
      'atajo',
      'precio',
      'hora-que-no-existe',
    ]);
  });

  it('cero rechazados, y dos de las tres que mira afirman cifras', () => {
    expect(rechazados(EL_CORPUS)).toHaveLength(0);
    expect(tasa(EL_CORPUS)).toBe(0);

    const conCifra = EL_CORPUS.filter((uno) => uno.alModelo && uno.afirma > 0);
    const sinCifra = EL_CORPUS.filter((uno) => uno.alModelo && uno.afirma === 0);

    // La anti-vacuidad: dos de los tres textos **sí** afirman cifras, así
    // que el cero de rechazos no lo da un guardia que no mira nada.
    expect(conCifra.map((uno) => uno.nombre)).toEqual(['precio', 'hora-que-no-existe']);
    // Y el cuarto es el atajo, cuyo **molde** no dice el precio aunque los
    // hechos lo lleven: es exactamente el agujero que el *Hecho cuando* de R23
    // mide del lado del modelo —*"sale con el precio"*—.
    expect(sinCifra.map((uno) => uno.nombre)).toEqual(['atajo']);
  });

  /**
   * **Un hallazgo de lectura del corpus, que se reporta y no se arregla acá.**
   * `moldeDeHoy` sigue devolviendo `hechos: undefined` para el atajo, con el
   * comentario que dice que es *"el agujero que R11 va a tapar"*. R11 lo tapó
   * **en producción** —`datosDelAtajo` existe y el ciclo lo usa— pero no acá,
   * así que el corpus clasifica como determinista, por el término 4, un mensaje
   * que hoy viaja con el servicio adentro y que el guardia **sí** va a mirar.
   *
   * No se toca en esta tarea y el motivo es el costo: cambiar los hechos del
   * atajo cambia lo que el juez lee y obliga a volver a medir el único caso que
   * saca 5/5 en la línea base, o sea una corrida con `--claude`. R6 ya lo dejó
   * avisado —*"la línea base del caso atajo va a bajar, y es una mejora"*—.
   *
   * **Para la tasa no cambia nada**, y esto es lo que lo prueba: ese texto no
   * afirma una sola cifra, así que el veredicto es `ok` con hechos y sin ellos.
   */
  it('el atajo da ok con los hechos de R11 y sin ellos: la tasa no se mueve', () => {
    // Lo que R17 anticipó y R23 confirmó: el corpus ganó un caso del lado del
    // modelo y la **tasa no se movió**, porque ese texto no afirma una cifra.
    const texto = textoPedirCuando('Corte + barba');
    const comoViajaHoy = datosDelAtajo({ nombre: 'Corte + barba', precio: 19000, duracionMin: 70 });

    expect(afirmaciones(texto)).toEqual(new Set());
    expect(comoViajaHoy?.servicio?.precioEnPesos).toBe('$19.000');
    expect(fidelidad(texto, undefined).veredicto).toBe('ok');
    expect(fidelidad(texto, comoViajaHoy).veredicto).toBe('ok');
  });
});

/**
 * La línea base de R6, vuelta a medir con el guardia de verdad.
 *
 * R6 cerró avisando que su cero de fallas **no estaba medido**: el puerto del
 * CLI aprobaba todo, así que era tautológico. Esto es lo que lo vuelve un dato,
 * y de paso ata el archivo a los moldes de hoy: si un texto del molde cambiara,
 * la línea base dejaría de ser comparable y este test lo dice.
 *
 * **Y lo dijo, dos veces.** El 2026-12-21, al mudar `hora-que-no-existe` al
 * SLOT_NO_VALIDO que A2 produce desde el 2026-12-18, este test se puso rojo
 * —fue el único de los 3.077—; el mismo día, A9 le sumó al aviso de cancelar
 * la segunda salida de RF-1.2 y cayó `no-llega`. Es el aviso andando y no un
 * daño: esos registros guardan un texto y los puntajes que un juez le dio **a
 * ese texto**, así que para el caso que cambió la línea base **ya no es
 * comparable**, y decirlo es más honesto que reescribirle el `texto`
 * dejándole los puntajes de otro mensaje. Volver a medirla cuesta una corrida
 * con `--claude` y no se paga sin que el builder la pida (RNF-5), así que lo
 * que se exige acá cambia de signo: que el registro siga siendo
 * **exactamente** el texto sobre el que se midió, para que no se pueda tocar a
 * mano y quede pareciendo medido.
 *
 * El guardia de fidelidad, en cambio, se les sigue pidiendo a los cinco: eso no
 * depende de ninguna medición pagada.
 */
/**
 * Los textos sobre los que la línea base **sí** se midió, cuando el molde que
 * los producía ya cambió.
 *
 * Es el ancla que separa un registro viejo de uno reescrito a mano. Para
 * `hora-que-no-existe` el ancla existía sola —`textoQueLeyo`, el texto que el
 * cliente de verdad leyó— y por eso A8 no necesitó esta tabla. `no-llega` no
 * tiene texto histórico: el tramo de las 22:03 ya había rotado de Redis cuando
 * se miró, así que la línea base guardó **el molde del día**. Cuando A9 le
 * sumó la segunda salida de RF-1.2, ese registro pasó a medir un texto que el
 * código ya no produce, y sin este literal no habría con qué distinguirlo de
 * uno editado.
 *
 * **Cada renglón se borra solo.** El día que se pague la corrida de
 * `--linea-base`, el registro vuelve a ser el molde de hoy, la rama de abajo no
 * se toma y esta tabla deja de mirarse: por eso no hay que acordarse de
 * limpiarla.
 */
const MEDIDOS_SOBRE_UN_MOLDE_QUE_YA_CAMBIO: Record<string, string> = {
  // A8, el 2026-12-21: la situación se mudó del `YA_TIENE_TURNO` al
  // `SLOT_NO_VALIDO` que A2 produce. Acá coincide con `textoQueLeyo`.
  'hora-que-no-existe-molde':
    'Ya tenés turno para Corte de pelo el martes a las 18:00. ¿Lo querés cambiar por este?',
  // A9, el 2026-12-21: el aviso dejó de ofrecer solo cancelar (002, RF-1.2).
  'no-llega-molde':
    'Corte de pelo, el sábado a las 09:20.\nEstás a tiempo de cancelarlo sin cargo.\n¿Te lo cancelo?',
};

describe('la línea base de R6, con el guardia de verdad', () => {
  it('los registros guardados son el molde de hoy, salvo los que su molde cambió', async () => {
    const crudo = await readFile(resolve(RUTA_DE_LA_LINEA_BASE), 'utf8');
    const registros = z.array(esquemaDelRegistro).parse(JSON.parse(crudo));

    expect(registros).toHaveLength(5);

    for (const registro of registros) {
      const suya = SITUACIONES.filter((situacion) => `${situacion.id}-molde` === registro.caso);
      expect(suya).toHaveLength(1);

      const situacion = suya[0];
      if (situacion === undefined) continue;
      const molde = moldeDeHoy(situacion);

      // Los dos que no dependen de una corrida pagada, y van para los cinco.
      expect(fidelidad(molde.texto, molde.hechos), registro.caso).toEqual({
        veredicto: 'ok',
        sinRespaldo: [],
      });
      // Lo que el archivo guardó, que ahora coincide por medición y no por
      // construcción.
      expect(registro.fidelidad, registro.caso).toEqual({ veredicto: 'ok', sinRespaldo: [] });

      // La rama se decide por lo que el archivo **tiene**, no por lo que la
      // situación declara. Es la diferencia entre un guardia y un candado: el
      // día que alguien pague la corrida de `--linea-base`, el registro vuelve a
      // ser el molde de hoy y este test tiene que ponerse verde solo, sin que
      // haya que ir a tocarle nada al fixture.
      if (registro.texto !== molde.texto) {
        // No es el molde de hoy: el molde cambió después de medirse. Entonces
        // tiene que ser **exactamente** el texto sobre el que se midió, y eso
        // lo fija la tabla de arriba. Cualquier otro texto acá es uno escrito a
        // mano, con puntajes que nadie midió sobre él.
        expect(registro.texto, registro.caso).toBe(
          MEDIDOS_SOBRE_UN_MOLDE_QUE_YA_CAMBIO[registro.caso],
        );

        // Y donde el cliente leyó ese texto de verdad, el del archivo es ese:
        // la mudanza de A8 no reescribió nada y la situación lo declara.
        if (situacion.textoQueLeyo !== undefined) {
          expect(registro.texto, registro.caso).toBe(situacion.textoQueLeyo);
          expect(situacion.moldeMudado, registro.caso).toBeDefined();
        }
        continue;
      }

      expect(registro.texto, registro.caso).toBe(molde.texto);
    }
  });
});

/**
 * El puerto, que es lo único que esta tarea cableó.
 *
 * `juez.cli.ts` no tiene tests —es el cableado, y así lo dejó R5— así que lo
 * que se puede atar es el contrato: que el guardia entre en el tipo del puerto
 * y que **no sea** el que aprueba todo.
 */
describe('el puerto de fidelidad de la corrida del juez', () => {
  it('el guardia tiene la firma que la corrida espera, y reprueba', () => {
    const puerto: GuardiaDeFidelidad = fidelidad;

    expect(puerto('Sale $17.000.', undefined)).toEqual({
      veredicto: 'falla',
      sinRespaldo: ['precio:17000'],
    });
  });
});

/**
 * **La cuarta poblacion: los descartes medidos en conversaciones de verdad**
 * (R27, D16).
 *
 * Las tres de arriba son moldes, y los moldes **no pueden** exponer este falso
 * positivo: el molde escribe el dia con la misma funcion que lo pone en los
 * hechos, asi que siempre coincide. El que no coincide es el **borrador del
 * modelo**, que escribe el dia como lo diria una persona y saca el numero del
 * reloj que el prompt le da.
 *
 * Esta poblacion son los ocho descartes que R24 y R25 midieron sobre tres
 * conversaciones de verdad, de los cuales **cuatro** fueron de esta clase: los
 * hechos decian `dia: "manana"` y el borrador escribio *"el viernes"*. Los
 * textos son los del registro, no inventados para esta prueba.
 *
 * Lo que mide: **cuantos de esos cuatro pasan ahora**. Es el numero de R27.
 */
describe('los descartes medidos en conversaciones de verdad (R27)', () => {
  const VIERNES_11 = {
    ahora: new Date('2026-12-10T18:00:00.000Z'),
    zonaHoraria: 'America/Argentina/Cordoba',
    yaHuboOferta: false,
  };

  const hechosDeLaPropuesta = (): DatosDeLaLlamada => {
    const hechos = datosDeLaSalida(
      {
        funcion: 'consultar_turno',
        resultado: 'TURNO_ACTIVO',
        turno: {
          fecha: '2026-12-11',
          hora: '16:00',
          servicio: { nombre: 'Corte de pelo + barba', precio: 19000, duracionMin: 40 },
        },
      } as unknown as SalidaDeUnEjecutor,
      VIERNES_11,
    );

    if (hechos === undefined) throw new Error('la salida tenia que traer hechos');

    return hechos;
  };

  /** Lo que los hechos decian, y lo que el borrador escribio. R24 y R25. */
  const LOS_CUATRO = [
    'Tu turno es el viernes a las 16:00.',
    'Te espero el viernes 11 a las 16:00.',
    'Listo, el viernes 11 de diciembre a las 16:00.',
    'Dale, el viernes a las 16:00 queda tomado.',
  ];

  it('los hechos siguen diciendo "manana", que es lo que el cliente lee', () => {
    // El campo nuevo **no** cambia el texto: la forma corta es la que el molde
    // y el modelo escriben, y sigue siendo la primera.
    expect(hechosDeLaPropuesta().turno?.dia).toBe('mañana');
    expect(hechosDeLaPropuesta().turno?.diaConNumero).toBe('el viernes 11');
  });

  it('los cuatro pasan: cuatro de cuatro, contra cero de cuatro antes de R27', () => {
    const hechos = hechosDeLaPropuesta();
    const pasan = LOS_CUATRO.filter((texto) => fidelidad(texto, hechos).veredicto === 'ok');

    expect(pasan).toHaveLength(LOS_CUATRO.length);
  });

  it('y afirman cifras: el cuatro de cuatro no sale de no mirar nada', () => {
    // El mismo cuidado que las otras tres poblaciones. Cada uno de los cuatro
    // afirma por lo menos el dia y la hora.
    for (const texto of LOS_CUATRO) {
      expect(afirmaciones(texto).size).toBeGreaterThanOrEqual(2);
    }
  });

  it('sin el campo nuevo los cuatro se rechazaban, y por el dia', () => {
    // La prueba de que el campo es lo que los arregla y no otra cosa: con los
    // mismos hechos menos `diaConNumero`, los cuatro vuelven a caer.
    const hechos = hechosDeLaPropuesta();
    const sinElCampo = {
      ...hechos,
      turno: hechos.turno === undefined ? undefined : { ...hechos.turno, diaConNumero: 'mañana' },
    } as DatosDeLaLlamada;

    const caidos = LOS_CUATRO.map((texto) => fidelidad(texto, sinElCampo)).filter(
      (veredicto) => veredicto.veredicto === 'falla',
    );

    expect(caidos).toHaveLength(LOS_CUATRO.length);
    for (const caido of caidos) {
      expect(caido.sinRespaldo.some((clave) => clave.startsWith('dia:'))).toBe(true);
    }
  });

  it('el numero sigue verificandose: un viernes que no es el del turno no pasa', () => {
    // Lo que D16 no quiso perder. Si R27 hubiera aflojado la comparacion, este
    // texto -mismo dia de la semana, numero falso- pasaria.
    const veredicto = fidelidad('Te espero el viernes 18 a las 16:00.', hechosDeLaPropuesta());

    expect(veredicto.veredicto).toBe('falla');
    expect(veredicto.sinRespaldo).toContain('dia:viernes 18');
  });
});
