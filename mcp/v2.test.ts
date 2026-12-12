// Tests of the v2 features of the Cuadra MCP server: recurrence, ticket lines,
// receipts, rates, activity, reminders, imports, group settings and links, prompts and
// the group resource. Everything runs against a real API (server/app.ts) on port 0.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { test } from 'node:test';
import { todayISO } from '../shared/domain.ts';
import {
  TINY_PNG,
  newGroup,
  setup,
  structuredList,
  transactionId,
} from './testing.ts';

// ------------------------------------------------------------------- helpers

/**
 * A date `offsetDays` from today, in the same local calendar the tools use (todayISO):
 * a UTC date here would disagree with them around midnight.
 */
function iso(offsetDays: number): string {
  const [year, month, day] = todayISO().split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + offsetDays));
  return date.toISOString().slice(0, 10);
}

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'cuadra-mcp-files-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

interface TransactionPayload {
  id: string;
  title: string;
  category: string;
  categoryLabel: string;
  amount: number;
  currency: string;
  rate: number;
  date: string;
  scheduled: boolean;
  amountInGroupCurrency: number;
  payers: { name: string; amount: number }[];
  split: { mode: string; parts: { name: string; value: number; amount: number }[] };
  receipts: { id: string; url: string }[];
  itemization: { items: { title: string; amount: number }[]; tax: number; tip: number } | null;
  recurrence: { freq: string; interval: number; until: string | null } | null;
  recurrenceLabel: string | null;
  createdBy: { name: string } | null;
  updatedBy: { name: string } | null;
}

function transactionOf(result: { structured?: Record<string, unknown> }): TransactionPayload {
  const tx = result.structured?.transaction as TransactionPayload | undefined;
  assert.ok(tx, 'la herramienta debe devolver transaction');
  return tx;
}

// --------------------------------------------------------------------- tests

test('tools/list anuncia todas las herramientas v2 con anotaciones y descripción', async (t) => {
  const env = await setup(t);
  const tools = await env.tools();
  const names = tools.map((tool) => tool.name);

  const expected = [
    'list_groups',
    'create_group',
    'join_group',
    'get_group',
    'list_transactions',
    'add_expense',
    'add_income',
    'add_payment',
    'update_transaction',
    'delete_transaction',
    'add_member',
    'rename_member',
    'archive_member',
    'settle_up',
    'group_stats',
    'export_csv',
    'set_me',
    'get_transaction',
    'duplicate_transaction',
    'set_recurrence',
    'get_activity',
    'who_pays_next',
    'remind',
    'update_member',
    'payment_methods',
    'update_group_settings',
    'share_links',
    'get_rates',
    'convert',
    'stats',
    'export_xlsx',
    'import_balances',
    'import_splitwise_csv',
    'similar_group',
  ];
  for (const name of expected) {
    assert.ok(names.includes(name), `falta la herramienta ${name}`);
  }

  for (const tool of tools) {
    assert.ok(tool.description.length > 20, `descripción pobre en ${tool.name}`);
  }
  const roles: Record<string, boolean> = {};
  for (const tool of tools) roles[tool.name] = tool.readOnlyHint === true;
  assert.equal(roles.get_group, true);
  assert.equal(roles.get_transaction, true);
  assert.equal(roles.who_pays_next, true);
  assert.equal(roles.payment_methods, true);
  assert.equal(roles.get_rates, true);
  assert.equal(roles.stats, true);
  assert.equal(roles.export_xlsx, true);
  assert.equal(roles.set_me, false);
  assert.equal(roles.import_balances, false);
  assert.equal(roles.remind, false);
  assert.equal(roles.similar_group, false);

  const destructive = tools.find((tool) => tool.name === 'similar_group');
  assert.equal(destructive?.destructiveHint, true);
});

