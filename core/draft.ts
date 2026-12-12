// Expense drafts of the assistant chat ("Asistente"): what the member confirms in the app.
//
// A draft is an ExpenseDraft (shared/types.ts) with one difference: people may arrive as
// names. This module turns what the model sent into the exact object the app reads:
// member names become ids, amounts become integer cents with the money helpers, and every
// top-level field the assistant filled must say where it came from (ticket, memoria,
// usuario, supuesto or falta). Without that provenance the confirmation form cannot show
// what was read from the photo and what was invented, so a draft without it is refused.
//
// Nothing here knows about MCP, zod or argv: the MCP tool and the CLI both call buildDraft.

import { isISODate } from '../shared/domain.ts';
import type {
  Cents,
  CurrencyCode,
  DraftField,
  DraftSource,
  ExpenseDraft,
  Group,
  ReceiptItem,
} from '../shared/types.ts';
import { ToolError } from './errors.ts';
import type { AmountInput } from './money.ts';
import { parseAmount, parseNumberInput, parseSignedAmount } from './money.ts';
import { resolveMember } from './resolve.ts';

/** Where a value came from, as the model writes it. */
export interface DraftFieldInput {
  source: string;
  /** 0..1, for memoria/supuesto. */
  confidence?: number;
  note?: string;
}

/** One line of a draft: a name or id per member, amount as text or number. */
export interface DraftItemInput {
  title: string;
  amount: AmountInput;
  /** Members who shared the line (names or ids). */
  members?: string[];
  /** Same as `members`, the name the contract uses. */
  memberIds?: string[];
  qty?: number;
  unit?: string;
  /** Where the line comes from. */
  field?: DraftFieldInput;
}

/** What the MCP tool and `cuadra responder --borrador` accept: an ExpenseDraft, names allowed. */
export interface DraftInput {
  kind?: string;
  title?: string;
  merchant?: string;
  category?: string;
  date?: string | null;
  amount?: AmountInput | null;
  currency?: string;
  /** Who paid: a member name or id (null when unknown). */
  payerId?: string | null;
  items?: DraftItemInput[];
  tax?: AmountInput;
  tip?: AmountInput;
  /** Members who share the whole expense (names or ids), when there are no lines. */
  memberIds?: string[];
  note?: string;
  /** Per top-level field: title, merchant, category, date, amount, payerId, memberIds. */
  fields?: Record<string, DraftFieldInput>;
  ticketId?: string | null;
  attachmentIds?: string[];
}

/** Top-level fields whose provenance the confirmation form shows. */
export const DRAFT_FIELD_KEYS: readonly string[] = [
  'title',
  'merchant',
  'category',
  'date',
  'amount',
  'payerId',
  'memberIds',
] as const;

/** The five origins a value can have (DraftSource in shared/types.ts). */
export const DRAFT_SOURCES: readonly DraftSource[] = [
  'ticket',
  'memoria',
  'usuario',
  'supuesto',
  'falta',
] as const;

const TITLE_MAX = 200;
const MERCHANT_MAX = 80;
const NOTE_MAX = 1000;
const UNIT_MAX = 20;
const ITEMS_MAX = 100;
const ATTACHMENTS_MAX = 10;
const FIELDS_MAX = 20;
const FIELD_KEY_MAX = 40;

/**
 * Validates and normalises one draft of an assistant reply.
 *
 * Throws a ToolError, in Spanish, when the draft cannot be shown in the app: no title, an
 * amount that is not money, a person who is not in the group, or a filled field without
 * its origin.
 */
