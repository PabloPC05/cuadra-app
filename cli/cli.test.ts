// The CLI, run as a subprocess against a real API (createApp on port 0 with a temporary
// data directory and a server key). Every test checks what a person or an agent reads:
// the exit code, the lines, the JSON and the fact that the key never shows up.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TestContext } from 'node:test';
import { test } from 'node:test';
import { createApp } from '../server/app.ts';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(ROOT, 'cli', 'cuadra.ts');

/** The server key of the tests: it must never appear in the output. */
const TOKEN = 'clave-secreta-de-prueba-42';

/** The QR of a Spanish ticket (VERI*FACTU), exactly as printed by the AEAT. */
const QR =
  'https://www2.agenciatributaria.gob.es/wlpl/TIKE-CONT/ValidarQR' +
  '?nif=B12345678&numserie=A-321&fecha=05-01-2025&importe=44.70';

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface CliEnv {
  url: string;
  registryFile: string;
  dataDir: string;
  /** Environment of the subprocess, without CUADRA_TOKEN. */
  env: NodeJS.ProcessEnv;
  /** Same environment with CUADRA_TOKEN. */
  tokenEnv: NodeJS.ProcessEnv;
  run(args: string[], env?: NodeJS.ProcessEnv): Promise<CliResult>;
}

/** Runs the CLI with `node --experimental-strip-types`, as an agent terminal does. */
export function runCli(args: string[], env: NodeJS.ProcessEnv): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', CLI, ...args],
      { cwd: ROOT, env, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error !== null && typeof error.code !== 'number') {
          reject(error);
          return;
        }
        resolve({
          code: error === null ? 0 : (error.code as number),
          stdout: String(stdout),
          stderr: String(stderr),
        });
      },
    );
  });
}

/** API + temporary registry + the environments the tests use. */
export async function setup(t: TestContext): Promise<CliEnv> {
  const dataDir = mkdtempSync(join(tmpdir(), 'cuadra-cli-data-'));
  const registryDir = mkdtempSync(join(tmpdir(), 'cuadra-cli-reg-'));
  const registryFile = join(registryDir, 'grupos.json');

  const api: Server = createApp({ dataDir, pushService: null, serverToken: TOKEN });
  await new Promise<void>((resolve) => {
    api.listen(0, '127.0.0.1', () => resolve());
  });
  const address = api.address();
  if (address === null || typeof address === 'string') throw new Error('la API no tiene puerto');
  const url = `http://127.0.0.1:${(address as AddressInfo).port}`;

  t.after(async () => {
    api.closeAllConnections();
    await new Promise<void>((resolve) => {
      api.close(() => resolve());
    });
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(registryDir, { recursive: true, force: true });
  });

  const base: NodeJS.ProcessEnv = { ...process.env, CUADRA_URL: url, CUADRA_REGISTRY: registryFile };
  delete base.CUADRA_TOKEN;
  // The sandbox sets LD_LIBRARY_PATH for other tools: node here must not inherit it.
  delete base.LD_LIBRARY_PATH;
  const tokenEnv: NodeJS.ProcessEnv = { ...base, CUADRA_TOKEN: TOKEN };

  return {
    url,
    registryFile,
    dataDir,
    env: base,
    tokenEnv,
    run: (args, env) => runCli(args, env ?? tokenEnv),
  };
}

/**
 * The app formats money with a no-break space before the symbol ("0,00 €"); pipes and
 * greps are easier with a normal one, so the assertions read the output that way.
 */
function plain(text: string): string {
  return text.replace(/\u00a0/g, ' ');
}

/** stdout of a command that has to work, with its stderr in the failure message. */
async function ok(env: CliEnv, args: string[], environment?: NodeJS.ProcessEnv): Promise<string> {
  const result = await env.run(args, environment);
  assert.equal(result.code, 0, `cuadra ${args.join(' ')} falló:\n${result.stdout}\n${result.stderr}`);
  assert.equal(result.stderr, '', `cuadra ${args.join(' ')} escribió en stderr:\n${result.stderr}`);
  return plain(result.stdout);
}

function json(text: string): Record<string, unknown> {
  return JSON.parse(text) as Record<string, unknown>;
}

// ------------------------------------------------------------------- groups