test('set_me firma los cambios y la actividad los muestra', async (t) => {
  const env = await setup(t);
  await newGroup(env);

  const remember = await env.call('set_me', { group: 'Viaje a Cádiz', member: 'ana' });
  assert.equal(remember.isError, false, remember.text);
  assert.match(remember.text, /Ana/);
  const me = remember.structured?.me as { id: string; name: string } | undefined;
  assert.equal(me?.name, 'Ana');
  assert.ok(env.registry()[0].me, 'el registro debe recordar quién soy');

  const added = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena',
    amount: '30',
    paid_by: 'Ana',
  });
  assert.equal(added.isError, false, added.text);
  const id = transactionOf(added).id;

  const detail = await env.call('get_transaction', { group: 'Viaje a Cádiz', transaction_id: id });
  assert.equal(detail.isError, false, detail.text);
  assert.equal(transactionOf(detail).createdBy?.name, 'Ana');
  assert.match(detail.text, /Creado por Ana/);

  const activity = await env.call('get_activity', { group: 'Viaje a Cádiz' });
  assert.equal(activity.isError, false, activity.text);
  const items = structuredList<{ kind: string; authorName: string | null; summary: string }>(
    activity,
    'items',
  );
  assert.ok(items.length >= 2);
  const created = items.find((item) => item.kind === 'tx.create');
  assert.ok(created);
  assert.equal(created.authorName, 'Ana');
  assert.match(activity.text, /Ana añadió/);

  // as_member wins over set_me for one call.
  const asLuis = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Taxi',
    amount: '10',
    paid_by: 'Luis',
    as_member: 'Luis',
  });
  assert.equal(asLuis.isError, false, asLuis.text);
  assert.equal(transactionOf(asLuis).createdBy?.name, 'Luis');

  const forgotten = await env.call('set_me', { group: 'Viaje a Cádiz', member: '' });
  assert.equal(forgotten.isError, false, forgotten.text);
  assert.equal(env.registry()[0].me, undefined);
});

test('get_group incluye quién paga, pagos simplificados, programados y enlaces', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena',
    amount: '45,20',
    paid_by: 'Ana',
    date: iso(-3),
  });
  const scheduled = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Excursión',
    amount: '90',
    paid_by: 'Luis',
    date: iso(20),
  });
  assert.equal(scheduled.isError, false, scheduled.text);

  const view = await env.call('get_group', { group: 'Viaje a Cádiz' });
  assert.equal(view.isError, false, view.text);
  const group = view.structured?.group as
    | {
        access: string;
        links: { owner: string | null; edit: string; read: string };
        settings: { simplifyDebts: boolean };
      }
    | undefined;
  // create_group returns the owner link: the strongest token.
  assert.ok(group?.access === 'owner' || group?.access === 'edit');
  assert.match(group?.links.edit ?? '', /^cuadra:\/\/g\//);
  assert.match(group?.links.read ?? '', /^cuadra:\/\/g\//);
  if (group?.access === 'owner') assert.match(group.links.owner ?? '', /^cuadra:\/\/g\//);
  assert.equal(group?.settings.simplifyDebts, true);

  const who = view.structured?.whoPaysNext as
    | { name: string; net: number; owes: string }
    | null
    | undefined;
  assert.equal(who?.name, 'Luis');
  assert.ok((who?.net ?? 0) < 0);
  assert.match(who?.owes ?? '', /15,07|15,06/);

  // The scheduled one is listed but does not count in the balances.
  const listed = structuredList<{ title: string; date: string }>(view, 'scheduled');
  assert.equal(listed.length, 1);
  assert.equal(listed[0].title, 'Excursión');
  const balances = structuredList<{ name: string; net: number }>(view, 'balances');
  assert.equal(balances.reduce((sum, balance) => sum + balance.net, 0), 0);
  assert.match(view.text, /Programados: 1/);
  assert.match(view.text, /Le toca pagar a Luis/);
  assert.match(view.text, /Enlace de solo lectura/);

  // Without simplification the debts are the direct ones.
  const direct = await env.call('update_group_settings', {
    group: 'Viaje a Cádiz',
    simplify_debts: false,
  });
  assert.equal(direct.isError, false, direct.text);
  const view2 = await env.call('get_group', { group: 'Viaje a Cádiz' });
  assert.match(view2.text, /directos/);
  const payments = structuredList<{ fromName: string; toName: string }>(view2, 'suggestedPayments');
  assert.equal(payments.length, 2);
  for (const payment of payments) assert.equal(payment.toName, 'Ana');
});

test('add_expense usa los pesos por defecto, adivina la categoría y aplica el cambio del día', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  const weight = await env.call('update_member', {
    group: 'Viaje a Cádiz',
    member: 'Luis',
    weight: 2,
  });
  assert.equal(weight.isError, false, weight.text);
  assert.match(weight.text, /cuenta como ×2/);

  const added = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena',
    amount: '30',
    paid_by: 'Ana',
  });
  assert.equal(added.isError, false, added.text);
  const tx = transactionOf(added);
  assert.equal(tx.split.mode, 'shares');
  const byName = new Map(tx.split.parts.map((part) => [part.name, part.amount]));
  assert.equal(byName.get('Luis'), 1500);
  assert.equal(byName.get('Ana'), 750);
  assert.equal(byName.get('Marta'), 750);
  // "Cena" is a food keyword: categoria autocategorizada.
  assert.equal(tx.category, 'food');
  assert.equal(tx.categoryLabel, 'Comida');

  // Foreign currency without rate: the fake rates table (1 EUR = 1.25 USD) gives 0.8.
  const dollars = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Taxi en Nueva York',
    amount: '10',
    currency: 'USD',
    paid_by: 'Ana',
    split_between: ['Ana', 'Luis'],
  });
  assert.equal(dollars.isError, false, dollars.text);
  const converted = transactionOf(dollars);
  assert.equal(converted.currency, 'USD');
  assert.equal(converted.rate, 0.8);
  assert.equal(converted.amount, 1000);
  assert.equal(converted.amountInGroupCurrency, 800);
  assert.match(dollars.text, /8,00/);
});

