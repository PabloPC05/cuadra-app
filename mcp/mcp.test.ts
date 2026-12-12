// End-to-end tests for the Cuadra MCP server: a real API on a random port, a real
// MCP client over the in-memory transport, and a temporary registry file.
// The harness (fake rates, temp dirs) lives in testing.ts.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  newGroup,
  rawCreateGroup,
  rawDeleteGroup,
  setup,
  structuredList,
  transactionId,
} from './testing.ts';

// --------------------------------------------------------------------- tests

test('tools/list anuncia todas las herramientas con anotaciones', async (t) => {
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
  ];
  for (const name of expected) {
    assert.ok(names.includes(name), `falta la herramienta ${name}`);
  }

  const getGroup = tools.find((tool) => tool.name === 'get_group');
  assert.equal(getGroup?.readOnlyHint, true);
  const deleteTx = tools.find((tool) => tool.name === 'delete_transaction');
  assert.equal(deleteTx?.destructiveHint, true);
  assert.equal(deleteTx?.readOnlyHint, false);
  for (const tool of tools) {
    assert.ok(tool.description.length > 20, `descripción pobre en ${tool.name}`);
  }
});

test('create_group registra el grupo y list_groups lo resume', async (t) => {
  const env = await setup(t);
  const empty = await env.call('list_groups');
  assert.equal(empty.isError, false);
  assert.match(empty.text, /Todavía no conozco ningún grupo/);

  const created = await env.call('create_group', {
    name: 'Viaje a Cádiz',
    currency: 'EUR',
    members: ['Ana', 'Luis', 'Marta'],
    emoji: '🏖️',
  });
  assert.equal(created.isError, false, created.text);
  assert.match(created.text, /Viaje a Cádiz/);
  assert.match(created.text, /cuadra:\/\/g\//);
  const group = created.structured?.group as { id: string; currency: string };
  assert.equal(group.currency, 'EUR');
  assert.equal(group.id.length, 22);
  assert.deepEqual(env.registry(), [{ id: group.id, name: 'Viaje a Cádiz' }]);

  const listed = await env.call('list_groups');
  assert.match(listed.text, /Viaje a Cádiz/);
  assert.match(listed.text, /3 miembros/);
  assert.match(listed.text, /0,00/);
});

test('add_expense reparte a partes iguales y get_group cuadra los saldos', async (t) => {
  const env = await setup(t);
  await newGroup(env);

  const added = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena',
    amount: '45,20',
    paid_by: 'Ana',
  });
  assert.equal(added.isError, false, added.text);
  assert.match(added.text, /15,07/);
  assert.match(added.text, /15,06/);
  assert.match(added.text, /Comida/);

  const view = await env.call('get_group', { group: 'Viaje a Cádiz' });
  assert.equal(view.isError, false, view.text);
  const balances = structuredList<{ name: string; net: number }>(view, 'balances');
  const byName = new Map(balances.map((balance) => [balance.name, balance.net]));
  assert.equal(byName.get('Ana'), 3013);
  assert.equal(byName.get('Luis'), -1507);
  assert.equal(byName.get('Marta'), -1506);
  assert.equal(balances.reduce((sum, balance) => sum + balance.net, 0), 0);

  assert.match(view.text, /Total gastado: 45,20/);
  const suggestions = structuredList<{ fromName: string; toName: string; amount: number }>(
    view,
    'suggestedPayments',
  );
  assert.equal(suggestions.length, 2);
  assert.equal(suggestions.reduce((sum, payment) => sum + payment.amount, 0), 3013);
  for (const payment of suggestions) assert.equal(payment.toName, 'Ana');
});

test('add_expense acepta reparto exacto', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  const added = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Alojamiento',
    amount: '30',
    paid_by: 'Luis',
    split_mode: 'exact',
    split_values: { Ana: '10', Luis: '12,50', Marta: '7.50' },
  });
  assert.equal(added.isError, false, added.text);
  assert.match(added.text, /Ana 10,00/);
  assert.match(added.text, /Luis 12,50/);
  assert.match(added.text, /Marta 7,50/);
  assert.match(added.text, /importes exactos/);

  const view = await env.call('get_group', { group: 'Viaje a Cádiz' });
  const balances = structuredList<{ name: string; net: number }>(view, 'balances');
  const byName = new Map(balances.map((balance) => [balance.name, balance.net]));
  assert.equal(byName.get('Luis'), 1750);
  assert.equal(byName.get('Ana'), -1000);
  assert.equal(byName.get('Marta'), -750);
});

