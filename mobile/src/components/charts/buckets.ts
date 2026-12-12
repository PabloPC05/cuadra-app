// Time buckets for the "Evolución" chart: groups the transactions of a period by day,
// week (Monday first), month, quarter or year, and sums expenses minus incomes in the
// group currency. Keys sort lexicographically because every format is fixed width.

import {
  toGroupCents,
  type Cents,
  type Group,
  type ISODate,
  type Transaction,
} from '@/lib/domain';

export type Granularity = 'day' | 'week' | 'month' | 'quarter' | 'year';

export interface GranularityInfo {
  key: Granularity;
  /** "Día", "Semana"... */
  label: string;
  /** Short label for the segmented control. */
  short: string;
}

export const GRANULARITIES: readonly GranularityInfo[] = [
  { key: 'day', label: 'Día', short: 'Día' },
  { key: 'week', label: 'Semana', short: 'Sem' },
  { key: 'month', label: 'Mes', short: 'Mes' },
  { key: 'quarter', label: 'Trimestre', short: 'Trim' },
  { key: 'year', label: 'Año', short: 'Año' },
];

const MONTHS_SHORT = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sept', 'oct', 'nov', 'dic'];
const MONTHS_LONG = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

const DAY_MS = 86_400_000;

/** More buckets than this are not worth drawing: only the ones with data are shown. */
const MAX_BUCKETS = 200;

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

interface DateParts {
  year: number;
  month: number;
  day: number;
}

function isoParts(value: ISODate): DateParts | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

function stampOf(parts: DateParts): number {
  return Date.UTC(parts.year, parts.month - 1, parts.day);
}

