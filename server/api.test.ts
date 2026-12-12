// API + static tests: node:test against a real server on a random port and a
// temporary data directory.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { ApiError, GroupSnapshot } from '../shared/api.ts';
import type { Group, Member, Transaction } from '../shared/types.ts';
import { MEMBER_COLORS } from '../shared/types.ts';
import { createApp } from './app.ts';

interface TestApp {
  base: string;
  dataDir: string;
  close(): Promise<void>;
}

async function startApp(options: { staticDir?: string } = {}): Promise<TestApp> {
  const dataDir = mkdtempSync(join(tmpdir(), 'cuadra-api-'));
  const server = createApp({ dataDir, staticDir: options.staticDir });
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

async function http(
  app: TestApp,
  method: string,
  path: string,
  body?: unknown,
): Promise<HttpResponse> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
    init.headers = { 'content-type': 'application/json' };
  }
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

async function snapshotOf(app: TestApp, groupId: string): Promise<GroupSnapshot> {
  const res = await http(app, 'GET', `/api/groups/${groupId}`);
  assert.equal(res.status, 200, `snapshot: ${res.text}`);
  return res.json as GroupSnapshot;
}

function errorOf(response: HttpResponse): ApiError {
  assert.ok(response.json, `se esperaba un cuerpo JSON, llegó: ${response.text}`);
  return response.json as ApiError;
}

