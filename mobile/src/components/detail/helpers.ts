// Display helpers for the transaction detail screen: names, the «Ana pagó 45,00 € por
// Ana, Luis y Marta» sentence, the per-person amounts in both currencies and the dates.

import { namesList } from '@/components/group/helpers';
import { rateSentence } from '@/components/settle/money';
import { dayLabel } from '@/lib/dates';
import {
  formatMoney,
  splitAmount,
  toGroupCents,
  type Cents,
  type CurrencyCode,
  type Group,
  type Member,
  type Transaction,
} from '@/lib/domain';

export const KIND_LABELS: Record<Transaction['kind'], string> = {
  expense: 'Gasto',
  transfer: 'Pago',
  income: 'Ingreso',
};

export function kindLabel(tx: Transaction): string {
  return KIND_LABELS[tx.kind] ?? 'Movimiento';
}

export function memberOf(group: Group, memberId: string): Member | null {
  return group.members.find((member) => member.id === memberId) ?? null;
}

export function namesOf(group: Group, memberIds: string[]): string[] {
  return memberIds.map((memberId) => memberOf(group, memberId)?.name ?? 'Alguien');
}

/** Ordered member ids of the payers (who put the money in). */
export function payerIds(tx: Transaction): string[] {
  return (Array.isArray(tx.payers) ? tx.payers : [])
    .map((payer) => payer.memberId)
    .filter((memberId, index, all) => all.indexOf(memberId) === index);
}

/** Ordered member ids of the split (who the money is for). */
export function consumerIds(tx: Transaction): string[] {
  return (tx.split && Array.isArray(tx.split.parts) ? tx.split.parts : [])
    .map((part) => part.memberId)
    .filter((memberId, index, all) => all.indexOf(memberId) === index);
}

/**
 * «Ana pagó 45,00 € por Ana, Luis y Marta», «Ana pagó 45,00 € a Luis» (pago) and
 * «Ana recibió 45,00 € para Ana y Luis» (ingreso).
 */
export function transactionSentence(tx: Transaction, group: Group): string {
  const amount = formatMoney(tx.amount, tx.currency);
  const payers = namesList(namesOf(group, payerIds(tx)));
  const consumers = namesList(namesOf(group, consumerIds(tx)));

  if (tx.kind === 'transfer') {
    const from = payers || 'Alguien';
    return `${from} pagó ${amount} a ${consumers || 'alguien'}`;
  }
  if (tx.kind === 'income') {
    const received = payers || 'Alguien';
    const plural = payerIds(tx).length > 1;
    return `${received} ${plural ? 'recibieron' : 'recibió'} ${amount}${consumers ? ` para ${consumers}` : ''}`;
  }
  const plural = payerIds(tx).length > 1;
  return `${payers || 'Alguien'} ${plural ? 'pagaron' : 'pagó'} ${amount}${consumers ? ` por ${consumers}` : ''}`;
}

export interface SplitAmounts {
  /** Total in group-currency cents. */
  total: Cents;
  /** memberId -> cents in the transaction currency, in split order. */
  inTx: Record<string, Cents>;
  /** memberId -> cents in the group currency, same distribution as the balances. */
  inGroup: Record<string, Cents>;
  /** memberId -> cents each payer put in, in group currency (payers order). */
  paid: Record<string, Cents>;
}

/**
 * Per-person amounts of one transaction, computed with the same domain helpers as the
 * balances: splitAmount for the transaction currency and the group-currency totals
 * rescaled with the same weights (largest remainder), so the parts always add up.
 */
export function splitAmounts(tx: Transaction, group: Group): SplitAmounts {
  const total = toGroupCents(tx, group.currency);
  const sameCurrency = total === tx.amount;

  let inTx: Record<string, Cents> = {};
  try {
    inTx = tx.split && tx.split.parts.length > 0 ? splitAmount(tx.amount, tx.split) : {};
  } catch {
    inTx = {};
  }

  const ids = consumerIds(tx);
  const weights = ids.map((memberId) => Math.abs(inTx[memberId] ?? 0));
  const usable = !sameCurrency && ids.length > 0 && weights.some((weight) => weight > 0);
  const inGroup = sameCurrency
    ? { ...inTx }
    : usable
      ? safeSplit(total, ids, weights)
      : {};

  const payers = Array.isArray(tx.payers) ? tx.payers : [];
  const paidIds = payerIds(tx);
  const paidWeights = paidIds.map(
    (memberId) => payers.find((payer) => payer.memberId === memberId)?.amount ?? 0,
  );
  const paid = safeSplit(total, paidIds, paidWeights);

  return { total, inTx, inGroup, paid };
}

function safeSplit(amount: Cents, ids: string[], weights: number[]): Record<string, Cents> {
  if (ids.length === 0) return {};
  if (!weights.some((weight) => weight > 0)) return {};
  try {
    return splitAmount(amount, {
      mode: 'shares',
      parts: ids.map((memberId, index) => ({ memberId, value: weights[index] ?? 0 })),
    });
  } catch {
    return {};
  }
}

/** «Te deben 30,00 €», «Debes 30,00 €» or «No te afecta». */
export function effectPhrase(effect: Cents, currency: CurrencyCode): string {
  if (effect > 0) return `Te deben ${formatMoney(effect, currency)}`;
  if (effect < 0) return `Debes ${formatMoney(-effect, currency)}`;
  return 'No te afecta';
}

/** «3 dic 2026, 10:24» from an ISO timestamp. */
export function stampText(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const day = dayLabel(iso.slice(0, 10));
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${day}, ${hours}:${minutes}`;
}

/** «1 USD = 0,92 EUR» when the transaction is in another currency, else null. */
export function conversionSentence(tx: Transaction, group: Group): string | null {
  if (tx.currency === group.currency) return null;
  return rateSentence(tx.rate, tx.currency, group.currency);
}
