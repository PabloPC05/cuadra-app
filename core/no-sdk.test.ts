// core/ and cli/ are the zero-dependency half of Cuadra: they may only use node:, the
// shared contract and each other. This test greps the sources so a stray import of the
// MCP SDK or zod cannot get in unnoticed.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** Every .ts under `dir`, recursively. */
function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...sourceFiles(path));
    else if (entry.name.endsWith('.ts')) found.push(path);
  }
  return found;
}

const FORBIDDEN = [/@modelcontextprotocol\//, /from ['"]zod['"]/, /require\(['"]zod['"]\)/];

for (const folder of ['core', 'cli']) {
  test(`${folder}/ no importa el SDK de MCP ni zod`, () => {
    const files = sourceFiles(join(ROOT, folder));
    assert.ok(files.length > 0, `no hay fuentes en ${folder}/`);
    const offenders: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      for (const pattern of FORBIDDEN) {
        if (pattern.test(text)) offenders.push(`${relative(ROOT, file)}: ${String(pattern)}`);
      }
    }
    assert.deepEqual(offenders, []);
  });
}

test('core/ y cli/ solo importan rutas relativas con .ts, node: y shared/', () => {
  const offenders: string[] = [];
  for (const folder of ['core', 'cli']) {
    // The tests may import the SDK (the MCP ones do): the rule is for the sources.
    for (const file of sourceFiles(join(ROOT, folder)).filter((path) => !path.endsWith('.test.ts'))) {
      const text = readFileSync(file, 'utf8');
      const imports = [...text.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);
      for (const specifier of imports) {
        if (specifier.startsWith('node:')) continue;
        if (!specifier.startsWith('.')) {
          offenders.push(`${relative(ROOT, file)}: ${specifier}`);
          continue;
        }
        if (!specifier.endsWith('.ts')) {
          offenders.push(`${relative(ROOT, file)}: ${specifier} (sin .ts)`);
        }
      }
    }
  }
  assert.deepEqual(offenders, []);
});

test('un solo cliente HTTP: core/client.ts, compartido por el MCP y la CLI', () => {
  const mcpServer = readFileSync(join(ROOT, 'mcp', 'server.ts'), 'utf8');
  assert.doesNotMatch(mcpServer, /class CuadraClient/);
  assert.match(mcpServer, /from '\.\.\/core\/cuadra\.ts'/);
  // The MCP keeps being the thin layer: no fetch of its own.
  assert.doesNotMatch(mcpServer, /\bfetch\(/);
});