function isoOf(stamp: number): ISODate {
  const date = new Date(stamp);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function shiftISO(value: ISODate, days: number): ISODate {
  const parts = isoParts(value);
  if (!parts) return value;
  return isoOf(stampOf(parts) + days * DAY_MS);
}

/** Whole days between two calendar dates (negative when b is before a). */
export function daysBetween(from: ISODate, to: ISODate): number {
  const a = isoParts(from);
  const b = isoParts(to);
  if (!a || !b) return 0;
  return Math.round((stampOf(b) - stampOf(a)) / DAY_MS);
}

/** Bucket key of a transaction date: "2026-12-03", "2026-12", "2026-Q4", "2026"... */
export function bucketKey(date: ISODate, granularity: Granularity): string | null {
  const parts = isoParts(date);
  if (!parts) return null;
  switch (granularity) {
    case 'day':
      return date;
    case 'week': {
      // Monday first: getUTCDay() is 0 for Sunday.
      const weekday = new Date(stampOf(parts)).getUTCDay();
      return isoOf(stampOf(parts) - ((weekday + 6) % 7) * DAY_MS);
    }
    case 'month':
      return `${parts.year}-${pad(parts.month)}`;
    case 'quarter':
      return `${parts.year}-Q${Math.ceil(parts.month / 3)}`;
    default:
      return String(parts.year);
  }
}

function nextKey(key: string, granularity: Granularity): string {
  if (granularity === 'day' || granularity === 'week') {
    return shiftISO(key, granularity === 'day' ? 1 : 7);
  }
  if (granularity === 'month') {
    const [year, month] = key.split('-').map(Number);
    const date = new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1 + 1, 1));
    return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}`;
  }
  if (granularity === 'quarter') {
    const [year, quarter] = key.split('-Q').map(Number);
    const q = quarter ?? 1;
    return q >= 4 ? `${(year ?? 1970) + 1}-Q1` : `${year ?? 1970}-Q${q + 1}`;
  }
  return String(Number(key) + 1);
}

function keysBetween(from: ISODate, to: ISODate, granularity: Granularity): string[] {
  const start = bucketKey(from, granularity);
  const end = bucketKey(to, granularity);
  if (start === null || end === null) return [];
  const keys: string[] = [];
  let current = start;
  while (current <= end && keys.length <= MAX_BUCKETS) {
    keys.push(current);
    current = nextKey(current, granularity);
  }
  return keys;
}

function quarterLabel(key: string): string {
  return `T${key.slice(-1)}`;
}

/** "3 dic", "dic", "T1", "2026"; the year is added when the axis spans several years. */
function shortLabel(key: string, granularity: Granularity, withYear: boolean): string {
  const year = key.slice(0, 4);
  const suffix = withYear ? ` ${year.slice(2)}` : '';
  switch (granularity) {
    case 'day':
    case 'week': {
      const parts = isoParts(key);
      if (!parts) return key;
      return `${parts.day} ${MONTHS_SHORT[parts.month - 1] ?? ''}${suffix}`.trim();
    }
    case 'month': {
      const month = Number(key.slice(5, 7));
      return `${MONTHS_SHORT[month - 1] ?? key}${suffix}`;
    }
    case 'quarter':
      return `${quarterLabel(key)}${suffix}`;
    default:
      return key;
  }
}

/** Full label for the caption and for screen readers: "3 de diciembre de 2026". */
export function bucketLongLabel(key: string, granularity: Granularity): string {
  switch (granularity) {
    case 'day':
    case 'week': {
      const parts = isoParts(key);
      if (!parts) return key;
      const date = `${parts.day} de ${MONTHS_LONG[parts.month - 1] ?? ''} de ${parts.year}`;
      return granularity === 'week' ? `semana del ${date}` : date;
    }
    case 'month': {
      const year = Number(key.slice(0, 4));
      const month = Number(key.slice(5, 7));
      return `${MONTHS_LONG[month - 1] ?? key} de ${year}`;
    }
    case 'quarter': {
      const quarter = Number(key.slice(-1));
      return `${quarter}.º trimestre de ${key.slice(0, 4)}`;
    }
    default:
      return key;
  }
}

/** "día"/"días", "semana"/"semanas"..., for the accessibility summary. */
export function granularityLabel(granularity: Granularity, plural = false): string {
  switch (granularity) {
    case 'day': return plural ? 'días' : 'día';
    case 'week': return plural ? 'semanas' : 'semana';
    case 'month': return plural ? 'meses' : 'mes';
    case 'quarter': return plural ? 'trimestres' : 'trimestre';
    default: return plural ? 'años' : 'año';
  }
}

/**
 * Sensible starting granularity for a span of days: short periods by day, long ones by
 * month or year. The user can always override it with the segmented control.
 */
export function granularityForSpan(days: number): Granularity {
  if (days <= 45) return 'day';
  if (days <= 180) return 'week';
  if (days <= 730) return 'month';
  if (days <= 1825) return 'quarter';
  return 'year';
}

export interface TimeBucket {
  key: string;
  /** Short axis label. */
  label: string;
  /** Full label for the caption and the accessibility summary. */
  longLabel: string;
  /** Expenses minus incomes of the bucket, in group cents. */
  value: Cents;
}

/**
 * One bucket per period between `from` and `to` (falling back to the first and last
 * transaction dates), including the empty ones so the time axis stays honest. When that
 * would be too many bars, only the buckets with movements are returned.
 */
export function timeBuckets(opts: {
  group: Pick<Group, 'currency'>;
  txs: Transaction[];
  from?: ISODate | null;
  to?: ISODate | null;
  granularity: Granularity;
}): TimeBucket[] {
  const { group, txs, granularity } = opts;
  const sums = new Map<string, Cents>();
  let first: ISODate | null = null;
  let last: ISODate | null = null;

  for (const tx of txs) {
    if (tx.kind === 'transfer') continue;
    const key = bucketKey(tx.date, granularity);
    if (key === null) continue;
    const sign = tx.kind === 'income' ? -1 : 1;
    sums.set(key, (sums.get(key) ?? 0) + sign * toGroupCents(tx, group.currency));
    if (first === null || tx.date < first) first = tx.date;
    if (last === null || tx.date > last) last = tx.date;
  }

  const from = opts.from ?? first;
  const to = opts.to ?? last;
  const filled = from && to && from <= to ? keysBetween(from, to, granularity) : [];
  const keys = filled.length > 0 && filled.length <= MAX_BUCKETS ? filled : [...sums.keys()].sort();
  if (keys.length === 0) return [];

  const firstKey = keys[0];
  const lastKey = keys[keys.length - 1];
  const withYear = firstKey !== undefined && lastKey !== undefined && firstKey.slice(0, 4) !== lastKey.slice(0, 4);

  return keys.map((key) => ({
    key,
    label: shortLabel(key, granularity, withYear),
    longLabel: bucketLongLabel(key, granularity),
    value: sums.get(key) ?? 0,
  }));
}

/** Sum of a series, in group cents (expenses minus incomes). */
export function seriesTotal(buckets: TimeBucket[]): Cents {
  return buckets.reduce((sum, bucket) => sum + bucket.value, 0);
}
