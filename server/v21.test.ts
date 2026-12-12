// v2.1 API tests: the three permission levels (owner / edit / read), the migration of a
// v2 database into legacy groups, response masking, the archive rules, link rotation,
// group colour, historic rates and Idempotency-Key on transaction creation.
// Every suite runs a real server on a random port over a temporary data directory.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import type { ActivityPage, ApiError, GroupSnapshot } from '../shared/api.ts';
import type { Attachment, Group, Member, Transaction } from '../shared/types.ts';
import { createApp } from './app.ts';
import type { AppOptions } from './app.ts';
import { openDatabase } from './db.ts';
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
  const dataDir = overrides.dataDir ?? mkdtempSync(join(tmpdir(), 'cuadra-v21-'));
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

async function httpRaw(
  app: TestApp,
  method: string,
  path: string,
  contentType: string,
  body: Buffer,
): Promise<HttpResponse> {
  const res = await fetch(app.base + path, {
    method,
    headers: { 'content-type': contentType },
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

const OWNER_ONLY = 'Solo el administrador del grupo puede hacer esto';
const READ_ONLY = 'Este enlace es de solo lectura';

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
  date: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    kind: 'expense',
    title: 'Cena',
    category: 'food',
    amount,
    currency: 'EUR',
    rate: 1,
    date,
    payers: [{ memberId: payerId, amount }],
    split: { mode: 'equal', parts: [{ memberId: payerId, value: 1 }] },
    note: '',
    ...extra,
  };
}

function fakePush(): PushService & { batches: PushMessage[][] } {
  const batches: PushMessage[][] = [];
  return {
    batches,
    async send(messages: PushMessage[]): Promise<PushResult> {
      batches.push(messages);
      return { sent: messages.length, invalidTokens: [] };
    },
  };
}

function fakeRates(): RatesService & { calls: [string, string | undefined][] } {
  const calls: [string, string | undefined][] = [];
  return {
    calls,
    async getRates(base: string, date?: string) {
      calls.push([base, date]);
      if (base === 'GBP') throw new Error('No se pudieron obtener los tipos de cambio');
      return { base, date: date ?? '2026-03-01', rates: { [base]: 1, USD: 1.08 } };
    },
  };
}

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
  0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f,
  0x15, 0xc4, 0x89,
]);

/** No response may carry a token stronger than the one the request used. */
function assertNoToken(text: string, tokens: readonly (string | undefined)[]): void {
  for (const token of tokens) {
    if (token === undefined) continue;
    assert.equal(text.includes(token), false, `la respuesta filtra el token ${token}`);
  }
}

// ------------------------------------------------------------------ migration

const V2_SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  emoji TEXT NOT NULL,
  currency TEXT NOT NULL,
  read_token TEXT,
  simplify_debts INTEGER NOT NULL DEFAULT 1,
  reminders INTEGER NOT NULL DEFAULT 1,
  archived INTEGER NOT NULL DEFAULT 0,
  fixed_rates TEXT NOT NULL DEFAULT '{}',
  custom_categories TEXT NOT NULL DEFAULT '[]',
  last_reminder_at TEXT,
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
  weight REAL NOT NULL DEFAULT 1,
  payment_info TEXT NOT NULL DEFAULT '',
  photo TEXT,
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
  receipts TEXT NOT NULL DEFAULT '[]',
  recurrence TEXT,
  recurring_from TEXT,
  recurrence_last TEXT,
  itemization TEXT,
  created_by TEXT,
  updated_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS members_by_group ON members (group_id, position);
