// Spanish renderings of group data: the human-readable half of every tool result.
// All money goes through formatMoney from shared/domain.ts so it matches the app.

import { formatMoney, splitAmount, toGroupCents, todayISO } from '../shared/domain.ts';
import type { Balance, Debt, Group, Transaction } from '../shared/types.ts';
import { categoryLabel } from './money.ts';

export function money(cents: number, currency: string): string {
  return formatMoney(cents, currency);
}

export function signedMoney(cents: number, currency: string): string {
  return formatMoney(cents, currency, { signed: true });
}

export function memberNames(group: Group): Map<string, string> {
  return new Map(group.members.map((member) => [member.id, member.name]));
}

export function nameOf(names: Map<string, string>, memberId: string): string {
  return names.get(memberId) ?? memberId;
}

/** "Ana", "Ana y Luis", "Ana, Luis y Marta". */
export function joinNames(values: string[]): string {
  if (values.length === 0) return '';
  if (values.length === 1) return values[0];
  return `${values.slice(0, -1).join(', ')} y ${values[values.length - 1]}`;
}

const MONTHS: readonly string[] = [
  'ene',
  'feb',
  'mar',
  'abr',
  'may',
  'jun',
  'jul',
  'ago',
  'sep',
  'oct',
  'nov',
  'dic',
];

/** "6 dic" (with the year when it is not the current one). Falls back to the raw date. */
export function shortDate(iso: string, today: string = todayISO()): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (match === null) return iso;
  const month = MONTHS[Number(match[2]) - 1];
  if (month === undefined) return iso;
  const day = String(Number(match[3]));
  return match[1] === today.slice(0, 4) ? `${day} ${month}` : `${day} ${month} ${match[1]}`;
}

/** Text as data: one line, cut at `max` characters. */
export function clip(text: string, max: number): string {
  const single = text.replace(/\s+/g, ' ').trim();
  return single.length <= max ? single : `${single.slice(0, max - 1).trimEnd()}…`;
}

export function kindLabel(kind: Transaction['kind']): string {
  if (kind === 'transfer') return 'Pago';
  if (kind === 'income') return 'Ingreso';
  return 'Gasto';
}

const SPLIT_LABELS: Record<string, string> = {
  equal: 'a partes iguales',
  exact: 'con importes exactos',
  shares: 'por partes',
  percent: 'por porcentajes',
};

export function splitLabel(mode: string): string {
  return SPLIT_LABELS[mode] ?? mode;
}

/** "Ana 15,07 €, Luis 15,07 €, Marta 15,06 €" in the transaction currency. */
export function splitPartsText(group: Group, tx: Transaction): string {
  const names = memberNames(group);
  const shares = splitAmount(tx.amount, tx.split);
  return tx.split.parts
    .map((part) => `${nameOf(names, part.memberId)} ${money(shares[part.memberId] ?? 0, tx.currency)}`)
    .join(', ');
}

export function payersText(group: Group, tx: Transaction): string {
  const names = memberNames(group);
  const parts = tx.payers.map(
    (payer) => `${nameOf(names, payer.memberId)} ${money(payer.amount, tx.currency)}`,
  );
  const verb = tx.kind === 'income' ? 'lo recibió' : 'pagó';
  return `${verb} ${joinNames(parts)}`;
}

/** One line per transaction, for list_transactions and error listings. */
export function transactionLine(group: Group, tx: Transaction): string {
  const names = memberNames(group);
  const amount = money(tx.amount, tx.currency);
  const inGroupCurrency =
    tx.currency === group.currency
      ? ''
      : ` (${money(toGroupCents(tx, group.currency), group.currency)})`;
  const date = `${tx.date} · ${kindLabel(tx.kind)}`;

  if (tx.kind === 'transfer') {
    const from = tx.payers.length > 0 ? nameOf(names, tx.payers[0].memberId) : '?';
    const to = tx.split.parts.length > 0 ? nameOf(names, tx.split.parts[0].memberId) : '?';
    return `${date}: ${from} → ${to} · ${amount}${inGroupCurrency} · id ${tx.id}`;
  }

  const line =
    `${date}: ${tx.title} (${categoryLabel(tx.category)}, ${splitLabel(tx.split.mode)}) · ` +
    `${amount}${inGroupCurrency} · ${payersText(group, tx)} · reparto: ${splitPartsText(group, tx)}` +
    ` · id ${tx.id}`;
  return tx.note.trim() === '' ? line : `${line} · nota: «${tx.note}»`;
}

export function balancesLines(group: Group, balances: Balance[]): string[] {
  const names = memberNames(group);
  return balances.map((balance) => {
    const name = nameOf(names, balance.memberId);
    if (balance.net === 0) return `· ${name}: ${money(0, group.currency)} (en paz)`;
    const state = balance.net > 0 ? 'le deben' : 'debe';
    return `· ${name}: ${signedMoney(balance.net, group.currency)} (${state})`;
  });
}

export function debtsLines(group: Group, debts: Debt[]): string[] {
  const names = memberNames(group);
  return debts.map(
    (debt) =>
      `· ${nameOf(names, debt.from)} → ${nameOf(names, debt.to)}: ${money(debt.amount, group.currency)}`,
  );
}

/**
 * How to share a group: Cuadra is a mobile app, so the link is the app deep link and the
 * id itself is the code to paste in «Unirme con un enlace». `origin` is kept for callers.
 */
export function shareUrl(_origin: string, groupId: string): string {
  return `cuadra://g/${groupId} (código: ${groupId})`;
}