test('add_expense con líneas, impuestos y propina calcula el reparto', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  const ticket = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena del puerto',
    paid_by: 'Ana',
    items: [
      { title: 'Paella', amount: '20', members: ['Ana', 'Luis'] },
      { title: 'Vino', amount: '10', members: ['Ana', 'Luis', 'Marta'] },
    ],
    tax: '3',
    tip: '2',
  });
  assert.equal(ticket.isError, false, ticket.text);
  const tx = transactionOf(ticket);
  assert.equal(tx.amount, 3500);
  assert.equal(tx.itemization?.tax, 300);
  assert.equal(tx.itemization?.tip, 200);
  assert.equal(tx.itemization?.items.length, 2);
  assert.equal(tx.split.mode, 'exact');
  const total = tx.split.parts.reduce((sum, part) => sum + part.amount, 0);
  assert.equal(total, 3500);
  assert.match(ticket.text, /Por artículos: 2 líneas · impuestos 3,00/);

  const mismatched = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena mal sumada',
    amount: '30',
    paid_by: 'Ana',
    items: [{ title: 'Paella', amount: '20', members: ['Ana'] }],
  });
  assert.equal(mismatched.isError, true);
  assert.match(mismatched.text, /no cuadra/);

  const withSplit = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Otra',
    paid_by: 'Ana',
    items: [{ title: 'Paella', amount: '20', members: ['Ana'] }],
    split_mode: 'equal',
  });
  assert.equal(withSplit.isError, true);
  assert.match(withSplit.text, /quita split_mode/);
});

test('add_expense sube tickets locales y get_transaction los enlaza', async (t) => {
  const env = await setup(t);
  const dir = tempDir(t);
  const photo = join(dir, 'ticket.png');
  writeFileSync(photo, TINY_PNG);
  const fake = join(dir, 'ticket.jpg');
  writeFileSync(fake, Buffer.from('%PDF-1.4 no soy una foto'));

  await newGroup(env);
  const added = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Supermercado',
    amount: '24,90',
    paid_by: 'Marta',
    receipt_paths: [photo],
  });
  assert.equal(added.isError, false, added.text);
  assert.match(added.text, /Tickets: 1 adjunto/);
  const id = transactionOf(added).id;

  const detail = await env.call('get_transaction', { group: 'Viaje a Cádiz', transaction_id: id });
  const tx = transactionOf(detail);
  assert.equal(tx.receipts.length, 1);
  assert.match(tx.receipts[0].url, /\/api\/groups\/.+\/attachments\/.+/);
  assert.match(detail.text, /Tickets:/);

  const wrongType = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Con extensión mentirosa',
    amount: '5',
    paid_by: 'Marta',
    receipt_paths: [fake],
  });
  assert.equal(wrongType.isError, true);
  assert.match(wrongType.text, /extensión de/);

  const missing = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Sin archivo',
    amount: '5',
    paid_by: 'Marta',
    receipt_paths: [join(dir, 'no-existe.png')],
  });
  assert.equal(missing.isError, true);
  assert.match(missing.text, /No encuentro el archivo/);
});

