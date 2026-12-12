// Input normalization and validation for the HTTP API.
// Everything here turns untrusted JSON into known-shape values, or throws an
// HttpError with Spanish messages. Unknown fields are dropped on purpose.

import { MAX_AMOUNT, isISODate } from '../shared/domain.ts';
import type {
  Category,
  DraftField,
  DraftSource,
  ExpenseDraft,
  Itemization,
  ReceiptItem,
  Recurrence,
  RecurrenceFreq,
  TicketStatus,
  TransactionInput,
} from '../shared/types.ts';
import type { VerifactuQr } from '../shared/verifactu.ts';
import { parseVerifactuQr } from '../shared/verifactu.ts';
import { isExpoPushToken } from './push.ts';
import { HttpError } from './http-utils.ts';

const NAME_MIN = 1;
const NAME_MAX = 60;
const EMOJI_MAX = 16;
const MEMBERS_MIN = 1;
const MEMBERS_MAX = 50;
const CURRENCY_RE = /^[A-Z]{3}$/;
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const DEFAULT_EMOJI = '💰';
const DEFAULT_CATEGORY_EMOJI = '🏷️';
const WEIGHT_MIN = 0.01;
const WEIGHT_MAX = 100;
const PAYMENT_INFO_MAX = 200;
const CUSTOM_CATEGORIES_MAX = 30;
const CUSTOM_LABEL_MAX = 30;
const RECEIPTS_MAX = 10;
const RECURRENCE_INTERVAL_MAX = 365;
const NOTE_MAX = 1000;

function invalid(message: string): HttpError {
  return new HttpError(400, 'Datos no válidos', [message]);
}

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalid('El cuerpo de la petición debe ser un objeto JSON');
  }
  return value as Record<string, unknown>;
}

function asObjectOrEmpty(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function asBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw invalid(`«${field}» debe ser true o false`);
  return value;
}

export function parseName(value: unknown, field = 'nombre'): string {
  if (typeof value !== 'string') throw invalid(`El ${field} debe ser texto`);
  const name = value.trim();
  if (name.length < NAME_MIN || name.length > NAME_MAX) {
    throw invalid(`El ${field} debe tener entre ${NAME_MIN} y ${NAME_MAX} caracteres`);
  }
  return name;
}

export function parseEmoji(value: unknown): string {
  if (value === undefined || value === null) return DEFAULT_EMOJI;
  if (typeof value !== 'string') throw invalid('El emoji debe ser texto');
  const emoji = value.trim();
  if (emoji.length === 0) return DEFAULT_EMOJI;
  if ([...emoji].length > EMOJI_MAX) {
    throw invalid(`El emoji no puede superar los ${EMOJI_MAX} caracteres`);
  }
  return emoji;
}

export function parseCurrency(value: unknown): string {
  if (typeof value !== 'string' || !CURRENCY_RE.test(value)) {
    throw invalid('La moneda debe ser un código ISO 4217 de 3 letras en mayúsculas');
  }
  return value;
}

/** Default share of a member ("cuenta como"): 1 = one person, 2 = a couple. */
export function parseWeight(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw invalid('El peso debe ser un número');
  }
  if (value < WEIGHT_MIN || value > WEIGHT_MAX) {
    throw invalid(`El peso debe estar entre ${WEIGHT_MIN} y ${WEIGHT_MAX}`);
  }
  return value;
}

/** Group colour, normalised to lower case ("#RRGGBB" -> "#rrggbb"). */
export function parseColor(value: unknown): string {
  if (typeof value !== 'string' || !COLOR_RE.test(value)) {
    throw invalid('El color debe ser del tipo #rrggbb');
  }
  return value.toLowerCase();
}

export function parsePaymentInfo(value: unknown): string {
  if (typeof value !== 'string') throw invalid('La información de pago debe ser texto');
  const info = value.trim();
  if (info.length > PAYMENT_INFO_MAX) {
    throw invalid(`La información de pago no puede superar los ${PAYMENT_INFO_MAX} caracteres`);
  }
  return info;
}

export function parseMemberNameList(value: unknown): string[] {
  if (!Array.isArray(value)) throw invalid('La lista de miembros debe ser un array');
  if (value.length < MEMBERS_MIN) throw invalid('Hace falta al menos un miembro');
  if (value.length > MEMBERS_MAX) throw invalid(`No se pueden crear más de ${MEMBERS_MAX} miembros`);
  return value.map((name, index) => parseName(name, `nombre del miembro ${index + 1}`));
}

export interface NewGroupInput {
  name: string;
  emoji: string;
  currency: string;
  members: string[];
  color?: string;
}

export function parseCreateGroup(body: unknown): NewGroupInput {
  const obj = asObject(body);
  const input: NewGroupInput = {
    name: parseName(obj.name),
    emoji: parseEmoji(obj.emoji),
    currency: parseCurrency(obj.currency),
    members: parseMemberNameList(obj.members),
  };
  if (obj.color !== undefined && obj.color !== null) input.color = parseColor(obj.color);
  return input;
}

