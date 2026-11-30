/**
 * Aislamiento de la suite (T52s): ningún test escribe en la base ni en el Redis
 * del piloto.
 *
 * Esto corre como `setupFiles` de vitest, o sea una vez por archivo de test y
 * **antes** de que ese archivo importe nada. Lo único que hace es derivar las
 * dos URL de infraestructura —en ./aislar.ts, que es puro— y pisarlas en
 * `process.env`.
 *
 * Por qué el entorno y no `src/db/`: cada archivo de test se arma su propio
 * `new PrismaClient()` y ninguno importa `src/db/prisma.ts`, así que lo único
 * que los veinte leen por igual es `process.env`. Y `src/config/env.redis.ts`
 * **congela** su URL al importarse, así que el pisado tiene que pasar antes:
 * por eso este archivo no importa nada de `src/`, ni siquiera para verificar.
 *
 * El `dotenv` de acá abajo es el que carga el `.env` en `process.env`. Después,
 * los `import 'dotenv/config'` que tienen los tests y los `env.*.ts` no vuelven
 * a tocar estas dos variables, porque dotenv no pisa lo que ya está cargado. De
 * ese detalle cuelga todo el arreglo.
 */
import 'dotenv/config';
import { REDIS_POR_OMISION, baseDeTest, redisDeTest } from './aislar';

/**
 * Pisa las dos variables. Exportada para que el canario pueda comprobar que
 * correrla dos veces no cambia nada, que es lo que pasa de verdad: vitest
 * importa este archivo una vez por archivo de test.
 */
export function aislar(): void {
  const base = process.env.DATABASE_URL;

  // Sin `DATABASE_URL` no hay nada que pisar ni nada que romper: los veinte
  // archivos que van contra Postgres se saltean solos cuando no pueden abrir la
  // base. Es el caso de la máquina recién clonada, sin `.env`.
  if (base !== undefined && base !== '') process.env.DATABASE_URL = baseDeTest(base);

  // Redis **sí** se pisa aunque la variable falte, y esa es la diferencia que
  // importa: `campoRedisUrl` tiene valor por omisión, así que sin esta línea una
  // máquina sin `REDIS_URL` en el `.env` correría la suite contra el índice 0,
  // que es el del piloto.
  const redis = process.env.REDIS_URL;
  process.env.REDIS_URL = redisDeTest(
    redis === undefined || redis === '' ? REDIS_POR_OMISION : redis,
  );
}

aislar();