test('repeat crea movimientos periódicos y set_recurrence los quita', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  const added = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Alquiler',
    amount: '600',
    paid_by: 'Ana',
    date: iso(10),
    repeat: { every: 'month', interval: 1, until: iso(200) },
  });
  assert.equal(added.isError, false, added.text);
  assert.match(added.text, /Se repite: Cada mes/);
  const tx = transactionOf(added);
  assert.deepEqual(tx.recurrence, { freq: 'month', interval: 1, until: iso(200) });
  assert.equal(tx.recurrenceLabel?.startsWith('Cada mes'), true);

  const view = await env.call('get_group', { group: 'Viaje a Cádiz' });
  assert.match(view.text, /Se repiten:/);
  assert.equal(structuredList(view, 'recurring').length, 1);

  const cleared = await env.call('set_recurrence', {
    group: 'Viaje a Cádiz',
    transaction_id: tx.id,
  });
  assert.equal(cleared.isError, false, cleared.text);
  assert.match(cleared.text, /ya no se repite/);
  assert.equal(transactionOf(cleared).recurrence, null);

  const again = await env.call('set_recurrence', {
    group: 'Viaje a Cádiz',
    transaction_id: tx.id,
    repeat: { every: 'semana', interval: 2 },
  });
  assert.equal(again.isError, false, again.text);
  assert.match(again.text, /Cada 2 semanas/);

  const payment = await env.call('add_payment', {
    group: 'Viaje a Cádiz',
    from: 'Luis',
    to: 'Ana',
    amount: '5',
  });
  const transferId = transactionOf(payment).id;
  const rejected = await env.call('set_recurrence', {
    group: 'Viaje a Cádiz',
    transaction_id: transferId,
    repeat: { every: 'month' },
  });
  assert.equal(rejected.isError, true);
  assert.match(rejected.text, /no se puede repetir/);

  const badUnit = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Raro',
    amount: '5',
    paid_by: 'Ana',
    repeat: { every: 'fortnight' },
  });
  assert.equal(badUnit.isError, true);
  assert.match(badUnit.text, /periodicidad/);
});

test('duplicate_transaction copia importes, reparto y tickets', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena',
    amount: '30',
    paid_by: 'Ana',
    split_between: ['Ana', 'Luis'],
    date: iso(-5),
  });
  const id = await transactionId(env, 'Viaje a Cádiz', 'Cena');
  const copy = await env.call('duplicate_transaction', {
    group: 'Viaje a Cádiz',
    transaction_id: id,
    title: 'Cena (otra vez)',
  });
  assert.equal(copy.isError, false, copy.text);
  const tx = transactionOf(copy);
  assert.equal(tx.title, 'Cena (otra vez)');
  assert.equal(tx.amount, 3000);
  assert.equal(tx.date, todayISO());
  assert.equal(tx.split.parts.length, 2);
  assert.equal(copy.structured?.copiedFrom, id);
});

test('settle_up con only apunta solo un pago', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena',
    amount: '45,20',
    paid_by: 'Ana',
  });
  const partial = await env.call('settle_up', {
    group: 'Viaje a Cádiz',
    only: { from: 'Luis' },
    record: true,
  });
  assert.equal(partial.isError, false, partial.text);
  assert.equal(structuredList(partial, 'recorded').length, 1);
  const remaining = structuredList<{ fromName: string; toName: string }>(partial, 'remaining');
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].fromName, 'Marta');
  assert.equal(remaining[0].toName, 'Ana');

  const gone = await env.call('settle_up', {
    group: 'Viaje a Cádiz',
    only: { from: 'Ana' },
  });
  assert.equal(gone.isError, true);
  assert.match(gone.text, /No hay ningún pago sugerido/);
});

test('who_pays_next y remind avisan al que debe', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena',
    amount: '30',
    paid_by: 'Ana',
  });

  const next = await env.call('who_pays_next', { group: 'Viaje a Cádiz' });
  assert.equal(next.isError, false, next.text);
  const who = next.structured?.whoPaysNext as { name: string; owes: string } | undefined;
  assert.equal(who?.name, 'Luis');
  assert.match(next.text, /Le toca pagar a Luis/);

  const reminded = await env.call('remind', {
    group: 'Viaje a Cádiz',
    from: 'Luis',
    to: 'Ana',
  });
  assert.equal(reminded.isError, false, reminded.text);
  const reminders = structuredList<{ reminderText: string; amountText: string }>(
    reminded,
    'reminders',
  );
  assert.equal(reminders.length, 1);
  assert.match(reminders[0].reminderText, /Hola Luis/);
  assert.match(reminders[0].reminderText, /Cuadra/);
  assert.match(reminded.text, /Copia el texto/);

  const activity = await env.call('get_activity', { group: 'Viaje a Cádiz', limit: 10 });
  const nudges = structuredList<{ kind: string }>(activity, 'items').filter(
    (item) => item.kind === 'nudge',
  );
  assert.equal(nudges.length, 1);

  // The API rejects a second reminder for the same debt within 12 hours.
  const twice = await env.call('remind', { group: 'Viaje a Cádiz', all: true });
  assert.equal(twice.isError, false, twice.text);
  assert.match(twice.text, /No pude recordar a Luis/);
  assert.match(twice.text, /12 horas|recordado/);

  const nobody = await env.call('remind', { group: 'Viaje a Cádiz' });
  assert.equal(nobody.isError, true);
  assert.match(nobody.text, /all: true/);
});

