// Tests of the ticket inbox ("bandeja de tickets") and of the Claude Code channel:
// the six ticket tools against a real API, and the watcher that announces new tickets
// over stdio. The harness (fake rates, temp dirs, in-memory client) lives in testing.ts.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import type { Server } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createApp } from '../server/app.ts';
import { createMcpHttpHandler } from './http.ts';
import type { RegistryEntry } from '../core/registry.ts';
import { createCuadraMcpServer } from './server.ts';
import type { CapturedNotice } from './testing.ts';
import {
  TINY_PNG,
  fakeRatesService,
  newGroup,
  noticeContent,
  setup,
  structuredList,
  waitFor,
} from './testing.ts';

// ------------------------------------------------------------------- helpers

/** Mercadona, VERI*FACTU: NIF B12345678, series A-321, 5 Jan 2025, 44.70 €. */
const QR_MERCADONA =
  'https://www2.agenciatributaria.gob.es/wlpl/TIKE-CONT/ValidarQR' +
  '?nif=B12345678&numserie=A-321&fecha=05-01-2025&importe=44.70';

/** Same shop, another series/number: not a duplicate. */
const QR_MERCADONA_2 =
  'https://www2.agenciatributaria.gob.es/wlpl/TIKE-CONT/ValidarQR' +
  '?nif=B12345678&numserie=A-322&fecha=06-12-2025&importe=12.35';

const QR_BAR =
  'https://www2.agenciatributaria.gob.es/wlpl/TIKE-CONT/ValidarQR' +
  '?nif=B87654321&numserie=B-7&fecha=04-12-2025&importe=3.10';

interface TicketPayload {
  id: string;
  status: string;
  amount: number | null;
  date: string | null;
  merchant: string;
  nif: string | null;
  numserie: string | null;
  suggestion: { title: string; category: string } | null;
  hasAttachment: boolean;
  attachmentUrl: string | null;
  uploadedBy: { memberId: string; name: string | null } | null;
  transactionId: string | null;
}

interface TransactionPayload {
  id: string;
  title: string;
  category: string;
  amount: number;
  currency: string;
  date: string;
  receipts: { id: string; url: string }[];
}

function ticketOf(result: { structured?: Record<string, unknown> }): TicketPayload {
  const ticket = result.structured?.ticket as TicketPayload | undefined;
  assert.ok(ticket, 'la herramienta debe devolver el ticket');
  return ticket;
}

function transactionOf(result: { structured?: Record<string, unknown> }): TransactionPayload {
  const tx = result.structured?.transaction as TransactionPayload | undefined;
  assert.ok(tx, 'la herramienta debe devolver el movimiento');
  return tx;
}

/** A tiny PNG on disk, for the "photo of the ticket" tests. */
function pngOnDisk(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'cuadra-tickets-files-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'ticket.png');
  writeFileSync(file, TINY_PNG);
  return file;
}

function readRegistry(file: string): RegistryEntry[] {
  if (!existsSync(file)) return [];
  const raw = readFileSync(file, 'utf8');
  if (raw.trim() === '') return [];
  return JSON.parse(raw) as RegistryEntry[];
}

interface ApiHarness {
  base: string;
}

