// Money input handling for the MCP tools.
// Amounts arrive as decimal strings ("45,20", "45.20", "1.234,56") or numbers and
// are converted with parseMoney from shared/domain.ts: never floats for money.

import { parseMoney } from '../shared/domain.ts';
import type { Cents, CurrencyCode } from '../shared/types.ts';
import { CATEGORIES } from '../shared/types.ts';
import { ToolError } from './errors.ts';
import { normalize } from './resolve.ts';

/** What a model may send as a money amount. */
export type AmountInput = string | number;

/** Minor units of `currency`, or a ToolError explaining what was wrong. */
export function parseAmount(input: AmountInput, currency: CurrencyCode, field: string): Cents {
  const text = typeof input === 'number' ? String(input) : input;
  const cents = typeof text === 'string' ? parseMoney(text, currency) : null;
  if (cents === null) {
    throw new ToolError(
      `No entiendo el importe ${de(field)}: «${String(input)}». ` +
        'Escríbelo como 12,50 (o 12.50) sin signo ni símbolo de moneda.',
    );
  }
  if (cents === 0) {
    throw new ToolError(`El importe ${de(field)} tiene que ser mayor que 0.`);
  }
  return cents;
}

/**
 * Minor units of a signed amount ("-12,50", 12.5): imports and balance edits carry a
 * sign (positive = others owe them). Zero is allowed here.
 */
export function parseSignedAmount(input: AmountInput, currency: CurrencyCode, field: string): Cents {
  const text = typeof input === 'number' ? String(input) : input;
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
    throw new ToolError(
      `No entiendo el importe ${de(field)}: «${String(input)}». ` +
        'Escríbelo como 12,50 o -12,50, sin símbolo de moneda.',
    );
  }
  return sign * cents;
}

/** Plain number for weights and percentages ("2", "2,5", 2.5). */
export function parseNumberInput(input: AmountInput, field: string): number {
  const value =
    typeof input === 'number'
      ? input
      : Number(input.trim().replace(',', '.').replace(/[\s\u00a0\u202f]/g, ''));
  if (!Number.isFinite(value)) {
    throw new ToolError(`«${String(input)}» no es un número válido para ${field}.`);
  }
  return value;
}

/** Normalizes a category the model sent to a key of CATEGORIES, or 'other'. */
export function categoryKey(value: string | undefined, title: string): string {
  const wanted = normalize(value ?? '');
  if (wanted === '') return guessCategory(title);
  const byKey = CATEGORIES.find((category) => category.key === wanted);
  if (byKey) return byKey.key;
  const byLabel = CATEGORIES.find((category) => normalize(category.label) === wanted);
  if (byLabel) return byLabel.key;
  const byEmoji = CATEGORIES.find((category) => category.emoji === (value ?? '').trim());
  if (byEmoji) return byEmoji.key;
  return 'other';
}

export function categoryLabel(key: string): string {
  const category = CATEGORIES.find((candidate) => candidate.key === key);
  return category ? category.label : key;
}

export function categoryEmoji(key: string): string {
  const category = CATEGORIES.find((candidate) => candidate.key === key);
  return category ? category.emoji : CATEGORIES[CATEGORIES.length - 1].emoji;
}

// Words that usually reveal the category, in priority order (first hit wins).
// Spanish, singular form: plural and gender variants are matched by prefix.
const CATEGORY_WORDS: { key: string; words: string[] }[] = [
  { key: 'fuel', words: ['gasolina', 'gasolinera', 'gasoil', 'diesel', 'carburante', 'repostar', 'repostaje'] },
  { key: 'accommodation', words: ['hotel', 'hostal', 'alojamiento', 'apartamento', 'airbnb', 'camping', 'habitacion', 'pension'] },
  { key: 'transport', words: ['taxi', 'uber', 'cabify', 'metro', 'autobus', 'bus', 'tren', 'ave', 'vuelo', 'avion', 'billete', 'parking', 'aparcamiento', 'peaje'] },
  { key: 'tickets', words: ['entrada', 'museo', 'concierto', 'cine', 'teatro', 'excursion', 'tour', 'visita'] },
  { key: 'groceries', words: ['supermercado', 'mercadona', 'carrefour', 'lidl', 'aldi', 'eroski', 'alcampo', 'compra', 'mercado', 'fruteria', 'panaderia'] },
  { key: 'drinks', words: ['cerveza', 'birra', 'cana', 'copa', 'vino', 'gin', 'chupito'] },
  { key: 'food', words: ['cena', 'comida', 'comer', 'almuerzo', 'desayuno', 'restaurante', 'pizza', 'hamburguesa', 'tapa', 'menu', 'cafe', 'bocadillo', 'paella'] },
  { key: 'utilities', words: ['luz', 'agua', 'gas', 'internet', 'wifi', 'factura', 'electricidad', 'alquiler', 'comunidad'] },
  { key: 'home', words: ['mueble', 'ikea', 'limpieza', 'detergente', 'cocina', 'sofa', 'colchon'] },
  { key: 'health', words: ['farmacia', 'medico', 'medicina', 'dentista', 'urgencias', 'salud'] },
  { key: 'gifts', words: ['regalo', 'cumpleanos', 'boda', 'despedida'] },
  { key: 'sport', words: ['gimnasio', 'deporte', 'padel', 'futbol', 'esqui', 'bici', 'yoga', 'crossfit'] },
  { key: 'shopping', words: ['ropa', 'zapatilla', 'souvenir', 'recuerdo', 'tienda', 'amazon'] },
];

/** Cheap guess from the title; 'other' when nothing matches. */
export function guessCategory(title: string): string {
  const tokens = normalize(title)
    .split(/[^a-z0-9]+/)
    .filter((token) => token !== '');
  if (tokens.length === 0) return 'other';
  for (const entry of CATEGORY_WORDS) {
    for (const token of tokens) {
      const words = entry.words.filter((word) => word.length > 0);
      // Short words ("ave", "bus", "gas") only match whole words; longer ones also match
      // plurals and feminine forms ("cervezas", "cena" -> "cenas", "entrada" -> "entradas").
      const hit = words.some((word) =>
        token === word ||
        token === `${word}s` ||
        token === `${word}es` ||
        (word.length >= 6 && token.startsWith(word)),
      );
      if (hit) return entry.key;
    }
  }
  return 'other';
}

/** Spanish contraction: "de el total" -> "del total". */
function de(field: string): string {
  return field.startsWith('el ') ? `del ${field.slice(3)}` : `de ${field}`;
}