test('update_member guarda peso, datos de pago y si entra en los repartos', async (t) => {
  const env = await setup(t);
  await newGroup(env);

  const updated = await env.call('update_member', {
    group: 'Viaje a Cádiz',
    member: 'Luis',
    weight: 1.5,
    payment_info: 'ES91 2100 0418 4502 0005 1332\nbizum 600111222',
  });
  assert.equal(updated.isError, false, updated.text);
  const member = updated.structured?.member as
    | { weight: number; paymentInfo: string; archived: boolean }
    | undefined;
  assert.equal(member?.weight, 1.5);
  assert.match(member?.paymentInfo ?? '', /ES91/);

  const methods = await env.call('payment_methods', { group: 'Viaje a Cádiz', member: 'Luis' });
  assert.equal(methods.isError, false, methods.text);
  const list = structuredList<{ kind: string; copy: string }>(methods, 'methods');
  assert.deepEqual(list.map((entry) => entry.kind).sort(), ['bizum', 'iban']);
  assert.match(methods.text, /IBAN|bizum/i);

  const out = await env.call('update_member', {
    group: 'Viaje a Cádiz',
    member: 'Luis',
    include_in_new: false,
  });
  assert.equal(out.isError, false, out.text);
  assert.equal((out.structured?.member as { archived: boolean }).archived, true);

  const nothing = await env.call('update_member', { group: 'Viaje a Cádiz', member: 'Luis' });
  assert.equal(nothing.isError, true);
  assert.match(nothing.text, /qué cambiar/);

  const badWeight = await env.call('update_member', {
    group: 'Viaje a Cádiz',
    member: 'Luis',
    weight: 400,
  });
  assert.equal(badWeight.isError, true);
  assert.match(badWeight.text, /entre 0,01 y 100/);
});

