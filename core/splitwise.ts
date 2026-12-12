// Reading a Splitwise group export (CSV) so an agent can move a group into Cuadra.
//
// The file Splitwise exports looks like this:
//
//   Date,Description,Category,Cost,Currency,Ana,Luis,Marta
//   2026-01-10,Cena,Food,45.20,EUR,15.07,15.07,15.06
//   ...
//   Total balance,,,,,30.13,-15.07,-15.06
//
// Member columns hold each person's share per row; the last "Total balance" row holds
// the final net balance (positive = the rest owe them). When the file has no total row
// the columns are summed. Amounts are converted to integer minor units (cents) of the
// file currency with parseMoney: never floats for money.

import { parseMoney } from '../shared/domain.ts';
import { ToolError } from './errors.ts';
import { normalize } from './resolve.ts';

export interface SplitwiseBalances {
  /** Member names, in the order of the member columns. */
  members: string[];
  /** Currency of the file (3 upper-case letters), or null when no row had one. */
  currency: string | null;
  /** Net balance per member, in cents: positive = the others owe them. */
  balances: Record<string, number>;
  /** Data rows read (without the header and the total row). */
  rows: number;
  /** true when the balances came from the "Total balance" row instead of summing. */
  fromTotalRow: boolean;
}

/** RFC 4180 CSV: quoted cells, doubled quotes, CRLF or LF, optional UTF-8 BOM. */
export function parseCsv(text: string): string[][] {
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (quoted) {
      if (char === '"') {
        if (input[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
      continue;
    }
    if (char === ',') {
      row.push(cell);
      cell = '';
      continue;
    }
    if (char === '\r') continue;
    if (char === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      continue;
    }
    cell += char;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((candidate) => candidate.some((value) => value.trim() !== ''));
}

/** Cents of a decimal amount that may carry a sign: "-12.34", "(12.34)", "+3". */
export function parseSignedCents(text: string, currency: string): number | null {
  const raw = text.trim();
  if (raw === '') return null;
  let sign = 1;
  let body = raw;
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
  return cents === null ? null : sign * cents;
}

const TOTAL_WORDS = new Set(['total balance', 'total balances', 'saldo total', 'total']);

function isTotalRow(row: string[]): boolean {
  return row.slice(0, 3).some((value) => TOTAL_WORDS.has(normalize(value)));
}

function isDateCell(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}

/**
 * Parses a Splitwise group export. Throws ToolError when the file is not one
 * (missing member columns, no recognisable amounts).
 */
export function parseSplitwiseCsv(text: string): SplitwiseBalances {
  const rows = parseCsv(text);
  if (rows.length === 0) throw new ToolError('El CSV está vacío.');

  // Header: the first row whose first two cells are not data ("Date,Description,...").
  const header = rows[0];
  const headerStart = normalize(header[0] ?? '');
  const looksLikeHeader = headerStart === 'date' || !isDateCell(header[0] ?? '');
  if (!looksLikeHeader) {
    throw new ToolError(
      'El CSV no parece un export de Splitwise: falta la cabecera ' +
        '«Date,Description,Category,Cost,Currency,<personas…>».',
    );
  }
  const members = header
    .slice(5)
    .map((name) => name.trim())
    .filter((name) => name !== '');
  if (members.length === 0) {
    throw new ToolError(
      'El CSV no tiene columnas de personas después de «Currency»: no hay saldos que importar.',
    );
  }

  const data = rows.slice(1);
  let currency: string | null = null;
  for (const row of data) {
    const code = (row[4] ?? '').trim().toUpperCase();
    if (/^[A-Z]{3}$/.test(code)) {
      currency = code;
      break;
    }
  }

  const totalRow = [...data].reverse().find(isTotalRow) ?? null;
  const balances: Record<string, number> = {};
  for (const name of members) balances[name] = 0;

  const money = (cell: string | undefined, rowCurrency: string | null): number | null =>
    parseSignedCents(cell ?? '', rowCurrency ?? currency ?? 'EUR');

  let rowsRead = 0;
  for (const row of data) {
    if (isTotalRow(row)) continue;
    if (!isDateCell(row[0] ?? '')) continue;
    rowsRead += 1;
  }

  if (totalRow !== null) {
    const rowCurrency = (totalRow[4] ?? '').trim().toUpperCase();
    const code = /^[A-Z]{3}$/.test(rowCurrency) ? rowCurrency : currency;
    members.forEach((name, index) => {
      const cents = money(totalRow[index + 5], code);
      if (cents !== null) balances[name] = cents;
    });
  } else {
    for (const row of data) {
      if (isTotalRow(row) || !isDateCell(row[0] ?? '')) continue;
      const rowCurrency = (row[4] ?? '').trim().toUpperCase();
      const code = /^[A-Z]{3}$/.test(rowCurrency) ? rowCurrency : currency;
      members.forEach((name, index) => {
        const cents = money(row[index + 5], code);
        if (cents !== null) balances[name] += cents;
      });
    }
  }

  if (members.every((name) => balances[name] === 0)) {
    throw new ToolError(
      `El CSV no tiene saldos: todas las columnas de ${members.join(', ')} suman cero.`,
    );
  }

  return { members, currency, balances, rows: rowsRead, fromTotalRow: totalRow !== null };
}
