// Money helpers for the balances, settle sheet and transaction detail: the exchange rate
// between two currencies as a readable sentence, and the cents conversion used when a
// group is looked at «en otra moneda» (display only, the stored amounts never change).

import { currencyInfo, rateBetween, type Cents, type CurrencyCode, type RatesTable } from '@/lib/domain';

/**
 * Rate to show for a transaction: 1 unit of `from` = `rate` units of `to`, with at most
 * four decimals and Spanish decimal comma ("0,92", "1.234,5").
 */
export function formatRate(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return '—';
  const abs = Math.abs(rate);
  const digits = abs >= 100 ? 2 : abs >= 1 ? 4 : 4;
  try {
    return new Intl.NumberFormat('es-ES', {
      minimumFractionDigits: 2,
      maximumFractionDigits: digits,
    }).format(rate);
  } catch {
    return String(rate);
  }
}

/** "1 USD = 0,92 EUR". */
export function rateSentence(rate: number, from: CurrencyCode, to: CurrencyCode): string {
  return `1 ${from} = ${formatRate(rate)} ${to}`;
}

/** Cents of `from` converted to cents of `to` with an explicit rate (rounded to the cent). */
export function convertCents(cents: Cents, rate: number, from: CurrencyCode, to: CurrencyCode): Cents {
  if (from === to) return cents;
  const value = (cents / 10 ** currencyInfo(from).digits) * rate * 10 ** currencyInfo(to).digits;
  return Math.round(value);
}

/** Rate from `from` to `to` in a table, or null when the table lacks either currency. */
export function rateOf(table: RatesTable | null, from: CurrencyCode, to: CurrencyCode): number | null {
  if (from === to) return 1;
  if (!table) return null;
  return rateBetween(table, from, to);
}