test('update_group_settings y share_links gestionan el grupo', async (t) => {
  const env = await setup(t);
  await newGroup(env);

  const settings = await env.call('update_group_settings', {
    group: 'Viaje a Cádiz',
    name: 'Viaje a Cádiz 2027',
    emoji: '🏝️',
    reminders: false,
    fixed_rates: { USD: 0.9 },
    custom_categories: [{ key: 'c_padel', label: 'Pádel', emoji: '🎾', color: '#00aaff' }],
  });
  assert.equal(settings.isError, false, settings.text);
  const group = settings.structured?.group as
    | { name: string; emoji: string; reminders: boolean; fixedRates: Record<string, number>; customCategories: unknown[] }
    | undefined;
  assert.equal(group?.name, 'Viaje a Cádiz 2027');
  assert.equal(group?.emoji, '🏝️');
  assert.equal(group?.reminders, false);
  assert.equal(group?.fixedRates.USD, 0.9);
  assert.equal(group?.customCategories.length, 1);

  // The custom category can be used and shows its label.
  const expense = await env.call('add_expense', {
    group: 'Viaje a Cádiz 2027',
    title: 'Pista de pádel',
    amount: '20',
    paid_by: 'Ana',
    category: 'c_padel',
  });
  assert.equal(expense.isError, false, expense.text);
  assert.equal(transactionOf(expense).categoryLabel, 'Pádel');
  // The fixed rate wins over the live one for USD.
  const dollars = await env.call('add_expense', {
    group: 'Viaje a Cádiz 2027',
    title: 'Cena en Miami',
    amount: '10',
    currency: 'USD',
    paid_by: 'Ana',
  });
  assert.equal(transactionOf(dollars).rate, 0.9);

  const links = await env.call('share_links', { group: 'Viaje a Cádiz 2027' });
  assert.equal(links.isError, false, links.text);
  const first = links.structured as {
    access: string;
    editLink: string;
    editCode: string;
    readLink: string;
    readCode: string;
    ownerLink: string | null;
  };
  assert.match(first.editLink, /^cuadra:\/\/g\//);
  assert.match(first.readLink, /^cuadra:\/\/g\//);
  assert.ok(first.readCode.length >= 16);
  assert.notEqual(first.editCode, first.readCode);
  if (first.access === 'owner') assert.match(first.ownerLink ?? '', /^cuadra:\/\/g\//);

  const rotated = await env.call('share_links', { group: 'Viaje a Cádiz 2027', rotate_read: true });
  assert.equal(rotated.isError, false, rotated.text);
  const second = rotated.structured as { readCode: string; rotated: boolean };
  assert.notEqual(second.readCode, first.readCode);
  assert.equal(second.rotated, true);
  assert.match(rotated.text, /ya no funciona/);

  const empty = await env.call('update_group_settings', { group: 'Viaje a Cádiz 2027' });
  assert.equal(empty.isError, true);
  assert.match(empty.text, /qué cambiar/);
});

test('un enlace de solo lectura no deja apuntar nada', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  const links = await env.call('share_links', { group: 'Viaje a Cádiz' });
  const readCode = (links.structured as { readCode: string }).readCode;

  const joined = await env.call('join_group', { link_or_id: readCode });
  assert.equal(joined.isError, false, joined.text);

  const view = await env.call('get_group', { group: readCode });
  assert.equal(view.isError, false, view.text);
  assert.match(view.text, /solo lectura/);
  const group = view.structured?.group as { access: string; id: string } | undefined;
  assert.equal(group?.access, 'read');
  assert.equal(group?.id, readCode);

  const write = await env.call('add_expense', {
    group: readCode,
    title: 'Cena',
    amount: '10',
    paid_by: 'Ana',
  });
  assert.equal(write.isError, true);
  assert.match(write.text, /solo lectura/);
});

test('get_rates y convert usan los tipos del servidor', async (t) => {
  const env = await setup(t);

  const rates = await env.call('get_rates', { base: 'EUR' });
  assert.equal(rates.isError, false, rates.text);
  assert.equal((rates.structured?.rates as Record<string, number>).USD, 1.25);
  assert.match(rates.text, /1 EUR = 1\.25 USD/);

  const converted = await env.call('convert', { amount: '100', from: 'EUR', to: 'USD' });
  assert.equal(converted.isError, false, converted.text);
  assert.equal(converted.structured?.converted, 12500);
  assert.equal(converted.structured?.rate, 1.25);
  assert.match(converted.text, /125,00/);

  const same = await env.call('convert', { amount: '5', from: 'EUR', to: 'EUR' });
  assert.equal(same.isError, false, same.text);

  const unknown = await env.call('convert', { amount: '5', from: 'EUR', to: 'JPY' });
  assert.equal(unknown.isError, true);
  assert.match(unknown.text, /no tiene el cambio/);
});

test('stats filtra por fechas y persona', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena',
    amount: '30',
    paid_by: 'Ana',
    date: '2020-01-10',
    split_between: ['Ana'],
  });
  await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Taxi',
    amount: '12',
    paid_by: 'Luis',
    date: '2023-06-05',
    split_between: ['Luis'],
  });

  const all = await env.call('stats', { group: 'Viaje a Cádiz' });
  assert.equal(all.isError, false, all.text);
  assert.equal(all.structured?.total, 4200);

  const ranged = await env.call('stats', {
    group: 'Viaje a Cádiz',
    from: '2023-01-01',
    to: '2023-12-31',
  });
  assert.equal(ranged.isError, false, ranged.text);
  assert.equal(ranged.structured?.total, 1200);
  assert.match(ranged.text, /2023-06: 12,00/);

  const byMember = await env.call('stats', { group: 'Viaje a Cádiz', member: 'Luis' });
  assert.equal(byMember.structured?.total, 1200);
  const byAna = await env.call('stats', { group: 'Viaje a Cádiz', member: 'Ana' });
  assert.equal(byAna.structured?.total, 3000);

  const badRange = await env.call('stats', {
    group: 'Viaje a Cádiz',
    from: '2023-06-01',
    to: '2023-01-01',
  });
  assert.equal(badRange.isError, true);
  assert.match(badRange.text, /posterior/);

  const badDate = await env.call('stats', { group: 'Viaje a Cádiz', from: '01/06/2023' });
  assert.equal(badDate.isError, true);
  assert.match(badDate.text, /AAAA-MM-DD/);
});

test('export_xlsx descarga el libro a un archivo', async (t) => {
  const env = await setup(t);
  const dir = tempDir(t);
  await newGroup(env);
  await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena',
    amount: '30',
    paid_by: 'Ana',
  });

  const target = join(dir, 'viaje.xlsx');
  const exported = await env.call('export_xlsx', { group: 'Viaje a Cádiz', path: target });
  assert.equal(exported.isError, false, exported.text);
  assert.equal(exported.structured?.path, target);
  const bytes = readFileSync(target);
  assert.ok(bytes.length > 1000, 'el xlsx debe tener contenido');
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);

  const wrong = await env.call('export_xlsx', {
    group: 'Viaje a Cádiz',
    path: join(dir, 'viaje.csv'),
  });
  assert.equal(wrong.isError, true);
  assert.match(wrong.text, /\.xlsx/);

  const defaultPath = await env.call('export_xlsx', { group: 'Viaje a Cádiz' });
  assert.equal(defaultPath.isError, false, defaultPath.text);
  const written = String(defaultPath.structured?.path);
  t.after(() => rmSync(written, { force: true }));
  assert.ok(readFileSync(written).length > 1000);
});

