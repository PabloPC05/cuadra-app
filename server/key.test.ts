// Server key tests ("llave del servidor"): AppOptions.serverToken, GET /api/groups and the
// internal group id as :gid. Real server on a random port with a temporary data directory.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import type { ActivityPage, ApiError, GroupSnapshot, ServerGroupSummary } from '../shared/api.ts';
import type { Group, Ticket, Transaction } from '../shared/types.ts';
import { createApp } from './app.ts';

/** Well over the 24 characters CUADRA_TOKEN requires. */
const SERVER_KEY = 'llave-de-prueba-del-servidor-0123456789';
const WRONG_KEY = 'llave-que-no-es-la-del-servidor-9876543210';

interface TestApp {
  base: string;
  dataDir: string;
  close(): Promise<void>;
}

async function startApp(options: { serverToken?: string } = {}): Promise<TestApp> {
  const dataDir = mkdtempSync(join(tmpdir(), 'cuadra-key-'));
  const server = createApp({ dataDir, serverToken: options.serverToken, pushService: null });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('El servidor de prueba no tiene puerto');
  }
  return {
    base: `http://127.0.0.1:${address.port}`,
    dataDir,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

interface HttpResponse {
  status: number;
  headers: Headers;
  text: string;
  json: unknown;
}

interface RequestOptions {
  body?: unknown;
  /** Sent as `Authorization: Bearer <key>`. */
  key?: string;
  /** Sent as `X-Cuadra-Author`. */
  author?: string;
  /** Raw Authorization value instead of `Bearer <key>` (for scheme tests). */
  authorization?: string;
}

async function http(
  app: TestApp,
  method: string,
  path: string,
  options: RequestOptions = {},
): Promise<HttpResponse> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.key !== undefined) headers.authorization = `Bearer ${options.key}`;
  if (options.authorization !== undefined) headers.authorization = options.authorization;
  if (options.author !== undefined) headers['x-cuadra-author'] = options.author;
  const init: RequestInit = { method, headers };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  const res = await fetch(app.base + path, init);
  const text = await res.text();
  let json: unknown;
  try {
    json = text === '' ? undefined : (JSON.parse(text) as unknown);
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, text, json };
}

async function createGroup(
  app: TestApp,
  name = 'Viaje a Cádiz',
  overrides: Record<string, unknown> = {},
): Promise<GroupSnapshot> {
  const res = await http(app, 'POST', '/api/groups', {
    body: {
      name,
      emoji: '🏖️',
      currency: 'EUR',
      members: ['Ana', 'Luis'],
      ...overrides,
    },
  });
  assert.equal(res.status, 201, `crear grupo: ${res.text}`);
  return res.json as GroupSnapshot;
}

function errorOf(response: HttpResponse): ApiError {
  assert.ok(response.json, `se esperaba un cuerpo JSON, llegó: ${response.text}`);
  return response.json as ApiError;
}

function memberNamed(group: Group, name: string): string {
  const member = group.members.find((candidate) => candidate.name === name);
  assert.ok(member, `el grupo debe tener a ${name}`);
  return member.id;
}

function expense(group: Group, paidBy: string, amount = 3000): Record<string, unknown> {
  return {
    kind: 'expense',
    title: 'Cena',
    category: 'food',
    amount,
    currency: 'EUR',
    rate: 1,
    date: '2026-03-01',
    payers: [{ memberId: paidBy, amount }],
    split: {
      mode: 'equal',
      parts: group.members.map((member) => ({ memberId: member.id, value: 1 })),
    },
    note: '',
  };
}

/** The internal group id is never in a response: read it from the database, like ops would. */
function internalIdOf(app: TestApp, ownerToken: string): string {
  const db = new DatabaseSync(join(app.dataDir, 'cuadra.db'), { readOnly: true });
  try {
    const row = db.prepare('SELECT id FROM groups WHERE owner_token = ?').get(ownerToken) as
      | { id: string }
      | undefined;
    assert.ok(row, 'el grupo debe existir en la base de datos');
    return row.id;
  } finally {
    db.close();
  }
}