// ------------------------------------------------------------ group settings

export interface GroupPatch {
  name?: string;
  emoji?: string;
  currency?: string;
  color?: string;
  simplifyDebts?: boolean;
  reminders?: boolean;
  archived?: boolean;
  fixedRates?: Record<string, number>;
  customCategories?: Category[];
  rotateReadToken?: boolean;
  rotateEditToken?: boolean;
}

/** Currency -> units of the group currency per 1 unit; finite > 0, keys 3 upper-case letters. */
function parseFixedRates(value: unknown): Record<string, number> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalid('«fixedRates» debe ser un objeto de moneda a número');
  }
  const rates: Record<string, number> = {};
  for (const [code, rate] of Object.entries(value as Record<string, unknown>)) {
    if (!CURRENCY_RE.test(code)) {
      throw invalid(`«${code}» no es un código de moneda válido (3 letras mayúsculas)`);
    }
    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
      throw invalid(`El cambio de ${code} debe ser un número mayor que 0`);
    }
    rates[code] = rate;
  }
  return rates;
}

function parseCustomCategory(value: unknown, index: number): Category {
  const entry = asObjectOrEmpty(value);
  const key = typeof entry.key === 'string' ? entry.key.trim() : '';
  if (!key.startsWith('c_') || key.length < 3 || key.length > 40) {
    throw invalid(`La categoría ${index + 1} debe tener una clave que empiece por «c_»`);
  }
  const label = typeof entry.label === 'string' ? entry.label.trim() : '';
  if (label.length < 1 || label.length > CUSTOM_LABEL_MAX) {
    throw invalid(`La etiqueta de «${key}» debe tener entre 1 y ${CUSTOM_LABEL_MAX} caracteres`);
  }
  if (typeof entry.color !== 'string' || !COLOR_RE.test(entry.color)) {
    throw invalid(`El color de «${key}» debe ser del tipo #rrggbb`);
  }
  const emojiRaw = typeof entry.emoji === 'string' ? entry.emoji.trim() : '';
  const emoji = emojiRaw === '' ? DEFAULT_CATEGORY_EMOJI : emojiRaw;
  if ([...emoji].length > EMOJI_MAX) {
    throw invalid(`El emoji de «${key}» es demasiado largo`);
  }
  return { key, label, emoji, color: entry.color.toLowerCase() };
}

function parseCustomCategories(value: unknown): Category[] {
  if (!Array.isArray(value)) throw invalid('«customCategories» debe ser un array');
  if (value.length > CUSTOM_CATEGORIES_MAX) {
    throw invalid(`No se pueden definir más de ${CUSTOM_CATEGORIES_MAX} categorías propias`);
  }
  const categories = value.map((entry, index) => parseCustomCategory(entry, index));
  const keys = new Set<string>();
  for (const category of categories) {
    if (keys.has(category.key)) throw invalid(`La categoría «${category.key}» está repetida`);
    keys.add(category.key);
  }
  return categories;
}

/** Undefined means "leave as is"; an explicitly sent value is validated. */
export function parseUpdateGroup(body: unknown): GroupPatch {
  const obj = asObject(body);
  const patch: GroupPatch = {};
  if (obj.name !== undefined) patch.name = parseName(obj.name);
  if (obj.emoji !== undefined) patch.emoji = parseEmoji(obj.emoji);
  if (obj.currency !== undefined) patch.currency = parseCurrency(obj.currency);
  if (obj.color !== undefined) patch.color = parseColor(obj.color);
  if (obj.simplifyDebts !== undefined) {
    patch.simplifyDebts = asBoolean(obj.simplifyDebts, 'simplifyDebts');
  }
  if (obj.reminders !== undefined) patch.reminders = asBoolean(obj.reminders, 'reminders');
  if (obj.archived !== undefined) patch.archived = asBoolean(obj.archived, 'archived');
  if (obj.fixedRates !== undefined) patch.fixedRates = parseFixedRates(obj.fixedRates);
  if (obj.customCategories !== undefined) {
    patch.customCategories = parseCustomCategories(obj.customCategories);
  }
  if (obj.rotateReadToken !== undefined) {
    patch.rotateReadToken = asBoolean(obj.rotateReadToken, 'rotateReadToken');
  }
  if (obj.rotateEditToken !== undefined) {
    patch.rotateEditToken = asBoolean(obj.rotateEditToken, 'rotateEditToken');
  }
  return patch;
}

// ------------------------------------------------------------------- members

export interface NewMemberInput {
  name: string;
  weight?: number;
}

