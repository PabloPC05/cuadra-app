// Display helpers for the group screens: names, categories, the subtitle of a
// movement and the editable text form of an amount.

import { dayLabel } from '@/lib/dates';
import {
  CATEGORIES,
  categoryInfo,
  currencyInfo,
  formatMoney,
  toGroupCents,
  type Category,
  type Cents,
  type CurrencyCode,
  type Group,
  type Transaction,
} from '@/lib/domain';

/** "Ana", "Ana y Luis", "Ana, Luis y Marta". */
export function namesList(names: string[]): string {
  const clean = names.filter((name) => name.trim().length > 0);
  if (clean.length === 0) return '';
  if (clean.length === 1) return clean[0] ?? '';
  return `${clean.slice(0, -1).join(', ')} y ${clean[clean.length - 1]}`;
}

/** Category key -> label and emoji; unknown keys fall back to "Otros". */
export function categoryOf(key: string): Category {
  return CATEGORIES.find((category) => category.key === key) ?? { key, label: 'Otros', emoji: '📦' };
}

export function memberName(group: Group | null, memberId: string): string {
  return group?.members.find((member) => member.id === memberId)?.name ?? 'Alguien';
}

/** Cents -> editable plain text with the currency digits: 1250 EUR -> "12,50", 900 CLP -> "900". */
export function plainAmountText(cents: Cents, currency: CurrencyCode): string {
  const { digits } = currencyInfo(currency);
  const absolute = Math.abs(Math.round(cents));
  if (digits <= 0) return String(absolute);
  const base = 10 ** digits;
  const whole = Math.floor(absolute / base);
  return `${whole},${String(absolute - whole * base).padStart(digits, '0')}`;
}

/** "te deben 12,00 €" / "debes 4,00 €" / "no te afecta". */
export function effectText(effect: Cents, currency: CurrencyCode): string {
  if (effect > 0) return `te deben ${formatMoney(effect, currency)}`;
  if (effect < 0) return `debes ${formatMoney(-effect, currency)}`;
  return 'no te afecta';
}

/** "Pagó Ana", "Pagaron Ana y Luis", "Ana → Luis" or "Recibió Ana". */
export function transactionSubtitle(tx: Transaction, group: Group): string {
  const payerNames = tx.payers.map((payer) => memberName(group, payer.memberId));
  if (tx.kind === 'transfer') {
    const receiverId = tx.split.parts[0]?.memberId ?? '';
    return `${payerNames[0] ?? 'Alguien'} → ${memberName(group, receiverId)}`;
  }
  if (tx.kind === 'income') return `Recibió ${namesList(payerNames)}`;
  return payerNames.length > 1 ? `Pagaron ${namesList(payerNames)}` : `Pagó ${payerNames[0] ?? 'alguien'}`;
}

/** Readable balance without a sign: "te deben 12,00 €", "debes 4,00 €", "en paz". */
export function balancePhrase(cents: Cents, currency: CurrencyCode): string {
  if (cents > 0) return `te deben ${formatMoney(cents, currency)}`;
  if (cents < 0) return `debes ${formatMoney(-cents, currency)}`;
  return 'en paz';
}

/** "Pagó Ana" -> "pagó Ana", for the middle of an accessibility sentence. */
export function lowerFirst(text: string): string {
  return text.length === 0 ? text : text.charAt(0).toLowerCase() + text.slice(1);
}

/** Category for a key, including the group's own categories (falls back to "Otros"). */
export function categoryFor(group: Group | null, key: string): Category {
  return group ? categoryInfo(group, key) : categoryOf(key);
}

/** Month bucket of an ISO date: "2026-12". */
export function monthKeyOf(date: string): string {
  return date.slice(0, 7);
}

/**
 * Total spent per month, in group currency cents, keyed by "YYYY-MM". Transfers and
 * incomes are not spending, so only expenses count; scheduled movements are excluded.
 */
export function monthlyExpenseTotals(group: Group, transactions: Transaction[]): Map<string, Cents> {
  const totals = new Map<string, Cents>();
  for (const tx of transactions) {
    if (tx.kind !== 'expense') continue;
    const key = monthKeyOf(tx.date);
    totals.set(key, (totals.get(key) ?? 0) + toGroupCents(tx, group.currency));
  }
  return totals;
}

function compact(text: string): string {
  return text.replace(/[\s\u00a0\u202f\u2009]/g, '').toLowerCase();
}

/**
 * Everything a movement can be found by: title, note, category label, the names of the
 * people involved and the amount in both its formatted ("45,20 €") and plain ("45,20")
 * forms, so searching "45" or "45,20" matches.
 */
export function searchableText(tx: Transaction, group: Group): string {
  const people = tx.payers
    .map((payer) => memberName(group, payer.memberId))
    .concat(tx.split.parts.map((part) => memberName(group, part.memberId)));
  return [
    tx.title,
    tx.note,
    categoryFor(group, tx.category).label,
    ...people,
    formatMoney(tx.amount, tx.currency),
    plainAmountText(tx.amount, tx.currency),
    ...(tx.currency === group.currency ? [] : [formatMoney(toGroupCents(tx, group.currency), group.currency)]),
  ].join(' ');
}

/** Search match: every word of the query appears in the movement text or its amount. */
export function matchesQuery(tx: Transaction, group: Group, query: string): boolean {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const text = searchableText(tx, group);
  const dense = compact(text);
  return terms.every((term) => text.toLowerCase().includes(term) || dense.includes(compact(term)));
}

/** "el 15 dic" for a scheduled movement date. */
export function scheduledOn(date: string): string {
  return `el ${dayLabel(date)}`;
}

/** "ahora mismo", "hace 5 min", "hace 3 h", "ayer 18:30", "3 dic" (with the year if needed). */
export function relativeTime(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const minutes = Math.floor((now.getTime() - at.getTime()) / 60000);
  if (minutes < 1) return 'ahora mismo';
  if (minutes < 60) return `hace ${minutes} min`;
  const time = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  if (sameDay(at, now)) return `hace ${Math.floor(minutes / 60)} h`;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (sameDay(at, yesterday)) return `ayer ${time}`;
  return dayLabel(dateOf(at));
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function dateOf(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/** "debe 12,00 €", "le deben 12,00 €", "no debe nada" (spoken form of a net balance). */
export function netPhrase(net: Cents, currency: CurrencyCode): string {
  if (net < 0) return `debe ${formatMoney(-net, currency)}`;
  if (net > 0) return `le deben ${formatMoney(net, currency)}`;
  return 'no debe nada';
}
