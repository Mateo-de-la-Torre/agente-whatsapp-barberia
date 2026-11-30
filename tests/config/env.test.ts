import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const raiz = process.cwd();
const envTs = readFileSync(join(raiz, 'src', 'config', 'env.ts'), 'utf8');
const ejemplo = readFileSync(join(raiz, '.env.example'), 'utf8');

const OAUTH = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI'];
const CUENTA_DE_SERVICIO = ['GOOGLE_SERVICE_ACCOUNT_EMAIL', 'GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY'];

function variablesDeLosEsquemas(): string[] {
  const dir = join(raiz, 'src', 'config');
  const archivos = readdirSync(dir).filter((a) => /^env.*\.ts$/.test(a));
  const nombres = archivos
    .flatMap((a) => readFileSync(join(dir, a), 'utf8').match(/^\s+[A-Z][A-Z0-9_]+:/gm) ?? [])
    .map((linea) => linea.trim().replace(':', ''));

  return [...new Set(nombres)].sort();
}

function variablesDelEjemplo(): string[] {
  return (ejemplo.match(/^#?\s*[A-Z][A-Z0-9_]+=/gm) ?? []).map((linea) =>
    linea.replace(/^#?\s*/, '').replace('=', ''),
  );
}

describe('src/config/env.ts', () => {
  it.each(OAUTH)('ya no declara %s, que es del camino que descartó la D3', (variable) => {
    expect(envTs).not.toContain(variable);
  });

  it('ya no expone un objeto google: lo que queda por barbería es el id del calendario', () => {
    expect(envTs).not.toMatch(/google:\s*\{/);
  });
});

describe('.env.example', () => {
  it.each(OAUTH)('ya no documenta %s', (variable) => {
    expect(ejemplo).not.toContain(variable);
  });

  it.each(CUENTA_DE_SERVICIO)('documenta %s', (variable) => {
    expect(variablesDelEjemplo()).toContain(variable);
  });

  it('avisa que los saltos de línea de la clave privada van escapados', () => {
    expect(ejemplo).toMatch(/\\n/);
  });

  it('documenta todas las variables de los esquemas de src/config/, activas o comentadas', () => {
    const documentadas = variablesDelEjemplo();
    const faltantes = variablesDeLosEsquemas().filter((v) => !documentadas.includes(v));

    expect(faltantes, `sin documentar en .env.example: ${faltantes.join(', ')}`).toEqual([]);
  });
});
