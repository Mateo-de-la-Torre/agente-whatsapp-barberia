import { describe, expect, it, vi } from 'vitest';
import type { EntradaDelHistorial } from '../../src/conversation/historial';
import type { Agente, ContextoDelAgente } from '../../src/conversation/orchestrator';
import type { EstadoConversacion } from '../../src/conversation/state';
import {
  crearAgenteConAtajos,
  resolverAtajo,
  TOPE_DE_LATENCIA_MS,
} from '../../src/conversation/shortcuts';
import { TEXTO_PEDIR_CUANDO, textoPedirCuando } from '../../src/messages/compose';

/**
 * Los atajos de botón (T45).
 *
 * Este archivo no toca Redis, ni Postgres, ni la red: `resolverAtajo` es una
 * función pura, y que lo sea es justamente lo que hace que un botón conteste en
 * milisegundos. Los dos tests del final son los que fijan eso.
 */

const SERVICIO = 'servicio-1';
const AHORA = new Date('2026-11-04T15:00:00Z');

/** El título de la fila, que es lo que el cliente vio escrito (`nombreCorto`, D11). */
const CORTE = 'Corte de pelo';
const TINTURA = 'Tintura global';

/**
 * Sin historial: el caso de casi todos estos tests, y el que hace que el texto
 * del atajo salga sin nombrar nada (T52o).
 */
const SIN_HISTORIAL: EntradaDelHistorial[] = [];

/** El historial de alguien que acaba de tocar una fila: su título, y nada más. */
function toco(titulo: string): EntradaDelHistorial[] {
  return [{ rol: 'cliente', texto: titulo, en: 1 }];
}

const ESTADO_PELADO: EstadoConversacion = {
  id: 'conversacion-1',
  derivada: false,
  derivadaHasta: null,
  repreguntas: 0,
  turnoOfrecido: false,
  propuesta: null,
  horariosOfrecidos: null,
  turnoDelQueHablamos: null,
  mudanza: null,
};

const CON_PROPUESTA: EstadoConversacion = {
  ...ESTADO_PELADO,
  propuesta: {
    servicioId: SERVICIO,
    inicio: new Date('2026-11-05T13:00:00Z'),
    expiraEn: new Date('2026-11-04T15:10:00Z'),
  },
};

function contexto(
  idRespuesta: string | null,
  estado = ESTADO_PELADO,
  mensajes: EntradaDelHistorial[] = SIN_HISTORIAL,
): ContextoDelAgente {
  return {
    barberia: { id: 'barberia-1', telefonoAdmin: '543415550000', zonaHoraria: 'America/Cordoba' },
    cliente: { id: 'cliente-1', nombre: 'Ana' },
    estado,
    mensajes,
    idRespuesta,
    ahora: AHORA,
  };
}

/** El agente de verdad, que no se tiene que llamar cuando hay atajo. */
const claude: Agente = vi.fn(async () => ({
  tipo: 'respuesta' as const,
  origen: 'claude' as const,
  texto: 'lo que diría el modelo',
}));

