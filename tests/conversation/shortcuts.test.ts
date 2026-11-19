import { describe, expect, it, vi } from 'vitest';
import type { Agente, ContextoDelAgente } from '../../src/conversation/orchestrator';
import type { EstadoConversacion } from '../../src/conversation/state';
import {
  crearAgenteConAtajos,
  resolverAtajo,
  TOPE_DE_LATENCIA_MS,
} from '../../src/conversation/shortcuts';
import { TEXTO_PEDIR_CUANDO } from '../../src/messages/compose';

/**
 * Los atajos de botón (T45).
 *
 * Este archivo no toca Redis, ni Postgres, ni la red: `resolverAtajo` es una
 * función pura, y que lo sea es justamente lo que hace que un botón conteste en
 * milisegundos. Los dos tests del final son los que fijan eso.
 */

const SERVICIO = 'servicio-1';
const AHORA = new Date('2026-11-04T15:00:00Z');

const ESTADO_PELADO: EstadoConversacion = {
  id: 'conversacion-1',
  derivada: false,
  derivadaHasta: null,
  repreguntas: 0,
  turnoOfrecido: false,
  propuesta: null,
  horariosOfrecidos: null,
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

function contexto(idRespuesta: string | null, estado = ESTADO_PELADO): ContextoDelAgente {
  return {
    barberia: { id: 'barberia-1', telefonoAdmin: '543415550000', zonaHoraria: 'America/Cordoba' },
    cliente: { id: 'cliente-1', nombre: 'Ana' },
    estado,
    mensajes: [],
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
      expect(resolverAtajo(`srv:${SERVICIO}`, ESTADO_PELADO)).toEqual({
        tipo: 'respuesta',
        origen: 'atajo',
        texto: TEXTO_PEDIR_CUANDO,
      });
    });

    it('la pregunta no sale de la base ni nombra el servicio', () => {
      // Lo que hace que el atajo sea instantáneo: el `id` no se resuelve contra
      // nada. El servicio no se pierde porque el historial guarda el título que
      // el cliente tocó (T24), y de ahí lo lee el modelo cuando conteste.
      const decision = resolverAtajo(`srv:${SERVICIO}`, ESTADO_PELADO);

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
      expect(resolverAtajo('confirmar', CON_PROPUESTA)).toEqual({
        tipo: 'funcion',
        origen: 'atajo',
        funcion: 'confirmar_turno',
        argumentos: {},
      });
    });

    it('"Ver otros horarios" vuelve a buscar, con el servicio de la propuesta', () => {
      expect(resolverAtajo('cambiar', CON_PROPUESTA)).toEqual({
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
      const resueltos = todos.map((id) => resolverAtajo(id, CON_PROPUESTA));

      expect(resueltos.every((decision) => decision !== null)).toBe(true);
    });

    it('todo lo que resuelve dice que salió de un atajo', () => {
      // `origen` es lo que hace que el promedio de latencia de RNF-1 no mienta:
      // mezclar atajos de 50 ms con llamadas al modelo de segundos lo arruina.
      const todos = ['srv:x', 'confirmar', 'cambiar'];
      const origenes = todos.map((id) => resolverAtajo(id, CON_PROPUESTA)?.origen);

      expect(origenes).toEqual(['atajo', 'atajo', 'atajo']);
    });
  });

  describe('lo que no se puede resolver cae a Claude', () => {
    it('sin id no hay atajo', () => {
      expect(resolverAtajo(null, CON_PROPUESTA)).toBeNull();
    });

    it('un id que no conocemos no es un error: no es un atajo', () => {
      // Y está bien que así sea: el historial guarda el **título** que el
      // cliente tocó (T24), así que el modelo tiene con qué contestar.
      expect(resolverAtajo('inventado', CON_PROPUESTA)).toBeNull();
      expect(resolverAtajo('', CON_PROPUESTA)).toBeNull();
    });

    it('un `srv:` sin servicio no es un atajo', () => {
      // No eligió nada: es un mensaje mal armado, y preguntarle el día sería
      // seguir una conversación sobre nada.
      expect(resolverAtajo('srv:', CON_PROPUESTA)).toBeNull();
      expect(resolverAtajo('srv:   ', CON_PROPUESTA)).toBeNull();
    });

    it('"Ver otros horarios" sin propuesta no es un atajo', () => {
      // No hay de dónde sacar el servicio. Es la asimetría con `confirmar`, que
      // sí pasa al ejecutor: a éste le falta un argumento obligatorio.
      expect(resolverAtajo('cambiar', ESTADO_PELADO)).toBeNull();
    });

    it('"Confirmar" sin propuesta pasa igual, y el ejecutor contesta', () => {
      // `SIN_PROPUESTA` ya tiene su texto compuesto: resolverlo acá sería
      // duplicar una validación que ya tiene dueño.
      expect(resolverAtajo('confirmar', ESTADO_PELADO)?.tipo).toBe('funcion');
    });
  });

  describe('la cancelación no tiene atajo (decisión del builder, 2026-11-04)', () => {
    /**
     * Los botones se fueron de `compose.ts` con la misma decisión: en WhatsApp
     * un botón no vence, y un "Sí, cancelar" de hace tres días cancelaría el
     * turno **de hoy**, con un cargo del que nunca se le avisó. Con `confirmar`
     * el mismo toque viejo es inofensivo —no hay propuesta y se le dice que no
     * tiene nada para confirmar—; cancelar no perdona igual.
     */
    it('ni el sí ni el no se resuelven acá', () => {
      expect(resolverAtajo('cancelar:si', CON_PROPUESTA)).toBeNull();
      expect(resolverAtajo('cancelar:no', CON_PROPUESTA)).toBeNull();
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
});