test('add_expense acepta reparto por porcentajes', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  const added = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Regalo de Marta',
    amount: '100',
    paid_by: 'Marta',
    split_mode: 'percent',
    split_values: { Ana: 50, Luis: 25, Marta: 25 },
  });
  assert.equal(added.isError, false, added.text);
  assert.match(added.text, /Ana 50,00/);
  assert.match(added.text, /Luis 25,00/);
  assert.match(added.text, /Marta 25,00/);
  assert.match(added.text, /porcentajes/);
});

test('add_expense admite varios pagadores y reparto parcial', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  const added = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Gasolina',
    amount: '60',
    paid_by: [
      { member: 'Ana', amount: '20' },
      { member: 'Luis', amount: '40' },
    ],
    split_between: ['Ana', 'Luis'],
  });
  assert.equal(added.isError, false, added.text);
  assert.match(added.text, /Ana 20,00/);
  assert.match(added.text, /Luis 40,00/);

  const view = await env.call('get_group', { group: 'Viaje a Cádiz' });
  const balances = structuredList<{ name: string; net: number }>(view, 'balances');
  const byName = new Map(balances.map((balance) => [balance.name, balance.net]));
  assert.equal(byName.get('Ana'), -1000);
  assert.equal(byName.get('Luis'), 1000);
  assert.equal(byName.get('Marta'), 0);
});

test('add_payment apunta un traspaso y mueve los saldos', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena',
    amount: '45,20',
    paid_by: 'Ana',
  });
  const payment = await env.call('add_payment', {
    group: 'Viaje a Cádiz',
    from: 'Luis',
    to: 'Ana',
    amount: '10',
    date: '2026-03-01',
  });
  assert.equal(payment.isError, false, payment.text);
  assert.match(payment.text, /Luis → Ana/);
  assert.match(payment.text, /10,00/);

  const view = await env.call('get_group', { group: 'Viaje a Cádiz' });
  const balances = structuredList<{ name: string; net: number }>(view, 'balances');
  const byName = new Map(balances.map((balance) => [balance.name, balance.net]));
  assert.equal(byName.get('Ana'), 2013);
  assert.equal(byName.get('Luis'), -507);
});

test('add_income reparte un reembolso con received_by', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  const income = await env.call('add_income', {
    group: 'Viaje a Cádiz',
    title: 'Reembolso del hotel',
    amount: '30',
    received_by: 'Ana',
    split_between: ['Ana', 'Luis', 'Marta'],
  });
  assert.equal(income.isError, false, income.text);
  assert.match(income.text, /Ingreso/);

  const view = await env.call('get_group', { group: 'Viaje a Cádiz' });
  const balances = structuredList<{ name: string; net: number }>(view, 'balances');
  const byName = new Map(balances.map((balance) => [balance.name, balance.net]));
  assert.equal(byName.get('Ana'), -2000);
  assert.equal(byName.get('Luis'), 1000);
  assert.equal(byName.get('Marta'), 1000);
});

test('settle_up sugiere los pagos y con record=true deja todo a cero', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena',
    amount: '45,20',
    paid_by: 'Ana',
  });
  await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Taxi',
    amount: '20',
    paid_by: 'Luis',
    split_between: ['Luis', 'Marta'],
  });

  const preview = await env.call('settle_up', { group: 'Viaje a Cádiz' });
  assert.equal(preview.isError, false, preview.text);
  assert.match(preview.text, /hacen falta/);
  const payments = structuredList<{ amount: number }>(preview, 'payments');
  assert.ok(payments.length > 0);
  assert.deepEqual(structuredList(preview, 'recorded'), []);

  const settled = await env.call('settle_up', { group: 'Viaje a Cádiz', record: true });
  assert.equal(settled.isError, false, settled.text);
  assert.match(settled.text, /saldos están a cero/);
  assert.equal(structuredList(settled, 'recorded').length, payments.length);
  assert.deepEqual(structuredList(settled, 'remaining'), []);

  const view = await env.call('get_group', { group: 'Viaje a Cádiz' });
  for (const balance of structuredList<{ net: number }>(view, 'balances')) {
    assert.equal(balance.net, 0);
  }
  assert.match(view.text, /nadie debe nada/);
});

