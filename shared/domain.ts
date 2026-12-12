// Pure domain logic for Cuadra, shared by server and web.
// No I/O, no DOM, no Node-only APIs (globalThis.crypto is fine: it exists in both).
// Erasable TypeScript only (Node runs this file with type stripping).
//
// The signatures below are the CONTRACT other modules code against.
// Do not rename or change them; add new helpers below if you need them.

import type {
  Balance,
  Category,
  Cents,
  CurrencyCode,
  CurrencyInfo,
  Debt,
  Group,
  ISODate,
  Itemization,
  Member,
  RatesTable,
  Recurrence,
  Split,
  Transaction,
  TransactionInput,
} from './types.ts';
import { CATEGORIES, CURRENCIES } from './types.ts';

/** Info for a currency code; unknown codes get { digits: 2, symbol: code, name: code }. */
export function currencyInfo(code: CurrencyCode): CurrencyInfo {
  return CURRENCIES.find((c) => c.code === code) ?? { code, digits: 2, symbol: code, name: code };
}

// ---------------------------------------------------------------------------
// Money formatting / parsing
// ---------------------------------------------------------------------------

const formatterCache = new Map<string, Intl.NumberFormat | null>();

function formatterFor(currency: CurrencyCode): Intl.NumberFormat | null {
  const cached = formatterCache.get(currency);
  if (cached !== undefined) return cached;
  let formatter: Intl.NumberFormat | null = null;
  const { digits } = currencyInfo(currency);
  try {
    // narrowSymbol: "12,00 $" / "12 ¥" instead of es-ES's "US$" / "JPY". Fraction digits are
    // forced to our table so the shown amount always matches the stored minor units.
    formatter = new Intl.NumberFormat('es-ES', {
      style: 'currency',
      currency,
      currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  } catch {
    formatter = null; // unknown/invalid ISO code: fall through to a manual format
  }
  formatterCache.set(currency, formatter);
  return formatter;
}

/**
 * Format minor units for display in Spanish style: formatMoney(123456, 'EUR') === "1234,56 €"
 * (Intl.NumberFormat('es-ES', currency style, narrowSymbol), with the digits of currencyInfo
 * (JPY 1234 -> "1234 ¥", USD 1250 -> "12,50 $"). Intl uses a no-break space before the symbol. opts.signed: prefix "+" for positive amounts (negatives always "-").
 */
export function formatMoney(cents: Cents, currency: CurrencyCode, opts?: { signed?: boolean }): string {
  const { digits } = currencyInfo(currency);
  const value = digits === 0 ? cents : cents / 10 ** digits;
  const formatter = formatterFor(currency);
  let text = formatter ? formatter.format(value) : `${decimalString(cents, digits)} ${currency}`;
  if (opts?.signed && cents > 0) text = `+${text}`;
  return text;
}

/**
 * Parse what a user typed into minor units, or null if it is not a valid non-negative amount.
 * Accepts "12", "12,5", "12.50", "1.234,56", "1,234.56", " 7 ", "€ 3,20".
 * Rule for a single separator: if exactly 3 digits follow it and there is only one
 * separator kind it is a thousands separator ("1.234" -> 123400 in EUR), otherwise decimal.
 * Rounds to the currency digits (half up). Returns null for "", "abc", "-3", "1,2,3,4".
 */
export function parseMoney(input: string, currency: CurrencyCode): Cents | null {
  if (typeof input !== 'string') return null;
  const { digits } = currencyInfo(currency);

  // Spaces (including NBSP/thin space) are never separators here: drop them.
  let s = input.trim().replace(/[\s\u00a0\u202f\u2009]/g, '');
  // A sign is never accepted ("-3" -> null).
  if (s === '' || /[-+]/.test(s)) return null;
  // Strip a currency symbol/code around the number ("€ 3,20", "3,20 EUR").
  s = s.replace(/^[^0-9.,]+/, '').replace(/[^0-9.,]+$/, '');
  if (s === '' || !/^[0-9.,]+$/.test(s)) return null;

  const commas = s.split(',').length - 1;
  const dots = s.split('.').length - 1;
  let intPart: string;
  let fracPart: string;

  if (commas > 0 && dots > 0) {
    // Both kinds present: the right-most one is the decimal separator.
    const decSep = s.lastIndexOf(',') > s.lastIndexOf('.') ? ',' : '.';
    const thouSep = decSep === ',' ? '.' : ',';
    const cut = s.lastIndexOf(decSep);
    intPart = s.slice(0, cut);
    fracPart = s.slice(cut + 1);
    if (!isGroupedNumber(intPart, thouSep)) return null;
    intPart = intPart.split(thouSep).join('');
    if (!/^[0-9]+$/.test(fracPart)) return null;
  } else if (commas + dots === 0) {
    intPart = s;
    fracPart = '';
  } else {
    const sep = commas > 0 ? ',' : '.';
    const groups = s.split(sep);
    // A lone "0" before the separator is never a thousands group ("0,005" is a fraction),
    // so it falls through to the decimal reading and gets rounded.
    const firstGroupLooksLikeThousands =
      /^[0-9]{1,3}$/.test(groups[0]) && groups[0] !== '0';
    if (groups.length === 2 && groups[1].length === 3 && firstGroupLooksLikeThousands) {
      // Exactly three digits after the only separator: thousands grouping.
      intPart = groups[0] + groups[1];
      fracPart = '';
    } else if (
      groups.length > 2 &&
      firstGroupLooksLikeThousands &&
      groups.slice(1).every((g) => g.length === 3)
    ) {
      intPart = groups.join('');
      fracPart = '';
    } else {
      // Decimal separator (0, 1, 2, 4+ digits after it).
      intPart = groups[0];
      fracPart = groups[groups.length - 1];
      if (groups.length !== 2 || !/^[0-9]*$/.test(intPart) || !/^[0-9]+$/.test(fracPart)) return null;
    }
  }

  if (!/^[0-9]*$/.test(intPart) || !/^[0-9]*$/.test(fracPart)) return null;
  const intValue = intPart === '' ? 0 : Number(intPart);
  if (!Number.isSafeInteger(intValue)) return null;

  const base = 10 ** digits;
  const kept = digits > 0 ? fracPart.slice(0, digits).padEnd(digits, '0') : '';
  let cents = intValue * base + (kept === '' ? 0 : Number(kept));
  // Half up: the first dropped digit decides.
  const nextDigit = digits > 0 ? fracPart.charAt(digits) : fracPart.charAt(0);
  if (nextDigit !== '' && Number(nextDigit) >= 5) cents += 1;
  return Number.isSafeInteger(cents) ? cents : null;
}

/** True when `intPart` is a well-formed thousands-grouped integer using `sep`. */
function isGroupedNumber(intPart: string, sep: string): boolean {
  const groups = intPart.split(sep);
  if (groups.length < 2) return /^[0-9]+$/.test(intPart);
  if (!/^[0-9]{1,3}$/.test(groups[0])) return false;
  return groups.slice(1).every((g) => g.length === 3);
}

/**
 * Divide `amount` minor units according to `split`, in the SAME currency.
 * Returns memberId -> cents, one entry per part (parts with 0 included), summing EXACTLY to amount.
 * Rounding: largest remainder method; ties broken by the order of `split.parts`.
 * - equal: every listed part gets an equal share (value ignored).
 * - exact: returns the values as given (validation is separate).
 * - shares: proportional to value (all values >= 0, at least one > 0).
 * - percent: proportional to value (expected to sum to 100).
 * Throws if parts is empty.
 */
export function splitAmount(amount: Cents, split: Split): Record<string, Cents> {
  const parts = split && Array.isArray(split.parts) ? split.parts : [];
  if (parts.length === 0) throw new Error('No se puede repartir un importe sin partes.');

  const result: Record<string, Cents> = {};
  if (split.mode === 'exact') {
    // Passthrough: validation is the caller's job.
    for (const part of parts) result[part.memberId] = Math.round(part.value);
    return result;
  }

  const weights =
    split.mode === 'equal'
      ? parts.map(() => 1)
      : parts.map((part) => (Number.isFinite(part.value) && part.value > 0 ? part.value : 0));
  const shares = distributeCents(amount, weights);
  parts.forEach((part, i) => {
    result[part.memberId] = shares[i];
  });
  return result;
}

/**
 * Split `amount` into `weights.length` integers summing EXACTLY to `amount`,
 * proportional to `weights` (largest remainder method, ties by index).
 * Used for every money division so totals never drift.
 */
function distributeCents(amount: Cents, weights: number[]): Cents[] {
  const n = weights.length;
  const out = new Array<Cents>(n).fill(0);
  if (n === 0) return out;

  const total = Math.abs(Math.round(amount));
  const sign = amount < 0 ? -1 : 1;
  const sanitized = weights.map((w) => (Number.isFinite(w) && w > 0 ? w : 0));

  // Work with integer weights so the remainders are exact integers.
  const scale = 10 ** Math.min(6, decimalCount(sanitized));
  let intWeights = sanitized.map((w) => Math.round(w * scale));
  let weightSum = intWeights.reduce((a, b) => a + b, 0);
  if (weightSum <= 0) {
    intWeights = new Array<number>(n).fill(1);
    weightSum = n;
  }

  if (!Number.isSafeInteger(total * weightSum)) {
    // Huge amount x weight products lose precision as doubles: redo it exactly with BigInt.
    return distributeBig(total, intWeights, weightSum).map((v) => sign * v);
  }

  const remainders = new Array<number>(n).fill(0);
  let assigned = 0;
  for (let i = 0; i < n; i += 1) {
    const numerator = total * intWeights[i];
    const base = Math.floor(numerator / weightSum);
    out[i] = base;
    remainders[i] = numerator - base * weightSum;
    assigned += base;
  }

  const leftover = total - assigned;
  if (leftover > 0) {
    const order = intWeights.map((_, i) => i);
    order.sort((a, b) => remainders[b] - remainders[a] || a - b);
    for (let k = 0; k < leftover; k += 1) out[order[k % n]] += 1;
  }

  if (sign < 0) for (let i = 0; i < n; i += 1) out[i] = -out[i];
  return out;
}

/** Same algorithm as distributeCents with exact BigInt arithmetic (non-negative total). */
function distributeBig(total: number, weights: number[], weightSum: number): number[] {
  const t = BigInt(total);
  const sum = BigInt(weightSum);
  const out: number[] = [];
  const remainders: bigint[] = [];
  let assigned = 0n;
  for (const w of weights) {
    const numerator = t * BigInt(w);
    const base = numerator / sum;
    out.push(Number(base));
    remainders.push(numerator - base * sum);
    assigned += base;
  }
  const leftover = Number(t - assigned);
  const order = weights.map((_, i) => i);
  order.sort((a, b) => (remainders[b] > remainders[a] ? 1 : remainders[b] < remainders[a] ? -1 : a - b));
  for (let k = 0; k < leftover; k += 1) out[order[k % weights.length]] += 1;
  return out;
}

/** How many decimal places the given weights need (capped at 6). */
function decimalCount(values: number[]): number {
  let decimals = 0;
  for (const value of values) {
    let scaled = Math.abs(value);
    let k = 0;
    while (k < 6 && Math.abs(scaled - Math.round(scaled)) > 1e-9) {
      scaled *= 10;
      k += 1;
    }
    if (k > decimals) decimals = k;
  }
  return decimals;
}

/**
 * Convert a transaction total to minor units of the group currency:
 * amount / 10^digits(tx.currency) * rate * 10^digits(groupCurrency), rounded to integer.
 * When tx.currency === groupCurrency returns tx.amount unchanged (ignores rate).
 */
export function toGroupCents(
  tx: Pick<Transaction, 'amount' | 'currency' | 'rate'>,
  groupCurrency: CurrencyCode,
): Cents {
  if (tx.currency === groupCurrency) return tx.amount;
  const from = currencyInfo(tx.currency).digits;
  const to = currencyInfo(groupCurrency).digits;
  const diff = to - from;
  const scaled =
    diff >= 0 ? tx.amount * tx.rate * 10 ** diff : (tx.amount * tx.rate) / 10 ** -diff;
  return Math.round(scaled);
}

/**
 * Effect of one transaction on member balances, in group-currency cents.
 * Returns memberId -> delta; deltas sum EXACTLY to 0.
 * Method: T = toGroupCents(tx). Distribute T among payers proportionally to their
 * amounts, and among consumers proportionally to splitAmount(tx.amount, tx.split),
 * both with largest-remainder rounding so each side sums exactly to T.
 * - expense:  payer += paidPart, consumer -= sharePart
 * - transfer: giver (payer) += T, receiver (the single split part) -= T
 * - income:   the opposite of an expense (receiver -= part, owner += part)
 */
export function transactionEffects(tx: Transaction, groupCurrency: CurrencyCode): Record<string, Cents> {
  const { paid, shares } = transactionParts(tx, groupCurrency);
  const sign = tx.kind === 'income' ? -1 : 1;
  const effects: Record<string, Cents> = {};
  for (const [memberId, cents] of Object.entries(paid)) {
    effects[memberId] = (effects[memberId] ?? 0) + sign * cents;
  }
  for (const [memberId, cents] of Object.entries(shares)) {
    effects[memberId] = (effects[memberId] ?? 0) - sign * cents;
  }
  return effects;
}

interface TransactionParts {
  /** Transaction total in group-currency cents. */
  total: Cents;
  /** memberId -> group cents put in by each payer (sums to `total`). */
  paid: Record<string, Cents>;
  /** memberId -> group cents owed by / belonging to each split part (sums to `total`). */
  shares: Record<string, Cents>;
}

/** Both sides of a transaction, converted to group currency and rounded exactly. */
function transactionParts(tx: Transaction, groupCurrency: CurrencyCode): TransactionParts {
  const total = toGroupCents(tx, groupCurrency);
  const payers = Array.isArray(tx.payers) ? tx.payers : [];

  const paidCents = distributeCents(
    total,
    payers.map((p) => (Number.isFinite(p.amount) && p.amount > 0 ? p.amount : 0)),
  );
  const paid: Record<string, Cents> = {};
  payers.forEach((payer, i) => {
    paid[payer.memberId] = (paid[payer.memberId] ?? 0) + paidCents[i];
  });

  // The transaction-currency shares act as weights; rescaling them to T keeps both
  // sides summing to exactly T (and therefore every delta summing to 0).
  const perMember = splitAmount(tx.amount, tx.split);
  const ids = (tx.split && Array.isArray(tx.split.parts) ? tx.split.parts : []).map((p) => p.memberId);
  const shareCents = distributeCents(
    total,
    ids.map((id) => Math.abs(perMember[id] ?? 0)),
  );
  const shares: Record<string, Cents> = {};
  ids.forEach((id, i) => {
    shares[id] = (shares[id] ?? 0) + shareCents[i];
  });

  return { total, paid, shares };
}

/**
 * Balances of every member of the group (archived ones included), in group.members order.
 * paid  = sum of paid parts of kind "expense" (group cents)
 * share = sum of share parts of kind "expense" (group cents)
 * net   = sum of transactionEffects over all transactions (all kinds). Sum of net is 0.
 */
export function computeBalances(group: Group, txs: Transaction[]): Balance[] {
  const paid = new Map<string, Cents>();
  const share = new Map<string, Cents>();
  const net = new Map<string, Cents>();
  const add = (target: Map<string, Cents>, memberId: string, value: Cents): void => {
    target.set(memberId, (target.get(memberId) ?? 0) + value);
  };

  for (const tx of txs) {
    const parts = transactionParts(tx, group.currency);
    const sign = tx.kind === 'income' ? -1 : 1;
    if (tx.kind === 'expense') {
      for (const [memberId, cents] of Object.entries(parts.paid)) add(paid, memberId, cents);
      for (const [memberId, cents] of Object.entries(parts.shares)) add(share, memberId, cents);
    }
    // net: payers gain, split parts lose; an income flips both signs.
    for (const [memberId, cents] of Object.entries(parts.paid)) add(net, memberId, sign * cents);
    for (const [memberId, cents] of Object.entries(parts.shares)) add(net, memberId, -sign * cents);
  }

  return group.members.map((member) => ({
    memberId: member.id,
    paid: paid.get(member.id) ?? 0,
    share: share.get(member.id) ?? 0,
    net: net.get(member.id) ?? 0,
  }));
}

/**
 * Suggested payments that settle everybody, minimising the number of transfers
 * with the greedy method: repeatedly match the largest debtor with the largest
 * creditor. At most (members with net != 0) - 1 debts. Ties: order of `balances`.
 * Each Debt: `from` (net < 0) pays `amount` > 0 to `to` (net > 0).
 */
export function simplifyDebts(balances: Pick<Balance, 'memberId' | 'net'>[]): Debt[] {
  const creditors = balances
    .map((balance, index) => ({ memberId: balance.memberId, net: balance.net, index }))
    .filter((entry) => entry.net > 0);
  const debtors = balances
    .map((balance, index) => ({ memberId: balance.memberId, net: balance.net, index }))
    .filter((entry) => entry.net < 0)
    .map((entry) => ({ memberId: entry.memberId, net: -entry.net, index: entry.index }));

  const debts: Debt[] = [];
  const pickLargest = (entries: { net: number; index: number }[]): number => {
    let best = -1;
    for (let i = 0; i < entries.length; i += 1) {
      if (entries[i].net <= 0) continue;
      if (best === -1) {
        best = i;
        continue;
      }
      if (entries[i].net > entries[best].net) best = i;
      else if (entries[i].net === entries[best].net && entries[i].index < entries[best].index) best = i;
    }
    return best;
  };

  for (;;) {
    const debtor = pickLargest(debtors);
    const creditor = pickLargest(creditors);
    if (debtor === -1 || creditor === -1) break;
    const amount = Math.min(debtors[debtor].net, creditors[creditor].net);
    debts.push({ from: debtors[debtor].memberId, to: creditors[creditor].memberId, amount });
    debtors[debtor].net -= amount;
    creditors[creditor].net -= amount;
  }
  return debts;
}

/**
 * Validate a transaction body against its group. Returns human-readable errors
 * in Spanish (empty array = valid). Checks at least:
 * title non-empty (<= 120 chars) for expense/income; amount integer > 0;
 * currency 3 upper-case letters; rate finite > 0 (and === 1 if same currency);
 * date YYYY-MM-DD and real; payers non-empty, known non-archived-or-existing members,
 * integer amounts >= 0 summing to amount; split parts non-empty, known members, no duplicates;
 * exact parts sum to amount; percent parts sum to 100 (tolerance 0.01); shares >= 0 with one > 0;
 * transfer: exactly one payer and one part (mode exact), different members.
 * Members are "known" if they exist in group.members (archived allowed).
 */
export function validateTransaction(input: TransactionInput, group: Group): string[] {
  const errors: string[] = [];
  const push = (message: string): void => {
    if (!errors.includes(message)) errors.push(message);
  };

  const knownMembers = new Set(group.members.map((member) => member.id));
  const kind = input.kind;
  const isTransfer = kind === 'transfer';
  if (kind !== 'expense' && kind !== 'income' && kind !== 'transfer') {
    push('El tipo de movimiento no es válido.');
  }

  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!isTransfer && title === '') push('El título es obligatorio.');
  if (title.length > 120) push('El título no puede superar los 120 caracteres.');

  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    push('El importe debe ser mayor que 0 (en céntimos).');
  } else if (input.amount > MAX_AMOUNT) {
    push('El importe es demasiado grande.');
  }

  if (typeof input.currency !== 'string' || !/^[A-Z]{3}$/.test(input.currency)) {
    push('La moneda debe ser un código de 3 letras mayúsculas.');
  }

  if (typeof input.rate !== 'number' || !Number.isFinite(input.rate) || input.rate <= 0) {
    push('El tipo de cambio debe ser un número mayor que 0.');
  } else if (input.currency === group.currency && input.rate !== 1) {
    push('El tipo de cambio debe ser 1 cuando la moneda es la del grupo.');
  }

  if (!isISODate(input.date)) push('La fecha debe ser una fecha real con formato AAAA-MM-DD.');

  const payers = Array.isArray(input.payers) ? input.payers : [];
  if (payers.length === 0) push('Debe haber al menos un pagador.');
  let payersValid = true;
  let paidSum = 0;
  for (const payer of payers) {
    if (!knownMembers.has(payer.memberId)) push('Hay un pagador que no pertenece al grupo.');
    if (!Number.isInteger(payer.amount) || payer.amount < 0) payersValid = false;
    else paidSum += payer.amount;
  }
  if (!payersValid) push('Los importes pagados deben ser céntimos enteros y no negativos.');
  else if (payers.length > 0 && paidSum !== input.amount) {
    push('Los importes pagados deben sumar exactamente el total.');
  }

  const split = input.split;
  const parts = split && Array.isArray(split.parts) ? split.parts : [];
  const mode = split ? split.mode : undefined;
  if (mode !== 'equal' && mode !== 'exact' && mode !== 'shares' && mode !== 'percent') {
    push('El modo de reparto no es válido.');
  }
  if (parts.length === 0) push('Hay que repartir el importe entre al menos una persona.');

  const seen = new Set<string>();
  let duplicated = false;
  let splitValid = true;
  let exactSum = 0;
  let percentSum = 0;
  let anyPositiveShare = false;
  for (const part of parts) {
    if (!knownMembers.has(part.memberId)) push('El reparto incluye a alguien que no pertenece al grupo.');
    if (seen.has(part.memberId)) duplicated = true;
    else seen.add(part.memberId);
    if (!Number.isFinite(part.value)) {
      splitValid = false;
      continue;
    }
    exactSum += part.value;
    percentSum += part.value;
    if (part.value > 0) anyPositiveShare = true;
    if (part.value < 0 && mode !== 'shares') push('Los valores del reparto no pueden ser negativos.');
    if (mode === 'exact' && !Number.isInteger(part.value)) {
      push('Los importes del reparto deben ser céntimos enteros.');
    }
  }
  if (duplicated) push('No se puede repetir a la misma persona en el reparto.');
  if (!splitValid) push('Los valores del reparto deben ser números.');

  if (mode === 'exact' && splitValid && parts.length > 0 && exactSum !== input.amount) {
    push('Los importes del reparto deben sumar exactamente el total.');
  }
  if (mode === 'percent' && splitValid && parts.length > 0 && Math.abs(percentSum - 100) > 0.01) {
    push('Los porcentajes deben sumar 100.');
  }
  if (mode === 'shares') {
    if (!splitValid || !anyPositiveShare) push('Al menos una parte debe ser mayor que 0.');
    if (parts.some((part) => Number.isFinite(part.value) && part.value < 0)) {
      push('Las partes no pueden ser negativas.');
    }
  }

  if (isTransfer) {
    if (payers.length !== 1) push('Un pago debe tener exactamente un pagador.');
    if (mode !== 'exact' || parts.length !== 1) {
      push('Un pago debe tener exactamente un destinatario (con el importe total).');
    }
    if (payers.length === 1 && parts.length === 1 && payers[0].memberId === parts[0].memberId) {
      push('El pagador y el destinatario deben ser personas distintas.');
    }
  }

  // v2: category must exist. Transfers always use "transfer"; the rest must be one of
  // categoriesFor(group), which excludes "transfer" itself.
  const category = typeof input.category === 'string' ? input.category : '';
  if (isTransfer) {
    if (category !== 'transfer') push('La categoría de un pago debe ser «transfer».');
  } else if (!categoriesFor(group).some((entry) => entry.key === category)) {
    push('La categoría no existe en este grupo.');
  }

  // v2: optional receipt attachments (ids), max 10, non-empty.
  const rawReceipts = (input as { receipts?: unknown }).receipts;
  if (rawReceipts !== undefined && rawReceipts !== null) {
    if (!Array.isArray(rawReceipts)) {
      push('Los tickets deben ser una lista de identificadores.');
    } else {
      if (rawReceipts.length > 10) push('No puede haber más de 10 tickets.');
      if (rawReceipts.some((entry) => typeof entry !== 'string' || entry.trim() === '')) {
        push('Cada ticket debe ser un identificador no vacío.');
      }
    }
  }

  // v2: optional recurrence. Transfers may recur too (no extra rule).
  const rawRecurrence = (input as { recurrence?: unknown }).recurrence;
  if (rawRecurrence !== undefined && rawRecurrence !== null) {
    const recurrence = rawRecurrence as Partial<Recurrence>;
    const freq = recurrence.freq;
    if (freq !== 'day' && freq !== 'week' && freq !== 'month' && freq !== 'year') {
      push('La frecuencia de repetición no es válida.');
    }
    const interval = recurrence.interval;
    if (!Number.isInteger(interval) || (interval as number) < 1 || (interval as number) > 365) {
      push('La repetición debe repetirse entre cada 1 y 365 periodos.');
    }
    const until = recurrence.until;
    if (until !== undefined && until !== null) {
      if (!isISODate(until)) push('La fecha de fin de la repetición no es válida.');
      else if (isISODate(input.date) && until < input.date) {
        push('La fecha de fin de la repetición no puede ser anterior a la fecha del movimiento.');
      }
    }
  }

  // v2: optional itemised breakdown; when present the amount and the split must be exactly
  // the ones computed from it.
  const rawItemization = (input as { itemization?: unknown }).itemization;
  if (rawItemization !== undefined && rawItemization !== null) {
    const itemization = rawItemization as Partial<Itemization>;
    const items = Array.isArray(itemization.items) ? itemization.items : [];
    let itemizationValid = true;
    if (items.length === 0) {
      push('El desglose debe tener al menos un producto.');
      itemizationValid = false;
    }
    for (const item of items) {
      if (!item || !Number.isInteger(item.amount) || item.amount <= 0) {
        push('Cada producto debe tener un importe en céntimos mayor que 0.');
        itemizationValid = false;
      }
      const memberIds = item && Array.isArray(item.memberIds) ? item.memberIds : [];
      const membersOk =
        memberIds.length > 0 &&
        memberIds.every((memberId) => typeof memberId === 'string' && knownMembers.has(memberId));
      if (!membersOk) {
        push('Cada producto debe incluir al menos a una persona del grupo.');
        itemizationValid = false;
      }
    }
    const tax = itemization.tax;
    const tip = itemization.tip;
    if (
      !Number.isInteger(tax) ||
      (tax as number) < 0 ||
      !Number.isInteger(tip) ||
      (tip as number) < 0
    ) {
      push('Los impuestos y la propina deben ser céntimos enteros no negativos.');
      itemizationValid = false;
    }
    if (itemizationValid) {
      const computed = splitFromItems({
        items: items as Itemization['items'],
        tax: tax as number,
        tip: tip as number,
      });
      if (computed.amount !== input.amount) push('El importe debe coincidir con el total del desglose.');
      if (!sameSplit(input.split, computed.split)) {
        push('El reparto debe coincidir con el del desglose (modo exacto).');
      }
    }
  }

  return errors;
}

