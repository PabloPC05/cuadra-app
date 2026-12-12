// Purchase memory ("memoria de compras"): what the group usually pays for each product,
// who shares it and who pays in each shop, computed on the fly from the transactions.
// No cached table: groups are small and the answer has to follow edits and deletes.
//
// Source of truth: every itemised expense/income. Each line is a purchase with its
// normalised item key (normalizeItem), the quantity converted to kg/l/ud, the members that
// shared it and the money paid. The shop is the transaction's filed ticket (name, else NIF),
// or the transaction title when there is no ticket — so "Mercadona" typed by hand works too.

import type { SuggestResult } from '../shared/api.ts';
import { merchantKey, normalizeItem } from '../shared/domain.ts';
import type {
  Cents,
  CurrencyCode,
  ISODate,
  ParticipationPattern,
  PriceMemory,
  Transaction,
} from '../shared/types.ts';
import type { TicketMerchant } from './db.ts';
import type { SuggestInput } from './validators.ts';

/** One itemised line, ready to aggregate. */
export interface Purchase {
  itemKey: string;
  /** Title as written in the line. */
  title: string;
  /** Shop as written (ticket name/NIF or transaction title). */
  merchant: string;
  amount: Cents;
  currency: CurrencyCode;
  /** Quantity in the canonical unit (kg/l/ud), or null when the line does not say. */
  qty: number | null;
  unit: string | null;
  memberIds: string[];
  date: ISODate;
  /** createdAt of its transaction, to break ties between two lines of the same day. */
  createdAt: string;
}

/** Newest first: by date, then by when the transaction was written. */
function newestFirst(a: Purchase, b: Purchase): number {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return 0;
}

/** The shop of a transaction: its filed ticket (name, else NIF), else its own title. */
export function transactionMerchant(
  transaction: Pick<Transaction, 'id' | 'title'>,
  tickets: ReadonlyMap<string, TicketMerchant>,
): string {
  const ticket = tickets.get(transaction.id);
  if (ticket) {
    if (ticket.merchant !== '') return ticket.merchant;
    if (ticket.nif !== '') return ticket.nif;
  }
  return transaction.title;
}

/**
 * Quantity and unit of a line. Without an explicit qty/unit they come from the title
 * ("Pollo 2 kg"); with them, the unit is converted (500 g -> 0.5 kg, 33 cl -> 0.33 l) by
 * reusing the line parser on "1 <unit>".
 */
function lineQuantity(
  title: string,
  qty: number | undefined,
  unit: string | undefined,
): { qty: number | null; unit: string | null } {
  const parsed = normalizeItem(title);
  if (qty === undefined && unit === undefined) return { qty: parsed.qty, unit: parsed.unit };

  let quantity = qty === undefined ? parsed.qty : qty;
  let canonicalUnit = unit === undefined ? parsed.unit : unit.trim();
  if (unit !== undefined && canonicalUnit !== '') {
    // "1 g" alone has no trailing word, so give the parser something after the unit.
    const probe = normalizeItem(`1 ${canonicalUnit} producto`);
    if (probe.qty !== null && probe.unit !== null) {
      canonicalUnit = probe.unit;
      if (quantity !== null) quantity = Math.round(quantity * probe.qty * 1000) / 1000;
    }
  }
  return { qty: quantity, unit: canonicalUnit === '' ? null : canonicalUnit };
}

/** Every itemised line of every expense/income of the group, as purchases. */
export function purchaseRecords(
  transactions: readonly Transaction[],
  tickets: ReadonlyMap<string, TicketMerchant>,
): Purchase[] {
  const purchases: Purchase[] = [];
  for (const transaction of transactions) {
    if (transaction.kind !== 'expense' && transaction.kind !== 'income') continue;
    const items = transaction.itemization?.items;
    if (!Array.isArray(items)) continue;
    const merchant = transactionMerchant(transaction, tickets);
    for (const item of items) {
      const itemKey = normalizeItem(item.title).key;
      if (itemKey === '') continue;
      const { qty, unit } = lineQuantity(item.title, item.qty, item.unit);
      purchases.push({
        itemKey,
        title: item.title,
        merchant,
        amount: item.amount,
        currency: transaction.currency,
        qty,
        unit,
        memberIds: [...new Set(item.memberIds)],
        date: transaction.date,
        createdAt: transaction.createdAt,
      });
    }
  }
  return purchases;
}