/** Distinct `updated_at` timestamps: the list is ordered by them. */
function pause(ms = 6): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('llave del servidor: apagada por defecto', () => {
  let app: TestApp;

  before(async () => {
    app = await startApp();
  });

  after(async () => {
    await app.close();
  });

  it('GET /api/groups responde 401 sin llave configurada', async () => {
    const res = await http(app, 'GET', '/api/groups');
    assert.equal(res.status, 401);
    assert.equal(errorOf(res).error, 'Hace falta la llave del servidor');

    // A Bearer header changes nothing when the server has no key.
    const withHeader = await http(app, 'GET', '/api/groups', { key: SERVER_KEY });
    assert.equal(withHeader.status, 401);
  });

  it('el id interno no se acepta como :gid sin llave', async () => {
    const created = await createGroup(app);
    const internalId = internalIdOf(app, created.group.id);
    assert.notEqual(internalId, created.group.id);

    const snapshot = await http(app, 'GET', `/api/groups/${internalId}`);
    assert.equal(snapshot.status, 404);
    assert.equal(errorOf(snapshot).error, 'Grupo no encontrado');

    const write = await http(app, 'POST', `/api/groups/${internalId}/transactions`, {
      body: expense(created.group, created.group.members[0]?.id ?? ''),
    });
    assert.equal(write.status, 404);

    // The owner token keeps working, of course.
    const byToken = await http(app, 'GET', `/api/groups/${created.group.id}`);
    assert.equal(byToken.status, 200);
  });
});