export function buildDraft(group: Group, input: DraftInput): ExpenseDraft {
  const kind = input.kind === undefined || input.kind === '' ? 'expense' : input.kind;
  if (kind !== 'expense' && kind !== 'income') {
    throw new ToolError(
      `El tipo de borrador «${String(input.kind)}» no existe: escribe «expense» o «income».`,
    );
  }

  const title = text(input.title, 'el título', TITLE_MAX);
  if (title === '') {
    throw new ToolError('Cada borrador necesita un título: «Compra Mercadona», «Cena»…');
  }
  const currency =
    input.currency === undefined || input.currency.trim() === ''
      ? group.currency
      : (input.currency.trim().toUpperCase() as CurrencyCode);
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new ToolError(
      `La moneda «${input.currency ?? ''}» no es un código ISO 4217 de tres letras (EUR, USD…).`,
    );
  }

  const date = input.date === undefined || input.date === null ? null : input.date.trim();
  if (date !== null && date !== '' && !isISODate(date)) {
    throw new ToolError(`La fecha «${date}» de un borrador tiene que ser AAAA-MM-DD.`);
  }

  const amount =
    input.amount === undefined || input.amount === null || String(input.amount).trim() === ''
      ? null
      : parseAmount(input.amount, currency, 'del borrador');

  const payerId = memberOrNull(group, input.payerId);
  const items = (input.items ?? []).map((item) => buildItem(group, item, currency));
  if (items.length > ITEMS_MAX) {
    throw new ToolError(`Un borrador no puede traer más de ${ITEMS_MAX} líneas.`);
  }
  const memberIds = names(group, input.memberIds, 'quiénes comparten el borrador');
  const fields = buildFields(input.fields);

  const merchant = text(input.merchant, 'el comercio', MERCHANT_MAX);
  const category = text(input.category, 'la categoría', TITLE_MAX);
  requireSources(fields, { title, merchant, category, date, amount, payerId, memberIds });

  return {
    kind,
    title,
    merchant,
    category,
    date: date === null || date === '' ? null : date,
    amount,
    currency,
    payerId,
    items,
    tax: extra(input.tax, currency, 'los impuestos'),
    tip: extra(input.tip, currency, 'la propina'),
    memberIds,
    note: text(input.note, 'la nota', NOTE_MAX),
    fields,
    ticketId: input.ticketId === undefined || input.ticketId === null || input.ticketId.trim() === ''
      ? null
      : input.ticketId.trim(),
    attachmentIds: ids(input.attachmentIds),
  };
}

/**
 * Several drafts at once (a reply may carry up to ten): the same rules, and the same
 * photo list for those that name none (the photos of the chat message).
 */
export function buildDrafts(
  group: Group,
  inputs: readonly DraftInput[] | undefined,
  options: { attachmentIds?: string[] } = {},
): ExpenseDraft[] {
  const drafts = (inputs ?? []).map((input) => buildDraft(group, input));
  if (drafts.length > 10) {
    throw new ToolError('Una respuesta no puede traer más de 10 borradores: separa el mensaje.');
  }
  const shared = ids(options.attachmentIds);
  if (shared.length === 0) return drafts;
  return drafts.map((draft) =>
    draft.attachmentIds.length > 0 ? draft : { ...draft, attachmentIds: [...shared] },
  );
}

/** "ticket, memoria, usuario": what the badges of the draft say, for the summary lines. */
export function draftSources(draft: ExpenseDraft): string[] {
  const seen: string[] = [];
  for (const key of DRAFT_FIELD_KEYS) {
    const field = draft.fields[key];
    if (field === undefined || seen.includes(field.source)) continue;
    seen.push(field.source);
  }
  return seen;
}

// ----------------------------------------------------------------------- pieces

function buildItem(group: Group, input: DraftItemInput, currency: CurrencyCode): ReceiptItem & {
  field?: DraftField;
} {
  const title = text(input.title, 'el título de la línea', TITLE_MAX);
  if (title === '') throw new ToolError('Cada línea de un borrador necesita un título.');
  const amount = parseAmount(input.amount, currency, `de la línea «${title}»`);
  const item: ReceiptItem & { field?: DraftField } = {
    title,
    amount,
    memberIds: names(group, [...(input.members ?? []), ...(input.memberIds ?? [])], `«${title}»`),
  };
  if (input.qty !== undefined && input.qty !== null) {
    const qty = parseNumberInput(input.qty, 'la cantidad de la línea');
    if (qty <= 0) throw new ToolError(`La cantidad de «${title}» tiene que ser mayor que 0.`);
    item.qty = qty;
  }
  const unit = text(input.unit, 'la unidad de la línea', UNIT_MAX);
  if (unit !== '') item.unit = unit;
  if (input.field !== undefined) item.field = buildField(input.field, `la línea «${title}»`);
  return item;
}

/** A paid extra (tax, tip): zero by default, never negative. */
function extra(value: AmountInput | undefined, currency: CurrencyCode, what: string): Cents {
  if (value === undefined || value === null || String(value).trim() === '') return 0;
  const cents = parseSignedAmount(value, currency, what);
  if (cents < 0) throw new ToolError(`El importe de ${what} no puede ser negativo.`);
  return cents;
}

function buildFields(
  input: Record<string, DraftFieldInput> | undefined,
): Record<string, DraftField> {
  const fields: Record<string, DraftField> = {};
  const entries = Object.entries(input ?? {});
  if (entries.length > FIELDS_MAX) {
    throw new ToolError(`Un borrador no puede detallar más de ${FIELDS_MAX} campos.`);
  }
  for (const [key, value] of entries) {
    const name = key.trim();
    if (name === '' || name.length > FIELD_KEY_MAX) {
      throw new ToolError(`«${key}» no es un nombre de campo del borrador.`);
    }
    fields[name] = buildField(value, `«${name}»`);
  }
  return fields;
}

