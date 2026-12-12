// v2 API tests: read/edit tokens, archive/restore, activity log, new group/member/
// transaction fields, recurring generation, attachments, rates, devices + push,
// nudges, weekly reminders, xlsx export, custom categories and CORS.
// Every suite runs a real server on a random port over a temporary data directory.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { inflateRawSync } from 'node:zlib';
import type { ActivityPage, ApiError, GroupSnapshot } from '../shared/api.ts';
import { formatMoney } from '../shared/domain.ts';
import type { Activity, Attachment, Group, Member, Transaction } from '../shared/types.ts';
import { createApp } from './app.ts';
import type { AppOptions } from './app.ts';
import { openDatabase, schemaVersion } from './db.ts';
import { sendWeeklyReminders } from './reminders.ts';
import type { PushMessage, PushResult, PushService } from './push.ts';
import type { RatesService } from './rates.ts';

interface TestApp {
  base: string;
  dataDir: string;
  close(): Promise<void>;
}

async function serve(options: AppOptions): Promise<TestApp> {
  const server = createApp(options);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('El servidor de prueba no tiene puerto');
  }
  return {
    base: `http://127.0.0.1:${address.port}`,
    dataDir: options.dataDir,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

/** Server over a fresh temporary data directory (removed on close). */
async function startApp(overrides: Partial<AppOptions> = {}): Promise<TestApp> {
  const dataDir = overrides.dataDir ?? mkdtempSync(join(tmpdir(), 'cuadra-v2-'));
  const ownDir = overrides.dataDir === undefined;
  const app = await serve({ ...overrides, dataDir });
  return {
    ...app,
    async close() {
      await app.close();
      if (ownDir) rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

interface HttpResponse {
  status: number;
  headers: Headers;
  text: string;
  json: unknown;
  bytes: Buffer;
}

async function http(
  app: TestApp,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<HttpResponse> {
  const init: RequestInit = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
    (init.headers as Record<string, string>)['content-type'] = 'application/json';
  }
  const res = await fetch(app.base + path, init);
  const bytes = Buffer.from(await res.arrayBuffer());
  const text = bytes.toString('utf8');
  let json: unknown;
  try {
    json = text === '' ? undefined : (JSON.parse(text) as unknown);
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, text, json, bytes };
}

/** POST raw bytes (attachments). */
async function httpRaw(
  app: TestApp,
  method: string,
  path: string,
  contentType: string,
  body: Buffer,
  headers: Record<string, string> = {},
): Promise<HttpResponse> {
  const res = await fetch(app.base + path, {
    method,
    headers: { 'content-type': contentType, ...headers },
    body: new Uint8Array(body),
  });
  const bytes = Buffer.from(await res.arrayBuffer());
  const text = bytes.toString('utf8');
  let json: unknown;
  try {
    json = text === '' ? undefined : (JSON.parse(text) as unknown);
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, text, json, bytes };
}

function errorOf(response: HttpResponse): ApiError {
  assert.ok(response.json, `se esperaba un cuerpo JSON, llegó: ${response.text}`);
  return response.json as ApiError;
}

/** Contents of one entry of a ZIP built by server/xlsx.ts (local headers, no descriptors). */
function unzipEntry(buffer: Buffer, wanted: string): string | null {
  let offset = 0;
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = buffer.toString('utf8', nameStart, nameStart + nameLength);
    const dataStart = nameStart + nameLength + extraLength;
    const data = buffer.subarray(dataStart, dataStart + compressedSize);
    if (name === wanted) {
      const plain = method === 8 ? inflateRawSync(data) : data;
      return plain.toString('utf8');
    }
    offset = dataStart + compressedSize;
  }
  return null;
}

async function createGroup(
  app: TestApp,
  overrides: Record<string, unknown> = {},
): Promise<GroupSnapshot> {
  const res = await http(app, 'POST', '/api/groups', {
    name: 'Viaje a Cádiz',
    emoji: '🏖️',
    currency: 'EUR',
    members: ['Ana', 'Luis'],
    ...overrides,
  });
  assert.equal(res.status, 201, `crear grupo: ${res.text}`);
  return res.json as GroupSnapshot;
}

async function snapshotOf(app: TestApp, token: string): Promise<GroupSnapshot> {
  const res = await http(app, 'GET', `/api/groups/${token}`);
  assert.equal(res.status, 200, `snapshot: ${res.text}`);
  return res.json as GroupSnapshot;
}

function expense(
  payerId: string,
  amount: number,
  dates: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    kind: 'expense',
    title: 'Cena',
    category: 'food',
    amount,
    currency: 'EUR',
    rate: 1,
    date: dates,
    payers: [{ memberId: payerId, amount }],
    split: { mode: 'equal', parts: [{ memberId: payerId, value: 1 }] },
    note: '',
    ...extra,
  };
}

function fakePush(options: { invalidToken?: string } = {}): PushService & {
  batches: PushMessage[][];
} {
  const batches: PushMessage[][] = [];
  return {
    batches,
    async send(messages: PushMessage[]): Promise<PushResult> {
      batches.push(messages);
      const invalidTokens =
        options.invalidToken === undefined
          ? []
          : messages.filter((message) => message.to === options.invalidToken).map((m) => m.to);
      return { sent: messages.length - invalidTokens.length, invalidTokens };
    },
  };
}

function fakeRates(): RatesService & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async getRates(base: string) {
      calls.push(base);
      if (base === 'GBP') throw new Error('No se pudieron obtener los tipos de cambio');
      return { base, date: '2026-03-01', rates: { [base]: 1, USD: 1.08 } };
    },
  };
}

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
  0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f,
  0x15, 0xc4, 0x89,
]);

const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'latin1');

const V1_SCHEMA = `
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  emoji TEXT NOT NULL,
  currency TEXT NOT NULL,
  version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL,
  rate REAL NOT NULL,
  date TEXT NOT NULL,
  payers TEXT NOT NULL,
  split TEXT NOT NULL,
  note TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS members_by_group ON members (group_id, position);
CREATE INDEX IF NOT EXISTS transactions_by_group ON transactions (group_id, date, created_at);
`;

const V1_GROUP_ID = 'abcdefghijklmnopqrstuv';
const V1_MEMBER_ID = 'miembro-v1-1';
const V1_TX_ID = 'movimientov1';

