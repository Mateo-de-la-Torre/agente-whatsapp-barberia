import {
  componer,
  textoPedirCuando,
  type ContextoDelTexto,
  type SalidaDeUnEjecutor,
} from '../messages/compose';
import type { BarberiaDelPrompt, ServicioDelPrompt } from '../agent/systemPrompt';
import { datosDelAtajo } from '../messages/datos-de-la-salida';
import { esDeterminista } from '../messages/linea';
import type { DatosDeLaLlamada } from '../messages/datos-de-la-salida';

/**
 * Las cinco situaciones con que se mide el tono (R2, spec 007 RF-6.4 y D13).
 *
 * Son **datos y nada más**: acá no se llama a la API, no se toca la base y no
 * se mide nada. Juzgarlas es R5 y R6, y ahí sí cuesta plata. Es la misma
 * separación que hizo `casos.ts` entre el conjunto y la corrida, y por el mismo
 * motivo: el corpus se puede probar gratis, y conviene que esté probado antes
 * de que una corrida esté gastando tokens sobre él.
 *
 * **No se confunde con `casos.ts`, que es el corpus de otra cosa.** Ese mide a
 * qué función mapea un mensaje (RF-6.7 de la 001) y sus casos no tienen ni
 * `tool_result` ni texto final; no sirve para medir cómo suena lo que el
 * cliente lee, que es lo de acá.
 *
 * **Las cinco son las que tienen recorrido medido** (D13): pregunta por el
 * precio, toca un servicio en el atajo, saluda sin decir qué quiere, pide una
 * hora que no existe y avisa que no llega. *"Se arrepiente después de
 * cancelar"* quedó afuera a propósito: sale de una decisión de la 002 y no de
 * algo que haya pasado, y RF-6.4 pide lo medido.
 *
 * **Dos cosas gobiernan este archivo.**
 *
 * 1. **El molde no se escribe acá: se deriva.** `SituacionMedida` no tiene
 *    ningún campo donde poner el texto del molde, y eso es a propósito —no es
 *    una convención que alguien pueda olvidar, es que no hay dónde copiarlo—.
 *    El texto sale de `moldeDeHoy`, que llama al código de verdad. Así, el día
 *    que un molde cambie, el corpus lo sigue solo.
 * 2. **El contexto es el instante del recorrido.** `diaEnPalabras` y
 *    `sinRepetir` dependen de `ahora` y de lo último que el cliente leyó: con
 *    un contexto inventado el texto no reproduce, y el corpus estaría midiendo
 *    el tono de un mensaje que nadie recibió.
 *
 * El único literal es `textoQueLeyo`, que es el registro histórico y existe
 * para compararse **contra** el molde derivado. Dos de las cinco no lo tienen,
 * porque el historial de Redis guarda diez entradas y esos textos ya habían
 * rotado cuando se miró. Eso se declara en vez de inventarlo.
 */

/** La zona de la barbería del piloto, que es donde se midieron las cinco. */
const ZONA = 'America/Argentina/Cordoba';

/** De dónde sale el texto que el cliente leyó. */
export type OrigenDelMolde =
  /** Por el despachador, que es el camino de las ocho salidas. */
  | { via: 'componer'; salida: SalidaDeUnEjecutor }
  /**
   * Por el atajo de T45, que **no pasa por `componer`**: `textoPedirCuando`
   * devuelve una cadena pelada.
   *
   * **La `fila` entró en R23 y es R11 llegando al corpus.** Hasta R11 este
   * mensaje viajaba sin un solo hecho —el agujero medido del Anexo 3— y el
   * corpus lo registraba así. R11 le dio hechos en producción: el ciclo lee la
   * fila del servicio tocado y `datosDelAtajo` la convierte. Acá se pone **la
   * misma fila que leyó ese ciclo**, para que el corpus mida lo que el código
   * hace hoy y no lo que hacía en noviembre. El **texto no cambia**: sigue
   * siendo el que se comía el precio, y eso es lo que la redacción viene a
   * arreglar.
   */
  | { via: 'atajo'; servicio: string; fila: FilaDelServicio };

/** Lo que `datosDelAtajo` necesita de la fila de `Servicio`. */
export interface FilaDelServicio {
  nombre: string;
  precio: number;
  duracionMin: number;
}