function buildField(input: DraftFieldInput, where: string): DraftField {
  const source = (input.source ?? '').trim().toLowerCase();
  if (!DRAFT_SOURCES.includes(source as DraftSource)) {
    throw new ToolError(
      `El origen de ${where} tiene que ser «ticket» (leído de la foto), «usuario» (lo dijo la ` +
        'persona), «memoria» (sale de la memoria de compras), «supuesto» (lo supones tú) o ' +
        '«falta» (no se sabe).',
    );
  }
  const field: DraftField = { source: source as DraftSource };
  if (input.confidence !== undefined && input.confidence !== null) {
    if (
      typeof input.confidence !== 'number' ||
      !Number.isFinite(input.confidence) ||
      input.confidence < 0 ||
      input.confidence > 1
    ) {
      throw new ToolError(`La confianza de ${where} tiene que estar entre 0 y 1.`);
    }
    field.confidence = input.confidence;
  }
  const note = text(input.note, 'la nota', TITLE_MAX);
  if (note !== '') field.note = note;
  return field;
}

/**
 * Every top-level field the assistant filled needs a source: the app badges it and the
 * member decides what to trust. A missing one is the model's mistake, so it is refused.
 */
function requireSources(
  fields: Record<string, DraftField>,
  filled: {
    title: string;
    merchant: string;
    category: string;
    date: string | null;
    amount: Cents | null;
    payerId: string | null;
    memberIds: string[];
  },
): void {
  const missing: string[] = [];
  for (const key of DRAFT_FIELD_KEYS) {
    const has =
      key === 'title'
        ? filled.title !== ''
        : key === 'merchant'
          ? filled.merchant !== ''
          : key === 'category'
            ? filled.category !== ''
            : key === 'date'
              ? filled.date !== null && filled.date !== ''
              : key === 'amount'
                ? filled.amount !== null
                : key === 'payerId'
                  ? filled.payerId !== null
                  : filled.memberIds.length > 0;
    if (has && fields[key] === undefined) missing.push(key);
  }
  if (missing.length === 0) return;
  throw new ToolError(
    [
      `Al borrador «${filled.title}» le falta el origen de ${listOf(missing)}.`,
      'Cada dato que rellenes tiene que llevar su DraftField en «fields»: «ticket» si lo has ' +
        'leído de la foto, «usuario» si lo dijo la persona, «memoria» (con su confianza) si sale ' +
        'de memory_suggest, «supuesto» si es un valor por defecto y «falta» si no se sabe.',
      'Ejemplo: "fields": {"title": {"source": "ticket", "note": "Mercadona"}, ' +
        '"amount": {"source": "ticket"}, "payerId": {"source": "usuario"}}.',
    ].join('\n'),
  );
}

// ------------------------------------------------------------------------ inputs

function text(value: unknown, what: string, max: number): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new ToolError(`«${what}» tiene que ser texto.`);
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (trimmed.length > max) {
    throw new ToolError(`«${what}» no puede pasar de ${max} caracteres.`);
  }
  return trimmed;
}

function memberOrNull(group: Group, value: string | null | undefined): string | null {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  return resolveMember(group, String(value)).id;
}

/** Names or ids -> member ids, in order, without repeats. */
function names(group: Group, values: string[] | undefined, where: string): string[] {
  const ids: string[] = [];
  for (const value of values ?? []) {
    if (typeof value !== 'string' || value.trim() === '') {
      throw new ToolError(`Los miembros de ${where} tienen que ser nombres o ids del grupo.`);
    }
    const id = resolveMember(group, value).id;
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

function ids(values: readonly string[] | undefined): string[] {
  const list: string[] = [];
  for (const value of values ?? []) {
    if (typeof value !== 'string' || value.trim() === '') continue;
    if (!list.includes(value.trim())) list.push(value.trim());
  }
  if (list.length > ATTACHMENTS_MAX) {
    throw new ToolError(`Un borrador no puede llevar más de ${ATTACHMENTS_MAX} adjuntos.`);
  }
  return list;
}

/** "«amount», «payerId» y «memberIds»". */
function listOf(values: readonly string[]): string {
  const quoted = values.map((value) => `«${value}»`);
  if (quoted.length === 1) return quoted[0] as string;
  return `${quoted.slice(0, -1).join(', ')} y ${quoted[quoted.length - 1]}`;
}