test('los nombres se resuelven sin acentos, sin mayúsculas y por prefijo', async (t) => {
  const env = await setup(t);
  await newGroup(env, { name: 'Viaje a Cádiz', members: ['Ana', 'Luis', 'Marta'] });

  const byLooseGroup = await env.call('add_expense', {
    group: 'viaje a cadiz',
    title: 'Cena',
    amount: '30',
    paid_by: 'ANA',
  });
  assert.equal(byLooseGroup.isError, false, byLooseGroup.text);

  const byPrefix = await env.call('add_expense', {
    group: 'VIAJE',
    title: 'Copas',
    amount: '9',
    paid_by: 'mar',
    split_between: ['ana', 'lu'],
  });
  assert.equal(byPrefix.isError, false, byPrefix.text);
  assert.match(byPrefix.text, /Marta/);
  assert.match(byPrefix.text, /Ana 4,50/);

  const ambiguous = await newGroup(env, { name: 'Piso', members: ['Ana', 'Ana María'] });
  assert.ok(ambiguous.length > 0);
  const failed = await env.call('add_expense', {
    group: 'Piso',
    title: 'Luz',
    amount: '30',
    paid_by: 'an',
  });
  assert.equal(failed.isError, true);
  assert.match(failed.text, /Ana María/);
  assert.match(failed.text, /nombre completo/);

  const unknownMember = await env.call('add_expense', {
    group: 'Piso',
    title: 'Agua',
    amount: '10',
    paid_by: 'Pepe',
  });
  assert.equal(unknownMember.isError, true);
  assert.match(unknownMember.text, /no es nadie/);
  assert.match(unknownMember.text, /miembros: Ana, Ana María/);

  const unknownGroup = await env.call('get_group', { group: 'Lisboa' });
  assert.equal(unknownGroup.isError, true);
  assert.match(unknownGroup.text, /No conozco ningún grupo/);
  assert.match(unknownGroup.text, /Viaje a Cádiz/);
});

test('los errores de validación llegan como isError con el mensaje en español', async (t) => {
  const env = await setup(t);
  await newGroup(env);

  const zero = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Nada',
    amount: '0',
    paid_by: 'Ana',
  });
  assert.equal(zero.isError, true);
  assert.match(zero.text, /mayor que 0/);

  const badSum = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena',
    amount: '30',
    paid_by: 'Ana',
    split_mode: 'exact',
    split_values: { Ana: '10', Luis: '10' },
  });
  assert.equal(badSum.isError, true);
  assert.match(badSum.text, /sumar exactamente el total/);

  const badPercent = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena',
    amount: '30',
    paid_by: 'Ana',
    split_mode: 'percent',
    split_values: { Ana: 50, Luis: 40 },
  });
  assert.equal(badPercent.isError, true);
  assert.match(badPercent.text, /porcentajes deben sumar 100/);

  // JPY is not in the fake rates table: without `rate` there is nothing to convert with.
  const badCurrency = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena en yenes',
    amount: '3000',
    currency: 'JPY',
    paid_by: 'Ana',
  });
  assert.equal(badCurrency.isError, true);
  assert.match(badCurrency.text, /tipo de cambio/);

  const nothingStored = await env.call('list_transactions', { group: 'Viaje a Cádiz' });
  assert.equal(nothingStored.isError, false);
  assert.equal(structuredList(nothingStored, 'transactions').length, 0);
});

test('una moneda extranjera necesita rate y se convierte a la del grupo', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  const added = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena en Suiza',
    amount: '50',
    currency: 'CHF',
    rate: 1.05,
    paid_by: 'Ana',
    split_between: ['Ana', 'Luis'],
  });
  assert.equal(added.isError, false, added.text);
  assert.match(added.text, /52,50/);

  const view = await env.call('get_group', { group: 'Viaje a Cádiz' });
  assert.match(view.text, /Total gastado: 52,50/);
});