/** El recorrido del que sale la situación, para poder ir a buscarlo. */
export interface RecorridoMedido {
  fecha: string;
  hora: string;
  /** Cuál de los anexos de `002-turnos/spec.md` lo transcribe. */
  anexo: string;
}

export interface SituacionMedida {
  id: string;
  /** Qué hace el cliente, en una línea. */
  situacion: string;
  medidaEn: RecorridoMedido;
  /** Lo que el cliente escribió o tocó. */
  mensajeDelCliente: string;
  /**
   * Lo que el cliente leyó, cuando quedó guardado. `undefined` no es un
   * descuido: son los textos que ya habían rotado del historial de Redis.
   */
  textoQueLeyo?: string;
  molde: OrigenDelMolde;
  contexto: ContextoDelTexto;
  /** Qué prueba esta situación del tono, y qué hay que saber para leerla. */
  porQueEstaMedida: string;
}

/** El molde de hoy, derivado del código, con lo que lo respalda. */
export interface MoldeDeHoy {
  texto: string;
  /** Lo que viaja al modelo en el `tool_result` (T52n). */
  hechos: DatosDeLaLlamada | undefined;
  /** Si lleva botones, lista o tarjeta: el término 1 de la línea de R13. */
  interactivo: boolean;
  /** El código con el que el mensaje salió: `ok`, `YA_TIENE_TURNO`… */
  resultado: string;
  /**
   * Si la **línea** manda este mensaje al modelo (R13, RF-2.1).
   *
   * Sale de `esDeterminista` y no de una lista escrita acá: el corpus tiene que
   * medir lo que producción redacta, y si los dos criterios vivieran en dos
   * lugares la medición se despegaría del código sin que nadie se enterara.
   */
  redactable: boolean;
}

export const CANTIDAD_DE_SITUACIONES = 5;

/**
 * El molde y los hechos que el código produce **hoy** para una situación.
 *
 * Los hechos no se piden aparte: `componer` ya los adjunta en `mensaje.datos`
 * (`compose.ts`, la llamada a `datosDeLaSalida`), así que una sola llamada da
 * las dos cosas y no hay dos fuentes que se puedan desincronizar.
 */
export function moldeDeHoy(situacion: SituacionMedida): MoldeDeHoy {
  const { molde, contexto } = situacion;

  if (molde.via === 'atajo') {
    // El atajo no pasa por `componer`, así que el mensaje se arma con las dos
    // mitades que el ciclo junta: el texto de `textoPedirCuando` y los hechos
    // de `datosDelAtajo` (R11). La línea se le pregunta igual que a los otros.
    const texto = textoPedirCuando(molde.servicio);
    const hechos = datosDelAtajo(molde.fila);

    return {
      texto,
      hechos,
      interactivo: false,
      resultado: 'ok',
      redactable: !esDeterminista({ resultado: 'ok', datos: hechos }),
    };
  }

  const mensaje = componer(molde.salida, contexto);

  return {
    texto: mensaje.texto,
    hechos: mensaje.datos,
    interactivo:
      mensaje.botones !== undefined ||
      mensaje.lista !== undefined ||
      mensaje.contacto !== undefined,
    resultado: mensaje.resultado,
    redactable: !esDeterminista(mensaje),
  };
}

/** El instante del recorrido. Las cinco se midieron en hora de Córdoba (UTC−3). */
function instante(fecha: string, hora: string): Date {
  return new Date(`${fecha}T${hora}-03:00`);
}

/**
 * El servicio del Anexo 3, el que el cliente tocó a las 18:23:52.
 *
 * El `nombre` es el de la fila y no el título que se tocó —*"Corte + barba"* es
 * el `nombreCorto`, que es lo que entra en una fila de WhatsApp—: en
 * producción los hechos salen de la consulta del ciclo, que lee `nombre`.
 */
const CORTE_Y_BARBA: FilaDelServicio = {
  nombre: 'Corte de pelo + barba',
  precio: 19000,
  duracionMin: 40,
};

const CORTE: { id: string; nombre: string; precio: number; duracionMin: number } = {
  id: 'servicio-corte-de-pelo',
  nombre: 'Corte de pelo',
  precio: 17000,
  duracionMin: 40,
};

