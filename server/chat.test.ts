// Assistant chat ("Asistente"): one conversation per member, pending questions for the
// assistant to poll, replies with expense drafts, the transaction ids a draft became and the
// push that only reaches the conversation owner. No activity entries: chat is private noise.
// Every suite runs a real server on a random port over a temporary data directory.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { ActivityPage, ApiError, GroupSnapshot } from '../shared/api.ts';
import type { Attachment, ChatMessage, ExpenseDraft, ReceiptItem, Transaction } from '../shared/types.ts';
import { createApp } from './app.ts';
import type { AppOptions } from './app.ts';
import { openDatabase } from './db.ts';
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
  const dataDir = overrides.dataDir ?? mkdtempSync(join(tmpdir(), 'cuadra-chat-'));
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

async function createGroup(
  app: TestApp,
  names: string[] = ['Ana', 'Luis'],
): Promise<GroupSnapshot> {
  const res = await http(app, 'POST', '/api/groups', {
    name: 'Viaje a Cádiz',
    emoji: '🏖️',
    currency: 'EUR',
    members: names,
  });
  assert.equal(res.status, 201, `crear grupo: ${res.text}`);
  return res.json as GroupSnapshot;
}

async function snapshotOf(app: TestApp, token: string): Promise<GroupSnapshot> {
  const res = await http(app, 'GET', `/api/groups/${token}`);
  assert.equal(res.status, 200, `snapshot: ${res.text}`);
  return res.json as GroupSnapshot;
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

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
  0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00,
  0x00, 0x1f, 0x15, 0xc4, 0x89,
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

/** A complete draft of a Mercadona ticket paid by `payerId`. */
function draft(payerId: string, overrides: Record<string, unknown> = {}): ExpenseDraft {
  return {
    kind: 'expense',
    title: 'Compra Mercadona',
    merchant: 'Mercadona',
    category: 'groceries',
    date: '2026-01-05',
    amount: 1234,
    currency: 'EUR',
    payerId,
    items: [
      {
        title: 'Pollo 2 kg',
        amount: 1234,
        memberIds: [payerId],
        qty: 2,
        unit: 'kg',
        field: { source: 'ticket', note: 'del ticket' },
      },
    ],
    tax: 0,
    tip: 0,
    memberIds: [payerId],
    note: '',
    fields: {
      amount: { source: 'ticket' },
      payerId: { source: 'memoria', confidence: 0.8, note: '4 de las últimas 5 veces' },
    },
    ticketId: null,
    attachmentIds: [],
    ...overrides,
  } as ExpenseDraft;
}

async function postMessage(
  app: TestApp,
  groupId: string,
  authorId: string,
  text: string,
  extra: Record<string, unknown> = {},
): Promise<ChatMessage> {
  const res = await http(app, 'POST', `/api/groups/${groupId}/chat`, {
    authorId,
    text,
    ...extra,
  });
  assert.equal(res.status, 201, `enviar mensaje: ${res.text}`);
  return res.json as ChatMessage;
}

async function reply(
  app: TestApp,
  groupId: string,
  messageId: string,
  body: Record<string, unknown>,
): Promise<ChatMessage> {
  const res = await http(app, 'POST', `/api/groups/${groupId}/chat/${messageId}/reply`, body);
  assert.equal(res.status, 201, `responder: ${res.text}`);
  return res.json as ChatMessage;
}

describe('chat del asistente', () => {
  let app: TestApp;
  let push: PushService & { batches: PushMessage[][] };

  before(async () => {
    push = fakePush();
    app = await startApp({ pushService: push });
  });

  after(async () => {
    await app.close();
  });

  it('guarda un mensaje pendiente y lo lista por conversación', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0];
    const anaId = ana?.id as string;

    const res = await http(app, 'POST', `/api/groups/${groupId}/chat`, {
      authorId: anaId,
      text: '  Apunta la compra del mercado  ',
    });
    assert.equal(res.status, 201, res.text);
    const message = res.json as ChatMessage;
    assert.equal(message.groupId, groupId);
    assert.equal(message.conversationId, anaId);
    assert.equal(message.role, 'user');
    assert.equal(message.authorId, anaId);
    assert.equal(message.text, 'Apunta la compra del mercado');
    assert.deepEqual(message.attachmentIds, []);
    assert.deepEqual(message.drafts, []);
    assert.equal(message.status, 'pending');
    assert.equal(message.replyTo, null);
    assert.deepEqual(message.transactionIds, []);
    assert.match(message.id, /^[A-Za-z0-9_-]{12}$/);
    assert.ok(!Number.isNaN(Date.parse(message.createdAt)));

    const byConversation = await http(
      app,
      'GET',
      `/api/groups/${groupId}/chat?conversation=${anaId}`,
    );
    assert.equal(byConversation.status, 200, byConversation.text);
    assert.deepEqual(byConversation.json, [message]);

    // Without `conversation`, every conversation of the group is listed.
    const all = await http(app, 'GET', `/api/groups/${groupId}/chat`);
    assert.equal(all.status, 200, all.text);
    assert.deepEqual(all.json, [message]);

    const unknown = await http(
      app,
      'GET',
      `/api/groups/${groupId}/chat?conversation=${'x'.repeat(12)}`,
    );
    assert.equal(unknown.status, 400, unknown.text);

    const badLimit = await http(app, 'GET', `/api/groups/${groupId}/chat?limit=201`);
    assert.equal(badLimit.status, 400, badLimit.text);

    // The write bumps the version, and chat leaves no trace in the activity log.
    const bumped = await snapshotOf(app, groupId);
    assert.equal(bumped.group.version, created.group.version + 1);
    const activity = await http(app, 'GET', `/api/groups/${groupId}/activity`);
    assert.equal(activity.status, 200, activity.text);
    const page = activity.json as ActivityPage;
    assert.ok(!page.items.some((entry) => entry.kind === 'chat.message'));
  });

  it('pide texto o una foto y valida los adjuntos del grupo', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0];
    const anaId = ana?.id as string;

    const empty = await http(app, 'POST', `/api/groups/${groupId}/chat`, {
      authorId: anaId,
      text: '   ',
    });
    assert.equal(empty.status, 400, empty.text);
    assert.equal(errorOf(empty).details?.length, 1);

    const long = await http(app, 'POST', `/api/groups/${groupId}/chat`, {
      authorId: anaId,
      text: 'x'.repeat(4001),
    });
    assert.equal(long.status, 400, long.text);

    const unknownAuthor = await http(app, 'POST', `/api/groups/${groupId}/chat`, {
      authorId: 'no-soy-del-grupo',
      text: 'hola',
    });
    assert.equal(unknownAuthor.status, 400, unknownAuthor.text);

    const attachment = await uploadAttachment(app, groupId);
    const onlyPhoto = await http(app, 'POST', `/api/groups/${groupId}/chat`, {
      authorId: anaId,
      text: '',
      attachmentIds: [attachment.id],
    });
    assert.equal(onlyPhoto.status, 201, onlyPhoto.text);
    assert.deepEqual((onlyPhoto.json as ChatMessage).attachmentIds, [attachment.id]);

    // An attachment of another group cannot be used.
    const other = await createGroup(app);
    const foreign = await uploadAttachment(app, other.group.id);
    const wrongGroup = await http(app, 'POST', `/api/groups/${groupId}/chat`, {
      authorId: anaId,
      text: 'mira',
      attachmentIds: [foreign.id],
    });
    assert.equal(wrongGroup.status, 400, wrongGroup.text);

    const unknownAttachment = await http(app, 'POST', `/api/groups/${groupId}/chat`, {
      authorId: anaId,
      text: 'mira',
      attachmentIds: ['nope'],
    });
    assert.equal(unknownAttachment.status, 400, unknownAttachment.text);
  });

  it('responde, marca el mensaje como contestado y guarda los borradores', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0];
    const anaId = ana?.id as string;
    const question = await postMessage(app, groupId, anaId, '¿Cuánto suele costar el pollo?');

    const answer = await http(
      app,
      'POST',
      `/api/groups/${groupId}/chat/${question.id}/reply`,
      {
        text: 'Suelen ser 12 € por 2 kg en Mercadona.',
        drafts: [draft(anaId)],
      },
    );
    assert.equal(answer.status, 201, answer.text);
    const replyMessage = answer.json as ChatMessage;
    assert.equal(replyMessage.groupId, groupId);
    assert.equal(replyMessage.conversationId, anaId);
    assert.equal(replyMessage.role, 'assistant');
    assert.equal(replyMessage.authorId, null);
    assert.equal(replyMessage.status, 'answered');
    assert.equal(replyMessage.replyTo, question.id);
    assert.deepEqual(replyMessage.drafts, [draft(anaId)]);
    assert.deepEqual(replyMessage.transactionIds, []);

    const conversation = await http(
      app,
      'GET',
      `/api/groups/${groupId}/chat?conversation=${anaId}`,
    );
    assert.equal(conversation.status, 200, conversation.text);
    const messages = conversation.json as ChatMessage[];
    assert.equal(messages.length, 2);
    assert.equal(messages[0]?.id, question.id);
    assert.equal(messages[0]?.status, 'answered');
    assert.equal(messages[1]?.id, replyMessage.id);

    const pending = await http(app, 'GET', `/api/groups/${groupId}/chat/pending`);
    assert.equal(pending.status, 200, pending.text);
    assert.deepEqual(pending.json, []);

    // Two writes (question + answer): one bump each.
    const bumped = await snapshotOf(app, groupId);
    assert.equal(bumped.group.version, created.group.version + 2);

    // An assistant message cannot be answered again.
    const again = await http(
      app,
      'POST',
      `/api/groups/${groupId}/chat/${replyMessage.id}/reply`,
      { text: 'otra vez' },
    );
    assert.equal(again.status, 400, again.text);
  });

  it('marca el mensaje como fallido con error: true', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const anaId = created.group.members[0]?.id as string;
    const question = await postMessage(app, groupId, anaId, 'no sé qué es esto');

    const answer = await http(
      app,
      'POST',
      `/api/groups/${groupId}/chat/${question.id}/reply`,
      { text: 'No he podido leer el ticket, prueba con otra foto.', error: true },
    );
    assert.equal(answer.status, 201, answer.text);
    assert.equal((answer.json as ChatMessage).status, 'answered');

    const listed = await http(app, 'GET', `/api/groups/${groupId}/chat/pending`);
    assert.deepEqual(listed.json, []);

    const conversation = await http(
      app,
      'GET',
      `/api/groups/${groupId}/chat?conversation=${anaId}`,
    );
    const messages = conversation.json as ChatMessage[];
    assert.equal(messages[0]?.status, 'error');
  });

  it('pending lista las conversaciones de todos, de la más antigua a la más nueva', async () => {
    const created = await createGroup(app, ['Ana', 'Luis', 'Marta']);
    const groupId = created.group.id;
    const [ana, luis, marta] = created.group.members;
    const anaId = ana?.id as string;
    const luisId = luis?.id as string;
    const martaId = marta?.id as string;

    const first = await postMessage(app, groupId, anaId, 'primero');
    const second = await postMessage(app, groupId, luisId, 'segundo');
    const third = await postMessage(app, groupId, martaId, 'tercero');

    const pending = await http(app, 'GET', `/api/groups/${groupId}/chat/pending`);
    assert.equal(pending.status, 200, pending.text);
    const waiting = pending.json as ChatMessage[];
    assert.deepEqual(
      waiting.map((message) => message.id),
      [first.id, second.id, third.id],
    );
    assert.deepEqual(
      waiting.map((message) => message.conversationId),
      [anaId, luisId, martaId],
    );

    await reply(app, groupId, second.id, { text: 'contestado' });
    const afterReply = await http(app, 'GET', `/api/groups/${groupId}/chat/pending`);
    const remaining = afterReply.json as ChatMessage[];
    assert.deepEqual(
      remaining.map((message) => message.id),
      [first.id, third.id],
    );
  });

  it('pagina con after y limit, siempre del más antiguo al más nuevo', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const anaId = created.group.members[0]?.id as string;
    const first = await postMessage(app, groupId, anaId, 'uno');
    const second = await postMessage(app, groupId, anaId, 'dos');
    const third = await postMessage(app, groupId, anaId, 'tres');

    const page = await http(app, 'GET', `/api/groups/${groupId}/chat?limit=2`);
    assert.equal(page.status, 200, page.text);
    assert.deepEqual(
      (page.json as ChatMessage[]).map((message) => message.id),
      [first.id, second.id],
    );

    const rest = await http(
      app,
      'GET',
      `/api/groups/${groupId}/chat?after=${encodeURIComponent(second.createdAt)}`,
    );
    assert.equal(rest.status, 200, rest.text);
    assert.deepEqual(
      (rest.json as ChatMessage[]).map((message) => message.id),
      [third.id],
    );

    const badAfter = await http(app, 'GET', `/api/groups/${groupId}/chat?after=ayer`);
    assert.equal(badAfter.status, 400, badAfter.text);
  });

  it('valida los borradores de la respuesta', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0];
    const anaId = ana?.id as string;
    const question = await postMessage(app, groupId, anaId, 'apunta esto');

    async function attempt(body: Record<string, unknown>): Promise<HttpResponse> {
      return http(app, 'POST', `/api/groups/${groupId}/chat/${question.id}/reply`, body);
    }

    const noText = await attempt({ text: '   ' });
    assert.equal(noText.status, 400, noText.text);

    const badError = await attempt({ text: 'hola', error: 'sí' });
    assert.equal(badError.status, 400, badError.text);

    const tooMany = await attempt({
      text: 'muchos',
      drafts: Array.from({ length: 11 }, () => draft(anaId)),
    });
    assert.equal(tooMany.status, 400, tooMany.text);

    const unknownPayer = await attempt({
      text: 'paga otro',
      drafts: [draft(anaId, { payerId: 'otro' })],
    });
    assert.equal(unknownPayer.status, 400, unknownPayer.text);

    const unknownMemberInItem = await attempt({
      text: 'comparte otro',
      drafts: [
        draft(anaId, {
          items: [{ title: 'Pollo', amount: 100, memberIds: ['otro'] }],
        }),
      ],
    });
    assert.equal(unknownMemberInItem.status, 400, unknownMemberInItem.text);

    const cents = await attempt({
      text: 'importe raro',
      drafts: [draft(anaId, { amount: 12.5 })],
    });
    assert.equal(cents.status, 400, cents.text);

    const confidence = await attempt({
      text: 'confianza rara',
      drafts: [draft(anaId, { fields: { amount: { source: 'memoria', confidence: 1.5 } } })],
    });
    assert.equal(confidence.status, 400, confidence.text);

    const source = await attempt({
      text: 'origen raro',
      drafts: [draft(anaId, { fields: { amount: { source: 'inventado' } } })],
    });
    assert.equal(source.status, 400, source.text);

    const kind = await attempt({ text: 'tipo raro', drafts: [draft(anaId, { kind: 'transfer' })] });
    assert.equal(kind.status, 400, kind.text);

    const currency = await attempt({
      text: 'moneda rara',
      drafts: [draft(anaId, { currency: 'euro' })],
    });
    assert.equal(currency.status, 400, currency.text);

    const date = await attempt({
      text: 'fecha rara',
      drafts: [draft(anaId, { date: '05/01/2026' })],
    });
    assert.equal(date.status, 400, date.text);

    const nullablePayer = await attempt({
      text: 'sin pagador',
      drafts: [draft(anaId, { payerId: null, amount: null })],
    });
    assert.equal(nullablePayer.status, 201, nullablePayer.text);
    const saved = nullablePayer.json as ChatMessage;
    assert.equal(saved.drafts.length, 1);
    assert.equal(saved.drafts[0]?.payerId, null);
    assert.equal(saved.drafts[0]?.amount, null);
    assert.equal(saved.drafts[0]?.currency, 'EUR');
  });

  it('deja leer con el enlace de solo lectura y responde 403 a sus escrituras', async () => {
    const created = await createGroup(app);
    const ownerToken = created.group.id;
    const readToken = created.group.readToken as string;
    const anaId = created.group.members[0]?.id as string;
    const question = await postMessage(app, ownerToken, anaId, 'hola');

    const read = await http(app, 'GET', `/api/groups/${readToken}/chat`);
    assert.equal(read.status, 200, read.text);
    const messages = read.json as ChatMessage[];
    assert.equal(messages[0]?.groupId, readToken, 'los mensajes se enmascaran con el token usado');

    const pending = await http(app, 'GET', `/api/groups/${readToken}/chat/pending`);
    assert.equal(pending.status, 200, pending.text);

    const write = await http(app, 'POST', `/api/groups/${readToken}/chat`, {
      authorId: anaId,
      text: 'no debería',
    });
    assert.equal(write.status, 403, write.text);
    assert.equal(errorOf(write).error, READ_ONLY);

    const answer = await http(
      app,
      'POST',
      `/api/groups/${readToken}/chat/${question.id}/reply`,
      { text: 'no debería' },
    );
    assert.equal(answer.status, 403, answer.text);

    const patch = await http(app, 'PATCH', `/api/groups/${readToken}/chat/${question.id}`, {
      transactionIds: [],
    });
    assert.equal(patch.status, 403, patch.text);
  });

  it('responde 409 a cualquier escritura en un grupo archivado', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const anaId = created.group.members[0]?.id as string;
    const question = await postMessage(app, groupId, anaId, 'hola');
    const archived = await http(app, 'PATCH', `/api/groups/${groupId}`, { archived: true });
    assert.equal(archived.status, 200, archived.text);

    const write = await http(app, 'POST', `/api/groups/${groupId}/chat`, {
      authorId: anaId,
      text: 'no debería',
    });
    assert.equal(write.status, 409, write.text);
    assert.equal(errorOf(write).error, ARCHIVED);

    const answer = await http(
      app,
      'POST',
      `/api/groups/${groupId}/chat/${question.id}/reply`,
      { text: 'no debería' },
    );
    assert.equal(answer.status, 409, answer.text);

    const patch = await http(app, 'PATCH', `/api/groups/${groupId}/chat/${question.id}`, {
      transactionIds: [],
    });
    assert.equal(patch.status, 409, patch.text);
  });

  it('manda el push solo a los dispositivos del dueño de la conversación', async () => {
    const created = await createGroup(app, ['Ana', 'Luis']);
    const groupId = created.group.id;
    const ana = created.group.members[0];
    const luis = created.group.members[1];
    const anaId = ana?.id as string;
    const luisId = luis?.id as string;

    const anaDevice = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]';
    const luisDevice = 'ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]';
    for (const [token, memberId] of [
      [anaDevice, anaId],
      [luisDevice, luisId],
    ] as const) {
      const res = await http(app, 'POST', `/api/groups/${groupId}/devices`, {
        token,
        memberId,
        platform: 'ios',
      });
      assert.equal(res.status, 204, res.text);
    }

    const question = await postMessage(app, groupId, anaId, '¿quién paga el pollo?');
    const batchesBefore = push.batches.length;
    const longAnswer = `${'M'.repeat(140)}final`;
    const answer = await http(
      app,
      'POST',
      `/api/groups/${groupId}/chat/${question.id}/reply`,
      { text: longAnswer },
    );
    assert.equal(answer.status, 201, answer.text);

    assert.equal(push.batches.length, batchesBefore + 1, 'solo el push de la respuesta');
    const batch = push.batches.at(-1) ?? [];
    assert.equal(batch.length, 1, 'solo el dispositivo de Ana');
    assert.equal(batch[0]?.to, anaDevice);
    assert.equal(batch[0]?.title, '🏖️ Viaje a Cádiz');
    assert.equal(batch[0]?.body, longAnswer.slice(0, 120));
    assert.equal(batch[0]?.data?.groupId, groupId);
  });

  it('guarda en el mensaje los movimientos que salieron de un borrador', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const anaId = created.group.members[0]?.id as string;
    const question = await postMessage(app, groupId, anaId, 'apunta el pollo');
    const answer = await reply(app, groupId, question.id, {
      text: 'Listo, confirma el borrador.',
      drafts: [draft(anaId)],
    });

    const txRes = await http(
      app,
      'POST',
      `/api/groups/${groupId}/transactions`,
      expense(anaId, 1234, '2026-01-05', { title: 'Mercadona' }),
    );
    assert.equal(txRes.status, 201, txRes.text);
    const transaction = txRes.json as Transaction;

    const patched = await http(app, 'PATCH', `/api/groups/${groupId}/chat/${answer.id}`, {
      transactionIds: [transaction.id],
    });
    assert.equal(patched.status, 200, patched.text);
    const saved = patched.json as ChatMessage;
    assert.deepEqual(saved.transactionIds, [transaction.id]);
    assert.equal(saved.id, answer.id);

    const missing = await http(app, 'PATCH', `/api/groups/${groupId}/chat/${answer.id}`, {});
    assert.equal(missing.status, 400, missing.text);

    const unknown = await http(app, 'PATCH', `/api/groups/${groupId}/chat/${answer.id}`, {
      transactionIds: ['no-existe'],
    });
    assert.equal(unknown.status, 400, unknown.text);

    // A movement of another group is not accepted either.
    const other = await createGroup(app);
    const otherTx = await http(
      app,
      'POST',
      `/api/groups/${other.group.id}/transactions`,
      expense(other.group.members[0]?.id as string, 500, '2026-01-06'),
    );
    const otherId = (otherTx.json as Transaction).id;
    const foreign = await http(app, 'PATCH', `/api/groups/${groupId}/chat/${answer.id}`, {
      transactionIds: [otherId],
    });
    assert.equal(foreign.status, 400, foreign.text);

    const notFound = await http(app, 'PATCH', `/api/groups/${groupId}/chat/no-existe`, {
      transactionIds: [],
    });
    assert.equal(notFound.status, 404, notFound.text);

    const unknownReply = await http(
      app,
      'POST',
      `/api/groups/${groupId}/chat/no-existe/reply`,
      { text: 'hola' },
    );
    assert.equal(unknownReply.status, 404, unknownReply.text);

    const wrongMethod = await http(app, 'GET', `/api/groups/${groupId}/chat/${answer.id}`);
    assert.equal(wrongMethod.status, 405, wrongMethod.text);
  });

  it('borra las conversaciones al borrar el grupo', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'cuadra-chat-cascade-'));
    const own = await startApp({ dataDir });
    try {
      const created = await createGroup(own);
      const groupId = created.group.id;
      const anaId = created.group.members[0]?.id as string;
      await postMessage(own, groupId, anaId, 'se va con el grupo');

      const removed = await http(own, 'DELETE', `/api/groups/${groupId}`);
      assert.equal(removed.status, 204, removed.text);
    } finally {
      await own.close();
    }

    const db = openDatabase(dataDir);
    try {
      const rows = db.prepare('SELECT COUNT(*) AS total FROM chat_messages').all() as unknown as {
        total: number;
      }[];
      assert.equal(Number(rows[0]?.total), 0);
    } finally {
      db.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('publica cada mensaje por SSE con la versión del grupo', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const anaId = created.group.members[0]?.id as string;
    const controller = new AbortController();
    try {
      const events = await fetch(`${app.base}/api/groups/${groupId}/events`, {
        signal: controller.signal,
      });
      assert.equal(events.status, 200);
      const reader = events.body?.getReader();
      assert.ok(reader, 'el SSE no tiene cuerpo');
      const decoder = new TextDecoder();
      const initial = await reader.read();
      assert.match(decoder.decode(initial.value), /event: version/);

      const message = await postMessage(app, groupId, anaId, 'hola');
      assert.ok(message.id);

      let timer: NodeJS.Timeout | undefined;
      const next = await Promise.race([
        reader.read(),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 2000);
        }),
      ]);
      if (timer) clearTimeout(timer);
      assert.ok(next, 'el SSE no publicó el mensaje');
      const chunk = decoder.decode(next.value);
      assert.match(chunk, /event: version/);
      assert.match(chunk, new RegExp(`"version":${created.group.version + 1}`));
      await reader.cancel().catch(() => undefined);
    } finally {
      controller.abort();
    }
  });

  it('guarda el desglose del borrador tal cual, con sus orígenes', async () => {
    const created = await createGroup(app);
    const groupId = created.group.id;
    const ana = created.group.members[0];
    const anaId = ana?.id as string;
    const question = await postMessage(app, groupId, anaId, 'apunta el ticket');

    const items: ReceiptItem[] = [
      { title: 'Pollo 2 kg', amount: 1200, memberIds: [anaId], qty: 2, unit: 'kg' },
      { title: 'Pan', amount: 150, memberIds: [anaId] },
    ];

    const saved = await reply(app, groupId, question.id, {
      text: 'Tengo dos líneas.',
      drafts: [draft(anaId, { amount: 1350, items })],
    });
    assert.equal(saved.drafts[0]?.items.length, 2);
    assert.deepEqual(saved.drafts[0]?.items[1], {
      title: 'Pan',
      amount: 150,
      memberIds: [anaId],
    });
  });
});
