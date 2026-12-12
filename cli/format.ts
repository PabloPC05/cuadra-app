// Output of the CLI: sober Spanish lines, one item per line with " · " between fields,
// a total at the end when it makes sense, and colours only when stdout is a terminal.

import { formatMoney } from '../shared/domain.ts';
import type { Cents, CurrencyCode } from '../shared/types.ts';

const COLOURS = {
  dim: '\u001b[2m',
  bold: '\u001b[1m',
  red: '\u001b[31m',
  green: '\u001b[32m',
  yellow: '\u001b[33m',
  reset: '\u001b[0m',
} as const;

export type Colour = keyof typeof COLOURS;

/** Formats of the whole process: colours and the streams the lines go to. */
export interface OutputOptions {
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  colour?: boolean;
}

export class Output {
  private readonly write: (text: string) => void;
  private readonly writeErr: (text: string) => void;
  readonly colour: boolean;

  constructor(options: OutputOptions = {}) {
    this.write = options.stdout ?? ((text) => process.stdout.write(text));
    this.writeErr = options.stderr ?? ((text) => process.stderr.write(text));
    this.colour = options.colour ?? (process.stdout.isTTY === true && process.env.NO_COLOR === undefined);
  }

  /** Paints when stdout is a terminal; plain text otherwise (a pipe, a file, a test). */
  paint(text: string, colour: Colour): string {
    return this.colour ? `${COLOURS[colour]}${text}${COLOURS.reset}` : text;
  }

  /** One line. */
  line(text = ''): void {
    this.write(`${text}\n`);
  }

  /** Several lines, no trailing surprises. */
  lines(values: readonly string[]): void {
    for (const value of values) this.line(value);
  }

  /** JSON for jq, two spaces, exactly what the operation returned. */
  json(data: unknown): void {
    this.line(JSON.stringify(data ?? null, null, 2));
  }

  /** A warning on stderr: the machine-readable stdout stays clean. */
  warn(text: string): void {
    this.writeErr(`${text}\n`);
  }

  /** An error on stderr. */
  error(text: string): void {
    this.writeErr(`${text}\n`);
  }
}

/** "12,50 €", the same formatting as the app. */
export function money(cents: Cents, currency: CurrencyCode): string {
  return formatMoney(cents, currency);
}

/** "+12,50 €" / "-12,50 €". */
export function signedMoney(cents: Cents, currency: CurrencyCode): string {
  return formatMoney(cents, currency, { signed: true });
}

/** "3 grupos", "1 movimiento": the closing line. */
export function countLine(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/** Fields of one item: "12,50 € · Cena · Ana". */
export function join(parts: readonly (string | null | undefined | false)[]): string {
  return parts.filter((part): part is string => typeof part === 'string' && part !== '').join(' · ');
}

/** A movement as the operations return it (structuredContent / --json). */
export interface TxPayload {
  id: string;
  kind: 'expense' | 'income' | 'transfer';
  title: string;
  date: string;
  amount: number;
  currency: string;
  categoryLabel?: string;
  note?: string;
  scheduled?: boolean;
  payers: { name: string; amount: number }[];
  split: { parts: { name: string; amount: number }[] };
}

/** "2026-12-06 · Gasto · Cena · 45,20 € · Comida · pagó Ana · id AbC". */
export function movementLine(tx: TxPayload): string {
  const kind = tx.kind === 'transfer' ? 'Pago' : tx.kind === 'income' ? 'Ingreso' : 'Gasto';
  const amount = money(tx.amount, tx.currency);
  if (tx.kind === 'transfer') {
    const from = tx.payers[0]?.name ?? '?';
    const to = tx.split.parts[0]?.name ?? '?';
    return join([tx.date, kind, `${from} → ${to}`, amount, `id ${tx.id}`]);
  }
  const payers = tx.payers.map((payer) => payer.name).join(', ');
  return join([
    tx.date,
    kind,
    tx.title,
    amount,
    tx.categoryLabel,
    payers === '' ? null : `pagó ${payers}`,
    tx.note === undefined || tx.note.trim() === '' ? null : `«${tx.note.trim()}»`,
    tx.scheduled === true ? 'programado' : null,
    `id ${tx.id}`,
  ]);
}

/** Cuts a text at `max` characters with an ellipsis (data from the server). */
export function clip(text: string, max: number): string {
  const single = text.replace(/\s+/g, ' ').trim();
  return single.length <= max ? single : `${single.slice(0, max - 1).trimEnd()}…`;
}
