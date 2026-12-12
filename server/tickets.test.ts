// Ticket inbox ("bandeja de tickets"): reading a VERI*FACTU QR, keeping the captured
// tickets, filing one as a movement (and re-opening it when that movement goes away),
// the learned merchants suggestions, permissions, activity + push, and the migration of
// a database created before tickets existed.
// Every suite runs a real server on a random port over a temporary data directory.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import type { ActivityPage, ApiError, GroupSnapshot } from '../shared/api.ts';
import { formatMoney } from '../shared/domain.ts';
import type { Activity, Attachment, Ticket, Transaction } from '../shared/types.ts';
import { createApp } from './app.ts';
import type { AppOptions } from './app.ts';
import { openDatabase, schemaVersion } from './db.ts';
import type { PushMessage, PushResult, PushService } from './push.ts';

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
  const dataDir = overrides.dataDir ?? mkdtempSync(join(tmpdir(), 'cuadra-tickets-'));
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

const READ_ONLY = 'Este enlace es de solo lectura';
const ARCHIVED = 'El grupo está archivado';
const DUPLICATE = 'Este ticket ya está en el grupo';
const INVALID_QR = 'Este QR no es de un ticket';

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

/** Text of an AEAT ticket QR; 44,70 € on 05-01-2025 unless overridden. */
function qrText(
  options: { nif?: string; numserie?: string; importe?: string; fecha?: string } = {},
): string {
  const params = new URLSearchParams({
    nif: options.nif ?? 'B12345678',
    numserie: options.numserie ?? 'A-321',
    fecha: options.fecha ?? '05-01-2025',
    importe: options.importe ?? '44.70',
  });
  return `https://www2.agenciatributaria.gob.es/wlpl/TIKE-CONT/ValidarQR?${params.toString()}`;
}

function expense(
  payerId: string,
  amount: number,
  date: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    kind: 'expense',
    title: 'Compra',
    category: 'groceries',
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

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
  0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f,
  0x15, 0xc4, 0x89,
]);

async function uploadAttachment(app: TestApp, groupId: string): Promise<Attachment> {
  const res = await httpRaw(
    app,
    'POST',
    `/api/groups/${groupId}/attachments`,
    'image/png',
    PNG_BYTES,
  );
  assert.equal(res.status, 201, res.text);
  return res.json as Attachment;
}

