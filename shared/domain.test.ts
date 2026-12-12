// Tests for the pure domain logic of Cuadra.
// Run with: node --disable-warning=ExperimentalWarning --test shared/domain.test.ts

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  activeTransactions,
  categoriesFor,
  categoryInfo,
  computeBalances,
  currencyInfo,
  defaultSplit,
  filteredStats,
  formatMoney,
  groupStats,
  guessCategory,
  isISODate,
  isScheduled,
  occurrenceDate,
  occurrencesBetween,
  pairwiseDebts,
  parseMoney,
  parsePaymentInfo,
  randomId,
  rateBetween,
  recurrenceLabel,
  reminderText,
  settlementPlan,
  simplifyDebts,
  splitAmount,
  splitFromItems,
  suggestedRate,
  toGroupCents,
  todayISO,
  transactionEffects,
  transactionsToCSV,
  validateTransaction,
  whoPaysNext,
  MAX_AMOUNT,
} from './domain.ts';
import type {
  Balance,
  Debt,
  Group,
  Itemization,
  Member,
  RatesTable,
  Recurrence,
  Split,
  Transaction,
  TransactionInput,
} from './types.ts';

// Intl (es-ES) separates the amount from the symbol with a NO-BREAK SPACE (U+00A0).
const NBSP = '\u00A0';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeMember(id: string, name: string, over: Partial<Member> = {}): Member {
  return {
    id,
    name,
    color: '#1c7ed6',
    archived: false,
    weight: 1,
    paymentInfo: '',
    photo: null,
    ...over,
  };
}

function makeGroup(over: Partial<Group> = {}): Group {
  return {
    id: 'g1',
    name: 'Viaje a Cádiz',
    emoji: '🏖️',
    currency: 'EUR',
    simplifyDebts: true,
    reminders: false,
    archived: false,
    fixedRates: {},
    customCategories: [],
    version: 3,
    createdAt: '2026-01-01T09:00:00.000Z',
    updatedAt: '2026-01-02T09:00:00.000Z',
    members: [
      makeMember('a', 'Ana'),
      makeMember('b', 'Luis'),
      makeMember('c', 'Marta', { archived: true }),
    ],
    ...over,
  };
}

function makeTx(over: Partial<Transaction> = {}): Transaction {
  return {
    id: 't1',
    groupId: 'g1',
    kind: 'expense',
    title: 'Cena',
    category: 'food',
    amount: 1000,
    currency: 'EUR',
    rate: 1,
    date: '2026-01-02',
    payers: [{ memberId: 'a', amount: 1000 }],
    split: {
      mode: 'equal',
      parts: [
        { memberId: 'a', value: 1 },
        { memberId: 'b', value: 1 },
        { memberId: 'c', value: 1 },
      ],
    },
    note: '',
    receipts: [],
    recurrence: null,
    recurringFrom: null,
    itemization: null,
    createdBy: null,
    updatedBy: null,
    createdAt: '2026-01-02T10:00:00.000Z',
    updatedAt: '2026-01-02T10:00:00.000Z',
    ...over,
  };
}