export interface PriceQuery {
  /** Text matched against the item key ("pollo" finds "pollo", "pechuga de pollo"...). */
  q: string;
  /** Merchant name or NIF, compared by merchantKey; '' for any shop. */
  merchant: string;
  limit: number;
}

/**
 * Grouped by item key + shop (+ currency, so two currencies never mix their prices):
 * last and average amount, typical quantity and price per unit, times bought.
 */
export function priceMemory(
  purchases: readonly Purchase[],
  query: PriceQuery,
): PriceMemory[] {
  const q = query.q.trim();
  const qKey = q === '' ? '' : normalizeItem(q).key;
  const merchantFilter = query.merchant.trim();

  const groups = new Map<string, Purchase[]>();
  for (const purchase of purchases) {
    if (qKey !== '' && !purchase.itemKey.includes(qKey)) continue;
    if (merchantFilter !== '' && merchantKey(purchase.merchant) !== merchantKey(merchantFilter)) {
      continue;
    }
    const key = `${purchase.itemKey}\u0000${merchantKey(purchase.merchant)}\u0000${purchase.currency}`;
    const group = groups.get(key);
    if (group) group.push(purchase);
    else groups.set(key, [purchase]);
  }

  const prices: PriceMemory[] = [];
  for (const group of groups.values()) {
    group.sort(newestFirst);
    const last = group[0] as Purchase;
    // "Typical" quantity: the most recent line that actually said how much it was.
    const withQuantity =
      group.find((purchase) => purchase.qty !== null && purchase.qty > 0) ?? null;
    const qty = withQuantity?.qty ?? null;
    const unitPrice =
      withQuantity !== null && qty !== null && qty > 0
        ? Math.round(withQuantity.amount / qty)
        : null;
    prices.push({
      itemKey: last.itemKey,
      title: last.title,
      merchant: last.merchant,
      lastAmount: last.amount,
      avgAmount: Math.round(group.reduce((sum, purchase) => sum + purchase.amount, 0) / group.length),
      currency: last.currency,
      qty,
      unit: withQuantity?.unit ?? null,
      unitPrice,
      count: group.length,
      lastDate: last.date,
    });
  }

  prices.sort((a, b) => {
    if (a.lastDate !== b.lastDate) return a.lastDate < b.lastDate ? 1 : -1;
    if (a.count !== b.count) return b.count - a.count;
    return a.itemKey.localeCompare(b.itemKey);
  });
  return prices.slice(0, query.limit);
}

/**
 * Exact member sets that shared an item, most frequent first. With `qty`, only the past
 * purchases within ±25% of that quantity count (a family pizza is not a roll).
 */
export function participationPatterns(
  purchases: readonly Purchase[],
  itemKey: string,
  qty: number | null,
): ParticipationPattern[] {
  if (itemKey === '') return [];
  const relevant = purchases.filter(
    (purchase) =>
      purchase.itemKey === itemKey &&
      (qty === null ||
        (purchase.qty !== null &&
          purchase.qty > 0 &&
          Math.abs(purchase.qty - qty) <= qty * 0.25)),
  );
  const total = relevant.length;
  if (total === 0) return [];

  const sets = new Map<string, { memberIds: string[]; count: number }>();
  for (const purchase of relevant) {
    const memberIds = [...new Set(purchase.memberIds)].sort();
    const key = memberIds.join('\u0000');
    const entry = sets.get(key);
    if (entry) entry.count += 1;
    else sets.set(key, { memberIds, count: 1 });
  }

  return [...sets.values()]
    .map((entry) => ({
      itemKey,
      memberIds: entry.memberIds,
      count: entry.count,
      total,
      probability: entry.count / total,
    }))
    .sort(
      (a, b) =>
        b.count - a.count || a.memberIds.join(',').localeCompare(b.memberIds.join(',')),
    );
}

/** Expense/income transactions of one shop, itemised or not (their title counts too). */
function transactionsOfMerchant(
  transactions: readonly Transaction[],
  tickets: ReadonlyMap<string, TicketMerchant>,
  merchant: string,
): Transaction[] {
  const wanted = merchant.trim();
  if (wanted === '') return [];
  const key = merchantKey(wanted);
  return transactions.filter(
    (transaction) =>
      (transaction.kind === 'expense' || transaction.kind === 'income') &&
      merchantKey(transactionMerchant(transaction, tickets)) === key,
  );
}

