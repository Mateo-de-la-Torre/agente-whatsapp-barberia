import 'dotenv/config';
import { prisma } from '../db/prisma';
import { interpretarArgumentosDeIds } from './entrada';
import { cargarLosCalendarios, type Calendarios } from './ids';

/**
 * `npm run calendario:ids`: cargarle a una barbería el calendario de escritura
 * y la lista de lectura.
 *
 * Cableado y nada más: los argumentos los lee `entrada.ts` y la escritura la
 * hace `ids.ts`, que son los dos que tienen tests. Lo único de acá es que
 * imprime **cómo estaba la fila y cómo quedó**: es un comando que escribe en la
 * base de verdad, y el que lo corre tiene que poder ver qué cambió.
 */

function fallar(mensaje: string): never {
  console.error(mensaje);
  process.exit(1);
}

function mostrar(titulo: string, calendarios: Calendarios): void {
  console.log(`  ${titulo}`);
  console.log(`    escritura  ${calendarios.escritura ?? '—'}`);
  console.log(
    `    lectura    ${calendarios.lectura.length === 0 ? '—' : calendarios.lectura.join(', ')}`,
  );
}

async function cargar(): Promise<void> {
  const leido = interpretarArgumentosDeIds(process.argv.slice(2));
  if (!leido.ok) fallar(leido.error);

  const { barberiaId, escritura, lectura } = leido.opciones;

  const hecho = await cargarLosCalendarios(prisma, {
    barberiaId,
    cambio: {
      ...(escritura === undefined ? {} : { escritura }),
      ...(lectura === undefined ? {} : { lectura }),
    },
  });

  if (!hecho.ok) fallar(hecho.error);

  const { barberia, antes, despues } = hecho.carga;

  console.log(`${barberia.nombre} (${barberia.id})\n`);
  mostrar('antes', antes);
  console.log('');
  mostrar('ahora', despues);
  console.log('');
  console.log(
    despues.escritura === null
      ? 'Sin calendario de escritura el espejo sigue siendo un no-op: nada se escribe en Google.'
      : 'El espejo ya tiene dónde escribir. Que la cuenta de servicio pueda hacerlo lo prueba ' +
          '`npm run calendario:verificar -- --calendario-de-prueba <id>`.',
  );
  console.log(
    despues.lectura.length === 0
      ? 'Sin calendarios de lectura la relectura no tiene qué leer y la verificación previa no verifica.'
      : 'La relectura de cada ciclo y la verificación previa a confirmar ya miran esos calendarios.',
  );
}

cargar()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });
