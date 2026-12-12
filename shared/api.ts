// HTTP API contract between the Cuadra app / MCP and the server. JSON unless stated.
// Base path: /api. Errors: HTTP 4xx/5xx with body ApiError.
//
// TOKENS & PERMISSIONS (no accounts, like Settle Up / Tricount links). v2.1: three levels.
//   Every group has three secret tokens; `:gid` in the routes below accepts any of them:
//   - owner token (administrador): everything;
//   - edit token: transactions and members, group name/emoji/colour/currency/categories/rates,
//     archive only when every balance is 0;
//   - read token: only GET routes (snapshot, activity, attachments, exports, events).
//   Owner-only: DELETE group; PATCH simplifyDebts, reminders, rotateReadToken, rotateEditToken,
//   archived:false (restore) and archived:true while debts remain -> 403 { error: "Solo el
//   administrador del grupo puede hacer esto" }. Writes with a read token -> 403 "Este enlace es de solo lectura".
//   Groups created before v2.1 ("legacy") treat the edit token as owner until the owner token is
//   first used (then the edit token becomes a normal edit token).
//   Snapshot: group.id === the token used; editToken + readToken present for owner/edit;
//   ownerToken only for owner. Transactions/activity carry groupId === the token used.
//   POST /api/groups answers with access "owner" (group.id = owner token).
//   Archived groups: every write except restore -> 409 "El grupo está archivado".
//
// SERVER KEY (personal server, CLI and MCP): when the server runs with CUADRA_TOKEN (or
//   CUADRA_TOKEN_FILE), a request with `Authorization: Bearer <that key>` acts as owner of EVERY
//   group: `:gid` may then also be the group's internal id (never accepted without the key), and
//   responses carry all three tokens. Without the env var the key mode is off. The key is compared
//   in constant time and never logged. It lets one masked credential (agent terminal) reach
//   every group: the group tokens travel in the URL and could not be masked.
// GET    /api/groups              (key only, else 401) -> ServerGroupSummary[] (all groups, newest activity first)
//
// IDEMPOTENCY: POST /transactions accepts `Idempotency-Key: <client id>`; repeating the same key
//   in the same group within 7 days returns the transaction already created (201) instead of a copy.
//
// AUTHOR: clients send `X-Cuadra-Author: <memberId>` (who I am in this group) on writes; the
//   server stores it in createdBy/updatedBy and in the activity log (ignored if not a member).
//
// GET    /api/health                                   -> { ok: true }
// GET    /api/rates?base=EUR[&date=YYYY-MM-DD]         -> RatesTable (live rates cached ~6 h, or the
//                                                         historic rates of that date; 502 { error } if the provider is down)
// POST   /api/groups                  CreateGroupBody  -> 201 GroupSnapshot
// GET    /api/groups/:gid                              -> GroupSnapshot (404 unknown). Also
//                                                         generates due recurring transactions first.
// PATCH  /api/groups/:gid             UpdateGroupBody  -> Group
// DELETE /api/groups/:gid                              -> 204 (also deletes its attachments)
// POST   /api/groups/:gid/members     AddMemberBody    -> 201 Member
// PATCH  /api/groups/:gid/members/:mid UpdateMemberBody -> Member
// DELETE /api/groups/:gid/members/:mid                 -> 204 (409 if used in any transaction: archive it instead)
// POST   /api/groups/:gid/transactions TransactionInput -> 201 Transaction (400 with details if invalid)
// PUT    /api/groups/:gid/transactions/:tid TransactionInput -> Transaction
// DELETE /api/groups/:gid/transactions/:tid            -> 204
// GET    /api/groups/:gid/activity?limit=100&before=<ISODateTime> -> ActivityPage (newest first)
// POST   /api/groups/:gid/attachments  (raw body, Content-Type image/jpeg|png|webp|heic or
//                                        application/pdf, max 8 MB)  -> 201 Attachment
// GET    /api/groups/:gid/attachments/:aid             -> the file bytes with its Content-Type
//                                                         (Cache-Control: private, max-age=31536000, immutable)
// DELETE /api/groups/:gid/attachments/:aid             -> 204
// POST   /api/groups/:gid/devices      RegisterDeviceBody -> 204 (push notifications for this group)
// DELETE /api/groups/:gid/devices/:token               -> 204
// POST   /api/groups/:gid/nudge        NudgeBody        -> 204 (push reminder to `to`'s devices;
//                                                         activity "nudge"; 429 if same pair < 12 h)
// TICKET INBOX ("Bandeja de tickets", see Ticket in types.ts):
// GET    /api/groups/:gid/tickets?status=pending|done|discarded|all (default pending)
//                                                    -> Ticket[] (newest first; read access ok)
// POST   /api/groups/:gid/tickets  CreateTicketBody -> 201 Ticket. When `qrText` is given the
//          server parses it with parseVerifactuQr (shared/verifactu.ts): 400 "Este QR no es de un
//          ticket" if invalid; amount/date come from the QR unless the body overrides them. A
//          ticket with the same NIF + numserie already in the group -> 409 { error: "Este ticket
//          ya está en el grupo", ticket: <existing Ticket> }. At least one of qrText, amount or
//          attachmentId is required. Activity 'ticket.add' + push to the other members.
// PATCH  /api/groups/:gid/tickets/:tid UpdateTicketBody -> Ticket. status "done" requires a
//          transactionId of this group; it also remembers NIF -> { title, category } of that
//          transaction for future suggestions. Activities 'ticket.resolve' / 'ticket.discard'.
// DELETE /api/groups/:gid/tickets/:tid                -> 204
// ASSISTANT CHAT (ChatMessage in types.ts). One conversation per member (conversationId = member id).
// GET    /api/groups/:gid/chat?conversation=<mid>&after=<ISODateTime>&limit=100 -> ChatMessage[] (oldest first)
// GET    /api/groups/:gid/chat/pending                 -> ChatMessage[] (user messages waiting for an
//          answer, all conversations, oldest first) — what an assistant (MCP / CLI / phone) polls.
// POST   /api/groups/:gid/chat  PostChatBody           -> 201 ChatMessage (role user, status pending).
//          Push to the author's own other devices is not needed; activity 'chat.message' is NOT recorded
//          (chat is private noise) — only version bump + SSE.
// POST   /api/groups/:gid/chat/:mid/reply ReplyChatBody -> 201 ChatMessage (role assistant); marks :mid
//          answered (or error when `error: true`). Push to the conversation owner's devices ("Cuadra: …").
// PATCH  /api/groups/:gid/chat/:mid  { transactionIds } -> ChatMessage (record what a draft became)
// PURCHASE MEMORY (from itemised expenses: every item of every expense/income in the group):
// GET    /api/groups/:gid/memory/prices?q=<text>&merchant=<name|nif>&limit=20 -> PriceMemory[]
// GET    /api/groups/:gid/memory/patterns?item=<text>&qty=<n>                 -> ParticipationPattern[]
//          (most probable first; with qty, only past purchases within ±25% of that quantity)
//          &author=<mid>: only expenses ADDED by that member (transaction.createdBy) — each member
//          has their own habits ("when Marta adds it, it's usually for Marta and Irene").
// POST   /api/groups/:gid/memory/suggest SuggestBody -> SuggestResult: for each item, the price memory
//          match and the participation patterns, plus overall payer/member suggestions for the merchant.
// GET    /api/groups/:gid/export.csv                   -> text/csv attachment
// GET    /api/groups/:gid/export.xlsx                  -> Excel workbook (sheets: Movimientos,
//                                                         Saldos, Pagos sugeridos, Por categoría, Por persona)
// GET    /api/groups/:gid/events                       -> text/event-stream (`event: version`)
//
// Every write bumps group.version and group.updatedAt and appends an Activity entry.
// Push notifications (Expo push service) go to the group's registered devices except the
// author's member, for: new/edited/deleted transactions, generated recurring transactions,
// nudges, and weekly automatic reminders (group.reminders) to members with net < 0.