/**
 * True when both splits are exact, have the same members and the same values, ignoring
 * the order of the parts.
 */
function sameSplit(a: Split | undefined, b: Split | undefined): boolean {
  if (!a || !b || a.mode !== 'exact' || b.mode !== 'exact') return false;
  const partsA = Array.isArray(a.parts) ? a.parts : [];
  const partsB = Array.isArray(b.parts) ? b.parts : [];
  if (partsA.length !== partsB.length) return false;
  const values = new Map(partsA.map((part) => [part.memberId, part.value]));
  if (values.size !== partsA.length) return false;
  return partsB.every((part) => values.get(part.memberId) === part.value);
}

/** Largest accepted transaction amount, in minor units (999.999.999,99 with 2 digits). */
export const MAX_AMOUNT: Cents = 99_999_999_999;

/** True for "YYYY-MM-DD" strings that are real calendar dates. */
export function isISODate(value: unknown): value is ISODate {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export interface GroupStats {
  /** Sum of all expenses (minus incomes) in group cents. Transfers excluded. */
  total: Cents;
  /** Expense totals per category, largest first; categories with 0 omitted. */
  byCategory: { category: string; amount: Cents }[];
  /** Per member, in group.members order: what they paid and their share (expenses minus incomes). */
  byMember: { memberId: string; paid: Cents; share: Cents }[];
  /** Expense totals per month "YYYY-MM", chronological. */
  byMonth: { month: string; amount: Cents }[];
}

export function groupStats(group: Group, txs: Transaction[]): GroupStats {
  const byCategory = new Map<string, Cents>();
  const byMonth = new Map<string, Cents>();
  const paid = new Map<string, Cents>();
  const share = new Map<string, Cents>();
  const add = (target: Map<string, Cents>, key: string, value: Cents): void => {
    target.set(key, (target.get(key) ?? 0) + value);
  };
  let total = 0;

  for (const tx of txs) {
    if (tx.kind === 'transfer') continue;
    const parts = transactionParts(tx, group.currency);
    const sign = tx.kind === 'income' ? -1 : 1;
    total += sign * parts.total;
    if (tx.kind === 'expense') {
      add(byCategory, tx.category, parts.total);
      if (typeof tx.date === 'string' && tx.date.length >= 7) {
        add(byMonth, tx.date.slice(0, 7), parts.total);
      }
    }
    for (const [memberId, cents] of Object.entries(parts.paid)) add(paid, memberId, sign * cents);
    for (const [memberId, cents] of Object.entries(parts.shares)) add(share, memberId, sign * cents);
  }

  const categories = [...byCategory.entries()]
    .filter(([, amount]) => amount !== 0)
    .map(([category, amount]) => ({ category, amount }))
    .sort((a, b) => b.amount - a.amount || a.category.localeCompare(b.category));

  const months = [...byMonth.entries()]
    .map(([month, amount]) => ({ month, amount }))
    .sort((a, b) => a.month.localeCompare(b.month));

  return {
    total,
    byCategory: categories,
    byMember: group.members.map((member) => ({
      memberId: member.id,
      paid: paid.get(member.id) ?? 0,
      share: share.get(member.id) ?? 0,
    })),
    byMonth: months,
  };
}

/**
 * CSV export (RFC 4180, comma separator, CRLF, quotes doubled), header:
 * date,kind,title,category,amount,currency,rate,amount_group,paid_by,split,note
 * amounts as decimal strings with "." ("12.50"); paid_by/split as "Name: 12.50; Name2: 3.00"
 * (split values are the computed shares in the transaction currency). Sorted by date asc.
 */
export function transactionsToCSV(group: Group, txs: Transaction[]): string {
  const header = [
    'date',
    'kind',
    'title',
    'category',
    'amount',
    'currency',
    'rate',
    'amount_group',
    'paid_by',
    'split',
    'note',
  ];
  const names = new Map(group.members.map((member) => [member.id, member.name]));
  const nameOf = (memberId: string): string => names.get(memberId) ?? memberId;

  const rows = [...txs].sort(
    (a, b) => a.date.localeCompare(b.date) || String(a.createdAt).localeCompare(String(b.createdAt)),
  );

  const lines = [header.map(csvField).join(',')];
  for (const tx of rows) {
    const txDigits = currencyInfo(tx.currency).digits;
    const groupDigits = currencyInfo(group.currency).digits;
    const shares = splitAmount(tx.amount, tx.split);
    const paidBy = (Array.isArray(tx.payers) ? tx.payers : [])
      .map((payer) => `${nameOf(payer.memberId)}: ${decimalString(payer.amount, txDigits)}`)
      .join('; ');
    const splitText = (tx.split && Array.isArray(tx.split.parts) ? tx.split.parts : [])
      .map((part) => `${nameOf(part.memberId)}: ${decimalString(shares[part.memberId] ?? 0, txDigits)}`)
      .join('; ');
    lines.push(
      [
        tx.date,
        tx.kind,
        tx.title,
        tx.category,
        decimalString(tx.amount, txDigits),
        tx.currency,
        String(tx.rate),
        decimalString(toGroupCents(tx, group.currency), groupDigits),
        paidBy,
        splitText,
        tx.note,
      ]
        .map(csvField)
        .join(','),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** RFC 4180 escaping: quote when the value holds a comma, a quote or a line break. */
function csvField(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Minor units as a plain decimal string with "." ("1250", 2 -> "12.50"). */
function decimalString(cents: Cents, digits: number): string {
  const negative = cents < 0;
  const absolute = Math.abs(Math.round(cents));
  const base = 10 ** digits;
  const whole = Math.floor(absolute / base);
  if (digits <= 0) return `${negative ? '-' : ''}${whole}`;
  const fraction = String(absolute - whole * base).padStart(digits, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Random base64url id from `bytes` random bytes (16 bytes -> 22 chars). Uses globalThis.crypto. */
export function randomId(bytes = 16): string {
  const count = Number.isInteger(bytes) && bytes > 0 ? bytes : 16;
  const buffer = new Uint8Array(count);
  globalThis.crypto.getRandomValues(buffer);

  let out = '';
  let i = 0;
  for (; i + 2 < count; i += 3) {
    const chunk = (buffer[i] << 16) | (buffer[i + 1] << 8) | buffer[i + 2];
    out +=
      BASE64URL[(chunk >> 18) & 63] +
      BASE64URL[(chunk >> 12) & 63] +
      BASE64URL[(chunk >> 6) & 63] +
      BASE64URL[chunk & 63];
  }
  const remaining = count - i;
  if (remaining === 1) {
    const chunk = buffer[i] << 16;
    out += BASE64URL[(chunk >> 18) & 63] + BASE64URL[(chunk >> 12) & 63];
  } else if (remaining === 2) {
    const chunk = (buffer[i] << 16) | (buffer[i + 1] << 8);
    out += BASE64URL[(chunk >> 18) & 63] + BASE64URL[(chunk >> 12) & 63] + BASE64URL[(chunk >> 6) & 63];
  }
  return out;
}

/** Today's local date as "YYYY-MM-DD". */
export function todayISO(): ISODate {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

// ===========================================================================
// v2 — Settle Up parity. CONTRACT for the server, MCP and app: signatures must
// not change.
// ===========================================================================

/**
 * Exchange rate between two currencies from a RatesTable (any base): how many units of
 * `to` one unit of `from` is worth. Same currency -> 1. Missing currency -> null.
 * Example: base EUR, rates { USD: 1.08 } -> rateBetween(t, 'USD', 'EUR') = 1 / 1.08.
 * Result rounded to 6 significant decimals (Number(x.toPrecision(6))).
 */
export function rateBetween(table: RatesTable, from: CurrencyCode, to: CurrencyCode): number | null {
  if (from === to) return 1;
  const tableRate = (code: CurrencyCode): number | null => {
    if (code === table.base) return 1;
    const value = table.rates ? table.rates[code] : undefined;
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
  };
  const fromRate = tableRate(from);
  const toRate = tableRate(to);
  if (fromRate === null || toRate === null) return null;
  return Number((toRate / fromRate).toPrecision(6));
}

/**
 * Rate to prefill for a new transaction in `currency` within `group`:
 * 1 if it is the group currency; else group.fixedRates[currency] if set; else the live
 * rate from `table` (rateBetween(table, currency, group.currency)); else null.
 */
export function suggestedRate(group: Group, currency: CurrencyCode, table: RatesTable | null): number | null {
  if (currency === group.currency) return 1;
  const fixed = group.fixedRates ? group.fixedRates[currency] : undefined;
  if (typeof fixed === 'number' && Number.isFinite(fixed) && fixed > 0) return fixed;
  if (!table) return null;
  return rateBetween(table, currency, group.currency);
}

/** True when the transaction is dated after `today` ("programado"): not counted yet. */
export function isScheduled(tx: Pick<Transaction, 'date'>, today: ISODate): boolean {
  return typeof tx.date === 'string' && tx.date > today;
}

/**
 * The transactions that count for balances, debts and statistics on `today`:
 * all except the scheduled (future-dated) ones. Order preserved.
 */
export function activeTransactions<T extends Pick<Transaction, 'date'>>(txs: T[], today: ISODate): T[] {
  return txs.filter((tx) => !isScheduled(tx, today));
}

/**
 * Date of the n-th occurrence (n = 0 is `start` itself) of a recurrence, computed from
 * the start date so there is no drift. Months/years clamp to the last day of the month
 * (Jan 31 + 1 month = Feb 28/29, + 2 months = Mar 31).
 */
export function occurrenceDate(start: ISODate, rec: Pick<Recurrence, 'freq' | 'interval'>, n: number): ISODate {
  const step = recurrenceStep(rec.interval);
  const count = Number.isFinite(n) ? Math.floor(n) : 0;
  if (count <= 0) return start;
  const parts = isoParts(start);
  if (!parts) return start;

  // Day/week move whole days; month/year move calendar months so the day can be clamped.
  if (rec.freq === 'day') return addDaysISO(start, count * step);
  if (rec.freq === 'week') return addDaysISO(start, count * step * 7);
  if (rec.freq === 'month') {
    const total = parts.year * 12 + (parts.month - 1) + count * step;
    const year = Math.floor(total / 12);
    const month = (total % 12) + 1;
    return joinISODate(year, month, Math.min(parts.day, daysInMonth(year, month)));
  }
  if (rec.freq === 'year') {
    const year = parts.year + count * step;
    return joinISODate(year, parts.month, Math.min(parts.day, daysInMonth(year, parts.month)));
  }
  return start;
}

/**
 * Occurrence dates (n >= 1, never the start itself) that are > `after` and <= `upTo`,
 * also <= rec.until when set. Chronological, at most `limit` (default 366) results.
 * The server uses it to generate the copies of a recurring template that fell due.
 */
export function occurrencesBetween(
  start: ISODate,
  rec: Recurrence,
  after: ISODate,
  upTo: ISODate,
  limit = 366,
): ISODate[] {
  const out: ISODate[] = [];
  const max = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 366;
  if (max === 0) return out;
  if (!isISODate(start) || !isISODate(after) || !isISODate(upTo)) return out;

  const until = isISODate(rec.until) ? rec.until : null;
  const stop = until !== null && until < upTo ? until : upTo;
  if (stop <= after) return out;

  // Jump close to `after` from the start (no drift) instead of walking years of history.
  let n = Math.max(1, estimatedOccurrences(start, rec, after) - 1);
  for (let guard = 0; guard < MAX_OCCURRENCE_STEPS; guard += 1) {
    const date = occurrenceDate(start, rec, n);
    if (date > stop) break;
    if (date > after) {
      out.push(date);
      if (out.length >= max) break;
    }
    n += 1;
  }
  return out;
}

/** Spanish label: "Cada día", "Cada semana", "Cada 2 semanas", "Cada mes", "Cada 3 meses", "Cada año" (+ " hasta el 3 dic 2026" if until). */
export function recurrenceLabel(rec: Recurrence): string {
  const step = recurrenceStep(rec.interval);
  const nouns: Record<string, [string, string]> = {
    day: ['día', 'días'],
    week: ['semana', 'semanas'],
    month: ['mes', 'meses'],
    year: ['año', 'años'],
  };
  const [single, plural] = nouns[rec.freq] ?? nouns.day;
  let label = step === 1 ? `Cada ${single}` : `Cada ${step} ${plural}`;
  if (isISODate(rec.until)) label += ` hasta el ${shortISO(rec.until)}`;
  return label;
}

/**
 * Direct debts without minimisation (group.simplifyDebts = false): for every transaction,
 * each consumer owes each payer proportionally (use the same group-cent parts as
 * transactionEffects); transfers and incomes follow the same rule with their signs.
 * Then net each pair (a owes b minus b owes a). Returns positive debts, sorted by amount
 * desc then from/to member order. Applying them must settle everybody exactly
 * (sum per member equals -net).
 */
export function pairwiseDebts(group: Group, txs: Transaction[]): Debt[] {
  const position = new Map<string, number>();
  group.members.forEach((member, index) => position.set(member.id, index));
  const positionOf = (memberId: string): number => position.get(memberId) ?? group.members.length;

  // owed: from -> to -> cents. Member ids keep insertion order, the sort fixes the output.
  const owed = new Map<string, Map<string, Cents>>();
  const addOwed = (from: string, to: string, amount: Cents): void => {
    if (amount === 0 || from === to) return;
    let row = owed.get(from);
    if (!row) {
      row = new Map<string, Cents>();
      owed.set(from, row);
    }
    row.set(to, (row.get(to) ?? 0) + amount);
  };

  for (const tx of txs) {
    const { paid, shares } = transactionParts(tx, group.currency);
    const consumers = Object.entries(shares).filter(([, cents]) => cents > 0);
    const payers = Object.entries(paid).filter(([, cents]) => cents > 0);
    if (consumers.length === 0 || payers.length === 0) continue;
    const total = consumers.reduce((sum, [, cents]) => sum + cents, 0);
    if (total <= 0) continue;

    // Balanced rounding of paid_p * share_c / total: every cell is proportional up to one
    // cent while both margins stay exact (payer and consumer sums equal the transaction).
    const flow = consumers.map(([, cents]) =>
      payers.map(([, paidCents]) => proportionalFloor(cents, paidCents, total)),
    );
    const rowNeed = consumers.map(([, cents], i) => cents - sumNumbers(flow[i]));
    const colNeed = payers.map(([, cents], j) => cents - flow.reduce((sum, row) => sum + row[j], 0));
    for (;;) {
      const row = largestOpen(rowNeed);
      const col = largestOpen(colNeed);
      if (row === -1 || col === -1) break;
      flow[row][col] += 1;
      rowNeed[row] -= 1;
      colNeed[col] -= 1;
    }

    for (let i = 0; i < consumers.length; i += 1) {
      for (let j = 0; j < payers.length; j += 1) {
        const amount = flow[i][j];
        if (amount <= 0) continue;
        // Expense/transfer: the consumer owes the payer. Income: the one who received the
        // money owes the owners their part (its effect is the opposite of an expense).
        if (tx.kind === 'income') addOwed(payers[j][0], consumers[i][0], amount);
        else addOwed(consumers[i][0], payers[j][0], amount);
      }
    }
  }

  const debts: Debt[] = [];
  for (const [from, row] of owed) {
    for (const [to, amount] of row) {
      const net = amount - (owed.get(to)?.get(from) ?? 0);
      if (net > 0) debts.push({ from, to, amount: net });
    }
  }
  return debts.sort(
    (a, b) =>
      b.amount - a.amount ||
      positionOf(a.from) - positionOf(b.from) ||
      positionOf(a.to) - positionOf(b.to),
  );
}

/**
 * The payments the app suggests: simplifyDebts(computeBalances(...)) when
 * group.simplifyDebts, else pairwiseDebts(...). Uses the given transactions as they are
 * (callers pass activeTransactions(...) to exclude scheduled ones).
 */
export function settlementPlan(group: Group, txs: Transaction[]): Debt[] {
  if (group.simplifyDebts) return simplifyDebts(computeBalances(group, txs));
  return pairwiseDebts(group, txs);
}

/**
 * "Le toca pagar a…": the non-archived member with the lowest net balance (< 0);
 * ties -> group.members order. null when nobody owes anything.
 */
export function whoPaysNext(group: Group, balances: Pick<Balance, 'memberId' | 'net'>[]): string | null {
  const netById = new Map(balances.map((balance) => [balance.memberId, balance.net]));
  let best: { memberId: string; net: Cents } | null = null;
  for (const member of group.members) {
    if (member.archived) continue;
    const net = netById.get(member.id) ?? 0;
    if (net >= 0) continue;
    if (!best || net < best.net) best = { memberId: member.id, net };
  }
  return best ? best.memberId : null;
}

/**
 * Default split for a new expense: all non-archived members; mode "equal" (value 1) when
 * every weight is 1, otherwise mode "shares" with each member's weight. If every member
 * is archived, use all members.
 */
export function defaultSplit(group: Group): Split {
  const active = group.members.filter((member) => !member.archived);
  const members = active.length > 0 ? active : group.members;
  const allOne = members.every((member) => memberWeight(member) === 1);
  return {
    mode: allOne ? 'equal' : 'shares',
    parts: members.map((member) => ({
      memberId: member.id,
      value: allOne ? 1 : memberWeight(member),
    })),
  };
}

/** Built-in categories except "transfer", followed by group.customCategories. */
export function categoriesFor(group: Pick<Group, 'customCategories'>): Category[] {
  const custom = Array.isArray(group.customCategories) ? group.customCategories : [];
  return [...CATEGORIES.filter((category) => category.key !== 'transfer'), ...custom];
}

/** Category by key among built-ins (including "transfer") and custom ones; unknown -> "other". */
export function categoryInfo(group: Pick<Group, 'customCategories'>, key: string): Category {
  const custom = Array.isArray(group.customCategories) ? group.customCategories : [];
  const found = CATEGORIES.find((category) => category.key === key) ?? custom.find((category) => category.key === key);
  if (found) return found;
  return CATEGORIES.find((category) => category.key === 'other') ?? { key, label: key, emoji: '📦' };
}

/** Keywords per category, doc order, already normalised (no accents, lower case). */
const CATEGORY_KEYWORDS: readonly { category: string; keywords: readonly string[] }[] = [
  { category: 'food', keywords: ['cena', 'comida', 'restaurante', 'menu'] },
  { category: 'groceries', keywords: ['super', 'mercadona', 'lidl', 'carrefour'] },
  { category: 'drinks', keywords: ['cerveza', 'bar', 'copas', 'vino'] },
  { category: 'transport', keywords: ['taxi', 'uber', 'cabify', 'tren', 'bus', 'metro', 'vuelo', 'avion'] },
  { category: 'fuel', keywords: ['gasolina', 'diesel', 'peaje'] },
  { category: 'accommodation', keywords: ['hotel', 'airbnb', 'hostal', 'apartamento'] },
  { category: 'tickets', keywords: ['entradas', 'museo', 'cine', 'concierto'] },
  { category: 'utilities', keywords: ['luz', 'agua', 'gas', 'internet', 'factura'] },
  { category: 'home', keywords: ['alquiler', 'piso', 'casa'] },
  { category: 'health', keywords: ['farmacia', 'medico'] },
  { category: 'gifts', keywords: ['regalo'] },
  { category: 'sport', keywords: ['gimnasio', 'padel', 'futbol'] },
  { category: 'shopping', keywords: ['ropa', 'tienda'] },
];

/**
 * Category auto-fill from the purpose: if a previous transaction (expense/income) has the
 * same normalised title (lower-case, no accents, trimmed), its category; else a Spanish
 * keyword match (the keyword sets of the contract); else null.
 */
export function guessCategory(title: string, history: Pick<Transaction, 'title' | 'category' | 'kind'>[]): string | null {
  const normalized = normalizeText(title);
  if (normalized === '') return null;

  // History wins. The last matching entry is used, so a chronological history picks the
  // most recent category the user chose for the same concept.
  let remembered: string | null = null;
  for (const past of Array.isArray(history) ? history : []) {
    if (past.kind !== 'expense' && past.kind !== 'income') continue;
    if (normalizeText(past.title) === normalized) remembered = past.category;
  }
  if (remembered !== null) return remembered;

  for (const entry of CATEGORY_KEYWORDS) {
    if (entry.keywords.some((keyword) => matchesKeyword(normalized, keyword))) return entry.category;
  }
  return null;
}

/**
 * Keyword match on a normalised title: the keyword must start a word, and short keywords
 * ("bar", "gas", "bus") must also end it so "Barcelona" is not a drink. Longer keywords
 * may be a prefix of the word so "super" matches "supermercado" and "cena" "cenamos".
 */
function matchesKeyword(text: string, keyword: string): boolean {
  let from = 0;
  for (;;) {
    const at = text.indexOf(keyword, from);
    if (at === -1) return false;
    const before = at === 0 ? '' : text.charAt(at - 1);
    const after = text.charAt(at + keyword.length);
    const startsWord = before === '' || !/[a-z0-9]/.test(before);
    const endsWord = after === '' || !/[a-z0-9]/.test(after);
    if (startsWord && (endsWord || keyword.length >= 4)) return true;
    from = at + 1;
  }
}

/**
 * Itemised split ("modo avanzado"): every item is shared equally among its memberIds;
 * tax + tip are shared proportionally to each member's items subtotal (largest remainder).
 * Returns the total amount (items + tax + tip) and an exact split over every member that
 * has a share (members in order of first appearance). Throws if there are no items,
 * an item has no members or a non-positive amount.
 */
export function splitFromItems(itemization: Itemization): { amount: Cents; split: Split } {
  const items = itemization && Array.isArray(itemization.items) ? itemization.items : [];
  if (items.length === 0) throw new Error('El desglose debe tener al menos un producto.');

  const order: string[] = [];
  const subtotals = new Map<string, Cents>();
  let itemsTotal = 0;

  for (const item of items) {
    if (!item || !Number.isInteger(item.amount) || item.amount <= 0) {
      throw new Error('Cada producto debe tener un importe en céntimos mayor que 0.');
    }
    const memberIds = Array.isArray(item.memberIds) ? [...new Set(item.memberIds)] : [];
    if (memberIds.length === 0) throw new Error('Cada producto debe incluir al menos a una persona.');
    itemsTotal += item.amount;

    // Equal share of the line, with largest-remainder rounding so the line adds up exactly.
    const shares = distributeCents(item.amount, memberIds.map(() => 1));
    memberIds.forEach((memberId, index) => {
      if (!subtotals.has(memberId)) {
        subtotals.set(memberId, 0);
        order.push(memberId);
      }
      subtotals.set(memberId, (subtotals.get(memberId) ?? 0) + shares[index]);
    });
  }

  const tax = Number.isInteger(itemization.tax) ? itemization.tax : 0;
  const tip = Number.isInteger(itemization.tip) ? itemization.tip : 0;
  const extras = tax + tip;
  const weights = order.map((memberId) => subtotals.get(memberId) ?? 0);
  const extrasShares = distributeCents(extras, weights);

  const parts = order
    .map((memberId, index) => ({ memberId, value: weights[index] + extrasShares[index] }))
    .filter((part) => part.value !== 0);

  return { amount: itemsTotal + extras, split: { mode: 'exact', parts } };
}

export interface PaymentMethod {
  kind: 'iban' | 'paypal' | 'bizum' | 'lightning' | 'revolut' | 'url' | 'text';
  /** Display value (IBAN grouped in blocks of 4, phone, address...). */
  label: string;
  /** Value to copy to the clipboard. */
  copy: string;
  /** Link to open (https://paypal.me/x/12.50EUR, lightning:addr, https://revolut.me/x), if any. */
  url?: string;
}

/**
 * Parse a member's free-text payment info into methods (one per line or per ";").
 * Recognises IBANs (validated with mod 97), PayPal.me links/handles, Bizum/phone numbers
 * (+34 / 9 digits), Lightning addresses (user@domain with "lightning:" prefix or ⚡),
 * revolut.me links, other URLs, and falls back to text. For PayPal, when `amount` and
 * `currency` are given, the url includes them (paypal.me/<user>/<12.50><EUR>).
 */
export function parsePaymentInfo(info: string, amount?: Cents, currency?: CurrencyCode): PaymentMethod[] {
  if (typeof info !== 'string') return [];
  const methods: PaymentMethod[] = [];
  for (const chunk of info.split(/[\n;]+/)) {
    const segment = chunk.trim();
    if (segment === '') continue;
    methods.push(parsePaymentSegment(segment, amount, currency));
  }
  return methods;
}

/**
 * Reminder text a creditor can send ("Recordar"): Spanish, friendly, with the amount
 * formatted in the group currency, the group name, and the creditor's payment info when
 * present.
 */
export function reminderText(group: Group, debt: Debt): string {
  const debtor = group.members.find((member) => member.id === debt.from);
  const creditor = group.members.find((member) => member.id === debt.to);
  const amount = formatMoney(debt.amount, group.currency);
  const greeting = debtor ? `Hola ${debtor.name} 👋 ` : 'Hola 👋 ';
  let text = `${greeting}Según Cuadra me debes ${amount} del grupo «${group.name}».`;

  const methods = creditor ? parsePaymentInfo(creditor.paymentInfo, debt.amount, group.currency) : [];
  const method = methods.find((entry) => entry.kind !== 'text') ?? methods[0] ?? null;
  if (method) text += ` ${paymentSentence(method)}`;
  return `${text} ¡Gracias!`;
}

export interface StatsFilter {
  /** Inclusive date range (YYYY-MM-DD). */
  from?: ISODate;
  to?: ISODate;
  /** Only transactions where this member paid or has a share. */
  memberId?: string;
}

/** groupStats over the transactions that match the filter (same output shape). */
export function filteredStats(group: Group, txs: Transaction[], filter: StatsFilter): GroupStats {
  const options = filter ?? {};
  const from = isISODate(options.from) ? options.from : null;
  const to = isISODate(options.to) ? options.to : null;
  const memberId = typeof options.memberId === 'string' && options.memberId !== '' ? options.memberId : null;

  const matching = txs.filter((tx) => {
    if (from !== null && tx.date < from) return false;
    if (to !== null && tx.date > to) return false;
    if (memberId !== null) {
      const paid = (Array.isArray(tx.payers) ? tx.payers : []).some((payer) => payer.memberId === memberId);
      const shared = (tx.split && Array.isArray(tx.split.parts) ? tx.split.parts : []).some(
        (part) => part.memberId === memberId,
      );
      if (!paid && !shared) return false;
    }
    return true;
  });
  return groupStats(group, matching);
}

// ---------------------------------------------------------------------------
// v2 private helpers
// ---------------------------------------------------------------------------

/** Hard cap so a pathological recurrence can never spin forever. */
const MAX_OCCURRENCE_STEPS = 200_000;

const SHORT_MONTHS: readonly string[] = [
  'ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic',
];

/** A recurrence interval is a whole number of periods, at least 1. */
function recurrenceStep(interval: number): number {
  return Number.isInteger(interval) && interval > 0 ? interval : 1;
}

function isoParts(value: unknown): { year: number; month: number; day: number } | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

function joinISODate(year: number, month: number, day: number): ISODate {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function addDaysISO(start: ISODate, days: number): ISODate {
  const parts = isoParts(start);
  if (!parts) return start;
  const stamp = Date.UTC(parts.year, parts.month - 1, parts.day) + Math.round(days) * 86_400_000;
  const moved = new Date(stamp);
  return joinISODate(moved.getUTCFullYear(), moved.getUTCMonth() + 1, moved.getUTCDate());
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** "3 dic 2026": day without leading zero, lower-case Spanish month, year. */
function shortISO(value: ISODate): string {
  const parts = isoParts(value);
  if (!parts) return value;
  return `${parts.day} ${SHORT_MONTHS[parts.month - 1] ?? ''} ${parts.year}`.trim();
}

/** Approximate n of the first occurrence after `after` (off by at most a couple). */
function estimatedOccurrences(start: ISODate, rec: Pick<Recurrence, 'freq' | 'interval'>, after: ISODate): number {
  const a = isoParts(start);
  const b = isoParts(after);
  if (!a || !b) return 1;
  const step = recurrenceStep(rec.interval);
  const days = Math.round(
    (Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / 86_400_000,
  );
  if (rec.freq === 'day') return Math.floor(days / step);
  if (rec.freq === 'week') return Math.floor(days / (7 * step));
  if (rec.freq === 'month') return Math.floor((b.year * 12 + b.month - (a.year * 12 + a.month)) / step);
  if (rec.freq === 'year') return Math.floor((b.year - a.year) / step);
  return 1;
}

/** floor(a * b / total) with exact integer arithmetic (amounts can exceed 2^53). */
function proportionalFloor(a: number, b: number, total: number): number {
  if (!Number.isSafeInteger(a * b)) return Number((BigInt(a) * BigInt(b)) / BigInt(total));
  return Math.floor((a * b) / total);
}

/** Index of the largest value > 0, ties by index; -1 when there is none. */
function largestOpen(values: number[]): number {
  let best = -1;
  for (let i = 0; i < values.length; i += 1) {
    if (values[i] <= 0) continue;
    if (best === -1 || values[i] > values[best]) best = i;
  }
  return best;
}

function sumNumbers(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0);
}

/** Lower case, no accents, trimmed (for title/category matching). */
function normalizeText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/** Default share of a member, 1 when the stored weight is missing or invalid. */
function memberWeight(member: Member): number {
  const weight = member.weight;
  return typeof weight === 'number' && Number.isFinite(weight) && weight > 0 ? weight : 1;
}

/** "ES91 2100 0418 4502 0005 1332" -> "ES9121000418450200051332", or null if not an IBAN shape. */
function compactIBAN(segment: string): string | null {
  const withoutPrefix = segment.replace(/^iban\s*[:.\-]?\s*/i, '');
  if (!/^[A-Za-z0-9 ]+$/.test(withoutPrefix)) return null;
  const compact = withoutPrefix.replace(/\s+/g, '').toUpperCase();
  return /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(compact) ? compact : null;
}

/** ISO 13616 check digits: move the first block to the end and expect mod 97 === 1. */
function isValidIBAN(compact: string): boolean {
  const rearranged = `${compact.slice(4)}${compact.slice(0, 4)}`;
  let remainder = 0;
  for (const char of rearranged) {
    const value = char >= '0' && char <= '9' ? char : String(char.charCodeAt(0) - 55);
    for (const digit of value) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

function groupIBAN(compact: string): string {
  return compact.replace(/(.{4})(?=.)/g, '$1 ');
}

/** Bizum: a Spanish mobile (9 digits, 6/7/9) optionally with the +34 prefix. */
function phoneMethod(segment: string): PaymentMethod | null {
  if (!/^[+()\d\s.-]+$/.test(segment)) return null;
  const compact = segment.replace(/[^\d+]/g, '');
  if (compact.includes('+') && !compact.startsWith('+')) return null;
  const international = /^\+34(\d{9})$/.exec(compact);
  const national = international ? international[1] : (/^([6-9]\d{8})$/.exec(compact)?.[1] ?? null);
  if (!national) return null;
  return {
    kind: 'bizum',
    label: national.replace(/(\d{3})(?=\d)/g, '$1 '),
    copy: international ? `+34${national}` : national,
  };
}

/** One payment-info line (already split and trimmed). */
function parsePaymentSegment(segment: string, amount?: Cents, currency?: CurrencyCode): PaymentMethod {
  const lightning = /^(?:lightning\s*:\s*|⚡\s*)(\S.*)$/i.exec(segment);
  if (lightning) {
    const address = lightning[1].trim().replace(/^lightning\s*:\s*/i, '').trim();
    if (address !== '') {
      return { kind: 'lightning', label: address, copy: address, url: `lightning:${address}` };
    }
  }

  const iban = compactIBAN(segment);
  if (iban && isValidIBAN(iban)) return { kind: 'iban', label: groupIBAN(iban), copy: iban };

  const bizumPrefix = /^bizum\b[\s:.\-]*(.+)$/i.exec(segment);
  if (bizumPrefix) {
    const phone = phoneMethod(bizumPrefix[1].trim());
    if (phone) return phone;
  }
  const phone = phoneMethod(segment);
  if (phone) return phone;

  const paypal = /^(?:https?:\/\/)?(?:www\.)?paypal\.me\/([A-Za-z0-9._-]+)\/?$/i.exec(segment);
  if (paypal) {
    const user = paypal[1].replace(/[.\-]+$/, '');
    const base = `https://paypal.me/${user}`;
    const code = currency && /^[A-Z]{3}$/.test(currency) ? currency : 'EUR';
    const withAmount =
      typeof amount === 'number' && Number.isFinite(amount) && amount > 0
        ? `${base}/${decimalString(amount, currencyInfo(code).digits)}${code}`
        : base;
    return { kind: 'paypal', label: `paypal.me/${user}`, copy: base, url: withAmount };
  }

  const revolut = /^(?:https?:\/\/)?(?:www\.)?revolut\.me\/([A-Za-z0-9._-]+)\/?$/i.exec(segment);
  if (revolut) {
    const url = `https://revolut.me/${revolut[1]}`;
    return { kind: 'revolut', label: url.replace(/^https:\/\//, ''), copy: url, url };
  }

  if (/^https?:\/\/\S+$/i.test(segment)) return { kind: 'url', label: segment, copy: segment, url: segment };

  return { kind: 'text', label: segment, copy: segment };
}

/** Spanish sentence offering a payment method, used by reminderText. */
function paymentSentence(method: PaymentMethod): string {
  switch (method.kind) {
    case 'bizum':
      return `Puedes pagarme por Bizum al ${method.label}.`;
    case 'iban':
      return `Puedes pagarme por transferencia a la cuenta ${method.label}.`;
    case 'paypal':
      return `Puedes pagarme por PayPal en ${method.url ?? method.label}.`;
    case 'lightning':
      return `Puedes pagarme por Lightning a ${method.label}.`;
    case 'revolut':
      return `Puedes pagarme por Revolut en ${method.url ?? method.label}.`;
    case 'url':
      return `Puedes pagarme aquí: ${method.label}.`;
    default:
      return `Puedes pagarme por ${method.label}.`;
  }
}

// ===========================================================================
// Purchase memory helpers (implemented by the memory agent).
// ===========================================================================

/** Quantity and unit written in a receipt line, before normalisation. */
interface ParsedQuantity {
  amount: number;
  unit: string;
}

/** Units accepted in a receipt line, matched longest first, with their canonical form. */
const ITEM_UNITS: readonly { pattern: string; unit: string; factor: number }[] = [
  { pattern: 'kilos?', unit: 'kg', factor: 1 },
  { pattern: 'kg', unit: 'kg', factor: 1 },
  { pattern: 'gramos?', unit: 'kg', factor: 0.001 },
  { pattern: 'gr', unit: 'kg', factor: 0.001 },
  { pattern: 'g', unit: 'kg', factor: 0.001 },
  { pattern: 'litros?', unit: 'l', factor: 1 },
  { pattern: 'lt', unit: 'l', factor: 1 },
  { pattern: 'ml', unit: 'l', factor: 0.001 },
  { pattern: 'cl', unit: 'l', factor: 0.01 },
  { pattern: 'dl', unit: 'l', factor: 0.1 },
  { pattern: 'l', unit: 'l', factor: 1 },
  { pattern: 'unidades?', unit: 'ud', factor: 1 },
  { pattern: 'uds?', unit: 'ud', factor: 1 },
  { pattern: 'u', unit: 'ud', factor: 1 },
  { pattern: 'x', unit: 'ud', factor: 1 },
];

const UNIT_PATTERN = ITEM_UNITS.map((entry) => entry.pattern).join('|');
const QUANTITY_PATTERN = '(\\d+(?:[.,]\\d+)?)';
/** "2 kg pollo", "500g queso", "6 x cerveza" (number first, unit after it). */
const LEADING_QUANTITY_RE = new RegExp(
  `^${QUANTITY_PATTERN}\\s*(${UNIT_PATTERN})\\b\\s*(.+)$`,
);
/** "POLLO 2KG", "Coca-Cola 33cl", "Leche 1L" (unit at the end). */
const TRAILING_QUANTITY_RE = new RegExp(`^(.+?)\\s*${QUANTITY_PATTERN}\\s*(${UNIT_PATTERN})$`);
/** "Cerveza x6", "pan x 2": a multiplier after the name. */
const TRAILING_MULTIPLIER_RE = new RegExp(`^(.+?)\\s+x\\s*${QUANTITY_PATTERN}$`);

/** Lower case, no accents, single spaces (shared by item and merchant keys). */
function foldItemText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** The unit table with one anchored regex per alias, to map what the line wrote. */
const ITEM_UNIT_MATCHERS = ITEM_UNITS.map((entry) => ({
  ...entry,
  re: new RegExp(`^${entry.pattern}$`),
}));

/** Canonical unit and the quantity converted to it (g -> kg, ml/cl/dl -> l). */
function canonicalQuantity(parsed: ParsedQuantity): { qty: number; unit: string } | null {
  const unit = parsed.unit.toLowerCase();
  const entry = ITEM_UNIT_MATCHERS.find((candidate) => candidate.re.test(unit));
  if (!entry) return null;
  const qty = Math.round(parsed.amount * entry.factor * 1000) / 1000;
  if (!(qty > 0)) return null;
  return { qty, unit: entry.unit };
}

/** Item key: folding, single spaces, no stray punctuation, no leading "de"/"del". */
function cleanItemKey(value: string): string {
  return value
    .replace(/\s+/g, ' ')
    .replace(/^[\s.,;:()\-]+/, '')
    .replace(/[\s.,;:()\-]+$/, '')
    .replace(/^(?:de|del)\s+/, '')
    .trim();
}

/**
 * Normalise a receipt line: lower case, no accents, quantities and units extracted.
 * "Pechuga de POLLO 2kg" -> { key: "pechuga de pollo", qty: 2, unit: "kg" };
 * "Cerveza x6" -> { key: "cerveza", qty: 6, unit: "ud" }; "500 g queso" -> { key: "queso", qty: 0.5, unit: "kg" }
 * (grams -> kg, ml/cl -> l). Unknown quantity -> qty null, unit null.
 */
export function normalizeItem(title: string): { key: string; qty: number | null; unit: string | null } {
  if (typeof title !== 'string') return { key: '', qty: null, unit: null };
  const text = foldItemText(title).replace(/[\s.,;:]+$/, '');
  if (text === '') return { key: '', qty: null, unit: null };

  // "2 kg pollo", "500g queso", "6 x cerveza": the quantity comes first.
  const leading = LEADING_QUANTITY_RE.exec(text);
  if (leading) {
    const quantity = canonicalQuantity({
      amount: parseQuantityText(leading[1]),
      unit: leading[2] as string,
    });
    if (quantity !== null) return { key: cleanItemKey(leading[3] as string), ...quantity };
  }
  // "POLLO 2KG", "Coca-Cola 33cl", "Leche 1L": the quantity closes the line.
  const trailing = TRAILING_QUANTITY_RE.exec(text);
  if (trailing) {
    const quantity = canonicalQuantity({
      amount: parseQuantityText(trailing[2]),
      unit: trailing[3] as string,
    });
    if (quantity !== null) return { key: cleanItemKey(trailing[1] as string), ...quantity };
  }
  // "Cerveza x6", "pan x 2": a multiplier after the name.
  const multiplier = TRAILING_MULTIPLIER_RE.exec(text);
  if (multiplier) {
    const quantity = canonicalQuantity({ amount: parseQuantityText(multiplier[2]), unit: 'x' });
    if (quantity !== null) return { key: cleanItemKey(multiplier[1] as string), ...quantity };
  }
  return { key: cleanItemKey(text), qty: null, unit: null };
}

/** "1,5" / "2" -> 1.5 / 2 (Spanish decimal comma). */
function parseQuantityText(value: string | undefined): number {
  return Number((value ?? '').replace(',', '.'));
}

/** NIF / CIF / NIE, optionally with the two-letter country prefix ("ESB12345678"). */
const NIF_RE = /^(?:[A-Z]{2})?[A-Z]?\d{7,8}[A-Z0-9]$/;

/** Normalised merchant key: the NIF upper-cased if given, else the name like normalizeItem's key. */
export function merchantKey(nameOrNif: string): string {
  if (typeof nameOrNif !== 'string') return '';
  const compact = nameOrNif.replace(/[\s.\-]/g, '').toUpperCase();
  if (compact !== '' && NIF_RE.test(compact)) return compact;
  return normalizeItem(nameOrNif).key;
}
