/**
 * La sonda que corre una sola vez por corrida, antes de todos los archivos
 * (T52s, decisión D2 del builder del 2026-11-25).
 *
 * El problema que resuelve: los veinte archivos que van contra Postgres se
 * saltean solos cuando no pueden abrir la base, y eso está bien para la máquina
 * recién clonada sin Docker —`npm test` tiene que pasar igual—, pero convierte
 * un olvido de preparar la base de test en cientos de tests salteados que se
 * leen como verde. Los dos casos se distinguen acá:
 *
 * - no se llega al servidor  → aviso y seguir, los tests se saltean como siempre;
 * - el servidor contesta pero la base de test no existe → **se corta la corrida**,
 *   con el comando para crearla.
 *
 * La distinción no se hace por el texto del error: Prisma 5.22 devuelve estos
 * dos casos como `PrismaClientInitializationError` sin `code` ni `errorCode`, y
 * lo único que los separa es un mensaje en inglés que cambia entre versiones. Se
 * hace preguntándole a la base de mantenimiento, que es SQL y no cambia.
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { baseDeTest, sinCredenciales } from './aislar';

/** La base que trae cualquier Postgres y que sirve para preguntar por las otras. */
const BASE_DE_MANTENIMIENTO = 'postgres';

const COMO_PREPARARLA = 'npm run test:db';

async function seAbre(url: string): Promise<boolean> {
  const prisma = new PrismaClient({ datasourceUrl: url });
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }
}

async function existeLaBase(urlMantenimiento: string, nombre: string): Promise<boolean> {
  const prisma = new PrismaClient({ datasourceUrl: urlMantenimiento });
  try {
    const filas = await prisma.$queryRaw<
      { existe: number }[]
    >`SELECT 1 AS existe FROM pg_database WHERE datname = ${nombre}`;
    return filas.length > 0;
  } catch {
    // Si no se puede ni preguntar, no se inventa una respuesta: se trata como
    // que no se llegó, que es el camino que saltea en vez de cortar.
    return true;
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }
}

function avisar(motivo: string): void {
  console.warn(
    `\n[tests] ${motivo}\n` +
      '        Los tests que necesitan Postgres se van a saltear: mirá el número de\n' +
      `        "skipped" en el resumen. Para correrlos: docker compose up -d && ${COMO_PREPARARLA}\n`,
  );
}

export default async function preparar(): Promise<void> {
  // La URL se deriva acá en vez de leerla ya pisada: este archivo corre en el
  // proceso principal, donde `setupFiles` todavía no pasó, y depender del orden
  // de los imports para algo que decide si se corta la corrida sería frágil.
  const produccion = process.env.DATABASE_URL;
  if (produccion === undefined || produccion === '') {
    avisar('no hay DATABASE_URL en el entorno.');
    return;
  }

  const url = baseDeTest(produccion);

  if (await seAbre(url)) return;

  const u = new URL(url);
  const nombre = u.pathname.slice(1);
  u.pathname = `/${BASE_DE_MANTENIMIENTO}`;
  const mantenimiento = u.toString();

  if (!(await seAbre(mantenimiento))) {
    avisar(`no se llega a Postgres en ${u.host}.`);
    return;
  }

  // El servidor contesta: entonces esto no es "no tengo Docker", es "falta
  // preparar la base de test". Cortar es lo correcto, porque la alternativa es
  // un verde con cientos de tests salteados.
  if (!(await existeLaBase(mantenimiento, nombre))) {
    throw new Error(
      `\nPostgres está arriba en ${u.host} pero la base de test "${nombre}" no existe.\n\n` +
        `  Creala y cargala con:  ${COMO_PREPARARLA}\n\n` +
        'No se corre la suite contra la base del piloto: para eso existe este chequeo (T52s).\n',
    );
  }

  throw new Error(
    `\nLa base de test ${sinCredenciales(url)} existe pero no se pudo abrir.\n` +
      'Suele ser permisos del usuario de la cadena de conexión.\n',
  );
}
