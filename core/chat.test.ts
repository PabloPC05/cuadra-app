// The assistant chat and the purchase memory from core/: what the MCP and the CLI share.
//
// buildDraft is tested alone (it is the filter that keeps invented data out of the app) and
// the operations against a real API on a random port: pending messages, one message with its
// conversation, the reply with drafts, the purchase memory and the per-author statistics.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { test } from 'node:test';
import { createApp } from '../server/app.ts';
import type { ChatMessage, ExpenseDraft, Group, Member } from '../shared/types.ts';
import { CuadraClient } from './client.ts';
import { Cuadra } from './cuadra.ts';
import { buildDraft, buildDrafts } from './draft.ts';
import type { DraftInput } from './draft.ts';
import { ToolError } from './errors.ts';
import { chatHistory, chatMessage, chatPending, markChatError, replyChat } from './ops/chat.ts';
import { createGroup } from './ops/groups.ts';
import { memoryPatterns, memoryPrices, memorySuggest } from './ops/memory.ts';
import { GroupRegistry } from './registry.ts';

// ------------------------------------------------------------------- helpers

const KEY = 'clave-del-servidor-de-prueba';

/** A group with three people, built by hand: buildDraft needs no server. */
function groupFixture(): Group {
  const member = (id: string, name: string): Member => ({
    id,
    name,
    color: '#e8590c',
    archived: false,
    weight: 1,
    paymentInfo: '',
    photo: null,
  });
  return {
    id: 'grupo-1',
    name: 'Piso Lavapiés',
    emoji: '🏠',
    currency: 'EUR',
    members: [member('m-irene', 'Irene'), member('m-dani', 'Dani'), member('m-marta', 'Marta')],
    simplifyDebts: false,
    reminders: false,
    archived: false,
    fixedRates: {},
    customCategories: [],
    version: 1,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
  };
}

/** A draft of a Mercadona purchase with every source in place. */
function draftInput(overrides: Partial<DraftInput> = {}): DraftInput {
  return {
    kind: 'expense',
    title: 'Compra Mercadona',
    merchant: 'Mercadona',
    amount: '44,70',
    payerId: 'Irene',
    memberIds: ['Irene', 'Dani'],
    fields: {
      title: { source: 'ticket' },
      merchant: { source: 'ticket' },
      amount: { source: 'ticket', note: 'del ticket' },
      payerId: { source: 'usuario' },
      memberIds: { source: 'memoria', confidence: 0.8, note: '4 de las últimas 5 veces' },
    },
    ...overrides,
  };
}

interface Env {
  base: string;
  groupId: string;
  ids: Record<string, string>;
  c: Cuadra;
  client: CuadraClient;
  /** POST /chat on behalf of a member, like the app does. */
  post(body: { authorId: string; text: string; attachmentIds?: string[] }): Promise<ChatMessage>;
}

async function setup(t: TestContext): Promise<Env> {
  const dataDir = mkdtempSync(join(tmpdir(), 'cuadra-core-chat-'));
  const registryDir = mkdtempSync(join(tmpdir(), 'cuadra-core-reg-'));
  const api: Server = createApp({ dataDir, pushService: null, serverToken: KEY });
  await new Promise<void>((resolve) => {
    api.listen(0, '127.0.0.1', () => resolve());
  });
  const address = api.address();
  if (address === null || typeof address === 'string') throw new Error('La API no tiene puerto');
  const base = `http://127.0.0.1:${(address as AddressInfo).port}`;

  t.after(async () => {
    api.closeAllConnections();
    await new Promise<void>((resolve) => {
      api.close(() => resolve());
    });
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(registryDir, { recursive: true, force: true });
  });

  const c = new Cuadra({
    baseUrl: base,
    registry: new GroupRegistry(join(registryDir, 'grupos.json')),
    serverKey: KEY,
  });
  const created = await createGroup(c, {
    name: 'Piso Lavapiés',
    currency: 'EUR',
    members: ['Irene', 'Dani', 'Marta'],
    emoji: '🏠',
  });
  const group = created.data as { group: { id: string; members: { id: string; name: string }[] } };
  const ids: Record<string, string> = {};
  for (const member of group.group.members) ids[member.name] = member.id;

  return {
    base,
    groupId: group.group.id,
    ids,
    c,
    client: c.client,
    async post(body) {
      const response = await fetch(`${base}/api/groups/${group.group.id}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${KEY}` },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 201, `POST /chat respondió ${response.status}`);
      return (await response.json()) as ChatMessage;
    },
  };
}