async function startApi(t: TestContext): Promise<ApiHarness> {
  const dataDir = mkdtempSync(join(tmpdir(), 'cuadra-tickets-api-'));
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

interface ChannelHarness {
  client: Client;
  notices: CapturedNotice[];
  close(): Promise<void>;
}

/** The stdio server (channel on) with an in-memory client that captures its notices. */
async function startChannel(
  t: TestContext,
  options: { base: string; registryFile: string; watchSeconds: number },
): Promise<ChannelHarness> {
  const mcp = createCuadraMcpServer({
    baseUrl: options.base,
    registryFile: options.registryFile,
    channel: true,
    watchSeconds: options.watchSeconds,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const notices: CapturedNotice[] = [];
  const client = new Client({ name: 'cuadra-channel-test', version: '1.0.0' }, { capabilities: {} });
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

/** POST /tickets straight against the API (the watcher test is not the one adding them). */
async function postTicket(
  base: string,
  groupId: string,
  body: Record<string, unknown>,
  authorId?: string,
): Promise<TicketPayload> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (authorId !== undefined) headers['x-cuadra-author'] = authorId;
  const response = await fetch(`${base}/api/groups/${groupId}/tickets`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 201, `POST /tickets respondió ${response.status}`);
  return (await response.json()) as TicketPayload;
}

// --------------------------------------------------------------------- tests

test('tools/list anuncia las herramientas de la bandeja con sus anotaciones', async (t) => {
  const env = await setup(t);
  const tools = await env.tools();
  const names = tools.map((tool) => tool.name);
  for (const name of [
    'list_tickets',
    'get_ticket',
    'add_ticket',
    'resolve_ticket',
    'discard_ticket',
    'parse_ticket_qr',
  ]) {
    assert.ok(names.includes(name), `falta la herramienta ${name}`);
  }

  const readOnly: Record<string, boolean> = {};
  const destructive: Record<string, boolean> = {};
  for (const tool of tools) {
    readOnly[tool.name] = tool.readOnlyHint === true;
    destructive[tool.name] = tool.destructiveHint === true;
    assert.ok(tool.description.length > 20, `descripción pobre en ${tool.name}`);
  }
  assert.equal(readOnly.list_tickets, true);
  assert.equal(readOnly.get_ticket, true);
  assert.equal(readOnly.parse_ticket_qr, true);
  assert.equal(readOnly.add_ticket, false);
  assert.equal(readOnly.resolve_ticket, false);
  assert.equal(destructive.discard_ticket, true);
});

test('add_ticket guarda el ticket del QR y no lo duplica', async (t) => {
  const env = await setup(t);
  const group = await newGroup(env, { name: 'Piso Lavapiés', members: ['Irene', 'Dani'] });

  const added = await env.call('add_ticket', {
    group,
    qr_text: QR_MERCADONA,
    merchant: 'Mercadona',
    as_member: 'Irene',
  });
  assert.equal(added.isError, false, added.text);
  assert.match(added.text, /Ticket guardado en el buzón de «Piso Lavapiés»/);
  const ticket = ticketOf(added);
  assert.equal(ticket.amount, 4470);
  assert.equal(ticket.date, '2025-01-05');
  assert.equal(ticket.nif, 'B12345678');
  assert.equal(ticket.numserie, 'A-321');
  assert.equal(ticket.merchant, 'Mercadona');
  assert.equal(ticket.status, 'pending');
  assert.equal(ticket.hasAttachment, false);
  assert.equal(ticket.uploadedBy?.name, 'Irene');

  const again = await env.call('add_ticket', { group, qr_text: QR_MERCADONA });
  assert.equal(again.isError, false, again.text);
  assert.equal(again.structured?.duplicate, true);
  assert.match(again.text, /ya estaba en el buzón de «Piso Lavapiés»/);
  assert.equal(ticketOf(again).id, ticket.id);

  // Both the amount and the first row of the inbox are readable in one call.
  const pending = await env.call('list_tickets', {});
  assert.equal(pending.isError, false, pending.text);
  assert.match(pending.text, /Tickets pendientes \(1\)/);
  assert.match(pending.text, /44,70/);
  assert.match(pending.text, /Mercadona \(NIF B12345678\)/);
  assert.match(pending.text, /lo subió Irene/);
  assert.equal(structuredList<TicketPayload>(pending, 'tickets').length, 1);

  // A QR that is not from a ticket is rejected with a Spanish message.
  const notAQr = await env.call('add_ticket', { group, qr_text: 'https://example.com/recibo' });
  assert.equal(notAQr.isError, true);
  assert.match(notAQr.text, /no es el QR de un ticket/);

  const nothing = await env.call('add_ticket', { group });
  assert.equal(nothing.isError, true);
  assert.match(nothing.text, /Necesito el QR del ticket, una foto o al menos el importe/);
});

test('list_tickets reúne los pendientes de todos los grupos conocidos', async (t) => {
  const env = await setup(t);
  const piso = await newGroup(env, { name: 'Piso Lavapiés', members: ['Irene', 'Dani'] });
  const viaje = await newGroup(env, { name: 'Viaje a Cádiz', members: ['Ana', 'Luis'] });

  assert.equal((await env.call('add_ticket', { group: piso, qr_text: QR_MERCADONA })).isError, false);
  assert.equal((await env.call('add_ticket', { group: viaje, qr_text: QR_BAR })).isError, false);

  const all = await env.call('list_tickets', {});
  assert.equal(all.isError, false, all.text);
  const rows = structuredList<TicketPayload>(all, 'tickets');
  assert.equal(rows.length, 2);
  assert.match(all.text, /Piso Lavapiés/);
  assert.match(all.text, /Viaje a Cádiz/);
  assert.match(all.text, /3,10/);

  const one = await env.call('list_tickets', { group: 'viaje a cadiz' });
  const only = structuredList<TicketPayload>(one, 'tickets');
  assert.equal(only.length, 1);
  assert.equal(only[0].nif, 'B87654321');

  const none = await env.call('list_tickets', { group: piso, status: 'done' });
  assert.match(none.text, /No hay tickets apuntados como gasto en «Piso Lavapiés»/);
});

test('get_ticket devuelve la foto del ticket como contenido de imagen', async (t) => {
  const env = await setup(t);
  const group = await newGroup(env, { name: 'Piso Lavapiés', members: ['Irene', 'Dani'] });
  const file = pngOnDisk(t);

  const added = await env.call('add_ticket', {
    group,
    image_path: file,
    amount: '12,50',
    date: '2025-12-06',
    merchant: 'Frutería',
  });
  assert.equal(added.isError, false, added.text);
  const ticket = ticketOf(added);
  assert.equal(ticket.amount, 1250);
  assert.equal(ticket.hasAttachment, true);
  assert.match(added.text, /con foto/);

  const raw = await env.client.callTool({
    name: 'get_ticket',
    arguments: { group, ticket_id: ticket.id.slice(0, 4) },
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
  assert.match(text, /Ticket de «Piso Lavapiés»/);
  assert.match(text, /Frutería/);
  assert.match(text, /La foto va adjunta como imagen/);

  const image = items.find((item) => item.type === 'image');
  assert.ok(image, 'get_ticket debe devolver la foto como imagen');
  assert.equal(image.mimeType, 'image/png');
  assert.equal(image.data, Buffer.from(TINY_PNG).toString('base64'));
  const structured = raw.structuredContent as Record<string, unknown> | undefined;
  assert.equal(structured?.imageIncluded, true);
});

test('resolve_ticket crea el gasto con la foto y marca el ticket como hecho', async (t) => {
  const env = await setup(t);
  const group = await newGroup(env, {
    name: 'Piso Lavapiés',
    members: ['Irene', 'Dani', 'Lucas'],
  });
  const file = pngOnDisk(t);

  const added = await env.call('add_ticket', {
    group,
    qr_text: QR_MERCADONA,
    merchant: 'Mercadona',
    image_path: file,
    as_member: 'Irene',
  });
  assert.equal(added.isError, false, added.text);
  const ticket = ticketOf(added);

  const resolved = await env.call('resolve_ticket', {
    group,
    ticket_id: ticket.id,
    paid_by: 'Irene',
    split_between: ['Irene', 'Dani'],
    as_member: 'Irene',
  });
  assert.equal(resolved.isError, false, resolved.text);
  assert.match(resolved.text, /Gasto apuntado en «Piso Lavapiés» desde el ticket/);
  const tx = transactionOf(resolved);
  assert.equal(tx.amount, 4470);
  assert.equal(tx.currency, 'EUR');
  assert.equal(tx.title, 'Mercadona');
  assert.equal(tx.category, 'groceries');
  const attachmentId = ticket.attachmentUrl === null ? '' : ticket.attachmentUrl.split('/').pop();
  assert.deepEqual(
    tx.receipts.map((receipt) => receipt.id),
    [attachmentId],
    'el gasto lleva la foto del ticket como recibo',
  );
  assert.match(resolved.text, /marcado como hecho/);

  const balances = resolved.structured?.balances as { name: string; net: number }[];
  assert.equal(balances.find((balance) => balance.name === 'Irene')?.net, 2235);
  assert.equal(balances.find((balance) => balance.name === 'Dani')?.net, -2235);
  assert.match(resolved.text, /Irene: \+22,35/);

  // The ticket leaves the pending ones and points at the expense.
  const pending = await env.call('list_tickets', { group });
  assert.match(pending.text, /No hay tickets pendientes/);
  const done = await env.call('list_tickets', { group, status: 'done' });
  const doneTicket = structuredList<TicketPayload>(done, 'tickets')[0];
  assert.equal(doneTicket.transactionId, tx.id);

  // Resolving it again is refused, not duplicated.
  const twice = await env.call('resolve_ticket', {
    group,
    ticket_id: ticket.id,
    paid_by: 'Irene',
  });
  assert.equal(twice.isError, true);
  assert.match(twice.text, /ya está apuntado como gasto/);

  // The next ticket of the same shop is prefilled with what that one became.
  const next = await env.call('add_ticket', { group, qr_text: QR_MERCADONA_2, merchant: 'Mercadona' });
  const suggestion = ticketOf(next).suggestion;
  assert.deepEqual(suggestion, { title: 'Mercadona', category: 'groceries' });

  const fromSuggestion = await env.call('resolve_ticket', {
    group,
    ticket_id: ticketOf(next).id,
    paid_by: 'Dani',
    split_between: ['Dani'],
  });
  assert.equal(fromSuggestion.isError, false, fromSuggestion.text);
  assert.equal(transactionOf(fromSuggestion).date, '2025-12-06');
  assert.equal(transactionOf(fromSuggestion).amount, 1235);
});

test('discard_ticket saca el ticket de los pendientes sin borrarlo', async (t) => {
  const env = await setup(t);
  const group = await newGroup(env, { name: 'Piso Lavapiés', members: ['Irene', 'Dani'] });
  const added = await env.call('add_ticket', { group, qr_text: QR_BAR });
  const ticket = ticketOf(added);

  const discarded = await env.call('discard_ticket', { group, ticket_id: ticket.id });
  assert.equal(discarded.isError, false, discarded.text);
  assert.match(discarded.text, /Ticket descartado en «Piso Lavapiés»/);
  assert.equal(ticketOf(discarded).status, 'discarded');

  const pending = await env.call('list_tickets', { group });
  assert.match(pending.text, /No hay tickets pendientes/);
  const discardedList = await env.call('list_tickets', { group, status: 'discarded' });
  assert.equal(structuredList<TicketPayload>(discardedList, 'tickets').length, 1);

  const again = await env.call('discard_ticket', { group, ticket_id: ticket.id });
  assert.equal(again.isError, false);
  assert.match(again.text, /ya estaba descartado/);

  const resolving = await env.call('resolve_ticket', {
    group,
    ticket_id: ticket.id,
    paid_by: 'Irene',
  });
  assert.equal(resolving.isError, true);
  assert.match(resolving.text, /está descartado/);
});

test('parse_ticket_qr lee el QR de la AEAT sin red', async (t) => {
  const env = await setup(t);
  const parsed = await env.call('parse_ticket_qr', { text: QR_MERCADONA });
  assert.equal(parsed.isError, false, parsed.text);
  assert.equal(parsed.structured?.nif, 'B12345678');
  assert.equal(parsed.structured?.numserie, 'A-321');
  assert.equal(parsed.structured?.date, '2025-01-05');
  assert.equal(parsed.structured?.amount, 4470);
  assert.equal(parsed.structured?.verifiable, true);
  assert.match(parsed.text, /44,70/);

  const broken = await env.call('parse_ticket_qr', { text: 'Mercadona, gracias' });
  assert.equal(broken.isError, true);
  assert.match(broken.text, /no es el QR de un ticket español/);
});

test('el canal avisa de un ticket nuevo una vez y no repite al reiniciar', async (t) => {
  const api = await startApi(t);
  const response = await fetch(`${api.base}/api/groups`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Piso Lavapiés', currency: 'EUR', members: ['Ana', 'Luis'] }),
  });
  assert.equal(response.status, 201);
  const snapshot = (await response.json()) as {
    group: { id: string; members: { id: string; name: string }[] };
  };
  const groupId = snapshot.group.id;
  const ana = snapshot.group.members.find((member) => member.name === 'Ana');
  assert.ok(ana);

  const registryDir = mkdtempSync(join(tmpdir(), 'cuadra-channel-reg-'));
  const registryFile = join(registryDir, 'groups.json');
  writeFileSync(
    registryFile,
    `${JSON.stringify([{ id: groupId, name: 'Piso Lavapiés' }], null, 2)}\n`,
    'utf8',
  );
  t.after(() => rmSync(registryDir, { recursive: true, force: true }));

  // A ticket that was already waiting when the server started.
  const old = await postTicket(api.base, groupId, { qrText: QR_BAR });

  const first = await startChannel(t, { base: api.base, registryFile, watchSeconds: 0.2 });
  const capabilities = first.client.getServerCapabilities();
  assert.deepEqual(capabilities?.experimental, { 'claude/channel': {} });

  // The first pass remembers what was pending without announcing it.
  await waitFor(
    () => (readRegistry(registryFile).find((entry) => entry.id === groupId)?.seenTickets ?? []).includes(old.id),
    'la primera pasada del vigilante',
  );
  assert.equal(first.notices.length, 0, 'un ticket que ya estaba no se anuncia');

  const fresh = await postTicket(
    api.base,
    groupId,
    { qrText: QR_MERCADONA, merchant: 'Mercadona' },
    ana.id,
  );
  await waitFor(() => first.notices.length > 0, 'el aviso del canal');
  const notice = first.notices[0];
  assert.equal(notice.method, 'notifications/claude/channel');
  const content = noticeContent(notice);
  assert.match(content, /^Nuevo ticket en «Piso Lavapiés»: 44,70/);
  assert.match(content, /Mercadona \(NIF B12345678\)/);
  assert.match(content, /lo subió Ana/);
  assert.match(content, /usa resolve_ticket/);

  const meta = notice.params.meta as Record<string, string>;
  assert.deepEqual(Object.keys(meta).sort(), ['amount', 'group_id', 'has_photo', 'ticket_id']);
  assert.equal(meta.group_id, groupId);
  assert.equal(meta.ticket_id, fresh.id);
  assert.equal(meta.amount, '4470');
  assert.equal(meta.has_photo, 'false');
  for (const [key, value] of Object.entries(meta)) {
    assert.match(key, /^[A-Za-z0-9_]+$/);
    assert.equal(typeof value, 'string');
    assert.doesNotMatch(value, /Mercadona|Lavapiés/, `meta.${key} no lleva texto libre`);
  }

  // Once, not once per poll.
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 700);
  });
  assert.equal(first.notices.length, 1);
  assert.ok(
    readRegistry(registryFile)
      .find((entry) => entry.id === groupId)
      ?.seenTickets?.includes(fresh.id),
  );

  // A restart with the same registry does not repeat the alerts it already gave.
  await first.close();
  const second = await startChannel(t, { base: api.base, registryFile, watchSeconds: 0.2 });
  const third = await postTicket(api.base, groupId, { qrText: QR_MERCADONA_2 });
  await waitFor(() => second.notices.length > 0, 'el aviso tras reiniciar');
  assert.equal(second.notices.length, 1);
  const metaAfterRestart = second.notices[0].params.meta as Record<string, string>;
  assert.equal(metaAfterRestart.ticket_id, third.id);
  assert.match(noticeContent(second.notices[0]), /12,35/);
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 500);
  });
  assert.equal(second.notices.length, 1, 'el ticket viejo no se repite tras reiniciar');
});