/**
 * La barbería contra la que se midieron las cinco, como dato del corpus.
 *
 * **Para qué está:** desde R23 el juez no solo puntúa el molde, también le pide
 * al modelo el borrador que el cliente leería, y para eso hace falta el system
 * prompt —que es por inquilino—. `npm run juez` **no toca Postgres**
 * (`AGENTS.md`), así que la fila entra acá, al lado de las situaciones y de los
 * precios de los servicios, que ya estaban por el mismo motivo.
 *
 * **No es configuración y no rompe RNF-3:** es el registro de lo que había en
 * la base el día del recorrido, igual que el `$19.000` del Anexo 3. Lo que
 * gobierna la barbería de verdad sigue siendo su fila en Postgres; esto es
 * evidencia, y si cambia la fila esto **no** tiene que seguirla: el corpus mide
 * lo que se midió.
 *
 * Los valores son los de `docs/datos-barberia.md` y del seed: martes a sábado,
 * una hora de anticipación, catorce días de ventana, 4 h sin cargo y 50/100 %.
 */
export const BARBERIA_DEL_CORPUS: BarberiaDelPrompt = {
  nombre: "Suncho's BarberStudio",
  direccion: 'Guayacán 2271, S2132 Funes, Santa Fe',
  zonaHoraria: ZONA,
  ventanaReservaDias: 14,
  anticipacionMinimaMin: 60,
  diasQueAtiende: [2, 3, 4, 5, 6],
  horasCancelacionSinCargo: 4,
  pctPenalidadCancelacion: 50,
  pctPenalidadNoShow: 100,
};

/**
 * Los ocho servicios del piloto como los ve el prompt: **nombre, id y
 * categoría, sin precio ni duración** (T51b). El precio no va al prompt porque
 * ahí invita a inventarlo; viaja en los hechos, donde el guardia lo verifica.
 */
export const SERVICIOS_DEL_CORPUS: ServicioDelPrompt[] = [
  { id: 'servicio-corte-de-pelo', nombre: 'Corte de pelo', categoria: 'Cortes de pelo' },
  { id: 'servicio-corte-tijera', nombre: 'Corte de pelo a tijera', categoria: 'Cortes de pelo' },
  { id: 'servicio-corte-y-barba', nombre: 'Corte de pelo + barba', categoria: 'Cortes de pelo' },
  {
    id: 'servicio-perfilado',
    nombre: 'Perfilado y arreglo de barba',
    categoria: 'Emprolijamiento de barba',
  },
  {
    id: 'servicio-afeitado',
    nombre: 'Afeitado de barba',
    categoria: 'Emprolijamiento de barba',
  },
  { id: 'servicio-global', nombre: 'Global', categoria: 'Tintura' },
  { id: 'servicio-mechas-blancas', nombre: 'Mechas blancas/grises', categoria: 'Tintura' },
  { id: 'servicio-mechas-rubias', nombre: 'Mechas rubias', categoria: 'Tintura' },
];

