import type { Ejecutor, ResultadoDeEjecucion } from '../../conversation/orchestrator';
import type { EntradaDelHistorial } from '../../conversation/historial';
import {
  componer,
  TEXTO_ARGUMENTOS_INVALIDOS,
  type SalidaDeUnEjecutor,
} from '../../messages/compose';
import {
  guardarMudanza,
  guardarTurnoDelQueHablamos,
  mudanzaDelTurno,
} from '../../conversation/state';
import { esNombreDeHerramienta, HERRAMIENTAS_POR_NOMBRE } from '../tools';
import { listarServicios, type BaseDeServicios } from './listar-servicios';
import { registrarNombre, type BaseDeClientes } from './registrar-nombre';
import { buscarDisponibilidad, type BaseDeDisponibilidad } from './buscar-disponibilidad';
import { prepararTurno, type BaseDePreparacion } from './preparar-turno';
import {
  confirmarTurno,
  type BaseDeConfirmacion,
  type VerificarEnElCalendario,
} from './confirmar-turno';
import type { PuertosDelEspejo } from './espejo';
import { consultarTurno, type BaseDeTurnoDelCliente } from './consultar-turno';
import { cancelarTurnoDelCliente, type BaseDeCancelacion } from './cancelar-turno';
import { derivarAHumano, type BaseDeDerivacion } from './derivar';

/**
 * El despachador: de "el modelo pidió una función" a "se hizo", pasando por la
 * validación.
 *
 * Son **dos capas y no una** porque el plan lo pide así: cada ejecutor devuelve
 * un resultado tipado y discriminado, nunca texto listo para enviar, y el texto
 * lo arma `src/messages/compose.ts`. Esa separación es la que deja probar "¿el
 * precio salió de la base?" sin leer una cadena, y cambiar cómo se escribe un
 * mensaje sin tocar una consulta. Desde T41 el texto no se escribe más acá: este
 * archivo valida, despacha y le pasa la salida al compositor.
 *
 * **Vuelve a validar los argumentos** aunque el cliente de Claude ya los haya
 * validado (T34). No es desconfianza del modelo: es que por este mismo punto
 * van a entrar los atajos de botón de T45, que no pasan por Claude, y el día
 * que entren nadie se va a acordar de que la validación vivía del otro lado.
 * Este es el último borde antes de escribir en Postgres (principio 2).
 */

export type BaseDeLosEjecutores = BaseDeServicios &
  BaseDeClientes &
  BaseDeDisponibilidad &
  BaseDePreparacion &
  BaseDeConfirmacion &
  BaseDeTurnoDelCliente &
  BaseDeCancelacion &
  BaseDeDerivacion;

/** Lo que va a `EventoAgente.resultado` cuando los argumentos no validan. */
export const RESULTADO_ARGUMENTOS_INVALIDOS = 'ARGUMENTOS_INVALIDOS';

/**
 * Los puertos que el despachador baja a los ejecutores: el calendario, que es
 * lo único que un ejecutor hace afuera de Postgres.
 *
 * Son dos y no uno porque las dos mitades del calendario no se parecen en nada:
 * el espejo escribe **por la cola** y después de la transacción (C17 a C19,
 * D10), y la verificación previa pregunta **sincrónicamente** y antes de
 * escribir (C21, RF-6.2).
 */
export interface PuertosDeLosEjecutores {
  espejo: PuertosDelEspejo;
  verificarEnElCalendario: VerificarEnElCalendario;
}