export function parseAddMember(body: unknown): NewMemberInput {
  const obj = asObject(body);
  const input: NewMemberInput = { name: parseName(obj.name) };
  if (obj.weight !== undefined) input.weight = parseWeight(obj.weight);
  return input;
}

export interface MemberPatch {
  name?: string;
  archived?: boolean;
  weight?: number;
  paymentInfo?: string;
  photo?: string | null;
}

export function parseUpdateMember(body: unknown): MemberPatch {
  const obj = asObject(body);
  const patch: MemberPatch = {};
  if (obj.name !== undefined) patch.name = parseName(obj.name);
  if (obj.archived !== undefined) patch.archived = asBoolean(obj.archived, 'archived');
  if (obj.weight !== undefined) patch.weight = parseWeight(obj.weight);
  if (obj.paymentInfo !== undefined) patch.paymentInfo = parsePaymentInfo(obj.paymentInfo);
  if (obj.photo !== undefined) {
    if (obj.photo === null) patch.photo = null;
    else if (typeof obj.photo === 'string' && obj.photo !== '') patch.photo = obj.photo;
    else throw invalid('«photo» debe ser el id de un adjunto o null');
  }
  return patch;
}

// ------------------------------------------------------------------ devices

const PLATFORMS = new Set(['ios', 'android', 'web']);

export interface DeviceInput {
  token: string;
  memberId: string | null;
  platform: 'ios' | 'android' | 'web';
}

export function parseRegisterDevice(body: unknown): DeviceInput {
  const obj = asObject(body);
  const token = typeof obj.token === 'string' ? obj.token.trim() : '';
  if (!isExpoPushToken(token)) {
    throw invalid('El token de notificaciones no es un token de Expo válido');
  }
  let memberId: string | null = null;
  if (typeof obj.memberId === 'string' && obj.memberId !== '') memberId = obj.memberId;
  else if (obj.memberId !== null && obj.memberId !== undefined) {
    throw invalid('«memberId» debe ser un miembro del grupo o null');
  }
  const platform = typeof obj.platform === 'string' ? obj.platform : '';
  if (!PLATFORMS.has(platform)) {
    throw invalid('La plataforma debe ser «ios», «android» o «web»');
  }
  return { token, memberId, platform: platform as DeviceInput['platform'] };
}

export interface NudgeInput {
  from: string;
  to: string;
  amount: number;
}

export function parseNudge(body: unknown): NudgeInput {
  const obj = asObject(body);
  const from = typeof obj.from === 'string' ? obj.from.trim() : '';
  const to = typeof obj.to === 'string' ? obj.to.trim() : '';
  if (from === '' || to === '') throw invalid('«from» y «to» deben ser miembros del grupo');
  if (from === to) throw invalid('No puedes recordarle una deuda a ti mismo');
  if (!Number.isInteger(obj.amount) || (obj.amount as number) <= 0) {
    throw invalid('El importe debe ser mayor que 0 (en céntimos)');
  }
  return { from, to, amount: obj.amount as number };
}

// -------------------------------------------------------------- transactions

const KINDS = new Set(['expense', 'transfer', 'income']);
const SPLIT_MODES = new Set(['equal', 'exact', 'shares', 'percent']);
const FREQS = new Set(['day', 'week', 'month', 'year']);

function invalidTransaction(details: string[]): HttpError {
  return new HttpError(400, 'Transacción no válida', details);
}

function asNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Number.NaN;
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asMemberId(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Attachment ids of receipt photos / PDFs; membership is checked against the group later. */
function parseReceipts(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw invalidTransaction(['«receipts» debe ser una lista de adjuntos']);
  }
  if (value.length > RECEIPTS_MAX) {
    throw invalidTransaction([`No se pueden adjuntar más de ${RECEIPTS_MAX} tickets`]);
  }
  const ids: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || entry === '') {
      throw invalidTransaction(['Los tickets deben ser ids de adjuntos']);
    }
    if (!ids.includes(entry)) ids.push(entry);
  }
  return ids;
}

function parseRecurrence(value: unknown): Recurrence | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw invalidTransaction(['«recurrence» debe ser un objeto o null']);
  }
  const entry = value as Record<string, unknown>;
  const freq = asText(entry.freq);
  if (!FREQS.has(freq)) {
    throw invalidTransaction(['La frecuencia debe ser «day», «week», «month» o «year»']);
  }
  if (!Number.isInteger(entry.interval)) {
    throw invalidTransaction(['El intervalo de la repetición debe ser un número entero']);
  }
  const interval = entry.interval as number;
  if (interval < 1 || interval > RECURRENCE_INTERVAL_MAX) {
    throw invalidTransaction([
      `El intervalo de la repetición debe estar entre 1 y ${RECURRENCE_INTERVAL_MAX}`,
    ]);
  }
  let until: string | null = null;
  if (entry.until !== undefined && entry.until !== null) {
    if (!isISODate(entry.until)) {
      throw invalidTransaction(['El final de la repetición debe ser una fecha AAAA-MM-DD o null']);
    }
    until = entry.until;
  }
  return { freq: freq as RecurrenceFreq, interval, until };
}

