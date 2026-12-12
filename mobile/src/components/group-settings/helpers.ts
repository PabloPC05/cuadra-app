// Small helpers shared by the group settings screens: turning an error into an alert text,
// rebuilding a TransactionInput from an existing transaction (a PUT replaces it whole, so
// every v2 field must travel along) and building "Saldo importado" transfers.

import { ApiError } from '@/lib/api';
import { todayISO, type CurrencyCode, type Transaction, type TransactionInput } from '@/lib/domain';

/** Message (plus validation details) for an alert; `fallback` when it is not an ApiError. */
export function describe(e: unknown, fallback: string): string {
  const err = e instanceof ApiError ? e : null;
  if (!err) return fallback;
  const details = err.details.length > 0 ? `\n\n${err.details.join('\n')}` : '';
  return `${err.message}${details}`;
}

/** True when the server refused because the group is archived (409). */
export function isArchivedError(e: unknown): boolean {
  return e instanceof ApiError && e.status === 409 && /archiv/i.test(e.message);
}

/** The whole body of a transaction, ready to PUT unchanged except for the patched fields. */
export function inputFrom(tx: Transaction): TransactionInput {
  return {
    kind: tx.kind,
    title: tx.title,
    category: tx.category,
    amount: tx.amount,
    currency: tx.currency,
    rate: tx.rate,
    date: tx.date,
    payers: tx.payers,
    split: tx.split,
    note: tx.note,
    receipts: tx.receipts,
    recurrence: tx.recurrence,
    itemization: tx.itemization,
  };
}

export interface TransferInputOptions {
  /** Who gives the money (the debtor). */
  from: string;
  /** Who receives it (the creditor). */
  to: string;
  amount: number;
  currency: CurrencyCode;
  /** Defaults to «Saldo importado». */
  title?: string;
  date?: string;
  note?: string;
}

/** A transfer (payer -> receiver) as a TransactionInput, in the group currency. */
export function transferInput({
  from,
  to,
  amount,
  currency,
  title = 'Saldo importado',
  date,
  note = '',
}: TransferInputOptions): TransactionInput {
  return {
    kind: 'transfer',
    title,
    category: 'transfer',
    amount,
    currency,
    rate: 1,
    date: date ?? todayISO(),
    payers: [{ memberId: from, amount }],
    split: { mode: 'exact', parts: [{ memberId: to, value: amount }] },
    note,
    receipts: [],
    recurrence: null,
    itemization: null,
  };
}

/** "Viaje a Roma.xlsx": a file name no file system will reject. */
export function exportFileName(name: string, extension: string): string {
  const clean = name
    .replace(/[\\/:*?"<>|\n\r\t]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return `${clean || 'grupo'}.${extension}`;
}

/** "12,50" -> 12.5, "2" -> 2, "abc" or "" -> null. For weights and rates (not money). */
export function parseDecimal(input: string): number | null {
  const text = input.trim().replace(',', '.');
  if (!/^\d*\.?\d*$/.test(text) || text === '' || text === '.') return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

/** 2 -> "2", 1.5 -> "1,5", 0.25 -> "0,25". */
export function decimalText(value: number): string {
  return String(Number(value.toFixed(4))).replace('.', ',');
}
