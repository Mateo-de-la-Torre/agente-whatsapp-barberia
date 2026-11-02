import type { PrismaClient } from '@prisma/client';
import { telefonoCanonico } from '../webhook/telefono';

/**
 * De quién viene el mensaje, antes de cualquier otra cosa (RF-6.12).
 *
 * En la base hay dos teléfonos por barbería y no son lo mismo: `telefono` es el
 * número **del negocio** en la Cloud API, el que recibe, y `telefonoAdmin` es el
 * número **personal del barbero**, desde donde él escribe y donde recibe los
 * avisos. Si el remitente es el segundo, el mensaje no entra al circuito del
 * cliente: no se crea `Cliente`, no se crea `Conversacion` y no se llama a
 * Claude.
 *
 * No es un caso hipotético. RF-6.3 le manda un aviso al barbero cada vez que
 * una conversación se deriva; si contesta "ya le escribo yo", sin este corte el
 * agente lo lee como un cliente nuevo, le pide el nombre y le ofrece un turno
 * —y queda una fila de `Cliente` con su propio número, para siempre—.
 *
 * Lo que **sí** se le responde al barbero es que esa función todavía no está
 * disponible, y eso no se decide acá: el texto es de T41 y el envío de T44. El
 * tratamiento real de sus instrucciones es la 001b, y esta clasificación es el
 * único lugar donde se engancha.
 */

/** Lo único que estas funciones necesitan de Prisma. */
export type BaseClientes = Pick<PrismaClient, 'cliente'>;

/**
 * Lo poco de la barbería que hace falta para saber quién escribe.
 *
 * Es a propósito el tipo mínimo y no la fila entera: con la fila a mano, la
 * comparación contra `Barberia.telefono` —el número del negocio— queda a un
 * descuido de distancia, y confundir las dos columnas hace que el barbero no
 * sea reconocido nunca.
 */
export interface BarberiaDelMensaje {
  /** `Barberia.id`. Está para poder nombrarla en un log sin escribir el número. */
  id: string;
  /** El teléfono personal del barbero, tal como esté guardado. */
  telefonoAdmin: string;
  /** `Barberia.zonaHoraria`: con esto el compositor puede decir "hoy" y "mañana" (T41). */
  zonaHoraria: string;
}

/**
 * Quién escribe. Unión discriminada y no un objeto con `esAdmin` más un cliente
 * opcional: el administrador **no tiene** `clienteId`, y ese estado imposible no
 * tiene que poder escribirse.
 */
export type Remitente =
  | { tipo: 'administrador' }
  | {
      tipo: 'cliente';
      clienteId: string;
      /** `null` mientras no lo haya dado: es lo que dispara RF-1.2. */
      nombre: string | null;
    };

/**
 * ¿Escribe el barbero? Las dos puntas pasan por `telefonoCanonico` (D12): el
 * remitente ya viene canónico desde el parser, pero el `telefonoAdmin` lo cargó
 * una persona al dar de alta la barbería y llega como lo escribió —el seed del
 * piloto lo guarda en `+549…`—. Sin normalizar los dos lados, el barbero deja de
 * ser reconocido según cómo esté cargada la columna.
 *
 * **No tira nunca.** Preguntar quién escribe no puede ser lo que voltee el
 * ciclo: un `telefonoAdmin` ilegible es configuración mal cargada de esa
 * barbería, y que por eso dejen de ser atendidos todos sus clientes es mucho
 * peor que no reconocer al barbero. Lo que no puede pasar —y no pasa, porque la
 * comparación exige dos números legibles— es que un número ilegible y otro se
 * igualen en la cadena vacía y **cualquier cliente** pase a ser administrador.
 */
export function esAdministrador(barberia: BarberiaDelMensaje, telefono: string): boolean {
  const admin = canonicoONulo(barberia.telefonoAdmin);
  if (admin === null) {
    console.warn(
      `[remitente] la barbería ${barberia.id} tiene un telefonoAdmin que no se puede leer: ` +
        'nadie va a ser reconocido como administrador (RF-6.12). Revisá Barberia.telefonoAdmin.',
    );
    return false;
  }

  // `admin` ya es un número legible, porque arriba se cortó si no lo era, y
  // ningún número legible es `null`: un remitente ilegible no iguala a nada. Es
  // ese corte el que sostiene toda la garantía —sin él, dos números ilegibles se
  // encontrarían en el mismo valor y **cualquier cliente** de una barbería mal
  // cargada pasaría a ser el barbero—, y hay un test que lo fija.
  return canonicoONulo(telefono) === admin;
}

/**
 * Clasifica el mensaje y, **solo si es de un cliente**, lo resuelve en la base:
 * devuelve su fila, creándola si es la primera vez que escribe.
 *
 * El cliente se crea acá y no en el orquestador porque es lo que hace que el
 * corte del administrador sea verificable: la única puerta por la que nace un
 * `Cliente` tiene la clasificación puesta adelante.
 *
 * Lo que no hace es abrir la `Conversacion`: eso necesita saber si arranca una
 * sesión nueva, y quien lo sabe es el historial de Redis (T24). Es de
 * `state.ts`, en el paso siguiente del ciclo.
 */
export async function clasificarRemitente(
  db: BaseClientes,
  barberia: BarberiaDelMensaje,
  telefono: string,
): Promise<Remitente> {
  if (esAdministrador(barberia, telefono)) return { tipo: 'administrador' };

  // Acá sí se exige un número legible, al revés que arriba: un `telefonoAdmin`
  // mal cargado afecta a toda la barbería, pero un remitente ilegible es este
  // mensaje y nada más, y guardarlo como vino deja una fila que no va a
  // coincidir con nada nunca más (D12). El parser ya lo normalizó en el borde,
  // así que esto es un invariante y no un caso esperado.
  const canonico = telefonoCanonico(telefono);

  // Upsert y no buscar-y-crear: dos mensajes del mismo desconocido llegando
  // juntos harían que el segundo choque con el `@@unique([barberiaId,
  // telefono])`. El lock (T25) debería impedirlo, pero el que paga si no lo
  // impide es un cliente que escribe por primera vez.
  const cliente = await db.cliente.upsert({
    where: { barberiaId_telefono: { barberiaId: barberia.id, telefono: canonico } },
    create: { barberiaId: barberia.id, telefono: canonico },
    update: {},
    select: { id: true, nombre: true },
  });

  // Se devuelve el nombre y no un "es nuevo": lo que decide si hay que pedirlo
  // es que no esté (RF-1.2), y así también se le pide al cliente que ya tenía
  // fila de un turno cargado a mano pero nunca dio su nombre.
  return { tipo: 'cliente', clienteId: cliente.id, nombre: cliente.nombre };
}

/** La forma canónica, o `null` si lo que llegó no es un teléfono. */
function canonicoONulo(entrada: string): string | null {
  try {
    return telefonoCanonico(entrada);
  } catch {
    return null;
  }
}
