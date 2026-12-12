// Tiny arithmetic parser behind the "calculator" amount fields ("12+3,5", "45/3",
// "2*7,5"): numbers written with a comma or a dot, the four operators and parentheses.
// No eval, no functions and no variables, so a pasted string can never run code.
//
// The result is a plain number of units, never money: callers round it to the currency
// digits and parse it with parseMoney, so what the server stores is integer cents.

type Token =
  | { kind: 'number'; value: number }
  | { kind: 'op'; value: '+' | '-' | '*' | '/' }
  | { kind: 'paren'; value: '(' | ')' };

interface Cursor {
  index: number;
}

/** Longest expression accepted (the amount fields are short by nature). */
const MAX_LENGTH = 60;
/** Nesting limit for parentheses, so a pathological string cannot recurse forever. */
const MAX_DEPTH = 10;
/** Largest intermediate number accepted, far above MAX_AMOUNT. */
const MAX_VALUE = 1e12;

function isDigit(char: string): boolean {
  return char >= '0' && char <= '9';
}

/** Splits the text into numbers, operators and parentheses; null if anything else appears. */
function tokenize(text: string): Token[] | null {
  const tokens: Token[] = [];
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (isDigit(char) || char === ',' || char === '.') {
      const start = index;
      while (index < text.length && isDigit(text[index])) index += 1;
      if (index < text.length && (text[index] === ',' || text[index] === '.')) {
        index += 1;
        while (index < text.length && isDigit(text[index])) index += 1;
      }
      const raw = text.slice(start, index);
      if (!/[0-9]/.test(raw)) return null;
      const value = Number(raw.replace(',', '.'));
      if (!Number.isFinite(value)) return null;
      tokens.push({ kind: 'number', value });
      continue;
    }
    if (char === '+' || char === '-' || char === '*' || char === '/') {
      tokens.push({ kind: 'op', value: char });
      index += 1;
      continue;
    }
    if (char === '(' || char === ')') {
      tokens.push({ kind: 'paren', value: char });
      index += 1;
      continue;
    }
    return null;
  }
  return tokens;
}

function parseSum(tokens: Token[], cursor: Cursor, depth: number): number | null {
  let value = parseProduct(tokens, cursor, depth);
  if (value === null) return null;
  while (cursor.index < tokens.length) {
    const token = tokens[cursor.index];
    if (token.kind !== 'op' || (token.value !== '+' && token.value !== '-')) break;
    cursor.index += 1;
    const right = parseProduct(tokens, cursor, depth);
    if (right === null) return null;
    value = token.value === '+' ? value + right : value - right;
  }
  return value;
}

function parseProduct(tokens: Token[], cursor: Cursor, depth: number): number | null {
  let value = parseUnary(tokens, cursor, depth);
  if (value === null) return null;
  while (cursor.index < tokens.length) {
    const token = tokens[cursor.index];
    if (token.kind !== 'op' || (token.value !== '*' && token.value !== '/')) break;
    cursor.index += 1;
    const right = parseUnary(tokens, cursor, depth);
    if (right === null) return null;
    if (token.value === '/') {
      if (right === 0) return null;
      value /= right;
    } else {
      value *= right;
    }
  }
  return value;
}

function parseUnary(tokens: Token[], cursor: Cursor, depth: number): number | null {
  const token = tokens[cursor.index];
  if (!token) return null;
  if (token.kind === 'op' && (token.value === '+' || token.value === '-')) {
    cursor.index += 1;
    const value = parseUnary(tokens, cursor, depth);
    if (value === null) return null;
    return token.value === '-' ? -value : value;
  }
  return parseAtom(tokens, cursor, depth);
}

function parseAtom(tokens: Token[], cursor: Cursor, depth: number): number | null {
  const token = tokens[cursor.index];
  if (!token) return null;
  if (token.kind === 'number') {
    cursor.index += 1;
    return token.value;
  }
  if (token.kind === 'paren' && token.value === '(') {
    if (depth >= MAX_DEPTH) return null;
    cursor.index += 1;
    const value = parseSum(tokens, cursor, depth + 1);
    if (value === null) return null;
    const close = tokens[cursor.index];
    if (!close || close.kind !== 'paren' || close.value !== ')') return null;
    cursor.index += 1;
    return value;
  }
  return null;
}

/**
 * Evaluates a simple arithmetic expression ("12+3,5", "45/3", "(2+3)*1,5").
 * Returns null when the text is not a complete, valid expression or the result is not a
 * finite non-negative number. Amounts are never negative, so "-5" is rejected.
 */
export function evaluateExpression(input: string): number | null {
  const text = input.trim().replace(/\s/g, '');
  if (text === '' || text.length > MAX_LENGTH) return null;
  const tokens = tokenize(text);
  if (!tokens || tokens.length === 0) return null;
  const cursor: Cursor = { index: 0 };
  const value = parseSum(tokens, cursor, 0);
  if (value === null || cursor.index !== tokens.length) return null;
  if (!Number.isFinite(value) || value < 0 || value > MAX_VALUE) return null;
  // Strip the float noise of the divisions before the caller rounds to cents.
  return Math.round(value * 1e6) / 1e6;
}

/** True when the text holds an operator or a parenthesis, so it is worth evaluating. */
export function looksLikeExpression(input: string): boolean {
  const text = input.trim();
  if (text === '' || !/[0-9]/.test(text)) return false;
  return /[+\-*/()]/.test(text);
}