function makeInput(over: Partial<TransactionInput> = {}): TransactionInput {
  const { id: _id, groupId: _groupId, createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = makeTx();
  return { ...rest, ...over };
}

const equal = (...ids: string[]): Split => ({
  mode: 'equal',
  parts: ids.map((memberId) => ({ memberId, value: 1 })),
});

const sumOf = (values: number[]): number => values.reduce((a, b) => a + b, 0);

// ---------------------------------------------------------------------------
// currencyInfo
// ---------------------------------------------------------------------------

describe('currencyInfo', () => {
  it('returns the known currency data', () => {
    assert.deepEqual(currencyInfo('EUR'), { code: 'EUR', digits: 2, symbol: '€', name: 'Euro' });
    assert.equal(currencyInfo('JPY').digits, 0);
    assert.equal(currencyInfo('CLP').digits, 0);
  });

  it('falls back for unknown codes', () => {
    assert.deepEqual(currencyInfo('XYZ'), { code: 'XYZ', digits: 2, symbol: 'XYZ', name: 'XYZ' });
  });
});

// ---------------------------------------------------------------------------
// parseMoney
// ---------------------------------------------------------------------------

describe('parseMoney', () => {
  it('parses plain integers', () => {
    assert.equal(parseMoney('12', 'EUR'), 1200);
    assert.equal(parseMoney('16384', 'EUR'), 1638400);
    // A single decimal digit is always a decimal separator.
    assert.equal(parseMoney('1,2', 'EUR'), 120);
  });

  it('parses decimal amounts with both separators', () => {
    assert.equal(parseMoney('12,5', 'EUR'), 1250);
    assert.equal(parseMoney('12.50', 'EUR'), 1250);
    assert.equal(parseMoney('0,99', 'EUR'), 99);
  });

  it('parses thousand groupings', () => {
    assert.equal(parseMoney('1.234,56', 'EUR'), 123456);
    assert.equal(parseMoney('1,234.56', 'EUR'), 123456);
    assert.equal(parseMoney('1.234.567,89', 'EUR'), 123456789);
  });

  it('reads a single separator with exactly 3 trailing digits as thousands', () => {
    assert.equal(parseMoney('1.234', 'EUR'), 123400);
    assert.equal(parseMoney('1,234', 'EUR'), 123400);
    assert.equal(parseMoney('1.234', 'JPY'), 1234);
  });

  it('keeps a lone zero from being read as a thousands group', () => {
    // "0,005" is a fraction, not the grouping "0005": it rounds half up to 1 cent.
    assert.equal(parseMoney('0,005', 'EUR'), 1);
    assert.equal(parseMoney('0.005', 'EUR'), 1);
    assert.equal(parseMoney('0,004', 'EUR'), 0);
    assert.equal(parseMoney('0,015', 'EUR'), 2);
  });

  it('ignores surrounding spaces and currency symbols', () => {
    assert.equal(parseMoney(' 7 ', 'EUR'), 700);
    assert.equal(parseMoney('€ 3,20', 'EUR'), 320);
    assert.equal(parseMoney('3,20 €', 'EUR'), 320);
    assert.equal(parseMoney('1 234,56', 'EUR'), 123456);
    assert.equal(parseMoney('12 EUR', 'EUR'), 1200);
  });

  it('respects the currency digits', () => {
    assert.equal(parseMoney('12', 'JPY'), 12);
    assert.equal(parseMoney('12,4', 'JPY'), 12);
    assert.equal(parseMoney('12,5', 'JPY'), 13);
    assert.equal(parseMoney('1234', 'JPY'), 1234);
  });

  it('returns null for invalid input', () => {
    for (const bad of ['', '   ', 'abc', '-3', '1,2,3,4', '1.2.3.4', '12€34', '--1', '1e3']) {
      assert.equal(parseMoney(bad, 'EUR'), null, `esperaba null para ${JSON.stringify(bad)}`);
    }
  });

  it('rounds instead of truncating', () => {
    assert.equal(parseMoney('1,0055', 'EUR'), 101);
    assert.equal(parseMoney('1,0049', 'EUR'), 100);
    // Three trailing digits without a leading "0" are a thousands group, not a fraction.
    assert.equal(parseMoney('1,005', 'EUR'), 100500);
  });
});

// ---------------------------------------------------------------------------
// formatMoney
// ---------------------------------------------------------------------------

describe('formatMoney', () => {
  it('formats EUR the way Intl es-ES does', () => {
    assert.equal(formatMoney(123456, 'EUR'), `1234,56${NBSP}€`);
    assert.equal(formatMoney(1234, 'EUR'), `12,34${NBSP}€`);
    assert.equal(formatMoney(50, 'EUR'), `0,50${NBSP}€`);
    assert.equal(formatMoney(0, 'EUR'), `0,00${NBSP}€`);
  });

  it('groups only from 5 integer digits on', () => {
    assert.equal(formatMoney(1234567, 'EUR'), `12.345,67${NBSP}€`);
    assert.equal(formatMoney(123456789, 'EUR'), `1.234.567,89${NBSP}€`);
    assert.equal(formatMoney(99999, 'EUR'), `999,99${NBSP}€`);
  });

  it('formats JPY without decimals', () => {
    assert.equal(formatMoney(1234, 'JPY'), `1234${NBSP}¥`);
    assert.equal(formatMoney(123456, 'JPY'), `123.456${NBSP}¥`);
  });

  it('formats negatives with the locale minus sign', () => {
    assert.equal(formatMoney(-123456, 'EUR'), `-1234,56${NBSP}€`);
    assert.equal(formatMoney(-50, 'EUR'), `-0,50${NBSP}€`);
  });

  it('adds + only to positive amounts when signed', () => {
    assert.equal(formatMoney(1234, 'EUR', { signed: true }), `+12,34${NBSP}€`);
    assert.equal(formatMoney(-1234, 'EUR', { signed: true }), `-12,34${NBSP}€`);
    assert.equal(formatMoney(0, 'EUR', { signed: true }), `0,00${NBSP}€`);
    assert.equal(formatMoney(1234, 'JPY', { signed: true }), `+1234${NBSP}¥`);
  });

  it('matches Intl for a range of values', () => {
    const formatter = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' });
    for (const cents of [0, 1, 7, 99, 100, 1234, 99999, 100000, 1234567, -1, -123456]) {
      assert.equal(formatMoney(cents, 'EUR'), formatter.format(cents / 100));
    }
  });

  it('handles unknown currencies without throwing', () => {
    assert.equal(formatMoney(1234, 'XYZ'), `12,34${NBSP}XYZ`);
  });
});

// ---------------------------------------------------------------------------
// splitAmount
// ---------------------------------------------------------------------------

describe('splitAmount', () => {
  it('splits equally and breaks ties by part order', () => {
    const first = splitAmount(100, equal('a', 'b', 'c'));
    assert.deepEqual(first, { a: 34, b: 33, c: 33 });
    assert.equal(sumOf(Object.values(first)), 100);

    const reversed = splitAmount(100, equal('c', 'b', 'a'));
    assert.deepEqual(reversed, { c: 34, b: 33, a: 33 });
    assert.equal(sumOf(Object.values(reversed)), 100);
  });

  it('splits by shares', () => {
    const shares: Split = {
      mode: 'shares',
      parts: [
        { memberId: 'a', value: 1 },
        { memberId: 'b', value: 2 },
      ],
    };
    assert.deepEqual(splitAmount(300, shares), { a: 100, b: 200 });
    const odd = splitAmount(100, shares);
    assert.deepEqual(odd, { a: 33, b: 67 });
    assert.equal(sumOf(Object.values(odd)), 100);
  });

  it('splits by percent and gives the remainder to the largest part', () => {
    const percent: Split = {
      mode: 'percent',
      parts: [
        { memberId: 'a', value: 33.33 },
        { memberId: 'b', value: 33.33 },
        { memberId: 'c', value: 33.34 },
      ],
    };
    assert.deepEqual(splitAmount(100, percent), { a: 33, b: 33, c: 34 });
    const odd = splitAmount(7, percent);
    assert.equal(sumOf(Object.values(odd)), 7);
  });

  it('passes exact values through', () => {
    const exact: Split = {
      mode: 'exact',
      parts: [
        { memberId: 'a', value: 600 },
        { memberId: 'b', value: 400 },
      ],
    };
    assert.deepEqual(splitAmount(1000, exact), { a: 600, b: 400 });
    // No rebalancing: validation of the sum is the caller's job.
    assert.deepEqual(splitAmount(1000, { mode: 'exact', parts: [{ memberId: 'a', value: 10 }] }), { a: 10 });
  });

  it('includes parts that get 0', () => {
    const shares: Split = {
      mode: 'shares',
      parts: [
        { memberId: 'a', value: 1 },
        { memberId: 'b', value: 0 },
      ],
    };
    assert.deepEqual(splitAmount(100, shares), { a: 100, b: 0 });
  });

  it('always sums exactly to the amount (property test)', () => {
    const rand = mulberry32(7);
    for (let i = 0; i < 500; i += 1) {
      const amount = Math.floor(rand() * 1000000);
      const count = 1 + Math.floor(rand() * 6);
      const ids = Array.from({ length: count }, (_, k) => `m${k}`);
      for (const mode of ['equal', 'shares', 'percent'] as const) {
        const parts =
          mode === 'equal'
            ? ids.map((memberId) => ({ memberId, value: 1 }))
            : randomSplitParts(rand, ids, mode);
        const result = splitAmount(amount, { mode, parts });
        assert.equal(sumOf(Object.values(result)), amount);
        assert.deepEqual(Object.keys(result), ids);
        for (const value of Object.values(result)) {
          assert.ok(value >= 0);
          assert.ok(Number.isInteger(value));
        }
      }
    }
  });

  it('throws when there are no parts', () => {
    assert.throws(() => splitAmount(100, { mode: 'equal', parts: [] }), /partes/i);
  });
});

// ---------------------------------------------------------------------------
// toGroupCents
// ---------------------------------------------------------------------------

describe('toGroupCents', () => {
  it('returns the amount unchanged in the group currency, ignoring the rate', () => {
    assert.equal(toGroupCents({ amount: 1000, currency: 'EUR', rate: 5 }, 'EUR'), 1000);
    assert.equal(toGroupCents({ amount: 1234, currency: 'JPY', rate: 0.5 }, 'JPY'), 1234);
  });

  it('converts USD to EUR', () => {
    assert.equal(toGroupCents({ amount: 1000, currency: 'USD', rate: 0.92 }, 'EUR'), 920);
    assert.equal(toGroupCents({ amount: 333, currency: 'USD', rate: 0.92 }, 'EUR'), 306);
  });

  it('converts a 0-digit currency to EUR', () => {
    // 10000 ¥ = 100,00 ¥ -> 62,00 € at 1 ¥ = 0,0062 €
    assert.equal(toGroupCents({ amount: 10000, currency: 'JPY', rate: 0.0062 }, 'EUR'), 6200);
    assert.equal(toGroupCents({ amount: 1, currency: 'JPY', rate: 0.0062 }, 'EUR'), 1);
  });

  it('converts EUR to a 0-digit currency', () => {
    // 5,00 € -> 800 ¥ at 1 € = 160 ¥
    assert.equal(toGroupCents({ amount: 500, currency: 'EUR', rate: 160 }, 'JPY'), 800);
    assert.equal(toGroupCents({ amount: 1, currency: 'EUR', rate: 160 }, 'JPY'), 2);
  });

  it('rounds to the nearest minor unit', () => {
    assert.equal(toGroupCents({ amount: 100, currency: 'USD', rate: 0.925 }, 'EUR'), 93);
    assert.equal(toGroupCents({ amount: 100, currency: 'USD', rate: 0.924 }, 'EUR'), 92);
  });
});

// ---------------------------------------------------------------------------
// transactionEffects
// ---------------------------------------------------------------------------

describe('transactionEffects', () => {
  it('handles an expense with a single payer', () => {
    assert.deepEqual(transactionEffects(makeTx(), 'EUR'), { a: 666, b: -333, c: -333 });
  });

  it('handles an expense with several payers', () => {
    const effects = transactionEffects(
      makeTx({
        payers: [
          { memberId: 'a', amount: 600 },
          { memberId: 'b', amount: 400 },
        ],
      }),
      'EUR',
    );
    assert.deepEqual(effects, { a: 266, b: 67, c: -333 });
    assert.equal(sumOf(Object.values(effects)), 0);
  });

  it('handles an income as the opposite of an expense', () => {
    const effects = transactionEffects(
      makeTx({
        kind: 'income',
        payers: [{ memberId: 'a', amount: 1000 }],
        split: equal('a', 'b'),
      }),
      'EUR',
    );
    assert.deepEqual(effects, { a: -500, b: 500 });
  });

  it('handles a transfer between two members', () => {
    const effects = transactionEffects(
      makeTx({
        kind: 'transfer',
        category: 'transfer',
        title: 'Pago',
        amount: 500,
        payers: [{ memberId: 'c', amount: 500 }],
        split: { mode: 'exact', parts: [{ memberId: 'a', value: 500 }] },
      }),
      'EUR',
    );
    assert.deepEqual(effects, { c: 500, a: -500 });
  });

  it('converts foreign currency transactions', () => {
    const effects = transactionEffects(
      makeTx({
        currency: 'USD',
        rate: 0.92,
        amount: 1000,
        payers: [{ memberId: 'a', amount: 1000 }],
        split: equal('a', 'b'),
      }),
      'EUR',
    );
    assert.deepEqual(effects, { a: 460, b: -460 });
  });

  it('sums to exactly 0 for 500 random transactions (property test)', () => {
    const rand = mulberry32(12345);
    for (let i = 0; i < 500; i += 1) {
      const { tx, groupCurrency } = randomTransaction(rand, i);
      const effects = transactionEffects(tx, groupCurrency);
      const total = sumOf(Object.values(effects));
      assert.equal(total, 0, `la transacción ${i} no suma 0: ${JSON.stringify(tx)}`);
      assert.ok(Object.values(effects).every((value) => Number.isInteger(value)));
    }
  });
});

// ---------------------------------------------------------------------------
// computeBalances
// ---------------------------------------------------------------------------

describe('computeBalances', () => {
  it('reports paid, share and net in group.members order', () => {
    const balances = computeBalances(makeGroup(), [makeTx()]);
    assert.deepEqual(balances, [
      { memberId: 'a', paid: 1000, share: 334, net: 666 },
      { memberId: 'b', paid: 0, share: 333, net: -333 },
      { memberId: 'c', paid: 0, share: 333, net: -333 },
    ]);
  });

  it('includes archived members', () => {
    const group = makeGroup({
      members: [
        makeMember('a', 'Ana', { archived: true }),
        makeMember('b', 'Luis'),
      ],
    });
    const balances = computeBalances(group, [makeTx({ split: equal('a', 'b') })]);
    assert.deepEqual(balances.map((b) => b.memberId), ['a', 'b']);
    assert.deepEqual(balances, [
      { memberId: 'a', paid: 1000, share: 500, net: 500 },
      { memberId: 'b', paid: 0, share: 500, net: -500 },
    ]);
  });

  it('adds transfers to net but not to paid/share', () => {
    const group = makeGroup();
    const expense = makeTx({ amount: 1000, split: equal('a', 'b') });
    // Luis paga a Ana su parte (500).
    const transfer = makeTx({
      kind: 'transfer',
      category: 'transfer',
      title: 'Pago a Ana',
      amount: 500,
      payers: [{ memberId: 'b', amount: 500 }],
      split: { mode: 'exact', parts: [{ memberId: 'a', value: 500 }] },
      date: '2026-01-03',
    });
    const balances = computeBalances(group, [expense, transfer]);
    const byId = new Map(balances.map((b) => [b.memberId, b]));
    assert.equal(byId.get('a')?.paid, 1000);
    assert.equal(byId.get('a')?.share, 500);
    assert.equal(byId.get('a')?.net, 0);
    assert.equal(byId.get('b')?.paid, 0);
    assert.equal(byId.get('b')?.share, 500);
    assert.equal(byId.get('b')?.net, 0);
    assert.equal(byId.get('c')?.net, 0);
  });

  it('ignores income in paid and share', () => {
    const balances = computeBalances(makeGroup(), [
      makeTx({
        kind: 'income',
        title: 'Reembolso',
        amount: 900,
        payers: [{ memberId: 'a', amount: 900 }],
        split: equal('a', 'b', 'c'),
      }),
    ]);
    for (const balance of balances) {
      assert.equal(balance.paid, 0);
      assert.equal(balance.share, 0);
    }
    assert.deepEqual(balances.map((b) => b.net), [-600, 300, 300]);
  });

  it('keeps the sum of net at 0 (property test)', () => {
    const rand = mulberry32(999);
    const members = ['a', 'b', 'c', 'd', 'e'];
    const group = makeGroup({
      members: members.map((id) => makeMember(id, id.toUpperCase())),
    });
    const txs: Transaction[] = [];
    for (let i = 0; i < 400; i += 1) txs.push(randomTransactionWithGroup(rand, i, members).tx);
    const balances = computeBalances(group, txs);
    assert.equal(sumOf(balances.map((b) => b.net)), 0);
    assert.deepEqual(balances.map((b) => b.memberId), members);
    for (const balance of balances) {
      assert.ok(Number.isInteger(balance.paid));
      assert.ok(Number.isInteger(balance.share));
      assert.ok(Number.isInteger(balance.net));
    }
  });

  it('returns one zeroed balance per member for an empty group of transactions', () => {
    const balances = computeBalances(makeGroup(), []);
    assert.deepEqual(balances, [
      { memberId: 'a', paid: 0, share: 0, net: 0 },
      { memberId: 'b', paid: 0, share: 0, net: 0 },
      { memberId: 'c', paid: 0, share: 0, net: 0 },
    ]);
  });
});

// ---------------------------------------------------------------------------
// simplifyDebts
// ---------------------------------------------------------------------------

describe('simplifyDebts', () => {
  it('settles a classic three-person group', () => {
    const debts = simplifyDebts([
      { memberId: 'a', net: 300 },
      { memberId: 'b', net: -100 },
      { memberId: 'c', net: -200 },
    ]);
    assert.deepEqual(debts, [
      { from: 'c', to: 'a', amount: 200 },
      { from: 'b', to: 'a', amount: 100 },
    ]);
  });

  it('settles a four-person group with the greedy method', () => {
    const debts = simplifyDebts([
      { memberId: 'a', net: 600 },
      { memberId: 'b', net: 200 },
      { memberId: 'c', net: -500 },
      { memberId: 'd', net: -300 },
    ]);
    assert.deepEqual(debts, [
      { from: 'c', to: 'a', amount: 500 },
      { from: 'd', to: 'b', amount: 200 },
      { from: 'd', to: 'a', amount: 100 },
    ]);
  });

  it('returns [] when everybody is settled', () => {
    assert.deepEqual(
      simplifyDebts([
        { memberId: 'a', net: 0 },
        { memberId: 'b', net: 0 },
      ]),
      [],
    );
    assert.deepEqual(simplifyDebts([]), []);
  });

  it('binds ties to the order of balances', () => {
    const debts = simplifyDebts([
      { memberId: 'a', net: 100 },
      { memberId: 'b', net: 100 },
      { memberId: 'c', net: -100 },
      { memberId: 'd', net: -100 },
    ]);
    assert.deepEqual(debts, [
      { from: 'c', to: 'a', amount: 100 },
      { from: 'd', to: 'b', amount: 100 },
    ]);
  });

  it('produces at most (nonzero members - 1) debts and zeroes everybody (property test)', () => {
    const rand = mulberry32(4242);
    for (let round = 0; round < 300; round += 1) {
      const count = 2 + Math.floor(rand() * 6);
      // One debtor paying random amounts to the others: nets always sum to 0.
      const positives = randomParts(rand, Math.floor(rand() * 100000), count - 1);
      const nets = [-sumOf(positives), ...positives];
      // Settle some of them at random; the debtor absorbs the difference.
      for (let i = 1; i < count; i += 1) {
        if (rand() < 0.3) {
          nets[0] += nets[i];
          nets[i] = 0;
        }
      }
      const balances: Balance[] = nets.map((net, index) => ({
        memberId: `m${index}`,
        paid: 0,
        share: 0,
        net,
      }));
      assert.equal(sumOf(balances.map((b) => b.net)), 0);

      const debts = simplifyDebts(balances);
      const nonzero = balances.filter((b) => b.net !== 0).length;
      assert.ok(debts.length <= Math.max(0, nonzero - 1), `demasiadas deudas: ${debts.length} > ${nonzero - 1}`);

      const after = new Map(balances.map((b) => [b.memberId, b.net]));
      for (const debt of debts) {
        assert.ok(debt.amount > 0);
        assert.notEqual(debt.from, debt.to);
        assert.ok((after.get(debt.from) ?? 0) < 0);
        assert.ok((after.get(debt.to) ?? 0) > 0);
        after.set(debt.from, (after.get(debt.from) ?? 0) + debt.amount);
        after.set(debt.to, (after.get(debt.to) ?? 0) - debt.amount);
      }
      for (const [memberId, net] of after) {
        assert.equal(Math.abs(net), 0, `${memberId} no queda a cero`);
      }
    }
  });

  it('settles real balances computed from transactions', () => {
    const group = makeGroup({
      members: ['a', 'b', 'c', 'd'].map((id) => makeMember(id, id)),
    });
    const txs = [
      makeTx({ amount: 1200, payers: [{ memberId: 'a', amount: 1200 }], split: equal('a', 'b', 'c', 'd') }),
      makeTx({ amount: 800, date: '2026-01-03', payers: [{ memberId: 'd', amount: 800 }], split: equal('a', 'd') }),
    ];
    const balances = computeBalances(group, txs);
    const debts = simplifyDebts(balances);
    const after = new Map(balances.map((b) => [b.memberId, b.net]));
    for (const debt of debts) {
      after.set(debt.from, (after.get(debt.from) ?? 0) + debt.amount);
      after.set(debt.to, (after.get(debt.to) ?? 0) - debt.amount);
    }
    assert.deepEqual([...after.values()], [0, 0, 0, 0]);
  });
});

// ---------------------------------------------------------------------------
// validateTransaction
// ---------------------------------------------------------------------------

describe('validateTransaction', () => {
  const group = makeGroup();

  const expectValid = (input: TransactionInput): void => {
    assert.deepEqual(validateTransaction(input, group), []);
  };
  const expectError = (input: TransactionInput, message: string): void => {
    const errors = validateTransaction(input, group);
    assert.ok(
      errors.includes(message),
      `esperaba ${JSON.stringify(message)}, recibí ${JSON.stringify(errors)}`,
    );
  };

  it('accepts one valid transaction per kind and split mode', () => {
    expectValid(makeInput());
    expectValid(makeInput({ split: { mode: 'exact', parts: [{ memberId: 'a', value: 600 }, { memberId: 'b', value: 400 }] } }));
    expectValid(makeInput({ split: { mode: 'shares', parts: [{ memberId: 'a', value: 1 }, { memberId: 'b', value: 2 }] } }));
    expectValid(makeInput({ split: { mode: 'percent', parts: [{ memberId: 'a', value: 33.33 }, { memberId: 'b', value: 66.67 }] } }));
    expectValid(makeInput({ kind: 'income', title: 'Reembolso' }));
    expectValid(
      makeInput({
        kind: 'transfer',
        category: 'transfer',
        title: 'Pago a Luis',
        amount: 500,
        payers: [{ memberId: 'a', amount: 500 }],
        split: { mode: 'exact', parts: [{ memberId: 'b', value: 500 }] },
      }),
    );
  });

  it('accepts a foreign currency with a rate', () => {
    expectValid(makeInput({ currency: 'USD', rate: 0.92 }));
  });

  it('accepts archived members, since they still exist in the group', () => {
    expectValid(makeInput({ split: equal('a', 'c') }));
    expectValid(makeInput({ payers: [{ memberId: 'c', amount: 1000 }] }));
  });

  it('rejects a missing title', () => {
    expectError(makeInput({ title: '   ' }), 'El título es obligatorio.');
  });

  it('rejects a title longer than 120 characters', () => {
    expectError(makeInput({ title: 'x'.repeat(121) }), 'El título no puede superar los 120 caracteres.');
    expectValid(makeInput({ title: 'x'.repeat(120) }));
  });

  it('rejects a non-positive amount', () => {
    expectError(makeInput({ amount: 0, payers: [{ memberId: 'a', amount: 0 }] }), 'El importe debe ser mayor que 0 (en céntimos).');
    expectError(makeInput({ amount: -100 }), 'El importe debe ser mayor que 0 (en céntimos).');
    expectError(makeInput({ amount: 10.5 }), 'El importe debe ser mayor que 0 (en céntimos).');
  });

  it('rejects malformed currencies', () => {
    const message = 'La moneda debe ser un código de 3 letras mayúsculas.';
    expectError(makeInput({ currency: 'eur' }), message);
    expectError(makeInput({ currency: 'EURO' }), message);
    expectError(makeInput({ currency: '' }), message);
  });

  it('rejects a bad rate', () => {
    expectError(makeInput({ rate: 0 }), 'El tipo de cambio debe ser un número mayor que 0.');
    expectError(makeInput({ rate: -1 }), 'El tipo de cambio debe ser un número mayor que 0.');
    expectError(makeInput({ rate: Number.NaN }), 'El tipo de cambio debe ser un número mayor que 0.');
    expectError(makeInput({ currency: 'EUR', rate: 2 }), 'El tipo de cambio debe ser 1 cuando la moneda es la del grupo.');
  });

  it('rejects impossible dates', () => {
    const message = 'La fecha debe ser una fecha real con formato AAAA-MM-DD.';
    expectError(makeInput({ date: '2026-02-30' }), message);
    expectError(makeInput({ date: '2026-13-01' }), message);
    expectError(makeInput({ date: '26-01-01' }), message);
    expectError(makeInput({ date: 'ayer' }), message);
  });

  it('rejects payer problems', () => {
    expectError(makeInput({ payers: [] }), 'Debe haber al menos un pagador.');
    expectError(makeInput({ payers: [{ memberId: 'z', amount: 1000 }] }), 'Hay un pagador que no pertenece al grupo.');
    expectError(makeInput({ payers: [{ memberId: 'a', amount: 900 }] }), 'Los importes pagados deben sumar exactamente el total.');
    expectError(makeInput({ payers: [{ memberId: 'a', amount: 1000.5 }] }), 'Los importes pagados deben ser céntimos enteros y no negativos.');
    expectError(makeInput({ payers: [{ memberId: 'a', amount: 1200 }] }), 'Los importes pagados deben sumar exactamente el total.');
  });

  it('rejects split problems', () => {
    expectError(makeInput({ split: { mode: 'equal', parts: [] } }), 'Hay que repartir el importe entre al menos una persona.');
    expectError(makeInput({ split: { mode: 'equal', parts: [{ memberId: 'z', value: 1 }] } }), 'El reparto incluye a alguien que no pertenece al grupo.');
    expectError(makeInput({ split: equal('a', 'a') }), 'No se puede repetir a la misma persona en el reparto.');
    expectError(makeInput({ split: { mode: 'odd' as Split['mode'], parts: [{ memberId: 'a', value: 1 }] } }), 'El modo de reparto no es válido.');
  });

  it('rejects split amounts that do not add up', () => {
    expectError(
      makeInput({ split: { mode: 'exact', parts: [{ memberId: 'a', value: 600 }, { memberId: 'b', value: 300 }] } }),
      'Los importes del reparto deben sumar exactamente el total.',
    );
    expectError(
      makeInput({ split: { mode: 'percent', parts: [{ memberId: 'a', value: 50 }, { memberId: 'b', value: 49 }] } }),
      'Los porcentajes deben sumar 100.',
    );
  });

  it('tolerates percent rounding within 0.01', () => {
    expectValid(makeInput({ split: { mode: 'percent', parts: [{ memberId: 'a', value: 33.33 }, { memberId: 'b', value: 33.33 }, { memberId: 'c', value: 33.34 }] } }));
    expectValid(makeInput({ split: { mode: 'percent', parts: [{ memberId: 'a', value: 50 }, { memberId: 'b', value: 50.01 }] } }));
  });

  it('rejects bad shares', () => {
    expectError(makeInput({ split: { mode: 'shares', parts: [{ memberId: 'a', value: 0 }, { memberId: 'b', value: 0 }] } }), 'Al menos una parte debe ser mayor que 0.');
    expectError(makeInput({ split: { mode: 'shares', parts: [{ memberId: 'a', value: 1 }, { memberId: 'b', value: -1 }] } }), 'Las partes no pueden ser negativas.');
  });

  it('rejects malformed transfers', () => {
    const transfer = makeInput({
      kind: 'transfer',
      category: 'transfer',
      title: 'Pago',
      amount: 500,
      payers: [{ memberId: 'a', amount: 500 }],
      split: { mode: 'exact', parts: [{ memberId: 'b', value: 500 }] },
    });
    expectValid(transfer);
    expectError(
      { ...transfer, payers: [{ memberId: 'a', amount: 250 }, { memberId: 'b', amount: 250 }] },
      'Un pago debe tener exactamente un pagador.',
    );
    expectError(
      { ...transfer, split: { mode: 'exact', parts: [{ memberId: 'b', value: 250 }, { memberId: 'c', value: 250 }] } },
      'Un pago debe tener exactamente un destinatario (con el importe total).',
    );
    expectError(
      { ...transfer, payers: [{ memberId: 'a', amount: 500 }], split: { mode: 'equal', parts: [{ memberId: 'b', value: 1 }] } },
      'Un pago debe tener exactamente un destinatario (con el importe total).',
    );
    expectError(
      { ...transfer, payers: [{ memberId: 'a', amount: 500 }], split: { mode: 'exact', parts: [{ memberId: 'a', value: 500 }] } },
      'El pagador y el destinatario deben ser personas distintas.',
    );
  });

  it('rejects an unknown kind', () => {
    expectError(makeInput({ kind: 'refund' as TransactionInput['kind'] }), 'El tipo de movimiento no es válido.');
  });

  it('accepts a transfer without a title', () => {
    expectValid(
      makeInput({
        kind: 'transfer',
        category: 'transfer',
        title: '',
        amount: 500,
        payers: [{ memberId: 'a', amount: 500 }],
        split: { mode: 'exact', parts: [{ memberId: 'b', value: 500 }] },
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// isISODate / todayISO
// ---------------------------------------------------------------------------

describe('isISODate', () => {
  it('accepts real dates and rejects the rest', () => {
    assert.equal(isISODate('2026-01-02'), true);
    assert.equal(isISODate('2024-02-29'), true);
    assert.equal(isISODate('2026-02-29'), false);
    assert.equal(isISODate('2026-1-2'), false);
    assert.equal(isISODate('2026-01-02T00:00:00Z'), false);
    assert.equal(isISODate(''), false);
  });
});

describe('todayISO', () => {
  it('returns the local date as YYYY-MM-DD', () => {
    const today = todayISO();
    assert.match(today, /^\d{4}-\d{2}-\d{2}$/);
    const now = new Date();
    const expected = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('-');
    assert.equal(today, expected);
    assert.equal(isISODate(today), true);
  });
});

// ---------------------------------------------------------------------------
// groupStats
// ---------------------------------------------------------------------------

describe('groupStats', () => {
  const group = makeGroup();
  const txs = [
    makeTx({ id: 't1', date: '2026-01-02', amount: 1000, category: 'food' }),
    makeTx({
      id: 't2',
      date: '2026-02-10',
      title: 'Taxi',
      category: 'transport',
      amount: 800,
      payers: [{ memberId: 'b', amount: 800 }],
    }),
    makeTx({
      id: 't3',
      date: '2026-01-15',
      kind: 'income',
      title: 'Reembolso',
      category: 'other',
      amount: 500,
      payers: [{ memberId: 'a', amount: 500 }],
      split: equal('a', 'b'),
    }),
    makeTx({
      id: 't4',
      date: '2026-02-11',
      kind: 'transfer',
      category: 'transfer',
      title: 'Pago',
      amount: 300,
      payers: [{ memberId: 'c', amount: 300 }],
      split: { mode: 'exact', parts: [{ memberId: 'a', value: 300 }] },
    }),
  ];

  it('totals expenses minus incomes and ignores transfers', () => {
    assert.equal(groupStats(group, txs).total, 1300);
  });

  it('groups by category, largest first', () => {
    assert.deepEqual(groupStats(group, txs).byCategory, [
      { category: 'food', amount: 1000 },
      { category: 'transport', amount: 800 },
    ]);
  });

  it('reports paid and share per member in members order', () => {
    assert.deepEqual(groupStats(group, txs).byMember, [
      { memberId: 'a', paid: 500, share: 351 },
      { memberId: 'b', paid: 800, share: 350 },
      { memberId: 'c', paid: 0, share: 599 },
    ]);
  });

  it('groups by month chronologically', () => {
    assert.deepEqual(groupStats(group, txs).byMonth, [
      { month: '2026-01', amount: 1000 },
      { month: '2026-02', amount: 800 },
    ]);
  });

  it('is empty for a group with no transactions', () => {
    assert.deepEqual(groupStats(group, []), {
      total: 0,
      byCategory: [],
      byMember: [
        { memberId: 'a', paid: 0, share: 0 },
        { memberId: 'b', paid: 0, share: 0 },
        { memberId: 'c', paid: 0, share: 0 },
      ],
      byMonth: [],
    });
  });

  it('omits categories that add up to 0', () => {
    const stats = groupStats(group, [
      makeTx({ id: 'x1', category: 'gifts', amount: 0, payers: [{ memberId: 'a', amount: 0 }] }),
      makeTx({ id: 'x2', category: 'food', amount: 1000 }),
    ]);
    assert.deepEqual(stats.byCategory, [{ category: 'food', amount: 1000 }]);
  });
});

// ---------------------------------------------------------------------------
// transactionsToCSV
// ---------------------------------------------------------------------------

describe('transactionsToCSV', () => {
  const lines = (csv: string): string[] => csv.split('\r\n').filter((line) => line.length > 0);

  it('writes the documented header and CRLF line endings', () => {
    const csv = transactionsToCSV(makeGroup(), []);
    assert.equal(csv, 'date,kind,title,category,amount,currency,rate,amount_group,paid_by,split,note\r\n');
    assert.ok(!/(^|[^\r])\n/.test(csv));
  });

  it('writes one row per transaction, sorted by date ascending', () => {
    const csv = transactionsToCSV(makeGroup(), [
      makeTx({ id: 't3', date: '2026-02-10', title: 'Taxi', category: 'transport' }),
      makeTx({ id: 't1', date: '2026-01-02', title: 'Cena' }),
      makeTx({ id: 't2', date: '2026-01-15', title: 'Bar', category: 'drinks' }),
    ]);
    const rows = lines(csv);
    assert.equal(rows.length, 4);
    assert.deepEqual(
      rows.slice(1).map((row) => row.split(',')[0]),
      ['2026-01-02', '2026-01-15', '2026-02-10'],
    );
  });

  it('writes amounts as decimal strings and computes the group amount', () => {
    const csv = transactionsToCSV(makeGroup(), [
      makeTx({ amount: 1250, currency: 'USD', rate: 0.92, payers: [{ memberId: 'a', amount: 1250 }], split: equal('a', 'b') }),
    ]);
    const cells = lines(csv)[1].split(',');
    assert.deepEqual(cells.slice(0, 8), ['2026-01-02', 'expense', 'Cena', 'food', '12.50', 'USD', '0.92', '11.50']);
    assert.equal(cells[8], 'Ana: 12.50');
    assert.equal(cells[9], 'Ana: 6.25; Luis: 6.25');
  });

  it('writes 0-digit currencies without decimals', () => {
    const group = makeGroup({ currency: 'JPY' });
    const csv = transactionsToCSV(group, [
      makeTx({ currency: 'JPY', amount: 1234, payers: [{ memberId: 'b', amount: 1234 }], split: equal('a', 'b') }),
    ]);
    const cells = lines(csv)[1].split(',');
    assert.equal(cells[4], '1234');
    assert.equal(cells[7], '1234');
    assert.equal(cells[9], 'Ana: 617; Luis: 617');
  });

  it('quotes commas, quotes and line breaks (RFC 4180)', () => {
    const csv = transactionsToCSV(makeGroup(), [
      makeTx({ id: 'q1', title: 'Cena, con "amigos"', note: 'primera\nsegunda' }),
    ]);
    const row = lines(csv)[1];
    assert.ok(row.includes('"Cena, con ""amigos"""'), row);
    assert.ok(row.includes('"primera\nsegunda"'), row);
    const cells = parseCSVRow(row);
    assert.equal(cells[2], 'Cena, con "amigos"');
    assert.equal(cells[10], 'primera\nsegunda');
  });

  it('handles transfers and incomes', () => {
    const csv = transactionsToCSV(makeGroup(), [
      makeTx({
        kind: 'transfer',
        category: 'transfer',
        title: 'Pago',
        amount: 300,
        payers: [{ memberId: 'b', amount: 300 }],
        split: { mode: 'exact', parts: [{ memberId: 'a', value: 300 }] },
      }),
    ]);
    const cells = lines(csv)[1].split(',');
    assert.deepEqual(cells.slice(0, 4), ['2026-01-02', 'transfer', 'Pago', 'transfer']);
    assert.equal(cells[8], 'Luis: 3.00');
    assert.equal(cells[9], 'Ana: 3.00');
  });
});

// ---------------------------------------------------------------------------
// randomId
// ---------------------------------------------------------------------------

describe('randomId', () => {
  it('returns 22 base64url characters for the default 16 bytes', () => {
    for (let i = 0; i < 50; i += 1) {
      const id = randomId();
      assert.equal(id.length, 22);
      assert.match(id, /^[A-Za-z0-9_-]+$/);
    }
  });

  it('scales the length with the requested bytes', () => {
    assert.equal(randomId(8).length, 11);
    assert.equal(randomId(32).length, 43);
    assert.match(randomId(8), /^[A-Za-z0-9_-]{11}$/);
  });

  it('is random', () => {
    const ids = new Set(Array.from({ length: 200 }, () => randomId()));
    assert.equal(ids.size, 200);
  });
});

// ---------------------------------------------------------------------------
// Helpers: seeded PRNG and random-but-valid transactions
// ---------------------------------------------------------------------------

/** Deterministic PRNG (mulberry32) so the property tests are reproducible. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MEMBERS = ['a', 'b', 'c', 'd', 'e'];
const CURRENCY_POOL = ['EUR', 'USD', 'JPY'];
const RATES: Record<string, number> = { EUR: 1, USD: 0.92, JPY: 0.0062 };

/** `k` non-negative integers summing exactly to `total`. */
function randomParts(rand: () => number, total: number, k: number): number[] {
  const out: number[] = [];
  let rest = total;
  for (let i = 0; i < k - 1; i += 1) {
    const max = Math.floor(rest / (k - i));
    const value = Math.floor(rand() * (max + 1));
    out.push(value);
    rest -= value;
  }
  out.push(rest);
  return out;
}

/** Percentages with 2 decimals that sum to exactly 100. */
function randomPercents(rand: () => number, k: number): number[] {
  const weights = Array.from({ length: k }, () => 1 + Math.floor(rand() * 5));
  const total = sumOf(weights);
  const out = weights.map((w) => Math.floor(((w / total) * 10000)) / 100);
  let rest = Math.round((100 - sumOf(out)) * 100);
  let i = 0;
  while (rest > 0) {
    out[i % k] = Math.round((out[i % k] + 0.01) * 100) / 100;
    rest -= 1;
    i += 1;
  }
  return out;
}

/** Members of a random subset (always at least one). */
function randomSubset(rand: () => number, members: string[], max: number): string[] {
  const shuffled = [...members];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const count = 1 + Math.floor(rand() * Math.min(max, shuffled.length));
  return shuffled.slice(0, count);
}

function randomSplit(rand: () => number, ids: string[], amount: number): Split {
  const mode = ['equal', 'exact', 'shares', 'percent'][Math.floor(rand() * 4)] as Split['mode'];
  switch (mode) {
    case 'equal':
      return { mode, parts: ids.map((memberId) => ({ memberId, value: 1 })) };
    case 'shares':
      return { mode, parts: ids.map((memberId) => ({ memberId, value: 1 + Math.floor(rand() * 5) })) };
    case 'percent': {
      const values = randomPercents(rand, ids.length);
      return { mode, parts: ids.map((memberId, i) => ({ memberId, value: values[i] })) };
    }
    default: {
      const values = randomParts(rand, amount, ids.length);
      return { mode, parts: ids.map((memberId, i) => ({ memberId, value: values[i] })) };
    }
  }
}

function randomSplitParts(rand: () => number, ids: string[], mode: 'shares' | 'percent'): { memberId: string; value: number }[] {
  if (mode === 'shares') {
    return ids.map((memberId) => ({ memberId, value: 1 + Math.floor(rand() * 4) }));
  }
  const values = randomPercents(rand, ids.length);
  return ids.map((memberId, i) => ({ memberId, value: values[i] }));
}

function randomTransactionWithGroup(
  rand: () => number,
  index: number,
  members: string[],
): { tx: Transaction; groupCurrency: string } {
  const groupCurrency = CURRENCY_POOL[Math.floor(rand() * CURRENCY_POOL.length)];
  const currency = rand() < 0.4 ? groupCurrency : CURRENCY_POOL[Math.floor(rand() * CURRENCY_POOL.length)];
  const rate = currency === groupCurrency ? 1 : (RATES[currency] as number) / (RATES[groupCurrency] as number);
  const isZeroDigit = currencyInfo(currency).digits === 0;
  const amount = 1 + Math.floor(rand() * (isZeroDigit ? 100000 : 500000));
  const months = ['2026-01', '2026-02', '2026-03'];
  const date = `${months[Math.floor(rand() * months.length)]}-${String(1 + Math.floor(rand() * 28)).padStart(2, '0')}`;
  const kind = rand() < 0.2 ? 'transfer' : rand() < 0.3 ? 'income' : 'expense';

  if (kind === 'transfer') {
    const payer = members[Math.floor(rand() * members.length)];
    const other = members.filter((id) => id !== payer);
    const receiver = other[Math.floor(rand() * other.length)];
    return {
      groupCurrency,
      tx: makeTx({
        id: `r${index}`,
        kind,
        category: 'transfer',
        title: '',
        amount,
        currency,
        rate,
        date,
        payers: [{ memberId: payer, amount }],
        split: { mode: 'exact', parts: [{ memberId: receiver, value: amount }] },
      }),
    };
  }

  const payerIds = randomSubset(rand, members, 3);
  const payerAmounts = randomParts(rand, amount, payerIds.length);
  const splitIds = randomSubset(rand, members, 4);
  return {
    groupCurrency,
    tx: makeTx({
      id: `r${index}`,
      kind,
      category: kind === 'income' ? 'other' : 'food',
      title: kind === 'income' ? 'Reembolso' : 'Compra',
      amount,
      currency,
      rate,
      date,
      payers: payerIds.map((memberId, i) => ({ memberId, amount: payerAmounts[i] })),
      split: randomSplit(rand, splitIds, amount),
    }),
  };
}

function randomTransaction(rand: () => number, index: number): { tx: Transaction; groupCurrency: string } {
  return randomTransactionWithGroup(rand, index, MEMBERS);
}

/** Minimal RFC 4180 row parser, to check the CSV round-trips. */
function parseCSVRow(row: string): string[] {
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < row.length; i += 1) {
    const char = row[i];
    if (quoted) {
      if (char === '"' && row[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        current += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      cells.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells;
}

// ---------------------------------------------------------------------------
// Integration review additions
// ---------------------------------------------------------------------------

describe('review additions', () => {
  it('formats with narrow symbols and our own digits', () => {
    assert.equal(formatMoney(1250, 'USD'), `12,50${NBSP}$`);
    assert.equal(formatMoney(1250, 'GBP'), `12,50${NBSP}£`);
    assert.equal(formatMoney(123450, 'COP'), `1234,50${NBSP}$`);
  });

  it('splits huge amounts exactly (BigInt path)', () => {
    const amount = MAX_AMOUNT;
    const payers = [{ memberId: 'a', amount: 33_333_333_333 }, { memberId: 'b', amount: 66_666_666_666 }];
    const tx = makeTx({ amount, payers, split: equal('a', 'b', 'c') });
    const effects = transactionEffects(tx, 'EUR');
    assert.equal(sumOf(Object.values(effects)), 0);
    const shares = splitAmount(amount, { mode: 'shares', parts: [{ memberId: 'a', value: 1.5 }, { memberId: 'b', value: 2.25 }] });
    assert.equal(sumOf(Object.values(shares)), amount);
    assert.equal(shares.a, 40_000_000_000);
    assert.equal(shares.b, 59_999_999_999);
  });

  it('rejects negative split values, fractional exact cents and huge amounts', () => {
    const group = makeGroup();
    const negPercent = makeInput({ split: { mode: 'percent', parts: [{ memberId: 'a', value: 110 }, { memberId: 'b', value: -10 }] } });
    assert.ok(validateTransaction(negPercent, group).includes('Los valores del reparto no pueden ser negativos.'));
    const fractional = makeInput({ split: { mode: 'exact', parts: [{ memberId: 'a', value: 499.5 }, { memberId: 'b', value: 500.5 }] } });
    assert.ok(validateTransaction(fractional, group).includes('Los importes del reparto deben ser céntimos enteros.'));
    const huge = makeInput({ amount: MAX_AMOUNT + 1, payers: [{ memberId: 'a', amount: MAX_AMOUNT + 1 }] });
    assert.ok(validateTransaction(huge, group).includes('El importe es demasiado grande.'));
  });
});

// ---------------------------------------------------------------------------
// v2 — Settle Up parity
// ---------------------------------------------------------------------------

const recur = (
  freq: Recurrence['freq'],
  interval = 1,
  until: string | null = null,
): Recurrence => ({ freq, interval, until });

const activeGroup = (over: Partial<Group> = {}): Group =>
  makeGroup({
    members: [makeMember('a', 'Ana'), makeMember('b', 'Luis'), makeMember('c', 'Marta'), makeMember('d', 'Eva')],
    ...over,
  });

const customCategory = { key: 'c_pets', label: 'Mascotas', emoji: '🐶', color: '#e8590c' };

describe('rateBetween', () => {
  const table: RatesTable = {
    base: 'EUR',
    date: '2026-01-05',
    rates: { USD: 1.25, GBP: 0.8, JPY: 160, BAD: 0 },
  };

  it('is 1 for the same currency, even when the table does not list it', () => {
    assert.equal(rateBetween(table, 'EUR', 'EUR'), 1);
    assert.equal(rateBetween(table, 'CHF', 'CHF'), 1);
  });

  it('reads direct rates from the base currency', () => {
    assert.equal(rateBetween(table, 'EUR', 'USD'), 1.25);
    assert.equal(rateBetween(table, 'EUR', 'GBP'), 0.8);
    assert.equal(rateBetween(table, 'EUR', 'JPY'), 160);
  });

  it('inverts a rate for the opposite direction', () => {
    assert.equal(rateBetween(table, 'USD', 'EUR'), 0.8);
    assert.equal(rateBetween(table, 'GBP', 'EUR'), 1.25);
  });

  it('computes cross rates between two non-base currencies', () => {
    assert.equal(rateBetween(table, 'USD', 'GBP'), 0.64);
    assert.equal(rateBetween(table, 'JPY', 'USD'), 0.0078125);
    assert.equal(rateBetween(table, 'USD', 'JPY'), 128);
  });

  it('works with any base currency', () => {
    const gbp: RatesTable = { base: 'GBP', date: '2026-01-05', rates: { EUR: 1.2, USD: 1.5 } };
    assert.equal(rateBetween(gbp, 'GBP', 'USD'), 1.5);
    assert.equal(rateBetween(gbp, 'EUR', 'USD'), 1.25);
    assert.equal(rateBetween(gbp, 'USD', 'EUR'), 0.8);
    assert.equal(rateBetween(gbp, 'USD', 'GBP'), 0.666667);
  });

  it('rounds to 6 significant decimals', () => {
    const single: RatesTable = { base: 'EUR', date: '2026-01-05', rates: { USD: 1.1 } };
    assert.equal(rateBetween(single, 'USD', 'EUR'), 0.909091);
    assert.equal(rateBetween(single, 'EUR', 'USD'), 1.1);
  });

  it('returns null when a currency is missing or its rate is not positive', () => {
    assert.equal(rateBetween(table, 'CHF', 'EUR'), null);
    assert.equal(rateBetween(table, 'EUR', 'CHF'), null);
    assert.equal(rateBetween(table, 'CHF', 'SEK'), null);
    assert.equal(rateBetween(table, 'BAD', 'EUR'), null);
    assert.equal(rateBetween(table, 'EUR', 'BAD'), null);
    assert.equal(rateBetween(table, 'EUR', 'ZZZ'), null);
  });
});

describe('suggestedRate', () => {
  const table: RatesTable = { base: 'EUR', date: '2026-01-05', rates: { USD: 1.25, JPY: 160 } };

  it('is 1 for the group currency, whatever the table says', () => {
    assert.equal(suggestedRate(makeGroup({ fixedRates: { EUR: 3 } }), 'EUR', table), 1);
    assert.equal(suggestedRate(makeGroup(), 'EUR', null), 1);
  });

  it('prefers the group fixed rate over the live one', () => {
    const group = makeGroup({ fixedRates: { USD: 0.9 } });
    assert.equal(suggestedRate(group, 'USD', table), 0.9);
  });

  it('falls back to the live rate from the table', () => {
    // The table says 1 EUR = 1,25 USD, so one USD is 0,8 EUR into the group currency.
    assert.equal(suggestedRate(makeGroup(), 'USD', table), 0.8);
    assert.equal(suggestedRate(makeGroup(), 'JPY', table), 0.00625);
  });

  it('ignores invalid fixed rates', () => {
    const group = makeGroup({ fixedRates: { USD: 0 } });
    assert.equal(suggestedRate(group, 'USD', table), 0.8);
    assert.equal(suggestedRate(makeGroup({ fixedRates: { USD: Number.NaN } }), 'USD', table), 0.8);
  });

  it('returns null when there is no fixed rate and no live one', () => {
    assert.equal(suggestedRate(makeGroup(), 'USD', null), null);
    assert.equal(suggestedRate(makeGroup(), 'CHF', table), null);
    assert.equal(suggestedRate(makeGroup(), 'USD', { base: 'EUR', date: '2026-01-05', rates: {} }), null);
  });
});

describe('isScheduled / activeTransactions', () => {
  it('marks transactions dated after today as scheduled', () => {
    assert.equal(isScheduled({ date: '2026-01-03' }, '2026-01-02'), true);
    assert.equal(isScheduled({ date: '2026-02-01' }, '2026-01-02'), true);
    assert.equal(isScheduled({ date: '2026-01-02' }, '2026-01-02'), false);
    assert.equal(isScheduled({ date: '2026-01-01' }, '2026-01-02'), false);
  });

  it('drops only the scheduled transactions and keeps the order', () => {
    const txs = [
      { id: 'x1', date: '2026-01-01' },
      { id: 'x2', date: '2026-03-01' },
      { id: 'x3', date: '2026-01-05' },
      { id: 'x4', date: '2026-08-01' },
    ];
    assert.deepEqual(
      activeTransactions(txs, '2026-01-10').map((tx) => tx.id),
      ['x1', 'x3'],
    );
    assert.deepEqual(activeTransactions([], '2026-01-10'), []);
  });
});

describe('occurrenceDate', () => {
  it('returns the start itself for n = 0', () => {
    assert.equal(occurrenceDate('2026-01-31', recur('month'), 0), '2026-01-31');
  });

  it('clamps a monthly recurrence to the end of the month without drifting', () => {
    assert.equal(occurrenceDate('2026-01-31', recur('month'), 1), '2026-02-28');
    assert.equal(occurrenceDate('2026-01-31', recur('month'), 2), '2026-03-31');
    assert.equal(occurrenceDate('2026-01-31', recur('month'), 3), '2026-04-30');
    assert.equal(occurrenceDate('2026-01-31', recur('month'), 12), '2027-01-31');
    assert.equal(occurrenceDate('2026-01-31', recur('month'), 13), '2027-02-28');
  });

  it('uses February 29th in leap years', () => {
    assert.equal(occurrenceDate('2024-01-31', recur('month'), 1), '2024-02-29');
    assert.equal(occurrenceDate('2024-01-31', recur('month'), 2), '2024-03-31');
  });

  it('clamps from the start date, not from the previous occurrence', () => {
    const start = '2026-08-31';
    assert.equal(occurrenceDate(start, recur('month'), 1), '2026-09-30');
    assert.equal(occurrenceDate(start, recur('month'), 2), '2026-10-31');
    assert.equal(occurrenceDate(start, recur('month'), 6), '2027-02-28');
    assert.equal(occurrenceDate(start, recur('month'), 12), '2027-08-31');
  });

  it('clamps a yearly recurrence on February 29th', () => {
    assert.equal(occurrenceDate('2024-02-29', recur('year'), 1), '2025-02-28');
    assert.equal(occurrenceDate('2024-02-29', recur('year'), 4), '2028-02-29');
    assert.equal(occurrenceDate('2024-02-29', recur('year', 2), 1), '2026-02-28');
  });

  it('honours the interval for months', () => {
    assert.equal(occurrenceDate('2026-01-31', recur('month', 2), 1), '2026-03-31');
    assert.equal(occurrenceDate('2026-01-31', recur('month', 2), 2), '2026-05-31');
    assert.equal(occurrenceDate('2026-01-31', recur('month', 2), 6), '2027-01-31');
    assert.equal(occurrenceDate('2026-01-15', recur('month', 3), 4), '2027-01-15');
  });

  it('moves weeks and days by whole days', () => {
    assert.equal(occurrenceDate('2026-01-01', recur('week'), 1), '2026-01-08');
    assert.equal(occurrenceDate('2026-01-01', recur('week'), 2), '2026-01-15');
    assert.equal(occurrenceDate('2026-01-01', recur('week', 2), 3), '2026-02-12');
    assert.equal(occurrenceDate('2026-01-01', recur('day', 3), 5), '2026-01-16');
    assert.equal(occurrenceDate('2026-12-31', recur('day'), 1), '2027-01-01');
    assert.equal(occurrenceDate('2024-02-28', recur('day'), 1), '2024-02-29');
  });

  it('keeps the last valid day of each month without drifting', () => {
    const days = Array.from({ length: 12 }, (_, i) =>
      occurrenceDate('2026-01-31', recur('month'), i + 1).slice(8),
    );
    assert.deepEqual(days, ['28', '31', '30', '31', '30', '31', '31', '30', '31', '30', '31', '31']);
  });
});

describe('occurrencesBetween', () => {
  const monthly = recur('month');

  it('lists the occurrences inside the range, excluding the start', () => {
    assert.deepEqual(occurrencesBetween('2026-01-31', monthly, '2026-01-01', '2026-03-31'), [
      '2026-02-28',
      '2026-03-31',
    ]);
    // `after` is exclusive: the first result must be strictly later.
    assert.deepEqual(occurrencesBetween('2026-01-31', monthly, '2026-01-31', '2026-06-30'), [
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
      '2026-05-31',
      '2026-06-30',
    ]);
    assert.deepEqual(occurrencesBetween('2026-01-31', monthly, '2026-02-28', '2026-05-31'), [
      '2026-03-31',
      '2026-04-30',
      '2026-05-31',
    ]);
  });

  it('never returns the start date itself, even when it is inside the range', () => {
    assert.deepEqual(occurrencesBetween('2026-01-31', monthly, '2025-12-31', '2026-01-31'), []);
    assert.deepEqual(occurrencesBetween('2026-01-31', monthly, '2025-12-31', '2026-02-28'), [
      '2026-02-28',
    ]);
  });

  it('honours rec.until', () => {
    assert.deepEqual(occurrencesBetween('2026-01-31', recur('month', 1, '2026-04-15'), '2026-01-31', '2026-06-30'), [
      '2026-02-28',
      '2026-03-31',
    ]);
    // An end date before `after` means nothing fell due.
    assert.deepEqual(occurrencesBetween('2026-01-31', recur('month', 1, '2026-01-31'), '2026-01-31', '2026-12-31'), []);
  });

  it('stops at the limit', () => {
    assert.deepEqual(occurrencesBetween('2026-01-31', monthly, '2026-01-01', '2026-12-31', 2), [
      '2026-02-28',
      '2026-03-31',
    ]);
    assert.deepEqual(occurrencesBetween('2026-01-31', monthly, '2026-01-01', '2026-12-31', 0), []);
    assert.equal(occurrencesBetween('2020-01-01', recur('day'), '2019-12-31', '2021-12-31').length, 366);
  });

  it('returns weekly and daily occurrences in order', () => {
    assert.deepEqual(occurrencesBetween('2026-01-01', recur('week'), '2026-01-01', '2026-01-31'), [
      '2026-01-08',
      '2026-01-15',
      '2026-01-22',
      '2026-01-29',
    ]);
    assert.deepEqual(occurrencesBetween('2026-01-01', recur('day', 2), '2026-01-01', '2026-01-06'), [
      '2026-01-03',
      '2026-01-05',
    ]);
  });

  it('is empty when the range is empty or invalid', () => {
    assert.deepEqual(occurrencesBetween('2026-01-31', monthly, '2026-12-01', '2026-12-30'), []);
    assert.deepEqual(occurrencesBetween('2026-01-31', monthly, '2026-05-01', '2026-04-01'), []);
    assert.deepEqual(occurrencesBetween('no-date', monthly, '2026-01-01', '2026-12-31'), []);
  });

  it('never generates a scheduled occurrence twice (property test)', () => {
    const start = '2026-01-31';
    const rec = recur('month', 1, '2027-01-31');
    const all = occurrencesBetween(start, rec, '2025-01-01', '2027-06-30');
    assert.equal(new Set(all).size, all.length);
    const sorted = [...all].sort();
    assert.deepEqual(all, sorted);
    // Chained calls with `after = last generated` produce the same list.
    let after = '2025-01-01';
    const chained: string[] = [];
    for (;;) {
      const batch = occurrencesBetween(start, rec, after, '2027-06-30');
      if (batch.length === 0) break;
      chained.push(...batch);
      after = batch[batch.length - 1];
    }
    assert.deepEqual(chained, all);
  });
});

describe('recurrenceLabel', () => {
  it('names each frequency in Spanish', () => {
    assert.equal(recurrenceLabel(recur('day')), 'Cada día');
    assert.equal(recurrenceLabel(recur('week')), 'Cada semana');
    assert.equal(recurrenceLabel(recur('month')), 'Cada mes');
    assert.equal(recurrenceLabel(recur('year')), 'Cada año');
  });

  it('pluralises the interval', () => {
    assert.equal(recurrenceLabel(recur('day', 3)), 'Cada 3 días');
    assert.equal(recurrenceLabel(recur('week', 2)), 'Cada 2 semanas');
    assert.equal(recurrenceLabel(recur('month', 3)), 'Cada 3 meses');
    assert.equal(recurrenceLabel(recur('year', 2)), 'Cada 2 años');
  });

  it('appends the end date when set', () => {
    assert.equal(recurrenceLabel(recur('month', 1, '2026-01-05')), 'Cada mes hasta el 5 ene 2026');
    assert.equal(recurrenceLabel(recur('year', 2, '2026-12-03')), 'Cada 2 años hasta el 3 dic 2026');
    assert.equal(recurrenceLabel(recur('day', 1, '2026-09-30')), 'Cada día hasta el 30 sep 2026');
  });
});

describe('pairwiseDebts', () => {
  const group = activeGroup();

  it('gives every consumer a debt to the single payer', () => {
    const tx = makeTx({ amount: 1200, payers: [{ memberId: 'a', amount: 1200 }], split: equal('a', 'b', 'c') });
    assert.deepEqual(pairwiseDebts(group, [tx]), [
      { from: 'b', to: 'a', amount: 400 },
      { from: 'c', to: 'a', amount: 400 },
    ]);
  });

  it('shares a multi-payer expense proportionally', () => {
    const tx = makeTx({
      amount: 1000,
      payers: [
        { memberId: 'a', amount: 500 },
        { memberId: 'b', amount: 500 },
      ],
      split: equal('c', 'd'),
    });
    assert.deepEqual(pairwiseDebts(group, [tx]), [
      { from: 'c', to: 'a', amount: 250 },
      { from: 'c', to: 'b', amount: 250 },
      { from: 'd', to: 'a', amount: 250 },
      { from: 'd', to: 'b', amount: 250 },
    ]);
  });

  it('nets the two directions of a pair (expense plus transfer)', () => {
    const expense = makeTx({ amount: 900, payers: [{ memberId: 'a', amount: 900 }], split: equal('a', 'b', 'c') });
    const transfer = makeTx({
      kind: 'transfer',
      category: 'transfer',
      title: 'Pago',
      amount: 150,
      payers: [{ memberId: 'b', amount: 150 }],
      split: { mode: 'exact', parts: [{ memberId: 'a', value: 150 }] },
    });
    assert.deepEqual(pairwiseDebts(group, [expense, transfer]), [
      { from: 'c', to: 'a', amount: 300 },
      { from: 'b', to: 'a', amount: 150 },
    ]);
  });

  it('treats an income as the opposite of an expense', () => {
    const two = makeGroup({ members: [makeMember('a', 'Ana'), makeMember('b', 'Luis')] });
    const income = makeTx({
      kind: 'income',
      title: 'Reembolso',
      amount: 200,
      payers: [{ memberId: 'a', amount: 200 }],
      split: equal('a', 'b'),
    });
    // Ana cobró 200 que son mitad de Luis: se los debe ella a él.
    assert.deepEqual(pairwiseDebts(two, [income]), [{ from: 'a', to: 'b', amount: 100 }]);
  });

  it('returns [] when there is nothing to settle', () => {
    assert.deepEqual(pairwiseDebts(group, []), []);
    assert.deepEqual(
      pairwiseDebts(twoMembers(), [
        makeTx({ amount: 400, payers: [{ memberId: 'a', amount: 400 }], split: equal('a') }),
      ]),
      [],
    );
  });

  it('sorts by amount desc and then by member order', () => {
    const txs = [
      makeTx({ id: 'x1', amount: 100, payers: [{ memberId: 'd', amount: 100 }], split: equal('c') }),
      makeTx({ id: 'x2', amount: 900, payers: [{ memberId: 'b', amount: 900 }], split: equal('a') }),
      makeTx({ id: 'x3', amount: 900, payers: [{ memberId: 'a', amount: 900 }], split: equal('c') }),
    ];
    assert.deepEqual(pairwiseDebts(group, txs), [
      { from: 'a', to: 'b', amount: 900 },
      { from: 'c', to: 'a', amount: 900 },
      { from: 'c', to: 'd', amount: 100 },
    ]);
  });

  it('settles everybody exactly with random transactions (property test)', () => {
    const rand = mulberry32(20260106);
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const randomGroup = makeGroup({ members: ids.map((id) => makeMember(id, id.toUpperCase())) });
    for (let round = 0; round < 20; round += 1) {
      const txs: Transaction[] = [];
      for (let i = 0; i < 40; i += 1) txs.push(randomTransactionWithGroup(rand, i, ids).tx);
      const balances = computeBalances(randomGroup, txs);
      const debts = pairwiseDebts(randomGroup, txs);

      const after = new Map(balances.map((balance) => [balance.memberId, balance.net]));
      for (const debt of debts) {
        assert.ok(debt.amount > 0, 'una deuda debe ser positiva');
        assert.notEqual(debt.from, debt.to);
        after.set(debt.from, (after.get(debt.from) ?? 0) + debt.amount);
        after.set(debt.to, (after.get(debt.to) ?? 0) - debt.amount);
      }
      for (const [memberId, net] of after) {
        assert.equal(net, 0, `${memberId} no queda a cero en la ronda ${round}`);
      }

      // A debt can only exist between two people who were in the same transaction.
      const shared = new Set<string>();
      for (const tx of txs) {
        const payers = tx.payers.map((payer) => payer.memberId);
        const consumers = tx.split.parts.map((part) => part.memberId);
        for (const payer of payers) {
          for (const consumer of consumers) {
            if (payer === consumer) continue;
            shared.add(`${payer}|${consumer}`);
            shared.add(`${consumer}|${payer}`);
          }
        }
      }
      for (const debt of debts) {
        assert.ok(shared.has(`${debt.from}|${debt.to}`), `${debt.from} y ${debt.to} no comparten ningún movimiento`);
      }
    }
  });
});

/** The two-member group used by a couple of debt tests. */
function twoMembers(): Group {
  return makeGroup({ members: [makeMember('a', 'Ana'), makeMember('b', 'Luis')] });
}

describe('settlementPlan', () => {
  const txs = [
    makeTx({ id: 't1', amount: 1200, payers: [{ memberId: 'a', amount: 1200 }], split: equal('a', 'b', 'c', 'd') }),
    makeTx({ id: 't2', date: '2026-01-03', amount: 800, payers: [{ memberId: 'd', amount: 800 }], split: equal('a', 'd') }),
  ];

  it('simplifies the debts when the group asks for it', () => {
    const group = activeGroup();
    assert.deepEqual(settlementPlan(group, txs), [
      { from: 'b', to: 'a', amount: 300 },
      { from: 'c', to: 'a', amount: 200 },
      { from: 'c', to: 'd', amount: 100 },
    ]);
    assert.deepEqual(settlementPlan(group, txs), simplifyDebts(computeBalances(group, txs)));
  });

  it('keeps direct debts when simplification is off', () => {
    const group = activeGroup({ simplifyDebts: false });
    assert.deepEqual(settlementPlan(group, txs), [
      { from: 'b', to: 'a', amount: 300 },
      { from: 'c', to: 'a', amount: 300 },
      { from: 'a', to: 'd', amount: 100 },
    ]);
    assert.deepEqual(settlementPlan(group, txs), pairwiseDebts(group, txs));
  });

  it('ignores scheduled transactions only when the caller filters them', () => {
    const group = activeGroup({ simplifyDebts: false });
    const future = makeTx({
      id: 't9',
      date: '2026-06-01',
      amount: 400,
      payers: [{ memberId: 'b', amount: 400 }],
      split: equal('c'),
    });
    const withFuture = settlementPlan(group, [...txs, future]);
    assert.notDeepEqual(withFuture, settlementPlan(group, txs));
    assert.deepEqual(
      settlementPlan(group, activeTransactions([...txs, future], '2026-02-01')),
      settlementPlan(group, txs),
    );
  });
});

describe('whoPaysNext', () => {
  it('returns the non-archived member with the lowest net balance', () => {
    const balances: Pick<Balance, 'memberId' | 'net'>[] = [
      { memberId: 'a', net: 500 },
      { memberId: 'b', net: -300 },
      { memberId: 'c', net: -300 },
    ];
    assert.equal(whoPaysNext(makeGroup(), balances), 'b');
    assert.equal(whoPaysNext(activeGroup(), [{ memberId: 'd', net: -10 }]), 'd');
  });

  it('skips archived members even when they owe the most', () => {
    const group = makeGroup(); // c is archived
    const balances = [
      { memberId: 'a', net: 100 },
      { memberId: 'b', net: -200 },
      { memberId: 'c', net: -5000 },
    ];
    assert.equal(whoPaysNext(group, balances), 'b');
  });

  it('binds ties to the order of group.members', () => {
    const group = activeGroup();
    const balances = [
      { memberId: 'a', net: 100 },
      { memberId: 'b', net: -250 },
      { memberId: 'c', net: -250 },
      { memberId: 'd', net: -250 },
    ];
    assert.equal(whoPaysNext(group, balances), 'b');
    assert.equal(whoPaysNext(group, [{ memberId: 'd', net: -250 }, { memberId: 'c', net: -250 }]), 'c');
  });

  it('returns null when nobody owes anything', () => {
    assert.equal(whoPaysNext(makeGroup(), []), null);
    assert.equal(
      whoPaysNext(makeGroup(), [
        { memberId: 'a', net: 300 },
        { memberId: 'b', net: 0 },
      ]),
      null,
    );
  });

  it('treats members without a balance as settled', () => {
    assert.equal(whoPaysNext(makeGroup(), [{ memberId: 'a', net: 0 }, { memberId: 'z', net: -1 }]), null);
  });
});

describe('defaultSplit', () => {
  it('splits equally among the active members when every weight is 1', () => {
    assert.deepEqual(defaultSplit(makeGroup()), {
      mode: 'equal',
      parts: [
        { memberId: 'a', value: 1 },
        { memberId: 'b', value: 1 },
      ],
    });
  });

  it('uses the weights as shares when somebody is not 1', () => {
    const group = makeGroup({
      members: [
        makeMember('a', 'Ana', { weight: 2 }),
        makeMember('b', 'Luis', { weight: 0.5 }),
        makeMember('c', 'Marta', { archived: true }),
      ],
    });
    assert.deepEqual(defaultSplit(group), {
      mode: 'shares',
      parts: [
        { memberId: 'a', value: 2 },
        { memberId: 'b', value: 0.5 },
      ],
    });
  });

  it('falls back to every member when all of them are archived', () => {
    const group = makeGroup({
      members: [
        makeMember('a', 'Ana', { archived: true, weight: 3 }),
        makeMember('b', 'Luis', { archived: true }),
      ],
    });
    assert.deepEqual(defaultSplit(group), {
      mode: 'shares',
      parts: [
        { memberId: 'a', value: 3 },
        { memberId: 'b', value: 1 },
      ],
    });
  });

  it('treats a missing weight as 1', () => {
    const group = makeGroup({ members: [makeMember('a', 'Ana'), makeMember('b', 'Luis', { weight: Number.NaN })] });
    assert.deepEqual(defaultSplit(group), {
      mode: 'equal',
      parts: [
        { memberId: 'a', value: 1 },
        { memberId: 'b', value: 1 },
      ],
    });
  });
});

describe('categoriesFor / categoryInfo', () => {
  it('lists the built-ins without "transfer" plus the custom ones', () => {
    const keys = categoriesFor(makeGroup()).map((category) => category.key);
    assert.equal(keys.length, 14);
    assert.ok(!keys.includes('transfer'));
    assert.deepEqual(keys.slice(0, 3), ['food', 'groceries', 'drinks']);
    assert.ok(keys.includes('other'));

    const withCustom = categoriesFor(makeGroup({ customCategories: [customCategory] }));
    assert.equal(withCustom.length, 15);
    assert.deepEqual(withCustom[withCustom.length - 1], customCategory);
  });

  it('tolerates a group without custom categories', () => {
    assert.equal(categoriesFor({ customCategories: undefined as unknown as [] }).length, 14);
  });

  it('finds built-in, custom and transfer categories', () => {
    const group = makeGroup({ customCategories: [customCategory] });
    assert.equal(categoryInfo(group, 'food').label, 'Comida');
    assert.equal(categoryInfo(group, 'transfer').label, 'Pago');
    assert.equal(categoryInfo(group, 'c_pets').label, 'Mascotas');
  });

  it('falls back to "other" for unknown keys', () => {
    assert.equal(categoryInfo(makeGroup(), 'nope').key, 'other');
    assert.equal(categoryInfo(makeGroup(), '').label, 'Otros');
  });
});

describe('guessCategory', () => {
  it('remembers the category of an identical title', () => {
    const history = [{ title: 'Taxi al centro', category: 'other', kind: 'expense' as const }];
    assert.equal(guessCategory('taxi al centro', history), 'other');
    assert.equal(guessCategory('  Taxi al centro  ', history), 'other');
  });

  it('history wins over the keywords', () => {
    const history = [{ title: 'Cena del viernes', category: 'gifts', kind: 'expense' as const }];
    assert.equal(guessCategory('cena del viernes', history), 'gifts');
  });

  it('ignores transfers in the history', () => {
    const history = [{ title: 'Cena', category: 'transfer', kind: 'transfer' as const }];
    assert.equal(guessCategory('Cena', history), 'food');
  });

  it('uses the last matching history entry', () => {
    const history = [
      { title: 'Cena', category: 'food', kind: 'expense' as const },
      { title: 'cena', category: 'drinks', kind: 'expense' as const },
    ];
    assert.equal(guessCategory('CENA', history), 'drinks');
  });

  it('matches keywords ignoring case and accents', () => {
    assert.equal(guessCategory('CENA', []), 'food');
    assert.equal(guessCategory('Menú del día', []), 'food');
    assert.equal(guessCategory('Súper', []), 'groceries');
    assert.equal(guessCategory('MÉDICO', []), 'health');
    assert.equal(guessCategory('Fútbol', []), 'sport');
    assert.equal(guessCategory('Pádel', []), 'sport');
    assert.equal(guessCategory('Avión', []), 'transport');
    assert.equal(guessCategory('Diésel', []), 'fuel');
  });

  it('maps the documented keywords', () => {
    const cases: [string, string][] = [
      ['Restaurante', 'food'],
      ['Mercadona', 'groceries'],
      ['Lidl', 'groceries'],
      ['Cervezas', 'drinks'],
      ['Vino', 'drinks'],
      ['Taxi', 'transport'],
      ['Uber', 'transport'],
      ['Metro', 'transport'],
      ['Gasolina', 'fuel'],
      ['Peaje', 'fuel'],
      ['Hotel', 'accommodation'],
      ['Airbnb', 'accommodation'],
      ['Entradas Museo', 'tickets'],
      ['Cine', 'tickets'],
      ['Factura de la luz', 'utilities'],
      ['Internet', 'utilities'],
      ['Alquiler', 'home'],
      ['Farmacia', 'health'],
      ['Regalo', 'gifts'],
      ['Gimnasio', 'sport'],
      ['Ropa', 'shopping'],
      ['Tienda', 'shopping'],
    ];
    for (const [title, category] of cases) {
      assert.equal(guessCategory(title, []), category, `esperaba ${category} para ${title}`);
    }
  });

  it('does not match a short keyword inside another word', () => {
    assert.equal(guessCategory('Barcelona', []), null);
    assert.equal(guessCategory('Autobús', []), null);
    assert.equal(guessCategory('Bar de copas', []), 'drinks');
    assert.equal(guessCategory('Supermercado', []), 'groceries');
  });

  it('returns null when nothing matches', () => {
    assert.equal(guessCategory('xyz', []), null);
    assert.equal(guessCategory('   ', []), null);
    assert.equal(guessCategory('', []), null);
  });
});

describe('splitFromItems', () => {
  const item = (title: string, amount: number, memberIds: string[]): Itemization['items'][number] => ({
    title,
    amount,
    memberIds,
  });

  it('shares each item equally and tax + tip proportionally', () => {
    const result = splitFromItems({
      items: [item('Pizza', 1200, ['a', 'b']), item('Vino', 600, ['b', 'c'])],
      tax: 180,
      tip: 120,
    });
    // Subtotales: a 600, b 900, c 300. Extras 300 -> a 100, b 150, c 50.
    assert.equal(result.amount, 2100);
    assert.deepEqual(result.split, {
      mode: 'exact',
      parts: [
        { memberId: 'a', value: 700 },
        { memberId: 'b', value: 1050 },
        { memberId: 'c', value: 350 },
      ],
    });
  });

  it('rounds the extras with largest remainder and keeps the total exact', () => {
    const result = splitFromItems({ items: [item('Menú', 1000, ['a', 'b', 'c'])], tax: 100, tip: 0 });
    assert.equal(result.amount, 1100);
    assert.deepEqual(result.split.parts, [
      { memberId: 'a', value: 368 },
      { memberId: 'b', value: 366 },
      { memberId: 'c', value: 366 },
    ]);
    assert.equal(sumOf(result.split.parts.map((part) => part.value)), 1100);
  });

  it('always adds up to the returned amount (property test)', () => {
    const rand = mulberry32(31415);
    for (let round = 0; round < 200; round += 1) {
      const ids = ['a', 'b', 'c', 'd', 'e'];
      const items = Array.from({ length: 1 + Math.floor(rand() * 4) }, (_, i) =>
        item(`i${i}`, 1 + Math.floor(rand() * 5000), ids.filter(() => rand() < 0.5).concat('a')),
      );
      const tax = Math.floor(rand() * 1000);
      const tip = Math.floor(rand() * 1000);
      const result = splitFromItems({ items, tax, tip });
      const partsTotal = sumOf(result.split.parts.map((part) => part.value));
      assert.equal(partsTotal, result.amount, `ronda ${round}`);
      assert.equal(result.amount, sumOf(items.map((entry) => entry.amount)) + tax + tip);
      assert.ok(result.split.parts.every((part) => Number.isInteger(part.value) && part.value > 0));
    }
  });

  it('counts a member once per item and keeps first-appearance order', () => {
    const result = splitFromItems({ items: [item('Tabla', 1000, ['a', 'a', 'b'])], tax: 0, tip: 0 });
    assert.deepEqual(result.split.parts, [
      { memberId: 'a', value: 500 },
      { memberId: 'b', value: 500 },
    ]);
  });

  it('drops members left with 0 and keeps the total', () => {
    const result = splitFromItems({ items: [item('Chicle', 1, ['a', 'b', 'c'])], tax: 0, tip: 0 });
    assert.deepEqual(result.split.parts, [{ memberId: 'a', value: 1 }]);
    assert.equal(result.amount, 1);
  });

  it('throws on an invalid itemisation', () => {
    assert.throws(() => splitFromItems({ items: [], tax: 0, tip: 0 }), /al menos un producto/i);
    assert.throws(
      () => splitFromItems({ items: [item('X', 0, ['a'])], tax: 0, tip: 0 }),
      /importe/i,
    );
    assert.throws(
      () => splitFromItems({ items: [item('X', 100, [])], tax: 0, tip: 0 }),
      /al menos a una persona/i,
    );
    assert.throws(
      () => splitFromItems({ items: [item('X', 100.5, ['a'])], tax: 0, tip: 0 }),
      /importe/i,
    );
  });
});

describe('parsePaymentInfo', () => {
  it('recognises a valid IBAN with spaces and groups it', () => {
    assert.deepEqual(parsePaymentInfo('ES91 2100 0418 4502 0005 1332'), [
      {
        kind: 'iban',
        label: 'ES91 2100 0418 4502 0005 1332',
        copy: 'ES9121000418450200051332',
      },
    ]);
    assert.deepEqual(parsePaymentInfo('IBAN: ES91 2100 0418 4502 0005 1332')[0].kind, 'iban');
    assert.deepEqual(parsePaymentInfo('es9121000418450200051332')[0].copy, 'ES9121000418450200051332');
    assert.equal(parsePaymentInfo('GB82 WEST 1234 5698 7654 32')[0].kind, 'iban');
  });

  it('falls back to text when the IBAN check digits are wrong', () => {
    const [method] = parsePaymentInfo('ES91 2100 0418 4502 0005 1333');
    assert.equal(method.kind, 'text');
    assert.equal(method.label, 'ES91 2100 0418 4502 0005 1333');
    assert.equal(parsePaymentInfo('ES00 0000 0000 0000 0000 0000')[0].kind, 'text');
  });

  it('builds PayPal links, with the amount when known', () => {
    assert.deepEqual(parsePaymentInfo('https://paypal.me/ana'), [
      { kind: 'paypal', label: 'paypal.me/ana', copy: 'https://paypal.me/ana', url: 'https://paypal.me/ana' },
    ]);
    assert.equal(parsePaymentInfo('paypal.me/ana', 1250, 'EUR')[0].url, 'https://paypal.me/ana/12.50EUR');
    assert.equal(parsePaymentInfo('paypal.me/ana', 1250, 'JPY')[0].url, 'https://paypal.me/ana/1250JPY');
    // No amount: no trailing amount path.
    assert.equal(parsePaymentInfo('paypal.me/ana', 0, 'EUR')[0].url, 'https://paypal.me/ana');
  });

  it('recognises Bizum numbers with and without +34', () => {
    assert.deepEqual(parsePaymentInfo('+34 600 123 456'), [
      { kind: 'bizum', label: '600 123 456', copy: '+34600123456' },
    ]);
    assert.deepEqual(parsePaymentInfo('600123456'), [
      { kind: 'bizum', label: '600 123 456', copy: '600123456' },
    ]);
    assert.deepEqual(parsePaymentInfo('Bizum: 600 12 34 56'), [
      { kind: 'bizum', label: '600 123 456', copy: '600123456' },
    ]);
    assert.equal(parsePaymentInfo('123456789')[0].kind, 'text');
    assert.equal(parsePaymentInfo('600 123 456 789')[0].kind, 'text');
  });

  it('recognises Lightning addresses', () => {
    assert.deepEqual(parsePaymentInfo('lightning:ana@walletofsatoshi.com'), [
      {
        kind: 'lightning',
        label: 'ana@walletofsatoshi.com',
        copy: 'ana@walletofsatoshi.com',
        url: 'lightning:ana@walletofsatoshi.com',
      },
    ]);
    assert.equal(parsePaymentInfo('⚡ ana@getalby.com')[0].kind, 'lightning');
    // A plain e-mail is not a Lightning address.
    assert.equal(parsePaymentInfo('ana@example.com')[0].kind, 'text');
  });

  it('recognises revolut.me and other URLs', () => {
    assert.deepEqual(parsePaymentInfo('https://revolut.me/ana'), [
      { kind: 'revolut', label: 'revolut.me/ana', copy: 'https://revolut.me/ana', url: 'https://revolut.me/ana' },
    ]);
    assert.deepEqual(parsePaymentInfo('https://example.com/pay'), [
      { kind: 'url', label: 'https://example.com/pay', copy: 'https://example.com/pay', url: 'https://example.com/pay' },
    ]);
    assert.equal(parsePaymentInfo('example.com/pay')[0].kind, 'text');
  });

  it('falls back to text for free-form info', () => {
    assert.deepEqual(parsePaymentInfo('En efectivo'), [
      { kind: 'text', label: 'En efectivo', copy: 'En efectivo' },
    ]);
  });

  it('splits several methods by line and by semicolon', () => {
    const methods = parsePaymentInfo(
      'ES91 2100 0418 4502 0005 1332; 600 123 456\nhttps://paypal.me/luis\n\n  ',
    );
    assert.deepEqual(methods.map((method) => method.kind), ['iban', 'bizum', 'paypal']);
    assert.equal(parsePaymentInfo('').length, 0);
    assert.equal(parsePaymentInfo('   \n ; ').length, 0);
  });
});

describe('reminderText', () => {
  const debt: Debt = { from: 'b', to: 'a', amount: 1250 };
  const amount = formatMoney(1250, 'EUR');

  it('asks the debtor with the amount and the group name', () => {
    assert.equal(
      reminderText(makeGroup(), debt),
      `Hola Luis 👋 Según Cuadra me debes ${amount} del grupo «Viaje a Cádiz». ¡Gracias!`,
    );
  });

  it('adds the creditor payment info when present', () => {
    const withBizum = makeGroup({ members: [makeMember('a', 'Ana', { paymentInfo: '600 123 456' }), makeMember('b', 'Luis')] });
    assert.equal(
      reminderText(withBizum, debt),
      `Hola Luis 👋 Según Cuadra me debes ${amount} del grupo «Viaje a Cádiz». Puedes pagarme por Bizum al 600 123 456. ¡Gracias!`,
    );

    const withIban = makeGroup({
      members: [makeMember('a', 'Ana', { paymentInfo: 'ES91 2100 0418 4502 0005 1332' }), makeMember('b', 'Luis')],
    });
    assert.equal(
      reminderText(withIban, debt),
      `Hola Luis 👋 Según Cuadra me debes ${amount} del grupo «Viaje a Cádiz». Puedes pagarme por transferencia a la cuenta ES91 2100 0418 4502 0005 1332. ¡Gracias!`,
    );

    const withPaypal = makeGroup({ members: [makeMember('a', 'Ana', { paymentInfo: 'paypal.me/ana' }), makeMember('b', 'Luis')] });
    assert.equal(
      reminderText(withPaypal, debt),
      `Hola Luis 👋 Según Cuadra me debes ${amount} del grupo «Viaje a Cádiz». Puedes pagarme por PayPal en https://paypal.me/ana/12.50EUR. ¡Gracias!`,
    );
  });

  it('uses the group currency and survives unknown members', () => {
    const jpy = makeGroup({ currency: 'JPY' });
    assert.ok(reminderText(jpy, { from: 'b', to: 'a', amount: 1234 }).includes(formatMoney(1234, 'JPY')));
    assert.equal(
      reminderText(makeGroup(), { from: 'zz', to: 'a', amount: 100 }),
      `Hola 👋 Según Cuadra me debes ${formatMoney(100, 'EUR')} del grupo «Viaje a Cádiz». ¡Gracias!`,
    );
  });
});

describe('filteredStats', () => {
  const group = makeGroup();
  const txs = [
    makeTx({ id: 't1', date: '2026-01-02', amount: 1000, category: 'food' }),
    makeTx({
      id: 't2',
      date: '2026-02-10',
      title: 'Taxi',
      category: 'transport',
      amount: 800,
      payers: [{ memberId: 'b', amount: 800 }],
    }),
    makeTx({
      id: 't3',
      date: '2026-01-15',
      kind: 'income',
      title: 'Reembolso',
      category: 'other',
      amount: 500,
      payers: [{ memberId: 'a', amount: 500 }],
      split: equal('a', 'b'),
    }),
    makeTx({
      id: 't4',
      date: '2026-02-11',
      kind: 'transfer',
      category: 'transfer',
      title: 'Pago',
      amount: 300,
      payers: [{ memberId: 'c', amount: 300 }],
      split: { mode: 'exact', parts: [{ memberId: 'a', value: 300 }] },
    }),
  ];

  it('is groupStats with no filter', () => {
    assert.deepEqual(filteredStats(group, txs, {}), groupStats(group, txs));
  });

  it('filters by an inclusive date range', () => {
    const february = filteredStats(group, txs, { from: '2026-02-01' });
    assert.equal(february.total, 800);
    assert.deepEqual(february.byCategory, [{ category: 'transport', amount: 800 }]);
    assert.deepEqual(february.byMonth, [{ month: '2026-02', amount: 800 }]);

    const january = filteredStats(group, txs, { to: '2026-01-31' });
    assert.equal(january.total, 500);
    assert.deepEqual(january.byCategory, [{ category: 'food', amount: 1000 }]);
    assert.deepEqual(january.byMonth, [{ month: '2026-01', amount: 1000 }]);

    assert.equal(filteredStats(group, txs, { from: '2026-02-01', to: '2026-02-10' }).total, 800);
    assert.equal(filteredStats(group, txs, { from: '2026-02-11', to: '2026-02-28' }).total, 0);
  });

  it('filters by a member who paid or has a share', () => {
    const luis = filteredStats(group, txs, { memberId: 'b' });
    assert.equal(luis.total, 1300);
    assert.deepEqual(luis.byCategory, [
      { category: 'food', amount: 1000 },
      { category: 'transport', amount: 800 },
    ]);
    // Marta is in the default split of t1 and t2, so her expenses do count; the transfer
    // she pays is never counted.
    const marta = filteredStats(group, txs, { memberId: 'c' });
    assert.equal(marta.total, 1800);
    assert.deepEqual(marta.byCategory, [
      { category: 'food', amount: 1000 },
      { category: 'transport', amount: 800 },
    ]);
  });

  it('ignores transfers for a member who only pays them', () => {
    const group = makeGroup({ members: [makeMember('a', 'Ana'), makeMember('z', 'Zoe')] });
    const transfer = makeTx({
      kind: 'transfer',
      category: 'transfer',
      title: 'Pago',
      amount: 300,
      payers: [{ memberId: 'z', amount: 300 }],
      split: { mode: 'exact', parts: [{ memberId: 'a', value: 300 }] },
    });
    const stats = filteredStats(group, [transfer], { memberId: 'z' });
    assert.equal(stats.total, 0);
    assert.deepEqual(stats.byCategory, []);
    assert.deepEqual(stats.byMonth, []);
  });

  it('combines the date range with the member filter', () => {
    assert.equal(filteredStats(group, txs, { from: '2026-02-01', to: '2026-02-28', memberId: 'a' }).total, 800);
    assert.equal(filteredStats(group, txs, { from: '2026-02-12', memberId: 'a' }).total, 0);
  });

  it('keeps one byMember entry per group member', () => {
    const stats = filteredStats(group, txs, { from: '2026-02-01' });
    assert.deepEqual(stats.byMember.map((entry) => entry.memberId), ['a', 'b', 'c']);
    assert.equal(stats.byMember.reduce((sum, entry) => sum + entry.paid, 0), 800);
    assert.equal(stats.byMember.reduce((sum, entry) => sum + entry.share, 0), 800);
  });

  it('ignores invalid bounds', () => {
    assert.deepEqual(filteredStats(group, txs, { from: 'ayer', to: '2026-02-30' }), groupStats(group, txs));
  });
});

describe('validateTransaction v2 fields', () => {
  const group = makeGroup();
  const errorsOf = (input: TransactionInput): string[] => validateTransaction(input, group);
  const hasError = (input: TransactionInput, message: string): void => {
    const errors = validateTransaction(input, group);
    assert.ok(errors.includes(message), `esperaba ${JSON.stringify(message)}, recibí ${JSON.stringify(errors)}`);
  };
  const expectValid = (input: TransactionInput): void => {
    assert.deepEqual(errorsOf(input), []);
  };

  it('accepts receipts, a recurrence and a category together', () => {
    expectValid(
      makeInput({
        receipts: ['att1', 'att2'],
        recurrence: { freq: 'month', interval: 1, until: null },
        category: 'groceries',
      }),
    );
    expectValid(makeInput({ receipts: Array.from({ length: 10 }, (_, i) => `att${i}`) }));
    expectValid(makeInput({ recurrence: { freq: 'week', interval: 2, until: '2026-03-01' } }));
    expectValid(makeInput({ recurrence: { freq: 'day', interval: 365, until: '2026-01-02' } }));
  });

  it('treats absent new fields as empty', () => {
    const input = makeInput();
    const withoutNewFields = { ...input } as Partial<TransactionInput>;
    delete withoutNewFields.receipts;
    delete withoutNewFields.recurrence;
    delete withoutNewFields.itemization;
    expectValid(withoutNewFields as TransactionInput);
  });

  it('rejects bad receipts', () => {
    hasError(makeInput({ receipts: Array.from({ length: 11 }, (_, i) => `att${i}`) }), 'No puede haber más de 10 tickets.');
    hasError(makeInput({ receipts: [''] }), 'Cada ticket debe ser un identificador no vacío.');
    hasError(makeInput({ receipts: ['   '] }), 'Cada ticket debe ser un identificador no vacío.');
    hasError(
      makeInput({ receipts: ['att1', 3] as unknown as string[] }),
      'Cada ticket debe ser un identificador no vacío.',
    );
    hasError(
      makeInput({ receipts: 'att1' as unknown as string[] }),
      'Los tickets deben ser una lista de identificadores.',
    );
  });

  it('rejects bad recurrences', () => {
    hasError(
      makeInput({ recurrence: { freq: 'hour', interval: 1, until: null } as unknown as Recurrence }),
      'La frecuencia de repetición no es válida.',
    );
    for (const interval of [0, -1, 1.5, 366, Number.NaN]) {
      hasError(
        makeInput({ recurrence: { freq: 'week', interval, until: null } }),
        'La repetición debe repetirse entre cada 1 y 365 periodos.',
      );
    }
    hasError(
      makeInput({ recurrence: { freq: 'week', interval: 1, until: '2026-02-30' } }),
      'La fecha de fin de la repetición no es válida.',
    );
    hasError(
      makeInput({ recurrence: { freq: 'week', interval: 1, until: '2026-01-01' } }),
      'La fecha de fin de la repetición no puede ser anterior a la fecha del movimiento.',
    );
    expectValid(makeInput({ recurrence: { freq: 'week', interval: 1, until: '2026-01-02' } }));
  });

  it('allows a transfer to repeat', () => {
    expectValid(
      makeInput({
        kind: 'transfer',
        category: 'transfer',
        title: 'Pago a Luis',
        amount: 500,
        payers: [{ memberId: 'a', amount: 500 }],
        split: { mode: 'exact', parts: [{ memberId: 'b', value: 500 }] },
        recurrence: { freq: 'month', interval: 1, until: null },
      }),
    );
  });

  it('rejects unknown categories and accepts custom ones', () => {
    hasError(makeInput({ category: 'nope' }), 'La categoría no existe en este grupo.');
    hasError(makeInput({ category: '' }), 'La categoría no existe en este grupo.');
    // "transfer" is not offered by categoriesFor, so it is not a valid expense category.
    hasError(makeInput({ category: 'transfer' }), 'La categoría no existe en este grupo.');

    const custom = makeGroup({ customCategories: [customCategory] });
    assert.deepEqual(validateTransaction(makeInput({ category: 'c_pets' }), custom), []);
    assert.ok(
      validateTransaction(makeInput({ category: 'c_pets' }), group).includes('La categoría no existe en este grupo.'),
    );
  });

  it('forces the "transfer" category on transfers', () => {
    hasError(
      makeInput({
        kind: 'transfer',
        category: 'food',
        title: 'Pago',
        amount: 500,
        payers: [{ memberId: 'a', amount: 500 }],
        split: { mode: 'exact', parts: [{ memberId: 'b', value: 500 }] },
      }),
      'La categoría de un pago debe ser «transfer».',
    );
  });

  const items: Itemization = {
    items: [{ title: 'Pizza', amount: 600, memberIds: ['a', 'b'] }],
    tax: 100,
    tip: 0,
  };
  const itemized = (over: Partial<TransactionInput> = {}): TransactionInput =>
    makeInput({
      amount: 700,
      payers: [{ memberId: 'a', amount: 700 }],
      split: {
        mode: 'exact',
        parts: [
          { memberId: 'a', value: 350 },
          { memberId: 'b', value: 350 },
        ],
      },
      itemization: items,
      ...over,
    });

  it('accepts an itemisation that matches the amount and the split', () => {
    expectValid(itemized());
    // Part order does not matter.
    expectValid(
      itemized({
        split: {
          mode: 'exact',
          parts: [
            { memberId: 'b', value: 350 },
            { memberId: 'a', value: 350 },
          ],
        },
      }),
    );
  });

  it('requires the amount to be the itemisation total', () => {
    hasError(
      itemized({ amount: 800, payers: [{ memberId: 'a', amount: 800 }] }),
      'El importe debe coincidir con el total del desglose.',
    );
  });

  it('requires the split to be the exact one computed from the items', () => {
    hasError(itemized({ split: equal('a', 'b') }), 'El reparto debe coincidir con el del desglose (modo exacto).');
    hasError(
      itemized({
        split: {
          mode: 'exact',
          parts: [
            { memberId: 'a', value: 350 },
            { memberId: 'c', value: 350 },
          ],
        },
      }),
      'El reparto debe coincidir con el del desglose (modo exacto).',
    );
    hasError(
      itemized({
        split: {
          mode: 'exact',
          parts: [
            { memberId: 'a', value: 300 },
            { memberId: 'b', value: 400 },
          ],
        },
      }),
      'El reparto debe coincidir con el del desglose (modo exacto).',
    );
  });

  it('rejects a structurally invalid itemisation', () => {
    hasError(
      itemized({ itemization: { items: [], tax: 0, tip: 0 } }),
      'El desglose debe tener al menos un producto.',
    );
    hasError(
      itemized({ itemization: { items: [{ title: 'X', amount: 0, memberIds: ['a'] }], tax: 0, tip: 0 } }),
      'Cada producto debe tener un importe en céntimos mayor que 0.',
    );
    hasError(
      itemized({ itemization: { items: [{ title: 'X', amount: 10.5, memberIds: ['a'] }], tax: 0, tip: 0 } }),
      'Cada producto debe tener un importe en céntimos mayor que 0.',
    );
    hasError(
      itemized({ itemization: { items: [{ title: 'X', amount: 100, memberIds: [] }], tax: 0, tip: 0 } }),
      'Cada producto debe incluir al menos a una persona del grupo.',
    );
    hasError(
      itemized({ itemization: { items: [{ title: 'X', amount: 100, memberIds: ['z'] }], tax: 0, tip: 0 } }),
      'Cada producto debe incluir al menos a una persona del grupo.',
    );
    hasError(
      itemized({ itemization: { items: items.items, tax: -1, tip: 0 } }),
      'Los impuestos y la propina deben ser céntimos enteros no negativos.',
    );
    hasError(
      itemized({ itemization: { items: items.items, tax: 0, tip: 1.5 } }),
      'Los impuestos y la propina deben ser céntimos enteros no negativos.',
    );
  });

  it('does not throw on a malformed itemisation', () => {
    const broken = itemized({ itemization: { items: null, tax: 0, tip: 0 } as unknown as Itemization });
    assert.ok(errorsOf(broken).length > 0);
  });
});
