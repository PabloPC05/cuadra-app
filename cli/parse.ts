// Turning what a person types into what core/ expects: amounts, dates, repetitions,
// payer lists and "A=1,B=2" pairs. Everything fails with a UsageError (exit code 2).

import { parseMoney } from '../shared/domain.ts';
import type { Cents, CurrencyCode, ISODate } from '../shared/types.ts';
import type { PayerInput, RepeatInput } from '../core/cuadra.ts';
import type { AmountInput } from '../core/money.ts';
import { UsageError } from '../core/errors.ts';
import { normalize } from '../core/resolve.ts';
import { todayISO } from '../shared/domain.ts';

// ------------------------------------------------------------------- amounts

/**
 * Minor units of a written amount: "12,50", "12.50", "12+3,5" (the app's calculator),
 * "1.234,56". The sign is not accepted here (use parseSigned for balances).
 */
export function parseAmountArg(text: string, currency: CurrencyCode, what: string): Cents {
  const pieces = text.split('+').map((piece) => piece.trim());
  if (pieces.length > 1) {
    let total = 0;
    for (const piece of pieces) total += parseAmountArg(piece, currency, what);
    if (total === 0) throw new UsageError(`El importe ${what} tiene que ser mayor que 0.`);
    return total;
  }
  const cents = parseMoney(text, currency);
  if (cents === null) {
    throw new UsageError(
      `No entiendo el importe ${what}: «${text}». Escríbelo como 12,50 (también vale 12.50 o 12+3,5).`,
    );
  }
  if (cents === 0) throw new UsageError(`El importe ${what} tiene que ser mayor que 0.`);
  return cents;
}

/** Minor units of a signed amount: "-12,5", "12,5" or "(12,5)". */
export function parseSignedAmountArg(text: string, currency: CurrencyCode, what: string): Cents {
  let body = text.trim();
  let sign = 1;
  if (body.startsWith('(') && body.endsWith(')')) {
    sign = -1;
    body = body.slice(1, -1).trim();
  }
  if (body.startsWith('-')) {
    sign = -1;
    body = body.slice(1).trim();
  } else if (body.startsWith('+')) {
    body = body.slice(1).trim();
  }
  const cents = parseMoney(body, currency);
  if (cents === null) {
    throw new UsageError(
      `No entiendo el importe ${what}: «${text}». Escríbelo como 12,50 o -12,50, sin símbolo de moneda.`,
    );
  }
  return sign * cents;
}

/** Cents back as "12.50" (or "1250" for zero-decimal currencies), the form core reads. */
export function amountInput(cents: Cents, currency: CurrencyCode): string {
  const digits = currencyDigits(currency);
  if (digits === 0) return String(cents);
  const unit = 10 ** digits;
  const absolute = Math.abs(cents);
  const fraction = String(absolute % unit).padStart(digits, '0');
  return `${cents < 0 ? '-' : ''}${Math.trunc(absolute / unit)}.${fraction}`;
}

/** Minor-unit digits of a currency (JPY 0, EUR 2), without importing the whole table. */
function currencyDigits(currency: CurrencyCode): number {
  return currency === 'JPY' || currency === 'CLP' ? 0 : 2;
}

// -------------------------------------------------------------------- dates

const MONTHS: Record<string, number> = {
  ene: 1,
  enero: 1,
  feb: 2,
  febrero: 2,
  mar: 3,
  marzo: 3,
  abr: 4,
  abril: 4,
  may: 5,
  mayo: 5,
  jun: 6,
  junio: 6,
  jul: 7,
  julio: 7,
  ago: 8,
  agosto: 8,
  sep: 9,
  septiembre: 9,
  oct: 10,
  octubre: 10,
  nov: 11,
  noviembre: 11,
  dic: 12,
  diciembre: 12,
};

function isoOf(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function validIso(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const [year, month, day] = text.split('-').map(Number);
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day
  );
}

/**
 * A date as "YYYY-MM-DD". Accepts "hoy", "ayer", "YYYY-MM-DD", "DD/MM/AAAA", "D/M/AA"
 * and "5 de enero" (the current year, or the next one when that day already passed).
 */