test('grupos, ver, movimientos: una línea por cosa y --json para jq', async (t) => {
  const env = await setup(t);

  const created = await ok(env, ['crear-grupo', 'Viaje a Cádiz', '--personas', 'Ana,Luis,Marta', '--emoji', '🏖️']);
  assert.match(created, /Grupo «Viaje a Cádiz» 🏖️ creado en EUR con 3 miembros/);
  assert.match(created, /cuadra:\/\/g\//);

  const groups = await ok(env, ['grupos']);
  assert.match(groups, /· 🏖️ Viaje a Cádiz · 3 miembros · 0,00 €/);
  assert.match(groups, /^1 grupo$/m);

  const groupsJson = json(await ok(env, ['grupos', '--json']));
  const rows = groupsJson.groups as { name: string; members: number }[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'Viaje a Cádiz');
  assert.equal(rows[0].members, 3);

  await ok(env, ['gasto', 'viaje', '45,20', 'Cena', '--pago', 'Ana', '--para', 'Ana,Luis']);

  const list = await ok(env, ['movimientos', 'viaje']);
  assert.match(list, /^· \d{4}-\d{2}-\d{2} · Gasto · Cena · 45,20 € · Comida · pagó Ana · id [\w-]+$/m);
  assert.match(list, /^1 movimiento$/m);

  const listJson = json(await ok(env, ['movimientos', 'viaje', '--json']));
  const txs = listJson.transactions as { title: string; amount: number }[];
  assert.equal(txs.length, 1);
  assert.equal(txs[0].title, 'Cena');
  assert.equal(txs[0].amount, 4520);

  const ver = await ok(env, ['ver', 'viaje']);
  assert.match(ver, /Viaje a Cádiz · EUR/);
  assert.match(ver, /Miembros · Ana, Luis, Marta/);
  assert.match(ver, /Total gastado · 45,20 €/);
  assert.match(ver, /· Ana · \+22,60 € · le deben/);
  assert.match(ver, /· Luis · -22,60 € · debe/);
  assert.match(ver, /Le toca pagar a · Luis · debe 22,60 €/);
  assert.match(ver, /· Luis → Ana · 22,60 €/);
  assert.match(ver, /Tickets pendientes · 0/);

  const verJson = json(await ok(env, ['ver', 'viaje', '--json']));
  assert.equal(verJson.total, 4520);
  assert.equal((verJson.balances as unknown[]).length, 3);
});

// ---------------------------------------------------------------- movements

test('gasto reparte a partes iguales, por porcentajes y con varios pagadores', async (t) => {
  const env = await setup(t);
  await ok(env, ['crear-grupo', 'Compartido', '--personas', 'Ana,Luis,Marta']);

  const equal = await ok(env, ['gasto', 'compartido', '30', 'Cena', '--pago', 'Ana']);
  assert.match(equal, /^Gasto apuntado$/m);
  assert.match(equal, /· Gasto · Cena · 30,00 € · Comida · pagó Ana · id [\w-]+/);

  const percent = await ok(env, [
    'gasto', 'compartido', '20', 'Taxi', '--pago', 'Luis',
    '--reparto', 'porcentaje', '--valores', 'Ana=50,Luis=50',
  ]);
  assert.match(percent, /Taxi · 20,00 €/);

  const several = await ok(env, [
    'gasto', 'compartido', '40', 'Regalo', '--pago', 'Ana=25,Luis=15', '--para', 'Ana,Marta',
  ]);
  assert.match(several, /pagó Ana, Luis/);

  const detail = json(await ok(env, ['movimientos', 'compartido', '--buscar', 'Regalo', '--json']));
  const tx = (detail.transactions as { payers: { name: string; amount: number }[]; split: { parts: unknown[] } }[])[0];
  assert.deepEqual(
    tx.payers.map((payer) => [payer.name, payer.amount]),
    [['Ana', 2500], ['Luis', 1500]],
  );
  assert.equal(tx.split.parts.length, 2);

  const exact = await ok(env, [
    'gasto', 'compartido', '12+3,5', 'Hielo', '--pago', 'Marta',
    '--reparto', 'importes', '--valores', 'Ana=10,Luis=5,5',
  ]);
  assert.match(exact, /Hielo · 15,50 €/);

  // --como firma el cambio en la actividad.
  await ok(env, ['gasto', 'compartido', '7', 'Chicles', '--pago', 'Ana', '--como', 'Luis']);
  const activity = await ok(env, ['actividad', 'compartido', '--limite', '1']);
  assert.match(activity, /· Luis · añadió «Chicles»/);
});

test('pago y saldar --apuntar dejan los saldos a cero', async (t) => {
  const env = await setup(t);
  await ok(env, ['crear-grupo', 'Piso', '--personas', 'Ana,Luis']);
  await ok(env, ['gasto', 'piso', '30', 'Cena', '--pago', 'Ana']);

  const payment = await ok(env, ['pago', 'piso', 'Luis', 'Ana', '10']);
  assert.match(payment, /^Pago apuntado$/m);
  assert.match(payment, /· \d{4}-\d{2}-\d{2} · Pago · Luis → Ana · 10,00 € · id [\w-]+/);

  const before = await ok(env, ['saldar', 'piso']);
  assert.match(before, /hacen falta 1 pago/);
  assert.match(before, /· Luis → Ana: 5,00 €/);

  const settled = await ok(env, ['saldar', 'piso', '--apuntar']);
  assert.match(settled, /Apuntados 1 pago en «Piso»/);
  assert.match(settled, /Ahora todos los saldos están a cero/);

  const ver = await ok(env, ['ver', 'piso']);
  assert.match(ver, /Está todo cuadrado: nadie debe nada/);
  assert.match(ver, /· Ana · 0,00 € · en paz/);
});

// ------------------------------------------------------------------ tickets

test('tickets: alta con QR, listado, apuntar como gasto y descartar', async (t) => {
  const env = await setup(t);
  await ok(env, ['crear-grupo', 'Mercado', '--personas', 'Ana,Luis']);

  const qr = await ok(env, ['qr', QR]);
  assert.match(qr, /NIF: B12345678/);
  assert.match(qr, /Total: 44,70 €/);
  assert.match(qr, /VERI\*FACTU/);

  const added = await ok(env, ['ticket-nuevo', 'mercado', '--qr', QR, '--comercio', 'Mercadona']);
  assert.match(added, /^Ticket guardado en el buzón de «mercado»$/m);
  assert.match(added, /· 44,70 € · Mercadona · NIF B12345678 · 2025-01-05 · id [\w-]+/);

  const again = await ok(env, ['ticket-nuevo', 'mercado', '--qr', QR]);
  assert.match(again, /ya estaba en el buzón/);

  const listed = await ok(env, ['tickets', 'mercado']);
  assert.match(listed, /· 44,70 € · Mercadona · NIF B12345678 · 2025-01-05 · id [\w-]+/);
  assert.match(listed, /^1 ticket$/m);

  const tickets = json(await ok(env, ['tickets', '--json']));
  const ticket = (tickets.tickets as { id: string; amount: number }[])[0];
  assert.equal(ticket.amount, 4470);

  const resolved = await ok(env, [
    'apuntar-ticket', 'mercado', ticket.id, '--pago', 'Ana', '--para', 'Ana,Luis',
  ]);
  assert.match(resolved, /^Ticket apuntado en «mercado»$/m);
  assert.match(resolved, /· Gasto · Mercadona · 44,70 € · Supermercado · pagó Ana · id [\w-]+/);
  assert.match(resolved, new RegExp(`Ticket ${ticket.id} marcado como hecho`));

  const empty = await ok(env, ['tickets', 'mercado']);
  assert.match(empty, /No hay tickets pendientes en «.+»/);

  // A second ticket, this time discarded.
  const payment = 'https://www2.agenciatributaria.gob.es/wlpl/TIKE-CONT/ValidarQR' +
    '?nif=B87654321&numserie=B-7&fecha=04-12-2025&importe=3.10';
  await ok(env, ['ticket-nuevo', 'mercado', '--qr', payment]);
  const pending = json(await ok(env, ['tickets', 'mercado', '--json']));
  const other = (pending.tickets as { id: string }[])[0];

  const refused = await env.run(['descartar-ticket', 'mercado', other.id]);
  assert.equal(refused.code, 2);
  assert.match(refused.stderr, /Esto descartaría el ticket/);
  assert.match(refused.stderr, /repite la orden con --si/);

  const discarded = await ok(env, ['descartar-ticket', 'mercado', other.id, '--si']);
  assert.match(discarded, /^Ticket descartado en «mercado»$/m);
  assert.match(await ok(env, ['tickets', 'mercado']), /No hay tickets pendientes/);
});

// ------------------------------------------------------------- usage errors

test('los errores de uso salen con código 2 y dicen qué se esperaba', async (t) => {
  const env = await setup(t);
  await ok(env, ['crear-grupo', 'Casa', '--personas', 'Ana,Andrés']);

  const unknown = await env.run(['ordenamiento']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /No conozco la orden «ordenamiento»/);
  assert.match(unknown.stderr, /Mira «cuadra --help»/);

  const unknownFlag = await env.run(['movimientos', 'casa', '--pepito']);
  assert.equal(unknownFlag.code, 2);
  assert.match(unknownFlag.stderr, /No conozco la opción --pepito/);

  const missingPayer = await env.run(['gasto', 'casa', '12', 'Café']);
  assert.equal(missingPayer.code, 2);
  assert.match(missingPayer.stderr, /Falta --pago/);

  const missingAmount = await env.run(['gasto', 'casa']);
  assert.equal(missingAmount.code, 2);
  assert.match(missingAmount.stderr, /Falta el importe/);

  const missingGroup = await env.run(['ver']);
  assert.equal(missingGroup.code, 2);
  assert.match(missingGroup.stderr, /Falta el grupo/);

  const ambiguous = await env.run(['gasto', 'casa', '5', 'Algo', '--pago', 'An']);
  assert.equal(ambiguous.code, 2);
  assert.match(ambiguous.stderr, /puede ser Ana o Andrés/);

  const unknownGroup = await env.run(['ver', 'la-luna']);
  assert.equal(unknownGroup.code, 2);
  assert.match(unknownGroup.stderr, /No conozco ningún grupo llamado «la-luna»/);

  const badDate = await env.run(['gasto', 'casa', '5', 'Algo', '--pago', 'Ana', '--fecha', '32/13/2026']);
  assert.equal(badDate.code, 2);
  assert.match(badDate.stderr, /La fecha «32\/13\/2026» no existe/);
});

test('lo que no se puede deshacer exige --si', async (t) => {
  const env = await setup(t);
  await ok(env, ['crear-grupo', 'Temporal', '--personas', 'Ana,Luis']);
  await ok(env, ['gasto', 'temporal', '10', 'Algo', '--pago', 'Ana']);
  const listed = json(await ok(env, ['movimientos', 'temporal', '--json']));
  const tx = (listed.transactions as { id: string }[])[0];

  const noSi = await env.run(['borrar', 'temporal', tx.id]);
  assert.equal(noSi.code, 2);
  assert.match(noSi.stderr, /Esto borraría el gasto «Algo»/);
  assert.match(noSi.stderr, /--si/);
  // Nothing was deleted.
  assert.match(await ok(env, ['movimientos', 'temporal']), /Algo/);

  const deleted = await ok(env, ['borrar', 'temporal', tx.id, '--si']);
  assert.match(deleted, /^Borrado de «Temporal»: gasto «Algo»/);
  assert.match(await ok(env, ['movimientos', 'temporal']), /No hay movimientos/);

  const archive = await env.run(['ajustes', 'temporal', '--archivar']);
  assert.equal(archive.code, 2);
  assert.match(archive.stderr, /archivaría el grupo/);
  await ok(env, ['ajustes', 'temporal', '--archivar', '--si']);

  const restore = await env.run(['ajustes', 'temporal', '--restaurar']);
  assert.equal(restore.code, 2);
  await ok(env, ['ajustes', 'temporal', '--restaurar', '--si']);

  const rotate = await env.run(['enlaces', 'temporal', '--rotar-lectura']);
  assert.equal(rotate.code, 2);
  assert.match(rotate.stderr, /enlace de solo lectura nuevo/);
  assert.match(await ok(env, ['enlaces', 'temporal', '--rotar-lectura', '--si']), /ya no funciona/);

  const deleteGroup = await env.run(['borrar-grupo', 'temporal']);
  assert.equal(deleteGroup.code, 2);
  assert.match(deleteGroup.stderr, /Esto borraría «Temporal»/);
  await ok(env, ['borrar-grupo', 'temporal', '--si']);
  assert.match(await ok(env, ['grupos']), /No conozco ningún grupo/);

  const balances = await setup(t);
  await ok(balances, ['crear-grupo', 'Saldos', '--personas', 'Ana,Luis']);
  const importNoSi = await balances.run(['importar-saldos', 'saldos', 'Ana=12,5', 'Luis=-12,5']);
  assert.equal(importNoSi.code, 2);
  assert.match(importNoSi.stderr, /traspasos «Saldo importado»/);
});

// ------------------------------------------------------------------ simular

test('--simular enseña la petición y no manda nada', async (t) => {
  const env = await setup(t);
  await ok(env, ['crear-grupo', 'Simulado', '--personas', 'Ana,Luis']);

  const simulated = await ok(env, ['gasto', 'simulado', '12,50', 'Café', '--pago', 'Ana', '--simular']);
  assert.match(simulated, /^POST \/api\/groups\/[\w-]+\/transactions$/m);
  assert.match(simulated, /"kind": "expense"/);
  assert.match(simulated, /"amount": 1250/);
  assert.match(simulated, /"title": "Café"/);

  // Nothing reached the API.
  assert.match(await ok(env, ['movimientos', 'simulado']), /No hay movimientos/);

  const payment = await ok(env, ['pago', 'simulado', 'Luis', 'Ana', '5', '--simular']);
  assert.match(payment, /"kind": "transfer"/);
  assert.match(await ok(env, ['movimientos', 'simulado']), /No hay movimientos/);

  const deleted = await env.run(['borrar', 'simulado', 'AbC', '--si', '--simular']);
  assert.notEqual(deleted.code, 0);

  // Simulating a group creation does not touch the local registry either.
  const created = await ok(env, ['crear-grupo', 'Fantasma', '--personas', 'Ana', '--simular']);
  assert.match(created, /^POST \/api\/groups$/m);
  assert.match(created, /"name": "Fantasma"/);
  if (existsSync(env.registryFile)) {
    assert.doesNotMatch(readFileSync(env.registryFile, 'utf8'), /Fantasma/);
  }
  assert.match(await ok(env, ['grupos']), /Simulado/);
});

// ----------------------------------------------------------------- registro

test('sin CUADRA_TOKEN se usan los tokens de los grupos del registro', async (t) => {
  const env = await setup(t);

  // With the key: the group is created and its tokens are in the answer.
  const created = await ok(env, ['crear-grupo', 'Piso', '--personas', 'Ana,Luis']);
  const link = /cuadra:\/\/g\/([\w-]+)/.exec(created);
  assert.ok(link !== null, created);
  const editToken = link[1];

  // A registry written by hand, as if another session had joined the group.
  mkdirSync(dirname(env.registryFile), { recursive: true });
  writeFileSync(
    env.registryFile,
    JSON.stringify([{ id: editToken, name: 'Piso' }], null, 2),
    'utf8',
  );

  const groups = await ok(env, ['grupos'], env.env);
  assert.match(groups, /· .*Piso · 2 miembros/);

  await ok(env, ['gasto', 'piso', '20', 'Cena', '--pago', 'Ana'], env.env);
  const ver = await ok(env, ['ver', 'piso'], env.env);
  assert.match(ver, /· Luis · -10,00 € · debe/);

  // The registry keeps the group (and never the server key).
  const registry = readFileSync(env.registryFile, 'utf8');
  assert.match(registry, /"id": "/);
  assert.doesNotMatch(registry, new RegExp(TOKEN));

  const me = await ok(env, ['yo', 'piso', 'Ana'], env.env);
  assert.match(me, /Ya sé que eres «Ana»/);
  assert.match(readFileSync(env.registryFile, 'utf8'), /"me": "/);
});

// ------------------------------------------------------------------- tokens

test('CUADRA_TOKEN nunca aparece en la salida y viaja solo en la cabecera', async (t) => {
  const env = await setup(t);
  const outputs: string[] = [];
  const commands: string[][] = [
    ['grupos'],
    ['crear-grupo', 'Secreto', '--personas', 'Ana'],
    ['grupos'],
    ['ver', 'secreto'],
    ['gasto', 'secreto', '5', 'Algo', '--pago', 'Ana'],
    ['gasto', 'secreto', '5', 'Otro', '--pago', 'Ana', '--simular'],
    ['movimientos', 'secreto'],
    ['enlaces', 'secreto'],
    ['tickets'],
  ];
  for (const command of commands) {
    const result = await env.run(command);
    assert.equal(result.code, 0, `cuadra ${command.join(' ')}:\n${result.stdout}\n${result.stderr}`);
    outputs.push(result.stdout, result.stderr);
  }
  for (const text of outputs) {
    assert.doesNotMatch(text, new RegExp(TOKEN));
    assert.doesNotMatch(text, /authorization/i);
  }
  // And it is not in the registry either.
  if (existsSync(env.registryFile)) {
    assert.doesNotMatch(readFileSync(env.registryFile, 'utf8'), new RegExp(TOKEN));
  }

  // A wrong key is an API error (exit 1), not a crash.
  const wrong = await env.run(['grupos'], { ...env.env, CUADRA_TOKEN: 'otra-clave' });
  assert.equal(wrong.code, 1);
  assert.match(wrong.stderr, /rechazó la operación|401/);
});

// -------------------------------------------------------------- network error

test('sin servidor, el error es de red y sale con código 3', async (t) => {
  const env = await setup(t);
  const unreachable = await env.run(
    ['grupos'],
    { ...env.tokenEnv, CUADRA_URL: 'http://127.0.0.1:9' },
  );
  assert.equal(unreachable.code, 3);
  assert.match(unreachable.stderr, /No se pudo hablar con el servidor de Cuadra/);
});

// -------------------------------------------------------------------- ayuda

test('--help, --version y la ayuda de una orden', async (t) => {
  const env = await setup(t);

  const help = await ok(env, ['--help']);
  assert.match(help, /cuadra — repartir gastos desde la terminal/);
  assert.match(help, /grupos +Los grupos que conozco/);
  assert.match(help, /--simular/);

  const version = await ok(env, ['--version']);
  assert.match(version, /^\d+\.\d+\.\d+$/m);

  const gasto = await ok(env, ['gasto', '--help']);
  assert.match(gasto, /^cuadra gasto <grupo> <importe> <concepto…> --pago P \[opciones\]$/m);
  assert.match(gasto, /--pago P\[=12,5,Q=7\]/);
  assert.match(gasto, /Ejemplo:\n {2}cuadra gasto piso 45,20 Cena --pago Ana --para Ana,Luis/);
});

// ---------------------------------------------------------------- chat y memoria

/** Smallest valid PNG (1x1): a receipt photo for the chat. */
const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

/** A chat draft with every source in place, as `cuadra responder --borrador` takes it. */
const DRAFT = {
  title: 'Compra Mercadona',
  merchant: 'Mercadona',
  amount: '44,70',
  payerId: 'Ana',
  memberIds: ['Ana', 'Luis'],
  fields: {
    title: { source: 'ticket' },
    merchant: { source: 'ticket' },
    amount: { source: 'ticket' },
    payerId: { source: 'usuario' },
    memberIds: { source: 'memoria', confidence: 0.8, note: '4 de las últimas 5 veces' },
  },
};

interface ChatGroup {
  id: string;
  ids: Record<string, string>;
}

/** The group and its member ids, read from the API with the server key. */
async function chatGroup(env: CliEnv, name: string): Promise<ChatGroup> {
  const entries = JSON.parse(readFileSync(env.registryFile, 'utf8')) as { id: string; name: string }[];
  const entry = entries.find((candidate) => candidate.name === name);
  if (entry === undefined) throw new Error(`no encuentro el grupo «${name}» en el registro`);
  const response = await fetch(`${env.url}/api/groups/${entry.id}`, {
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  const snapshot = (await response.json()) as {
    group: { id: string; members: { id: string; name: string }[] };
  };
  const ids: Record<string, string> = {};
  for (const member of snapshot.group.members) ids[member.name] = member.id;
  return { id: snapshot.group.id, ids };
}

/** POST /chat: what the app does when a member writes to the assistant. */
async function postChat(
  env: CliEnv,
  groupId: string,
  authorId: string,
  text: string,
  attachmentIds: string[] = [],
): Promise<{ id: string; status: string }> {
  const response = await fetch(`${env.url}/api/groups/${groupId}/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ authorId, text, attachmentIds }),
  });
  assert.equal(response.status, 201, `POST /chat respondió ${response.status}`);
  return (await response.json()) as { id: string; status: string };
}

/** An itemised expense so the purchase memory has something to remember. */
async function postPurchase(env: CliEnv, group: ChatGroup, author: string): Promise<void> {
  const response = await fetch(`${env.url}/api/groups/${group.id}/transactions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${TOKEN}`,
      'x-cuadra-author': group.ids[author] as string,
    },
    body: JSON.stringify({
      kind: 'expense',
      title: 'Compra Mercadona',
      amount: 4470,
      currency: 'EUR',
      date: '2026-11-20',
      payers: [{ memberId: group.ids[author], amount: 4470 }],
      split: {
        mode: 'exact',
        parts: [
          { memberId: group.ids['Ana'], value: 2235 },
          { memberId: group.ids['Luis'], value: 2235 },
        ],
      },
      itemization: {
        items: [
          {
            title: 'Pechuga de pollo 2 kg',
            amount: 4470,
            memberIds: [group.ids['Ana'], group.ids['Luis']],
          },
        ],
        tax: 0,
        tip: 0,
      },
    }),
  });
  assert.equal(response.status, 201, `POST /transactions respondió ${response.status}`);
}

test('chat y chat-mensaje: los mensajes pendientes y sus fotos', async (t) => {
  const env = await setup(t);
  await ok(env, ['crear-grupo', 'Piso Lavapiés', '--personas', 'Ana,Luis']);
  const group = await chatGroup(env, 'Piso Lavapiés');

  assert.match(await ok(env, ['chat']), /No hay mensajes pendientes de contestar en tus grupos/);

  const message = await postChat(env, group.id, group.ids['Ana'] as string, 'el pollo es para los 4');

  const listing = await ok(env, ['chat']);
  assert.match(listing, /^· «Piso Lavapiés» · Ana · «el pollo es para los 4» · pendiente · \d{4}-\d{2}-\d{2} · id [\w-]+$/m);
  assert.match(listing, /^1 mensaje pendiente$/m);

  const single = await ok(env, ['chat', 'piso']);
  assert.match(single, /^· Ana · «el pollo es para los 4»/m);

  const json = JSON.parse(await ok(env, ['chat', '--json'])) as {
    count: number;
    messages: { id: string; authorName: string; text: string }[];
  };
  assert.equal(json.count, 1);
  assert.equal(json.messages[0]?.id, message.id);
  assert.equal(json.messages[0]?.authorName, 'Ana');

  const one = await ok(env, ['chat-mensaje', 'piso', message.id.slice(0, 6)]);
  assert.match(one, /^Mensaje de Ana · pendiente · \d{4}-\d{2}-\d{2}$/m);
  assert.match(one, /^«el pollo es para los 4»$/m);
  assert.match(one, /^· sin fotos$/m);

  // Con foto: se descarga al directorio que se pida.
  const upload = await fetch(`${env.url}/api/groups/${group.id}/attachments`, {
    method: 'POST',
    headers: { 'content-type': 'image/png', authorization: `Bearer ${TOKEN}` },
    body: TINY_PNG,
  });
  assert.equal(upload.status, 201);
  const attachment = (await upload.json()) as { id: string };
  const withPhoto = await postChat(env, group.id, group.ids['Ana'] as string, 'mira el ticket', [
    attachment.id,
  ]);

  const photos = mkdtempSync(join(tmpdir(), 'cuadra-chat-fotos-'));
  t.after(() => rmSync(photos, { recursive: true, force: true }));
  const saved = await ok(env, ['chat-mensaje', 'piso', withPhoto.id, '--fotos', photos]);
  assert.match(saved, /^Foto del mensaje [\w-]+ guardada en /m);
  assert.match(saved, /\(image\/png, \d+ bytes\)/);
  const files = readdirSync(photos);
  assert.deepEqual(files, [`${attachment.id}.png`]);

  // Un id que no existe: error de la operación (código 1) que dice qué hay.
  const missing = await env.run(['chat-mensaje', 'piso', 'no-existe']);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /No encuentro el mensaje «no-existe» en «Piso Lavapiés»/);
});

test('responder contesta con borradores y chat-error marca el mensaje', async (t) => {
  const env = await setup(t);
  await ok(env, ['crear-grupo', 'Piso Lavapiés', '--personas', 'Ana,Luis']);
  const group = await chatGroup(env, 'Piso Lavapiés');
  const message = await postChat(env, group.id, group.ids['Ana'] as string, 'la compra de Mercadona');

  // Un borrador sin orígenes es un error de la operación (1) y el mensaje sigue pendiente.
  const incomplete = await env.run([
    'responder', 'piso', message.id, 'Te propongo algo', '--borrador',
    JSON.stringify({ ...DRAFT, fields: {} }),
  ]);
  assert.equal(incomplete.code, 1);
  assert.match(incomplete.stderr, /le falta el origen/);
  assert.match(await ok(env, ['chat', 'piso']), /· Ana · «la compra de Mercadona» · pendiente/);

  const answered = await ok(env, [
    'responder', 'piso', message.id, 'Te propongo: Compra Mercadona 44,70 €, pagó Ana',
    '--borrador', JSON.stringify(DRAFT),
  ]);
  assert.match(answered, /^Respuesta enviada a Ana en «Piso Lavapiés»: «Te propongo: Compra Mercadona 44,70 €, pagó Ana»$/m);
  assert.match(answered, /^· Compra Mercadona · 44,70 € · pagó Ana · para Ana y Luis/m);
  assert.match(answered, /No he apuntado ningún gasto/);
  assert.match(await ok(env, ['chat', 'piso']), /No hay mensajes pendientes de contestar/);

  const stored = (await (
    await fetch(`${env.url}/api/groups/${group.id}/chat?limit=100`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    })
  ).json()) as { role: string; drafts: { amount: number; payerId: string }[] }[];
  const reply = stored.find((entry) => entry.role === 'assistant');
  assert.equal(reply?.drafts[0]?.amount, 4470);
  assert.equal(reply?.drafts[0]?.payerId, group.ids['Ana']);

  // Falta el texto: error de uso (2).
  const noText = await env.run(['responder', 'piso', message.id]);
  assert.equal(noText.code, 2);
  assert.match(noText.stderr, /Falta el texto de la respuesta/);

  // Un mensaje ya contestado no se contesta dos veces.
  const twice = await env.run(['responder', 'piso', message.id, 'otra vez']);
  assert.equal(twice.code, 1);
  assert.match(twice.stderr, /ya está contestado/);

  // --simular enseña la petición y no manda nada.
  const second = await postChat(env, group.id, group.ids['Luis'] as string, 'y otra cosa');
  const simulated = await ok(env, [
    'responder', 'piso', second.id, 'Te propongo algo', '--borrador', JSON.stringify(DRAFT), '--simular',
  ]);
  assert.match(simulated, /^POST \/api\/groups\/[\w-]+\/chat\/[\w-]+\/reply$/m);
  assert.match(simulated, /"amount": 4470/);
  assert.match(await ok(env, ['chat', 'piso']), /«y otra cosa»/);

  // chat-error: el mensaje queda con error y lleva la frase que se le diga.
  const failed = await ok(env, [
    'chat-error', 'piso', second.id, '--motivo', 'No se lee la foto, ¿me la mandas otra vez?',
  ]);
  assert.match(failed, /Mensaje marcado con error en «Piso Lavapiés»/);
  assert.match(await ok(env, ['chat', 'piso']), /No hay mensajes pendientes de contestar/);

  // Sin motivo: la frase por defecto.
  const third = await postChat(env, group.id, group.ids['Luis'] as string, 'sin datos');
  const defaulted = await ok(env, ['chat-error', 'piso', third.id]);
  assert.match(defaulted, /Mensaje marcado con error/);
  const history = JSON.parse(await ok(env, ['chat-mensaje', 'piso', third.id, '--json'])) as {
    message: { status: string };
  };
  assert.equal(history.message.status, 'error');
  const everything = (await (
    await fetch(`${env.url}/api/groups/${group.id}/chat?limit=100`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    })
  ).json()) as { role: string; text: string }[];
  assert.match(everything[everything.length - 1]?.text ?? '', /No he podido con este mensaje/);
});

test('memoria: precios, patrones y sugerencias de la compra', async (t) => {
  const env = await setup(t);
  await ok(env, ['crear-grupo', 'Piso Lavapiés', '--personas', 'Ana,Luis']);
  const group = await chatGroup(env, 'Piso Lavapiés');
  await postPurchase(env, group, 'Ana');

  const prices = await ok(env, ['memoria', 'precios', 'piso', 'pollo']);
  assert.match(prices, /^Precios recordados en «Piso Lavapiés» \(de «pollo»\) \(1\):$/m);
  assert.match(prices, /^· «Pechuga de pollo 2 kg» · media 22,35 €\/kg · última 44,70 € \d+ nov · 2 kg · 1 vez · Compra Mercadona$/m);
  assert.match(prices, /^1 precio recordado$/m);

  const byMerchant = await ok(env, ['memoria', 'precios', 'piso', '--comercio', 'Compra Mercadona', '--json']);
  const pricesJson = JSON.parse(byMerchant) as { count: number; prices: { itemKey: string }[] };
  assert.equal(pricesJson.count, 1);
  assert.equal(pricesJson.prices[0]?.itemKey, 'pechuga de pollo');

  const patterns = await ok(env, ['memoria', 'patrones', 'piso', 'pechuga de pollo', '--cantidad', '2', '--de', 'Ana']);
  assert.match(patterns, /^Quién suele compartir «pechuga de pollo» en «Piso Lavapiés» \(dentro del ±25 % de 2, solo lo que añadió Ana\):$/m);
  assert.match(patterns, /de 1 vez \(100 %\)/);

  const suggest = await ok(env, [
    'memoria', 'sugerir', 'piso', '--comercio', 'Compra Mercadona',
    '--items', 'pechuga de pollo 2kg,cerveza x6', '--de', 'Ana',
  ]);
  assert.match(suggest, /^Memoria de compras de «Piso Lavapiés» · Compra Mercadona$/m);
  assert.match(suggest, /^Estadísticas de Ana: 1 compra \(pocas: con 3 o más se prefieren; de momento manda el grupo\)\.$/m);
  assert.match(suggest, /^Quién paga en Compra Mercadona: Ana 100 %$/m);
  assert.match(suggest, /^· «pechuga de pollo 2kg»$/m);
  assert.match(suggest, /precio: «Pechuga de pollo 2 kg»/);
  assert.match(suggest, /^· «cerveza x6»$/m);
  assert.match(suggest, /sin precio recordado todavía/);

  // Sin --de: las estadísticas del grupo.
  const groupWide = await ok(env, ['memoria', 'sugerir', 'piso', '--items', 'pollo 1kg']);
  assert.match(groupWide, /^Sin autor: estadísticas de todo el grupo\.$/m);

  // Sin memoria: se dice, no se inventa.
  const unknown = await ok(env, ['memoria', 'precios', 'piso', 'caviar']);
  assert.match(unknown, /No hay compras recordadas en «Piso Lavapiés» \(de «caviar»\)/);

  // Errores de uso: código 2.
  const noSubcommand = await env.run(['memoria']);
  assert.equal(noSubcommand.code, 2);
  assert.match(noSubcommand.stderr, /Falta qué mirar/);
  const unknownSub = await env.run(['memoria', 'inventada', 'piso']);
  assert.equal(unknownSub.code, 2);
  assert.match(unknownSub.stderr, /No conozco «memoria inventada»/);
  const noItems = await env.run(['memoria', 'sugerir', 'piso', '--comercio', 'Mercadona']);
  assert.equal(noItems.code, 2);
  assert.match(noItems.stderr, /Falta --items/);
  const noProduct = await env.run(['memoria', 'patrones', 'piso']);
  assert.equal(noProduct.code, 2);
  assert.match(noProduct.stderr, /Falta el producto/);
});