function parseItemization(value: unknown): Itemization | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw invalidTransaction(['«itemization» debe ser un objeto o null']);
  }
  const entry = value as Record<string, unknown>;
  if (!Array.isArray(entry.items) || entry.items.length === 0) {
    throw invalidTransaction(['El desglose debe tener al menos una línea']);
  }
  const items: ReceiptItem[] = entry.items.map((raw) => {
    const item = asObjectOrEmpty(raw);
    const title = asText(item.title).trim();
    if (title === '') throw invalidTransaction(['Cada línea del desglose necesita un título']);
    if (!Number.isInteger(item.amount) || (item.amount as number) < 0) {
      throw invalidTransaction(['Los importes del desglose deben ser céntimos enteros']);
    }
    if (!Array.isArray(item.memberIds) || item.memberIds.length === 0) {
      throw invalidTransaction([`La línea «${title}» no tiene a nadie asignado`]);
    }
    const memberIds = item.memberIds.map((memberId) => {
      if (typeof memberId !== 'string' || memberId === '') {
        throw invalidTransaction(['El desglose incluye un miembro no válido']);
      }
      return memberId;
    });
    const parsed: ReceiptItem = { title, amount: item.amount as number, memberIds };
    // Optional quantity/unit ("2 kg", "6 ud") used by the price and pattern memory.
    if (item.qty !== undefined && item.qty !== null) {
      if (typeof item.qty !== 'number' || !Number.isFinite(item.qty) || item.qty <= 0) {
        throw invalidTransaction([`La cantidad de «${title}» debe ser un número mayor que 0`]);
      }
      parsed.qty = item.qty;
    }
    if (item.unit !== undefined && item.unit !== null) {
      const unit = asText(item.unit).trim();
      if (unit.length > 20) {
        throw invalidTransaction([`La unidad de «${title}» no puede superar los 20 caracteres`]);
      }
      if (unit !== '') parsed.unit = unit;
    }
    return parsed;
  });
  const tax = entry.tax === undefined || entry.tax === null ? 0 : entry.tax;
  const tip = entry.tip === undefined || entry.tip === null ? 0 : entry.tip;
  if (!Number.isInteger(tax) || (tax as number) < 0 || !Number.isInteger(tip) || (tip as number) < 0) {
    throw invalidTransaction(['Los impuestos y la propina deben ser céntimos enteros']);
  }
  return { items, tax: tax as number, tip: tip as number };
}

/**
 * Build a TransactionInput from untrusted JSON, keeping only known fields.
 * Structural problems (unknown kind or split mode, malformed recurrence...) are reported
 * here; the rest is left to shared/domain.ts validateTransaction so the rules live in
 * one place (categories, receipts, recurrence and itemisation are checked there against
 * the group).
 */
export function parseTransactionInput(body: unknown): TransactionInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw invalidTransaction(['El cuerpo de la petición debe ser un objeto JSON']);
  }
  const obj = body as Record<string, unknown>;

  const kind = asText(obj.kind);
  if (!KINDS.has(kind)) {
    throw invalidTransaction(['El tipo debe ser «expense», «transfer» o «income»']);
  }

  const splitRaw = asObjectOrEmpty(obj.split);
  const mode = asText(splitRaw.mode);
  if (!SPLIT_MODES.has(mode)) {
    throw invalidTransaction(['El modo de reparto debe ser «equal», «exact», «shares» o «percent»']);
  }

  const payersRaw = Array.isArray(obj.payers) ? obj.payers : [];
  const payers = payersRaw.map((payer) => {
    const entry = asObjectOrEmpty(payer);
    return { memberId: asMemberId(entry.memberId), amount: asNumber(entry.amount) };
  });

  const partsRaw = Array.isArray(splitRaw.parts) ? splitRaw.parts : [];
  const parts = partsRaw.map((part) => {
    const entry = asObjectOrEmpty(part);
    return { memberId: asMemberId(entry.memberId), value: asNumber(entry.value) };
  });

  const amount = asNumber(obj.amount);
  const rate = obj.rate === undefined || obj.rate === null ? 1 : asNumber(obj.rate);

  // The domain rules live in validateTransaction; these only guard the JSON types,
  // so a non-numeric hand-edited body never reaches the database.
  const problems: string[] = [];
  if (Number.isNaN(amount)) problems.push('El importe debe ser un número');
  if (Number.isNaN(rate)) problems.push('El tipo de cambio debe ser un número');
  if (payers.some((payer) => Number.isNaN(payer.amount))) {
    problems.push('Los importes de los pagadores deben ser números');
  }
  if (parts.some((part) => Number.isNaN(part.value))) {
    problems.push('Los valores del reparto deben ser números');
  }
  if (problems.length > 0) throw invalidTransaction(problems);

  // Built-in and custom category keys both pass through; validateTransaction rejects
  // the ones this group does not know. Transfers are always "transfer".
  const category =
    kind === 'transfer' ? 'transfer' : asText(obj.category).trim() || 'other';

  return {
    kind: kind as TransactionInput['kind'],
    title: asText(obj.title).trim(),
    category,
    amount,
    currency: asText(obj.currency),
    rate,
    date: asText(obj.date),
    payers,
    split: { mode: mode as TransactionInput['split']['mode'], parts },
    note: asText(obj.note).slice(0, NOTE_MAX),
    receipts: parseReceipts(obj.receipts),
    recurrence: parseRecurrence(obj.recurrence),
    itemization: parseItemization(obj.itemization),
  };
}