describe('llave del servidor: acceso total', () => {
  let app: TestApp;

  before(async () => {
    app = await startApp({ serverToken: SERVER_KEY });
  });

  after(async () => {
    await app.close();
  });

  it('lista los grupos con sus recuentos, del más reciente al más antiguo', async () => {
    const alpha = await createGroup(app, 'Alpha');
    await pause();
    const beta = await createGroup(app, 'Beta');
    await pause();
    const gamma = await createGroup(app, 'Gamma');
    await pause();

    // A movement in Alpha and a ticket in Beta make them the most recently updated.
    const ana = memberNamed(alpha.group, 'Ana');
    const paid = await http(app, 'POST', `/api/groups/${alpha.group.id}/transactions`, {
      body: expense(alpha.group, ana),
    });
    assert.equal(paid.status, 201, paid.text);
    await pause();
    const ticket = await http(app, 'POST', `/api/groups/${beta.group.id}/tickets`, {
      body: { amount: 1250, date: '2026-03-02', merchant: 'Mercadona' },
    });
    assert.equal(ticket.status, 201, ticket.text);

    const res = await http(app, 'GET', '/api/groups', { key: SERVER_KEY });
    assert.equal(res.status, 200, res.text);
    const list = res.json as ServerGroupSummary[];
    assert.equal(list.length, 3);
    assert.deepEqual(
      list.map((summary) => summary.name),
      ['Beta', 'Alpha', 'Gamma'],
    );

    const byName = new Map(list.map((summary) => [summary.name, summary]));
    const betaSummary = byName.get('Beta') as ServerGroupSummary;
    const alphaSummary = byName.get('Alpha') as ServerGroupSummary;
    const gammaSummary = byName.get('Gamma') as ServerGroupSummary;

    assert.equal(betaSummary.id, internalIdOf(app, beta.group.id));
    assert.equal(betaSummary.members, 2);
    assert.equal(betaSummary.pendingTickets, 1);
    assert.equal(betaSummary.transactions, 0);
    assert.equal(betaSummary.currency, 'EUR');
    assert.equal(betaSummary.emoji, '🏖️');
    assert.equal(betaSummary.archived, false);
    assert.equal(typeof betaSummary.version, 'number');
    assert.equal(typeof betaSummary.updatedAt, 'string');

    assert.equal(alphaSummary.transactions, 1);
    assert.equal(alphaSummary.pendingTickets, 0);
    assert.equal(gammaSummary.transactions, 0);
    assert.equal(gammaSummary.members, 2);

    // No tokens in the list: it carries internal ids only.
    assert.equal(alphaSummary.id, internalIdOf(app, alpha.group.id));
    assert.equal(gammaSummary.id, internalIdOf(app, gamma.group.id));
    assert.ok(!res.text.includes(alpha.group.id), 'la lista no debe llevar tokens de grupo');
    assert.ok(!res.text.includes(SERVER_KEY), 'la lista no debe llevar la llave');
  });

  it('el snapshot por id interno trae access owner y los tres tokens', async () => {
    const created = await createGroup(app, 'Tokens');
    const internalId = internalIdOf(app, created.group.id);

    const res = await http(app, 'GET', `/api/groups/${internalId}`, { key: SERVER_KEY });
    assert.equal(res.status, 200, res.text);
    const snapshot = res.json as GroupSnapshot;
    assert.equal(snapshot.access, 'owner');
    assert.equal(snapshot.group.id, internalId);
    assert.equal(snapshot.group.ownerToken, created.group.id);
    assert.equal(snapshot.group.editToken, created.group.editToken);
    assert.equal(snapshot.group.readToken, created.group.readToken);

    // With a token in the URL the responses keep echoing that token, not the internal id.
    const byToken = await http(app, 'GET', `/api/groups/${created.group.id}`, { key: SERVER_KEY });
    assert.equal(byToken.status, 200, byToken.text);
    const tokenSnapshot = byToken.json as GroupSnapshot;
    assert.equal(tokenSnapshot.access, 'owner');
    assert.equal(tokenSnapshot.group.id, created.group.id);
    assert.equal(tokenSnapshot.group.ownerToken, created.group.id);
  });

  it('movimientos y actividad por id interno usan el :gid de la petición', async () => {
    const created = await createGroup(app, 'Movimientos');
    const internalId = internalIdOf(app, created.group.id);
    const ana = memberNamed(created.group, 'Ana');

    const write = await http(app, 'POST', `/api/groups/${internalId}/transactions`, {
      key: SERVER_KEY,
      body: expense(created.group, ana),
    });
    assert.equal(write.status, 201, write.text);
    const transaction = write.json as Transaction;
    assert.equal(transaction.groupId, internalId);

    const snapshot = await http(app, 'GET', `/api/groups/${internalId}`, { key: SERVER_KEY });
    const read = snapshot.json as GroupSnapshot;
    assert.equal(read.transactions.length, 1);
    assert.equal(read.transactions[0]?.groupId, internalId);
    assert.equal(read.transactions[0]?.id, transaction.id);

    const activity = await http(app, 'GET', `/api/groups/${internalId}/activity`, {
      key: SERVER_KEY,
    });
    const page = activity.json as ActivityPage;
    assert.equal(page.items.length, 2);
    assert.equal(page.items[0]?.groupId, internalId);
    assert.ok(page.items.every((item) => item.groupId === internalId));
  });

  it('tickets por id interno', async () => {
    const created = await createGroup(app, 'Tickets');
    const internalId = internalIdOf(app, created.group.id);

    const write = await http(app, 'POST', `/api/groups/${internalId}/tickets`, {
      key: SERVER_KEY,
      body: { amount: 990, date: '2026-03-03', merchant: 'Frutería' },
    });
    assert.equal(write.status, 201, write.text);
    const ticket = write.json as Ticket;
    assert.equal(ticket.groupId, internalId);
    assert.equal(ticket.status, 'pending');

    const list = await http(app, 'GET', `/api/groups/${internalId}/tickets`, { key: SERVER_KEY });
    assert.equal(list.status, 200, list.text);
    const tickets = list.json as Ticket[];
    assert.equal(tickets.length, 1);
    assert.equal(tickets[0]?.groupId, internalId);
  });

  it('las operaciones de administrador funcionan con la llave', async () => {
    const created = await createGroup(app, 'Administración');
    const internalId = internalIdOf(app, created.group.id);

    const simplify = await http(app, 'PATCH', `/api/groups/${internalId}`, {
      key: SERVER_KEY,
      body: { simplifyDebts: false, reminders: false },
    });
    assert.equal(simplify.status, 200, simplify.text);
    const group = simplify.json as Group;
    assert.equal(group.simplifyDebts, false);
    assert.equal(group.reminders, false);
    assert.equal(group.id, internalId);

    const rotate = await http(app, 'PATCH', `/api/groups/${internalId}`, {
      key: SERVER_KEY,
      body: { rotateReadToken: true },
    });
    assert.equal(rotate.status, 200, rotate.text);
    const rotated = rotate.json as Group;
    assert.notEqual(rotated.readToken, created.group.readToken);

    // The read token that was rotated away no longer opens the group; the key still does.
    const oldLink = await http(app, 'GET', `/api/groups/${created.group.readToken as string}`);
    assert.equal(oldLink.status, 404);

    const removed = await http(app, 'DELETE', `/api/groups/${internalId}`, { key: SERVER_KEY });
    assert.equal(removed.status, 204);
    assert.equal((await http(app, 'GET', `/api/groups/${internalId}`, { key: SERVER_KEY })).status, 404);
  });

  it('archivar con deudas y restaurar se permite con la llave', async () => {
    const created = await createGroup(app, 'Archivable');
    const internalId = internalIdOf(app, created.group.id);
    const ana = memberNamed(created.group, 'Ana');
    const write = await http(app, 'POST', `/api/groups/${internalId}/transactions`, {
      key: SERVER_KEY,
      body: expense(created.group, ana),
    });
    assert.equal(write.status, 201, write.text);

    const archived = await http(app, 'PATCH', `/api/groups/${internalId}`, {
      key: SERVER_KEY,
      body: { archived: true },
    });
    assert.equal(archived.status, 200, archived.text);
    assert.equal((archived.json as Group).archived, true);

    // Archived: every write but a restore is rejected, the same as with the owner token.
    const blocked = await http(app, 'POST', `/api/groups/${internalId}/transactions`, {
      key: SERVER_KEY,
      body: expense(created.group, ana),
    });
    assert.equal(blocked.status, 409);

    const restored = await http(app, 'PATCH', `/api/groups/${internalId}`, {
      key: SERVER_KEY,
      body: { archived: false },
    });
    assert.equal(restored.status, 200, restored.text);
    assert.equal((restored.json as Group).archived, false);
  });

  it('sin llave el id interno sigue dando 404 aunque el grupo exista', async () => {
    const created = await createGroup(app, 'Solo con llave');
    const internalId = internalIdOf(app, created.group.id);

    const anonymous = await http(app, 'GET', `/api/groups/${internalId}`);
    assert.equal(anonymous.status, 404);
    assert.equal(errorOf(anonymous).error, 'Grupo no encontrado');

    const wrongKey = await http(app, 'GET', `/api/groups/${internalId}`, { key: WRONG_KEY });
    assert.equal(wrongKey.status, 404);

    const write = await http(app, 'POST', `/api/groups/${internalId}/tickets`, {
      body: { amount: 500, date: '2026-03-04' },
    });
    assert.equal(write.status, 404);
  });

  it('una llave incorrecta no rompe las peticiones con token de grupo', async () => {
    const created = await createGroup(app, 'Tolerante');

    const byToken = await http(app, 'GET', `/api/groups/${created.group.id}`, {
      key: WRONG_KEY,
    });
    assert.equal(byToken.status, 200, byToken.text);
    assert.equal((byToken.json as GroupSnapshot).access, 'owner');

    const write = await http(app, 'POST', `/api/groups/${created.group.id}/transactions`, {
      key: WRONG_KEY,
      body: expense(created.group, memberNamed(created.group, 'Luis')),
    });
    assert.equal(write.status, 201, write.text);

    // POST /api/groups never needs a key either.
    const list = await http(app, 'GET', '/api/groups', { key: WRONG_KEY });
    assert.equal(list.status, 401);
    assert.equal(errorOf(list).error, 'Hace falta la llave del servidor');
  });

  it('X-Cuadra-Author sigue funcionando con la llave', async () => {
    const created = await createGroup(app, 'Autoría');
    const internalId = internalIdOf(app, created.group.id);
    const ana = memberNamed(created.group, 'Ana');

    const written = await http(app, 'POST', `/api/groups/${internalId}/transactions`, {
      key: SERVER_KEY,
      author: ana,
      body: expense(created.group, ana),
    });
    assert.equal(written.status, 201, written.text);
    assert.equal((written.json as Transaction).createdBy, ana);

    const activity = await http(app, 'GET', `/api/groups/${internalId}/activity`, {
      key: SERVER_KEY,
    });
    const page = activity.json as ActivityPage;
    assert.equal(page.items[0]?.authorId, ana);

    // Someone who is not a member of the group is ignored, as with the app.
    const stranger = await http(app, 'POST', `/api/groups/${internalId}/transactions`, {
      key: SERVER_KEY,
      author: 'no-existe',
      body: expense(created.group, ana),
    });
    assert.equal(stranger.status, 201, stranger.text);
    assert.equal((stranger.json as Transaction).createdBy, null);
  });

  it('la llave nunca aparece en una respuesta', async () => {
    const created = await createGroup(app, 'Sin fugas');
    const internalId = internalIdOf(app, created.group.id);
    const responses = [
      await http(app, 'GET', '/api/groups', { key: SERVER_KEY }),
      await http(app, 'GET', `/api/groups/${internalId}`, { key: SERVER_KEY }),
      await http(app, 'GET', `/api/groups/${internalId}/activity`, { key: SERVER_KEY }),
      await http(app, 'GET', '/api/groups', { key: WRONG_KEY }),
      await http(app, 'GET', `/api/groups/${internalId}`),
      await http(app, 'GET', '/api/groups/no-existe', { key: SERVER_KEY }),
      await http(app, 'PATCH', `/api/groups/${internalId}`, {
        key: SERVER_KEY,
        body: { name: '' },
      }),
      await http(app, 'OPTIONS', '/api/groups'),
    ];
    for (const response of responses) {
      assert.ok(
        !response.text.includes(SERVER_KEY),
        `la respuesta no debe llevar la llave: ${response.text}`,
      );
      assert.ok(!JSON.stringify([...response.headers]).includes(SERVER_KEY));
    }
  });

  it('acepta el esquema Bearer en minúsculas y el preflight permite Authorization', async () => {
    const lower = await http(app, 'GET', '/api/groups', {
      authorization: `bearer ${SERVER_KEY}`,
    });
    assert.equal(lower.status, 200, lower.text);

    const preflight = await http(app, 'OPTIONS', '/api/groups');
    assert.equal(preflight.status, 204);
    const allowed = preflight.headers.get('access-control-allow-headers') ?? '';
    assert.ok(allowed.includes('Authorization'), `cabeceras permitidas: ${allowed}`);

    // A bare key without the scheme is not the key.
    const noScheme = await http(app, 'GET', '/api/groups', { authorization: SERVER_KEY });
    assert.equal(noScheme.status, 401);
  });
});

describe('llave del servidor: límite de llaves incorrectas', () => {
  let app: TestApp;

  before(async () => {
    app = await startApp({ serverToken: SERVER_KEY });
  });

  after(async () => {
    await app.close();
  });

  it('permite 30 llaves incorrectas por hora y luego responde 429', async () => {
    for (let index = 0; index < 30; index += 1) {
      const res = await http(app, 'GET', '/api/groups', {
        key: `${WRONG_KEY}-${index}`,
      });
      assert.equal(res.status, 401, `intento ${index}: ${res.text}`);
    }
    const blocked = await http(app, 'GET', '/api/groups', { key: WRONG_KEY });
    assert.equal(blocked.status, 429);
    assert.equal(typeof errorOf(blocked).error, 'string');

    // The right key is compared before the limiter, so it keeps working.
    const right = await http(app, 'GET', '/api/groups', { key: SERVER_KEY });
    assert.equal(right.status, 200, right.text);
  });
});
