import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Node, no navegador: el proyecto es un backend.
    environment: 'node',

    // Los tests viven en tests/, espejando la estructura de src/:
    // tests/domain/blocks.test.ts prueba src/domain/blocks.ts.
    include: ['tests/**/*.test.ts'],

    // Aislamiento de la suite (T52s). `setupFiles` corre una vez por archivo de
    // test y antes de que ese archivo importe nada: ahí se pisan DATABASE_URL y
    // REDIS_URL para que ningun test pueda escribir en la base ni en el Redis
    // del piloto. `globalSetup` corre una sola vez y decide qué hacer cuando la
    // base de test no está: avisar y saltear si no hay Postgres, cortar si
    // Postgres está arriba y la base falta.
    setupFiles: ['./tests/entorno.ts'],
    globalSetup: ['./tests/entorno.global.ts'],

    // Un archivo a la vez. Los tests que van contra Postgres comparten una sola
    // base, así que en paralelo se ven las filas del otro: `tests/prisma`
    // verifica que haya una sola barbería mientras `tests/domain/booking` tiene
    // creadas las suyas de prueba, y el que pierde la carrera falla sin que
    // nadie haya tocado el código. Serial, el suite completo sigue tardando
    // segundos, y cada archivo puede afirmar lo que ve sin pedir permiso.
    fileParallelism: false,
  },
});