test('update_transaction y delete_transaction mantienen el grupo coherente', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena',
    amount: '30',
    paid_by: 'Ana',
  });
  const id = await transactionId(env, 'Viaje a Cádiz', 'Cena');

  const updated = await env.call('update_transaction', {
    group: 'Viaje a Cádiz',
    transaction_id: id,
    title: 'Cena (corregida)',
    amount: '40',
  });
  assert.equal(updated.isError, false, updated.text);
  assert.match(updated.text, /Cena \(corregida\)/);
  assert.match(updated.text, /40,00/);

  const view = await env.call('get_group', { group: 'Viaje a Cádiz' });
  assert.match(view.text, /Total gastado: 40,00/);
  const balances = structuredList<{ name: string; net: number }>(view, 'balances');
  const byName = new Map(balances.map((balance) => [balance.name, balance.net]));
  assert.equal(byName.get('Ana'), 2666);
  assert.equal(byName.get('Luis'), -1333);
  assert.equal(byName.get('Marta'), -1333);

  const removed = await env.call('delete_transaction', {
    group: 'Viaje a Cádiz',
    transaction_id: id,
  });
  assert.equal(removed.isError, false, removed.text);
  assert.match(removed.text, /Cena \(corregida\)/);

  const after = await env.call('list_transactions', { group: 'Viaje a Cádiz' });
  assert.equal(structuredList(after, 'transactions').length, 0);

  const missing = await env.call('delete_transaction', {
    group: 'Viaje a Cádiz',
    transaction_id: id,
  });
  assert.equal(missing.isError, true);
  assert.match(missing.text, /No encuentro el movimiento/);
});

test('update_transaction edita un pago sin repartirlo', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  await env.call('add_payment', {
    group: 'Viaje a Cádiz',
    from: 'Luis',
    to: 'Ana',
    amount: '10',
  });
  const id = await transactionId(env, 'Viaje a Cádiz', 'Pago de Luis a Ana');

  const edited = await env.call('update_transaction', {
    group: 'Viaje a Cádiz',
    transaction_id: id,
    amount: '15',
    note: 'devuelto en mano',
  });
  assert.equal(edited.isError, false, edited.text);
  assert.match(edited.text, /15,00/);
  assert.match(edited.text, /devuelto en mano/);

  const rejected = await env.call('update_transaction', {
    group: 'Viaje a Cádiz',
    transaction_id: id,
    split_between: ['Ana', 'Luis'],
  });
  assert.equal(rejected.isError, true);
  assert.match(rejected.text, /no se reparte/);
});

test('list_transactions filtra por texto, persona, tipo, fechas y límite', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena de bienvenida',
    amount: '30',
    paid_by: 'Ana',
    date: '2026-01-10',
    category: 'food',
  });
  await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Taxi al hotel',
    amount: '12',
    paid_by: 'Luis',
    date: '2026-02-05',
    category: 'transport',
    split_between: ['Luis', 'Ana'],
  });
  await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena de despedida',
    amount: '50',
    paid_by: 'Luis',
    date: '2026-02-20',
    split_between: ['Luis', 'Marta'],
  });
  await env.call('add_payment', {
    group: 'Viaje a Cádiz',
    from: 'Marta',
    to: 'Luis',
    amount: '5',
    date: '2026-02-21',
  });

  const all = await env.call('list_transactions', { group: 'Viaje a Cádiz' });
  assert.equal(structuredList(all, 'transactions').length, 4);

  const byQuery = await env.call('list_transactions', { group: 'Viaje a Cádiz', query: 'CENA' });
  assert.equal(structuredList(byQuery, 'transactions').length, 2);

  // Marta: la cena de bienvenida (reparto por defecto), la de despedida y el pago que hizo.
  const byMember = await env.call('list_transactions', { group: 'Viaje a Cádiz', member: 'marta' });
  assert.equal(structuredList(byMember, 'transactions').length, 3);

  const byKind = await env.call('list_transactions', { group: 'Viaje a Cádiz', kind: 'transfer' });
  const transfers = structuredList<{ kind: string }>(byKind, 'transactions');
  assert.equal(transfers.length, 1);
  assert.equal(transfers[0].kind, 'transfer');

  const byRange = await env.call('list_transactions', {
    group: 'Viaje a Cádiz',
    from_date: '2026-02-01',
    to_date: '2026-02-20',
  });
  assert.equal(structuredList(byRange, 'transactions').length, 2);

  const limited = await env.call('list_transactions', { group: 'Viaje a Cádiz', limit: 1 });
  assert.equal(structuredList(limited, 'transactions').length, 1);
  assert.match(limited.text, /mostrando 1 de 4/);

  const badDate = await env.call('list_transactions', { group: 'Viaje a Cádiz', from_date: '01/02/2026' });
  assert.equal(badDate.isError, true);
  assert.match(badDate.text, /AAAA-MM-DD/);
});