// -------------------------------------------------------------------- tickets

const MERCHANT_MAX = 80;
const TICKET_NOTE_MAX = 500;
const TICKET_STATUSES = new Set(['pending', 'done', 'discarded']);
const INVALID_QR_ERROR = 'Este QR no es de un ticket';

/** Merchant name: trimmed, at most 80 characters ("" when unknown). */
function parseMerchant(value: unknown): string {
  if (typeof value !== 'string') throw invalid('El comercio debe ser texto');
  const merchant = value.trim();
  if (merchant.length > MERCHANT_MAX) {
    throw invalid(`El comercio no puede superar los ${MERCHANT_MAX} caracteres`);
  }
  return merchant;
}

function parseTicketId(value: unknown, message: string): string {
  if (typeof value !== 'string' || value === '') throw invalid(message);
  return value;
}

function parseTicketNote(value: unknown): string {
  if (typeof value !== 'string') throw invalid('La nota debe ser texto');
  return value.trim().slice(0, TICKET_NOTE_MAX);
}

function parseTicketAmount(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) <= 0) {
    throw invalid('El importe debe ser un número entero de céntimos mayor que 0');
  }
  return value as number;
}

export interface NewTicketInput {
  /** QR read from `qrText`, or null for a photo / manual ticket. */
  qr: VerifactuQr | null;
  /** Cents: the amount in the body, else the one in the QR, else null. */
  amount: number | null;
  /** Currency of the body, or null to use the group's. */
  currency: string | null;
  /** "YYYY-MM-DD": the date in the body, else the one in the QR, else null. */
  date: string | null;
  merchant: string;
  attachmentId: string | null;
  note: string;
}

/**
 * Body of POST /tickets. A ticket needs at least a QR, an amount or a photo; the QR
 * contributes the amount and the date unless the body overrides them.
 */
export function parseCreateTicket(body: unknown): NewTicketInput {
  const obj = asObject(body);

  let qr: VerifactuQr | null = null;
  if (obj.qrText !== undefined && obj.qrText !== null) {
    if (typeof obj.qrText !== 'string' || obj.qrText.trim() === '') {
      throw invalid('«qrText» debe ser el texto del QR del ticket');
    }
    qr = parseVerifactuQr(obj.qrText);
    if (qr === null) throw new HttpError(400, INVALID_QR_ERROR);
  }

  let amount: number | null = qr === null ? null : qr.amount;
  if (obj.amount !== undefined && obj.amount !== null) amount = parseTicketAmount(obj.amount);

  let date: string | null = qr === null ? null : qr.date;
  if (obj.date !== undefined && obj.date !== null) {
    if (!isISODate(obj.date)) throw invalid('La fecha debe tener el formato AAAA-MM-DD');
    date = obj.date;
  }

  const currency =
    obj.currency === undefined || obj.currency === null ? null : parseCurrency(obj.currency);
  const merchant = obj.merchant === undefined || obj.merchant === null ? '' : parseMerchant(obj.merchant);
  const attachmentId =
    obj.attachmentId === undefined || obj.attachmentId === null
      ? null
      : parseTicketId(obj.attachmentId, '«attachmentId» debe ser el id de un adjunto del grupo');
  const note = obj.note === undefined || obj.note === null ? '' : parseTicketNote(obj.note);

  if (qr === null && amount === null && attachmentId === null) {
    throw invalid('Añade el QR, el importe o una foto del ticket');
  }

  return { qr, amount, currency, date, merchant, attachmentId, note };
}

export interface TicketPatch {
  status?: TicketStatus;
  transactionId?: string | null;
  amount?: number | null;
  date?: string | null;
  merchant?: string;
  attachmentId?: string | null;
  note?: string;
}