test('el transporte HTTP no declara el canal de Claude Code', async (t) => {
  const api = await startApi(t);
  const registryDir = mkdtempSync(join(tmpdir(), 'cuadra-channel-http-'));
  const registryFile = join(registryDir, 'groups.json');
  t.after(() => rmSync(registryDir, { recursive: true, force: true }));

  const handler = createMcpHttpHandler({
    baseUrl: api.base,
    registryFile,
    token: 'secreto-del-canal',
  });
  const mcp: Server = createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((resolve) => {
    mcp.listen(0, '127.0.0.1', () => resolve());
  });
  t.after(async () => {
    mcp.closeAllConnections();
    await new Promise<void>((resolve) => {
      mcp.close(() => resolve());
    });
  });
  const address = mcp.address();
  assert.ok(typeof address === 'object' && address !== null);
  const base = `http://127.0.0.1:${(address as AddressInfo).port}`;

  const response = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: 'Bearer secreto-del-canal',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'cuadra-channel-test', version: '1.0.0' },
      },
    }),
  });
  assert.equal(response.status, 200);
  const payload = (await response.json()) as {
    result?: { capabilities?: Record<string, unknown>; instructions?: string };
  };
  assert.ok(payload.result, 'initialize debe responder');
  assert.equal(payload.result.capabilities?.experimental, undefined);
  assert.doesNotMatch(JSON.stringify(payload.result.capabilities), /claude\/channel/);
});