export function crearEjecutor(db: BaseDeLosEjecutores, puertos: PuertosDeLosEjecutores): Ejecutor {
  return async (decision, contexto) => {
    const funcion = decision.funcion;

    // Llegar acá con algo que no es una herramienta sería un bug nuestro: el
    // cliente de Claude ya lo rechaza y los atajos se arman con nombres del
    // catálogo. Que tire —y no que devuelva un resultado— es lo que hace que el
    // ciclo lo registre como ERROR_INTERNO y el cliente reciba el aviso de
    // RNF-2, en vez de un código inventado que nadie va a mirar.
    if (!esNombreDeHerramienta(funcion)) {
      throw new Error(`se pidió ejecutar \`${funcion}\`, que no es una herramienta.`);
    }

    const donde = { barberiaId: contexto.barberia.id, clienteId: contexto.cliente.id };

    /** Lo que las dos funciones sobre un turno que ya existe necesitan. */
    const sobreSuTurno = { ...donde, ahora: contexto.ahora };

    /** Lo que el compositor necesita y no viene en la salida del ejecutor (T41). */
    const paraElTexto = {
      ahora: contexto.ahora,
      zonaHoraria: contexto.barberia.zonaHoraria,
      ultimoMensajeDelCliente: ultimoDelCliente(contexto.mensajes),
      // Lo último que el cliente leyó, para que el mismo texto no le salga dos
      // veces seguidas (T52m). Por el mismo camino que el de arriba: vive en
      // el historial y el compositor no lo puede ir a buscar.
      ultimoQueLeyoElCliente: ultimoDelAgente(contexto.mensajes),
      // El estado **antes** de este ciclo: `buscar_disponibilidad` lo pisa
      // cuando ofrece, y lo que hace falta saber es si ya había ofrecido antes
      // (T52b). Por eso se lee acá y no adentro del compositor.
      yaHuboOferta: contexto.estado.horariosOfrecidos !== null,
      // La mudanza a medio hacer (T52f), por el mismo camino y el mismo motivo:
      // el compositor la necesita para cerrar el círculo al cancelar, y el
      // ejecutor de cancelar no conoce la conversación.
      mudanza: contexto.estado.mudanza,
    };

    /**
     * De la salida tipada al mensaje, dejando anotado de qué turno habla
     * (RF-7.4, A19).
     *
     * **Las ocho ramas pasan por acá**, que es la misma razón por la que los
     * hechos se arman adentro de `componer`: es el único punto del ciclo que ve
     * la salida tipada entera. Repartida por ejecutor, esta escritura la tiene
     * que recordar el que escriba la novena salida que nombre un turno, y el
     * olvido se descubre el día que un cliente cancele el turno equivocado.
     *
     * Escribe **antes** de componer y no después: el texto no agrega nada a la
     * decisión —de qué turno habla el mensaje lo dice la salida— y así el orden
     * no sugiere que dependa de cómo quedó escrito.
     *
     * **Y la mitad del cambio que se cierra** (A24), por el mismo motivo y en
     * el mismo lugar: `CANCELADO` es lo que dice que ese turno ya no está, y el
     * bloque del prompt describe la mitad de después. Repartida por ejecutor,
     * esta escritura la tendría que recordar el próximo que cancele algo.
     */
    const responder = async (salida: SalidaDeUnEjecutor): Promise<ResultadoDeEjecucion> => {
      const nombrado = turnoQueNombra(salida);
      if (nombrado !== undefined) {
        await guardarTurnoDelQueHablamos(db, contexto.estado.id, nombrado);
      }

      await cerrarLaPrimeraMitad(salida);

      return componer(salida, paraElTexto);
    };

    /**
     * El turno viejo del cambio ya no está: la mudanza pasa a su segunda mitad
     * (A24).
     *
     * **Tiene que apuntar a ese turno**, igual que en los otros dos lectores: lo
     * que el cliente aceptó soltar fue ése y no cualquiera que tenga por
     * delante. Y el estado no se vuelve a leer: el que llega por el contexto es
     * el del arranque del ciclo, que es el que vio el ejecutor.
     */
    const cerrarLaPrimeraMitad = async (salida: SalidaDeUnEjecutor): Promise<void> => {
      if (salida.resultado !== 'CANCELADO') return;

      const cambio = mudanzaDelTurno(contexto.estado.mudanza, salida.turno.id, contexto.ahora);
      if (cambio === null || cambio.viejoCancelado) return;

      await guardarMudanza(db, contexto.estado.id, { ...cambio, viejoCancelado: true });
    };

    /** Lo que las dos mitades del turno necesitan del ciclo. */
    const delTurno = {
      barberiaId: contexto.barberia.id,
      clienteId: contexto.cliente.id,
      clienteNombre: contexto.cliente.nombre,
      conversacionId: contexto.estado.id,
      ahora: contexto.ahora,
    };

    // El `switch` por nombre, con el esquema concreto en cada rama, es lo que
    // deja que los argumentos lleguen tipados al ejecutor sin un solo `as`: con
    // el esquema sacado del mapa, su salida sería la unión de los ocho.
    switch (funcion) {
      case 'registrar_nombre': {
        const leido = HERRAMIENTAS_POR_NOMBRE.registrar_nombre.argumentos.safeParse(
          decision.argumentos,
        );
        if (!leido.success) return invalidos();

        return responder(
          // `sobreSuTurno` y no `donde`: además del cliente hace falta el
          // instante, porque los eventos que se reescriben son los de sus turnos
          // **por delante** (C18).
          await registrarNombre(db, sobreSuTurno, leido.data, puertos.espejo),
        );
      }

      case 'listar_servicios': {
        const leido = HERRAMIENTAS_POR_NOMBRE.listar_servicios.argumentos.safeParse(
          decision.argumentos,
        );
        if (!leido.success) return invalidos();

        // La conversación y la marca además de la barbería: este ejecutor
        // decide si el precio puntual ofrece el día y deja anotado que lo
        // ofreció (RF-6.8, RF-6.10), como `buscar_disponibilidad` con lo que
        // ofreció. Las dos cosas salen del estado que el ciclo ya leyó.
        return responder(
          await listarServicios(
            db,
            {
              barberiaId: contexto.barberia.id,
              conversacionId: contexto.estado.id,
              turnoOfrecido: contexto.estado.turnoOfrecido,
            },
            leido.data,
          ),
        );
      }

      case 'buscar_disponibilidad': {
        const leido = HERRAMIENTAS_POR_NOMBRE.buscar_disponibilidad.argumentos.safeParse(
          decision.argumentos,
        );
        if (!leido.success) return invalidos();

        // La conversación y el reloj además de la barbería: este ejecutor deja
        // guardado lo que ofreció (RF-2.4) y el "ahora" viaja por parámetro
        // para poder fijarlo en un test, como en todo el dominio.
        return responder(
          await buscarDisponibilidad(
            db,
            {
              barberiaId: contexto.barberia.id,
              conversacionId: contexto.estado.id,
              ahora: contexto.ahora,
              // Acá empieza y termina un pedido del cliente, así que la hora
              // que pidió, si está libre, se le ofrece sola (RF-3.1, A14). La
              // otra entrada a este ejecutor —`alternativasA`, desde
              // `preparar_turno` y `confirmar_turno`— contesta que no.
              esElPedidoDelCliente: true,
            },
            leido.data,
          ),
        );
      }

      case 'preparar_turno': {
        const leido = HERRAMIENTAS_POR_NOMBRE.preparar_turno.argumentos.safeParse(
          decision.argumentos,
        );
        if (!leido.success) return invalidos();

        // La mudanza además de lo del turno: desde A13 este ejecutor la lee
        // para reconocer al que se arrepiente del cambio (RF-2.6), que es el
        // mismo dato con el que cancelar decide si saca la confirmación y el
        // compositor si ofrece el turno nuevo. Las tres mitades del mismo
        // cambio miran el mismo estado o se contradicen.
        return responder(
          await prepararTurno(db, { ...delTurno, mudanza: contexto.estado.mudanza }, leido.data),
        );
      }

      case 'confirmar_turno': {
        const leido = HERRAMIENTAS_POR_NOMBRE.confirmar_turno.argumentos.safeParse(
          decision.argumentos,
        );
        if (!leido.success) return invalidos();

        // La propuesta sale del estado que el ciclo ya leyó, no de los
        // argumentos: esta herramienta no tiene ninguno, y eso es lo que hace
        // imposible agendar sin haber mostrado el resumen antes (D3).
        return responder(
          await confirmarTurno(
            db,
            { ...delTurno, propuesta: contexto.estado.propuesta },
            puertos.espejo,
            puertos.verificarEnElCalendario,
          ),
        );
      }

      case 'consultar_turno': {
        const leido = HERRAMIENTAS_POR_NOMBRE.consultar_turno.argumentos.safeParse(
          decision.argumentos,
        );
        if (!leido.success) return invalidos();

        // Sin argumentos, como `confirmar_turno`: el cliente sale de la
        // conversación, así que nadie puede preguntar por el turno de otro.
        return responder(await consultarTurno(db, sobreSuTurno));
      }

      case 'cancelar_turno': {
        const leido = HERRAMIENTAS_POR_NOMBRE.cancelar_turno.argumentos.safeParse(
          decision.argumentos,
        );
        if (!leido.success) return invalidos();

        return responder(
          // La mudanza además del turno: desde A12 este ejecutor decide con
          // ella si la confirmación se saca (RF-2.1), por el mismo camino y
          // desde el mismo estado leído con el que el compositor decide si el
          // mensaje ofrece el turno nuevo. Las dos mitades de un cambio miran
          // el mismo dato o se contradicen.
          await cancelarTurnoDelCliente(
            db,
            {
              ...sobreSuTurno,
              mudanza: contexto.estado.mudanza,
              // De cuál se viene hablando (RF-7.4, A19, A20): el que el sistema
              // nombró en el mensaje anterior. Por el mismo camino que la
              // mudanza y desde el mismo estado leído, porque es el mismo tipo
              // de dato —lo que el cliente tiene a la vista, escrito en vez de
              // confiado a la memoria del modelo—.
              turnoDelQueHablamos: contexto.estado.turnoDelQueHablamos,
            },
            leido.data,
            puertos.espejo,
          ),
        );
      }

      case 'derivar_a_humano': {
        const leido = HERRAMIENTAS_POR_NOMBRE.derivar_a_humano.argumentos.safeParse(
          decision.argumentos,
        );
        if (!leido.success) return invalidos();

        // La conversación y no el cliente: lo que se deriva es el chat, y es el
        // único ejecutor que no necesita saber quién escribió.
        return responder(
          await derivarAHumano(
            db,
            {
              barberiaId: contexto.barberia.id,
              conversacionId: contexto.estado.id,
              ahora: contexto.ahora,
            },
            leido.data,
          ),
        );
      }

      default:
        // Con las ocho ramas puestas, acá `funcion` es `never`: ya no queda
        // herramienta sin ejecutor. El día que `tools.ts` sume una novena y se
        // olvide de esto, no compila — que es el único momento en que ese
        // olvido se puede atajar gratis, antes de que un cliente lo encuentre.
        return sinEjecutor(funcion);
    }
  };
}

