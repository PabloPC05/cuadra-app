// Payment helpers used when settling a debt ("Saldar"): a SEPA credit-transfer QR the
// banking app can scan (EPC069-12), a Lightning URI and a PayPal.me link.
//
// Pure TypeScript with no React Native / Expo imports, so it runs in Node for tests.
// Money still comes in integer cents; formatting is integer maths only.

export interface EpcQrOptions {
  /** Creditor name as it should appear in the bank app (max 70 characters). */
  name: string;
  /** IBAN, with or without spaces. Only EUR + valid IBAN produce a payload. */
  iban: string;
  /** Amount in cents; must be > 0. */
  amountCents: number;
  /** Currency code; only "EUR" is supported by the EPC scheme. */
  currency: string;
  /** Free text the payer sees, e.g. "Cena – Viaje a Cádiz" (max 140 characters). */
  remittance?: string;
}

const MAX_NAME = 70;
const MAX_REMITTANCE = 140;

/** Currencies whose minor unit is the unit itself (JPY 1234 = ¥1234, no decimals). */
const ZERO_DECIMAL = new Set(['CLP', 'ISK', 'JPY', 'KRW', 'VND']);

/** Removes line breaks / control characters, collapses spaces and cuts to `max` code points. */
function cleanText(value: string, max: number): string {
  const flat = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return [...flat].slice(0, max).join('').trim();
}

function digitsFor(currency: string): number {
  return ZERO_DECIMAL.has(String(currency ?? '').toUpperCase()) ? 0 : 2;
}

/** Integer cents -> "12.34" (or "1234" for zero-decimal currencies). Never divides floats. */
function formatMinorUnits(cents: number, currency: string): string {
  const digits = digitsFor(currency);
  const absolute = Math.abs(Math.trunc(cents));
  if (digits === 0) return String(absolute);
  const whole = Math.trunc(absolute / 100);
  const fraction = String(absolute % 100).padStart(2, '0');
  return `${whole}.${fraction}`;
}

/** IBAN without spaces or hyphens, upper case. */
export function normaliseIban(iban: string): string {
  return String(iban ?? '')
    .replace(/[\s-]+/g, '')
    .toUpperCase();
}

/**
 * True when `iban` has the right shape (2 letters, 2 check digits, 11..30 alphanumerics)
 * and its ISO 13616 checksum (mod 97) is 1.
 */
export function isValidIban(iban: string): boolean {
  const clean = normaliseIban(iban);
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(clean)) return false;
  // Move the four leading characters to the end, letters -> 10..35, then mod 97.
  const rearranged = clean.slice(4) + clean.slice(0, 4);
  let remainder = 0;
  for (const character of rearranged) {
    const value =
      character >= '0' && character <= '9' ? character : String(character.charCodeAt(0) - 55);
    for (const digit of value) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

/**
 * EPC069-12 "SEPA credit transfer" QR payload for a bank app, or null when the data cannot
 * be encoded (not EUR, invalid IBAN, amount <= 0, empty name).
 *
 * Fields (LF separated): service tag BCD, version 002, charset 1 (UTF-8), SCT, empty BIC,
 * creditor name, IBAN, amount (EUR12.34), empty purpose, empty structured reference,
 * remittance information (unstructured, max 140).
 */
export function epcQrPayload(options: EpcQrOptions): string | null {
  const { name, iban, amountCents, currency, remittance } = options ?? ({} as EpcQrOptions);
  if (typeof currency !== 'string' || currency.trim().toUpperCase() !== 'EUR') return null;
  const account = normaliseIban(iban);
  if (!isValidIban(account)) return null;
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) return null;
  const creditor = cleanText(name, MAX_NAME);
  if (creditor === '') return null;
  const amount = `EUR${formatMinorUnits(amountCents, 'EUR')}`;
  const reference = cleanText(remittance ?? '', MAX_REMITTANCE);
  return ['BCD', '002', '1', 'SCT', '', creditor, account, amount, '', '', reference].join('\n');
}

/**
 * `lightning:` URI for a Lightning address ("ana@getalby.com"), an LNURL, an https LNURL
 * service or an already prefixed URI. Returns null for empty or unrecognised input.
 */
export function lightningUri(address: string): string | null {
  let value = String(address ?? '')
    .trim()
    .replace(/^⚡\s*/u, '');
  if (value === '') return null;
  if (/^lightning:/i.test(value)) {
    value = value.slice('lightning:'.length).trim();
    return value === '' ? null : `lightning:${value}`;
  }
  if (/^https?:\/\//i.test(value)) return `lightning:${value}`;
  if (/^lnurl1[a-z0-9]+$/i.test(value)) return `lightning:${value}`;
  if (/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(value)) return `lightning:${value}`;
  return null;
}

/** PayPal handle from "ana", "@ana", "paypal.me/ana" or "https://paypal.me/ana". */
function normalisePaypalHandle(handle: string): string | null {
  let value = String(handle ?? '').trim();
  if (value === '') return null;
  value = value
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/^paypal\.me\//i, '');
  value = value.split(/[/?#]/)[0].replace(/^@/, '').trim();
  return /^[A-Za-z0-9._-]{1,64}$/.test(value) ? value : null;
}

/**
 * https://paypal.me/<handle>/<12.34><CUR> (the browser opens the PayPal page with the
 * amount filled in). With amountCents <= 0 it links to the bare profile page.
 * Returns null when the handle is empty or unusable.
 */
export function paypalUrl(handle: string, amountCents: number, currency: string): string | null {
  const user = normalisePaypalHandle(handle);
  if (user === null) return null;
  const code = String(currency ?? '').trim().toUpperCase();
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || code === '') {
    return `https://paypal.me/${user}`;
  }
  return `https://paypal.me/${user}/${formatMinorUnits(amountCents, code)}${code}`;
}
