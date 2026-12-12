// Small helpers shared by the transaction editor. Text <-> money conversion lives
// here so every editable field shows plain decimal text with a comma, while the
// stored value always goes through shared/domain (integer cents, never floats).

import { evaluateExpression, looksLikeExpression } from './calc';
import { currencyInfo, parseMoney, type Cents, type CurrencyCode } from '@/lib/domain';

/** Cents -> editable text with the currency digits and a comma: 1234 EUR -> "12,34". */
export function toAmountText(cents: Cents, currency: CurrencyCode): string {
  const digits = currencyInfo(currency).digits;
  const absolute = Math.abs(Math.round(cents));
  const base = 10 ** digits;
  const whole = Math.floor(absolute / base);
  const fraction = absolute % base;
  const fractionText = digits > 0 ? `,${String(fraction).padStart(digits, '0')}` : '';
  return `${cents < 0 ? '-' : ''}${whole}${fractionText}`;
}

/** Plain number -> editable text with a comma ("2.5" -> "2,5"). */
export function decimalText(value: number): string {
  return String(Math.round(value * 1e6) / 1e6).replace('.', ',');
}

/** Parse a free number written with comma or dot decimals ("12,5" -> 12.5). */
export function parseDecimal(text: string): number | null {
  const clean = text.trim().replace(/\s/g, '').replace(',', '.');
  if (clean === '' || clean === '.' || !/^\d*(\.\d*)?$/.test(clean)) return null;
  const value = Number(clean);
  return Number.isFinite(value) ? value : null;
}

/** "1 persona" / "3 personas". */
export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * Cents of what is typed in an amount field: a plain amount ("12,50") or a simple
 * expression ("12+3,5", "45/3"). The expression is evaluated to units and then rounded
 * through parseMoney, so money is always integer cents.
 */
export function amountCents(text: string, currency: CurrencyCode): Cents | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  if (!looksLikeExpression(trimmed)) return parseMoney(trimmed, currency);
  const value = evaluateExpression(trimmed);
  if (value === null) return null;
  const { digits } = currencyInfo(currency);
  return parseMoney(value.toFixed(Math.min(6, Math.max(0, digits))), currency);
}

/** "= 15,50" while the text is an expression that counts; null for plain amounts. */
export function expressionHint(text: string, currency: CurrencyCode): string | null {
  if (!looksLikeExpression(text)) return null;
  const cents = amountCents(text, currency);
  if (cents === null || cents <= 0) return null;
  return `= ${toAmountText(cents, currency)}`;
}

/** Rewrites an amount field as a plain amount with the currency digits, when it parses. */
export function plainText(text: string, currency: CurrencyCode): string {
  const cents = amountCents(text, currency);
  return cents === null ? text : toAmountText(cents, currency);
}