describe('resolverAtajo', () => {
  describe('los tres ids que algo compone', () => {
    it('elegir un servicio pregunta el día y la hora, y no busca nada', () => {
      // **Decisión del builder, 2026-11-04.** La fila dice qué quiere y no
      // cuándo: ofrecerle de una los horarios del día más próximo le contesta
      // algo que no preguntó.
      expect(resolverAtajo(`srv:${SERVICIO}`, ESTADO_PELADO, SIN_HISTORIAL)).toEqual({
        tipo: 'respuesta',
        origen: 'atajo',
        texto: TEXTO_PEDIR_CUANDO,
        // **El id sí viaja desde R11**, y no para el texto: es lo que le
        // permite al ciclo buscar el precio y la duración del servicio tocado
        // y ponerlos en los hechos (RF-4.4). El texto sigue saliendo del
        // título del historial y nunca del id.
        servicioId: SERVICIO,
      });
    });

    it('el id del servicio viaja en la decisión, con el espacio comido', () => {
      // Se entrega tal como quedó después del `trim`, que es el mismo que
      // decide si el atajo existe: si viajara el crudo, el ciclo buscaría un
      // id con espacios y no encontraría nada.
      const decision = resolverAtajo(`srv:  ${SERVICIO}  `, ESTADO_PELADO, SIN_HISTORIAL);

      expect(decision?.tipo === 'respuesta' ? decision.servicioId : null).toBe(SERVICIO);
    });

    it('el texto sigue sin nombrar el id, que es jerga nuestra', () => {
      const decision = resolverAtajo(`srv:${SERVICIO}`, ESTADO_PELADO, SIN_HISTORIAL);

      expect(decision?.tipo === 'respuesta' ? decision.texto : '').not.toContain(SERVICIO);
    });

    it('la pregunta no sale de la base: el `id` no se resuelve contra nada', () => {
      // Lo que hace que el atajo sea instantáneo. Desde T52o el texto sí nombra
      // el servicio, pero con el **título** que el cliente tocó y que el
      // historial ya guardaba (T24), nunca con el `id`, que es jerga nuestra.
      const decision = resolverAtajo(`srv:${SERVICIO}`, ESTADO_PELADO, SIN_HISTORIAL);

      // El `tipo` se afirma antes de leer el texto: sin esto, el día que esta
      // rama vuelva a llamar a una función, el `&&` daría `false` y la
      // aserción pasaría sin haber mirado nada.
      expect(decision?.tipo).toBe('respuesta');
      expect(decision?.tipo === 'respuesta' ? decision.texto : '').not.toContain(SERVICIO);
      expect(TEXTO_PEDIR_CUANDO).toContain('¿Qué día');
    });

    it('"Confirmar" agenda el turno sin pasar por el modelo (D6)', () => {
      // El camino con el que T37 verificó el ejecutor: el modelo volvía a pedir
      // `preparar_turno` a "sí, confirmame" y el botón no se equivoca nunca.
      expect(resolverAtajo('confirmar', CON_PROPUESTA, SIN_HISTORIAL)).toEqual({
        tipo: 'funcion',
        origen: 'atajo',
        funcion: 'confirmar_turno',
        argumentos: {},
      });
    });

    it('"Ver otros horarios" vuelve a buscar, con el servicio de la propuesta', () => {
      expect(resolverAtajo('cambiar', CON_PROPUESTA, SIN_HISTORIAL)).toEqual({
        tipo: 'funcion',
        origen: 'atajo',
        funcion: 'buscar_disponibilidad',
        argumentos: { servicio_id: SERVICIO },
      });
    });

    it('ninguno de los tres deja de ser un atajo', () => {
      // El catálogo entero de `compose.ts`: si mañana alguien agrega un botón y
      // se olvida de resolverlo, el botón no hace nada y nadie se entera.
      const todos = ['srv:x', 'confirmar', 'cambiar'];
      const resueltos = todos.map((id) => resolverAtajo(id, CON_PROPUESTA, SIN_HISTORIAL));

      expect(resueltos.every((decision) => decision !== null)).toBe(true);
    });

    it('todo lo que resuelve dice que salió de un atajo', () => {
      // `origen` es lo que hace que el promedio de latencia de RNF-1 no mienta:
      // mezclar atajos de 50 ms con llamadas al modelo de segundos lo arruina.
      const todos = ['srv:x', 'confirmar', 'cambiar'];
      const origenes = todos.map((id) => resolverAtajo(id, CON_PROPUESTA, SIN_HISTORIAL)?.origen);

      expect(origenes).toEqual(['atajo', 'atajo', 'atajo']);
    });
  });

  describe('el servicio que tocó, nombrado (T52o)', () => {
    /**
     * El 2026-11-19 el cliente tocó *Corte de pelo* y dos minutos después
     * *Tintura global*, y las dos veces leyó exactamente lo mismo: nada en la
     * pantalla decía cuál había quedado vivo.
     *
     * El título sale del historial y no de la base, y eso **no es un atajo
     * barato**: es lo que mantiene a `resolverAtajo` puro —sin consulta y sin
     * esperar a nadie, que es su requisito— y además es más fiel, porque el
     * título es lo que el cliente vio en la pantalla.
     */

    it('el texto nombra la fila que tocó', () => {
      const decision = resolverAtajo(`srv:${SERVICIO}`, ESTADO_PELADO, toco(CORTE));

      expect(decision).toEqual({
        tipo: 'respuesta',
        origen: 'atajo',
        texto: textoPedirCuando(CORTE),
        servicioId: SERVICIO,
      });
    });

    it('dos filas distintas reciben dos respuestas distintas', () => {
      // El *Hecho cuando* literal, y el caso medido.
      const primera = resolverAtajo(`srv:${SERVICIO}`, ESTADO_PELADO, toco(CORTE));
      const segunda = resolverAtajo('srv:otro-servicio', ESTADO_PELADO, toco(TINTURA));

      expect(primera?.tipo).toBe('respuesta');
      expect(segunda?.tipo).toBe('respuesta');
      expect(primera).not.toEqual(segunda);
    });

    it('cada respuesta nombra lo suyo', () => {
      const texto = (titulo: string): string => {
        const decision = resolverAtajo(`srv:${SERVICIO}`, ESTADO_PELADO, toco(titulo));

        return decision?.tipo === 'respuesta' ? decision.texto : '';
      };

      expect(texto(CORTE)).toContain(CORTE);
      expect(texto(TINTURA)).toContain(TINTURA);
      expect(texto(CORTE)).not.toContain(TINTURA);
    });

    it('el título es el último que tocó, no el primero', () => {
      // La bandeja junta los mensajes y se queda con el **último**
      // `idRespuesta` —*"si tocó dos botones, gana el segundo"*—, así que el
      // texto tiene que nombrar esa misma fila y no la anterior.
      const dosToques: EntradaDelHistorial[] = [
        { rol: 'cliente', texto: CORTE, en: 1 },
        { rol: 'cliente', texto: TINTURA, en: 2 },
      ];
      const decision = resolverAtajo(`srv:${SERVICIO}`, ESTADO_PELADO, dosToques);

      expect(decision?.tipo === 'respuesta' ? decision.texto : '').toContain(TINTURA);
    });

    it('no confunde lo que dijimos nosotros con lo que tocó el cliente', () => {
      // Si mirara la última entrada sin importar de quién es, el texto nombraría
      // un mensaje nuestro y saldría un *"Dale, Dale. ¿Qué día..."*.
      const conRespuesta: EntradaDelHistorial[] = [
        { rol: 'cliente', texto: CORTE, en: 1 },
        { rol: 'agente', texto: 'Algo que contestamos nosotros.', en: 2 },
      ];
      const decision = resolverAtajo(`srv:${SERVICIO}`, ESTADO_PELADO, conRespuesta);

      expect(decision?.tipo === 'respuesta' ? decision.texto : '').toContain(CORTE);
    });

    it('sin nada del cliente en el historial sale el texto de siempre', () => {
      // No puede pasar en producción —el webhook escribe el título antes de que
      // el ciclo lea—, pero el texto no se puede romper si pasara.
      const decision = resolverAtajo(`srv:${SERVICIO}`, ESTADO_PELADO, SIN_HISTORIAL);

      expect(decision?.tipo === 'respuesta' ? decision.texto : '').toBe(TEXTO_PEDIR_CUANDO);
    });

    it('un título vacío tampoco rompe el texto', () => {
      // Meta puede no mandar el `title` de la fila: el parser pone `''`, y el
      // esquema del historial lo guarda igual.
      const decision = resolverAtajo(`srv:${SERVICIO}`, ESTADO_PELADO, toco(''));

      expect(decision?.tipo === 'respuesta' ? decision.texto : '').toBe(TEXTO_PEDIR_CUANDO);
    });

    it('nombrar el servicio no lo manda al modelo', async () => {
      // Lo que no se negocia: el atajo sigue siendo un atajo. Si para nombrar el
      // servicio hubiera que preguntarle a alguien, se perdería lo único que
      // esta rama compra.
      const real = vi.fn(claude);
      const decision = await crearAgenteConAtajos(real)(
        contexto(`srv:${SERVICIO}`, ESTADO_PELADO, toco(CORTE)),
      );

      expect(real).not.toHaveBeenCalled();
      expect(decision).toMatchObject({ origen: 'atajo' });
      expect(decision.tipo === 'respuesta' ? decision.texto : '').toContain(CORTE);
    });
  });

  describe('lo que no se puede resolver cae a Claude', () => {
    it('sin id no hay atajo', () => {
      expect(resolverAtajo(null, CON_PROPUESTA, SIN_HISTORIAL)).toBeNull();
    });

    it('un id que no conocemos no es un error: no es un atajo', () => {
      // Y está bien que así sea: el historial guarda el **título** que el
      // cliente tocó (T24), así que el modelo tiene con qué contestar.
      expect(resolverAtajo('inventado', CON_PROPUESTA, SIN_HISTORIAL)).toBeNull();
      expect(resolverAtajo('', CON_PROPUESTA, SIN_HISTORIAL)).toBeNull();
    });

    it('un `srv:` sin servicio no es un atajo', () => {
      // No eligió nada: es un mensaje mal armado, y preguntarle el día sería
      // seguir una conversación sobre nada.
      expect(resolverAtajo('srv:', CON_PROPUESTA, SIN_HISTORIAL)).toBeNull();
      expect(resolverAtajo('srv:   ', CON_PROPUESTA, SIN_HISTORIAL)).toBeNull();
    });

    it('"Ver otros horarios" sin propuesta no es un atajo', () => {
      // No hay de dónde sacar el servicio. Es la asimetría con `confirmar`, que
      // sí pasa al ejecutor: a éste le falta un argumento obligatorio.
      expect(resolverAtajo('cambiar', ESTADO_PELADO, SIN_HISTORIAL)).toBeNull();
    });

    it('"Confirmar" sin propuesta pasa igual, y el ejecutor contesta', () => {
      // `SIN_PROPUESTA` ya tiene su texto compuesto: resolverlo acá sería
      // duplicar una validación que ya tiene dueño.
      expect(resolverAtajo('confirmar', ESTADO_PELADO, SIN_HISTORIAL)?.tipo).toBe('funcion');
    });
  });

  describe('la cancelación no tiene atajo (decisión del builder, 2026-11-04)', () => {
    /**
     * En WhatsApp un botón no vence, y un "Sí, cancelar" de hace tres días
     * cancelaría el turno **de hoy**, con un cargo del que nunca se le avisó.
     * Con `confirmar` el mismo toque viejo es inofensivo —no hay propuesta y se
     * le dice que no tiene nada para confirmar—; cancelar no perdona igual.
     *
     * **Los botones volvieron en A10 de la 002 y esto no cambió**, que es la
     * parte que conviene no perder: lo que la decisión del 2026-11-04 protege no
     * es que no haya un botón, es que **tocarlo no cancele solo**. RF-1.2.1 pide
     * los botones y los tiene; el toque va al modelo, que lee el título en el
     * historial (T24) y vuelve a mostrar el cargo si el aviso ya no está a la
     * vista (RF-5.2). Las dos cosas conviven, y por eso los ids nuevos también
     * caen acá.
     */
    it('ni el sí ni el no se resuelven acá', () => {
      expect(resolverAtajo('cancelar:si', CON_PROPUESTA, SIN_HISTORIAL)).toBeNull();
      expect(resolverAtajo('cancelar:no', CON_PROPUESTA, SIN_HISTORIAL)).toBeNull();
    });

    it('ni los dos de A10, que son los que hoy salen de verdad', () => {
      // Son los ids de `BOTONES_DEL_AVISO`. Que no se resuelvan acá **es** el
      // diseño: el botón le escribe la respuesta al cliente, no se la ejecuta.
      expect(resolverAtajo('cancelar', CON_PROPUESTA, SIN_HISTORIAL)).toBeNull();
      expect(resolverAtajo('mover', CON_PROPUESTA, SIN_HISTORIAL)).toBeNull();
    });

    it('y `mover` no se cuela por la rama de "Ver otros horarios"', () => {
      // El id es `mover` y no `cambiar` justamente por esto: `cambiar` pide una
      // propuesta, y con una viva habría devuelto `buscar_disponibilidad` con el
      // servicio de **esa** propuesta, que no es el del turno que se quiere
      // mover.
      expect(resolverAtajo('mover', CON_PROPUESTA, SIN_HISTORIAL)).toBeNull();
      expect(resolverAtajo('cambiar', CON_PROPUESTA, SIN_HISTORIAL)?.tipo).toBe('funcion');
    });

    it('tocar "Sí, cancelalo" llega al modelo y no al ejecutor', async () => {
      const real = vi.fn(claude);
      await crearAgenteConAtajos(real)(contexto('cancelar', CON_PROPUESTA));

      expect(real).toHaveBeenCalledTimes(1);
    });

    it('un botón de cancelación de antes del despliegue cae a Claude', async () => {
      // Los mensajes con esos botones viven en los teléfonos. Si alguien toca
      // uno, lo atiende el modelo, que lee "Sí, cancelar" en el historial y
      // vuelve a mostrar el cargo antes de cancelar nada (RF-5.2).
      const real = vi.fn(claude);
      await crearAgenteConAtajos(real)(contexto('cancelar:si', CON_PROPUESTA));

      expect(real).toHaveBeenCalledTimes(1);
    });
  });
});