/**
 * Lo último que escribió el cliente, que es lo que el aviso al barbero lleva
 * adelante cuando se deriva (RF-6.4, T47).
 *
 * Lo saca de acá y no de un ejecutor porque vive en el historial de Redis, que
 * esa capa no toca: los ejecutores hablan con Postgres y nada más. La lista
 * viene del más viejo al más nuevo, y las entradas del agente y de las
 * herramientas no cuentan: lo que el barbero tiene que leer es lo que dijo la
 * persona. Puede no haber ninguna, porque el historial saltea las entradas
 * ilegibles.
 */
function ultimoDelCliente(mensajes: EntradaDelHistorial[]): string | null {
  const suyos = mensajes.filter((entrada) => entrada.rol === 'cliente');

  return suyos.at(-1)?.texto ?? null;
}

/**
 * Lo último que el cliente leyó de nuestro lado (T52m).
 *
 * El revés del de arriba, y sale de acá por el mismo motivo: vive en el
 * historial de Redis y ni el compositor ni los ejecutores lo ven.
 *
 * Filtra por `!== 'cliente'` y no por `=== 'agente'`, y eso no es detalle: las
 * dos formas del historial son textos que el cliente leyó, y en el caso que
 * motivó esto las dos respuestas fueron **llamadas a una herramienta**. Mirar
 * solo las del agente dejaría afuera justo el caso del hallazgo.
 */