/** Body of PATCH /tickets/:tid: only the fields present change (null clears). */
export function parseUpdateTicket(body: unknown): TicketPatch {
  const obj = asObject(body);
  const patch: TicketPatch = {};

  if (obj.status !== undefined) {
    const status = typeof obj.status === 'string' ? obj.status : '';
    if (!TICKET_STATUSES.has(status)) {
      throw invalid('El estado debe ser «pending», «done» o «discarded»');
    }
    patch.status = status as TicketStatus;
  }
  if (obj.transactionId !== undefined) {
    if (obj.transactionId === null) patch.transactionId = null;
    else {
      patch.transactionId = parseTicketId(
        obj.transactionId,
        '«transactionId» debe ser el id de un movimiento del grupo o null',
      );
    }
  }
  if (obj.amount !== undefined) {
    patch.amount = obj.amount === null ? null : parseTicketAmount(obj.amount);
  }
  if (obj.date !== undefined) {
    if (obj.date === null) patch.date = null;
    else if (isISODate(obj.date)) patch.date = obj.date;
    else throw invalid('La fecha debe tener el formato AAAA-MM-DD');
  }
  if (obj.merchant !== undefined) {
    patch.merchant = obj.merchant === null ? '' : parseMerchant(obj.merchant);
  }
  if (obj.attachmentId !== undefined) {
    patch.attachmentId =
      obj.attachmentId === null
        ? null
        : parseTicketId(obj.attachmentId, '«attachmentId» debe ser el id de un adjunto del grupo');
  }
  if (obj.note !== undefined) patch.note = parseTicketNote(obj.note);

  return patch;
}

// ------------------------------------------------------------ assistant chat

const CHAT_TEXT_MAX = 4000;
const CHAT_ATTACHMENTS_MAX = 10;
const DRAFTS_MAX = 10;
const DRAFT_ITEMS_MAX = 100;
const DRAFT_TEXT_MAX = 200;
const DRAFT_NOTE_MAX = 1000;
const DRAFT_UNIT_MAX = 20;
const DRAFT_FIELDS_MAX = 20;
const DRAFT_SOURCES = new Set(['ticket', 'memoria', 'usuario', 'supuesto', 'falta']);
const DRAFT_KINDS = new Set(['expense', 'income']);

function asDraftText(value: unknown, field: string, max: number): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw invalid(`«${field}» debe ser texto`);
  const text = value.trim();
  if (text.length > max) throw invalid(`«${field}» no puede superar los ${max} caracteres`);
  return text;
}

/** Cents of a draft: an integer >= 0, or null when the value is unknown. */
function parseDraftAmount(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > MAX_AMOUNT) {
    throw invalid(`«${field}» debe ser un número entero de céntimos no negativo`);
  }
  return value as number;
}

function parseDraftMemberIds(
  value: unknown,
  memberIds: ReadonlySet<string>,
  where: string,
): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalid(`Los miembros de ${where} deben ser una lista`);
  const ids: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !memberIds.has(entry)) {
      throw invalid(`Los miembros de ${where} deben pertenecer al grupo`);
    }
    if (!ids.includes(entry)) ids.push(entry);
  }
  return ids;
}

function parseDraftField(value: unknown): DraftField {
  const obj = asObjectOrEmpty(value);
  const source = typeof obj.source === 'string' ? obj.source : '';
  if (!DRAFT_SOURCES.has(source)) {
    throw invalid(
      'El origen de un dato del borrador debe ser «ticket», «memoria», «usuario», «supuesto» o «falta»',
    );
  }
  const field: DraftField = { source: source as DraftSource };
  if (obj.confidence !== undefined && obj.confidence !== null) {
    const confidence = obj.confidence;
    if (
      typeof confidence !== 'number' ||
      !Number.isFinite(confidence) ||
      confidence < 0 ||
      confidence > 1
    ) {
      throw invalid('La confianza de un dato del borrador debe estar entre 0 y 1');
    }
    field.confidence = confidence;
  }
  if (obj.note !== undefined && obj.note !== null) {
    field.note = asDraftText(obj.note, 'la nota', DRAFT_NOTE_MAX);
  }
  return field;
}

function parseDraftFields(value: unknown): Record<string, DraftField> {
  if (value === undefined || value === null) return {};
  const obj = asObjectOrEmpty(value);
  const entries = Object.entries(obj);
  if (entries.length > DRAFT_FIELDS_MAX) {
    throw invalid(`Un borrador no puede detallar más de ${DRAFT_FIELDS_MAX} campos`);
  }
  const fields: Record<string, DraftField> = {};
  for (const [key, raw] of entries) {
    if (key === '' || key.length > 40) throw invalid('Los nombres de los campos del borrador no son válidos');
    fields[key] = parseDraftField(raw);
  }
  return fields;
}

