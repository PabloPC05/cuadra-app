// The assistant chat of the app and the purchase memory through the MCP: the seven tools
// against a real API, and the Claude Code channel announcing a new chat message once.
// The harness (fake rates, temp dirs, in-memory client) lives in testing.ts.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createApp } from '../server/app.ts';
import type { ChatMessage, ExpenseDraft } from '../shared/types.ts';
import { createCuadraMcpServer } from './server.ts';
import type { CapturedNotice } from './testing.ts';
import { TINY_PNG, fakeRatesService, newGroup, noticeContent, setup, waitFor } from './testing.ts';

// ------------------------------------------------------------------- helpers

interface ChatPayload {
  id: string;
  conversationName: string | null;
  authorName: string | null;
  text: string;
  status: string;
  drafts: number;
  photos: { id: string; url: string }[];
}

interface GroupIds {
  id: string;
  ids: Record<string, string>;
}

/** A group created straight against the API, with its member ids by name. */
async function rawGroup(base: string, name: string, members: string[]): Promise<GroupIds> {
  const response = await fetch(`${base}/api/groups`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, currency: 'EUR', members }),
  });
  assert.equal(response.status, 201);
  const snapshot = (await response.json()) as {
    group: { id: string; members: { id: string; name: string }[] };
  };
  const ids: Record<string, string> = {};
  for (const member of snapshot.group.members) ids[member.name] = member.id;
  return { id: snapshot.group.id, ids };
}