function ultimoDelAgente(mensajes: EntradaDelHistorial[]): string | null {
  const nuestros = mensajes.filter((entrada) => entrada.rol !== 'cliente');

  return nuestros.at(-1)?.texto ?? null;
}

/**
 * De qué turno habla este mensaje, para que el ciclo siguiente no tenga que
 * adivinarlo (RF-7.4, A19, DT5).
 *
 * Tres respuestas y no dos, porque son tres cosas distintas:
 *
 * - **un id** — el mensaje nombra ese turno: queda anotado;
 * - **`null`** — el mensaje nombra uno que acaba de dejar de existir: lo
 *   anotado se borra;
 * - **`undefined`** — el mensaje no habla de ningún turno: lo anotado queda
 *   como estaba.
 *
 * La tercera es la que hace falta que exista. Un cliente que pregunta un precio
 * en el medio de la conversación no deja de estar hablando del turno que leyó
 * dos mensajes antes, y borrarlo ahí le costaría el *"sí"* que venía después.
 *
 * **Mira `turno` y no `turnos`**, y la distinción está escrita en
 * `datos-de-la-salida.ts`: `turno` es **de cuál habla este mensaje** y `turnos`
 * es **cuáles tiene**. El resumen de A18 le recuerda al cliente los que ya
 * tiene —pueden ser dos— pero de lo que habla es del que le está proponiendo,
 * que todavía no existe y no tiene id; anotar uno de esa lista sería elegir por
 * él, que es justo lo que esta pieza existe para no hacer.
 *
 * **El candado es `'turno' in salida` y no una tabla por código.** Una salida
 * nueva que lleve un turno queda cubierta sola, y ese es el default correcto:
 * el olvido falla hacia *"se anota de más"* —que como mucho deja anotado algo
 * que nadie lee— y no hacia *"no se anota"*, que es lo que termina cancelando
 * el turno equivocado. Que los cinco códigos que hoy lo llevan tengan `id` lo
 * garantiza el compilador: `TurnoActivo` y `TurnoConfirmado` lo tienen los dos.
 */