import type {
  Access,
  Activity,
  Category,
  CurrencyCode,
  Group,
  TicketStatus,
  Transaction,
} from './types.ts';

export interface ApiError {
  error: string;
  /** Validation messages in Spanish, when the error is a 400. */
  details?: string[];
}

export interface GroupSnapshot {
  group: Group;
  /** What the token used for this request allows. */
  access: Access;
  /**
   * All transactions of the group, newest date first (ties: newest createdAt first).
   * Includes future-dated ones ("programados") and recurring templates.
   */
  transactions: Transaction[];
}

export interface CreateGroupBody {
  name: string;
  emoji?: string;
  /** "#rrggbb" (optional). */
  color?: string;
  currency: CurrencyCode;
  /** Names of the initial members (at least 1). */
  members: string[];
}

export interface UpdateGroupBody {
  name?: string;
  emoji?: string;
  /** Allowed only while the group has no transactions (else 409). */
  currency?: CurrencyCode;
  simplifyDebts?: boolean;
  reminders?: boolean;
  /** Archive / restore. Restoring is the only write allowed on an archived group. */
  archived?: boolean;
  /** Replaces the whole map. Values must be finite > 0; keys 3 upper-case letters ≠ group currency. */
  fixedRates?: Record<CurrencyCode, number>;
  /** Replaces the whole list (max 30). Keys must start with "c_"; label 1..30; color "#rrggbb". */
  customCategories?: Category[];
  /** true = generate a new read token (the old read link stops working). Owner only. */
  rotateReadToken?: boolean;
  /** true = generate a new edit token (old edit links stop working). Owner only. */
  rotateEditToken?: boolean;
  /** "#rrggbb". */
  color?: string;
}