test('import_balances crea traspasos «Saldo importado» y exige suma cero', async (t) => {
  const env = await setup(t);
  await newGroup(env);

  const bad = await env.call('import_balances', {
    group: 'Viaje a Cádiz',
    balances: { Ana: '30', Luis: '-10' },
  });
  assert.equal(bad.isError, true);
  assert.match(bad.text, /sumar 0/);

  const imported = await env.call('import_balances', {
    group: 'Viaje a Cádiz',
    balances: { Ana: '30', Luis: '-20', Marta: '-10' },
  });
  assert.equal(imported.isError, false, imported.text);
  const recorded = structuredList<{ title: string; kind: string }>(imported, 'recorded');
  assert.equal(recorded.length, 2);
  for (const tx of recorded) {
    assert.equal(tx.title, 'Saldo importado');
    assert.equal(tx.kind, 'transfer');
  }

  // Importar saldos crea justo esos saldos: el total gastado sigue a cero.
  const view = await env.call('get_group', { group: 'Viaje a Cádiz' });
  assert.equal((view.structured?.total as number), 0);
  const balances = structuredList<{ name: string; net: number }>(view, 'balances');
  const byName = new Map(balances.map((balance) => [balance.name, balance.net]));
  assert.equal(byName.get('Ana'), 3000);
  assert.equal(byName.get('Luis'), -2000);
  assert.equal(byName.get('Marta'), -1000);
  assert.match(view.text, /Ana: \+30,00/);
  const suggestions = structuredList<{ toName: string }>(view, 'suggestedPayments');
  assert.equal(suggestions.length, 2);
  for (const payment of suggestions) assert.equal(payment.toName, 'Ana');

  const zero = await env.call('import_balances', {
    group: 'Viaje a Cádiz',
    balances: { Ana: '0', Luis: '0' },
  });
  assert.equal(zero.isError, false, zero.text);
  assert.match(zero.text, /no hay nada que importar/);
});

test('import_splitwise_csv importa el total y crea los miembros que faltan', async (t) => {
  const env = await setup(t);
  const dir = tempDir(t);
  const csv = [
    'Date,Description,Category,Cost,Currency,Ana,Luis,Marta',
    '2026-01-10,Cena,Food,45.20,EUR,15.07,15.07,15.06',
    '2026-01-11,Taxi,Transport,20.00,EUR,10.00,5.00,5.00',
    'Total balance,,,,,25.07,-20.07,-5.00',
    '',
  ].join('\n');
  const path = join(dir, 'piso-de-chamberi.csv');
  writeFileSync(path, csv);

  const created = await env.call('import_splitwise_csv', { path });
  assert.equal(created.isError, false, created.text);
  assert.equal(created.structured?.createdGroup, true);
  assert.equal(created.structured?.groupName, 'piso-de-chamberi');
  assert.equal(created.structured?.fromTotalRow, true);
  const recorded = structuredList<{ title: string; amount: number }>(created, 'recorded');
  assert.equal(recorded.length, 2);
  for (const tx of recorded) assert.equal(tx.title, 'Saldo importado');
  assert.equal(recorded.reduce((sum, tx) => sum + tx.amount, 0), 2507);

  const view = await env.call('get_group', { group: 'piso-de-chamberi' });
  assert.equal(view.isError, false, view.text);
  assert.match(view.text, /Ana, Luis, Marta/);
  const imported = structuredList<{ name: string; net: number }>(view, 'balances');
  const nets = new Map(imported.map((balance) => [balance.name, balance.net]));
  assert.equal(nets.get('Ana'), 2507);
  assert.equal(nets.get('Luis'), -2007);
  assert.equal(nets.get('Marta'), -500);

  // Second import into an existing group: members are added, balances still import.
  const group = await newGroup(env, { name: 'Piso nuevo', members: ['Ana'] });
  assert.ok(group.length > 0);
  const into = await env.call('import_splitwise_csv', { group: 'Piso nuevo', path });
  assert.equal(into.isError, false, into.text);
  assert.equal(into.structured?.createdGroup, false);
  assert.deepEqual(into.structured?.addedMembers, ['Luis', 'Marta']);
  assert.equal(structuredList(into, 'recorded').length, 2);

  const missing = await env.call('import_splitwise_csv', { path: join(dir, 'nope.csv') });
  assert.equal(missing.isError, true);
  assert.match(missing.text, /No puedo leer/);

  const notCsv = join(dir, 'raro.csv');
  writeFileSync(notCsv, 'hola,que,tal\n1,2,3\n');
  const rejected = await env.call('import_splitwise_csv', { path: notCsv });
  assert.equal(rejected.isError, true);
  assert.match(rejected.text, /Splitwise|saldos/);
});