CREATE INDEX IF NOT EXISTS transactions_by_group ON transactions (group_id, date, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS groups_by_read_token ON groups (read_token);
`;

const V2_EDIT_TOKEN = 'enlaceDeEdicionV2abc'; // 22 chars, the old group.id
const V2_READ_TOKEN = 'enlaceDeSoloLecturaV2';
const V2_MEMBER_ID = 'miembro-v2-01';
const V2_TX_ID = 'movimientov21';

/** Write a v2 database by hand, exactly as server/db.ts created it before v2.1. */
function writeV2Database(dataDir: string): void {
  const db = new DatabaseSync(join(dataDir, 'cuadra.db'));
  db.exec(V2_SCHEMA);
  const at = '2026-02-01T09:00:00.000Z';
  db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '2')").run();
  db.prepare(
    `INSERT INTO groups
      (id, name, emoji, currency, read_token, simplify_debts, reminders, archived,
       fixed_rates, custom_categories, last_reminder_at, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, 1, 0, '{}', '[]', NULL, 4, ?, ?)`,
  ).run(V2_EDIT_TOKEN, 'Piso antiguo', '🏠', 'EUR', V2_READ_TOKEN, at, at);
  db.prepare(
    `INSERT INTO members (id, group_id, name, color, archived, weight, payment_info, photo, position, created_at)
     VALUES (?, ?, ?, ?, 0, 1, '', NULL, 0, ?)`,
  ).run(V2_MEMBER_ID, V2_EDIT_TOKEN, 'Ana', '#e8590c', at);
  db.prepare(
    `INSERT INTO members (id, group_id, name, color, archived, weight, payment_info, photo, position, created_at)
     VALUES (?, ?, ?, ?, 0, 1, '', NULL, 1, ?)`,
  ).run('miembro-v2-02', V2_EDIT_TOKEN, 'Luis', '#1c7ed6', at);
  db.prepare(
    `INSERT INTO transactions
      (id, group_id, kind, title, category, amount, currency, rate, date, payers, split, note,
       receipts, recurrence, recurring_from, recurrence_last, itemization, created_by, updated_by,
       created_at, updated_at)
     VALUES (?, ?, 'expense', 'Luz', 'utilities', 4200, 'EUR', 1, '2026-01-05', ?, ?, '',
             '[]', NULL, NULL, NULL, NULL, NULL, NULL, ?, ?)`,
  ).run(
    V2_TX_ID,
    V2_EDIT_TOKEN,
    JSON.stringify([{ memberId: V2_MEMBER_ID, amount: 4200 }]),
    JSON.stringify({
      mode: 'equal',
      parts: [
        { memberId: V2_MEMBER_ID, value: 1 },
        { memberId: 'miembro-v2-02', value: 1 },
      ],
    }),
    at,
    at,
  );
  db.close();
}

describe('migración de una base de datos v2 (legacy owner)', () => {
  let app: TestApp;
  let dataDir: string;
  let ownerToken: string;

  before(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cuadra-v2mig-'));
    writeV2Database(dataDir);
    app = await startApp({ dataDir });
  });

  after(async () => {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('conserva los enlaces antiguos y rellena los dos tokens nuevos', async () => {
    const snapshot = await snapshotOf(app, V2_EDIT_TOKEN);
    assert.equal(snapshot.group.name, 'Piso antiguo');
    assert.equal(snapshot.group.readToken, V2_READ_TOKEN);
    assert.equal(snapshot.group.editToken, V2_EDIT_TOKEN);
    ownerToken = snapshot.group.ownerToken as string;
    assert.match(ownerToken, /^[A-Za-z0-9_-]{22}$/);
    assert.notEqual(ownerToken, V2_EDIT_TOKEN);
    assert.equal(snapshot.transactions[0]?.title, 'Luz');

    const db = openDatabase(dataDir);
    try {
      const row = db
        .prepare('SELECT id, edit_token, owner_token, legacy_owner FROM groups')
        .get() as { id: string; edit_token: string; owner_token: string; legacy_owner: number };
      assert.equal(row.id, V2_EDIT_TOKEN, 'the row id of a v2 group stays as it was');
      assert.equal(row.edit_token, V2_EDIT_TOKEN);
      assert.equal(row.owner_token, ownerToken);
      assert.equal(Number(row.legacy_owner), 1);
      const idempotencyTable = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'idempotency'")
        .get() as { name: string } | undefined;
      assert.equal(idempotencyTable?.name, 'idempotency');
    } finally {
      db.close();
    }
  });

  it('el enlace de edición antiguo actúa como administrador', async () => {
    const snapshot = await snapshotOf(app, V2_EDIT_TOKEN);
    assert.equal(snapshot.access, 'owner');

    const patched = await http(app, 'PATCH', `/api/groups/${V2_EDIT_TOKEN}`, {
      simplifyDebts: false,
    });
    assert.equal(patched.status, 200, patched.text);
    assert.equal((patched.json as Group).simplifyDebts, false);
  });

  it('el primer uso del enlace de administrador lo degrada a edición', async () => {
    const asOwner = await snapshotOf(app, ownerToken);
    assert.equal(asOwner.access, 'owner');
    assert.equal(asOwner.group.id, ownerToken);

    const asEdit = await snapshotOf(app, V2_EDIT_TOKEN);
    assert.equal(asEdit.access, 'edit');
    assert.equal(asEdit.group.id, V2_EDIT_TOKEN);
    assert.equal(asEdit.group.editToken, V2_EDIT_TOKEN);
    assert.equal('ownerToken' in asEdit.group, false);

    const blocked = await http(app, 'PATCH', `/api/groups/${V2_EDIT_TOKEN}`, {
      simplifyDebts: true,
    });
    assert.equal(blocked.status, 403, blocked.text);
    assert.equal(errorOf(blocked).error, OWNER_ONLY);

    const renamed = await http(app, 'PATCH', `/api/groups/${V2_EDIT_TOKEN}`, { name: 'Piso 2' });
    assert.equal(renamed.status, 200, renamed.text);
    assert.equal((renamed.json as Group).name, 'Piso 2');
  });

  it('el enlace de solo lectura sigue siendo de lectura', async () => {
    const read = await snapshotOf(app, V2_READ_TOKEN);
    assert.equal(read.access, 'read');
    assert.equal(read.group.id, V2_READ_TOKEN);
    assert.notEqual(read.group.id, V2_EDIT_TOKEN);
    const blocked = await http(app, 'POST', `/api/groups/${V2_READ_TOKEN}/members`, { name: 'X' });
    assert.equal(blocked.status, 403);
    assert.equal(errorOf(blocked).error, READ_ONLY);
  });

  it('escribe filas nuevas con legacy_owner = 0', async () => {
    const created = await createGroup(app);
    const db = openDatabase(dataDir);
    try {
      const row = db
        .prepare('SELECT legacy_owner FROM groups WHERE owner_token = ?')
        .get(created.group.id) as { legacy_owner: number } | undefined;
      assert.equal(Number(row?.legacy_owner), 0);
    } finally {
      db.close();
    }
  });
});

// ------------------------------------------------------------------- masking

describe('permisos, tokens y enmascarado', () => {
  let app: TestApp;

  before(async () => {
    app = await startApp({ pushService: fakePush() });
  });

  after(async () => {
    await app.close();
  });

  it('POST /api/groups responde con acceso de administrador y su token como id', async () => {
    const created = await createGroup(app);
    assert.equal(created.access, 'owner');
    assert.match(created.group.id, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(created.group.ownerToken, created.group.id);
    assert.match(created.group.editToken ?? '', /^[A-Za-z0-9_-]{22}$/);
    assert.match(created.group.readToken ?? '', /^[A-Za-z0-9_-]{22}$/);
    assert.notEqual(created.group.editToken, created.group.id);
    assert.notEqual(created.group.readToken, created.group.editToken);
  });

  it('cada token ve exactamente sus secretos y su propio id', async () => {
    const created = await createGroup(app);
    const owner = created.group.ownerToken as string;
    const edit = created.group.editToken as string;
    const read = created.group.readToken as string;

    const asOwner = await http(app, 'GET', `/api/groups/${owner}`);
    assert.equal(asOwner.status, 200);
    const ownerGroup = (asOwner.json as GroupSnapshot).group;
    assert.equal(ownerGroup.id, owner);
    assert.equal(ownerGroup.ownerToken, owner);
    assert.equal(ownerGroup.editToken, edit);
    assert.equal(ownerGroup.readToken, read);

    const asEdit = await http(app, 'GET', `/api/groups/${edit}`);
    assert.equal(asEdit.status, 200);
    const editGroup = (asEdit.json as GroupSnapshot).group;
    assert.equal((asEdit.json as GroupSnapshot).access, 'edit');
    assert.equal(editGroup.id, edit);
    assert.equal(editGroup.editToken, edit);
    assert.equal(editGroup.readToken, read);
    assert.equal('ownerToken' in editGroup, false);
    assertNoToken(asEdit.text, [owner]);

    const asRead = await http(app, 'GET', `/api/groups/${read}`);
    assert.equal(asRead.status, 200);
    const readGroup = (asRead.json as GroupSnapshot).group;
    assert.equal((asRead.json as GroupSnapshot).access, 'read');
    assert.equal(readGroup.id, read);
    assert.equal('ownerToken' in readGroup, false);
    assert.equal('editToken' in readGroup, false);
    assert.equal('readToken' in readGroup, false);
    assertNoToken(asRead.text, [owner, edit]);
  });

  it('movimientos, actividad y adjuntos repiten el token usado como groupId', async () => {
    const created = await createGroup(app);
    const owner = created.group.ownerToken as string;
    const edit = created.group.editToken as string;
    const read = created.group.readToken as string;
    const ana = created.group.members[0] as Member;

    const posted = await http(
      app,
      'POST',
      `/api/groups/${edit}/transactions`,
      expense(ana.id, 3000, '2026-03-01'),
    );
    assert.equal(posted.status, 201, posted.text);
    assert.equal((posted.json as Transaction).groupId, edit);
    assertNoToken(posted.text, [owner]);

    const uploaded = await httpRaw(app, 'POST', `/api/groups/${edit}/attachments`, 'image/png', PNG_BYTES);
    assert.equal(uploaded.status, 201, uploaded.text);
    assert.equal((uploaded.json as Attachment).groupId, edit);
    assertNoToken(uploaded.text, [owner]);

    const ownerSnapshot = await snapshotOf(app, owner);
    assert.equal(ownerSnapshot.transactions[0]?.groupId, owner);
    assertNoToken(JSON.stringify(ownerSnapshot.transactions), [edit, read]);

    const editSnapshot = await snapshotOf(app, edit);
    assert.equal(editSnapshot.transactions[0]?.groupId, edit);

    const readSnapshot = await snapshotOf(app, read);
    assert.equal(readSnapshot.transactions[0]?.groupId, read);
    assertNoToken(JSON.stringify(readSnapshot), [owner, edit]);

    const readActivity = await http(app, 'GET', `/api/groups/${read}/activity?limit=50`);
    assert.equal(readActivity.status, 200);
    const items = (readActivity.json as ActivityPage).items;
    assert.ok(items.length >= 2);
    assert.ok(items.every((item) => item.groupId === read));
    assertNoToken(readActivity.text, [owner, edit]);

    const editActivity = await http(app, 'GET', `/api/groups/${edit}/activity?limit=50`);
    assert.ok((editActivity.json as ActivityPage).items.every((item) => item.groupId === edit));
    assertNoToken(editActivity.text, [owner]);

    // Exports keep the token out of the payload too.
    const csv = await http(app, 'GET', `/api/groups/${read}/export.csv`);
    assert.equal(csv.status, 200);
    assertNoToken(csv.text, [owner, edit, read]);
    const xlsx = await http(app, 'GET', `/api/groups/${read}/export.xlsx`);
    assert.equal(xlsx.status, 200);
    for (const token of [owner, edit, read]) {
      assert.equal(xlsx.bytes.includes(Buffer.from(token)), false, 'el .xlsx filtra un token');
    }

    // SSE only carries the version number.
    const events = await fetch(`${app.base}/api/groups/${read}/events`);
    assert.equal(events.status, 200);
    const reader = events.body?.getReader();
    assert.ok(reader);
    const first = await reader.read();
    assert.ok(first.value);
    const chunk = Buffer.from(first.value).toString('utf8');
    assertNoToken(chunk, [owner, edit, read]);
    await reader.cancel().catch(() => undefined);
  });
});

// ------------------------------------------------------- matriz de permisos

interface OwnerOp {
  name: string;
  /** Runs the operation with a token; `owner` is true when the request succeeds. */
  run(app: TestApp, token: string): Promise<HttpResponse>;
  expectedStatus: number;
}

const OWNER_OPS: OwnerOp[] = [
  {
    name: 'DELETE /groups/:gid',
    run: (app, token) => http(app, 'DELETE', `/api/groups/${token}`),
    expectedStatus: 204,
  },
  {
    name: 'PATCH simplifyDebts',
    run: (app, token) => http(app, 'PATCH', `/api/groups/${token}`, { simplifyDebts: false }),
    expectedStatus: 200,
  },
  {
    name: 'PATCH reminders',
    run: (app, token) => http(app, 'PATCH', `/api/groups/${token}`, { reminders: false }),
    expectedStatus: 200,
  },
  {
    name: 'PATCH rotateReadToken',
    run: (app, token) => http(app, 'PATCH', `/api/groups/${token}`, { rotateReadToken: true }),
    expectedStatus: 200,
  },
  {
    name: 'PATCH rotateEditToken',
    run: (app, token) => http(app, 'PATCH', `/api/groups/${token}`, { rotateEditToken: true }),
    expectedStatus: 200,
  },
];

describe('matriz de permisos de las operaciones del administrador', () => {
  let app: TestApp;

  before(async () => {
    app = await startApp();
  });

  after(async () => {
    await app.close();
  });

  for (const op of OWNER_OPS) {
    it(`${op.name}: lectura 403, edición 403, administrador ${op.expectedStatus}`, async () => {
      const created = await createGroup(app);
      const owner = created.group.ownerToken as string;
      const edit = created.group.editToken as string;
      const read = created.group.readToken as string;

      const asRead = await op.run(app, read);
      assert.equal(asRead.status, 403, `lectura ${op.name}: ${asRead.text}`);
      assert.equal(errorOf(asRead).error, READ_ONLY);

      const asEdit = await op.run(app, edit);
      assert.equal(asEdit.status, 403, `edición ${op.name}: ${asEdit.text}`);
      assert.equal(errorOf(asEdit).error, OWNER_ONLY);

      const asOwner = await op.run(app, owner);
      assert.equal(asOwner.status, op.expectedStatus, `administrador ${op.name}: ${asOwner.text}`);
    });
  }
});

// ------------------------------------------------------------ archivar/restaurar

describe('reglas de archivado', () => {
  let app: TestApp;

  before(async () => {
    app = await startApp();
  });

  after(async () => {
    await app.close();
  });

  it('la edición no puede archivar un grupo con deudas, el administrador sí', async () => {
    const created = await createGroup(app);
    const owner = created.group.ownerToken as string;
    const edit = created.group.editToken as string;
    const [ana, luis] = created.group.members as [Member, Member];

    const posted = await http(app, 'POST', `/api/groups/${edit}/transactions`, {
      ...expense(ana.id, 3000, '2026-03-01'),
      split: {
        mode: 'equal',
        parts: [
          { memberId: ana.id, value: 1 },
          { memberId: luis.id, value: 1 },
        ],
      },
    });
    assert.equal(posted.status, 201, posted.text);

    const byEdit = await http(app, 'PATCH', `/api/groups/${edit}`, { archived: true });
    assert.equal(byEdit.status, 403, byEdit.text);
    assert.equal(errorOf(byEdit).error, OWNER_ONLY);

    const byOwner = await http(app, 'PATCH', `/api/groups/${owner}`, { archived: true });
    assert.equal(byOwner.status, 200, byOwner.text);
    assert.equal((byOwner.json as Group).archived, true);

    // Archived: the edit link cannot restore, the owner can.
    const restoreByEdit = await http(app, 'PATCH', `/api/groups/${edit}`, { archived: false });
    assert.equal(restoreByEdit.status, 403, restoreByEdit.text);
    assert.equal(errorOf(restoreByEdit).error, OWNER_ONLY);

    const writeWhileArchived = await http(
      app,
      'POST',
      `/api/groups/${edit}/transactions`,
      expense(ana.id, 100, '2026-03-01'),
    );
    assert.equal(writeWhileArchived.status, 409);

    const restoreByOwner = await http(app, 'PATCH', `/api/groups/${owner}`, { archived: false });
    assert.equal(restoreByOwner.status, 200, restoreByOwner.text);
    assert.equal((restoreByOwner.json as Group).archived, false);
  });

  it('la edición puede archivar un grupo sin deudas pero no restaurarlo', async () => {
    const created = await createGroup(app);
    const owner = created.group.ownerToken as string;
    const edit = created.group.editToken as string;

    const archived = await http(app, 'PATCH', `/api/groups/${edit}`, { archived: true });
    assert.equal(archived.status, 200, archived.text);
    assert.equal((archived.json as Group).archived, true);

    const restoreByEdit = await http(app, 'PATCH', `/api/groups/${edit}`, { archived: false });
    assert.equal(restoreByEdit.status, 403);
    assert.equal(errorOf(restoreByEdit).error, OWNER_ONLY);

    const restoreByOwner = await http(app, 'PATCH', `/api/groups/${owner}`, { archived: false });
    assert.equal(restoreByOwner.status, 200, restoreByOwner.text);

    const activity = (await http(app, 'GET', `/api/groups/${edit}/activity?limit=20`))
      .json as ActivityPage;
    assert.ok(activity.items.some((item) => item.kind === 'group.archive'));
    assert.ok(activity.items.some((item) => item.kind === 'group.restore'));
  });

  it('archived:false sobre un grupo abierto no cambia nada', async () => {
    const created = await createGroup(app);
    const edit = created.group.editToken as string;
    const res = await http(app, 'PATCH', `/api/groups/${edit}`, { archived: false });
    assert.equal(res.status, 200, res.text);
    assert.equal((res.json as Group).archived, false);
    assert.equal((res.json as Group).version, created.group.version);
  });
});

// ------------------------------------------------------------ rotar enlaces

describe('rotación de enlaces', () => {
  let app: TestApp;

  before(async () => {
    app = await startApp();
  });

  after(async () => {
    await app.close();
  });

  it('rota el enlace de edición e invalida el anterior', async () => {
    const created = await createGroup(app);
    const owner = created.group.ownerToken as string;
    const oldEdit = created.group.editToken as string;
    const read = created.group.readToken as string;

    const rotated = await http(app, 'PATCH', `/api/groups/${owner}`, { rotateEditToken: true });
    assert.equal(rotated.status, 200, rotated.text);
    const group = rotated.json as Group;
    const newEdit = group.editToken as string;
    assert.match(newEdit, /^[A-Za-z0-9_-]{22}$/);
    assert.notEqual(newEdit, oldEdit);
    assert.equal(group.readToken, read, 'the read link is untouched');
    assert.equal(group.id, owner);

    assert.equal((await http(app, 'GET', `/api/groups/${oldEdit}`)).status, 404);
    const asNew = await snapshotOf(app, newEdit);
    assert.equal(asNew.access, 'edit');
    assert.equal(asNew.group.id, newEdit);
    const asOwner = await snapshotOf(app, owner);
    assert.equal(asOwner.access, 'owner');

    const summary = (await http(app, 'GET', `/api/groups/${owner}/activity?limit=10`))
      .json as ActivityPage;
    assert.ok(summary.items.some((item) => item.summary === 'cambió el enlace de edición'));
  });

  it('rota el enlace de lectura y deja constancia en la actividad', async () => {
    const created = await createGroup(app);
    const owner = created.group.ownerToken as string;
    const oldRead = created.group.readToken as string;

    const rotated = await http(app, 'PATCH', `/api/groups/${owner}`, { rotateReadToken: true });
    assert.equal(rotated.status, 200, rotated.text);
    const newRead = (rotated.json as Group).readToken as string;
    assert.notEqual(newRead, oldRead);
    assert.equal((await http(app, 'GET', `/api/groups/${oldRead}`)).status, 404);
    assert.equal((await snapshotOf(app, newRead)).access, 'read');

    const activity = (await http(app, 'GET', `/api/groups/${owner}/activity?limit=10`))
      .json as ActivityPage;
    assert.ok(activity.items.some((item) => item.summary === 'cambió el enlace de solo lectura'));
  });
});

// ------------------------------------------------------------------- colour

describe('color del grupo', () => {
  let app: TestApp;

  before(async () => {
    app = await startApp();
  });

  after(async () => {
    await app.close();
  });

  it('acepta #rrggbb al crear y al editar, normalizado a minúsculas', async () => {
    const created = await createGroup(app, { color: '#AABBCC' });
    assert.equal(created.group.color, '#aabbcc');
    assert.equal((await snapshotOf(app, created.group.ownerToken as string)).group.color, '#aabbcc');

    const owner = created.group.ownerToken as string;
    const patched = await http(app, 'PATCH', `/api/groups/${owner}`, { color: '#00FF88' });
    assert.equal(patched.status, 200, patched.text);
    assert.equal((patched.json as Group).color, '#00ff88');

    const edit = created.group.editToken as string;
    const byEdit = await http(app, 'PATCH', `/api/groups/${edit}`, { color: '#123abc' });
    assert.equal(byEdit.status, 200, byEdit.text);
    assert.equal((byEdit.json as Group).color, '#123abc');
  });

  it('rechaza colores que no son #rrggbb', async () => {
    const created = await createGroup(app);
    const edit = created.group.editToken as string;
    for (const color of ['#fff', 'red', '#12345g', '#1234567', '123456', 123, null]) {
      const res = await http(app, 'PATCH', `/api/groups/${edit}`, { color });
      assert.equal(res.status, 400, `color ${JSON.stringify(color)}: ${res.text}`);
      assert.ok((errorOf(res).details ?? []).length > 0);
    }
    for (const color of ['#fff', 'azul', '#1234567']) {
      const res = await http(app, 'POST', '/api/groups', {
        name: 'Color malo',
        currency: 'EUR',
        members: ['Ana'],
        color,
      });
      assert.equal(res.status, 400, `color al crear ${color}: ${res.text}`);
    }
  });
});

// ------------------------------------------------------------- tipos históricos

describe('tipos de cambio históricos', () => {
  let app: TestApp;
  let rates: ReturnType<typeof fakeRates>;

  before(async () => {
    rates = fakeRates();
    app = await startApp({
      ratesService: rates,
      now: () => new Date('2026-03-01T12:00:00.000Z'),
    });
  });

  after(async () => {
    await app.close();
  });

  it('pide la fecha al servicio y devuelve su tabla', async () => {
    const res = await http(app, 'GET', '/api/rates?base=EUR&date=2026-02-28');
    assert.equal(res.status, 200, res.text);
    const table = res.json as { base: string; date: string; rates: Record<string, number> };
    assert.equal(table.base, 'EUR');
    assert.equal(table.date, '2026-02-28');
    assert.equal(table.rates.USD, 1.08);
    assert.deepEqual(rates.calls.at(-1), ['EUR', '2026-02-28']);

    const live = await http(app, 'GET', '/api/rates?base=EUR');
    assert.equal(live.status, 200);
    assert.deepEqual(rates.calls.at(-1), ['EUR', undefined]);
  });

  it('rechaza fechas imposibles o futuras sin llamar al proveedor', async () => {
    const before = rates.calls.length;
    for (const date of ['2026-02-30', '2026-13-01', 'ayer', '2026-3-01', '2026-03-02']) {
      const res = await http(app, 'GET', `/api/rates?date=${date}`);
      assert.equal(res.status, 400, `fecha ${date}: ${res.text}`);
    }
    assert.equal(rates.calls.length, before, 'no se llamó al proveedor');
    // Today itself is allowed.
    const today = await http(app, 'GET', '/api/rates?date=2026-03-01');
    assert.equal(today.status, 200, today.text);
  });

  it('responde 502 si el proveedor falla', async () => {
    const failed = await http(app, 'GET', '/api/rates?base=GBP&date=2026-02-28');
    assert.equal(failed.status, 502);
  });
});

// ------------------------------------------------------------- idempotencia

describe('Idempotency-Key en la creación de movimientos', () => {
  let app: TestApp;
  let push: ReturnType<typeof fakePush>;

  before(async () => {
    push = fakePush();
    app = await startApp({ pushService: push });
  });

  after(async () => {
    await app.close();
  });

  it('repetir la clave devuelve el mismo movimiento, sin actividad ni push nuevos', async () => {
    const created = await createGroup(app);
    const owner = created.group.ownerToken as string;
    const ana = created.group.members[0] as Member;
    const body = expense(ana.id, 2500, '2026-03-01', { title: 'Pizza' });
    const headers = { 'idempotency-key': 'menu-2026-03-01' };

    const first = await http(app, 'POST', `/api/groups/${owner}/transactions`, body, headers);
    assert.equal(first.status, 201, first.text);
    const transaction = first.json as Transaction;
    assert.equal(first.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(transaction.groupId, owner);

    push.batches.length = 0;
    const second = await http(app, 'POST', `/api/groups/${owner}/transactions`, body, headers);
    assert.equal(second.status, 201, second.text);
    assert.equal((second.json as Transaction).id, transaction.id);
    assert.equal(push.batches.length, 0, 'un reintento no notifica otra vez');

    const snapshot = await snapshotOf(app, owner);
    assert.equal(snapshot.transactions.length, 1);
    const activity = (await http(app, 'GET', `/api/groups/${owner}/activity?limit=50`))
      .json as ActivityPage;
    assert.equal(activity.items.filter((item) => item.kind === 'tx.create').length, 1);

    // Another key creates a new transaction, and so does the same key in another group.
    const anotherKey = await http(app, 'POST', `/api/groups/${owner}/transactions`, body, {
      'idempotency-key': 'otra-clave',
    });
    assert.equal(anotherKey.status, 201);
    assert.notEqual((anotherKey.json as Transaction).id, transaction.id);

    const other = await createGroup(app, { name: 'Otro grupo' });
    const otherTx = await http(
      app,
      'POST',
      `/api/groups/${other.group.ownerToken}/transactions`,
      expense((other.group.members[0] as Member).id, 900, '2026-03-01'),
      headers,
    );
    assert.equal(otherTx.status, 201, otherTx.text);
    assert.notEqual((otherTx.json as Transaction).id, transaction.id);
  });

  it('caduca a los siete días y poda las claves viejas', async () => {
    const created = await createGroup(app);
    const owner = created.group.ownerToken as string;
    const ana = created.group.members[0] as Member;
    const body = expense(ana.id, 1200, '2026-03-01');
    const headers = { 'idempotency-key': 'semanal' };

    const first = await http(app, 'POST', `/api/groups/${owner}/transactions`, body, headers);
    assert.equal(first.status, 201, first.text);

    // Still fresh: the same key returns the same transaction.
    const within = await http(app, 'POST', `/api/groups/${owner}/transactions`, body, headers);
    assert.equal((within.json as Transaction).id, (first.json as Transaction).id);

    // Age the stored key beyond the seven-day window, as if the request happened long ago.
    const nineDaysAgo = new Date(Date.now() - 9 * 24 * 60 * 60 * 1000).toISOString();
    const db = openDatabase(app.dataDir);
    try {
      const row = db.prepare('SELECT id FROM groups WHERE owner_token = ?').get(owner) as
        | { id: string }
        | undefined;
      db.prepare("UPDATE idempotency SET created_at = ? WHERE key = 'semanal'").run(nineDaysAgo);
      const before = db
        .prepare('SELECT COUNT(*) AS count FROM idempotency WHERE group_id = ?')
        .get(row?.id ?? '') as { count: number };
      assert.equal(Number(before.count), 1);
    } finally {
      db.close();
    }

    const expired = await http(app, 'POST', `/api/groups/${owner}/transactions`, body, headers);
    assert.equal(expired.status, 201);
    assert.notEqual((expired.json as Transaction).id, (first.json as Transaction).id);

    const reopened = openDatabase(app.dataDir);
    try {
      const row = reopened
        .prepare('SELECT id FROM groups WHERE owner_token = ?')
        .get(owner) as { id: string } | undefined;
      const rows = reopened
        .prepare('SELECT key, transaction_id FROM idempotency WHERE group_id = ?')
        .all(row?.id ?? '') as unknown as { key: string; transaction_id: string }[];
      assert.equal(rows.length, 1, 'la clave vieja se podó');
      assert.equal(rows[0]?.key, 'semanal');
      assert.equal(rows[0]?.transaction_id, (expired.json as Transaction).id);
    } finally {
      reopened.close();
    }
  });

  it('rechaza claves que no encajan en [A-Za-z0-9_-]{1,100}', async () => {
    const created = await createGroup(app);
    const owner = created.group.ownerToken as string;
    const ana = created.group.members[0] as Member;
    const body = expense(ana.id, 100, '2026-03-01');
    for (const key of ['a b', 'clave!', 'x'.repeat(101), 'acentué']) {
      const res = await http(app, 'POST', `/api/groups/${owner}/transactions`, body, {
        'idempotency-key': key,
      });
      assert.equal(res.status, 400, `clave ${key}: ${res.text}`);
    }
    const longest = await http(app, 'POST', `/api/groups/${owner}/transactions`, body, {
      'idempotency-key': 'A'.repeat(100),
    });
    assert.equal(longest.status, 201, longest.text);
  });
});