/** POST /chat as a member: what the app does when someone writes to the assistant. */
async function postChat(
  base: string,
  groupId: string,
  body: { authorId: string; text: string; attachmentIds?: string[] },
): Promise<ChatMessage> {
  const response = await fetch(`${base}/api/groups/${groupId}/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 201, `POST /chat respondió ${response.status}`);
  return (await response.json()) as ChatMessage;
}

/** Uploads the smallest PNG and returns its attachment id. */
async function uploadPng(base: string, groupId: string): Promise<string> {
  const response = await fetch(`${base}/api/groups/${groupId}/attachments`, {
    method: 'POST',
    headers: { 'content-type': 'image/png' },
    body: TINY_PNG,
  });
  assert.equal(response.status, 201, `POST /attachments respondió ${response.status}`);
  const attachment = (await response.json()) as { id: string };
  return attachment.id;
}

/** The drafts one of our tools sent, read back from the API. */
async function storedMessages(base: string, groupId: string): Promise<ChatMessage[]> {
  const response = await fetch(`${base}/api/groups/${groupId}/chat?limit=100`);
  assert.equal(response.status, 200);
  return (await response.json()) as ChatMessage[];
}

/**
 * The app formats money with a no-break space before the symbol ("44,70 €"); the assertions
 * read the text with a normal one.
 */
function plain(text: string): string {
  return text.replace(/\u00a0/g, ' ');
}

const DRAFT_FIELDS = {
  title: { source: 'ticket' },
  merchant: { source: 'ticket' },
  amount: { source: 'ticket' },
  payerId: { source: 'usuario' },
  memberIds: { source: 'memoria', confidence: 0.8, note: '4 de las últimas 5 veces' },
};

/** A draft the assistant sends: names, not ids, and its provenance. */
function draft(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: 'Compra Mercadona',
    merchant: 'Mercadona',
    amount: '44,70',
    payerId: 'Irene',
    memberIds: ['Irene', 'Dani'],
    fields: DRAFT_FIELDS,
    ...overrides,
  };
}

interface ChannelHarness {
  client: Client;
  notices: CapturedNotice[];
  close(): Promise<void>;
}

/** A real API on a random port with a temporary data directory. */
async function startApi(t: TestContext): Promise<{ base: string }> {
  const dataDir = mkdtempSync(join(tmpdir(), 'cuadra-chat-api-'));
  const api: Server = createApp({ dataDir, ratesService: fakeRatesService(), pushService: null });
  await new Promise<void>((resolve) => {
    api.listen(0, '127.0.0.1', () => resolve());
  });
  const address = api.address();
  if (address === null || typeof address === 'string') throw new Error('La API no tiene puerto');
  t.after(async () => {
    api.closeAllConnections();
    await new Promise<void>((resolve) => {
      api.close(() => resolve());
    });
    rmSync(dataDir, { recursive: true, force: true });
  });
  return { base: `http://127.0.0.1:${(address as AddressInfo).port}` };
}

/** The stdio server (channel on) with an in-memory client that captures its notices. */
async function startChannel(
  t: TestContext,
  options: { base: string; registryFile: string; watchSeconds: number; chatAll?: boolean },
): Promise<ChannelHarness> {
  const mcp = createCuadraMcpServer({
    baseUrl: options.base,
    registryFile: options.registryFile,
    channel: true,
    watchSeconds: options.watchSeconds,
    ...(options.chatAll === undefined ? {} : { chatAll: options.chatAll }),
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const notices: CapturedNotice[] = [];
  const client = new Client({ name: 'cuadra-chat-channel', version: '1.0.0' }, { capabilities: {} });
  client.fallbackNotificationHandler = async (notification) => {
    notices.push({
      method: notification.method,
      params: (notification.params ?? {}) as Record<string, unknown>,
    });
  };
  await Promise.all([mcp.connect(serverTransport), client.connect(clientTransport)]);

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    try {
      await client.close();
      await mcp.close();
    } catch {
      // Already closed by the test: the watcher is stopped all the same.
    }
  };
  t.after(close);
  return { client, notices, close };
}

interface RegistryRow {
  id: string;
  name: string;
  me?: string;
  seenChat?: string[];
}

function readRegistry(file: string): RegistryRow[] {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as RegistryRow[];
  } catch {
    return [];
  }
}

// --------------------------------------------------------------------- tools

test('tools/list anuncia las herramientas del chat y de la memoria', async (t) => {
  const env = await setup(t);
  const tools = await env.tools();
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  for (const name of [
    'list_chat_pending',
    'get_chat_message',
    'reply_chat',
    'mark_chat_error',
    'memory_prices',
    'memory_patterns',
    'memory_suggest',
  ]) {
    assert.ok(byName.has(name), `falta la herramienta ${name}`);
  }
  for (const name of ['list_chat_pending', 'get_chat_message', 'memory_prices', 'memory_patterns', 'memory_suggest']) {
    assert.equal(byName.get(name)?.readOnlyHint, true, `${name} debe ser de solo lectura`);
  }
  assert.equal(byName.get('reply_chat')?.readOnlyHint, false);
  assert.equal(byName.get('reply_chat')?.destructiveHint, false);
  assert.match(byName.get('reply_chat')?.description ?? '', /drafts|source/);

  // Las instrucciones explican el flujo del chat y de la memoria.
  const instructions = env.client.getInstructions() ?? '';
  assert.match(instructions, /list_chat_pending/);
  assert.match(instructions, /get_chat_message/);
  assert.match(instructions, /reply_chat/);
  assert.match(instructions, /never creates\s+expenses/);
});

test('list_chat_pending y get_chat_message leen lo que escribió la persona', async (t) => {
  const env = await setup(t);
  const group = await newGroup(env, { name: 'Piso Lavapiés', members: ['Irene', 'Dani'] });
  const created = await fetch(`${env.base}/api/groups/${group}`, { method: 'GET' });
  const snapshot = (await created.json()) as { group: { members: { id: string; name: string }[] } };
  const irene = snapshot.group.members.find((member) => member.name === 'Irene')?.id as string;

  const empty = await env.call('list_chat_pending', {});
  assert.match(plain(empty.text), /No hay mensajes pendientes de contestar en tus grupos/);

  const message = await postChat(env.base, group, {
    authorId: irene,
    text: 'el pollo es para los 4, la cerveza para Dani',
  });

  const pending = await env.call('list_chat_pending', {});
  assert.match(plain(pending.text), /Mensajes esperando respuesta \(1\)/);
  assert.match(plain(pending.text), /«Piso Lavapiés» · Irene · «el pollo es para los 4, la cerveza para Dani»/);
  const rows = pending.structured?.messages as ChatPayload[];
  assert.equal(rows[0]?.id, message.id);
  assert.equal(rows[0]?.authorName, 'Irene');
  assert.equal(rows[0]?.conversationName, 'Irene');

  const one = await env.call('get_chat_message', { group: 'piso lavapiés', message_id: message.id.slice(0, 5) });
  assert.equal(one.isError, false, one.text);
  assert.match(plain(one.text), /Mensaje de Irene en «Piso Lavapiés» · pendiente/);
  assert.match(plain(one.text), /«el pollo es para los 4, la cerveza para Dani»/);
  assert.match(plain(one.text), /No trae fotos/);
});

test('get_chat_message devuelve las fotos del mensaje como contenido de imagen', async (t) => {
  const env = await setup(t);
  const group = await newGroup(env, { name: 'Piso Lavapiés', members: ['Irene', 'Dani'] });
  const snapshot = (await (await fetch(`${env.base}/api/groups/${group}`)).json()) as {
    group: { members: { id: string; name: string }[] };
  };
  const irene = snapshot.group.members.find((member) => member.name === 'Irene')?.id as string;
  const attachmentId = await uploadPng(env.base, group);
  const message = await postChat(env.base, group, {
    authorId: irene,
    text: '¿me lo apuntas?',
    attachmentIds: [attachmentId],
  });

  const raw = await env.client.callTool({
    name: 'get_chat_message',
    arguments: { group, message_id: message.id },
  });
  const items = (Array.isArray(raw.content) ? raw.content : []) as {
    type: string;
    text?: string;
    data?: string;
    mimeType?: string;
  }[];
  const text = items
    .filter((item) => item.type === 'text')
    .map((item) => item.text ?? '')
    .join('\n');
  assert.match(text, /Trae 1 foto/);
  assert.match(text, /Las fotos van adjuntas como imágenes/);

  const image = items.find((item) => item.type === 'image');
  assert.ok(image, 'get_chat_message debe devolver la foto como imagen');
  assert.equal(image.mimeType, 'image/png');
  assert.equal(image.data, Buffer.from(TINY_PNG).toString('base64'));
  const structured = raw.structuredContent as Record<string, unknown> | undefined;
  assert.equal(structured?.imageIncluded, true);

  const listing = await env.call('list_chat_pending', { group });
  const payload = (listing.structured?.messages as ChatPayload[])[0];
  assert.equal(payload?.photos.length, 1);
  assert.match(payload?.photos[0]?.url ?? '', /\/api\/groups\/.+\/attachments\//);
});

test('reply_chat deja la propuesta con borradores y el mensaje queda contestado', async (t) => {
  const env = await setup(t);
  const group = await newGroup(env, { name: 'Piso Lavapiés', members: ['Irene', 'Dani', 'Marta'] });
  const snapshot = (await (await fetch(`${env.base}/api/groups/${group}`)).json()) as {
    group: { members: { id: string; name: string }[] };
  };
  const irene = snapshot.group.members.find((member) => member.name === 'Irene')?.id as string;
  const dani = snapshot.group.members.find((member) => member.name === 'Dani')?.id as string;
  const message = await postChat(env.base, group, { authorId: irene, text: 'la compra de Mercadona' });

  const answered = await env.call('reply_chat', {
    group,
    message_id: message.id,
    text: 'Te propongo: Compra Mercadona 44,70 €, pagó Irene; pollo para los 4 (recordado, 80 %)',
    drafts: [draft()],
  });
  assert.equal(answered.isError, false, answered.text);
  assert.match(plain(answered.text), /Respuesta enviada a Irene en «Piso Lavapiés»/);
  assert.match(plain(answered.text), /· Compra Mercadona · 44,70 € · pagó Irene · para Irene y Dani/);
  assert.match(plain(answered.text), /No he apuntado ningún gasto/);
  assert.equal((answered.structured?.answered as boolean), true);

  // El mensaje ya no espera respuesta y el servidor guardó el borrador con ids y orígenes.
  const pending = await env.call('list_chat_pending', { group });
  assert.match(plain(pending.text), /No hay mensajes pendientes de contestar en «Piso Lavapiés»/);
  const messages = await storedMessages(env.base, group);
  const reply = messages.find((entry) => entry.role === 'assistant');
  const saved = reply?.drafts[0] as ExpenseDraft;
  assert.equal(saved.amount, 4470);
  assert.equal(saved.payerId, irene);
  assert.deepEqual(saved.memberIds, [irene, dani]);
  assert.equal(saved.fields.payerId?.source, 'usuario');
  assert.equal(saved.fields.memberIds?.confidence, 0.8);

  // Contestar dos veces es un error que se puede leer.
  const twice = await env.call('reply_chat', { group, message_id: message.id, text: 'otra vez' });
  assert.equal(twice.isError, true);
  assert.match(plain(twice.text), /ya está contestado/);
});

test('reply_chat rechaza los borradores con campos sin origen', async (t) => {
  const env = await setup(t);
  const group = await newGroup(env, { name: 'Piso Lavapiés', members: ['Irene', 'Dani'] });
  const snapshot = (await (await fetch(`${env.base}/api/groups/${group}`)).json()) as {
    group: { members: { id: string; name: string }[] };
  };
  const irene = snapshot.group.members.find((member) => member.name === 'Irene')?.id as string;
  const message = await postChat(env.base, group, { authorId: irene, text: 'la compra' });

  const rejected = await env.call('reply_chat', {
    group,
    message_id: message.id,
    text: 'Te propongo algo',
    drafts: [draft({ fields: { title: { source: 'ticket' } } })],
  });
  assert.equal(rejected.isError, true);
  assert.match(plain(rejected.text), /le falta el origen de «merchant», «amount», «payerId» y «memberIds»/);

  const unknownSource = await env.call('reply_chat', {
    group,
    message_id: message.id,
    text: 'Te propongo algo',
    drafts: [draft({ fields: { ...DRAFT_FIELDS, amount: { source: 'inventado' } } })],
  });
  assert.equal(unknownSource.isError, true);
  // El esquema del tool ya solo admite los cinco orígenes.
  assert.match(plain(unknownSource.text), /ticket/);

  // Nada se ha contestado: el mensaje sigue pendiente.
  const pending = await env.call('list_chat_pending', { group });
  assert.match(plain(pending.text), /Mensajes esperando respuesta \(1\)/);
});

test('mark_chat_error marca el mensaje con error, con su frase o la de por defecto', async (t) => {
  const env = await setup(t);
  const group = await newGroup(env, { name: 'Piso Lavapiés', members: ['Irene', 'Dani'] });
  const snapshot = (await (await fetch(`${env.base}/api/groups/${group}`)).json()) as {
    group: { members: { id: string; name: string }[] };
  };
  const dani = snapshot.group.members.find((member) => member.name === 'Dani')?.id as string;
  const message = await postChat(env.base, group, { authorId: dani, text: 'no se entiende nada' });

  const failed = await env.call('mark_chat_error', { group, message_id: message.id });
  assert.equal(failed.isError, false, failed.text);
  assert.match(plain(failed.text), /Mensaje marcado con error en «Piso Lavapiés»/);
  const messages = await storedMessages(env.base, group);
  assert.equal(messages[0]?.status, 'error');
  assert.match(messages[1]?.text ?? '', /No he podido con este mensaje/);
  assert.equal((failed.structured?.answered as boolean), false);
});

// ------------------------------------------------------------------- memoria

test('memory_prices, memory_patterns y memory_suggest usan la memoria de compras', async (t) => {
  const env = await setup(t);
  const group = await newGroup(env, { name: 'Piso Lavapiés', members: ['Irene', 'Dani', 'Marta'] });

  for (const date of ['2026-11-01', '2026-11-08', '2026-11-15']) {
    const added = await env.call('add_expense', {
      group,
      title: 'Compra Mercadona',
      amount: '44,70',
      date,
      paid_by: 'Irene',
      items: [{ title: 'Pechuga de pollo 2 kg', amount: '44,70', members: ['Irene', 'Dani'] }],
      as_member: 'Irene',
    });
    assert.equal(added.isError, false, added.text);
  }

  const prices = await env.call('memory_prices', { group, q: 'pollo' });
  assert.equal(prices.isError, false, prices.text);
  assert.match(plain(prices.text), /Precios recordados en «Piso Lavapiés» \(de «pollo»\)/);
  assert.match(plain(prices.text), /«Pechuga de pollo 2 kg»/);
  assert.match(plain(prices.text), /3 veces/);

  const patterns = await env.call('memory_patterns', { group, item: 'pechuga de pollo', author: 'Irene' });
  assert.match(plain(patterns.text), /Quién suele compartir «pechuga de pollo» en «Piso Lavapiés»/);
  assert.match(plain(patterns.text), /solo lo que añadió Irene/);
  assert.match(plain(patterns.text), /de 3 veces \(100 %\)/);

  const suggestion = await env.call('memory_suggest', {
    group,
    merchant: 'Compra Mercadona',
    author: 'Irene',
    items: [{ title: 'pechuga de pollo 2kg' }, { title: 'cerveza x6' }],
  });
  assert.equal(suggestion.isError, false, suggestion.text);
  assert.match(plain(suggestion.text), /Estadísticas de Irene: 3 compras \(suficientes/);
  assert.match(plain(suggestion.text), /Quién paga en Compra Mercadona: Irene 100 %/);
  const structured = suggestion.structured as { authorEnough: boolean; used: string };
  assert.equal(structured.authorEnough, true);
  assert.equal(structured.used, 'autor');

  // Sin autor: las estadísticas del grupo lo dicen.
  const groupWide = await env.call('memory_suggest', {
    group,
    merchant: 'Compra Mercadona',
    items: [{ title: 'pechuga de pollo 2kg' }],
  });
  assert.match(plain(groupWide.text), /Sin autor: estadísticas de todo el grupo/);
  assert.equal((groupWide.structured as { used: string }).used, 'grupo');
});

test('memory_suggest usa como autor al dueño de la conversación del mensaje', async (t) => {
  const env = await setup(t);
  const group = await newGroup(env, { name: 'Piso Lavapiés', members: ['Irene', 'Dani'] });
  const snapshot = (await (await fetch(`${env.base}/api/groups/${group}`)).json()) as {
    group: { members: { id: string; name: string }[] };
  };
  const irene = snapshot.group.members.find((member) => member.name === 'Irene')?.id as string;

  const added = await env.call('add_expense', {
    group,
    title: 'Compra Mercadona',
    amount: '20,00',
    paid_by: 'Irene',
    items: [{ title: 'Pechuga de pollo 2 kg', amount: '20,00', members: ['Irene', 'Dani'] }],
    as_member: 'Irene',
  });
  assert.equal(added.isError, false, added.text);
  const message = await postChat(env.base, group, { authorId: irene, text: 'apunta el pollo' });

  const suggestion = await env.call('memory_suggest', {
    group,
    merchant: 'Compra Mercadona',
    message_id: message.id,
    items: [{ title: 'pechuga de pollo 2kg' }],
  });
  assert.equal(suggestion.isError, false, suggestion.text);
  assert.match(plain(suggestion.text), /Estadísticas de Irene: 1 compra \(pocas/);
  const structured = suggestion.structured as { authorId: string; authorName: string; used: string };
  assert.equal(structured.authorId, irene);
  assert.equal(structured.authorName, 'Irene');
  assert.equal(structured.used, 'grupo');
});

// ------------------------------------------------------------------- channel

test('el canal anuncia un mensaje del chat una sola vez, y solo el de tu conversación', async (t) => {
  const api = await startApi(t);
  const group = await rawGroup(api.base, 'Piso Lavapiés', ['Irene', 'Dani']);
  const registryDir = mkdtempSync(join(tmpdir(), 'cuadra-chat-reg-'));
  const registryFile = join(registryDir, 'groups.json');
  writeFileSync(
    registryFile,
    `${JSON.stringify([{ id: group.id, name: 'Piso Lavapiés', me: group.ids['Irene'] }], null, 2)}\n`,
    'utf8',
  );
  t.after(() => rmSync(registryDir, { recursive: true, force: true }));

  // A message that was already waiting when the server started: not announced.
  const old = await postChat(api.base, group.id, {
    authorId: group.ids['Irene'] as string,
    text: 'mensaje de antes',
  });

  const first = await startChannel(t, { base: api.base, registryFile, watchSeconds: 0.2 });
  assert.deepEqual(first.client.getServerCapabilities()?.experimental, { 'claude/channel': {} });
  await waitFor(
    () => (readRegistry(registryFile)[0]?.seenChat ?? []).includes(old.id),
    'la primera pasada del vigilante',
  );
  assert.equal(first.notices.length, 0, 'lo que ya estaba pendiente no se anuncia');

  // Un mensaje de otra persona no es de esta conversación: no se anuncia.
  await postChat(api.base, group.id, { authorId: group.ids['Dani'] as string, text: 'mensaje de Dani' });
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 400);
  });
  assert.equal(first.notices.length, 0, 'solo se anuncia la conversación de «yo»');

  // El suyo sí, con su nombre, el texto entre comillas y cuántas fotos lleva.
  const attachmentId = await uploadPng(api.base, group.id);
  const fresh = await postChat(api.base, group.id, {
    authorId: group.ids['Irene'] as string,
    text: 'el pollo es para los 4, la cerveza para Dani',
    attachmentIds: [attachmentId],
  });
  await waitFor(() => first.notices.length > 0, 'el aviso del chat');
  const notice = first.notices[0] as CapturedNotice;
  assert.equal(notice.method, 'notifications/claude/channel');
  const content = noticeContent(notice);
  assert.match(content, /^💬 Nuevo mensaje de Irene en «Piso Lavapiés»/);
  assert.match(content, /«el pollo es para los 4, la cerveza para Dani»/);
  assert.match(content, /\(1 foto\)/);
  assert.match(content, /Usa get_chat_message y reply_chat/);

  const meta = notice.params.meta as Record<string, string>;
  assert.deepEqual(Object.keys(meta).sort(), ['group_id', 'message_id', 'photos']);
  assert.equal(meta.group_id, group.id);
  assert.equal(meta.message_id, fresh.id);
  assert.equal(meta.photos, '1');
  for (const [key, value] of Object.entries(meta)) {
    assert.match(key, /^[A-Za-z0-9_]+$/);
    assert.doesNotMatch(value, /pollo|Lavapiés/, `meta.${key} no lleva texto libre`);
  }

  // Una vez, no una por pasada.
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 700);
  });
  assert.equal(first.notices.length, 1);
  assert.ok((readRegistry(registryFile)[0]?.seenChat ?? []).includes(fresh.id));

  // Tras reiniciar, lo ya anunciado no se repite.
  await first.close();
  const second = await startChannel(t, { base: api.base, registryFile, watchSeconds: 0.2 });
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 500);
  });
  assert.equal(second.notices.length, 0, 'un reinicio no repite los avisos');
});