/** An itemised expense of the group, added by `author`, so the purchase memory has data. */
async function addPurchase(
  env: Env,
  options: { title?: string; item?: string; amount?: number; shared?: string[]; author: string; date?: string },
): Promise<void> {
  const shared = options.shared ?? ['Irene', 'Dani'];
  const total = options.amount ?? 4470;
  const response = await fetch(`${env.base}/api/groups/${env.groupId}/transactions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${KEY}`,
      'x-cuadra-author': env.ids[options.author] as string,
    },
    body: JSON.stringify({
      kind: 'expense',
      title: options.title ?? 'Compra Mercadona',
      amount: total,
      currency: 'EUR',
      date: options.date ?? '2026-11-20',
      payers: [{ memberId: env.ids[options.author], amount: total }],
      split: {
        mode: 'exact',
        parts: shared.map((name, index) => ({
          memberId: env.ids[name],
          value:
            index === shared.length - 1
              ? total - Math.floor(total / shared.length) * (shared.length - 1)
              : Math.floor(total / shared.length),
        })),
      },
      itemization: {
        items: [
          {
            title: options.item ?? 'Pechuga de pollo 2 kg',
            amount: total,
            memberIds: shared.map((name) => env.ids[name]),
          },
        ],
        tax: 0,
        tip: 0,
      },
    }),
  });
  assert.equal(response.status, 201, `POST /transactions respondió ${response.status}`);
}

/**
 * The app formats money with a no-break space before the symbol ("44,70 €"); the assertions
 * read the text with a normal one.
 */
function plain(text: string): string {
  return text.replace(/\u00a0/g, ' ');
}

/** The ToolError message of `fn`, or a failed assertion. */
async function rejection(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof ToolError) return error.message;
    throw error;
  }
  assert.fail('no lanzó ningún error');
}

// --------------------------------------------------------------------- draft

test('buildDraft pasa los nombres a ids y los importes a céntimos', () => {
  const group = groupFixture();
  const draft: ExpenseDraft = buildDraft(group, {
    title: 'Compra Mercadona',
    merchant: 'Mercadona',
    amount: '44,70',
    payerId: 'irene',
    memberIds: ['Irene', 'Dani', 'irene'],
    items: [
      { title: 'Pollo 2 kg', amount: '14,90', members: ['Irene'], qty: 2, unit: 'kg', field: { source: 'ticket' } },
      { title: 'Cerveza x6', amount: 9.6, members: ['dani'] },
    ],
    tax: '1,20',
    tip: 0,
    fields: {
      title: { source: 'ticket', note: 'Mercadona' },
      merchant: { source: 'ticket' },
      amount: { source: 'ticket' },
      payerId: { source: 'usuario' },
      memberIds: { source: 'memoria', confidence: 0.8 },
    },
  });

  assert.equal(draft.kind, 'expense');
  assert.equal(draft.currency, 'EUR');
  assert.equal(draft.amount, 4470);
  assert.equal(draft.payerId, 'm-irene');
  assert.deepEqual(draft.memberIds, ['m-irene', 'm-dani']);
  assert.equal(draft.date, null);
  assert.equal(draft.items.length, 2);
  assert.deepEqual(draft.items[0]?.memberIds, ['m-irene']);
  assert.equal(draft.items[0]?.qty, 2);
  assert.equal(draft.items[0]?.unit, 'kg');
  assert.equal(draft.items[0]?.field?.source, 'ticket');
  assert.equal(draft.items[1]?.amount, 960);
  assert.equal(draft.items[1]?.title, 'Cerveza x6');
  assert.equal(draft.tax, 120);
  assert.equal(draft.tip, 0);
  assert.equal(draft.ticketId, null);
  assert.deepEqual(draft.attachmentIds, []);
  assert.equal(draft.fields.memberIds?.confidence, 0.8);
});

