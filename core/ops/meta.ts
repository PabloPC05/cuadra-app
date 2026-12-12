// Things that are not about one group: live exchange rates and conversions.

import { rateBetween } from '../../shared/domain.ts';
import type { Cuadra, OpResult } from '../cuadra.ts';
import { ToolError } from '../errors.ts';
import { parseAmount } from '../money.ts';
import { money } from '../texts.ts';

// ----------------------------------------------------------------- get_rates

export async function getRates(c: Cuadra, input: { base?: string }): Promise<OpResult> {
  const base = (input.base ?? 'EUR').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(base)) {
    throw new ToolError(`«${base}» no es un código de moneda válido (3 letras, por ejemplo EUR).`);
  }
  const table = await c.client.getRates(base);
  const rows = Object.entries(table.rates).sort(([left], [right]) => left.localeCompare(right));
  if (rows.length === 0) {
    return {
      text: `El servidor no tiene tipos de cambio para ${table.base}.`,
      data: { base: table.base, date: table.date, rates: {} },
    };
  }
  const lines = [`Tipos de cambio del ${table.date} (base ${table.base}):`];
  for (const [code, rate] of rows) lines.push(`· 1 ${table.base} = ${rate} ${code}`);
  return {
    text: lines.join('\n'),
    data: { base: table.base, date: table.date, rates: table.rates },
  };
}

// ------------------------------------------------------------------- convert

export async function convert(
  c: Cuadra,
  input: { amount?: string | number; from: string; to: string; date?: string },
): Promise<OpResult> {
  const from = input.from.trim().toUpperCase();
  const to = input.to.trim().toUpperCase();
  for (const code of [from, to]) {
    if (!/^[A-Z]{3}$/.test(code)) {
      throw new ToolError(`«${code}» no es un código de moneda válido (3 letras).`);
    }
  }
  const amount = parseAmount(input.amount ?? '1', from, 'el importe');
  if (from === to) {
    return {
      text: `${money(amount, from)} son los mismos ${to}.`,
      data: { from, to, amount, converted: amount, rate: 1, text: money(amount, to) },
    };
  }
  const table = await c.client.getRates(from, input.date);
  const rate = rateBetween(table, from, to);
  if (rate === null) {
    throw new ToolError(
      `El servidor no tiene el cambio de ${from} a ${to}. Prueba con otra moneda o consúltalo a mano.`,
    );
  }
  const converted = Math.round(amount * rate);
  return {
    text: `${money(amount, from)} = ${money(converted, to)} (1 ${from} = ${rate} ${to}, ${table.date}).`,
    data: { from, to, amount, converted, rate, date: table.date, text: money(converted, to) },
  };
}
