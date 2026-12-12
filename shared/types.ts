// Shared data model for Cuadra. Used by the server (Node, type stripping) and
// the web app (Vite). Erasable TypeScript only: no enums, no namespaces.
//
// MONEY RULE: every amount is an integer number of minor units ("cents") of
// the currency it is expressed in. Never store or add floats for money.

/** Integer amount in minor units (e.g. 1234 = 12,34 €). */
export type Cents = number;

/** ISO 4217 code, upper case, e.g. "EUR", "USD", "GBP". */
export type CurrencyCode = string;

/** Calendar date without time, "YYYY-MM-DD". */
export type ISODate = string;

/** Full timestamp, ISO 8601 with time, e.g. new Date().toISOString(). */
export type ISODateTime = string;

export interface Member {
  id: string;
  name: string;
  /** CSS color like "#e8590c"; assigned by the server from a fixed palette. */
  color: string;
  /**
   * false = "incluir en nuevos movimientos". Archived members stay in old transactions
   * and balances but are not preselected nor offered by default in new ones.
   */
  archived: boolean;
  /**
   * Default share ("cuenta como"): weight used when a new expense is split among
   * members by default. 1 = one person; 2 = a couple counted twice. Range 0.01..100.
   */
  weight: number;
  /**
   * How to pay this member: free text such as an IBAN, a Bizum phone, a PayPal.me link
   * or a Lightning address. Shown when someone settles a debt with them. Max 200 chars.
   */
  paymentInfo: string;
  /** Attachment id of the member photo, or null (avatar with initials). */
  photo: string | null;
}