test('buildDraft rechaza un borrador con campos rellenos sin origen', () => {
  const group = groupFixture();
  assert.throws(
    () => buildDraft(group, draftInput({ fields: { title: { source: 'ticket' } } })),
    (error: unknown) =>
      error instanceof ToolError &&
      /le falta el origen de «merchant», «amount», «payerId» y «memberIds»/.test(error.message),
  );

  // Un origen que no existe también se rechaza, diciendo cuáles hay.
  assert.throws(
    () =>
      buildDraft(
        group,
        draftInput({ fields: { ...draftInput().fields, amount: { source: 'inventado' } } }),
      ),
    (error: unknown) => error instanceof ToolError && /«ticket»/.test(error.message),
  );

  // La confianza va de 0 a 1.
  assert.throws(
    () =>
      buildDraft(
        group,
        draftInput({
          fields: {
            ...draftInput().fields,
            memberIds: { source: 'memoria', confidence: 2 },
          },
        }),
      ),
    (error: unknown) => error instanceof ToolError && /entre 0 y 1/.test(error.message),
  );
});

test('buildDraft explica qué falta cuando el borrador no se puede enseñar', () => {
  const group = groupFixture();
  assert.throws(
    () => buildDraft(group, draftInput({ title: '' })),
    (error: unknown) => error instanceof ToolError && /necesita un título/.test(error.message),
  );
  assert.throws(
    () => buildDraft(group, draftInput({ payerId: 'Zoe' })),
    (error: unknown) => error instanceof ToolError && /Marta/.test(error.message),
  );
  assert.throws(
    () => buildDraft(group, draftInput({ amount: 'cuarenta' })),
    (error: unknown) => error instanceof ToolError && /No entiendo el importe/.test(error.message),
  );
  assert.throws(
    () => buildDraft(group, draftInput({ date: '20/11/2026' })),
    (error: unknown) => error instanceof ToolError && /AAAA-MM-DD/.test(error.message),
  );
  // Un campo vacío con «falta» sí vale: no hay nada que el usuario pueda confundir.
  const unknownDate = buildDraft(
    group,
    draftInput({ date: null, fields: { ...draftInput().fields, date: { source: 'falta' } } }),
  );
  assert.equal(unknownDate.date, null);
  assert.equal(unknownDate.fields.date?.source, 'falta');
});

test('buildDrafts comparte las fotos del mensaje con los borradores que no traen ninguna', () => {
  const group = groupFixture();
  const drafts = buildDrafts(group, [draftInput(), draftInput({ attachmentIds: ['propia'] })], {
    attachmentIds: ['foto-1', 'foto-2', 'foto-1'],
  });
  assert.deepEqual(drafts[0]?.attachmentIds, ['foto-1', 'foto-2']);
  assert.deepEqual(drafts[1]?.attachmentIds, ['propia']);
});

// ----------------------------------------------------------------------- ops

test('chatPending, chatMessage y replyChat: de pendiente a contestado', async (t) => {
  const env = await setup(t);

  const empty = await chatPending(env.c, {});
  assert.match(plain(empty.text), /No hay mensajes pendientes de contestar en tus grupos/);

  const message = await env.post({
    authorId: env.ids['Irene'] as string,
    text: 'el pollo es para los 4, la cerveza para Dani',
  });

  const pending = await chatPending(env.c, {});
  assert.match(plain(pending.text), /Mensajes esperando respuesta \(1\)/);
  assert.match(plain(pending.text), /«Piso Lavapiés» · Irene · «el pollo es para los 4/);
  const data = pending.data as { count: number; messages: { id: string; authorName: string }[] };
  assert.equal(data.count, 1);
  assert.equal(data.messages[0]?.id, message.id);
  assert.equal(data.messages[0]?.authorName, 'Irene');

  const one = await chatMessage(env.c, { group: 'piso lavapiés', message_id: message.id.slice(0, 4) });
  assert.match(plain(one.text), /Mensaje de Irene en «Piso Lavapiés» · pendiente/);
  assert.match(plain(one.text), /«el pollo es para los 4, la cerveza para Dani»/);
  assert.match(plain(one.text), /No trae fotos/);
  assert.deepEqual(one.images, []);
  const oneData = one.data as { message: { conversationId: string; status: string } };
  assert.equal(oneData.message.conversationId, env.ids['Irene']);
  assert.equal(oneData.message.status, 'pending');

  const replied = await replyChat(env.c, {
    group: 'piso lavapiés',
    message_id: message.id,
    text: 'Te propongo: Compra Mercadona 44,70 €, pagó Irene',
    drafts: [draftInput()],
  });
  assert.match(plain(replied.text), /Respuesta enviada a Irene en «Piso Lavapiés»/);
  assert.match(plain(replied.text), /· Compra Mercadona · 44,70 € · pagó Irene · para Irene y Dani/);
  assert.match(plain(replied.text), /No he apuntado ningún gasto/);

  const after = await chatPending(env.c, { group: 'piso lavapiés' });
  assert.match(plain(after.text), /No hay mensajes pendientes de contestar en «Piso Lavapiés»/);

  const history = await chatHistory(env.c, { group: 'piso lavapiés', conversation: 'Irene' });
  assert.match(plain(history.text), /Conversación de Irene en «Piso Lavapiés» \(2\)/);
  assert.match(plain(history.text), /· el asistente · «Te propongo: Compra Mercadona 44,70 €/);
  const historyData = history.data as { messages: { role: string; drafts: number }[] };
  assert.equal(historyData.messages.length, 2);
  assert.equal(historyData.messages[1]?.role, 'assistant');
  assert.equal(historyData.messages[1]?.drafts, 1);

  // El servidor guardó el borrador validado, con los ids de verdad.
  const stored = await env.client.listChat(env.groupId, { conversation: env.ids['Irene'] });
  const saved = stored[1]?.drafts[0];
  assert.equal(saved?.amount, 4470);
  assert.equal(saved?.payerId, env.ids['Irene']);
  assert.deepEqual(saved?.memberIds, [env.ids['Irene'], env.ids['Dani']]);
  assert.equal(saved?.fields.amount?.source, 'ticket');
  assert.equal(saved?.fields.memberIds?.confidence, 0.8);

  // Un mensaje ya contestado no se contesta otra vez.
  const message2 = await replyChat(env.c, {
    group: 'piso lavapiés',
    message_id: message.id,
    text: 'otra vez',
  }).then(
    () => null,
    (error: unknown) => error,
  );
  assert.ok(message2 instanceof ToolError);
  assert.match(message2.message, /ya está contestado/);
});