test('similar_group copia miembros, deudas y movimientos periódicos', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  await env.call('update_member', {
    group: 'Viaje a Cádiz',
    member: 'Luis',
    weight: 2,
    payment_info: 'ES91 2100 0418 4502 0005 1332',
  });
  await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena',
    amount: '60',
    paid_by: 'Ana',
    date: iso(-10),
  });
  await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Alquiler',
    amount: '500',
    paid_by: 'Ana',
    date: iso(15),
    repeat: { every: 'month' },
  });

  const similar = await env.call('similar_group', {
    group: 'Viaje a Cádiz',
    name: 'Viaje a Cádiz 2',
    archive_old: true,
  });
  assert.equal(similar.isError, false, similar.text);
  assert.equal(similar.structured?.copiedTemplates, 1);
  assert.equal(similar.structured?.archivedOld, true);

  const created = similar.structured?.group as
    | { id: string; name: string; members: { name: string; weight: number }[] }
    | undefined;
  assert.equal(created?.name, 'Viaje a Cádiz 2');
  assert.deepEqual(
    created?.members.map((member) => member.name),
    ['Ana', 'Luis', 'Marta'],
  );
  assert.equal(created?.members.find((member) => member.name === 'Luis')?.weight, 2);

  const debts = structuredList<{ title: string }>(similar, 'importedDebts');
  assert.ok(debts.length > 0);
  for (const tx of debts) assert.equal(tx.title, 'Saldo importado');

  const newGroupView = await env.call('get_group', { group: 'Viaje a Cádiz 2' });
  assert.equal(newGroupView.isError, false, newGroupView.text);
  assert.match(newGroupView.text, /Se repiten:/);
  const members = (newGroupView.structured?.group as { members: { name: string; paymentInfo: string }[] })
    .members;
  assert.match(members.find((member) => member.name === 'Luis')?.paymentInfo ?? '', /ES91/);

  const old = await env.call('get_group', { group: 'Viaje a Cádiz' });
  assert.match(old.text, /archivado/);
});

test('las herramientas que leen archivos locales fallan por HTTP', async (t) => {
  const env = await setup(t, { localFiles: false });
  const dir = tempDir(t);
  const photo = join(dir, 'ticket.png');
  writeFileSync(photo, TINY_PNG);
  const csv = join(dir, 'grupo.csv');
  writeFileSync(csv, 'Date,Description,Category,Cost,Currency,Ana\n2026-01-10,Cena,Food,10,EUR,0\n');

  await newGroup(env);

  const receipt = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena',
    amount: '10',
    paid_by: 'Ana',
    receipt_paths: [photo],
  });
  assert.equal(receipt.isError, true);
  assert.match(receipt.text, /HTTP/);

  const xlsx = await env.call('export_xlsx', { group: 'Viaje a Cádiz' });
  assert.equal(xlsx.isError, true);
  assert.match(xlsx.text, /HTTP/);

  const imported = await env.call('import_splitwise_csv', { path: csv });
  assert.equal(imported.isError, true);
  assert.match(imported.text, /HTTP/);
});

test('prompts y el recurso cuadra://group/{id} responden con datos del grupo', async (t) => {
  const env = await setup(t);
  const groupId = await newGroup(env);
  await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena',
    amount: '30',
    paid_by: 'Ana',
  });

  const prompts = await env.prompts();
  const names = prompts.map((prompt) => prompt.name);
  assert.ok(names.includes('resumen_grupo'));
  assert.ok(names.includes('apuntar_ticket'));

  const summary = await env.prompt('resumen_grupo', { group: 'Viaje a Cádiz' });
  assert.match(summary, /Viaje a Cádiz/);
  assert.match(summary, /Saldos/);
  assert.match(summary, /Pagos que lo dejan todo a cero/);

  const ticket = await env.prompt('apuntar_ticket', { group: 'Viaje a Cádiz' });
  assert.match(ticket, /add_expense/);
  assert.match(ticket, /items/);

  const resource = await env.readResource(`cuadra://group/${groupId}`);
  const payload = JSON.parse(resource) as {
    group: { name: string };
    balances: { name: string; net: number }[];
    suggestedPayments: { fromName: string }[];
    transactions: { title: string }[];
  };
  assert.equal(payload.group.name, 'Viaje a Cádiz');
  assert.equal(payload.balances.length, 3);
  assert.equal(payload.suggestedPayments.length, 2);
  assert.equal(payload.transactions[0].title, 'Cena');

  const unknown = await env.readResource('cuadra://group/aaaaaaaaaaaaaaaaaaaaaa');
  assert.match(unknown, /error/);
});