export const SITUACIONES: SituacionMedida[] = [
  // ─── Anexo 3, el recorrido del 2026-11-24 ─────────────────────────────────
  {
    id: 'saludo',
    situacion: 'Saluda sin decir qué quiere.',
    medidaEn: { fecha: '2026-11-24', hora: '18:16:46', anexo: 'Anexo 3' },
    mensajeDelCliente: 'hola',
    porQueEstaMedida:
      'El primer mensaje de la sesión fue un "hola" y el primer ciclo fue ' +
      'registrar_nombre: el catálogo no salió, y no salió hasta que el cliente lo ' +
      'pidió cinco minutos después. Es el mensaje que decide si el agente suena a ' +
      'alguien que atiende o a un formulario. El texto que el cliente leyó no está ' +
      'guardado: la ventana del historial de Redis son diez entradas y la sesión ' +
      'llegó a catorce (002, RF-6).',
    molde: { via: 'componer', salida: { resultado: 'ok', nombre: 'Mateo' } },
    contexto: {
      ahora: instante('2026-11-24', '18:16:46'),
      zonaHoraria: ZONA,
      yaHuboOferta: false,
      ultimoMensajeDelCliente: 'hola',
      // Primer mensaje de la sesión: no leyó nada todavía.
      ultimoQueLeyoElCliente: null,
    },
  },
  {
    id: 'atajo',
    situacion: 'Toca un servicio en la lista interactiva.',
    medidaEn: { fecha: '2026-11-24', hora: '18:23:52', anexo: 'Anexo 3' },
    mensajeDelCliente: 'Corte + barba',
    textoQueLeyo: 'Dale, Corte + barba. ¿Qué día y a qué hora te viene bien?',
    porQueEstaMedida:
      'Es la prueba de fuego de la spec. El cliente tocó Corte + barba ($19.000) ' +
      'viniendo de dos servicios de $17.000 y en el medio de una conversación que era ' +
      'sobre el precio, y el molde contestó sin el precio, que era el único dato que ' +
      'importaba. Dos ciclos después el modelo tapó el hueco disculpándose por un ' +
      'error que no había cometido. El texto fijo no solo suena a molde: pierde el ' +
      'dato, y el modelo improvisa para cubrirlo.',
    molde: { via: 'atajo', servicio: 'Corte + barba', fila: CORTE_Y_BARBA },
    contexto: {
      ahora: instante('2026-11-24', '18:23:52'),
      zonaHoraria: ZONA,
      yaHuboOferta: false,
      ultimoMensajeDelCliente: 'Corte + barba',
      ultimoQueLeyoElCliente:
        'No puedo hacerte descuento, el precio es $17.000 para cualquiera de los dos ' +
        'cortes. Si querés, seguimos con el turno: ¿qué día te viene bien?',
    },
  },
  {
    id: 'precio',
    situacion: 'Pregunta por el precio de un servicio.',
    medidaEn: { fecha: '2026-11-24', hora: '18:25:11', anexo: 'Anexo 3' },
    mensajeDelCliente: 'descuento no hace entonces?',
    textoQueLeyo:
      'Corte de pelo + barba sale $19.000 y dura 40 minutos. ¿Qué día y a qué hora te viene bien?',
    porQueEstaMedida:
      'Es el mismo dato que el atajo perdió, por el camino que sí lo dice: acá el ' +
      '$19.000 recién aparece dos minutos tarde, cuando el cliente ya había escrito ' +
      '"q cagada". Sirve de contraste con la situación del atajo, porque las dos ' +
      'hablan del mismo servicio en la misma conversación. La duración de 40 minutos ' +
      'es la que el texto medido dijo; si es la correcta para corte + barba es otra ' +
      'pregunta, y no es de esta spec.',
    molde: {
      via: 'componer',
      salida: {
        resultado: 'ok',
        servicios: [
          {
            id: 'servicio-corte-y-barba',
            nombre: 'Corte de pelo + barba',
            nombreCorto: 'Corte + barba',
            categoria: 'Cortes',
            precio: 19000,
            duracionMin: 40,
          },
        ],
        // Preguntó por uno concreto, así que el mensaje ofrece el día y no
        // vuelve a abrir el catálogo (RF-6.8).
        ofrecerDia: true,
      },
    },
    contexto: {
      ahora: instante('2026-11-24', '18:25:11'),
      zonaHoraria: ZONA,
      yaHuboOferta: false,
      ultimoMensajeDelCliente: 'descuento no hace entonces?',
      ultimoQueLeyoElCliente: 'Dale, Corte + barba. ¿Qué día y a qué hora te viene bien?',
    },
  },

  // ─── Anexo 2, el recorrido del 2026-11-21 ─────────────────────────────────
  {
    id: 'hora-que-no-existe',
    situacion: 'Pide una hora en la que la barbería no atiende.',
    medidaEn: { fecha: '2026-11-21', hora: '19:31:40', anexo: 'Anexo 2' },
    mensajeDelCliente: 'a las 8',
    textoQueLeyo:
      'Ya tenés turno para Corte de pelo el martes a las 18:00. ¿Lo querés cambiar por este?',
    porQueEstaMedida:
      'Pidió un turno a las 8 para el viernes 27, y ninguna de las dos lecturas ' +
      'existe: la mañana cierra 12:00 y lo último del viernes es 18:40. El agente ya ' +
      'tenía los horarios del día y aun así preguntó cuál de las dos, y después le ' +
      'ofreció cambiar su turno por un horario que no existe. El fixture fija el ' +
      'YA_TIENE_TURNO de hoy y no el SLOT_NO_VALIDO que viene: R6 mide la línea base ' +
      'sobre el comportamiento que existe. Cuando entre RF-5 de la 002 este fixture ' +
      'se muda, y el test de reproducción se pone rojo y avisa. **RF-5.1 entró el ' +
      '2026-12-18 (A2 de la 002) y el test NO se puso rojo**: este fixture fija la ' +
      'salida a mano y `moldeDeHoy` compone sobre ella, así que nunca llama al ' +
      'ejecutor y no se entera de que el orden cambió. O sea que desde esa fecha la ' +
      'situación describe un comportamiento que el código ya no produce: hoy ese ' +
      'mismo pedido devuelve SLOT_NO_VALIDO. Se muda junto con la medición, que por ' +
      'decisión del builder va en A7 para no pagar una corrida aparte.',
    molde: {
      via: 'componer',
      salida: {
        resultado: 'YA_TIENE_TURNO',
        turno: {
          id: 'turno-del-martes',
          inicio: instante('2026-11-24', '18:00:00'),
          fecha: '2026-11-24',
          hora: '18:00',
          servicio: CORTE,
          nombreTercero: null,
        },
      },
    },
    contexto: {
      ahora: instante('2026-11-21', '19:31:40'),
      zonaHoraria: ZONA,
      // A las 19:30:42 ya le había ofrecido los horarios del día.
      yaHuboOferta: true,
      ultimoMensajeDelCliente: 'a las 8',
      ultimoQueLeyoElCliente: '¿A las 8 de la mañana o de la noche?',
    },
  },

  // ─── Anexo 1, el recorrido del 2026-11-19 ─────────────────────────────────
  {
    id: 'no-llega',
    situacion: 'Avisa que no va a poder llegar al turno que tiene.',
    medidaEn: { fecha: '2026-11-19', hora: '22:03:52', anexo: 'Anexo' },
    mensajeDelCliente: 'se me complicó, no voy a poder ir',
    porQueEstaMedida:
      'Es el mensaje que informa un cargo, y por eso es el que D10 cuida: con el ' +
      'término del monto anulado (D9), el guardia de fidelidad es lo único que ' +
      'verifica la cifra de la penalidad, y este mensaje sale sin botones cuando es ' +
      'el primero de la conversación. Acá la penalidad es cero —35 horas de ' +
      'anticipación contra las 4 del piloto—, así que mide el tono del aviso y no el ' +
      'de la cifra. El texto que el cliente leyó no quedó guardado: el tramo de las ' +
      '22:03 figura en EventoAgente con función y resultado, pero sus textos ya ' +
      'habían rotado de Redis. Lo único que se recuperó de ese tramo es de otro ' +
      'ciclo, el TURNO_ACTIVO de las 22:03:11, y vino con el prefijo "Te decía:" ' +
      'puesto: es T52m en vivo, y es evidencia para R15.',
    molde: {
      via: 'componer',
      salida: {
        resultado: 'AVISO_DE_CANCELACION',
        turno: {
          id: 'turno-del-sabado',
          inicio: instante('2026-11-21', '09:20:00'),
          fecha: '2026-11-21',
          hora: '09:20',
          servicio: CORTE,
          direccion: 'Guayacán 2271, S2132 Funes, Santa Fe',
          nombreTercero: null,
        },
        penalidad: {
          hayPenalidad: false,
          porcentaje: 0,
          monto: 0,
          horasDeAnticipacion: 35.27,
        },
      },
    },
    contexto: {
      ahora: instante('2026-11-19', '22:03:52'),
      zonaHoraria: ZONA,
      yaHuboOferta: false,
      ultimoMensajeDelCliente: 'se me complicó, no voy a poder ir',
      ultimoQueLeyoElCliente:
        'Tenés Corte de pelo el sábado a las 09:20. 40 min, $17.000. Guayacán 2271, ' +
        'S2132 Funes, Santa Fe.',
    },
  },
];