test('chatMessage trae las fotos y la conversación anterior', async (t) => {
  const env = await setup(t);

  const first = await env.post({ authorId: env.ids['Irene'] as string, text: 'la compra de ayer' });
  await replyChat(env.c, {
    group: 'piso lavapiés',
    message_id: first.id,
    text: 'Vale, sin problema',
  });
  const second = await env.post({
    authorId: env.ids['Irene'] as string,
    text: 'ahora la de hoy',
  });

  const one = await chatMessage(env.c, { group: 'piso lavapiés', message_id: second.id });
  assert.match(plain(one.text), /La conversación venía así \(2 mensajes\)/);
  assert.match(plain(one.text), /· Irene: «la compra de ayer»/);
  assert.match(plain(one.text), /· Asistente: «Vale, sin problema»/);
});

test('replyChat valida los borradores y mark_chat_error marca el mensaje con error', async (t) => {
  const env = await setup(t);
  const message = await env.post({ authorId: env.ids['Dani'] as string, text: 'esto no se entiende' });

  const bad = await rejection(() =>
    replyChat(env.c, {
      group: 'piso lavapiés',
      message_id: message.id,
      text: 'Te propongo algo',
      drafts: [draftInput({ fields: {} })],
    }),
  );
  assert.match(bad, /le falta el origen/);

  const failed = await markChatError(env.c, {
    group: 'piso lavapiés',
    message_id: message.id,
    text: 'No se lee la foto, ¿me la mandas otra vez?',
  });
  assert.match(plain(failed.text), /Mensaje marcado con error en «Piso Lavapiés»: Dani verá que no he podido con él/);

  const pending = await chatPending(env.c, { group: 'piso lavapiés' });
  assert.match(plain(pending.text), /No hay mensajes pendientes/);

  const history = await chatHistory(env.c, { group: 'piso lavapiés', conversation: 'Dani' });
  const messages = (history.data as { messages: ChatMessage[] }).messages;
  assert.equal(messages[0]?.status, 'error');
  assert.equal(messages[1]?.text, 'No se lee la foto, ¿me la mandas otra vez?');
});

test('chatMessage con un id que no existe dice cuáles están pendientes', async (t) => {
  const env = await setup(t);
  await env.post({ authorId: env.ids['Irene'] as string, text: 'hola' });

  const missing = await rejection(() =>
    chatMessage(env.c, { group: 'piso lavapiés', message_id: 'no-existe' }),
  );
  assert.match(missing, /No encuentro el mensaje «no-existe» en «Piso Lavapiés»/);
  assert.match(missing, /«hola»/);
});

// -------------------------------------------------------------------- memoria