/** One line of a draft: a ReceiptItem plus the optional provenance badge. */
function parseDraftItem(
  value: unknown,
  memberIds: ReadonlySet<string>,
): ReceiptItem & { field?: DraftField } {
  const obj = asObjectOrEmpty(value);
  const title = asDraftText(obj.title, 'el título de la línea', DRAFT_TEXT_MAX);
  if (title === '') throw invalid('Cada línea del borrador necesita un título');
  const amount = parseDraftAmount(obj.amount, 'el importe de la línea');
  if (amount === null) throw invalid('Cada línea del borrador necesita un importe');
  const item: ReceiptItem & { field?: DraftField } = {
    title,
    amount,
    memberIds: parseDraftMemberIds(obj.memberIds, memberIds, 'la línea'),
  };
  if (obj.qty !== undefined && obj.qty !== null) {
    if (typeof obj.qty !== 'number' || !Number.isFinite(obj.qty) || obj.qty <= 0) {
      throw invalid('La cantidad de una línea del borrador debe ser un número mayor que 0');
    }
    item.qty = obj.qty;
  }
  if (obj.unit !== undefined && obj.unit !== null) {
    const unit = asDraftText(obj.unit, 'la unidad de la línea', DRAFT_UNIT_MAX);
    if (unit !== '') item.unit = unit;
  }
  if (obj.field !== undefined && obj.field !== null) item.field = parseDraftField(obj.field);
  return item;
}

function parseDraftAttachmentIds(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > CHAT_ATTACHMENTS_MAX) {
    throw invalid(`Los adjuntos de un borrador deben ser una lista de hasta ${CHAT_ATTACHMENTS_MAX} ids`);
  }
  const ids: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || entry === '') {
      throw invalid('Los adjuntos de un borrador deben ser ids de adjuntos');
    }
    if (!ids.includes(entry)) ids.push(entry);
  }
  return ids;
}

/** One expense draft of an assistant reply, validated against the members of the group. */
function parseDraft(
  value: unknown,
  options: { currency: string; memberIds: ReadonlySet<string> },
): ExpenseDraft {
  const obj = asObjectOrEmpty(value);
  const kind = typeof obj.kind === 'string' ? obj.kind : '';
  if (!DRAFT_KINDS.has(kind)) {
    throw invalid('Cada borrador debe ser de tipo «expense» o «income»');
  }

  let date: string | null = null;
  if (obj.date !== undefined && obj.date !== null) {
    if (!isISODate(obj.date)) throw invalid('La fecha de un borrador debe tener el formato AAAA-MM-DD');
    date = obj.date;
  }

  let currency = options.currency;
  if (obj.currency !== undefined && obj.currency !== null) {
    if (typeof obj.currency !== 'string' || !CURRENCY_RE.test(obj.currency)) {
      throw invalid('La moneda de un borrador debe ser un código ISO 4217 de 3 letras mayúsculas');
    }
    currency = obj.currency;
  }

  let payerId: string | null = null;
  if (obj.payerId !== undefined && obj.payerId !== null) {
    if (typeof obj.payerId !== 'string' || !options.memberIds.has(obj.payerId)) {
      throw invalid('El pagador de un borrador debe ser un miembro del grupo o null');
    }
    payerId = obj.payerId;
  }

  let items: (ReceiptItem & { field?: DraftField })[] = [];
  if (obj.items !== undefined && obj.items !== null) {
    if (!Array.isArray(obj.items) || obj.items.length > DRAFT_ITEMS_MAX) {
      throw invalid(`Las líneas de un borrador deben ser una lista de hasta ${DRAFT_ITEMS_MAX}`);
    }
    items = obj.items.map((item) => parseDraftItem(item, options.memberIds));
  }

  let ticketId: string | null = null;
  if (obj.ticketId !== undefined && obj.ticketId !== null) {
    if (typeof obj.ticketId !== 'string' || obj.ticketId === '') {
      throw invalid('«ticketId» debe ser el id de un ticket del grupo o null');
    }
    ticketId = obj.ticketId;
  }

  const tax = parseDraftAmount(obj.tax, 'tax') ?? 0;
  const tip = parseDraftAmount(obj.tip, 'tip') ?? 0;

  return {
    kind: kind as ExpenseDraft['kind'],
    title: asDraftText(obj.title, 'el título', DRAFT_TEXT_MAX),
    merchant: asDraftText(obj.merchant, 'el comercio', MERCHANT_MAX),
    category: asDraftText(obj.category, 'la categoría', DRAFT_TEXT_MAX),
    date,
    amount: parseDraftAmount(obj.amount, 'el importe'),
    currency,
    payerId,
    items,
    tax,
    tip,
    memberIds: parseDraftMemberIds(obj.memberIds, options.memberIds, 'el gasto'),
    note: asDraftText(obj.note, 'la nota', DRAFT_NOTE_MAX),
    fields: parseDraftFields(obj.fields),
    ticketId,
    attachmentIds: parseDraftAttachmentIds(obj.attachmentIds),
  };
}

export interface PostChatInput {
  authorId: string;
  text: string;
  attachmentIds: string[];
}

