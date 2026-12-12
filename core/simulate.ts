// Synthetic API answers for `--simular`: the client records the write and returns one of
// these instead of sending it, so an operation that does several writes (settle up,
// imports, a similar group) still runs to the end and shows every request it would make.
//
// The values are plausible, not real: ids start with "sim-", the api versions and the
// timestamps are invented. Nothing here is ever shown as data: --simular prints requests.

import { parseVerifactuQr } from '../shared/verifactu.ts';
import type { ChatMessage, ExpenseDraft, Group, Member, Ticket, Transaction } from '../shared/types.ts';

let counter = 0;

function nextId(prefix: string): string {
  counter += 1;
  return `sim-${prefix}${counter}`;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function now(): string {
  return new Date().toISOString();
}

function fakeMember(body: Record<string, unknown>, id: string): Member {
  return {
    id,
    name: typeof body.name === 'string' && body.name.trim() !== '' ? body.name.trim() : 'simulado',
    color: '#e8590c',
    archived: body.archived === true,
    weight: typeof body.weight === 'number' ? body.weight : 1,
    paymentInfo: typeof body.paymentInfo === 'string' ? body.paymentInfo : '',
    photo: typeof body.photo === 'string' ? body.photo : null,
  };
}

function fakeGroup(id: string, body: Record<string, unknown>): Group {
  const names = Array.isArray(body.members)
    ? body.members.filter((name): name is string => typeof name === 'string' && name.trim() !== '')
    : [];
  return {
    id,
    name: typeof body.name === 'string' && body.name.trim() !== '' ? body.name.trim() : 'Grupo simulado',
    emoji: typeof body.emoji === 'string' && body.emoji.trim() !== '' ? body.emoji.trim() : '💰',
    currency: typeof body.currency === 'string' && body.currency.trim() !== ''
      ? body.currency.trim().toUpperCase()
      : 'EUR',
    members: names.map((name) => fakeMember({ name }, nextId('m'))),
    simplifyDebts: body.simplifyDebts === true,
    reminders: body.reminders === true,
    archived: body.archived === true,
    fixedRates: (body.fixedRates ?? {}) as Group['fixedRates'],
    customCategories: Array.isArray(body.customCategories)
      ? (body.customCategories as Group['customCategories'])
      : [],
    version: 1,
    createdAt: now(),
    updatedAt: now(),
  };
}

/** A PATCH body merged over a minimal group, so update_group_settings can read it back. */
function patchedGroup(id: string, body: Record<string, unknown>): Group {
  const base = fakeGroup(id, {});
  const merged: Group = { ...base };
  if (typeof body.name === 'string') merged.name = body.name;
  if (typeof body.emoji === 'string') merged.emoji = body.emoji;
  if (typeof body.currency === 'string') merged.currency = body.currency.toUpperCase();
  if (body.simplifyDebts !== undefined) merged.simplifyDebts = body.simplifyDebts === true;
  if (body.reminders !== undefined) merged.reminders = body.reminders === true;
  if (body.archived !== undefined) merged.archived = body.archived === true;
  if (body.fixedRates !== undefined) merged.fixedRates = body.fixedRates as Group['fixedRates'];
  if (body.customCategories !== undefined) {
    merged.customCategories = body.customCategories as Group['customCategories'];
  }
  if (typeof body.color === 'string') merged.color = body.color;
  return merged;
}

function fakeTransaction(groupId: string, body: Record<string, unknown>, id: string): Transaction {
  return {
    id,
    groupId,
    kind: (body.kind === 'income' || body.kind === 'transfer' ? body.kind : 'expense') as Transaction['kind'],
    title: typeof body.title === 'string' ? body.title : 'Simulado',
    category: typeof body.category === 'string' ? body.category : 'other',
    amount: typeof body.amount === 'number' ? body.amount : 0,
    currency: typeof body.currency === 'string' ? body.currency : 'EUR',
    rate: typeof body.rate === 'number' ? body.rate : 1,
    date: typeof body.date === 'string' ? body.date : now().slice(0, 10),
    payers: Array.isArray(body.payers) ? (body.payers as Transaction['payers']) : [],
    split: body.split === undefined
      ? { mode: 'equal', parts: [] }
      : (body.split as Transaction['split']),
    note: typeof body.note === 'string' ? body.note : '',
    receipts: Array.isArray(body.receipts) ? (body.receipts as string[]) : [],
    recurrence: (body.recurrence ?? null) as Transaction['recurrence'],
    recurringFrom: null,
    itemization: (body.itemization ?? null) as Transaction['itemization'],
    createdBy: null,
    updatedBy: null,
    createdAt: now(),
    updatedAt: now(),
  };
}

function fakeTicket(groupId: string, body: Record<string, unknown>, id: string): Ticket {
  const qrText = typeof body.qrText === 'string' ? body.qrText.trim() : '';
  const qr = qrText === '' ? null : parseVerifactuQr(qrText);
  return {
    id,
    groupId,
    status: typeof body.status === 'string' ? (body.status as Ticket['status']) : 'pending',
    qr: qr === null
      ? null
      : {
          nif: qr.nif,
          numserie: qr.numserie,
          verifiable: qr.verifiable,
          url: qr.url,
        },
    amount: typeof body.amount === 'number' ? body.amount : qr === null ? null : qr.amount,
    currency: typeof body.currency === 'string' ? body.currency : 'EUR',
    date: typeof body.date === 'string' ? body.date : qr === null ? null : qr.date,
    merchant: typeof body.merchant === 'string' ? body.merchant : '',
    attachmentId: typeof body.attachmentId === 'string' ? body.attachmentId : null,
    note: typeof body.note === 'string' ? body.note : '',
    suggestion: null,
    transactionId: typeof body.transactionId === 'string' ? body.transactionId : null,
    createdBy: null,
    createdAt: now(),
    updatedAt: now(),
  };
}

/** An assistant reply: text and drafts as they would have been stored. */
function fakeChatMessage(
  groupId: string,
  body: Record<string, unknown>,
  id: string,
): ChatMessage {
  return {
    id,
    groupId,
    conversationId: 'sim-conversacion',
    role: 'assistant',
    authorId: null,
    text: typeof body.text === 'string' ? body.text : '',
    attachmentIds: [],
    drafts: Array.isArray(body.drafts) ? (body.drafts as ExpenseDraft[]) : [],
    status: body.error === true ? 'error' : 'answered',
    replyTo: 'sim-mensaje',
    transactionIds: [],
    createdAt: now(),
  };
}

const GROUP_PATH = /^\/api\/groups\/([^/]+)(?:\/(.*))?$/;
/**
 * The answer the API would have given for a write that was not sent.
 * `path` is the request path with the group id already percent-encoded.
 */
export function simulateWrite(method: string, path: string, body: unknown): Response {
  const payload = body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const cleanPath = path.split('?')[0];

  if (method === 'DELETE') return new Response(null, { status: 204 });

  if (cleanPath === '/api/groups' && method === 'POST') {
    const group = fakeGroup(nextId('g'), payload as unknown as Record<string, unknown>);
    return json(201, { group, access: 'owner', transactions: [] });
  }

  const match = GROUP_PATH.exec(cleanPath);
  if (match === null) return json(201, {});
  const groupId = decodeURIComponent(match[1]);
  const rest = match[2] ?? '';

  if (rest === '' && method === 'PATCH') {
    return json(200, patchedGroup(groupId, payload));
  }
  if (rest === 'members' && method === 'POST') {
    return json(201, fakeMember(payload, nextId('m')));
  }
  if (rest.startsWith('members/') && method === 'PATCH') {
    return json(200, fakeMember(payload, rest.slice('members/'.length)));
  }
  if (rest === 'transactions' && method === 'POST') {
    return json(201, fakeTransaction(groupId, payload, nextId('tx')));
  }
  if (rest.startsWith('transactions/') && method === 'PUT') {
    return json(200, fakeTransaction(groupId, payload, rest.slice('transactions/'.length)));
  }
  if (rest === 'attachments' && method === 'POST') {
    return json(201, {
      id: nextId('att'),
      groupId,
      contentType: 'application/octet-stream',
      size: 0,
      createdAt: now(),
    });
  }
  if (rest === 'tickets' && method === 'POST') {
    return json(201, fakeTicket(groupId, payload, nextId('tk')));
  }
  if (rest.startsWith('tickets/') && method === 'PATCH') {
    return json(200, fakeTicket(groupId, payload, rest.slice('tickets/'.length)));
  }
  if (rest === 'nudge') return new Response(null, { status: 204 });
  if (rest.startsWith('chat/') && rest.endsWith('/reply') && method === 'POST') {
    return json(201, fakeChatMessage(groupId, payload, nextId('chat')));
  }
  return json(201, {});
}