/** Write a v1 database file by hand, exactly as server/db.ts created it before v2. */
function writeV1Database(dataDir: string): void {
  const db = new DatabaseSync(join(dataDir, 'cuadra.db'));
  db.exec(V1_SCHEMA);
  const at = '2026-01-10T09:00:00.000Z';
  db.prepare(
    'INSERT INTO groups (id, name, emoji, currency, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(V1_GROUP_ID, 'Piso antiguo', '🏠', 'EUR', 3, at, at);
  db.prepare(
    'INSERT INTO members (id, group_id, name, color, archived, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(V1_MEMBER_ID, V1_GROUP_ID, 'Ana', '#e8590c', 0, 0, at);
  db.prepare(
    'INSERT INTO members (id, group_id, name, color, archived, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run('miembro-v1-2', V1_GROUP_ID, 'Luis', '#1c7ed6', 0, 1, at);
  db.prepare(
    `INSERT INTO transactions
      (id, group_id, kind, title, category, amount, currency, rate, date, payers, split, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    V1_TX_ID,
    V1_GROUP_ID,
    'expense',
    'Luz',
    'utilities',
    4200,
    'EUR',
    1,
    '2026-01-05',
    JSON.stringify([{ memberId: V1_MEMBER_ID, amount: 4200 }]),
    JSON.stringify({
      mode: 'equal',
      parts: [
        { memberId: V1_MEMBER_ID, value: 1 },
        { memberId: 'miembro-v1-2', value: 1 },
      ],
    }),
    'Enero',
    at,
    at,
  );
  db.close();
}

describe('migración de una base de datos v1', () => {
  let app: TestApp;
  let dataDir: string;

  before(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cuadra-v1-'));
    writeV1Database(dataDir);
    app = await startApp({ dataDir });
  });

  after(async () => {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('sube el esquema en el sitio y rellena los campos nuevos', async () => {
    const snapshot = await snapshotOf(app, V1_GROUP_ID);
    // v2.1: groups migrated from v2 are legacy, so the old edit token still acts as owner.
    assert.equal(snapshot.access, 'owner');
    assert.equal(snapshot.group.id, V1_GROUP_ID);
    assert.match(snapshot.group.editToken ?? '', /^[A-Za-z0-9_-]{22}$/);
    assert.match(snapshot.group.ownerToken ?? '', /^[A-Za-z0-9_-]{22}$/);
    assert.equal(snapshot.group.name, 'Piso antiguo');
    assert.equal(snapshot.group.version, 3);
    assert.equal(snapshot.group.simplifyDebts, true);
    assert.equal(snapshot.group.reminders, true);
    assert.equal(snapshot.group.archived, false);
    assert.deepEqual(snapshot.group.fixedRates, {});
    assert.deepEqual(snapshot.group.customCategories, []);
    assert.match(snapshot.group.readToken ?? '', /^[A-Za-z0-9_-]{22}$/);
    assert.notEqual(snapshot.group.readToken, V1_GROUP_ID);

    const [ana, luis] = snapshot.group.members;
    assert.equal(ana?.name, 'Ana');
    assert.equal(ana?.weight, 1);
    assert.equal(ana?.paymentInfo, '');
    assert.equal(ana?.photo, null);
    assert.equal(luis?.name, 'Luis');

    const tx = snapshot.transactions[0];
    assert.equal(tx?.title, 'Luz');
    assert.equal(tx?.amount, 4200);
    assert.deepEqual(tx?.receipts, []);
    assert.equal(tx?.recurrence, null);
    assert.equal(tx?.recurringFrom, null);
    assert.equal(tx?.itemization, null);
    assert.equal(tx?.createdBy, null);
    assert.equal(tx?.updatedBy, null);
  });

  it('guarda schema_version 5 en meta', () => {
    const db = openDatabase(dataDir);
    try {
      assert.equal(schemaVersion(db), 5);
      const columns = db.prepare('PRAGMA table_info(groups)').all() as unknown as {
        name: string;
      }[];
      const names = columns.map((column) => column.name);
      for (const added of ['owner_token', 'edit_token', 'legacy_owner', 'color']) {
        assert.ok(names.includes(added), `falta la columna ${added}`);
      }
      const txColumns = db.prepare('PRAGMA table_info(transactions)').all() as unknown as {
        name: string;
      }[];
      const txNames = txColumns.map((column) => column.name);
      for (const added of ['receipts', 'recurrence', 'recurring_from', 'recurrence_last', 'itemization']) {
        assert.ok(txNames.includes(added), `falta la columna ${added}`);
      }
    } finally {
      db.close();
    }
  });

  it('acepta escrituras y enlaces de solo lectura sobre el grupo migrado', async () => {
    const added = await http(app, 'POST', `/api/groups/${V1_GROUP_ID}/members`, { name: 'Marta' });
    assert.equal(added.status, 201, added.text);
    assert.equal((added.json as Member).weight, 1);

    const snapshot = await snapshotOf(app, V1_GROUP_ID);
    const readToken = snapshot.group.readToken as string;
    const read = await snapshotOf(app, readToken);
    assert.equal(read.access, 'read');
    assert.equal(read.group.id, readToken);
    assert.equal('readToken' in read.group, false);
    const blocked = await http(app, 'PATCH', `/api/groups/${readToken}`, { name: 'Hackeado' });
    assert.equal(blocked.status, 403);
  });
});

describe('enlaces de lectura y edición', () => {
  let app: TestApp;

  before(async () => {
    app = await startApp();
  });

  after(async () => {
    await app.close();
  });

  it('enmascara el id del grupo y no expone el token de edición', async () => {
    const created = await createGroup(app);
    const ana = created.group.members[0];
    const txRes = await http(
      app,
      'POST',
      `/api/groups/${created.group.id}/transactions`,
      expense(ana?.id as string, 3000, '2026-03-01'),
    );
    assert.equal(txRes.status, 201, txRes.text);

    const readToken = created.group.readToken as string;
    const raw = await http(app, 'GET', `/api/groups/${readToken}`);
    assert.equal(raw.status, 200);
    const snapshot = raw.json as GroupSnapshot;
    assert.equal(snapshot.access, 'read');
    assert.equal(snapshot.group.id, readToken);
    assert.equal(snapshot.group.readToken, undefined);
    assert.equal('readToken' in snapshot.group, false);
    assert.equal(snapshot.transactions[0]?.groupId, readToken);
    assert.equal(snapshot.transactions[0]?.title, 'Cena');
    assert.equal(raw.text.includes(created.group.id), false);
  });

  it('responde 403 a cualquier escritura con el enlace de lectura', async () => {
    const created = await createGroup(app);
    const token = created.group.readToken as string;
    const ana = created.group.members[0];
    const writes: [string, string, unknown][] = [
      ['PATCH', `/api/groups/${token}`, { name: 'X' }],
      ['DELETE', `/api/groups/${token}`, undefined],
      ['POST', `/api/groups/${token}/members`, { name: 'Marta' }],
      ['PATCH', `/api/groups/${token}/members/${ana?.id}`, { name: 'Ana G.' }],
      ['DELETE', `/api/groups/${token}/members/${ana?.id}`, undefined],
      ['POST', `/api/groups/${token}/transactions`, expense(ana?.id as string, 1000, '2026-03-01')],
      ['DELETE', `/api/groups/${token}/transactions/nope`, undefined],
      ['POST', `/api/groups/${token}/nudge`, { from: ana?.id, to: ana?.id, amount: 100 }],
    ];
    for (const [method, path, body] of writes) {
      const res = await http(app, method, path, body);
      assert.equal(res.status, 403, `${method} ${path}: ${res.text}`);
      assert.equal(errorOf(res).error, 'Este enlace es de solo lectura');
    }
    // Registering for notifications does not change the group: read links may do it.
    const device = await http(app, 'POST', `/api/groups/${token}/devices`, {
      token: 'ExponentPushToken[abc]',
      memberId: null,
      platform: 'ios',
    });
    assert.equal(device.status, 204, device.text);
    const upload = await httpRaw(app, 'POST', `/api/groups/${token}/attachments`, 'image/png', PNG_BYTES);
    assert.equal(upload.status, 403);
  });

  it('permite las lecturas con el enlace de lectura', async () => {
    const created = await createGroup(app);
    const token = created.group.readToken as string;
    const activity = await http(app, 'GET', `/api/groups/${token}/activity`);
    assert.equal(activity.status, 200, activity.text);
    assert.ok((activity.json as ActivityPage).items.length >= 1);

    const csv = await http(app, 'GET', `/api/groups/${token}/export.csv`);
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type') ?? '', /text\/csv/);

    const xlsx = await http(app, 'GET', `/api/groups/${token}/export.xlsx`);
    assert.equal(xlsx.status, 200);

    const events = await fetch(`${app.base}/api/groups/${token}/events`);
    assert.equal(events.status, 200);
    await events.body?.cancel();
  });

  it('rota el enlace de lectura y deja de aceptar el viejo', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const oldToken = created.group.readToken as string;

    const rotated = await http(app, 'PATCH', `/api/groups/${groupId}`, { rotateReadToken: true });
    assert.equal(rotated.status, 200, rotated.text);
    const group = rotated.json as Group;
    assert.match(group.readToken ?? '', /^[A-Za-z0-9_-]{22}$/);
    assert.notEqual(group.readToken, oldToken);

    assert.equal((await http(app, 'GET', `/api/groups/${oldToken}`)).status, 404);
    const fresh = await snapshotOf(app, group.readToken as string);
    assert.equal(fresh.access, 'read');

    const noChange = await http(app, 'PATCH', `/api/groups/${groupId}`, { name: 'Otro' });
    assert.equal((noChange.json as Group).readToken, group.readToken);
  });
});

describe('archivar y restaurar', () => {
  let app: TestApp;

  before(async () => {
    app = await startApp();
  });

  after(async () => {
    await app.close();
  });

  it('bloquea las escrituras con 409 y las permite al restaurar', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0];

    const archived = await http(app, 'PATCH', `/api/groups/${groupId}`, { archived: true });
    assert.equal(archived.status, 200, archived.text);
    assert.equal((archived.json as Group).archived, true);

    const blocked: [string, string, unknown][] = [
      ['PATCH', `/api/groups/${groupId}`, { name: 'Nuevo nombre' }],
      ['POST', `/api/groups/${groupId}/members`, { name: 'Marta' }],
      ['PATCH', `/api/groups/${groupId}/members/${ana?.id}`, { name: 'Ana G.' }],
      ['DELETE', `/api/groups/${groupId}/members/${ana?.id}`, undefined],
      ['POST', `/api/groups/${groupId}/transactions`, expense(ana?.id as string, 1000, '2026-03-01')],
      ['POST', `/api/groups/${groupId}/nudge`, { from: ana?.id, to: ana?.id, amount: 100 }],
    ];
    for (const [method, path, body] of blocked) {
      const res = await http(app, method, path, body);
      assert.equal(res.status, 409, `${method} ${path}: ${res.text}`);
      assert.equal(errorOf(res).error, 'El grupo está archivado');
    }
    const upload = await httpRaw(
      app,
      'POST',
      `/api/groups/${groupId}/attachments`,
      'image/png',
      PNG_BYTES,
    );
    assert.equal(upload.status, 409);

    // Reading and exporting still work while archived.
    assert.equal((await http(app, 'GET', `/api/groups/${groupId}`)).status, 200);
    assert.equal((await http(app, 'GET', `/api/groups/${groupId}/export.csv`)).status, 200);

    const restored = await http(app, 'PATCH', `/api/groups/${groupId}`, { archived: false });
    assert.equal(restored.status, 200, restored.text);
    assert.equal((restored.json as Group).archived, false);

    const written = await http(
      app,
      'POST',
      `/api/groups/${groupId}/transactions`,
      expense(ana?.id as string, 1000, '2026-03-01'),
    );
    assert.equal(written.status, 201, written.text);

    const activity = await http(app, 'GET', `/api/groups/${groupId}/activity?limit=200`);
    const kinds = (activity.json as ActivityPage).items.map((item) => item.kind);
    assert.ok(kinds.includes('group.archive'));
    assert.ok(kinds.includes('group.restore'));
    const summaries = (activity.json as ActivityPage).items.map((item) => item.summary);
    assert.ok(summaries.includes('archivó el grupo'));
    assert.ok(summaries.includes('restauró el grupo'));

    // An archived group can still be deleted.
    assert.equal((await http(app, 'PATCH', `/api/groups/${groupId}`, { archived: true })).status, 200);
    assert.equal((await http(app, 'DELETE', `/api/groups/${groupId}`)).status, 204);
  });
});

describe('cabecera X-Cuadra-Author y registro de actividad', () => {
  let app: TestApp;

  before(async () => {
    app = await startApp();
  });

  after(async () => {
    await app.close();
  });

  it('guarda createdBy/updatedBy y el autor de cada entrada', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const [ana, luis] = created.group.members;

    const createdTx = await http(
      app,
      'POST',
      `/api/groups/${groupId}/transactions`,
      expense(ana?.id as string, 4500, '2026-03-01', { title: 'Cena' }),
      { 'x-cuadra-author': ana?.id as string },
    );
    assert.equal(createdTx.status, 201, createdTx.text);
    const tx = createdTx.json as Transaction;
    assert.equal(tx.createdBy, ana?.id);
    assert.equal(tx.updatedBy, ana?.id);

    const updated = await http(
      app,
      'PUT',
      `/api/groups/${groupId}/transactions/${tx.id}`,
      expense(ana?.id as string, 4500, '2026-03-01', { title: 'Cena larga' }),
      { 'x-cuadra-author': luis?.id as string },
    );
    assert.equal(updated.status, 200, updated.text);
    const updatedTx = updated.json as Transaction;
    assert.equal(updatedTx.createdBy, ana?.id);
    assert.equal(updatedTx.updatedBy, luis?.id);

    const unknown = await http(
      app,
      'POST',
      `/api/groups/${groupId}/transactions`,
      expense(luis?.id as string, 1000, '2026-03-02'),
      { 'x-cuadra-author': 'no-es-un-miembro' },
    );
    assert.equal(unknown.status, 201);
    assert.equal((unknown.json as Transaction).createdBy, null);

    const member = await http(
      app,
      'POST',
      `/api/groups/${groupId}/members`,
      { name: 'Marta' },
      { 'x-cuadra-author': luis?.id as string },
    );
    assert.equal(member.status, 201);

    const page = (await http(app, 'GET', `/api/groups/${groupId}/activity?limit=200`))
      .json as ActivityPage;
    const byKind = (kind: string): Activity[] => page.items.filter((item) => item.kind === kind);
    const firstCreate = byKind('tx.create').find((item) => item.targetId === tx.id);
    assert.equal(firstCreate?.authorId, ana?.id);
    assert.equal(firstCreate?.summary, `añadió «Cena» (${formatMoney(4500, 'EUR')})`);
    assert.equal(byKind('tx.update')[0]?.authorId, luis?.id);
    assert.equal(byKind('tx.update')[0]?.summary, 'editó «Cena larga»');
    assert.equal(byKind('member.add').at(0)?.authorId, luis?.id);
    assert.equal(byKind('member.add').at(0)?.summary, 'añadió a Marta');
    assert.equal(byKind('group.create')[0]?.authorId, null);
    assert.equal(byKind('group.create')[0]?.summary, 'creó el grupo «Viaje a Cádiz»');

    // Newest first.
    const times = page.items.map((item) => item.at);
    assert.deepEqual(times, [...times].sort((a, b) => b.localeCompare(a)));
  });

  it('pagina la actividad con limit y before', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0];
    const author = { 'x-cuadra-author': ana?.id as string };

    const txRes = await http(
      app,
      'POST',
      `/api/groups/${groupId}/transactions`,
      expense(ana?.id as string, 1000, '2026-03-01'),
      author,
    );
    const tx = txRes.json as Transaction;
    await http(
      app,
      'PUT',
      `/api/groups/${groupId}/transactions/${tx.id}`,
      expense(ana?.id as string, 2000, '2026-03-01', { title: 'Cena bis' }),
      author,
    );
    await http(app, 'POST', `/api/groups/${groupId}/members`, { name: 'Marta' }, author);
    await http(app, 'PATCH', `/api/groups/${groupId}`, { name: 'Viaje 2027' }, author);
    await http(app, 'DELETE', `/api/groups/${groupId}/transactions/${tx.id}`, undefined, author);

    const first = (await http(app, 'GET', `/api/groups/${groupId}/activity?limit=2`))
      .json as ActivityPage;
    assert.equal(first.items.length, 2);
    assert.ok(first.next);

    const collected: Activity[] = [...first.items];
    let cursor: string | null = first.next;
    let pages = 1;
    while (cursor !== null) {
      const next = (
        await http(
          app,
          'GET',
          `/api/groups/${groupId}/activity?limit=2&before=${encodeURIComponent(cursor)}`,
        )
      ).json as ActivityPage;
      pages += 1;
      collected.push(...next.items);
      cursor = next.next;
    }
    // create group + create tx + update tx + add member + rename + delete tx
    assert.equal(collected.length, 6);
    assert.equal(pages, 3);
    assert.equal(new Set(collected.map((item) => item.id)).size, 6);
    const summaries = collected.map((item) => item.summary);
    assert.ok(summaries.includes('eliminó «Cena bis»'));
    assert.ok(summaries.includes('cambió el nombre del grupo a «Viaje 2027»'));
    assert.ok(summaries.includes('editó «Cena bis»'));

    const defaultPage = (await http(app, 'GET', `/api/groups/${groupId}/activity`))
      .json as ActivityPage;
    assert.equal(defaultPage.items.length, 6);
    assert.equal(defaultPage.next, null);

    for (const query of ['limit=0', 'limit=201', 'limit=abc', 'before=no-es-fecha']) {
      const bad = await http(app, 'GET', `/api/groups/${groupId}/activity?${query}`);
      assert.equal(bad.status, 400, `${query}: ${bad.text}`);
    }
  });
});

describe('campos nuevos del grupo y de los miembros', () => {
  let app: TestApp;

  before(async () => {
    app = await startApp();
  });

  after(async () => {
    await app.close();
  });

  it('redondea simplifyDebts, reminders, fixedRates y categorías propias', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;

    const updated = await http(app, 'PATCH', `/api/groups/${groupId}`, {
      simplifyDebts: false,
      reminders: false,
      fixedRates: { USD: 1.1, GBP: 0.85 },
    });
    assert.equal(updated.status, 200, updated.text);
    const group = updated.json as Group;
    assert.equal(group.simplifyDebts, false);
    assert.equal(group.reminders, false);
    assert.deepEqual(group.fixedRates, { USD: 1.1, GBP: 0.85 });
    assert.equal(group.version, created.group.version + 1);

    const snapshot = await snapshotOf(app, groupId);
    assert.deepEqual(snapshot.group.fixedRates, { USD: 1.1, GBP: 0.85 });
    assert.equal(snapshot.group.simplifyDebts, false);

    const badRates: unknown[] = [
      { EUR: 1 },
      { usd: 1.2 },
      { USD: 0 },
      { USD: -1 },
      { USD: 'mucho' },
      { USD: 1, X: 2 },
      [1, 2],
    ];
    for (const fixedRates of badRates) {
      const res = await http(app, 'PATCH', `/api/groups/${groupId}`, { fixedRates });
      assert.equal(res.status, 400, `fixedRates ${JSON.stringify(fixedRates)}: ${res.text}`);
      assert.ok((errorOf(res).details ?? []).length > 0);
    }
  });

  it('acepta categorías propias y las usa en los movimientos', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0];

    const categories = [
      { key: 'c_super', label: 'Súper', emoji: '🛒', color: '#ff8800' },
      { key: 'c_mascotas', label: 'Mascotas', emoji: '🐶', color: '#00aa77' },
    ];
    const updated = await http(app, 'PATCH', `/api/groups/${groupId}`, {
      customCategories: categories,
    });
    assert.equal(updated.status, 200, updated.text);
    assert.deepEqual((updated.json as Group).customCategories, categories);

    const tx = await http(
      app,
      'POST',
      `/api/groups/${groupId}/transactions`,
      expense(ana?.id as string, 1200, '2026-03-01', { category: 'c_super' }),
    );
    assert.equal(tx.status, 201, tx.text);
    assert.equal((tx.json as Transaction).category, 'c_super');

    const unknown = await http(
      app,
      'POST',
      `/api/groups/${groupId}/transactions`,
      expense(ana?.id as string, 1200, '2026-03-01', { category: 'c_desconocida' }),
    );
    assert.equal(unknown.status, 400, unknown.text);
    assert.ok((errorOf(unknown).details ?? []).some((detail) => /categor/i.test(detail)));

    const badCategories: unknown[] = [
      [{ key: 'super', label: 'Súper', emoji: '🛒', color: '#ff8800' }],
      [{ key: 'c_x', label: '', emoji: '🛒', color: '#ff8800' }],
      [{ key: 'c_x', label: 'X', emoji: '🛒', color: 'rojo' }],
      [{ key: 'c_x', label: 'X', emoji: '🛒', color: '#ff8800' }, { key: 'c_x', label: 'Y', emoji: '🛒', color: '#00ff00' }],
      Array.from({ length: 31 }, (_, index) => ({
        key: `c_${index}`,
        label: `Cat ${index}`,
        emoji: '🏷️',
        color: '#ff8800',
      })),
    ];
    for (const customCategories of badCategories) {
      const res = await http(app, 'PATCH', `/api/groups/${groupId}`, { customCategories });
      assert.equal(res.status, 400, JSON.stringify(customCategories));
    }
  });

  it('valida y guarda peso, datos de pago y foto de los miembros', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;

    const added = await http(app, 'POST', `/api/groups/${groupId}/members`, {
      name: 'Pareja',
      weight: 2,
    });
    assert.equal(added.status, 201, added.text);
    const member = added.json as Member;
    assert.equal(member.weight, 2);

    const joined = await http(app, 'PATCH', `/api/groups/${groupId}/members/${member.id}`, {
      weight: 0.5,
      paymentInfo: '  Bizum 600 123 456  ',
    });
    assert.equal(joined.status, 200, joined.text);
    assert.equal((joined.json as Member).weight, 0.5);
    assert.equal((joined.json as Member).paymentInfo, 'Bizum 600 123 456');

    const upload = await httpRaw(
      app,
      'POST',
      `/api/groups/${groupId}/attachments`,
      'image/png',
      PNG_BYTES,
    );
    assert.equal(upload.status, 201, upload.text);
    const attachment = upload.json as Attachment;

    const withPhoto = await http(
      app,
      'PATCH',
      `/api/groups/${groupId}/members/${member.id}`,
      { photo: attachment.id },
    );
    assert.equal(withPhoto.status, 200, withPhoto.text);
    assert.equal((withPhoto.json as Member).photo, attachment.id);

    const cleaned = await http(
      app,
      'PATCH',
      `/api/groups/${groupId}/members/${member.id}`,
      { photo: null },
    );
    assert.equal(cleaned.status, 200);
    assert.equal((cleaned.json as Member).photo, null);

    const unknownPhoto = await http(
      app,
      'PATCH',
      `/api/groups/${groupId}/members/${member.id}`,
      { photo: 'no-existe' },
    );
    assert.equal(unknownPhoto.status, 400);

    for (const weight of [0, 0.001, 101, 'dos']) {
      const res = await http(
        app,
        'PATCH',
        `/api/groups/${groupId}/members/${member.id}`,
        { weight },
      );
      assert.equal(res.status, 400, `peso ${String(weight)}`);
    }
    const longInfo = await http(
      app,
      'PATCH',
      `/api/groups/${groupId}/members/${member.id}`,
      { paymentInfo: 'x'.repeat(201) },
    );
    assert.equal(longInfo.status, 400);

    // The photo blocks deleting the attachment, like a receipt does.
    await http(app, 'PATCH', `/api/groups/${groupId}/members/${member.id}`, {
      photo: attachment.id,
    });
    const blocked = await http(
      app,
      'DELETE',
      `/api/groups/${groupId}/attachments/${attachment.id}`,
    );
    assert.equal(blocked.status, 409);
    assert.match(errorOf(blocked).error, /adjunto/i);
  });
});

describe('movimientos periódicos', () => {
  let app: TestApp;
  let clock: Date;

  before(async () => {
    clock = new Date('2026-03-02T10:00:00.000Z');
    app = await startApp({ now: () => clock });
  });

  after(async () => {
    await app.close();
  });

  it('genera las copias que vencen, con fin de mes y fecha final', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0];

    const templateRes = await http(app, 'POST', `/api/groups/${groupId}/transactions`, {
      kind: 'expense',
      title: 'Alquiler',
      category: 'home',
      amount: 60000,
      currency: 'EUR',
      rate: 1,
      date: '2026-01-31',
      payers: [{ memberId: ana?.id, amount: 60000 }],
      split: { mode: 'equal', parts: [{ memberId: ana?.id, value: 1 }] },
      note: '',
      recurrence: { freq: 'month', interval: 1, until: '2026-04-30' },
    });
    assert.equal(templateRes.status, 201, templateRes.text);
    const template = templateRes.json as Transaction;
    assert.deepEqual(template.recurrence, { freq: 'month', interval: 1, until: '2026-04-30' });

    // today = 2026-03-02: 28 Feb fell due (31 Jan is the template itself).
    let snapshot = await snapshotOf(app, groupId);
    const copies = snapshot.transactions.filter((tx) => tx.recurringFrom !== null);
    assert.equal(copies.length, 1);
    assert.equal(copies[0]?.date, '2026-02-28');
    assert.equal(copies[0]?.recurrence, null);
    assert.equal(copies[0]?.recurringFrom, template.id);
    assert.equal(copies[0]?.amount, 60000);
    assert.equal(copies[0]?.title, 'Alquiler');
    assert.deepEqual(copies[0]?.receipts, []);
    assert.notEqual(copies[0]?.id, template.id);

    // July: March, April generated; May (past until) and later are not.
    clock = new Date('2026-07-02T10:00:00.000Z');
    snapshot = await snapshotOf(app, groupId);
    const dates = snapshot.transactions
      .filter((tx) => tx.recurringFrom !== null)
      .map((tx) => tx.date)
      .sort();
    assert.deepEqual(dates, ['2026-02-28', '2026-03-31', '2026-04-30']);

    const again = await snapshotOf(app, groupId);
    assert.equal(again.transactions.length, snapshot.transactions.length);
    assert.equal(again.group.version, snapshot.group.version);

    const activity = (await http(app, 'GET', `/api/groups/${groupId}/activity?limit=200`))
      .json as ActivityPage;
    const recurring = activity.items.filter((item) => item.kind === 'tx.recurring');
    assert.equal(recurring.length, 3);
    assert.ok(recurring.every((item) => item.summary === 'se generó «Alquiler» (movimiento periódico)'));
    assert.ok(recurring.every((item) => item.authorId === null));
  });

  it('genera los pagos periódicos semanales con el barrido exportado', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const [ana, luis] = created.group.members;
    const res = await http(app, 'POST', `/api/groups/${groupId}/transactions`, {
      kind: 'transfer',
      title: '',
      category: 'transfer',
      amount: 2000,
      currency: 'EUR',
      rate: 1,
      date: '2026-01-01',
      payers: [{ memberId: ana?.id, amount: 2000 }],
      split: { mode: 'exact', parts: [{ memberId: luis?.id, value: 2000 }] },
      note: '',
      recurrence: { freq: 'week', interval: 2, until: null },
    });
    assert.equal(res.status, 201, res.text);

    clock = new Date('2026-01-20T10:00:00.000Z');
    const snapshot = await snapshotOf(app, groupId);
    const copies = snapshot.transactions.filter((tx) => tx.recurringFrom !== null);
    // 15 Jan only: 29 Jan is after today.
    assert.deepEqual(
      copies.map((tx) => tx.date),
      ['2026-01-15'],
    );
  });
});

describe('adjuntos', () => {
  let app: TestApp;

  before(async () => {
    app = await startApp();
  });

  after(async () => {
    await app.close();
  });

  it('sube, sirve y borra una imagen con el tipo detectado', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;

    const upload = await httpRaw(
      app,
      'POST',
      `/api/groups/${groupId}/attachments`,
      'image/png',
      PNG_BYTES,
    );
    assert.equal(upload.status, 201, upload.text);
    const attachment = upload.json as Attachment;
    assert.equal(attachment.id.length, 12);
    assert.equal(attachment.groupId, groupId);
    assert.equal(attachment.contentType, 'image/png');
    assert.equal(attachment.size, PNG_BYTES.length);
    assert.ok(attachment.createdAt.length > 0);

    const served = await http(app, 'GET', `/api/groups/${groupId}/attachments/${attachment.id}`);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('content-type'), 'image/png');
    assert.equal(served.headers.get('cache-control'), 'private, max-age=31536000, immutable');
    assert.deepEqual(served.bytes, PNG_BYTES);

    const removed = await http(
      app,
      'DELETE',
      `/api/groups/${groupId}/attachments/${attachment.id}`,
    );
    assert.equal(removed.status, 204);
    const gone = await http(app, 'GET', `/api/groups/${groupId}/attachments/${attachment.id}`);
    assert.equal(gone.status, 404);

    const unknownGroup = await http(app, 'GET', '/api/groups/nope/attachments/x');
    assert.equal(unknownGroup.status, 404);
  });

  it('rechaza tipos no admitidos y bytes que no coinciden', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;

    const lied = await httpRaw(
      app,
      'POST',
      `/api/groups/${groupId}/attachments`,
      'image/jpeg',
      PNG_BYTES,
    );
    assert.equal(lied.status, 400);
    assert.match(errorOf(lied).error, /formato/i);

    const text = await httpRaw(
      app,
      'POST',
      `/api/groups/${groupId}/attachments`,
      'text/plain',
      Buffer.from('hola'),
    );
    assert.equal(text.status, 400);

    const empty = await httpRaw(app, 'POST', `/api/groups/${groupId}/attachments`, 'image/png', Buffer.alloc(0));
    assert.equal(empty.status, 400);

    const pdf = await httpRaw(
      app,
      'POST',
      `/api/groups/${groupId}/attachments`,
      'application/pdf',
      PDF_BYTES,
    );
    assert.equal(pdf.status, 201, pdf.text);
    assert.equal((pdf.json as Attachment).contentType, 'application/pdf');
  });

  it('limita el cuerpo a 8 MB', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const tooBig = Buffer.concat([PNG_BYTES, Buffer.alloc(8 * 1024 * 1024)]);
    const res = await httpRaw(app, 'POST', `/api/groups/${groupId}/attachments`, 'image/png', tooBig);
    assert.equal(res.status, 413, res.text);
    assert.match(errorOf(res).error, /8 MB/);
  });

  it('no borra un adjunto usado como ticket y lo borra al quitar el movimiento', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0];

    const upload = await httpRaw(
      app,
      'POST',
      `/api/groups/${groupId}/attachments`,
      'image/png',
      PNG_BYTES,
    );
    const attachment = upload.json as Attachment;

    const txRes = await http(
      app,
      'POST',
      `/api/groups/${groupId}/transactions`,
      expense(ana?.id as string, 1000, '2026-03-01', { receipts: [attachment.id] }),
    );
    assert.equal(txRes.status, 201, txRes.text);
    const tx = txRes.json as Transaction;
    assert.deepEqual(tx.receipts, [attachment.id]);

    const blocked = await http(
      app,
      'DELETE',
      `/api/groups/${groupId}/attachments/${attachment.id}`,
    );
    assert.equal(blocked.status, 409);

    const foreign = await http(
      app,
      'POST',
      `/api/groups/${groupId}/transactions`,
      expense(ana?.id as string, 1000, '2026-03-01', { receipts: ['no-existe'] }),
    );
    assert.equal(foreign.status, 400, foreign.text);

    await http(app, 'DELETE', `/api/groups/${groupId}/transactions/${tx.id}`);
    const removed = await http(
      app,
      'DELETE',
      `/api/groups/${groupId}/attachments/${attachment.id}`,
    );
    assert.equal(removed.status, 204);
  });

  it('borra la carpeta de adjuntos con el grupo', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    await httpRaw(app, 'POST', `/api/groups/${groupId}/attachments`, 'image/png', PNG_BYTES);
    assert.equal((await http(app, 'DELETE', `/api/groups/${groupId}`)).status, 204);
    const reopened = openDatabase(app.dataDir);
    const count = reopened
      .prepare('SELECT COUNT(*) AS count FROM attachments WHERE group_id = ?')
      .get(groupId) as { count: number };
    reopened.close();
    assert.equal(Number(count.count), 0);
  });
});

describe('tipos de cambio', () => {
  let app: TestApp;
  let rates: ReturnType<typeof fakeRates>;

  before(async () => {
    rates = fakeRates();
    app = await startApp({ ratesService: rates });
  });

  after(async () => {
    await app.close();
  });

  it('devuelve la tabla del servicio', async () => {
    const res = await http(app, 'GET', '/api/rates?base=EUR');
    assert.equal(res.status, 200, res.text);
    const table = res.json as { base: string; date: string; rates: Record<string, number> };
    assert.equal(table.base, 'EUR');
    assert.equal(table.date, '2026-03-01');
    assert.equal(table.rates.EUR, 1);
    assert.equal(table.rates.USD, 1.08);
    assert.deepEqual(rates.calls, ['EUR']);

    const fallback = await http(app, 'GET', '/api/rates');
    assert.equal(fallback.status, 200);
    assert.deepEqual((fallback.json as { base: string }).base, 'EUR');
  });

  it('responde 502 si el proveedor falla y 400 si la moneda no vale', async () => {
    const failed = await http(app, 'GET', '/api/rates?base=GBP');
    assert.equal(failed.status, 502);
    assert.equal(errorOf(failed).error, 'No se pudieron obtener los tipos de cambio');

    const bad = await http(app, 'GET', '/api/rates?base=eur');
    assert.equal(bad.status, 400);
  });
});

describe('dispositivos y notificaciones', () => {
  let app: TestApp;
  let push: ReturnType<typeof fakePush>;
  const anaToken = 'ExponentPushToken[ana-device]';
  const luisToken = 'ExponentPushToken[luis-device]';

  before(async () => {
    push = fakePush({ invalidToken: luisToken });
    app = await startApp({ pushService: push });
  });

  after(async () => {
    await app.close();
  });

  it('registra y borra dispositivos validando el token y el miembro', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const [ana, luis] = created.group.members;

    assert.equal(
      (
        await http(app, 'POST', `/api/groups/${groupId}/devices`, {
          token: anaToken,
          memberId: ana?.id,
          platform: 'ios',
        })
      ).status,
      204,
    );
    assert.equal(
      (
        await http(app, 'POST', `/api/groups/${groupId}/devices`, {
          token: luisToken,
          memberId: luis?.id,
          platform: 'android',
        })
      ).status,
      204,
    );

    const badToken = await http(app, 'POST', `/api/groups/${groupId}/devices`, {
      token: 'no-es-un-token',
      memberId: null,
      platform: 'ios',
    });
    assert.equal(badToken.status, 400);

    const badMember = await http(app, 'POST', `/api/groups/${groupId}/devices`, {
      token: 'ExponentPushToken[otro]',
      memberId: 'no-existe',
      platform: 'web',
    });
    assert.equal(badMember.status, 400);

    const unregistered = await http(
      app,
      'DELETE',
      `/api/groups/${groupId}/devices/${encodeURIComponent(luisToken)}`,
    );
    assert.equal(unregistered.status, 204);

    // Re-register Luis so the push test below can address him.
    await http(app, 'POST', `/api/groups/${groupId}/devices`, {
      token: luisToken,
      memberId: luis?.id,
      platform: 'android',
    });
  });

  it('notifica a los demás y borra los tokens inválidos, sin avisar al autor', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const [ana, luis] = created.group.members;

    await http(app, 'POST', `/api/groups/${groupId}/devices`, {
      token: anaToken,
      memberId: ana?.id,
      platform: 'ios',
    });
    // Luis joined with the read-only link: his pushes must carry that link, nothing stronger.
    await http(app, 'POST', `/api/groups/${created.group.readToken}/devices`, {
      token: luisToken,
      memberId: luis?.id,
      platform: 'android',
    });
    push.batches.length = 0;

    const written = await http(
      app,
      'POST',
      `/api/groups/${groupId}/transactions`,
      expense(ana?.id as string, 4500, '2026-03-01', { title: 'Cena' }),
      { 'x-cuadra-author': ana?.id as string },
    );
    assert.equal(written.status, 201, written.text);

    assert.equal(push.batches.length, 1);
    const batch = push.batches[0] as PushMessage[];
    assert.deepEqual(
      batch.map((message) => message.to),
      [luisToken],
    );
    assert.equal(batch[0]?.title, '🏖️ Viaje a Cádiz');
    assert.equal(batch[0]?.body, `Ana añadió «Cena» (${formatMoney(4500, 'EUR')})`);
    // The push payload carries back the link the device registered with (here the read
    // link), so the app can open the group and never learns a stronger token.
    const data = batch[0]?.data as { groupId: string; txId: string };
    assert.equal(data.txId, (written.json as Transaction).id);
    assert.equal(data.groupId, created.group.readToken);

    // Luis's token was reported as DeviceNotRegistered, so his device is gone: a second
    // write by Ana has nobody left to notify and the service is not called again.
    const second = await http(
      app,
      'POST',
      `/api/groups/${groupId}/transactions`,
      expense(ana?.id as string, 1000, '2026-03-02', { title: 'Café' }),
      { 'x-cuadra-author': ana?.id as string },
    );
    assert.equal(second.status, 201, second.text);
    assert.equal(push.batches.length, 1);
  });

  it('notifica los cambios aunque no haya autor', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0];
    await http(app, 'POST', `/api/groups/${groupId}/devices`, {
      token: anaToken,
      memberId: ana?.id,
      platform: 'ios',
    });
    push.batches.length = 0;

    await http(
      app,
      'POST',
      `/api/groups/${groupId}/transactions`,
      expense(ana?.id as string, 900, '2026-03-03', { title: 'Café' }),
    );
    assert.equal(push.batches.length, 1);
    const batch = push.batches[0] as PushMessage[];
    assert.equal(batch[0]?.body, `añadió «Café» (${formatMoney(900, 'EUR')})`);
  });
});

describe('recordatorios manuales (nudge)', () => {
  let app: TestApp;
  let push: ReturnType<typeof fakePush>;

  before(async () => {
    push = fakePush();
    app = await startApp({ pushService: push });
  });

  after(async () => {
    await app.close();
  });

  it('avisa al deudor, registra la actividad y limita a 12 horas', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const [ana, luis] = created.group.members;
    await http(app, 'POST', `/api/groups/${groupId}/devices`, {
      token: 'ExponentPushToken[luis]',
      memberId: luis?.id,
      platform: 'ios',
    });
    await http(app, 'POST', `/api/groups/${groupId}/devices`, {
      token: 'ExponentPushToken[ana]',
      memberId: ana?.id,
      platform: 'ios',
    });
    push.batches.length = 0;

    const res = await http(app, 'POST', `/api/groups/${groupId}/nudge`, {
      from: ana?.id,
      to: luis?.id,
      amount: 1200,
    });
    assert.equal(res.status, 204, res.text);

    assert.equal(push.batches.length, 1);
    const batch = push.batches[0] as PushMessage[];
    assert.deepEqual(
      batch.map((message) => message.to),
      ['ExponentPushToken[luis]'],
    );
    assert.equal(batch[0]?.title, '🏖️ Viaje a Cádiz');
    assert.equal(
      batch[0]?.body,
      `Ana te recuerda que le debes ${formatMoney(1200, 'EUR')} en «Viaje a Cádiz»`,
    );

    const activity = (await http(app, 'GET', `/api/groups/${groupId}/activity?limit=10`))
      .json as ActivityPage;
    const nudge = activity.items.find((item) => item.kind === 'nudge');
    assert.equal(nudge?.authorId, ana?.id);
    assert.equal(nudge?.targetId, luis?.id);
    assert.equal(nudge?.summary, `Ana le recordó a Luis que le debe ${formatMoney(1200, 'EUR')}`);

    const again = await http(app, 'POST', `/api/groups/${groupId}/nudge`, {
      from: ana?.id,
      to: luis?.id,
      amount: 1200,
    });
    assert.equal(again.status, 429, again.text);

    // The reverse direction is a different pair and is allowed.
    const reverse = await http(app, 'POST', `/api/groups/${groupId}/nudge`, {
      from: luis?.id,
      to: ana?.id,
      amount: 500,
    });
    assert.equal(reverse.status, 204, reverse.text);

    const stranger = await http(app, 'POST', `/api/groups/${groupId}/nudge`, {
      from: 'no-existe',
      to: luis?.id,
      amount: 100,
    });
    assert.equal(stranger.status, 400);

    const zero = await http(app, 'POST', `/api/groups/${groupId}/nudge`, {
      from: ana?.id,
      to: luis?.id,
      amount: 0,
    });
    assert.equal(zero.status, 400);
  });
});

describe('recordatorios automáticos semanales', () => {
  let app: TestApp;
  let push: ReturnType<typeof fakePush>;

  before(async () => {
    push = fakePush();
    app = await startApp({ pushService: push });
  });

  after(async () => {
    await app.close();
  });

  it('avisa solo a quien debe, una vez cada siete días', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const [ana, luis] = created.group.members;

    const res = await http(
      app,
      'POST',
      `/api/groups/${groupId}/transactions`,
      {
        kind: 'expense',
        title: 'Cena',
        category: 'food',
        amount: 3000,
        currency: 'EUR',
        rate: 1,
        date: '2026-03-01',
        payers: [{ memberId: ana?.id, amount: 3000 }],
        split: {
          mode: 'equal',
          parts: [
            { memberId: ana?.id, value: 1 },
            { memberId: luis?.id, value: 1 },
          ],
        },
        note: '',
      },
    );
    assert.equal(res.status, 201, res.text);

    for (const [token, memberId] of [
      ['ExponentPushToken[ana]', ana?.id],
      ['ExponentPushToken[luis]', luis?.id],
    ] as const) {
      await http(app, 'POST', `/api/groups/${groupId}/devices`, {
        token,
        memberId,
        platform: 'ios',
      });
    }
    push.batches.length = 0;

    const db = openDatabase(app.dataDir);
    try {
      const first = await sendWeeklyReminders(db, push, new Date('2026-03-10T09:00:00.000Z'));
      assert.equal(first.groups, 1);
      assert.equal(push.batches.length, 1);
      const batch = push.batches[0] as PushMessage[];
      assert.deepEqual(
        batch.map((message) => message.to),
        ['ExponentPushToken[luis]'],
      );
      assert.equal(batch[0]?.body, `Debes ${formatMoney(1500, 'EUR')} en «Viaje a Cádiz»`);
      assert.equal(batch[0]?.title, '🏖️ Viaje a Cádiz');

      // Same week: nothing.
      const second = await sendWeeklyReminders(db, push, new Date('2026-03-12T09:00:00.000Z'));
      assert.equal(second.groups, 0);
      assert.equal(push.batches.length, 1);

      // Eight days later: again.
      const third = await sendWeeklyReminders(db, push, new Date('2026-03-18T09:00:00.000Z'));
      assert.equal(third.groups, 1);
      assert.equal(push.batches.length, 2);

      // reminders = false stops them (the group is found by its owner token).
      db.prepare(
        'UPDATE groups SET reminders = 0, last_reminder_at = NULL WHERE owner_token = ?',
      ).run(groupId);

      const fourth = await sendWeeklyReminders(db, push, new Date('2026-04-30T09:00:00.000Z'));
      assert.equal(fourth.groups, 0);
      assert.equal(push.batches.length, 2);
    } finally {
      db.close();
    }
  });
});

describe('exportación a Excel', () => {
  let app: TestApp;

  before(async () => {
    app = await startApp();
  });

  after(async () => {
    await app.close();
  });

  it('devuelve un libro .xlsx con las cinco hojas', async () => {
    const created = await createGroup(app, { name: 'Piso Ñandú' });
    const groupId = created.group.id;
    const [ana, luis] = created.group.members;
    await http(app, 'POST', `/api/groups/${groupId}/transactions`, {
      kind: 'expense',
      title: 'Luz',
      category: 'utilities',
      amount: 4250,
      currency: 'EUR',
      rate: 1,
      date: '2026-04-02',
      payers: [{ memberId: ana?.id, amount: 4250 }],
      split: {
        mode: 'equal',
        parts: [
          { memberId: ana?.id, value: 1 },
          { memberId: luis?.id, value: 1 },
        ],
      },
      note: 'Marzo',
    });

    const res = await http(app, 'GET', `/api/groups/${groupId}/export.xlsx`);
    assert.equal(res.status, 200, res.text);
    assert.equal(
      res.headers.get('content-type'),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    const disposition = res.headers.get('content-disposition') ?? '';
    assert.match(disposition, /^attachment;/);
    assert.match(disposition, /filename\*=UTF-8''/);
    assert.ok(disposition.includes(encodeURIComponent('Piso Ñandú.xlsx')));
    assert.match(disposition, /\.xlsx/);

    assert.equal(res.bytes.subarray(0, 2).toString('latin1'), 'PK');
    const workbook = unzipEntry(res.bytes, 'xl/workbook.xml');
    assert.ok(workbook, 'falta xl/workbook.xml');
    for (const sheet of ['Movimientos', 'Saldos', 'Pagos sugeridos', 'Por categoría', 'Por persona']) {
      assert.ok(workbook?.includes(sheet), `falta la hoja ${sheet}`);
    }
    // Strings live in the shared-strings table; the sheet holds the cell numbers.
    const shared = unzipEntry(res.bytes, 'xl/sharedStrings.xml');
    assert.ok(shared?.includes('Luz'), 'falta el movimiento en el libro');
    assert.ok(shared?.includes('Facturas'), 'falta la etiqueta de la categoría');
    assert.ok(shared?.includes('Gasto'), 'falta el tipo de movimiento');
    const movimientos = unzipEntry(res.bytes, 'xl/worksheets/sheet1.xml');
    assert.ok(movimientos?.includes('42.5'), 'falta el importe en la hoja');
    assert.ok(unzipEntry(res.bytes, 'xl/worksheets/sheet5.xml'), 'faltan las hojas 2..5');
  });
});

describe('CORS para la app web de pruebas', () => {
  let app: TestApp;

  before(async () => {
    app = await startApp();
  });

  after(async () => {
    await app.close();
  });

  it('responde al preflight y añade el origen a todas las respuestas', async () => {
    const preflight = await fetch(`${app.base}/api/groups/abc`, {
      method: 'OPTIONS',
      headers: {
        origin: 'http://localhost:8081',
        'access-control-request-method': 'PATCH',
        'access-control-request-headers': 'content-type, x-cuadra-author',
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
    assert.match(preflight.headers.get('access-control-allow-methods') ?? '', /PATCH/);
    assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /X-Cuadra-Author/);
    await preflight.body?.cancel();

    const health = await http(app, 'GET', '/api/health');
    assert.equal(health.headers.get('access-control-allow-origin'), '*');

    const created = await createGroup(app);
    const snapshot = await http(app, 'GET', `/api/groups/${created.group.id}`);
    assert.equal(snapshot.headers.get('access-control-allow-origin'), '*');
  });
});

describe('programados y orden del snapshot', () => {
  let app: TestApp;

  before(async () => {
    app = await startApp({ now: () => new Date('2026-03-01T12:00:00.000Z') });
  });

  after(async () => {
    await app.close();
  });

  it('incluye los movimientos con fecha futura', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0];

    const future = await http(
      app,
      'POST',
      `/api/groups/${groupId}/transactions`,
      expense(ana?.id as string, 1000, '2030-01-01', { title: 'Futuro' }),
    );
    assert.equal(future.status, 201, future.text);
    const past = await http(
      app,
      'POST',
      `/api/groups/${groupId}/transactions`,
      expense(ana?.id as string, 2000, '2026-02-01', { title: 'Pasado' }),
    );
    assert.equal(past.status, 201, past.text);

    const snapshot = await snapshotOf(app, groupId);
    assert.deepEqual(
      snapshot.transactions.map((tx) => tx.title),
      ['Futuro', 'Pasado'],
    );
  });
});
