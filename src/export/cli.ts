// Este archivo es un punto de entrada, como `src/simulador/cli.ts`, y tampoco
// importa `src/config/env.ts`: el export necesita la base y nada más. La línea
// de dotenv va primero por lo mismo que allá —sin ella el `.env` se cargaría de
// rebote por el primer módulo que alguien importe—.
import 'dotenv/config';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { leerEnvBase } from '../config/env.db';
import { cerrarTurnosVencidos } from '../domain/booking';
import { aLocal } from '../domain/time';
import { prisma } from '../db/prisma';
import { elegirBarberia } from '../simulador/entrada';
import { carpetaPorOmision, interpretarArgumentos } from './entrada';
import { exportarBarberia } from './exportar';

/**
 * `npm run exportar`: los datos de una barbería a CSV (RNF-7, principio 6).
 *
 * Es un script de línea de comandos y no una pantalla, que es lo que el plan ya
 * había decidido: el barbero no aprende una herramienta nueva (principio 1) y el
 * builder lo corre a pedido. Si algún día se vende a muchas barberías, hay que
 * revisarlo.
 *
 * Este archivo es **cableado**: lee los argumentos, elige la barbería, escribe
 * los archivos y dice dónde quedaron. Lo que se puede probar vive al lado y
 * tiene tests: `csv.ts` (el idioma del archivo), `entrada.ts` (los argumentos y
 * la carpeta) y `exportar.ts` (las consultas y las columnas).
 *
 * `elegirBarberia` se reusa del simulador en vez de duplicarla: es genérica y ya
 * tiene resueltos los tres casos —ninguna barbería cargada, un id que no
 * existe, y más de una sin elegir—. Si un tercer punto de entrada la necesita,
 * se mueve a un módulo compartido.
 */

async function main(): Promise<void> {
  try {
    await exportar();
  } finally {
    await prisma.$disconnect();
  }
}

async function exportar(): Promise<void> {
  const leido = interpretarArgumentos(process.argv.slice(2));
  if (!leido.ok) return fallar(leido.error);

  // Antes de tocar la base, para que lo que haya que leer sea qué variable
  // falta y no treinta líneas de pila de Prisma.
  try {
    leerEnvBase();
  } catch (error) {
    return fallar(error instanceof Error ? error.message : String(error));
  }

  const elegida = elegirBarberia(
    await prisma.barberia.findMany({
      select: { id: true, nombre: true, zonaHoraria: true },
      orderBy: { nombre: 'asc' },
    }),
    leido.opciones.barberiaId,
  );
  if (!elegida.ok) return fallar(elegida.error);
  const barberia = elegida.barberia;

  // El turno que ya terminó no se lleva como `confirmado` (T52q). Acá va el
  // barrido de la barbería **entera** —el ciclo cierra solo los del cliente que
  // escribe— porque este es el único lugar por donde los datos salen, y porque
  // `exportarBarberia` es de solo lectura y conviene que siga siéndolo.
  const { marcados } = await cerrarTurnosVencidos(prisma, {
    barberiaId: barberia.id,
    ahora: new Date(),
  });
  if (marcados > 0) {
    const cuantos =
      marcados === 1
        ? '1 turno que ya había terminado pasó'
        : `${marcados} turnos que ya habían terminado pasaron`;
    console.log(`${cuantos} a "completado" antes de exportar.`);
  }

  const archivos = await exportarBarberia(prisma, {
    barberiaId: barberia.id,
    zonaHoraria: barberia.zonaHoraria,
  });

  // El día de hoy en la zona de la barbería y no en la del servidor: el export
  // es una foto de su día, no del nuestro.
  const hoy = aLocal(new Date(), barberia.zonaHoraria).fecha;
  const carpeta = resolve(leido.opciones.salida ?? carpetaPorOmision(barberia.nombre, hoy));
  await mkdir(carpeta, { recursive: true });

  for (const archivo of archivos) {
    await writeFile(resolve(carpeta, archivo.nombre), archivo.contenido, 'utf8');
  }

  console.log(`Datos de ${barberia.nombre} en ${carpeta}`);
  for (const archivo of archivos) {
    console.log(`  ${archivo.nombre}  ${archivo.filas} filas`);
  }
  console.log('\nLos archivos tienen nombres y teléfonos de personas: no se commitean.');
}

function fallar(mensaje: string): void {
  console.error(mensaje);
  process.exitCode = 1;
}

void main();