describe('API de Cuadra', () => {
  let app: TestApp;

  before(async () => {
    app = await startApp();
  });

  after(async () => {
    await app.close();
  });

  it('GET /api/health devuelve { ok: true }', async () => {
    const res = await http(app, 'GET', '/api/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { ok: true });
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  });

  it('crea un grupo con miembros ordenados y colores de la paleta', async () => {
    const created = await createGroup(app);
    assert.equal(created.group.name, 'Viaje a Cádiz');
    assert.equal(created.group.emoji, '🏖️');
    assert.equal(created.group.currency, 'EUR');
    assert.equal(created.group.id.length, 22);
    assert.match(created.group.id, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(created.group.version, 1);
    // v2.1: whoever creates the group is its owner, and group.id is the owner token.
    assert.equal(created.access, 'owner');
    assert.deepEqual(created.transactions, []);
    assert.equal(created.group.ownerToken, created.group.id);
    assert.equal(created.group.readToken?.length, 22);
    assert.match(created.group.readToken ?? '', /^[A-Za-z0-9_-]{22}$/);
    assert.match(created.group.editToken ?? '', /^[A-Za-z0-9_-]{22}$/);
    assert.notEqual(created.group.editToken, created.group.id);
    assert.notEqual(created.group.editToken, created.group.readToken);
    assert.equal(created.group.simplifyDebts, true);
    assert.equal(created.group.reminders, true);
    assert.equal(created.group.archived, false);
    assert.deepEqual(created.group.fixedRates, {});
    assert.deepEqual(created.group.customCategories, []);
    assert.deepEqual(
      created.group.members.map((member) => member.name),
      ['Ana', 'Luis'],
    );
    assert.deepEqual(
      created.group.members.map((member) => member.color),
      [MEMBER_COLORS[0], MEMBER_COLORS[1]],
    );
    assert.equal(created.group.members[0]?.id.length, 12);
    assert.ok(created.group.members.every((member) => member.archived === false));
    assert.ok(created.group.members.every((member) => member.weight === 1));
    assert.ok(created.group.members.every((member) => member.paymentInfo === ''));
    assert.ok(created.group.members.every((member) => member.photo === null));
  });

  it('rechaza grupos no válidos con 400 y detalles en español', async () => {
    const noMembers = await http(app, 'POST', '/api/groups', {
      name: 'Solo',
      currency: 'EUR',
      members: [],
    });
    assert.equal(noMembers.status, 400);
    assert.ok(Array.isArray(errorOf(noMembers).details));

    const tooMany = await http(app, 'POST', '/api/groups', {
      name: 'Multitud',
      currency: 'EUR',
      members: Array.from({ length: 51 }, (_, index) => `Miembro ${index}`),
    });
    assert.equal(tooMany.status, 400);

    const badCurrency = await http(app, 'POST', '/api/groups', {
      name: 'Mal',
      currency: 'eur',
      members: ['Ana'],
    });
    assert.equal(badCurrency.status, 400);
    assert.ok((errorOf(badCurrency).details ?? []).length > 0);

    const longName = await http(app, 'POST', '/api/groups', {
      name: 'x'.repeat(61),
      currency: 'EUR',
      members: ['Ana'],
    });
    assert.equal(longName.status, 400);

    const emptyName = await http(app, 'POST', '/api/groups', {
      name: '   ',
      currency: 'EUR',
      members: ['Ana'],
    });
    assert.equal(emptyName.status, 400);

    const longEmoji = await http(app, 'POST', '/api/groups', {
      name: 'Emoji',
      emoji: 'x'.repeat(17),
      currency: 'EUR',
      members: ['Ana'],
    });
    assert.equal(longEmoji.status, 400);
  });

  it('aplica el emoji por defecto cuando no se envía', async () => {
    const res = await http(app, 'POST', '/api/groups', {
      name: 'Piso',
      currency: 'EUR',
      members: ['Ana'],
    });
    assert.equal(res.status, 201);
    assert.equal((res.json as GroupSnapshot).group.emoji, '💰');
  });

  it('GET de un grupo desconocido devuelve 404 JSON', async () => {
    const res = await http(app, 'GET', '/api/groups/no-existe-este-id');
    assert.equal(res.status, 404);
    assert.equal(typeof errorOf(res).error, 'string');
    assert.match(res.headers.get('content-type') ?? '', /application\/json/);
  });

  it('PATCH del grupo cambia nombre y emoji y sube la versión', async () => {
    const created = await createGroup(app);
    const before = created.group;
    const res = await http(app, 'PATCH', `/api/groups/${before.id}`, {
      name: 'Viaje a Cádiz 2027',
      emoji: '🚗',
      bogusField: 'ignorado',
    });
    assert.equal(res.status, 200);
    const updated = res.json as Group;
    assert.equal(updated.name, 'Viaje a Cádiz 2027');
    assert.equal(updated.emoji, '🚗');
    assert.equal(updated.version, before.version + 1);
    assert.ok(updated.updatedAt >= before.updatedAt);

    const again = await http(app, 'PATCH', `/api/groups/${before.id}`, { name: 'Otro' });
    assert.equal(again.status, 200);
    assert.equal((again.json as Group).version, before.version + 2);

    const invalid = await http(app, 'PATCH', `/api/groups/${before.id}`, { name: '' });
    assert.equal(invalid.status, 400);
  });

  it('añade, renombra y archiva miembros', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;

    const added = await http(app, 'POST', `/api/groups/${groupId}/members`, { name: '  Marta  ' });
    assert.equal(added.status, 201);
    const member = added.json as Member;
    assert.equal(member.name, 'Marta');
    assert.equal(member.archived, false);
    assert.equal(member.weight, 1);
    assert.equal(member.paymentInfo, '');
    assert.equal(member.photo, null);
    assert.equal(member.color, MEMBER_COLORS[2]);
    assert.equal(member.id.length, 12);

    const named = await http(app, 'POST', `/api/groups/${groupId}/members`, { name: 'Nuria' });
    assert.equal(named.status, 201);
    assert.equal((named.json as Member).color, MEMBER_COLORS[3]);

    let snapshot = await snapshotOf(app, groupId);
    assert.deepEqual(
      snapshot.group.members.map((m) => m.name),
      ['Ana', 'Luis', 'Marta', 'Nuria'],
    );
    assert.equal(snapshot.group.version, created.group.version + 2);

    const renamed = await http(app, 'PATCH', `/api/groups/${groupId}/members/${member.id}`, {
      name: 'Marta G.',
    });
    assert.equal(renamed.status, 200);
    assert.equal((renamed.json as Member).name, 'Marta G.');

    const archived = await http(app, 'PATCH', `/api/groups/${groupId}/members/${member.id}`, {
      archived: true,
    });
    assert.equal(archived.status, 200);
    assert.equal((archived.json as Member).archived, true);

    snapshot = await snapshotOf(app, groupId);
    assert.equal(snapshot.group.members.length, 4);
    assert.equal(snapshot.group.members[2]?.archived, true);

    const missing = await http(app, 'PATCH', `/api/groups/${groupId}/members/nope`, {
      name: 'X',
    });
    assert.equal(missing.status, 404);

    const missingGroup = await http(app, 'POST', '/api/groups/nope/members', { name: 'X' });
    assert.equal(missingGroup.status, 404);
  });

  it('elimina un miembro que no aparece en movimientos', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const added = await http(app, 'POST', `/api/groups/${groupId}/members`, { name: 'Temporal' });
    const member = added.json as Member;

    const removed = await http(app, 'DELETE', `/api/groups/${groupId}/members/${member.id}`);
    assert.equal(removed.status, 204);

    const snapshot = await snapshotOf(app, groupId);
    assert.deepEqual(
      snapshot.group.members.map((m) => m.name),
      ['Ana', 'Luis'],
    );

    const again = await http(app, 'DELETE', `/api/groups/${groupId}/members/${member.id}`);
    assert.equal(again.status, 404);
  });

  it('crea, actualiza y elimina movimientos', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const [ana, luis] = created.group.members;

    const body = {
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
      note: 'Con postre',
      somethingElse: 'se descarta',
    };

    const createdTx = await http(app, 'POST', `/api/groups/${groupId}/transactions`, body);
    assert.equal(createdTx.status, 201, createdTx.text);
    const tx = createdTx.json as Transaction;
    assert.equal(tx.kind, 'expense');
    assert.equal(tx.title, 'Cena');
    assert.equal(tx.amount, 3000);
    assert.equal(tx.currency, 'EUR');
    assert.equal(tx.groupId, groupId);
    assert.equal(tx.id.length, 12);
    assert.equal(tx.payers.length, 1);
    assert.equal(tx.split.parts.length, 2);
    assert.deepEqual(tx.receipts, []);
    assert.equal(tx.recurrence, null);
    assert.equal(tx.recurringFrom, null);
    assert.equal(tx.itemization, null);
    assert.equal(tx.createdBy, null);
    assert.equal(tx.updatedBy, null);
    assert.equal('somethingElse' in tx, false);
    assert.ok(tx.createdAt.length > 0);

    let snapshot = await snapshotOf(app, groupId);
    assert.equal(snapshot.group.version, created.group.version + 1);
    assert.equal(snapshot.transactions.length, 1);
    assert.equal(snapshot.transactions[0]?.id, tx.id);
    assert.equal(snapshot.transactions[0]?.split.mode, 'equal');

    const updated = await http(app, 'PUT', `/api/groups/${groupId}/transactions/${tx.id}`, {
      ...body,
      title: 'Cena larga',
      amount: 4000,
      payers: [{ memberId: ana?.id, amount: 4000 }],
    });
    assert.equal(updated.status, 200, updated.text);
    const updatedTx = updated.json as Transaction;
    assert.equal(updatedTx.id, tx.id);
    assert.equal(updatedTx.title, 'Cena larga');
    assert.equal(updatedTx.amount, 4000);
    assert.equal(updatedTx.createdAt, tx.createdAt);
    assert.ok(updatedTx.updatedAt >= tx.updatedAt);

    snapshot = await snapshotOf(app, groupId);
    assert.equal(snapshot.group.version, created.group.version + 2);
    assert.equal(snapshot.transactions[0]?.title, 'Cena larga');

    const removed = await http(
      app,
      'DELETE',
      `/api/groups/${groupId}/transactions/${tx.id}`,
    );
    assert.equal(removed.status, 204);
    snapshot = await snapshotOf(app, groupId);
    assert.deepEqual(snapshot.transactions, []);
    assert.equal(snapshot.group.version, created.group.version + 3);

    const missing = await http(
      app,
      'DELETE',
      `/api/groups/${groupId}/transactions/${tx.id}`,
    );
    assert.equal(missing.status, 404);

    const putMissing = await http(app, 'PUT', `/api/groups/${groupId}/transactions/nope`, body);
    assert.equal(putMissing.status, 404);
  });

  it('ordena el snapshot por fecha descendente y, a igualdad, por creación', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0];
    const base = {
      kind: 'expense',
      category: 'other',
      amount: 1000,
      currency: 'EUR',
      rate: 1,
      payers: [{ memberId: ana?.id, amount: 1000 }],
      split: { mode: 'equal', parts: [{ memberId: ana?.id, value: 1 }] },
      note: '',
    };

    const first = await http(app, 'POST', `/api/groups/${groupId}/transactions`, {
      ...base,
      title: 'Enero',
      date: '2026-01-10',
    });
    assert.equal(first.status, 201, first.text);
    const second = await http(app, 'POST', `/api/groups/${groupId}/transactions`, {
      ...base,
      title: 'Marzo',
      date: '2026-03-10',
    });
    assert.equal(second.status, 201, second.text);
    const third = await http(app, 'POST', `/api/groups/${groupId}/transactions`, {
      ...base,
      title: 'Marzo bis',
      date: '2026-03-10',
    });
    assert.equal(third.status, 201, third.text);

    const snapshot = await snapshotOf(app, groupId);
    assert.deepEqual(
      snapshot.transactions.map((tx) => tx.title),
      ['Marzo bis', 'Marzo', 'Enero'],
    );
  });

  it('devuelve 400 con detalles cuando el movimiento no es válido', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0];
    const valid = {
      kind: 'expense',
      title: 'Cena',
      category: 'food',
      amount: 3000,
      currency: 'EUR',
      rate: 1,
      date: '2026-03-01',
      payers: [{ memberId: ana?.id, amount: 3000 }],
      split: { mode: 'equal', parts: [{ memberId: ana?.id, value: 1 }] },
      note: '',
    };

    const zero = await http(app, 'POST', `/api/groups/${groupId}/transactions`, {
      ...valid,
      amount: 0,
    });
    assert.equal(zero.status, 400);
    const zeroError = errorOf(zero);
    assert.equal(zeroError.error, 'Transacción no válida');
    assert.ok(Array.isArray(zeroError.details) && zeroError.details.length > 0);

    const emptySplit = await http(app, 'POST', `/api/groups/${groupId}/transactions`, {
      ...valid,
      split: { mode: 'equal', parts: [] },
    });
    assert.equal(emptySplit.status, 400);
    assert.ok((errorOf(emptySplit).details ?? []).length > 0);

    const unknownKind = await http(app, 'POST', `/api/groups/${groupId}/transactions`, {
      ...valid,
      kind: 'gift',
    });
    assert.equal(unknownKind.status, 400);
    assert.equal(errorOf(unknownKind).error, 'Transacción no válida');

    const unknownMode = await http(app, 'POST', `/api/groups/${groupId}/transactions`, {
      ...valid,
      split: { mode: 'mitad', parts: valid.split.parts },
    });
    assert.equal(unknownMode.status, 400);

    const snapshot = await snapshotOf(app, groupId);
    assert.deepEqual(snapshot.transactions, []);
  });

  it('no permite cambiar la moneda de un grupo con movimientos (409)', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0];

    const allowed = await http(app, 'PATCH', `/api/groups/${groupId}`, { currency: 'USD' });
    assert.equal(allowed.status, 200);
    assert.equal((allowed.json as Group).currency, 'USD');

    const createdTx = await http(app, 'POST', `/api/groups/${groupId}/transactions`, {
      kind: 'expense',
      title: 'Cena',
      category: 'food',
      amount: 3000,
      currency: 'USD',
      rate: 1,
      date: '2026-03-01',
      payers: [{ memberId: ana?.id, amount: 3000 }],
      split: { mode: 'equal', parts: [{ memberId: ana?.id, value: 1 }] },
      note: '',
    });
    assert.equal(createdTx.status, 201, createdTx.text);

    const blocked = await http(app, 'PATCH', `/api/groups/${groupId}`, { currency: 'EUR' });
    assert.equal(blocked.status, 409);
    assert.match(errorOf(blocked).error, /moneda/i);

    const sameCurrency = await http(app, 'PATCH', `/api/groups/${groupId}`, { currency: 'USD' });
    assert.equal(sameCurrency.status, 200);

    const renamed = await http(app, 'PATCH', `/api/groups/${groupId}`, { name: 'Otro nombre' });
    assert.equal(renamed.status, 200);
  });

  it('no elimina un miembro que aparece en movimientos (409)', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const [ana, luis] = created.group.members;

    const createdTx = await http(app, 'POST', `/api/groups/${groupId}/transactions`, {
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
    });
    assert.equal(createdTx.status, 201, createdTx.text);

    const payerBlocked = await http(
      app,
      'DELETE',
      `/api/groups/${groupId}/members/${ana?.id}`,
    );
    assert.equal(payerBlocked.status, 409);
    assert.match(errorOf(payerBlocked).error, /archív/i);

    const splitBlocked = await http(
      app,
      'DELETE',
      `/api/groups/${groupId}/members/${luis?.id}`,
    );
    assert.equal(splitBlocked.status, 409);

    const snapshot = await snapshotOf(app, groupId);
    assert.equal(snapshot.group.members.length, 2);
  });

  it('exporta los movimientos en CSV como adjunto', async () => {
    const created = await createGroup(app, { name: 'Piso Ñandú' });
    const groupId = created.group.id;
    const ana = created.group.members[0];

    const createdTx = await http(app, 'POST', `/api/groups/${groupId}/transactions`, {
      kind: 'expense',
      title: 'Luz',
      category: 'utilities',
      amount: 4250,
      currency: 'EUR',
      rate: 1,
      date: '2026-04-02',
      payers: [{ memberId: ana?.id, amount: 4250 }],
      split: { mode: 'equal', parts: [{ memberId: ana?.id, value: 1 }] },
      note: 'Marzo',
    });
    assert.equal(createdTx.status, 201, createdTx.text);

    const res = await http(app, 'GET', `/api/groups/${groupId}/export.csv`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/csv/);
    const disposition = res.headers.get('content-disposition') ?? '';
    assert.match(disposition, /^attachment;/);
    assert.match(disposition, /filename\*=UTF-8''/);
    assert.ok(
      disposition.includes(encodeURIComponent('Piso Ñandú.csv')),
      `disposición inesperada: ${disposition}`,
    );
    assert.ok(
      res.text.startsWith(
        'date,kind,title,category,amount,currency,rate,amount_group,paid_by,split,note',
      ),
      `cabecera inesperada: ${res.text.slice(0, 120)}`,
    );
    assert.ok(res.text.includes('Luz'));

    const unknown = await http(app, 'GET', '/api/groups/nope/export.csv');
    assert.equal(unknown.status, 404);
  });

  it('emite eventos SSE de versión al conectar y tras cada cambio', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0];

    const controller = new AbortController();
    const res = await fetch(`${app.base}/api/groups/${groupId}/events`, {
      signal: controller.signal,
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
    assert.match(res.headers.get('cache-control') ?? '', /no-cache/);
    assert.equal(res.headers.get('x-accel-buffering'), 'no');
    const reader = res.body?.getReader();
    assert.ok(reader);

    const decoder = new TextDecoder();
    const state = { buffer: '' };

    async function nextVersion(readerUnderTest: ReadableStreamDefaultReader<Uint8Array>) {
      for (;;) {
        const index = state.buffer.indexOf('\n\n');
        if (index >= 0) {
          const block = state.buffer.slice(0, index);
          state.buffer = state.buffer.slice(index + 2);
          if (block.startsWith(':')) continue;
          const dataLine = block.split('\n').find((line) => line.startsWith('data:'));
          if (!dataLine) continue;
          const payload = JSON.parse(dataLine.slice('data:'.length).trim()) as {
            version: number;
          };
          assert.ok(Number.isInteger(payload.version));
          return payload.version;
        }
        const chunk = await readerUnderTest.read();
        assert.equal(chunk.done, false, 'el flujo SSE terminó antes de tiempo');
        if (chunk.value) state.buffer += decoder.decode(chunk.value, { stream: true });
      }
    }

    try {
      const initialVersion = await nextVersion(reader);

      const write = await http(app, 'PATCH', `/api/groups/${groupId}`, { name: 'Grupo SSE' });
      assert.equal(write.status, 200);
      const changedVersion = await nextVersion(reader);
      assert.ok(
        changedVersion > initialVersion,
        `${changedVersion} debería ser mayor que ${initialVersion}`,
      );

      const createdTx = await http(app, 'POST', `/api/groups/${groupId}/transactions`, {
        kind: 'expense',
        title: 'Cena',
        category: 'food',
        amount: 1000,
        currency: 'EUR',
        rate: 1,
        date: '2026-05-05',
        payers: [{ memberId: ana?.id, amount: 1000 }],
        split: { mode: 'equal', parts: [{ memberId: ana?.id, value: 1 }] },
        note: '',
      });
      assert.equal(createdTx.status, 201, createdTx.text);
      const afterTransaction = await nextVersion(reader);
      assert.ok(afterTransaction > changedVersion);
    } finally {
      controller.abort();
      await reader.cancel().catch(() => undefined);
    }

    const unknown = await http(app, 'GET', '/api/groups/nope/events');
    assert.equal(unknown.status, 404);
    assert.equal(errorOf(unknown).error, 'Grupo no encontrado');
  });

  it('responde 400 a JSON inválido y 404 a rutas de API desconocidas', async () => {
    const invalid = await http(app, 'POST', '/api/groups', '{ esto no es json');
    assert.equal(invalid.status, 400);
    assert.equal(typeof errorOf(invalid).error, 'string');

    const unknown = await http(app, 'GET', '/api/no-existe');
    assert.equal(unknown.status, 404);
    assert.equal(typeof errorOf(unknown).error, 'string');

    const unknownMethod = await http(app, 'POST', '/api/health');
    assert.equal(unknownMethod.status, 405);
  });

  it('rechaza cuerpos de más de 100 KB con 413', async () => {
    const created = await createGroup(app);
    const big = 'x'.repeat(120 * 1024);
    const res = await http(app, 'POST', `/api/groups/${created.group.id}/members`, {
      name: big,
    });
    assert.equal(res.status, 413);
    assert.equal(typeof errorOf(res).error, 'string');
  });

  it('elimina el grupo y olvida sus datos', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;

    const removed = await http(app, 'DELETE', `/api/groups/${groupId}`);
    assert.equal(removed.status, 204);
    assert.equal((await http(app, 'GET', `/api/groups/${groupId}`)).status, 404);
    assert.equal((await http(app, 'DELETE', `/api/groups/${groupId}`)).status, 404);
  });
});