export interface Group {
  /** Unguessable id (also the share token): 22 chars base64url. */
  id: string;
  name: string;
  /** One emoji used as the group icon. */
  emoji: string;
  /** Main currency; balances are always computed in this currency. */
  currency: CurrencyCode;
  members: Member[];
  /**
   * Debt minimisation ("simplificar deudas"). true = fewest transfers (someone may pay a
   * person they don't directly owe); false = everyone pays only their direct debts.
   */
  simplifyDebts: boolean;
  /** Automatic reminders (push) to members who owe money, at most once a week. */
  reminders: boolean;
  /** Archived ("cerrado") groups are read-only until restored. */
  archived: boolean;
  /**
   * Fixed exchange rates chosen by the group ("usar este cambio en adelante"):
   * currency -> units of the group currency per 1 unit of that currency.
   * Used to prefill `rate` for new transactions instead of the live rate.
   */
  fixedRates: Record<CurrencyCode, number>;
  /** Extra categories defined by the group (keys start with "c_"). */
  customCategories: Category[];
  /**
   * Read-only share token. Present only when the snapshot was requested with the edit
   * token (group.id); absent for read-only viewers.
   */
  readToken?: string;
  /**
   * v2.1 (owner level, implemented in a follow-up): edit token, present for owner/edit access;
   * owner token, present only for the owner. With the owner token, group.id is the owner token.
   */
  editToken?: string;
  ownerToken?: string;
  /** Group colour "#rrggbb" for its tile (optional; the app falls back to the tint). */
  color?: string;
  /** Monotonic counter, +1 on every change to the group or its transactions. */
  version: number;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

/**
 * What the current token allows. "read" tokens can only GET (snapshot, attachments, activity).
 * "owner" (v2.1) can also delete the group, restore it, change debt simplification and
 * reminders, rotate links and transfer ownership (share the owner link).
 */
export type Access = 'owner' | 'edit' | 'read';

/** Repetition of a recurring transaction ("se repite cada…"). */
export type RecurrenceFreq = 'day' | 'week' | 'month' | 'year';

export interface Recurrence {
  freq: RecurrenceFreq;
  /** Every `interval` units (1 = every month, 2 = every two months...). 1..365. */
  interval: number;
  /** Last date (inclusive) an occurrence may be generated, or null for no end. */
  until: ISODate | null;
}

/**
 * Optional itemised breakdown ("modo avanzado"): the receipt lines, each shared equally
 * among some members, plus tax/tip shared proportionally to each member's items.
 * When present, `split` must be the exact split computed by splitFromItems().
 */
export interface ReceiptItem {
  title: string;
  /** Cents in the transaction currency. */
  amount: Cents;
  memberIds: string[];
  /** Optional quantity and unit ("2" "kg", "6" "ud"), for the price/pattern memory. */
  qty?: number;
  unit?: string;
}

export interface Itemization {
  items: ReceiptItem[];
  /** Tax and tip in cents of the transaction currency, added on top of the items. */
  tax: Cents;
  tip: Cents;
}

/**
 * How the cost of an expense is divided among members.
 * - equal:   value is ignored (send 1); the amount is split equally among the listed members.
 * - exact:   value = cents (in the expense currency) each member owes; must sum to the amount.
 * - shares:  value = positive weight (e.g. 2 for a double share); split proportionally.
 * - percent: value = percentage (may have decimals); must sum to 100.
 */
export type SplitMode = 'equal' | 'exact' | 'shares' | 'percent';

export interface SplitPart {
  memberId: string;
  value: number;
}

export interface Split {
  mode: SplitMode;
  parts: SplitPart[];
}

export interface Payer {
  memberId: string;
  /** Cents in the transaction currency. Payers must sum to the transaction amount. */
  amount: Cents;
}

/**
 * kind "expense": something bought for some members, paid by one or more members.
 * kind "transfer": money given from one member to another to settle debts.
 *   A transfer has exactly one payer (who gives the money) and a split of mode
 *   "exact" with exactly one part (who receives it), both equal to `amount`.
 * kind "income": money received by the group (e.g. a refund) that is shared out:
 *   `payers` lists who physically received it, `split` who it belongs to.
 *   Its effect on balances is the exact opposite of an expense.
 */
export type TransactionKind = 'expense' | 'transfer' | 'income';

export interface Transaction {
  id: string;
  groupId: string;
  kind: TransactionKind;
  title: string;
  /** Category key from CATEGORIES (ignored for transfers, use "transfer"). */
  category: string;
  /** Total in minor units of `currency`. Always > 0. */
  amount: Cents;
  currency: CurrencyCode;
  /**
   * Exchange rate to the group currency: 1 unit of `currency` = `rate` units of
   * the group currency. Exactly 1 when currency === group currency.
   */
  rate: number;
  date: ISODate;
  payers: Payer[];
  split: Split;
  note: string;
  /** Attachment ids of receipt photos / PDFs ("tickets"). Max 10. */
  receipts: string[];
  /** Set on a recurring "template": the server generates copies when they fall due. */
  recurrence: Recurrence | null;
  /** On generated copies: id of the template they come from. */
  recurringFrom: string | null;
  /** Itemised breakdown, or null. */
  itemization: Itemization | null;
  /** Member who created / last edited it (from the X-Cuadra-Author header), or null. */
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

/** Body to create or replace a transaction (the server fills the rest). */
export type TransactionInput = Omit<
  Transaction,
  'id' | 'groupId' | 'createdAt' | 'updatedAt' | 'recurringFrom' | 'createdBy' | 'updatedBy'
>;

/** One entry of the group history ("Actividad"). */
export type ActivityKind =
  | 'group.create'
  | 'group.update'
  | 'group.archive'
  | 'group.restore'
  | 'member.add'
  | 'member.update'
  | 'member.delete'
  | 'tx.create'
  | 'tx.update'
  | 'tx.delete'
  | 'tx.recurring'
  | 'nudge'
  | 'ticket.add'
  | 'ticket.resolve'
  | 'ticket.discard'
  | 'chat.message';

export interface Activity {
  id: string;
  groupId: string;
  at: ISODateTime;
  kind: ActivityKind;
  /** Member who did it (X-Cuadra-Author), or null if unknown / the server (recurring). */
  authorId: string | null;
  /** Related transaction or member id, if any. */
  targetId: string | null;
  /** Human sentence in Spanish built by the server, e.g. "añadió «Cena» (45,00 €)". */
  summary: string;
}

/**
 * Ticket inbox ("Bandeja de tickets"): a receipt captured quickly (QR scan and/or photo)
 * that is not an expense yet. Someone — or Claude through the MCP — later says who paid
 * and for whom, which creates the transaction and marks the ticket "done".
 */
export type TicketStatus = 'pending' | 'done' | 'discarded';

export interface TicketQr {
  /** Seller tax id (NIF/CIF). */
  nif: string;
  /** Series + number printed on the ticket. */
  numserie: string;
  /** true = VERI*FACTU (the AEAT can match it). */
  verifiable: boolean;
  /** The AEAT URL read from the QR (opens the official check page). */
  url: string;
}

export interface Ticket {
  id: string;
  groupId: string;
  status: TicketStatus;
  /** Data read from the VERI*FACTU QR, if the ticket had one. */
  qr: TicketQr | null;
  /** Total in cents of `currency` (from the QR or typed), or null if unknown yet. */
  amount: Cents | null;
  currency: CurrencyCode;
  date: ISODate | null;
  /** Shop name as typed or learnt ("Mercadona"); '' if unknown. Max 80 chars. */
  merchant: string;
  /** Photo/PDF of the ticket (attachment id), or null. */
  attachmentId: string | null;
  note: string;
  /**
   * What the last resolved ticket of the same NIF in this group became (title and
   * category of its transaction), to prefill the expense. Computed by the server.
   */
  suggestion: { title: string; category: string } | null;
  /** Transaction created from it (status "done"). */
  transactionId: string | null;
  createdBy: string | null;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

/** Uploaded file (receipt photo/PDF or member photo). */
export interface Attachment {
  id: string;
  groupId: string;
  /** image/jpeg, image/png, image/webp, image/heic or application/pdf. */
  contentType: string;
  /** Bytes. Max 8 MB. */
  size: number;
  createdAt: ISODateTime;
}

/** Exchange rates: 1 unit of `base` = rates[X] units of X. */
export interface RatesTable {
  base: CurrencyCode;
  /** Date of the rates (YYYY-MM-DD), from the provider. */
  date: ISODate;
  rates: Record<CurrencyCode, number>;
}

/** Net position of a member in the group currency. Positive = others owe them. */
export interface Balance {
  memberId: string;
  /** Total this member paid for expenses (group currency, cents). */
  paid: Cents;
  /** Total this member consumed / owes as their share of expenses (group currency, cents). */
  share: Cents;
  /** paid - share, adjusted by transfers and incomes. Sum over all members is 0. */
  net: Cents;
}

/** A suggested payment to settle the group. */
export interface Debt {
  from: string;
  to: string;
  amount: Cents;
}

export interface Category {
  key: string;
  label: string;
  emoji: string;
  /** Optional colour for charts and chips ("#rrggbb"); custom categories always have one. */
  color?: string;
}

export const CATEGORIES: readonly Category[] = [
  { key: 'food', label: 'Comida', emoji: '🍽️' },
  { key: 'groceries', label: 'Supermercado', emoji: '🛒' },
  { key: 'drinks', label: 'Bebidas', emoji: '🍻' },
  { key: 'transport', label: 'Transporte', emoji: '🚕' },
  { key: 'fuel', label: 'Gasolina', emoji: '⛽' },
  { key: 'accommodation', label: 'Alojamiento', emoji: '🏨' },
  { key: 'tickets', label: 'Entradas', emoji: '🎟️' },
  { key: 'shopping', label: 'Compras', emoji: '🛍️' },
  { key: 'home', label: 'Casa', emoji: '🏠' },
  { key: 'utilities', label: 'Facturas', emoji: '💡' },
  { key: 'health', label: 'Salud', emoji: '💊' },
  { key: 'gifts', label: 'Regalos', emoji: '🎁' },
  { key: 'sport', label: 'Deporte', emoji: '⚽' },
  { key: 'other', label: 'Otros', emoji: '📦' },
  { key: 'transfer', label: 'Pago', emoji: '💸' },
] as const;

/** Currencies offered in pickers: code, minor-unit digits, display symbol. */
export interface CurrencyInfo {
  code: CurrencyCode;
  digits: number;
  symbol: string;
  name: string;
}

export const CURRENCIES: readonly CurrencyInfo[] = [
  { code: 'EUR', digits: 2, symbol: '€', name: 'Euro' },
  { code: 'USD', digits: 2, symbol: '$', name: 'Dólar estadounidense' },
  { code: 'GBP', digits: 2, symbol: '£', name: 'Libra esterlina' },
  { code: 'CHF', digits: 2, symbol: 'CHF', name: 'Franco suizo' },
  { code: 'MXN', digits: 2, symbol: '$', name: 'Peso mexicano' },
  { code: 'ARS', digits: 2, symbol: '$', name: 'Peso argentino' },
  { code: 'COP', digits: 2, symbol: '$', name: 'Peso colombiano' },
  { code: 'CLP', digits: 0, symbol: '$', name: 'Peso chileno' },
  { code: 'JPY', digits: 0, symbol: '¥', name: 'Yen' },
  { code: 'MAD', digits: 2, symbol: 'DH', name: 'Dírham marroquí' },
  { code: 'SEK', digits: 2, symbol: 'kr', name: 'Corona sueca' },
  { code: 'DKK', digits: 2, symbol: 'kr', name: 'Corona danesa' },
  { code: 'NOK', digits: 2, symbol: 'kr', name: 'Corona noruega' },
  { code: 'PLN', digits: 2, symbol: 'zł', name: 'Esloti' },
  { code: 'CZK', digits: 2, symbol: 'Kč', name: 'Corona checa' },
  { code: 'HUF', digits: 2, symbol: 'Ft', name: 'Forinto' },
  { code: 'TRY', digits: 2, symbol: '₺', name: 'Lira turca' },
  { code: 'BRL', digits: 2, symbol: 'R$', name: 'Real brasileño' },
] as const;

/** Palette the server cycles through when creating members. */
export const MEMBER_COLORS: readonly string[] = [
  '#e8590c', '#1c7ed6', '#2f9e44', '#ae3ec9', '#f08c00',
  '#0c8599', '#e64980', '#5c940d', '#4263eb', '#d6336c',
] as const;

// ============================================================================
// Assistant chat ("Asistente") and purchase memory
// ============================================================================

/**
 * Where a value in a draft comes from, shown as a badge in the confirmation form:
 * ticket = read from the photo/QR; memoria = inferred from past purchases (with probability);
 * usuario = said by the user in the chat; supuesto = assumed by the assistant (defaults);
 * falta = unknown, the user must fill it.
 */
export type DraftSource = 'ticket' | 'memoria' | 'usuario' | 'supuesto' | 'falta';

export interface DraftField {
  source: DraftSource;
  /** 0..1, for memoria/supuesto. */
  confidence?: number;
  /** Short Spanish explanation: "4 de las últimas 5 veces", "del ticket". */
  note?: string;
}

/** An expense proposed by the assistant, confirmed by the user in a form before saving. */
export interface ExpenseDraft {
  kind: 'expense' | 'income';
  title: string;
  merchant: string;
  category: string;
  date: ISODate | null;
  amount: Cents | null;
  currency: CurrencyCode;
  /** Single payer (null = unknown). */
  payerId: string | null;
  /** Lines with who shares each one (empty = no breakdown). */
  items: (ReceiptItem & { field?: DraftField })[];
  tax: Cents;
  tip: Cents;
  /** Members sharing the whole expense when there are no items. */
  memberIds: string[];
  note: string;
  /** Per top-level field: title, merchant, category, date, amount, payerId, memberIds. */
  fields: Record<string, DraftField>;
  /** Ticket of the inbox this draft comes from, if any. */
  ticketId: string | null;
  /** Receipt photos to attach. */
  attachmentIds: string[];
}

export type ChatStatus = 'pending' | 'answered' | 'error';

export interface ChatMessage {
  id: string;
  groupId: string;
  /** One conversation per member: the member id of whoever owns it. */
  conversationId: string;
  role: 'user' | 'assistant';
  /** Member who wrote it (user role), null for the assistant. */
  authorId: string | null;
  text: string;
  /** Photos/PDFs (attachment ids) sent with the message. */
  attachmentIds: string[];
  /** Assistant replies may carry one or more expense drafts to confirm. */
  drafts: ExpenseDraft[];
  /** User messages: pending until an assistant answers (or error). */
  status: ChatStatus;
  /** Assistant replies: the user message they answer. */
  replyTo: string | null;
  /** When a draft of this message was saved: the transaction ids created. */
  transactionIds: string[];
  createdAt: ISODateTime;
}

/** What the group usually pays for an item (from itemised expenses). */
export interface PriceMemory {
  /** Normalised key (lower case, no accents, no quantities): "pollo". */
  itemKey: string;
  /** Last title as written: "Pechuga de pollo 2 kg". */
  title: string;
  /** Shop (merchant name or NIF) or '' when unknown. */
  merchant: string;
  lastAmount: Cents;
  avgAmount: Cents;
  currency: CurrencyCode;
  /** Typical quantity/unit and price per unit (cents), when known. */
  qty: number | null;
  unit: string | null;
  unitPrice: Cents | null;
  count: number;
  lastDate: ISODate;
}

/** Who usually shares an item (optionally for a quantity range). */
export interface ParticipationPattern {
  itemKey: string;
  memberIds: string[];
  /** How many times this exact set shared it. */
  count: number;
  /** Times the item appeared in total (same quantity bucket when asked by quantity). */
  total: number;
  /** count / total. */
  probability: number;
}