test('group_stats resume por categoría, persona y mes', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena',
    amount: '30',
    paid_by: 'Ana',
    date: '2026-01-10',
  });
  await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Taxi',
    amount: '12',
    paid_by: 'Luis',
    date: '2026-02-05',
  });

  const stats = await env.call('group_stats', { group: 'Viaje a Cádiz' });
  assert.equal(stats.isError, false, stats.text);
  assert.equal(stats.structured?.total, 4200);
  assert.match(stats.text, /Por categoría/);
  assert.match(stats.text, /Comida: 30,00/);
  assert.match(stats.text, /2026-01: 30,00/);
  assert.match(stats.text, /2026-02: 12,00/);
  assert.equal(structuredList(stats, 'byMember').length, 3);
});

test('export_csv devuelve el CSV del grupo', async (t) => {
  const env = await setup(t);
  await newGroup(env);
  await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena, con coma',
    amount: '30',
    paid_by: 'Ana',
    date: '2026-01-10',
  });

  const csv = await env.call('export_csv', { group: 'Viaje a Cádiz' });
  assert.equal(csv.isError, false, csv.text);
  assert.match(csv.text, /^date,kind,title,category,amount,currency,rate,amount_group,paid_by,split,note/);
  assert.match(csv.text, /"Cena, con coma"/);
  assert.match(csv.text, /,30\.00,EUR,1,30\.00,Ana: 30\.00,/);
});

test('add_member, rename_member y archive_member gestionan las personas', async (t) => {
  const env = await setup(t);
  await newGroup(env);

  const added = await env.call('add_member', { group: 'Viaje a Cádiz', name: 'Pep' });
  assert.equal(added.isError, false, added.text);
  assert.match(added.text, /Pep/);

  const renamed = await env.call('rename_member', {
    group: 'Viaje a Cádiz',
    member: 'pep',
    new_name: 'Pep Guardiola',
  });
  assert.equal(renamed.isError, false, renamed.text);
  assert.match(renamed.text, /Pep Guardiola/);

  const archived = await env.call('archive_member', {
    group: 'Viaje a Cádiz',
    member: 'Pep',
  });
  assert.equal(archived.isError, false, archived.text);
  assert.match(archived.text, /archivado/);

  const view = await env.call('get_group', { group: 'Viaje a Cádiz' });
  assert.match(view.text, /Pep Guardiola \(archivado\)/);

  // An archived member no longer takes part in the default split.
  const expense = await env.call('add_expense', {
    group: 'Viaje a Cádiz',
    title: 'Cena',
    amount: '30',
    paid_by: 'Ana',
  });
  assert.equal(expense.isError, false, expense.text);
  assert.match(expense.text, /Ana 10,00/);
  assert.doesNotMatch(expense.text, /Pep Guardiola/);
});

test('join_group añade un grupo a partir de su enlace', async (t) => {
  const env = await setup(t);
  const groupId = await rawCreateGroup(env, 'Piso de Chamberí', ['Ana', 'Luis']);
  assert.deepEqual(env.registry(), []);

  const joined = await env.call('join_group', { link_or_id: `${env.base}/#/g/${groupId}` });
  assert.equal(joined.isError, false, joined.text);
  assert.match(joined.text, /Piso de Chamberí/);
  assert.deepEqual(env.registry(), [{ id: groupId, name: 'Piso de Chamberí' }]);

  const listed = await env.call('list_groups');
  assert.match(listed.text, /Piso de Chamberí/);

  const unknown = await env.call('join_group', { link_or_id: `${env.base}/#/g/aaaaaaaaaaaaaaaaaaaaaa` });
  assert.equal(unknown.isError, true);
  assert.match(unknown.text, /no corresponde a ningún grupo/);
});

test('el registro olvida los grupos que devuelven 404', async (t) => {
  const env = await setup(t);
  const groupId = await newGroup(env);
  assert.equal(env.registry().length, 1);

  await rawDeleteGroup(env, groupId);

  const listed = await env.call('list_groups');
  assert.equal(listed.isError, false, listed.text);
  assert.deepEqual(structuredList(listed, 'groups'), []);
  assert.deepEqual(env.registry(), []);

  const byName = await env.call('get_group', { group: 'Viaje a Cádiz' });
  assert.equal(byName.isError, true);
  assert.match(byName.text, /No conozco ningún grupo/);
});