describe('limitador de creación de grupos', () => {
  let app: TestApp;

  before(async () => {
    app = await startApp();
  });

  after(async () => {
    await app.close();
  });

  it('permite 30 grupos por hora y luego responde 429', async () => {
    for (let index = 0; index < 30; index += 1) {
      const res = await http(app, 'POST', '/api/groups', {
        name: `Grupo ${index}`,
        currency: 'EUR',
        members: ['Ana'],
      });
      assert.equal(res.status, 201, `grupo ${index}: ${res.text}`);
    }
    const blocked = await http(app, 'POST', '/api/groups', {
      name: 'Uno más',
      currency: 'EUR',
      members: ['Ana'],
    });
    assert.equal(blocked.status, 429);
    assert.equal(typeof errorOf(blocked).error, 'string');
  });
});

describe('estáticos y SPA', () => {
  let app: TestApp;
  let staticDir: string;

  before(async () => {
    staticDir = mkdtempSync(join(tmpdir(), 'cuadra-static-'));
    const publicDir = join(staticDir, 'public');
    mkdirSync(join(publicDir, 'assets'), { recursive: true });
    writeFileSync(
      join(publicDir, 'index.html'),
      '<!doctype html><html><body><div id="root">Cuadra</div></body></html>',
    );
    writeFileSync(join(publicDir, 'assets', 'app.js'), 'console.log("cuadra");\n');
    writeFileSync(join(publicDir, 'styles.css'), 'body{color:#0f9d8a}\n');
    writeFileSync(join(publicDir, 'manifest.webmanifest'), '{"name":"Cuadra"}');
    writeFileSync(join(staticDir, 'secreto.txt'), 'NO-DEBERIA-VERSE');
    writeFileSync(join(publicDir, 'icono.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    app = await startApp({ staticDir: publicDir });
  });

  after(async () => {
    await app.close();
    rmSync(staticDir, { recursive: true, force: true });
  });

  it('sirve index.html en la raíz y en rutas de la SPA', async () => {
    const root = await http(app, 'GET', '/');
    assert.equal(root.status, 200);
    assert.match(root.headers.get('content-type') ?? '', /text\/html/);
    assert.match(root.text, /Cuadra/);
    assert.equal(root.headers.get('cache-control'), 'no-cache');
    assert.equal(root.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(root.headers.get('referrer-policy'), 'no-referrer');

    const spaRoute = await http(app, 'GET', '/g/abc/ajustes');
    assert.equal(spaRoute.status, 200);
    assert.match(spaRoute.text, /id="root"/);
  });

  it('sirve /assets con caché inmutable y los tipos MIME correctos', async () => {
    const js = await http(app, 'GET', '/assets/app.js');
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type') ?? '', /javascript/);
    assert.equal(js.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.match(js.text, /cuadra/);

    const css = await http(app, 'GET', '/styles.css');
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type') ?? '', /text\/css/);
    assert.equal(css.headers.get('cache-control'), 'no-cache');

    const manifest = await http(app, 'GET', '/manifest.webmanifest');
    assert.equal(manifest.status, 200);
    assert.match(manifest.headers.get('content-type') ?? '', /application\/manifest\+json/);

    const svg = await http(app, 'GET', '/icono.svg');
    assert.equal(svg.status, 200);
    assert.match(svg.headers.get('content-type') ?? '', /image\/svg\+xml/);
  });

  it('no deja escapar del directorio estático', async () => {
    const traversal = await http(app, 'GET', '/..%2fsecreto.txt');
    assert.equal(traversal.status, 404);
    assert.equal(traversal.text.includes('NO-DEBERIA-VERSE'), false);

    const dotted = await http(app, 'GET', '/%2e%2e%2fsecreto.txt');
    assert.equal(dotted.status, 404);
    assert.equal(dotted.text.includes('NO-DEBERIA-VERSE'), false);

    const nested = await http(app, 'GET', '/assets/..%2f..%2fsecreto.txt');
    assert.equal(nested.status, 404);
    assert.equal(nested.text.includes('NO-DEBERIA-VERSE'), false);
  });

  it('mantiene la API en JSON aunque haya estáticos', async () => {
    const health = await http(app, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.deepEqual(health.json, { ok: true });

    const unknown = await http(app, 'GET', '/api/desconocido');
    assert.equal(unknown.status, 404);
    assert.match(unknown.headers.get('content-type') ?? '', /application\/json/);
  });
});
