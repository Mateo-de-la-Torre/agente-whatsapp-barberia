/**
 * Las dos URL de la suite, derivadas de las de producción (T52s).
 *
 * Esto es puro a propósito: no toca `process.env`, no abre conexiones y no
 * importa nada. El efecto vive en ./entorno.ts, que es el `setupFiles` de
 * vitest; `prisma/preparar-test.ts` usa estas mismas funciones para que el
 * nombre de la base de test se decida en un solo lugar.
 *
 * Las URL se **derivan** en vez de ser dos variables nuevas (D1, builder
 * 2026-11-25): una variable que hay que acordarse de poner es una variable que
 * alguien no va a poner, y el modo de fallar de esto es volver a escribir sobre
 * datos reales sin que nadie se entere. Por eso las dos funciones **tiran** en
 * vez de devolver algo razonable cuando no pueden derivar con seguridad.
 */
/** El sufijo de la base de test. Si cambia acá, cambia `prisma/preparar-test.ts`. */
export const SUFIJO_BASE = '_test';

/** El índice de Redis de los tests. El 0 es el del piloto. */
export const INDICE_REDIS = '1';

/**
 * El mismo valor por omisión que `campoRedisUrl` de `src/config/env.redis.ts`.
 * Está repetido a propósito: importarlo de allá congelaría la URL vieja antes
 * de que esto alcance a pisarla, que es justo lo que no puede pasar. El test
 * del canario verifica que los dos valores no se separen.
 */
export const REDIS_POR_OMISION = 'redis://localhost:6379';

/**
 * Una URL sin credenciales, para poder nombrarla en un mensaje de error. Una
 * cadena de conexión lleva la contraseña adentro y los errores se leen en
 * consolas, en CI y en capturas de pantalla.
 */
export function sinCredenciales(url: string): string {
  try {
    const u = new URL(url);
    u.username = '';
    u.password = '';
    return u.toString();
  } catch {
    return '(una URL que no se pudo leer)';
  }
}

function reescribir(url: string, variable: string, cambiar: (u: URL) => void): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(
      `${variable} no es una URL que se pueda leer, así que la suite no se puede aislar ` +
        'de la base del piloto. Revisá el .env.',
    );
  }
  cambiar(u);
  return u.toString();
}

/**
 * La base de test a partir de la de producción: el mismo servidor, el mismo
 * usuario y la misma query —`?schema=public` incluido—, con el nombre de la
 * base sufijado.
 *
 * Es idempotente: una `DATABASE_URL` que ya apunte a una base `_test` se deja
 * como está en vez de terminar en `barberia_test_test`.
 */
export function baseDeTest(url: string): string {
  const derivada = reescribir(url, 'DATABASE_URL', (u) => {
    const nombre = u.pathname.slice(1);
    if (nombre === '') {
      throw new Error(
        `DATABASE_URL no nombra ninguna base (${sinCredenciales(url)}), así que no hay de ` +
          'dónde derivar la de test.',
      );
    }
    u.pathname = nombre.endsWith(SUFIJO_BASE) ? `/${nombre}` : `/${nombre}${SUFIJO_BASE}`;
  });

  // La red de seguridad, y es el punto entero de este archivo: si la derivación
  // no terminó en la base de test, se corta acá y no cuando un `deleteMany` mal
  // escrito ya pasó por arriba de una fila de verdad. Es lo que ya pasó una vez.
  if (!new URL(derivada).pathname.endsWith(SUFIJO_BASE)) {
    throw new Error(
      `El aislamiento de la suite falló: la base derivada es ${sinCredenciales(derivada)} ` +
        `y tendría que terminar en "${SUFIJO_BASE}". No se corre nada contra la base del piloto.`,
    );
  }

  return derivada;
}

/** El Redis de test: el mismo servidor, otro índice. */
export function redisDeTest(url: string): string {
  const derivada = reescribir(url, 'REDIS_URL', (u) => {
    u.pathname = `/${INDICE_REDIS}`;
  });

  if (new URL(derivada).pathname !== `/${INDICE_REDIS}`) {
    throw new Error(
      `El aislamiento de la suite falló: el Redis derivado es ${sinCredenciales(derivada)} ` +
        `y tendría que usar el índice ${INDICE_REDIS}.`,
    );
  }

  return derivada;
}