describe('bandeja de tickets', () => {
  let app: TestApp;
  let push: PushService & { batches: PushMessage[][] };

  before(async () => {
    push = fakePush();
    app = await startApp({ pushService: push });
  });

  after(async () => {
    await app.close();
  });

  it('crea un ticket desde un QR VERI*FACTU válido', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0];
    const res = await http(
      app,
      'POST',
      `/api/groups/${groupId}/tickets`,
      { qrText: qrText(), merchant: '  Mercadona  ', note: ' Compra de la semana ' },
      { 'x-cuadra-author': ana?.id as string },
    );
    assert.equal(res.status, 201, res.text);
    const ticket = res.json as Ticket;
    assert.equal(ticket.groupId, groupId);
    assert.equal(ticket.status, 'pending');
    assert.deepEqual(ticket.qr, {
      nif: 'B12345678',
      numserie: 'A-321',
      verifiable: true,
      url: qrText(),
    });
    assert.equal(ticket.amount, 4470);
    assert.equal(ticket.currency, 'EUR');
    assert.equal(ticket.date, '2025-01-05');
    assert.equal(ticket.merchant, 'Mercadona');
    assert.equal(ticket.note, 'Compra de la semana');
    assert.equal(ticket.attachmentId, null);
    assert.equal(ticket.suggestion, null);
    assert.equal(ticket.transactionId, null);
    assert.equal(ticket.createdBy, ana?.id);
    assert.match(ticket.id, /^[A-Za-z0-9_-]{12}$/);
    assert.equal(ticket.createdAt, ticket.updatedAt);

    // The write bumps the group version, like every other write.
    const bumped = await snapshotOf(app, groupId);
    assert.equal(bumped.group.version, created.group.version + 1);
  });

  it('rechaza un QR que no es de un ticket', async () => {
    const created = await createGroup(app);
    const res = await http(app, 'POST', `/api/groups/${created.group.id}/tickets`, {
      qrText: 'https://example.com/ticket?nif=B12345678',
    });
    assert.equal(res.status, 400, res.text);
    assert.equal(errorOf(res).error, INVALID_QR);

    const empty = await http(app, 'POST', `/api/groups/${created.group.id}/tickets`, {});
    assert.equal(empty.status, 400, empty.text);
    assert.equal(errorOf(empty).details?.length, 1);
  });

  it('acepta un ticket manual con solo el importe', async () => {
    const created = await createGroup(app);
    const res = await http(app, 'POST', `/api/groups/${created.group.id}/tickets`, {
      amount: 1250,
      currency: 'USD',
      date: '2026-02-14',
    });
    assert.equal(res.status, 201, res.text);
    const ticket = res.json as Ticket;
    assert.equal(ticket.qr, null);
    assert.equal(ticket.amount, 1250);
    assert.equal(ticket.currency, 'USD');
    assert.equal(ticket.date, '2026-02-14');
    assert.equal(ticket.merchant, '');
    assert.equal(ticket.suggestion, null);

    const noAmount = await http(app, 'POST', `/api/groups/${created.group.id}/tickets`, {
      amount: 0,
    });
    assert.equal(noAmount.status, 400, noAmount.text);
  });

  it('acepta un ticket solo con foto y la protege mientras exista', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const attachment = await uploadAttachment(app, groupId);

    const res = await http(app, 'POST', `/api/groups/${groupId}/tickets`, {
      attachmentId: attachment.id,
    });
    assert.equal(res.status, 201, res.text);
    const ticket = res.json as Ticket;
    assert.equal(ticket.attachmentId, attachment.id);
    assert.equal(ticket.amount, null);
    assert.equal(ticket.date, null);

    const blocked = await http(app, 'DELETE', `/api/groups/${groupId}/attachments/${attachment.id}`);
    assert.equal(blocked.status, 409, blocked.text);

    const removed = await http(app, 'DELETE', `/api/groups/${groupId}/tickets/${ticket.id}`);
    assert.equal(removed.status, 204, removed.text);
    const afterDelete = await http(
      app,
      'DELETE',
      `/api/groups/${groupId}/attachments/${attachment.id}`,
    );
    assert.equal(afterDelete.status, 204, afterDelete.text);
  });

  it('no duplica el mismo NIF y número de serie en el grupo', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const first = await http(app, 'POST', `/api/groups/${groupId}/tickets`, { qrText: qrText() });
    assert.equal(first.status, 201, first.text);
    const ticket = first.json as Ticket;

    const again = await http(app, 'POST', `/api/groups/${groupId}/tickets`, { qrText: qrText() });
    assert.equal(again.status, 409, again.text);
    const body = again.json as { error: string; ticket: Ticket };
    assert.equal(body.error, DUPLICATE);
    assert.equal(body.ticket.id, ticket.id);
    assert.equal(body.ticket.groupId, groupId, 'el ticket devuelto va enmascarado como siempre');
    assert.equal(body.ticket.amount, 4470);

    // Another series of the same seller is a different ticket, and so is another group.
    const other = await http(app, 'POST', `/api/groups/${groupId}/tickets`, {
      qrText: qrText({ numserie: 'A-322' }),
    });
    assert.equal(other.status, 201, other.text);
    const otherGroup = await createGroup(app);
    const elsewhere = await http(app, 'POST', `/api/groups/${otherGroup.group.id}/tickets`, {
      qrText: qrText(),
    });
    assert.equal(elsewhere.status, 201, elsewhere.text);
  });

  it('lista del más nuevo al más antiguo y filtra por estado', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0] as { id: string };
    const ids: string[] = [];
    for (const numserie of ['A-1', 'A-2', 'A-3']) {
      const res = await http(app, 'POST', `/api/groups/${groupId}/tickets`, {
        qrText: qrText({ numserie }),
      });
      assert.equal(res.status, 201, res.text);
      ids.push((res.json as Ticket).id);
    }
    const [oldest, middle, newest] = ids as [string, string, string];
    const transaction = await http(
      app,
      'POST',
      `/api/groups/${groupId}/transactions`,
      expense(ana.id, 4470, '2025-01-05'),
    );
    assert.equal(transaction.status, 201, transaction.text);
    const tx = transaction.json as Transaction;
    assert.equal(
      (await http(app, 'PATCH', `/api/groups/${groupId}/tickets/${newest}`, {
        status: 'done',
        transactionId: tx.id,
      })).status,
      200,
    );
    assert.equal(
      (await http(app, 'PATCH', `/api/groups/${groupId}/tickets/${middle}`, {
        status: 'discarded',
      })).status,
      200,
    );

    const pending = await http(app, 'GET', `/api/groups/${groupId}/tickets`);
    assert.equal(pending.status, 200, pending.text);
    assert.deepEqual((pending.json as Ticket[]).map((ticket) => ticket.id), [oldest]);

    const done = await http(app, 'GET', `/api/groups/${groupId}/tickets?status=done`);
    assert.deepEqual((done.json as Ticket[]).map((ticket) => ticket.id), [newest]);
    const discarded = await http(app, 'GET', `/api/groups/${groupId}/tickets?status=discarded`);
    assert.deepEqual((discarded.json as Ticket[]).map((ticket) => ticket.id), [middle]);

    const all = await http(app, 'GET', `/api/groups/${groupId}/tickets?status=all`);
    assert.deepEqual(
      (all.json as Ticket[]).map((ticket) => ticket.id),
      [newest, middle, oldest],
    );

    const broken = await http(app, 'GET', `/api/groups/${groupId}/tickets?status=otro`);
    assert.equal(broken.status, 400, broken.text);
  });

  it('sugiere lo que fue el último ticket resuelto del mismo NIF', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0] as { id: string };
    const first = await http(app, 'POST', `/api/groups/${groupId}/tickets`, {
      qrText: qrText({ numserie: 'S-1' }),
    });
    const ticket = first.json as Ticket;
    const transaction = await http(
      app,
      'POST',
      `/api/groups/${groupId}/transactions`,
      expense(ana.id, 4470, '2025-01-05', { title: 'Compra del súper', category: 'groceries' }),
    );
    const tx = transaction.json as Transaction;

    const resolved = await http(app, 'PATCH', `/api/groups/${groupId}/tickets/${ticket.id}`, {
      status: 'done',
      transactionId: tx.id,
    });
    assert.equal(resolved.status, 200, resolved.text);
    const done = resolved.json as Ticket;
    assert.equal(done.status, 'done');
    assert.equal(done.transactionId, tx.id);
    assert.deepEqual(done.suggestion, { title: 'Compra del súper', category: 'groceries' });

    // The next ticket of the same shop arrives prefilled with the learned expense.
    const second = await http(app, 'POST', `/api/groups/${groupId}/tickets`, {
      qrText: qrText({ numserie: 'S-2' }),
    });
    assert.deepEqual((second.json as Ticket).suggestion, {
      title: 'Compra del súper',
      category: 'groceries',
    });
    // Another seller has no history yet.
    const other = await http(app, 'POST', `/api/groups/${groupId}/tickets`, {
      qrText: qrText({ nif: 'B87654321', numserie: 'B-1' }),
    });
    assert.equal((other.json as Ticket).suggestion, null);

    // The list carries the suggestion of every ticket of that seller too.
    const listed = await http(app, 'GET', `/api/groups/${groupId}/tickets?status=all`);
    const byId = new Map((listed.json as Ticket[]).map((entry) => [entry.id, entry]));
    assert.deepEqual(byId.get((second.json as Ticket).id)?.suggestion, {
      title: 'Compra del súper',
      category: 'groceries',
    });
  });

  it('conseguir el estado «done» exige un movimiento del grupo', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const res = await http(app, 'POST', `/api/groups/${groupId}/tickets`, { qrText: qrText() });
    const ticket = res.json as Ticket;

    const noTransaction = await http(app, 'PATCH', `/api/groups/${groupId}/tickets/${ticket.id}`, {
      status: 'done',
    });
    assert.equal(noTransaction.status, 400, noTransaction.text);
    assert.match(errorOf(noTransaction).details?.[0] ?? '', /movimiento del grupo/);

    const unknown = await http(app, 'PATCH', `/api/groups/${groupId}/tickets/${ticket.id}`, {
      status: 'done',
      transactionId: 'no-existe',
    });
    assert.equal(unknown.status, 400, unknown.text);

    const explicitNull = await http(app, 'PATCH', `/api/groups/${groupId}/tickets/${ticket.id}`, {
      status: 'done',
      transactionId: null,
    });
    assert.equal(explicitNull.status, 400, explicitNull.text);

    // A movement of another group does not count either.
    const otherGroup = await createGroup(app);
    const otherAna = otherGroup.group.members[0] as { id: string };
    const foreign = await http(
      app,
      'POST',
      `/api/groups/${otherGroup.group.id}/transactions`,
      expense(otherAna.id, 4470, '2025-01-05'),
    );
    const foreignTx = foreign.json as Transaction;
    const crossGroup = await http(app, 'PATCH', `/api/groups/${groupId}/tickets/${ticket.id}`, {
      status: 'done',
      transactionId: foreignTx.id,
    });
    assert.equal(crossGroup.status, 400, crossGroup.text);

    const stillPending = await http(app, 'GET', `/api/groups/${groupId}/tickets`);
    assert.deepEqual(
      (stillPending.json as Ticket[]).map((entry) => entry.id),
      [ticket.id],
    );
  });

  it('borrar el movimiento devuelve el ticket a la bandeja', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0] as { id: string };
    const res = await http(app, 'POST', `/api/groups/${groupId}/tickets`, { qrText: qrText() });
    const ticket = res.json as Ticket;
    const transaction = await http(
      app,
      'POST',
      `/api/groups/${groupId}/transactions`,
      expense(ana.id, 4470, '2025-01-05'),
    );
    const tx = transaction.json as Transaction;
    assert.equal(
      (await http(app, 'PATCH', `/api/groups/${groupId}/tickets/${ticket.id}`, {
        status: 'done',
        transactionId: tx.id,
      })).status,
      200,
    );
    assert.equal((await http(app, 'DELETE', `/api/groups/${groupId}/transactions/${tx.id}`)).status, 204);

    const reopened = await http(app, 'GET', `/api/groups/${groupId}/tickets`);
    const pending = reopened.json as Ticket[];
    assert.equal(pending.length, 1);
    assert.equal(pending[0]?.id, ticket.id);
    assert.equal(pending[0]?.status, 'pending');
    assert.equal(pending[0]?.transactionId, null);
    const done = await http(app, 'GET', `/api/groups/${groupId}/tickets?status=done`);
    assert.deepEqual(done.json, []);
  });

  it('volver a «pending» olvida el movimiento y un PATCH vacío no toca la versión', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0] as { id: string };
    const ticket = (
      await http(app, 'POST', `/api/groups/${groupId}/tickets`, { qrText: qrText() })
    ).json as Ticket;
    const tx = (
      await http(
        app,
        'POST',
        `/api/groups/${groupId}/transactions`,
        expense(ana.id, 4470, '2025-01-05'),
      )
    ).json as Transaction;
    await http(app, 'PATCH', `/api/groups/${groupId}/tickets/${ticket.id}`, {
      status: 'done',
      transactionId: tx.id,
    });

    const version = (await snapshotOf(app, groupId)).group.version;
    const same = await http(app, 'PATCH', `/api/groups/${groupId}/tickets/${ticket.id}`, {});
    assert.equal(same.status, 200, same.text);
    assert.equal((await snapshotOf(app, groupId)).group.version, version);

    const back = await http(app, 'PATCH', `/api/groups/${groupId}/tickets/${ticket.id}`, {
      status: 'pending',
      amount: 5000,
      merchant: 'Otro',
    });
    assert.equal(back.status, 200, back.text);
    const reopened = back.json as Ticket;
    assert.equal(reopened.status, 'pending');
    assert.equal(reopened.transactionId, null);
    assert.equal(reopened.amount, 5000);
    assert.equal(reopened.merchant, 'Otro');
    // The movement stays: only the link is forgotten.
    assert.equal((await snapshotOf(app, groupId)).transactions.length, 1);
  });

  it('el enlace de solo lectura lista pero no escribe', async () => {
    const created = await createGroup(app);
    const readToken = created.group.readToken as string;
    const ticket = (
      await http(app, 'POST', `/api/groups/${created.group.id}/tickets`, { qrText: qrText() })
    ).json as Ticket;

    const list = await http(app, 'GET', `/api/groups/${readToken}/tickets`);
    assert.equal(list.status, 200, list.text);
    const listed = list.json as Ticket[];
    assert.equal(listed[0]?.id, ticket.id);
    assert.equal(listed[0]?.groupId, readToken, 'el groupId del ticket es el token usado');

    for (const [method, path, body] of [
      ['POST', `/api/groups/${readToken}/tickets`, { amount: 100 }],
      ['PATCH', `/api/groups/${readToken}/tickets/${ticket.id}`, { status: 'discarded' }],
      ['DELETE', `/api/groups/${readToken}/tickets/${ticket.id}`, undefined],
    ] as const) {
      const res = await http(app, method, path, body);
      assert.equal(res.status, 403, `${method} ${path}: ${res.text}`);
      assert.equal(errorOf(res).error, READ_ONLY);
    }
    assert.equal((await http(app, 'GET', `/api/groups/${readToken}/tickets`)).status, 200);
  });

  it('un grupo archivado no admite tickets', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ticket = (
      await http(app, 'POST', `/api/groups/${groupId}/tickets`, { qrText: qrText() })
    ).json as Ticket;
    assert.equal((await http(app, 'PATCH', `/api/groups/${groupId}`, { archived: true })).status, 200);

    const create = await http(app, 'POST', `/api/groups/${groupId}/tickets`, { amount: 100 });
    assert.equal(create.status, 409, create.text);
    assert.equal(errorOf(create).error, ARCHIVED);
    const patch = await http(app, 'PATCH', `/api/groups/${groupId}/tickets/${ticket.id}`, {
      status: 'discarded',
    });
    assert.equal(patch.status, 409, patch.text);
    const remove = await http(app, 'DELETE', `/api/groups/${groupId}/tickets/${ticket.id}`);
    assert.equal(remove.status, 409, remove.text);
    // Reading is still allowed.
    assert.equal((await http(app, 'GET', `/api/groups/${groupId}/tickets`)).status, 200);
  });

  it('apunta la actividad y avisa a los demás dispositivos', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0] as { id: string };
    const luis = created.group.members[1] as { id: string };
    for (const [member, token] of [
      [ana, 'ExponentPushToken[ana-ticket]'],
      [luis, 'ExponentPushToken[luis-ticket]'],
    ] as const) {
      const registered = await http(
        app,
        'POST',
        `/api/groups/${groupId}/devices`,
        { token, memberId: member.id, platform: 'ios' },
      );
      assert.equal(registered.status, 204, registered.text);
    }

    push.batches.length = 0;
    const createdTicket = await http(
      app,
      'POST',
      `/api/groups/${groupId}/tickets`,
      { qrText: qrText(), merchant: 'Mercadona' },
      { 'x-cuadra-author': ana.id },
    );
    assert.equal(createdTicket.status, 201, createdTicket.text);
    const ticket = createdTicket.json as Ticket;

    const money = formatMoney(4470, 'EUR');
    const messages = push.batches.flat();
    assert.equal(messages.length, 1, 'solo el otro miembro recibe el aviso');
    assert.equal(messages[0]?.to, 'ExponentPushToken[luis-ticket]');
    assert.equal(messages[0]?.body, `Ana subió un ticket de ${money} a la bandeja`);
    assert.equal(messages[0]?.title, '🏖️ Viaje a Cádiz');
    assert.deepEqual(messages[0]?.data, { ticketId: ticket.id, groupId });

    const activity = await http(app, 'GET', `/api/groups/${groupId}/activity`);
    const entries = (activity.json as ActivityPage).items;
    const added = entries[0] as Activity;
    assert.equal(added.kind, 'ticket.add');
    assert.equal(added.authorId, ana.id);
    assert.equal(added.targetId, ticket.id);
    assert.equal(added.summary, `subió un ticket de ${money} (Mercadona)`);

    // Resolving it with a movement leaves its own sentence (and no extra push).
    const batchesBefore = push.batches.length;
    const tx = (
      await http(
        app,
        'POST',
        `/api/groups/${groupId}/transactions`,
        expense(ana.id, 4470, '2025-01-05', { title: 'Súper' }),
      )
    ).json as Transaction;
    assert.equal(
      (await http(app, 'PATCH', `/api/groups/${groupId}/tickets/${ticket.id}`, {
        status: 'done',
        transactionId: tx.id,
      })).status,
      200,
    );
    const resolved = (await http(app, 'GET', `/api/groups/${groupId}/activity`)).json as ActivityPage;
    assert.equal(resolved.items[0]?.kind, 'ticket.resolve');
    assert.equal(resolved.items[0]?.targetId, tx.id);
    assert.equal(resolved.items[0]?.summary, `apuntó el ticket de ${money} como «Súper»`);
    assert.ok(push.batches.length > batchesBefore, 'crear el movimiento sí avisa');
    assert.equal(
      push.batches[batchesBefore]?.[0]?.body.includes('ticket de'),
      false,
      'resolver el ticket no añade un aviso de ticket',
    );

    // Discarding a manual ticket and deleting another one also land in the history.
    const manual = (
      await http(app, 'POST', `/api/groups/${groupId}/tickets`, { amount: 2500 })
    ).json as Ticket;
    assert.equal(
      (await http(app, 'PATCH', `/api/groups/${groupId}/tickets/${manual.id}`, {
        status: 'discarded',
      })).status,
      200,
    );
    const discarded = (await http(app, 'GET', `/api/groups/${groupId}/activity`)).json as ActivityPage;
    assert.equal(discarded.items[0]?.kind, 'ticket.discard');
    assert.equal(discarded.items[0]?.summary, `descartó el ticket de ${formatMoney(2500, 'EUR')}`);

    const another = (
      await http(app, 'POST', `/api/groups/${groupId}/tickets`, { amount: 900 })
    ).json as Ticket;
    assert.equal(
      (await http(app, 'DELETE', `/api/groups/${groupId}/tickets/${another.id}`)).status,
      204,
    );
    const deleted = (await http(app, 'GET', `/api/groups/${groupId}/activity`)).json as ActivityPage;
    assert.equal(deleted.items[0]?.summary, `eliminó el ticket de ${formatMoney(900, 'EUR')}`);

    // A ticket whose amount is still unknown reads well in the history too.
    const unknownAmount = (
      await http(app, 'POST', `/api/groups/${groupId}/tickets`, {
        qrText: qrText({ numserie: 'Z-9' }),
      })
    ).json as Ticket;
    assert.equal(
      (await http(app, 'PATCH', `/api/groups/${groupId}/tickets/${unknownAmount.id}`, {
        amount: null,
        status: 'discarded',
      })).status,
      200,
    );
    const noMoney = (await http(app, 'GET', `/api/groups/${groupId}/activity`)).json as ActivityPage;
    assert.equal(noMoney.items[0]?.kind, 'ticket.discard');
    assert.equal(noMoney.items[0]?.summary, 'descartó el ticket sin importe');
  });

  it('borrar el grupo se lleva sus tickets y sus comercios', async () => {
    // A server of its own so the counts are only about this group.
    const solo = await startApp();
    try {
      const created = await createGroup(solo);
      const groupId = created.group.id;
      const ana = created.group.members[0] as { id: string };
      const ticket = (
        await http(solo, 'POST', `/api/groups/${groupId}/tickets`, {
          qrText: qrText(),
          merchant: 'Mercadona',
        })
      ).json as Ticket;
      const tx = (
        await http(
          solo,
          'POST',
          `/api/groups/${groupId}/transactions`,
          expense(ana.id, 4470, '2025-01-05'),
        )
      ).json as Transaction;
      // Filing it learns the merchant, so both tables hold a row.
      await http(solo, 'PATCH', `/api/groups/${groupId}/tickets/${ticket.id}`, {
        status: 'done',
        transactionId: tx.id,
      });
      const read = (sql: string): number => {
        const db = openDatabase(solo.dataDir);
        try {
          const row = db.prepare(sql).get() as { count: number };
          return Number(row.count);
        } finally {
          db.close();
        }
      };
      assert.equal(read('SELECT COUNT(*) AS count FROM tickets'), 1);
      assert.equal(read('SELECT COUNT(*) AS count FROM merchants'), 1);

      assert.equal((await http(solo, 'DELETE', `/api/groups/${groupId}`)).status, 204);
      assert.equal(read('SELECT COUNT(*) AS count FROM tickets'), 0);
      assert.equal(read('SELECT COUNT(*) AS count FROM merchants'), 0);
    } finally {
      await solo.close();
    }
  });
});