/** Body of POST /chat: who writes, the text and the photos/PDFs of this group. */
export function parsePostChat(body: unknown): PostChatInput {
  const obj = asObject(body);
  const authorId = typeof obj.authorId === 'string' ? obj.authorId.trim() : '';
  if (authorId === '') throw invalid('«authorId» debe ser un miembro del grupo');
  const text = asDraftText(obj.text, 'el mensaje', CHAT_TEXT_MAX);
  const attachmentIds = parseDraftAttachmentIds(obj.attachmentIds);
  return { authorId, text, attachmentIds };
}

export interface ReplyChatInput {
  text: string;
  drafts: ExpenseDraft[];
  error: boolean;
}

/**
 * Body of POST /chat/:mid/reply: the assistant answer, up to 10 drafts to confirm and the
 * failure flag. Drafts are checked structurally against the members and currency of the group.
 */
export function parseReplyChat(
  body: unknown,
  options: { currency: string; memberIds: ReadonlySet<string> },
): ReplyChatInput {
  const obj = asObject(body);
  const text = asDraftText(obj.text, 'la respuesta', CHAT_TEXT_MAX);
  if (text === '') throw invalid('La respuesta del asistente no puede estar vacía');
  if (obj.error !== undefined && typeof obj.error !== 'boolean') {
    throw invalid('«error» debe ser true o false');
  }
  let drafts: ExpenseDraft[] = [];
  if (obj.drafts !== undefined && obj.drafts !== null) {
    if (!Array.isArray(obj.drafts) || obj.drafts.length > DRAFTS_MAX) {
      throw invalid(`Una respuesta no puede traer más de ${DRAFTS_MAX} borradores`);
    }
    drafts = obj.drafts.map((draft) => parseDraft(draft, options));
  }
  return { text, drafts, error: obj.error === true };
}

const CHAT_TRANSACTIONS_MAX = 50;

/** Body of PATCH /chat/:mid: the movements its drafts became (membership checked later). */
export function parseChatTransactions(body: unknown): string[] {
  const obj = asObject(body);
  if (!Array.isArray(obj.transactionIds)) {
    throw invalid('«transactionIds» debe ser una lista de movimientos del grupo');
  }
  if (obj.transactionIds.length > CHAT_TRANSACTIONS_MAX) {
    throw invalid(`No se pueden enlazar más de ${CHAT_TRANSACTIONS_MAX} movimientos`);
  }
  const ids: string[] = [];
  for (const entry of obj.transactionIds) {
    if (typeof entry !== 'string' || entry === '') {
      throw invalid('Los movimientos deben ser ids de movimientos del grupo');
    }
    if (!ids.includes(entry)) ids.push(entry);
  }
  return ids;
}

// ------------------------------------------------------------ purchase memory

const SUGGEST_ITEMS_MAX = 50;

export interface SuggestItemInput {
  title: string;
  amount?: number;
  qty?: number;
  unit?: string;
}

export interface SuggestInput {
  merchant: string;
  /** Member adding the expense, for the per-author statistics; null when unknown. */
  authorId: string | null;
  items: SuggestItemInput[];
}

/** Body of POST /memory/suggest: the merchant and the lines read from the ticket. */
export function parseSuggest(body: unknown): SuggestInput {
  const obj = asObject(body);
  const merchant = asDraftText(obj.merchant, 'el comercio', MERCHANT_MAX);
  const authorId = asDraftText(obj.authorId, 'el autor', 100);
  if (!Array.isArray(obj.items) || obj.items.length === 0) {
    throw invalid('«items» debe ser una lista con al menos un producto');
  }
  if (obj.items.length > SUGGEST_ITEMS_MAX) {
    throw invalid(`No se pueden sugerir más de ${SUGGEST_ITEMS_MAX} productos a la vez`);
  }
  const items = obj.items.map((raw) => {
    const item = asObjectOrEmpty(raw);
    const title = asDraftText(item.title, 'el título del producto', DRAFT_TEXT_MAX);
    if (title === '') throw invalid('Cada producto necesita un título');
    const entry: SuggestItemInput = { title };
    const amount = parseDraftAmount(item.amount, 'el importe del producto');
    if (amount !== null) entry.amount = amount;
    if (item.qty !== undefined && item.qty !== null) {
      if (typeof item.qty !== 'number' || !Number.isFinite(item.qty) || item.qty <= 0) {
        throw invalid('La cantidad de un producto debe ser un número mayor que 0');
      }
      entry.qty = item.qty;
    }
    if (item.unit !== undefined && item.unit !== null) {
      const unit = asDraftText(item.unit, 'la unidad del producto', DRAFT_UNIT_MAX);
      if (unit !== '') entry.unit = unit;
    }
    return entry;
  });
  return { merchant, authorId: authorId === '' ? null : authorId, items };
}
