// Purchase memory ("memoria de compras"): what the group usually pays for each product, who
// shares it and who pays in each shop. The numbers come from the API (computed on the fly
// from the itemised expenses); here they are asked for, rendered in Spanish and summarised.
//
// The per-author statistics (byAuthor in SuggestResult) are what makes an answer feel
// personal: "when Marta adds the chicken, it is usually for Marta and Irene". The form and
// this module prefer them when there is enough data (total >= 3) and fall back to the whole
// group otherwise, saying which one was used.

import type { ParticipationPattern, PriceMemory } from '../../shared/types.ts';
import type { Cuadra, OpResult } from '../cuadra.ts';
import { ToolError } from '../errors.ts';
import type { AmountInput } from '../money.ts';
import { parseAmount, parseNumberInput } from '../money.ts';
import { resolveMember } from '../resolve.ts';
import { joinNames, memberNames, money, nameOf, shortDate } from '../texts.ts';

/** Samples of one author below this are not enough to prefer their habits. */
export const AUTHOR_ENOUGH = 3;

// ----------------------------------------------------------- memory_prices

export interface MemoryPricesInput {
  group: string;
  /** Text to look for in the products. */
  q?: string;
  /** Shop name or NIF. */
  merchant?: string;
  limit?: number;
}

export async function memoryPrices(c: Cuadra, input: MemoryPricesInput): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const q = (input.q ?? '').trim();
  const merchant = (input.merchant ?? '').trim();
  const limit = input.limit === undefined ? 20 : Math.max(0, Math.trunc(input.limit));
  const prices = await c.client.memoryPrices(group.id, {
    ...(q === '' ? {} : { q }),
    ...(merchant === '' ? {} : { merchant }),
    ...(limit > 0 ? { limit } : {}),
  });

  const filters: string[] = [];
  if (q !== '') filters.push(`de «${q}»`);
  if (merchant !== '') filters.push(`comercio ${merchant}`);
  const scope = filters.length === 0 ? '' : ` (${filters.join(', ')})`;
  if (prices.length === 0) {
    return {
      text:
        `No hay compras recordadas en «${group.name}»${scope}. ` +
        'La memoria se llena con gastos por artículos: sin líneas no hay precios que recordar.',
      data: { count: 0, prices: [], merchant },
    };
  }

  return {
    text: [
      `Precios recordados en «${group.name}»${scope} (${prices.length}):`,
      ...prices.map((price) => `· ${priceLine(price)}`),
    ].join('\n'),
    data: { count: prices.length, prices, merchant },
  };
}

// --------------------------------------------------------- memory_patterns

export interface MemoryPatternsInput {
  group: string;
  item: string;
  qty?: number;
  /** Only the expenses added by this member (name or id). */
  author?: string;
}

export async function memoryPatterns(c: Cuadra, input: MemoryPatternsInput): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const item = input.item.trim();
  if (item === '') throw new ToolError('Falta el producto: «cuadra memoria patrones piso pollo».');
  const names = memberNames(group);
  const qty =
    input.qty === undefined ? undefined : parseNumberInput(input.qty, 'la cantidad del producto');
  if (qty !== undefined && qty <= 0) {
    throw new ToolError('La cantidad tiene que ser mayor que 0.');
  }
  const author =
    input.author === undefined || input.author.trim() === ''
      ? undefined
      : resolveMember(group, input.author).id;

  const patterns = await c.client.memoryPatterns(group.id, {
    item,
    ...(qty === undefined ? {} : { qty }),
    ...(author === undefined ? {} : { author }),
  });

  const filters: string[] = [];
  if (qty !== undefined) filters.push(`dentro del ±25 % de ${qty}`);
  if (author !== undefined) filters.push(`solo lo que añadió ${nameOf(names, author)}`);
  const scope = filters.length === 0 ? '' : ` (${filters.join(', ')})`;
  if (patterns.length === 0) {
    return {
      text:
        `Todavía no hay memoria de «${item}» en «${group.name}»${scope}: ` +
        'hace falta algún gasto por artículos con ese producto.',
      data: { item, qty: qty ?? null, author: author ?? null, patterns: [] },
    };
  }

  return {
    text: [
      `Quién suele compartir «${item}» en «${group.name}»${scope}:`,
      ...patterns.map((pattern) => `· ${patternLine(pattern, names)}`),
    ].join('\n'),
    data: {
      item,
      qty: qty ?? null,
      author: author ?? null,
      patterns: patterns.map((pattern) => patternPayload(pattern, names)),
    },
  };
}

// ----------------------------------------------------------- memory_suggest

export interface SuggestItemInput {
  title: string;
  amount?: AmountInput;
  qty?: number;
  unit?: string;
}

export interface MemorySuggestInput {
  group: string;
  merchant?: string;
  /** Who is adding it (a member id or name); the conversation owner by default. */
  authorId?: string;
  items: SuggestItemInput[];
}