// ------------------------------------------------------------------ migration

const V3_SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  emoji TEXT NOT NULL,
  currency TEXT NOT NULL,
  read_token TEXT,
  edit_token TEXT,
  owner_token TEXT,
  legacy_owner INTEGER NOT NULL DEFAULT 0,
  color TEXT,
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
CREATE TABLE IF NOT EXISTS activity (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  author_id TEXT,
  target_id TEXT,
  summary TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  token TEXT NOT NULL,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  member_id TEXT,
  platform TEXT NOT NULL,
  link TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (token, group_id)
);
CREATE TABLE IF NOT EXISTS nudges (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS idempotency (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (group_id, key)
);
CREATE INDEX IF NOT EXISTS members_by_group ON members (group_id, position);
CREATE INDEX IF NOT EXISTS transactions_by_group ON transactions (group_id, date, created_at);
CREATE INDEX IF NOT EXISTS activity_by_group ON activity (group_id, at);
CREATE UNIQUE INDEX IF NOT EXISTS groups_by_read_token ON groups (read_token);
CREATE UNIQUE INDEX IF NOT EXISTS groups_by_edit_token ON groups (edit_token);
CREATE UNIQUE INDEX IF NOT EXISTS groups_by_owner_token ON groups (owner_token);
`;

const V3_EDIT_TOKEN = 'enlaceDeEdicionV3abcd';
const V3_READ_TOKEN = 'enlaceDeSoloLecturaV3';
const V3_OWNER_TOKEN = 'enlaceDeAdministraV3a';
const V3_MEMBER_ID = 'miembro-v3-tkt';

/** Write a v3 database by hand, exactly as server/db.ts created it before tickets. */
function writeV3Database(dataDir: string): void {
  const db = new DatabaseSync(join(dataDir, 'cuadra.db'));
  db.exec(V3_SCHEMA);
  const at = '2026-03-01T09:00:00.000Z';
  db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '3')").run();
  db.prepare(
    `INSERT INTO groups
      (id, name, emoji, currency, read_token, edit_token, owner_token, legacy_owner, color,
       simplify_debts, reminders, archived, fixed_rates, custom_categories, last_reminder_at,
       version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, 1, 1, 0, '{}', '[]', NULL, 2, ?, ?)`,
  ).run(
    'grupoV3TicketInbox01',
    'Piso antiguo',
    '🏠',
    'EUR',
    V3_READ_TOKEN,
    V3_EDIT_TOKEN,
    V3_OWNER_TOKEN,
    at,
    at,
  );
  db.prepare(
    `INSERT INTO members
      (id, group_id, name, color, archived, weight, payment_info, photo, position, created_at)
     VALUES (?, ?, ?, ?, 0, 1, '', NULL, 0, ?)`,
  ).run(V3_MEMBER_ID, 'grupoV3TicketInbox01', 'Ana', '#e8590c', at);
  db.close();
}

describe('migración de una base de datos anterior a los tickets', () => {
  let app: TestApp;
  let dataDir: string;

  before(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'cuadra-tkmig-'));
    writeV3Database(dataDir);
    app = await startApp({ dataDir });
  });

  after(async () => {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('añade las tablas de tickets sin tocar los datos anteriores', async () => {
    const db = openDatabase(dataDir);
    try {
      assert.equal(schemaVersion(db), 5);
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('tickets', 'merchants')")
        .all() as unknown as { name: string }[];
      assert.deepEqual(tables.map((row) => row.name).sort(), ['merchants', 'tickets']);
      const index = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'tickets_by_qr'")
        .get() as { name: string } | undefined;
      assert.equal(index?.name, 'tickets_by_qr');
    } finally {
      db.close();
    }

    const group = await snapshotOf(app, V3_EDIT_TOKEN);
    assert.equal(group.group.name, 'Piso antiguo');
  });

  it('la bandeja funciona sobre la base de datos migrada', async () => {
    const empty = await http(app, 'GET', `/api/groups/${V3_EDIT_TOKEN}/tickets`);
    assert.equal(empty.status, 200, empty.text);
    assert.deepEqual(empty.json, []);

    const created = await http(
      app,
      'POST',
      `/api/groups/${V3_EDIT_TOKEN}/tickets`,
      { qrText: qrText() },
      { 'x-cuadra-author': V3_MEMBER_ID },
    );
    assert.equal(created.status, 201, created.text);
    const ticket = created.json as Ticket;
    assert.equal(ticket.createdBy, V3_MEMBER_ID);
    assert.equal(ticket.amount, 4470);
    assert.equal(ticket.currency, 'EUR');

    const listed = await http(app, 'GET', `/api/groups/${V3_READ_TOKEN}/tickets`);
    assert.deepEqual(
      (listed.json as Ticket[]).map((entry) => entry.id),
      [ticket.id],
    );
    assert.equal((listed.json as Ticket[])[0]?.groupId, V3_READ_TOKEN);

    // The unique index of the migration blocks the duplicate too.
    const again = await http(app, 'POST', `/api/groups/${V3_EDIT_TOKEN}/tickets`, {
      qrText: qrText(),
    });
    assert.equal(again.status, 409, again.text);
  });

  it('arranca con la versión de esquema actual en una base nueva', async () => {
    const fresh = await startApp();
    try {
      const db = openDatabase(fresh.dataDir);
      try {
        assert.equal(schemaVersion(db), 5);
      } finally {
        db.close();
      }
      const group = await createGroup(fresh);
      assert.equal(group.group.version, 1);
      const tickets = await http(fresh, 'GET', `/api/groups/${group.group.id}/tickets?status=all`);
      assert.deepEqual(tickets.json, []);
    } finally {
      await fresh.close();
    }
  });
});