/** Who paid each of these transactions, as a share of their number. */
function payerCounts(
  relevant: readonly Transaction[],
): { memberId: string; count: number; probability: number }[] {
  const total = relevant.length;
  if (total === 0) return [];

  const counts = new Map<string, number>();
  for (const transaction of relevant) {
    for (const payer of transaction.payers) {
      counts.set(payer.memberId, (counts.get(payer.memberId) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([memberId, count]) => ({ memberId, count, probability: count / total }))
    .sort((a, b) => b.count - a.count || a.memberId.localeCompare(b.memberId));
}

/** Member sets that shared these transactions (the whole split of each one). */
function splitSets(relevant: readonly Transaction[]): ParticipationPattern[] {
  const total = relevant.length;
  if (total === 0) return [];

  const sets = new Map<string, { memberIds: string[]; count: number }>();
  for (const transaction of relevant) {
    const memberIds = [...new Set(transaction.split.parts.map((part) => part.memberId))].sort();
    const key = memberIds.join('\u0000');
    const entry = sets.get(key);
    if (entry) entry.count += 1;
    else sets.set(key, { memberIds, count: 1 });
  }

  return [...sets.values()]
    .map((entry) => ({
      itemKey: '',
      memberIds: entry.memberIds,
      count: entry.count,
      total,
      probability: entry.count / total,
    }))
    .sort(
      (a, b) =>
        b.count - a.count || a.memberIds.join(',').localeCompare(b.memberIds.join(',')),
    );
}

/** Who pays in this shop, counting every transaction there (itemised or not). */
export function payerSuggestions(
  transactions: readonly Transaction[],
  tickets: ReadonlyMap<string, TicketMerchant>,
  merchant: string,
): { memberId: string; count: number; probability: number }[] {
  return payerCounts(transactionsOfMerchant(transactions, tickets, merchant));
}

/** Member sets that shared the purchases of this shop. */
export function merchantParticipation(
  transactions: readonly Transaction[],
  tickets: ReadonlyMap<string, TicketMerchant>,
  merchant: string,
): ParticipationPattern[] {
  return splitSets(transactionsOfMerchant(transactions, tickets, merchant));
}

/** For each line: its price memory (same shop first) and who usually shares it. */
export function suggest(
  transactions: readonly Transaction[],
  tickets: ReadonlyMap<string, TicketMerchant>,
  input: SuggestInput,
): SuggestResult {
  const purchases = purchaseRecords(transactions, tickets);
  const prices = priceMemory(purchases, { q: '', merchant: '', limit: Number.MAX_SAFE_INTEGER });
  const merchant = input.merchant.trim();
  const merchantWanted = merchant === '' ? '' : merchantKey(merchant);

  function itemSuggestion(item: SuggestInput['items'][number]) {
    const itemKey = normalizeItem(item.title).key;
    const { qty, unit } = lineQuantity(item.title, item.qty, item.unit);
    const candidates = prices.filter((price) => price.itemKey === itemKey);
    const sameMerchant =
      merchantWanted === ''
        ? undefined
        : candidates.find((price) => merchantKey(price.merchant) === merchantWanted);
    // priceMemory is already newest first, so the first match is the freshest one.
    const price = sameMerchant ?? candidates[0] ?? null;
    return {
      title: item.title,
      itemKey,
      qty,
      unit,
      price,
      patterns: participationPatterns(purchases, itemKey, qty),
    };
  }

  const items = input.items.map(itemSuggestion);

  // The same statistics restricted to what this member adds, for the form to prefer.
  let byAuthor: SuggestResult['byAuthor'] = null;
  if (input.authorId !== null) {
    const authorId = input.authorId;
    const own = transactions.filter(
      (transaction) =>
        (transaction.kind === 'expense' || transaction.kind === 'income') &&
        transaction.createdBy === authorId,
    );
    const ownPurchases = purchaseRecords(own, tickets);
    // At the shop when it is known; otherwise over everything this member added.
    const ownScope =
      merchant === '' ? own : transactionsOfMerchant(own, tickets, merchant);
    byAuthor = {
      payers: payerCounts(ownScope),
      members: splitSets(ownScope),
      items: input.items.map((item) => {
        const itemKey = normalizeItem(item.title).key;
        const { qty } = lineQuantity(item.title, item.qty, item.unit);
        return participationPatterns(ownPurchases, itemKey, qty);
      }),
    };
  }

  return {
    items,
    payers: payerSuggestions(transactions, tickets, merchant),
    members: merchantParticipation(transactions, tickets, merchant),
    byAuthor,
  };
}
