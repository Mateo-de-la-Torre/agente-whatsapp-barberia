import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  NOMBRE_COLA_CALENDARIO,
  NOMBRE_JOB_ACTUALIZAR,
  NOMBRE_JOB_BORRAR,
  NOMBRE_JOB_CREAR,
  NOMBRE_JOB_SINCRONIZAR,
} from '../src/calendar/cola';
import { NOMBRE_COLA_BANDEJA } from '../src/conversation/inbox.queue';

/**
 * `AGENTS.md` es lo primero que lee el que llega, y hasta C24 nadie lo
 * verificaba: describía el acceso a Calendar como OAuth2 —el camino que la D3
 * descartó— y el que lo leyera se lo iba a creer.
 *
 * El mismo truco que `tests/config/env.test.ts` le hace a `.env.example`: en vez
 * de prometer que se actualiza, se compara contra el repo. El día que alguien
 * agregue un script, un archivo a `src/calendar/` o un job a la cola, el test
 * rojo le dice que el documento quedó viejo, en el momento y no en seis meses.
 */

const raiz = process.cwd();
const agents = readFileSync(join(raiz, 'sdd-agent', 'AGENTS.md'), 'utf8');

const scripts = Object.keys(
  (
    JSON.parse(readFileSync(join(raiz, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    }
  ).scripts,
);

const archivosDelCalendario = readdirSync(join(raiz, 'src', 'calendar')).filter((archivo) =>
  archivo.endsWith('.ts'),
);

// No son archivos: es el patrón con el que se nombran, escrito como ejemplo.
const PLANTILLAS = ['kebab.tipo.ts'];

const VARIABLES_DE_LA_CUENTA = [
  'GOOGLE_SERVICE_ACCOUNT_EMAIL',
  'GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY',
];

const NOMBRES_DE_LA_COLA = [
  NOMBRE_COLA_BANDEJA,
  NOMBRE_COLA_CALENDARIO,
  NOMBRE_JOB_SINCRONIZAR,
  NOMBRE_JOB_CREAR,
  NOMBRE_JOB_ACTUALIZAR,
  NOMBRE_JOB_BORRAR,
];

function archivosDeTypeScript(...directorios: string[]): Set<string> {
  const nombres = directorios.flatMap((directorio) =>
    readdirSync(join(raiz, directorio), { recursive: true })
      .map((entrada) => String(entrada).replace(/\\/g, '/'))
      .map((ruta) => ruta.slice(ruta.lastIndexOf('/') + 1)),
  );

  return new Set(nombres.filter((nombre) => nombre.endsWith('.ts')));
}

describe('sdd-agent/AGENTS.md', () => {
  it('no describe el acceso a Calendar como OAuth2, que es el camino que descartó la D3', () => {
    expect(agents).not.toMatch(/OAuth/i);
  });

  it('dice cómo se entra de verdad: cuenta de servicio', () => {
    expect(agents).toMatch(/cuenta de servicio/i);
  });

  it.each(VARIABLES_DE_LA_CUENTA)('nombra %s', (variable) => {
    expect(agents).toContain(variable);
  });

  it.each(scripts)('documenta el comando %s de package.json', (script) => {
    expect(agents).toMatch(new RegExp(`npm (run )?${script}`));
  });

  it.each(archivosDelCalendario)('nombra src/calendar/%s en el mapa del código', (archivo) => {
    expect(agents).toContain(archivo);
  });

  it.each(NOMBRES_DE_LA_COLA)('nombra la cola o el job `%s`', (nombre) => {
    expect(agents).toContain(`\`${nombre}\``);
  });

  it('no nombra ningún archivo .ts que no exista', () => {
    const existentes = archivosDeTypeScript('src', 'tests', 'prisma');
    const nombrados = [...new Set([...agents.matchAll(/`([\w./-]+\.ts)`/g)].map((m) => m[1]))];
    const fantasmas = nombrados.filter(
      (ruta) =>
        !PLANTILLAS.includes(ruta) && !existentes.has(ruta.slice(ruta.lastIndexOf('/') + 1)),
    );

    expect(fantasmas, `nombrados en AGENTS.md y no existen: ${fantasmas.join(', ')}`).toEqual([]);
  });
});