export function parseDateArg(text: string, today: string = todayISO()): ISODate {
  const value = text.trim();
  const lower = normalize(value);
  if (lower === '' || lower === 'hoy') return today;
  if (lower === 'ayer') return shiftDays(today, -1);
  if (lower === 'manana') return shiftDays(today, 1);
  if (validIso(value)) return value;

  const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(value);
  if (slash !== null) {
    const day = Number(slash[1]);
    const month = Number(slash[2]);
    const rawYear = Number(slash[3]);
    const year = rawYear < 100 ? 2000 + rawYear : rawYear;
    const iso = isoOf(year, month, day);
    if (!validIso(iso)) {
      throw new UsageError(`La fecha «${value}» no existe. Escríbela como 25/12/2026.`);
    }
    return iso;
  }

  const words = /^(\d{1,2})\s+de\s+([a-z]+)$/.exec(lower);
  if (words !== null) {
    const month = MONTHS[words[2]];
    if (month !== undefined) {
      const day = Number(words[1]);
      const year = Number(today.slice(0, 4));
      let iso = isoOf(year, month, day);
      if (!validIso(iso)) {
        throw new UsageError(`La fecha «${value}» no existe.`);
      }
      if (iso < today) iso = isoOf(year + 1, month, day);
      return iso;
    }
  }

  throw new UsageError(
    `No entiendo la fecha «${value}»: usa 2026-12-31, 31/12/2026, «hoy» o «ayer».`,
  );
}