export async function memorySuggest(c: Cuadra, input: MemorySuggestInput): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const names = memberNames(group);
  const merchant = (input.merchant ?? '').trim();
  if (input.items.length === 0) {
    throw new ToolError('Hace falta al menos un producto: «--items "pollo 2kg,cerveza x6"».');
  }
  const author =
    input.authorId === undefined || input.authorId.trim() === ''
      ? undefined
      : resolveMember(group, input.authorId).id;

  const items = input.items.map((item) => {
    const title = item.title.trim();
    if (title === '') throw new ToolError('Cada producto necesita un título.');
    const qty = item.qty === undefined ? undefined : parseNumberInput(item.qty, 'la cantidad');
    if (qty !== undefined && qty <= 0) throw new ToolError('La cantidad tiene que ser mayor que 0.');
    return {
      title,
      ...(item.amount === undefined ? {} : { amount: parseAmount(item.amount, group.currency, `el importe de «${title}»`) }),
      ...(qty === undefined ? {} : { qty }),
      ...(item.unit === undefined || item.unit.trim() === '' ? {} : { unit: item.unit.trim() }),
    };
  });

  const result = await c.client.memorySuggest(group.id, {
    ...(merchant === '' ? {} : { merchant }),
    ...(author === undefined ? {} : { authorId: author }),
    items,
  });

  const authorTotal = result.byAuthor?.members[0]?.total ?? 0;
  const authorEnough = result.byAuthor !== null && authorTotal >= AUTHOR_ENOUGH;
  const lines = [
    `Memoria de compras de «${group.name}»${merchant === '' ? '' : ` · ${merchant}`}`,
  ];
  if (author === undefined) {
    lines.push('Sin autor: estadísticas de todo el grupo.');
  } else if (result.byAuthor === null) {
    lines.push(`Estadísticas de ${nameOf(names, author)}: el servidor no las ha devuelto, uso las del grupo.`);
  } else if (authorEnough) {
    lines.push(
      `Estadísticas de ${nameOf(names, author)}: ${authorTotal} ${authorTotal === 1 ? 'compra' : 'compras'} ` +
        '(suficientes, se prefieren a las del grupo).',
    );
  } else {
    lines.push(
      `Estadísticas de ${nameOf(names, author)}: ${authorTotal} ${authorTotal === 1 ? 'compra' : 'compras'} ` +
        `(pocas: con ${AUTHOR_ENOUGH} o más se prefieren; de momento manda el grupo).`,
    );
  }

  const payers = authorEnough && result.byAuthor !== null ? result.byAuthor.payers : result.payers;
  const members = authorEnough && result.byAuthor !== null ? result.byAuthor.members : result.members;
  const itemPatterns =
    authorEnough && result.byAuthor !== null
      ? result.byAuthor.items
      : result.items.map((item) => item.patterns);

  if (merchant !== '') {
    lines.push(
      payers.length === 0
        ? 'Quién paga en este comercio: sin datos todavía.'
        : `Quién paga en ${merchant}: ${payers
            .slice(0, 3)
            .map((payer) => `${nameOf(names, payer.memberId)} ${percent(payer.probability)}`)
            .join(', ')}`,
    );
    if (members.length > 0) {
      lines.push(`Con quién suele ir: ${patternLine(members[0] as ParticipationPattern, names)}`);
    }
  }

  for (const [index, item] of result.items.entries()) {
    const patterns = itemPatterns[index] ?? item.patterns;
    lines.push('', `· «${item.title}»`);
    if (item.price === null) {
      lines.push('  sin precio recordado todavía');
    } else {
      lines.push(`  precio: ${priceLine(item.price)}`);
    }
    if (patterns.length === 0) {
      lines.push('  quién lo comparte: sin datos');
    } else {
      lines.push(`  quién lo comparte: ${patternLine(patterns[0] as ParticipationPattern, names)}`);
    }
  }

  return {
    text: lines.join('\n'),
    data: {
      merchant,
      authorId: author ?? null,
      authorName: author === undefined ? null : nameOf(names, author),
      authorTotal,
      authorEnough,
      used: authorEnough ? 'autor' : 'grupo',
      suggest: result,
    },
  };
}

// ------------------------------------------------------------------ helpers

/** "Pechuga de pollo 2 kg · media 7,50 €/kg · última 14,90 € · 3 veces · 6 dic · Mercadona". */
export function priceLine(price: PriceMemory): string {
  const parts: string[] = [`«${price.title}»`];
  if (price.unitPrice !== null && price.unit !== null) {
    parts.push(`media ${money(price.unitPrice, price.currency)}/${price.unit}`);
  } else {
    parts.push(`media ${money(price.avgAmount, price.currency)}`);
  }
  parts.push(`última ${money(price.lastAmount, price.currency)} ${shortDate(price.lastDate)}`);
  if (price.qty !== null && price.unit !== null) parts.push(`${formatQty(price.qty)} ${price.unit}`);
  parts.push(price.count === 1 ? '1 vez' : `${price.count} veces`);
  if (price.merchant !== '') parts.push(price.merchant);
  return parts.join(' · ');
}

/** "Irene y Dani · 4 de 5 veces (80 %)". */
export function patternLine(pattern: ParticipationPattern, names: Map<string, string>): string {
  const who = joinNames(pattern.memberIds.map((memberId) => nameOf(names, memberId)));
  return `${who} · ${pattern.count} de ${pattern.total} ${pattern.total === 1 ? 'vez' : 'veces'} ` +
    `(${percent(pattern.probability)})`;
}

function patternPayload(
  pattern: ParticipationPattern,
  names: Map<string, string>,
): Record<string, unknown> {
  return {
    memberIds: pattern.memberIds,
    memberNames: pattern.memberIds.map((memberId) => nameOf(names, memberId)),
    count: pattern.count,
    total: pattern.total,
    probability: pattern.probability,
    text: patternLine(pattern, names),
  };
}

function percent(value: number): string {
  return `${Math.round(value * 100)} %`;
}

function formatQty(qty: number): string {
  return Number.isInteger(qty) ? String(qty) : String(qty).replace('.', ',');
}