describe('crearAgenteConAtajos', () => {
  it('un botón que resuelve no llega al modelo', async () => {
    // Esta es la garantía de la latencia, y no un número: si el modelo no se
    // llama, no hay red, no hay tokens y no hay segundos.
    const real = vi.fn(claude);
    const decision = await crearAgenteConAtajos(real)(contexto('confirmar', CON_PROPUESTA));

    expect(real).not.toHaveBeenCalled();
    expect(decision).toMatchObject({ funcion: 'confirmar_turno', origen: 'atajo' });
  });

  it('lo que el cliente escribe sigue yendo al modelo (RNF-5)', async () => {
    // El atajo es un atajo: el recorrido completo se tiene que poder hacer
    // escribiendo, y para eso el camino de texto no cambia en nada.
    const real = vi.fn(claude);
    const decision = await crearAgenteConAtajos(real)(contexto(null, CON_PROPUESTA));

    expect(real).toHaveBeenCalledTimes(1);
    expect(decision).toMatchObject({ origen: 'claude' });
  });

  it('un id que no resuelve también va al modelo', async () => {
    const real = vi.fn(claude);
    await crearAgenteConAtajos(real)(contexto('cambiar', ESTADO_PELADO));

    expect(real).toHaveBeenCalledTimes(1);
  });

  it('el atajo ve el estado del contexto', async () => {
    // Que `cambiar` resuelva desde el agente prueba que la propuesta que mira
    // es la del contexto, y no un estado vacío.
    const decision = await crearAgenteConAtajos(claude)(contexto('cambiar', CON_PROPUESTA));

    expect(decision).toMatchObject({ funcion: 'buscar_disponibilidad', origen: 'atajo' });
  });

  it('contesta un botón en mucho menos que el tope del Hecho cuando', async () => {
    const arranque = Date.now();
    await crearAgenteConAtajos(claude)(contexto('confirmar', CON_PROPUESTA));

    expect(Date.now() - arranque).toBeLessThan(TOPE_DE_LATENCIA_MS);
  });

  it('nombrar el servicio no le cuesta latencia (T52o)', async () => {
    // El historial ya estaba en el contexto: leerlo no agrega una consulta ni
    // una espera. Si alguna vez el título se fuera a buscar a la base, este
    // test es el que lo tiene que notar.
    const diez: EntradaDelHistorial[] = Array.from({ length: 10 }, (_, i) => ({
      rol: 'cliente' as const,
      texto: i === 9 ? CORTE : 'algo que escribió antes',
      en: i + 1,
    }));
    const arranque = Date.now();
    await crearAgenteConAtajos(claude)(contexto(`srv:${SERVICIO}`, ESTADO_PELADO, diez));

    expect(Date.now() - arranque).toBeLessThan(TOPE_DE_LATENCIA_MS);
  });
});