test('con CUADRA_CHAT_ALL se anuncian también las conversaciones de los demás', async (t) => {
  const api = await startApi(t);
  const group = await rawGroup(api.base, 'Piso Lavapiés', ['Irene', 'Dani']);
  const registryDir = mkdtempSync(join(tmpdir(), 'cuadra-chat-all-'));
  const registryFile = join(registryDir, 'groups.json');
  writeFileSync(
    registryFile,
    `${JSON.stringify([{ id: group.id, name: 'Piso Lavapiés', me: group.ids['Irene'] }], null, 2)}\n`,
    'utf8',
  );
  t.after(() => rmSync(registryDir, { recursive: true, force: true }));

  const channel = await startChannel(t, {
    base: api.base,
    registryFile,
    watchSeconds: 0.2,
    chatAll: true,
  });
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 300);
  });

  const dani = await postChat(api.base, group.id, {
    authorId: group.ids['Dani'] as string,
    text: 'apúntame la cena de ayer',
  });
  await waitFor(() => channel.notices.length > 0, 'el aviso de la conversación de Dani');
  assert.match(noticeContent(channel.notices[0] as CapturedNotice), /Nuevo mensaje de Dani/);
  assert.equal((channel.notices[0]?.params.meta as Record<string, string>).message_id, dani.id);
});