function shiftDays(iso: string, days: number): string {
  const [year, month, day] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return isoOf(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

// ---------------------------------------------------------------- repetitions

const UNITS: Record<string, string> = {
  dia: 'day',
  dias: 'day',
  day: 'day',
  days: 'day',
  semana: 'week',
  semanas: 'week',
  week: 'week',
  weeks: 'week',
  mes: 'month',
  meses: 'month',
  month: 'month',
  months: 'month',
  ano: 'year',
  anos: 'year',
  year: 'year',
  years: 'year',
};

/**
 * "mes", "semana:2", "año:1:hasta 2026-12-31": the repetition of `--repetir`.
 * The unit is required; the interval and the end date are optional, separated by ":".
 */
export function parseRepeatArg(text: string): RepeatInput {
  const [unitRaw, intervalRaw, untilRaw] = text.split(':');
  const unit = UNITS[normalize(unitRaw ?? '')];
  if (unit === undefined) {
    throw new UsageError(
      `No entiendo «${text}»: repite cada día, semana, mes o año (por ejemplo --repetir mes:2).`,
    );
  }
  const repeat: RepeatInput = { every: unit };
  if (intervalRaw !== undefined && intervalRaw.trim() !== '') {
    const interval = Number(intervalRaw.trim());
    if (!Number.isInteger(interval) || interval < 1 || interval > 365) {
      throw new UsageError('El intervalo de la repetición tiene que ser un entero entre 1 y 365.');
    }
    repeat.interval = interval;
  }
  if (untilRaw !== undefined && untilRaw.trim() !== '') {
    repeat.until = parseDateArg(untilRaw.replace(/^hasta\s+/i, ''));
  }
  return repeat;
}

// -------------------------------------------------------------------- pieces

/** "A,B" or ["A", "B"] -> ["A", "B"]. */
export function splitNames(values: string[]): string[] {
  const names: string[] = [];
  for (const value of values) {
    for (const piece of value.split(',')) {
      const name = piece.trim();
      if (name !== '') names.push(name);
    }
  }
  return names;
}

/**
 * Splits on the commas that start a new "NOMBRE=" pair, so a decimal comma survives:
 * "Ana=10,Luis=5,5" -> ["Ana=10", "Luis=5,5"]. Without any "=", plain commas split.
 */
export function splitPairText(value: string): string[] {
  if (!value.includes('=')) return value.split(',');
  return value.split(/,(?=[^,]*=)/);
}

/** `--valores A=1,B=2` -> {A: "1", B: "2"}. */
export function parsePairs(values: string[], flag: string): Record<string, string> {
  const pairs: Record<string, string> = {};
  for (const value of values) {
    for (const piece of splitPairText(value)) {
      const text = piece.trim();
      if (text === '') continue;
      const equals = text.indexOf('=');
      if (equals <= 0) {
        throw new UsageError(`--${flag} quiere pares NOMBRE=VALOR (he leído «${text}»).`);
      }
      pairs[text.slice(0, equals).trim()] = text.slice(equals + 1).trim();
    }
  }
  return pairs;
}

/** "P" or "P=12,5,Q=7" -> who paid what; one bare name means "paid all of it". */
export function parsePayers(values: string[], currency: CurrencyCode): string | PayerInput[] {
  const entries: string[] = [];
  for (const value of values) {
    for (const piece of splitPairText(value)) {
      const text = piece.trim();
      if (text !== '') entries.push(text);
    }
  }
  if (entries.length === 0) {
    throw new UsageError('Falta quién puso el dinero: --pago PERSONA (o --pago A=12,5,B=7).');
  }
  const withAmount = entries.filter((entry) => entry.includes('='));
  if (withAmount.length === 0) {
    if (entries.length > 1) {
      throw new UsageError(
        'Con varios pagadores di cuánto puso cada uno: --pago Ana=12,5,Luis=7.',
      );
    }
    return entries[0];
  }
  if (withAmount.length !== entries.length) {
    throw new UsageError(
      'Mezclas pagadores con y sin importe: o --pago Ana, o --pago Ana=12,5,Luis=7.',
    );
  }
  const payers: PayerInput[] = [];
  for (const entry of entries) {
    const equals = entry.indexOf('=');
    const member = entry.slice(0, equals).trim();
    const raw = entry.slice(equals + 1).trim();
    if (member === '' || raw === '') {
      throw new UsageError(`No entiendo el pagador «${entry}»: escríbelo como Ana=12,5.`);
    }
    payers.push({ member, amount: amountInput(parseAmountArg(raw, currency, `lo que puso ${member}`), currency) });
  }
  return payers;
}

/** `--reparto iguales|importes|partes|porcentaje` -> the mode core understands. */
export function parseSplitMode(text: string): 'equal' | 'exact' | 'shares' | 'percent' {
  const value = normalize(text);
  if (value === 'iguales' || value === 'igual' || value === 'equal') return 'equal';
  if (value === 'importes' || value === 'exacto' || value === 'exact' || value === 'exactos') return 'exact';
  if (value === 'partes' || value === 'shares') return 'shares';
  if (value === 'porcentaje' || value === 'porcentajes' || value === 'percent') return 'percent';
  throw new UsageError(
    `No entiendo el reparto «${text}»: usa iguales, importes, partes o porcentaje.`,
  );
}

/** `--tipo gasto|ingreso|pago` -> the kind the API stores. */
export function parseKind(text: string): 'expense' | 'income' | 'transfer' {
  const value = normalize(text);
  if (value === 'gasto' || value === 'gastos' || value === 'expense') return 'expense';
  if (value === 'ingreso' || value === 'ingresos' || value === 'income') return 'income';
  if (value === 'pago' || value === 'pagos' || value === 'transfer' || value === 'transferencia') {
    return 'transfer';
  }
  throw new UsageError(`No entiendo el tipo «${text}»: usa gasto, ingreso o pago.`);
}

/** `--estado pendiente|hechos|todos` -> the ticket status the API takes. */
export function parseTicketStatus(text: string): 'pending' | 'done' | 'discarded' | 'all' {
  const value = normalize(text);
  if (value === 'pendiente' || value === 'pendientes' || value === 'pending') return 'pending';
  if (value === 'hechos' || value === 'hecho' || value === 'done') return 'done';
  if (value === 'descartados' || value === 'descartado' || value === 'discarded') return 'discarded';
  if (value === 'todos' || value === 'all') return 'all';
  throw new UsageError(`No entiendo el estado «${text}»: usa pendiente, hechos o todos.`);
}

/** `si`/`no` (also `sí`), for switches such as --simplificar. */
export function parseYesNo(text: string, flag: string): boolean {
  const value = normalize(text);
  if (value === 'si' || value === 's' || value === 'yes' || value === 'true' || value === '1') return true;
  if (value === 'no' || value === 'n' || value === 'false' || value === '0') return false;
  throw new UsageError(`--${flag} acepta «si» o «no» (he leído «${text}»).`);
}

/** What core's AmountInput wants, from a cents value in the right currency. */
export function amountValue(cents: Cents, currency: CurrencyCode): AmountInput {
  return amountInput(cents, currency);
}