export interface AddMemberBody {
  name: string;
  weight?: number;
}

export interface UpdateMemberBody {
  name?: string;
  archived?: boolean;
  weight?: number;
  paymentInfo?: string;
  /** Attachment id of the photo, or null to remove it. */
  photo?: string | null;
}

export interface ActivityPage {
  items: Activity[];
  /** Pass as `before` to get older entries, or null when there are no more. */
  next: string | null;
}

export interface RegisterDeviceBody {
  /** Expo push token, e.g. "ExponentPushToken[xxxx]". */
  token: string;
  /** Who this device is in the group (to skip their own changes), or null. */
  memberId: string | null;
  platform: 'ios' | 'android' | 'web';
}

export interface NudgeBody {
  /** The member who is owed (sender of the reminder). */
  from: string;
  /** The member who owes. */
  to: string;
  /** Amount owed in group cents (shown in the notification). */
  amount: number;
}

export interface CreateTicketBody {
  /** Raw text of the scanned QR (the AEAT URL). */
  qrText?: string;
  /** Cents; overrides the QR amount. */
  amount?: number;
  /** Defaults to the group currency. */
  currency?: CurrencyCode;
  /** "YYYY-MM-DD"; overrides the QR date. */
  date?: string;
  merchant?: string;
  /** Photo/PDF already uploaded with POST /attachments. */
  attachmentId?: string;
  note?: string;
}

export interface UpdateTicketBody {
  status?: TicketStatus;
  /** Required with status "done". */
  transactionId?: string | null;
  amount?: number | null;
  date?: string | null;
  merchant?: string;
  attachmentId?: string | null;
  note?: string;
}

/** One line of GET /api/groups (server key only). */
export interface ServerGroupSummary {
  /** Internal id: usable as :gid only together with the server key. */
  id: string;
  name: string;
  emoji: string;
  color?: string;
  currency: CurrencyCode;
  members: number;
  transactions: number;
  pendingTickets: number;
  archived: boolean;
  version: number;
  updatedAt: string;
}

export interface PostChatBody {
  /** Member who writes (must be a member; becomes conversationId). */
  authorId: string;
  text: string;
  attachmentIds?: string[];
}

export interface ReplyChatBody {
  text: string;
  drafts?: import('./types.ts').ExpenseDraft[];
  /** Mark the user message as failed (the assistant could not process it). */
  error?: boolean;
}

export interface SuggestBody {
  merchant?: string;
  /** Who is adding it (usually the conversation owner): enables the per-author statistics. */
  authorId?: string;
  items: { title: string; amount?: number; qty?: number; unit?: string }[];
}

export interface SuggestResult {
  items: {
    title: string;
    itemKey: string;
    qty: number | null;
    unit: string | null;
    price: import('./types.ts').PriceMemory | null;
    patterns: import('./types.ts').ParticipationPattern[];
  }[];
  /** Who usually pays at this merchant and with whom, most probable first. */
  payers: { memberId: string; count: number; probability: number }[];
  members: import('./types.ts').ParticipationPattern[];
  /**
   * The same statistics restricted to expenses added by `authorId` (createdBy), when given:
   * who they usually pay for and with whom, overall and at this merchant. Prefer these when
   * they have enough data (total ≥ 3); the form shows which one it used.
   */
  byAuthor: {
    payers: { memberId: string; count: number; probability: number }[];
    members: import('./types.ts').ParticipationPattern[];
    /** Per item, patterns of this author only (same order as `items`). */
    items: import('./types.ts').ParticipationPattern[][];
  } | null;
}