test('memoryPrices y memoryPatterns leen la memoria de compras', async (t) => {
  const env = await setup(t);
  await addPurchase(env, { author: 'Irene', amount: 4470, item: 'Pechuga de pollo 2 kg' });
  await addPurchase(env, { author: 'Irene', amount: 1200, item: 'Cerveza x6', shared: ['Irene', 'Dani', 'Marta'] });

  const prices = await memoryPrices(env.c, { group: 'piso lavapiés', q: 'pollo' });
  assert.match(plain(prices.text), /Precios recordados en «Piso Lavapiés» \(de «pollo»\) \(1\)/);
  assert.match(plain(prices.text), /«Pechuga de pollo 2 kg» · media 22,35 €\/kg/);
  const priceRows = (prices.data as { prices: { itemKey: string; count: number }[] }).prices;
  assert.equal(priceRows[0]?.itemKey, 'pechuga de pollo');
  assert.equal(priceRows[0]?.count, 1);

  const empty = await memoryPrices(env.c, { group: 'piso lavapiés', q: 'caviar' });
  assert.match(plain(empty.text), /No hay compras recordadas en «Piso Lavapiés» \(de «caviar»\)/);

  const patterns = await memoryPatterns(env.c, { group: 'piso lavapiés', item: 'pechuga de pollo' });
  assert.match(plain(patterns.text), /Quién suele compartir «pechuga de pollo» en «Piso Lavapiés»:/);
  // El orden de los nombres es el del reparto de la compra: da igual cuál sea.
  assert.match(plain(patterns.text), /(?:Dani y Irene|Irene y Dani) · 1 de 1 vez \(100 %\)/);

  const byAuthor = await memoryPatterns(env.c, {
    group: 'piso lavapiés',
    item: 'pechuga de pollo',
    author: 'Irene',
  });
  assert.match(plain(byAuthor.text), /solo lo que añadió Irene/);
});

test('memorySuggest dice si usa las costumbres de la persona o las del grupo', async (t) => {
  const env = await setup(t);

  // Dos compras de Irene: todavía pocas para preferir sus costumbres.
  await addPurchase(env, { author: 'Irene', date: '2026-11-01' });
  await addPurchase(env, { author: 'Irene', date: '2026-11-08' });
  const few = await memorySuggest(env.c, {
    group: 'piso lavapiés',
    merchant: 'Compra Mercadona',
    authorId: 'Irene',
    items: [{ title: 'pechuga de pollo 2kg' }],
  });
  assert.match(plain(few.text), /Estadísticas de Irene: 2 compras \(pocas: con 3 o más se prefieren/);
  const fewData = few.data as { authorTotal: number; authorEnough: boolean; used: string };
  assert.equal(fewData.authorTotal, 2);
  assert.equal(fewData.authorEnough, false);
  assert.equal(fewData.used, 'grupo');

  // La tercera ya es suficiente: se prefieren sus costumbres.
  await addPurchase(env, { author: 'Irene', date: '2026-11-15' });
  const enough = await memorySuggest(env.c, {
    group: 'piso lavapiés',
    merchant: 'Compra Mercadona',
    authorId: 'Irene',
    items: [{ title: 'pechuga de pollo 2kg' }, { title: 'cerveza x6' }],
  });
  assert.match(plain(enough.text), /Estadísticas de Irene: 3 compras \(suficientes, se prefieren a las del grupo\)/);
  assert.match(plain(enough.text), /Quién paga en Compra Mercadona: Irene 100 %/);
  assert.match(plain(enough.text), /· «pechuga de pollo 2kg»/);
  assert.match(plain(enough.text), /precio: «Pechuga de pollo 2 kg»/);
  assert.match(plain(enough.text), /quién lo comparte: (?:Dani y Irene|Irene y Dani) · 3 de 3 veces \(100 %\)/);
  assert.match(plain(enough.text), /«cerveza x6»\s+sin precio recordado todavía/);
  const enoughData = enough.data as { used: string; authorName: string; authorEnough: boolean };
  assert.equal(enoughData.used, 'autor');
  assert.equal(enoughData.authorName, 'Irene');
  assert.equal(enoughData.authorEnough, true);

  // Sin autor, todo el grupo.
  const groupWide = await memorySuggest(env.c, {
    group: 'piso lavapiés',
    items: [{ title: 'pechuga de pollo 2kg' }],
  });
  assert.match(plain(groupWide.text), /Sin autor: estadísticas de todo el grupo/);
  assert.equal((groupWide.data as { used: string }).used, 'grupo');
});
