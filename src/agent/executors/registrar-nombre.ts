import type { PrismaClient } from '@prisma/client';
import type { PuertosDelEspejo } from './espejo';

/**
 * Guardar cómo se llama el cliente (RF-1.4) y cambiarlo cuando lo pide
 * (RF-1.5).
 *
 * Es el primer ejecutor que escribe, y lo único que escribe es una columna de
 * la fila del propio cliente. Nada de esto condiciona nada: por RF-1.1 todo
 * —precios, disponibilidad, agendar, cancelar— funciona sin nombre, y por
 * RF-1.3 si el cliente nunca lo contesta el turno sigue en pie. El nombre es
 * para que el barbero no lea un número de teléfono en el Calendar.
 */

/**
 * Lo que este ejecutor necesita de Prisma: la fila del cliente, que es lo que
 * escribe, y sus turnos, para saber **qué eventos** hay que reescribir.
 */
export type BaseDeClientes = Pick<PrismaClient, 'cliente' | 'turno'>;

/**
 * Partículas que van en minúscula adentro de un nombre: "Juan de la Torre".
 * Al principio no, que ahí son el nombre.
 */
const PARTICULAS = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'da', 'di', 'van', 'von']);

/**
 * El nombre como lo va a leer el barbero en el Calendar, no como salió del
 * teclado del celular: "juan" se guarda "Juan" y "JUAN CARLOS", "Juan Carlos".
 *
 * Toca **solo** lo que no es una decisión de quien escribe. Una palabra con una
 * mayúscula adentro ya viene con forma propia —"McCarthy", "JP"— y se deja tal
 * cual; el nombre entero en mayúsculas, en cambio, es la tecla trabada o el
 * teclado del cliente más grande, que es justo el caso que el barbero marcó
 * como difícil.
 *
 * Exportada porque se prueba sola: es la única parte de este ejecutor que no
 * necesita Postgres para decir si está bien.
 */
export function capitalizar(nombre: string): string {
  // Un nombre entero en mayúsculas se baja antes de capitalizar. "JP" no entra:
  // dos letras pueden ser como alguien se llama, no un grito.
  const letras = nombre.match(/\p{L}/gu) ?? [];
  const base =
    letras.length > 2 && nombre === nombre.toLocaleUpperCase('es')
      ? nombre.toLocaleLowerCase('es')
      : nombre;

  return base
    .split(' ')
    .map((palabra, indice) => {
      if (palabra !== palabra.toLocaleLowerCase('es')) return palabra;
      if (indice > 0 && PARTICULAS.has(palabra)) return palabra;

      return palabra.charAt(0).toLocaleUpperCase('es') + palabra.slice(1);
    })
    .join(' ');
}

export type SalidaRegistrarNombre =
  { resultado: 'ok'; nombre: string } | { resultado: 'NOMBRE_INVALIDO' };

export async function registrarNombre(
  db: BaseDeClientes,
  contexto: { barberiaId: string; clienteId: string; ahora: Date },
  argumentos: { nombre: string },
  puertos: PuertosDelEspejo,
): Promise<SalidaRegistrarNombre> {
  // Normaliza acá y no solo en el esquema de T32, aunque por el camino de
  // Claude ya venga recortado: este ejecutor también lo van a llamar los atajos
  // de T45, y un nombre a medio limpiar queda escrito para siempre en la agenda
  // del barbero. Lo de adentro no lo hace nadie más: el teclado del celular
  // mete espacios de más y "Ana   María" se lee mal en el saludo, y lo mismo pasa
  // con el "juan" en minúscula que termina en la agenda del barbero.
  const nombre = capitalizar(argumentos.nombre.trim().replace(/\s+/g, ' '));

  // Solo puede pasar si alguien llamó sin validar: el esquema ya exige que
  // quede algo. Vale la rama igual, porque la alternativa es escribir un nombre
  // vacío y que el barbero vea un cliente sin identificar y sin teléfono.
  if (nombre.length === 0) return { resultado: 'NOMBRE_INVALIDO' };

  // **El nombre que ya estaba no se vuelve a escribir (A6).** Medido dos veces
  // —el 2026-11-21 y el Anexo 3—: el modelo llamó a esta herramienta con el
  // nombre que el propio prompt le acababa de dar (`systemPrompt.ts:547` dice
  // *"ya lo tenés guardado"*), y la fila recibió el mismo valor que ya tenía.
  //
  // Escribirlo no rompía nada; lo que cuesta está abajo. `reescribirSusEventos`
  // encola un job **por cada turno futuro**, así que una escritura que no
  // cambia nada manda a reescribir eventos de Google idénticos a los que ya
  // están. Por eso la comparación corta antes de las dos cosas.
  //
  // Va **después** de normalizar, que es la mitad fina: `"  mateo "` es el
  // mismo nombre que `"Mateo"`, y compararlo crudo lo dejaría pasar.
  //
  // Si la fila no existe o no es de esta barbería, esto no decide nada: sigue
  // de largo y la escritura de abajo es la que avisa, para que el error salga
  // de un solo lugar.
  const guardado = await db.cliente.findFirst({
    where: { id: contexto.clienteId, barberiaId: contexto.barberiaId },
    select: { nombre: true },
  });

  if (guardado !== null && guardado.nombre === nombre) return { resultado: 'ok', nombre };

  // `updateMany` y no `update` para poder exigir **también** la barbería: el
  // `clienteId` lo pone el backend desde la conversación y no el modelo, así
  // que uno ajeno sería un bug nuestro, pero un bug que escribe en la fila de
  // otro inquilino no se nota nunca. Así no escribe y se ve.
  const { count } = await db.cliente.updateMany({
    where: { id: contexto.clienteId, barberiaId: contexto.barberiaId },
    data: { nombre },
  });

  if (count === 0) {
    throw new Error(
      `registrar_nombre: el cliente ${contexto.clienteId} no es de la barbería ` +
        `${contexto.barberiaId}, o no existe. No se escribió nada.`,
    );
  }

  await reescribirSusEventos(db, contexto, puertos);

  return { resultado: 'ok', nombre };
}

/**
 * Pide que se reescriba el evento de cada turno que el cliente tiene por delante
 * (RF-2.3). Hasta acá esos eventos decían el servicio y un teléfono.
 *
 * **Todos los futuros confirmados y no solo el próximo** (decisión del builder,
 * 2026-12-03). En el caso normal es lo mismo —una fila, un job—, pero así no
 * depende de que RF-3.5 se cumpla: la base permite dos turnos activos, y el
 * segundo se quedaría con el teléfono en el título para siempre.
 *
 * Nada de esto puede voltear la respuesta: el nombre **ya está escrito**, así
 * que un Redis caído no puede hacer que el cliente reciba un error por algo que
 * sí se guardó. Es el mismo criterio de D10 que usa `confirmar-turno.ts`.
 */
async function reescribirSusEventos(
  db: BaseDeClientes,
  contexto: { barberiaId: string; clienteId: string; ahora: Date },
  puertos: PuertosDelEspejo,
): Promise<void> {
  try {
    const turnos = await db.turno.findMany({
      where: {
        barberiaId: contexto.barberiaId,
        clienteId: contexto.clienteId,
        estado: 'confirmado',
        inicio: { gte: contexto.ahora },
      },
      select: { id: true },
    });

    for (const turno of turnos) {
      await puertos.encolarActualizacion(turno.id);
    }
  } catch (error) {
    console.error(
      `[calendario] no se pudieron encolar los eventos del cliente ${contexto.clienteId}:`,
      error,
    );
  }
}
