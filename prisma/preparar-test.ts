/**
 * Prepara la base contra la que corre la suite (T52s).
 *
 *   npm run test:db
 *
 * Hace las tres cosas que hacen falta y ninguna más: crea `barberia_test` si no
 * está, aplica las migraciones y carga el seed. El nombre no se elige acá: sale
 * de `baseDeTest`, la misma función que usa el `setupFiles` de vitest, para que
 * la base que se prepara y la base contra la que se corre no se puedan separar.
 *
 * El seed hace falta porque `tests/prisma/seed.test.ts` es el único archivo que
 * afirma sobre los datos del piloto en vez de crear los suyos, y
 * `tests/prisma/migracion.test.ts` le pregunta a Postgres por las restricciones
 * aplicadas: sin migraciones y sin seed, esos dos fallan.
 *
 * Es idempotente: correrlo dos veces no rompe nada.
 */
import { execFileSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';
import { leerEnvBase } from '../src/config/env.db';
import { baseDeTest, sinCredenciales } from '../tests/aislar';

/** La base que trae cualquier Postgres y desde la que se pueden crear las otras. */
const BASE_DE_MANTENIMIENTO = 'postgres';

function urlDeMantenimiento(url: string): string {
  const u = new URL(url);
  u.pathname = `/${BASE_DE_MANTENIMIENTO}`;
  return u.toString();
}

/**
 * `CREATE DATABASE` no acepta parámetros, así que el nombre va interpolado y
 * eso obliga a mirarlo. No viene de afuera —sale de derivar DATABASE_URL— pero
 * el día que alguien ponga una base con comillas en el nombre, que falle acá y
 * no en una consulta armada a mano.
 */
function nombreSeguro(nombre: string): string {
  if (!/^[A-Za-z0-9_]+$/.test(nombre)) {
    throw new Error(
      `El nombre de la base de test tiene caracteres que no se pueden usar sin comillar: ` +
        `"${nombre}". Cambiá el nombre de la base en DATABASE_URL.`,
    );
  }
  return nombre;
}

async function crearSiFalta(urlTest: string): Promise<void> {
  const nombre = nombreSeguro(new URL(urlTest).pathname.slice(1));
  const mantenimiento = urlDeMantenimiento(urlTest);
  const prisma = new PrismaClient({ datasourceUrl: mantenimiento });

  try {
    const filas = await prisma.$queryRaw<
      { existe: number }[]
    >`SELECT 1 AS existe FROM pg_database WHERE datname = ${nombre}`;

    if (filas.length > 0) {
      console.log(`La base "${nombre}" ya existe.`);
      return;
    }

    await prisma.$executeRawUnsafe(`CREATE DATABASE "${nombre}"`);
    console.log(`Base "${nombre}" creada.`);
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }
}

function correrPrisma(urlTest: string, argumentos: string[]): void {
  // Sin shell y sin `npx`: se invoca el CLI de Prisma con el mismo node que
  // corre esto, que es lo único que funciona igual en Windows y en Linux.
  execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), ...argumentos], {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: urlTest },
  });
}

async function main(): Promise<void> {
  const urlTest = baseDeTest(leerEnvBase().databaseUrl);
  console.log(`Preparando ${sinCredenciales(urlTest)}`);

  await crearSiFalta(urlTest);

  console.log('\nMigraciones:');
  correrPrisma(urlTest, ['migrate', 'deploy']);

  console.log('\nDatos del piloto:');
  correrPrisma(urlTest, ['db', 'seed']);

  console.log('\nListo: `npm test` ya corre contra la base de test.');
}

main().catch((error: unknown) => {
  console.error(`\n${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