export function turnoQueNombra(salida: SalidaDeUnEjecutor): string | null | undefined {
  // El mensaje lo nombra —*"listo, te cancelé el del martes"*— pero el turno ya
  // no está. Dejarlo anotado sería peor que no tener nada: el que lo lea
  // después tendría que descubrir solo que no sirve.
  if (salida.resultado === 'CANCELADO') return null;

  if (!('turno' in salida)) return undefined;

  // **Un mensaje que nombra varios no dice de cuál se habla** (A20). Pasa en
  // `TURNO_ACTIVO`, que lleva los dos campos: el molde nombra uno hasta A21 y
  // los hechos llevan todos, así que lo que el cliente lee puede nombrar los
  // dos. Anotar el primero sería elegir por él, y lo que viene atrás de este
  // campo es el único camino de la spec que borra algo que ya tiene.
  if ('turnos' in salida && salida.turnos.length > 1) return undefined;

  return salida.turno.id;
}

/**
 * El texto se queda con el campo, nunca con el valor: un argumento puede traer
 * el nombre de una persona y esto termina en un log y en un mensaje.
 */
function invalidos(): ResultadoDeEjecucion {
  return {
    resultado: RESULTADO_ARGUMENTOS_INVALIDOS,
    texto: TEXTO_ARGUMENTOS_INVALIDOS,
  };
}

/** El `default` del `switch`, hoy inalcanzable. Ver el comentario de ahí. */
function sinEjecutor(funcion: never): never {
  throw new Error(`se pidió ejecutar \`${String(funcion)}\`, que no tiene ejecutor.`);
}
