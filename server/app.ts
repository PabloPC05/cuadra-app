// Cuadra HTTP app: REST + SSE on node:http, no frameworks.
// createApp() opens the database and returns a not-yet-listening http.Server.
//
// Every group route takes :gid, which is any of the three tokens (owner, edit, read).
// findGroupByToken resolves it once per request into { group, access, token }: read
// tokens may only GET (403 on writes), owner-only operations (deleting the group,
// restore, debt simplification, reminders, rotating links) answer 403 to edit tokens,
// and archived groups reject every write except a restore (409). Groups migrated from
// v2 have legacy_owner = 1: their edit token acts as owner until the owner token is
// used for the first time.
//
// MASKING: every response echoes the token that authenticated the request as group.id
// (and as transaction/activity/attachment groupId); the other tokens are included only
// as far as the access allows (read: none, edit: read + edit, owner: + owner). Writes
// take the author from X-Cuadra-Author, append an Activity entry with a Spanish summary
// and (for transactions, recurring copies, nudges and weekly reminders) send Expo pushes
// to the group's devices except the author's.
//
// SERVER KEY: with AppOptions.serverToken (`Authorization: Bearer <key>`, compared by
// sha256 + timingSafeEqual) a request is the owner of every group: :gid may also be the
// internal group id — never accepted without the key — responses echo :gid and carry all
// three tokens, and GET /api/groups lists every group. A wrong key is ignored (the app
// never sends the header) but throttled per address, so it cannot be brute-forced.

import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { GroupSnapshot } from '../shared/api.ts';
import {
  activeTransactions,
  categoryInfo,
  computeBalances,
  currencyInfo,
  formatMoney,
  groupStats,
  isISODate,
  normalizeItem,
  settlementPlan,
  splitAmount,
  toGroupCents,
  transactionsToCSV,
  validateTransaction,
} from '../shared/domain.ts';
import type {
  ActivityKind,
  Group,
  ISODate,
  Ticket,
  TicketStatus,
  Transaction,
  TransactionInput,
} from '../shared/types.ts';
import {
  archivedMemberSummary,
  groupUpdateSummary,
  memberSummary,
  nudgeSummary,
  recurringSummary,
  ticketAddSummary,
  ticketDiscardSummary,
  ticketDeleteSummary,
  ticketPushBody,
  ticketResolveSummary,
  ticketUpdateSummary,
  txSummary,
} from './activity.ts';
import type { AttachmentStore } from './attachments.ts';
import {
  MAX_ATTACHMENT_BYTES,
  createAttachmentStore,
  sniffContentType,
} from './attachments.ts';
import {
  IDEMPOTENCY_TTL_MS,
  addMember,
  appendActivity,
  attachmentInUse,
  countTransactions,
  createChatMessage,
  createGroup,
  createTicket,
  createTransaction,
  deleteAttachment,
  deleteDevice,
  deleteGroup,
  deleteMember,
  deleteTicket,
  deleteTransaction,
  findGroupByToken,
  findIdempotencyKey,
  findMember,
  findTicketByQr,
  getAttachment,
  getChatMessage,
  getGroupRecord,
  getSnapshot,
  getTicket,
  getTransaction,
  insertAttachment,
  listChatMessages,
  listGroupSummaries,
  lastNudgeAt,
  listActivity,
  listPendingChatMessages,
  listTicketMerchants,
  listTickets,
  listTransactions,
  memberInUse,
  newId,
  openDatabase,
  recordNudge,
  replyToChatMessage,
  replaceTransaction,
  rotateEditToken,
  rotateReadToken,
  touchGroup,
  updateChatTransactions,
  updateGroup,
  updateMember,
  updateTicket,
  upsertDevice,
  upsertMerchant,
} from './db.ts';
import type { GroupRecord } from './db.ts';
import type { PushService } from './push.ts';
import { createPushService } from './push.ts';
import type { RatesService } from './rates.ts';
import { createRatesService } from './rates.ts';
import { participationPatterns, priceMemory, purchaseRecords, suggest } from './memory.ts';
import { generateAllDueRecurring, generateDueRecurring } from './recurring.ts';
import { sendWeeklyReminders } from './reminders.ts';
import { sendGroupPush, withAuthorName } from './notify.ts';
import {
  HttpError,
  SECURITY_HEADERS,
  clientIp,
  createRateLimiter,
  readBody,
  readJson,
  sendError,
  sendJson,
  sendNoContent,
  sendPreflight,
} from './http-utils.ts';
import { createEventHub } from './sse.ts';
import { createStaticHandler } from './static.ts';
import {
  parseAddMember,
  parseCreateGroup,
  parseChatTransactions,
  parseCreateTicket,
  parseNudge,
  parsePostChat,
  parseRegisterDevice,
  parseReplyChat,
  parseSuggest,
  parseTransactionInput,
  parseUpdateGroup,
  parseUpdateMember,
  parseUpdateTicket,
} from './validators.ts';
import type { CellValue, Sheet } from './xlsx.ts';
import { buildXlsx, excelDate } from './xlsx.ts';

export interface AppOptions {
  /** Directory that holds cuadra.db; created when missing. */
  dataDir: string;
  /** Built app directory. When omitted, non-API routes answer 404 JSON. */
  staticDir?: string;
  /** Clock used for "today" and activity timestamps; injected by tests. */
  now?: () => Date;
  /** Rates provider; defaults to the live Frankfurter service. */
  ratesService?: RatesService;
  /** Expo push sender; defaults to the live service (null disables pushes in tests). */
  pushService?: PushService | null;
  /** Attachment bytes store; defaults to <dataDir>/attachments. */
  attachmentStore?: AttachmentStore;
  /**
   * Remote MCP endpoint (Streamable HTTP) mounted at /mcp, e.g. mcp/http.ts
   * createMcpHttpHandler(...). It does its own bearer-token check.
   */
  mcpHandler?: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  /**
   * Server key (`CUADRA_TOKEN`): a request carrying `Authorization: Bearer <key>` acts as
   * owner of every group, may use an internal group id as :gid and may list the groups.
   * Off when omitted; never logged nor echoed.
   */
  serverToken?: string;
}

const GROUPS_PER_HOUR = 30;
/** Wrong server keys allowed per IP and hour before answering 429 (brute-force guard). */
const BAD_KEYS_PER_HOUR = 30;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const NUDGE_WINDOW_MS = 12 * HOUR_MS;
const PING_INTERVAL_MS = 25 * 1000;
const OWNER_ONLY_ERROR = 'Solo el administrador del grupo puede hacer esto';
const READ_ONLY_ERROR = 'Este enlace es de solo lectura';
/** Idempotency-Key: opaque client id, at most 100 url-safe characters. */
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{1,100}$/;
const ACTIVITY_LIMIT_DEFAULT = 100;
const ACTIVITY_LIMIT_MAX = 200;
const CHAT_LIMIT_DEFAULT = 100;
const CHAT_LIMIT_MAX = 200;
/** The push of an assistant reply carries only the beginning of the answer. */
const CHAT_PUSH_MAX = 120;
const MEMORY_PRICE_LIMIT_DEFAULT = 20;
const MEMORY_PRICE_LIMIT_MAX = 100;
const TICKET_DUPLICATE_ERROR = 'Este ticket ya está en el grupo';
const XLSX_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `Authorization: Bearer <key>`; the scheme is case-insensitive, like HTTP says. */
const BEARER_RE = /^bearer[ \t]+([^\s]+)[ \t]*$/i;

function digestOf(secret: string): Buffer {
  return createHash('sha256').update(secret, 'utf8').digest();
}

/** Constant-time comparison of a secret and the sha256 digest of the expected one. */
function sameSecret(candidate: string, expected: Buffer): boolean {
  return timingSafeEqual(digestOf(candidate), expected);
}

export function createApp(options: AppOptions): Server {
  const db = openDatabase(options.dataDir);
  const hub = createEventHub();
  const rateLimiter = createRateLimiter(GROUPS_PER_HOUR, HOUR_MS);
  const badKeyLimiter = createRateLimiter(BAD_KEYS_PER_HOUR, HOUR_MS);
  const staticHandler = options.staticDir ? createStaticHandler(options.staticDir) : null;
  const clock = options.now ?? (() => new Date());
  const ratesService = options.ratesService ?? createRatesService();

  // Server key mode: the key itself is never kept, only its digest.
  const serverKey = options.serverToken ? digestOf(options.serverToken) : null;

  // Both the attachment store and the push service are created on first use: the server
  // must start even when the push endpoint or the attachments folder is not usable.
  let store: AttachmentStore | null = options.attachmentStore ?? null;
  function attachmentStore(): AttachmentStore {
    if (!store) store = createAttachmentStore(options.dataDir);
    return store;
  }

  let pushClient: PushService | null = options.pushService ?? null;
  let pushResolved = options.pushService !== undefined;
  function push(): PushService | null {
    if (pushResolved) return pushClient;
    pushResolved = true;
    try {
      pushClient = createPushService();
    } catch (error) {
      console.warn('[cuadra] notificaciones push desactivadas:', messageOf(error));
      pushClient = null;
    }
    return pushClient;
  }

  function today(): ISODate {
    return clock().toISOString().slice(0, 10);
  }

  // ------------------------------------------------------- tokens & permissions

  /**
   * Per-request authentication kind, set once in route() so a wrong key is counted once
   * and no handler has to look at the headers again.
   */
  const keyRequests = new WeakMap<IncomingMessage, boolean>();

  function isKeyAuth(req: IncomingMessage): boolean {
    return keyRequests.get(req) === true;
  }

  /**
   * True when the request carries the server key (`Authorization: Bearer <CUADRA_TOKEN>`).
   * A wrong key is not an error by itself: the app never sends this header, so the request
   * continues as a plain token request. Repeated wrong keys from one address are throttled.
   */
  function keyAuthFor(req: IncomingMessage): boolean {
    if (serverKey === null) return false;
    const header = req.headers.authorization;
    const value = Array.isArray(header) ? header[0] : header;
    if (typeof value !== 'string') return false;
    const match = BEARER_RE.exec(value);
    if (match === null) return false;
    const candidate = match[1] as string;
    if (sameSecret(candidate, serverKey)) return true;
    if (!badKeyLimiter.check(clientIp(req))) {
      throw new HttpError(
        429,
        'Demasiadas llaves del servidor incorrectas desde esta conexión. Inténtalo más tarde.',
      );
    }
    return false;
  }

  /** With the server key, `:gid` may also be the internal id; access is always owner. */
  function serverKeyGroup(gid: string): GroupRecord | null {
    const byToken = findGroupByToken(db, gid);
    if (byToken) return { ...byToken, access: 'owner', token: gid };
    const byId = getGroupRecord(db, gid);
    return byId ? { ...byId, token: gid } : null;
  }

  function resolveGroup(req: IncomingMessage, gid: string): GroupRecord {
    const record = isKeyAuth(req) ? serverKeyGroup(gid) : findGroupByToken(db, gid);
    if (!record) throw new HttpError(404, 'Grupo no encontrado');
    return record;
  }

  function assertEditable(record: GroupRecord): void {
    if (record.access === 'read') {
      throw new HttpError(403, READ_ONLY_ERROR);
    }
  }

  function assertOwner(record: GroupRecord): void {
    if (record.access !== 'owner') {
      throw new HttpError(403, OWNER_ONLY_ERROR);
    }
  }

  function assertWritable(record: GroupRecord): void {
    assertEditable(record);
    if (record.group.archived) throw new HttpError(409, 'El grupo está archivado');
  }

  /** Re-read a record after a mutation so the response carries the current tokens. */
  function refreshedRecord(record: GroupRecord): GroupRecord {
    const fresh = getGroupRecord(db, record.group.id);
    if (fresh === null) return record;
    return { ...fresh, access: record.access, token: record.token };
  }

  function authorOf(req: IncomingMessage, group: Group): string | null {
    const header = req.headers['x-cuadra-author'];
    const value = Array.isArray(header) ? header[0] : header;
    if (typeof value !== 'string' || value === '') return null;
    return group.members.some((member) => member.id === value) ? value : null;
  }

  /**
   * The group as the caller may see it: `id` is always the token of this request and the
   * other tokens appear only as far as the access allows, so a response never carries a
   * stronger secret than the one it was asked with.
   */
  function visibleGroup(group: Group, record: GroupRecord): Group {
    const visible: Group = { ...group, id: record.token };
    if (record.access !== 'read') {
      visible.readToken = record.readToken;
      visible.editToken = record.editToken;
    }
    if (record.access === 'owner') visible.ownerToken = record.ownerToken;
    return visible;
  }

  /** Transactions and activity echo the token of the request as their groupId. */
  function withGroupToken<T extends { groupId: string }>(item: T, record: GroupRecord): T {
    return { ...item, groupId: record.token };
  }

  function snapshotFor(record: GroupRecord): GroupSnapshot {
    const snapshot = getSnapshot(db, record.group.id);
    if (!snapshot) throw new HttpError(404, 'Grupo no encontrado');
    return {
      group: visibleGroup(snapshot.group, record),
      access: record.access,
      transactions: snapshot.transactions.map((tx) => withGroupToken(tx, record)),
    };
  }

  function methodNotAllowed(res: ServerResponse, allowed: string): void {
    sendError(res, 405, 'Método no permitido', [`Métodos admitidos: ${allowed}`]);
  }

  /** True when the request was already answered with 405 (only GET/HEAD are read-safe). */
  function ensureReadMethod(res: ServerResponse, req: IncomingMessage): boolean {
    if (req.method === 'GET' || req.method === 'HEAD') return false;
    methodNotAllowed(res, 'GET');
    return true;
  }

  // ---------------------------------------------------------------- activity

  function record(
    groupId: string,
    kind: ActivityKind,
    authorId: string | null,
    targetId: string | null,
    summary: string,
  ): void {
    appendActivity(db, groupId, {
      kind,
      authorId,
      targetId,
      summary,
      at: clock().toISOString(),
    });
  }

  // -------------------------------------------------------------------- push

  async function pushTransaction(
    group: Group,
    author: string | null,
    summary: string,
    txId: string,
  ): Promise<void> {
    const pushService = push();
    if (!pushService) return;
    const authorName = author === null ? null : (findMember(db, group.id, author)?.name ?? null);
    await sendGroupPush(db, pushService, group, {
      body: withAuthorName(authorName, summary),
      data: { groupId: group.id, txId },
      skipMemberId: author,
    });
  }

  async function pushRecurring(group: Group, created: Transaction[]): Promise<void> {
    const pushService = push();
    if (!pushService) return;
    for (const transaction of created) {
      await sendGroupPush(db, pushService, group, {
        body: recurringSummary(transaction),
        data: { groupId: group.id, txId: transaction.id },
      });
    }
  }

  /** "Irene subió un ticket de 44,70 € a la bandeja" to everyone but the author. */
  async function pushTicket(group: Group, author: string | null, ticket: Ticket): Promise<void> {
    const pushService = push();
    if (!pushService) return;
    const authorName = author === null ? null : (findMember(db, group.id, author)?.name ?? null);
    await sendGroupPush(db, pushService, group, {
      body: withAuthorName(authorName, ticketPushBody(ticket)),
      data: { ticketId: ticket.id },
      skipMemberId: author,
    });
  }

  // ---------------------------------------------------------------- handlers

  async function handleHealth(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
    sendJson(res, 200, { ok: true });
  }

  async function handleRates(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> {
    if (ensureReadMethod(res, req)) return;
    const base = url.searchParams.get('base') ?? 'EUR';
    if (!/^[A-Z]{3}$/.test(base)) {
      throw new HttpError(400, 'La moneda base debe ser un código de 3 letras mayúsculas');
    }
    // Historic rates: a real calendar date that is not in the future.
    const date = url.searchParams.get('date');
    if (date !== null) {
      if (!isISODate(date)) {
        throw new HttpError(400, 'La fecha debe ser una fecha real con el formato AAAA-MM-DD');
      }
      if (date > today()) {
        throw new HttpError(400, 'No hay tipos de cambio para una fecha futura');
      }
    }
    try {
      const table = await ratesService.getRates(base, date ?? undefined);
      sendJson(res, 200, table);
    } catch (error) {
      throw new HttpError(502, messageOf(error));
    }
  }

  /**
   * GET /api/groups: every group of this server with its counts, newest activity first.
   * Only the server key reaches it: the list carries internal ids and all group names.
   */
  function handleListGroups(req: IncomingMessage, res: ServerResponse): void {
    if (!isKeyAuth(req)) {
      throw new HttpError(401, 'Hace falta la llave del servidor');
    }
    sendJson(res, 200, listGroupSummaries(db));
  }

  async function handleCreateGroup(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
    if (!rateLimiter.check(clientIp(req))) {
      throw new HttpError(429, 'Demasiados grupos creados desde esta conexión. Inténtalo más tarde.');
    }
    const input = parseCreateGroup(await readJson(req));
    // The creator is the owner: the snapshot comes back with the owner token as group.id.
    const created = createGroup(db, input);
    record(
      created.group.id,
      'group.create',
      null,
      null,
      `creó el grupo «${created.group.name}»`,
    );
    sendJson(res, 201, snapshotFor(created));
  }

  async function handleGroup(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
  ): Promise<void> {
    const resolved = resolveGroup(req, groupId);

    if (req.method === 'GET') {
      const generated = generateDueRecurring(db, resolved.group.id, today());
      if (generated.created.length > 0) {
        hub.publish(resolved.group.id, generated.version);
        await pushRecurring(resolved.group, generated.created);
      }
      sendJson(res, 200, snapshotFor(resolved));
      return;
    }

    if (req.method === 'PATCH') {
      assertEditable(resolved);
      const before = resolved.group;
      const patch = parseUpdateGroup(await readJson(req));
      if (before.archived && patch.archived !== false) {
        throw new HttpError(409, 'El grupo está archivado');
      }
      // Restoring and the group-wide switches belong to the owner.
      const restoring = patch.archived === false && before.archived;
      if (restoring) assertOwner(resolved);
      if (patch.simplifyDebts !== undefined || patch.reminders !== undefined) {
        assertOwner(resolved);
      }
      if (patch.rotateReadToken || patch.rotateEditToken) assertOwner(resolved);
      // Whoever can edit may archive, but only a settled group: nobody should close a
      // group with money still owed (the owner can, to force it through).
      if (patch.archived === true && !before.archived && resolved.access === 'edit') {
        const active = activeTransactions(listTransactions(db, before.id), today());
        if (computeBalances(before, active).some((balance) => balance.net !== 0)) {
          throw new HttpError(403, OWNER_ONLY_ERROR);
        }
      }
      if (patch.archived === before.archived) delete patch.archived;
      if (
        patch.currency !== undefined &&
        patch.currency !== before.currency &&
        countTransactions(db, before.id) > 0
      ) {
        throw new HttpError(
          409,
          'No se puede cambiar la moneda de un grupo que ya tiene movimientos',
        );
      }
      const effectiveCurrency = patch.currency ?? before.currency;
      if (patch.fixedRates) {
        for (const code of Object.keys(patch.fixedRates)) {
          if (code === effectiveCurrency) {
            throw new HttpError(400, 'Datos no válidos', [
              `No hace falta un cambio fijo para ${code}: es la moneda del grupo`,
            ]);
          }
        }
      }

      if (Object.keys(patch).length === 0) {
        // Nothing changes (e.g. archived:false on an open group): no version, no activity.
        sendJson(res, 200, visibleGroup(before, resolved));
        return;
      }

      const updated = updateGroup(db, before.id, patch);
      if (!updated) throw new HttpError(404, 'Grupo no encontrado');
      let group = updated.group;
      let version = updated.version;
      if (patch.rotateReadToken) {
        const rotated = rotateReadToken(db, before.id);
        if (!rotated) throw new HttpError(404, 'Grupo no encontrado');
        group = rotated.group;
        version = rotated.version;
      }
      if (patch.rotateEditToken) {
        const rotated = rotateEditToken(db, before.id);
        if (!rotated) throw new HttpError(404, 'Grupo no encontrado');
        group = rotated.group;
        version = rotated.version;
      }
      hub.publish(before.id, version);
      const summary = groupUpdateSummary(before, group, patch);
      record(before.id, summary.kind, authorOf(req, group), null, summary.summary);
      // The tokens may have just changed: re-read them, keep the access of this request.
      const responseRecord = refreshedRecord(resolved);
      sendJson(res, 200, visibleGroup(responseRecord.group, responseRecord));
      return;
    }

    if (req.method === 'DELETE') {
      assertEditable(resolved);
      assertOwner(resolved);
      if (!deleteGroup(db, resolved.group.id)) throw new HttpError(404, 'Grupo no encontrado');
      try {
        attachmentStore().removeGroup(resolved.group.id);
      } catch (error) {
        console.error('[cuadra] no se pudo borrar la carpeta de adjuntos:', messageOf(error));
      }
      sendNoContent(res);
      return;
    }

    methodNotAllowed(res, 'GET, PATCH, DELETE');
  }

  async function handleAddMember(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
  ): Promise<void> {
    if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
    const resolved = resolveGroup(req, groupId);
    assertWritable(resolved);
    const input = parseAddMember(await readJson(req));
    const result = addMember(db, resolved.group.id, input);
    if (!result) throw new HttpError(404, 'Grupo no encontrado');
    hub.publish(resolved.group.id, result.version);
    record(
      resolved.group.id,
      'member.add',
      authorOf(req, resolved.group),
      result.member.id,
      memberSummary(result.member, 'add'),
    );
    sendJson(res, 201, result.member);
  }

  async function handleMember(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
    memberId: string,
  ): Promise<void> {
    const resolved = resolveGroup(req, groupId);
    const group = resolved.group;
    if (req.method !== 'PATCH' && req.method !== 'DELETE') {
      methodNotAllowed(res, 'PATCH, DELETE');
      return;
    }
    assertWritable(resolved);
    const member = findMember(db, group.id, memberId);
    if (!member) throw new HttpError(404, 'Miembro no encontrado');

    if (req.method === 'PATCH') {
      const patch = parseUpdateMember(await readJson(req));
      if (patch.photo !== undefined && patch.photo !== null) {
        if (!getAttachment(db, group.id, patch.photo)) {
          throw new HttpError(400, 'Datos no válidos', ['La foto debe ser un adjunto del grupo']);
        }
      }
      const result = updateMember(db, group.id, memberId, patch);
      if (!result) throw new HttpError(404, 'Miembro no encontrado');
      hub.publish(group.id, result.version);
      const summary =
        patch.archived !== undefined && patch.archived !== member.archived
          ? archivedMemberSummary(result.member)
          : memberSummary(result.member, 'update');
      record(group.id, 'member.update', authorOf(req, group), result.member.id, summary);
      sendJson(res, 200, result.member);
      return;
    }

    if (req.method === 'DELETE') {
      if (memberInUse(db, group.id, memberId)) {
        throw new HttpError(
          409,
          'Este miembro aparece en movimientos: archívalo en lugar de eliminarlo',
        );
      }
      const version = deleteMember(db, group.id, memberId);
      if (version === null) throw new HttpError(404, 'Miembro no encontrado');
      hub.publish(group.id, version);
      record(group.id, 'member.delete', authorOf(req, group), memberId, memberSummary(member, 'delete'));
      sendNoContent(res);
      return;
    }

    methodNotAllowed(res, 'PATCH, DELETE');
  }

  function readValidTransaction(body: unknown, group: Group): TransactionInput {
    const parsed = parseTransactionInput(body);
    const errors = validateTransaction(parsed, group);
    for (const receiptId of parsed.receipts) {
      if (!getAttachment(db, group.id, receiptId)) {
        errors.push('Algún ticket no pertenece al grupo.');
        break;
      }
    }
    if (errors.length > 0) {
      throw new HttpError(400, 'Transacción no válida', [...new Set(errors)]);
    }
    return parsed;
  }

  /** Idempotency-Key header: null when absent or empty, 400 when it cannot be honoured. */
  function idempotencyKeyOf(req: IncomingMessage): string | null {
    const header = req.headers['idempotency-key'];
    const value = Array.isArray(header) ? header[0] : header;
    if (value === undefined || value === '') return null;
    if (typeof value !== 'string' || !IDEMPOTENCY_KEY_RE.test(value)) {
      throw new HttpError(400, 'Datos no válidos', [
        'La cabecera Idempotency-Key debe tener de 1 a 100 caracteres A-Z, a-z, 0-9, «_» o «-»',
      ]);
    }
    return value;
  }

  async function handleTransactions(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
  ): Promise<void> {
    if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
    const resolved = resolveGroup(req, groupId);
    assertWritable(resolved);
    const group = resolved.group;
    const author = authorOf(req, group);
    const key = idempotencyKeyOf(req);
    if (key !== null) {
      // A retry of a create we already did: same transaction, no new activity nor push.
      const hit = findIdempotencyKey(
        db,
        group.id,
        key,
        new Date(clock().getTime() - IDEMPOTENCY_TTL_MS).toISOString(),
      );
      if (hit !== null) {
        const existing = getTransaction(db, group.id, hit.transactionId);
        if (existing !== null) {
          sendJson(res, 201, withGroupToken(existing, resolved));
          return;
        }
      }
    }
    const input = readValidTransaction(await readJson(req), group);
    const result = createTransaction(db, group.id, input, author, key);
    if (!result) throw new HttpError(404, 'Grupo no encontrado');
    hub.publish(group.id, result.version);
    const summary = txSummary(result.transaction, group, 'create');
    record(group.id, 'tx.create', author, result.transaction.id, summary);
    await pushTransaction(group, author, summary, result.transaction.id);
    sendJson(res, 201, withGroupToken(result.transaction, resolved));
  }

  async function handleTransaction(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
    transactionId: string,
  ): Promise<void> {
    const resolved = resolveGroup(req, groupId);
    const group = resolved.group;
    if (req.method === 'PUT' || req.method === 'DELETE') assertWritable(resolved);
    const existing = getTransaction(db, group.id, transactionId);
    if (!existing) throw new HttpError(404, 'Movimiento no encontrado');

    if (req.method === 'PUT') {
      const author = authorOf(req, group);
      const input = readValidTransaction(await readJson(req), group);
      const result = replaceTransaction(db, group.id, transactionId, input, author);
      if (!result) throw new HttpError(404, 'Movimiento no encontrado');
      hub.publish(group.id, result.version);
      const summary = txSummary(result.transaction, group, 'update');
      record(group.id, 'tx.update', author, transactionId, summary);
      await pushTransaction(group, author, summary, transactionId);
      sendJson(res, 200, withGroupToken(result.transaction, resolved));
      return;
    }

    if (req.method === 'DELETE') {
      const author = authorOf(req, group);
      const version = deleteTransaction(db, group.id, transactionId);
      if (version === null) throw new HttpError(404, 'Movimiento no encontrado');
      hub.publish(group.id, version);
      const summary = txSummary(existing, group, 'delete');
      record(group.id, 'tx.delete', author, transactionId, summary);
      await pushTransaction(group, author, summary, transactionId);
      sendNoContent(res);
      return;
    }

    methodNotAllowed(res, 'PUT, DELETE');
  }

  function handleActivity(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
    url: URL,
  ): void {
    if (ensureReadMethod(res, req)) return;
    const resolved = resolveGroup(req, groupId);
    const limitRaw = url.searchParams.get('limit');
    let limit = ACTIVITY_LIMIT_DEFAULT;
    if (limitRaw !== null) {
      const parsed = Number(limitRaw);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > ACTIVITY_LIMIT_MAX) {
        throw new HttpError(400, `El límite debe estar entre 1 y ${ACTIVITY_LIMIT_MAX}`);
      }
      limit = parsed;
    }
    const before = url.searchParams.get('before');
    if (before !== null && Number.isNaN(Date.parse(before))) {
      throw new HttpError(400, 'El cursor «before» debe ser una fecha ISO');
    }
    const page = listActivity(db, resolved.group.id, limit, before);
    sendJson(res, 200, {
      items: page.items.map((item) => withGroupToken(item, resolved)),
      next: page.next,
    });
  }

  // -------------------------------------------------------------- attachments

  async function handleAttachmentUpload(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
  ): Promise<void> {
    if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
    const resolved = resolveGroup(req, groupId);
    assertWritable(resolved);
    const declared = req.headers['content-type'];
    const bytes = await readBody(
      req,
      MAX_ATTACHMENT_BYTES,
      'El archivo es demasiado grande (máximo 8 MB)',
    );
    if (bytes.length === 0) throw new HttpError(400, 'El archivo está vacío');
    const contentType = sniffContentType(
      Array.isArray(declared) ? declared[0] : declared,
      bytes,
    );
    if (contentType === null) {
      throw new HttpError(
        400,
        'Formato no admitido: usa una imagen JPEG, PNG, WEBP o HEIC, o un PDF',
      );
    }
    const attachmentId = newId(9);
    const store = attachmentStore();
    store.save(resolved.group.id, attachmentId, bytes);
    const attachment = insertAttachment(db, resolved.group.id, {
      id: attachmentId,
      contentType,
      size: bytes.length,
    });
    sendJson(res, 201, withGroupToken(attachment, resolved));
  }

  function handleAttachment(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
    attachmentId: string,
  ): void {
    if (req.method === 'GET' || req.method === 'HEAD') {
      const resolved = resolveGroup(req, groupId);
      const attachment = getAttachment(db, resolved.group.id, attachmentId);
      if (!attachment) throw new HttpError(404, 'Adjunto no encontrado');
      const bytes = attachmentStore().read(resolved.group.id, attachmentId);
      if (!bytes) throw new HttpError(404, 'Adjunto no encontrado');
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': attachment.contentType,
        'Content-Length': String(bytes.length),
        'Cache-Control': 'private, max-age=31536000, immutable',
        'Content-Disposition': `inline; filename="${attachment.id}"`,
      });
      res.end(req.method === 'HEAD' ? undefined : bytes);
      return;
    }

    if (req.method === 'DELETE') {
      const resolved = resolveGroup(req, groupId);
      assertWritable(resolved);
      const attachment = getAttachment(db, resolved.group.id, attachmentId);
      if (!attachment) throw new HttpError(404, 'Adjunto no encontrado');
      if (attachmentInUse(db, resolved.group.id, attachmentId)) {
        throw new HttpError(
          409,
          'El adjunto se usa en un movimiento, en un ticket o en una foto de perfil',
        );
      }
      deleteAttachment(db, resolved.group.id, attachmentId);
      try {
        attachmentStore().remove(resolved.group.id, attachmentId);
      } catch (error) {
        console.error('[cuadra] no se pudo borrar el adjunto:', messageOf(error));
      }
      sendNoContent(res);
      return;
    }

    methodNotAllowed(res, 'GET, DELETE');
  }

  // ------------------------------------------------------------------ devices

  async function handleRegisterDevice(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
  ): Promise<void> {
    if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
    // Read-only viewers may also receive notifications: registering a device does not
    // change the group, so any valid link is enough.
    const resolved = resolveGroup(req, groupId);
    const input = parseRegisterDevice(await readJson(req));
    if (input.memberId !== null && !findMember(db, resolved.group.id, input.memberId)) {
      throw new HttpError(400, 'Datos no válidos', ['Ese miembro no pertenece al grupo']);
    }
    upsertDevice(db, resolved.group.id, { ...input, link: groupId });
    sendNoContent(res);
  }

  async function handleUnregisterDevice(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
    token: string,
  ): Promise<void> {
    if (req.method !== 'DELETE') return methodNotAllowed(res, 'DELETE');
    const resolved = resolveGroup(req, groupId);
    deleteDevice(db, resolved.group.id, token);
    sendNoContent(res);
  }

  // -------------------------------------------------------------------- nudge

  async function handleNudge(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
  ): Promise<void> {
    if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
    const resolved = resolveGroup(req, groupId);
    assertWritable(resolved);
    const group = resolved.group;
    const input = parseNudge(await readJson(req));
    const from = findMember(db, group.id, input.from);
    const to = findMember(db, group.id, input.to);
    if (!from || !to) {
      throw new HttpError(400, 'Datos no válidos', ['Los dos miembros deben pertenecer al grupo']);
    }

    const at = clock().toISOString();
    const last = lastNudgeAt(db, group.id, input.from, input.to);
    if (last !== null && Date.parse(at) - Date.parse(last) < NUDGE_WINDOW_MS) {
      throw new HttpError(
        429,
        'Ya le has recordado esta deuda hace menos de 12 horas',
      );
    }

    recordNudge(db, group.id, input.from, input.to, at);
    const version = touchGroup(db, group.id);
    hub.publish(group.id, version);
    const summary = nudgeSummary(group, input.from, input.to, input.amount);
    appendActivity(db, group.id, {
      kind: 'nudge',
      authorId: input.from,
      targetId: input.to,
      summary,
      at,
    });

    const pushService = push();
    if (pushService) {
      await sendGroupPush(db, pushService, group, {
        body: `${from.name} te recuerda que le debes ${formatMoney(input.amount, group.currency)} en «${group.name}»`,
        data: { groupId: group.id },
        onlyMemberIds: [input.to],
      });
    }
    sendNoContent(res);
  }

  // ------------------------------------------------------------------ tickets

  /** `status` query of GET /tickets: pending (default), done, discarded or all (null). */
  function parseTicketStatus(url: URL): TicketStatus | null {
    const raw = url.searchParams.get('status');
    if (raw === null || raw === 'pending') return 'pending';
    if (raw === 'all') return null;
    if (raw === 'done' || raw === 'discarded') return raw;
    throw new HttpError(400, 'El estado debe ser «pending», «done», «discarded» o «all»');
  }

  async function handleTickets(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
    url: URL,
  ): Promise<void> {
    const resolved = resolveGroup(req, groupId);
    const group = resolved.group;

    if (req.method === 'GET') {
      const tickets = listTickets(db, group.id, parseTicketStatus(url));
      sendJson(res, 200, tickets.map((ticket) => withGroupToken(ticket, resolved)));
      return;
    }

    if (req.method === 'POST') {
      assertWritable(resolved);
      const author = authorOf(req, group);
      const input = parseCreateTicket(await readJson(req));
      if (input.attachmentId !== null && !getAttachment(db, group.id, input.attachmentId)) {
        throw new HttpError(400, 'Datos no válidos', ['La foto debe ser un adjunto del grupo']);
      }
      if (input.qr !== null) {
        // Scanning the same QR twice is not a new ticket: answer with the one we have.
        const existing = findTicketByQr(db, group.id, input.qr.nif, input.qr.numserie);
        if (existing !== null) {
          sendJson(res, 409, {
            error: TICKET_DUPLICATE_ERROR,
            ticket: withGroupToken(existing, resolved),
          });
          return;
        }
      }
      const result = createTicket(
        db,
        group.id,
        {
          qr: input.qr,
          amount: input.amount,
          // VERI*FACTU tickets are Spanish: their QR amount is always in euros.
          currency: input.currency ?? (input.qr !== null ? 'EUR' : group.currency),
          date: input.date,
          merchant: input.merchant,
          attachmentId: input.attachmentId,
          note: input.note,
        },
        author,
      );
      if (!result) throw new HttpError(404, 'Grupo no encontrado');
      hub.publish(group.id, result.version);
      record(group.id, 'ticket.add', author, result.ticket.id, ticketAddSummary(result.ticket));
      await pushTicket(group, author, result.ticket);
      sendJson(res, 201, withGroupToken(result.ticket, resolved));
      return;
    }

    methodNotAllowed(res, 'GET, POST');
  }

  async function handleTicket(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
    ticketId: string,
  ): Promise<void> {
    const resolved = resolveGroup(req, groupId);
    const group = resolved.group;
    if (req.method !== 'PATCH' && req.method !== 'DELETE') {
      methodNotAllowed(res, 'PATCH, DELETE');
      return;
    }
    assertWritable(resolved);
    const existing = getTicket(db, group.id, ticketId);
    if (!existing) throw new HttpError(404, 'Ticket no encontrado');
    const author = authorOf(req, group);

    if (req.method === 'DELETE') {
      const version = deleteTicket(db, group.id, ticketId);
      if (version === null) throw new HttpError(404, 'Ticket no encontrado');
      hub.publish(group.id, version);
      record(group.id, 'ticket.discard', author, ticketId, ticketDeleteSummary(existing));
      sendNoContent(res);
      return;
    }

    const patch = parseUpdateTicket(await readJson(req));
    if (Object.keys(patch).length === 0) {
      // Nothing changes: no version bump, no activity.
      sendJson(res, 200, withGroupToken(existing, resolved));
      return;
    }
    if (
      patch.attachmentId !== undefined &&
      patch.attachmentId !== null &&
      !getAttachment(db, group.id, patch.attachmentId)
    ) {
      throw new HttpError(400, 'Datos no válidos', ['La foto debe ser un adjunto del grupo']);
    }

    // "done" files the ticket as one movement of this group; "pending" forgets it again.
    let filed: Transaction | null = null;
    if (patch.status === 'done') {
      const transactionId =
        patch.transactionId === undefined ? existing.transactionId : patch.transactionId;
      filed = transactionId === null ? null : getTransaction(db, group.id, transactionId);
      if (filed === null) {
        throw new HttpError(400, 'Datos no válidos', [
          'Para apuntar el ticket hace falta un movimiento del grupo',
        ]);
      }
      patch.transactionId = filed.id;
    }
    if (patch.status === 'pending') patch.transactionId = null;

    const result = updateTicket(db, group.id, ticketId, patch);
    if (!result) throw new HttpError(404, 'Ticket no encontrado');
    hub.publish(group.id, result.version);

    if (patch.status === 'done' && filed !== null) {
      if (result.ticket.qr !== null) {
        // Remember what this shop became, so the next ticket of the same NIF is prefilled.
        upsertMerchant(
          db,
          group.id,
          result.ticket.qr.nif,
          { title: filed.title, category: filed.category },
          clock().toISOString(),
        );
      }
      record(
        group.id,
        'ticket.resolve',
        author,
        filed.id,
        ticketResolveSummary(result.ticket, filed.title),
      );
      const saved = getTicket(db, group.id, ticketId) ?? result.ticket;
      sendJson(res, 200, withGroupToken(saved, resolved));
      return;
    }

    if (patch.status === 'discarded') {
      record(group.id, 'ticket.discard', author, ticketId, ticketDiscardSummary(result.ticket));
    } else {
      record(group.id, 'ticket.add', author, ticketId, ticketUpdateSummary(result.ticket));
    }
    sendJson(res, 200, withGroupToken(result.ticket, resolved));
  }

  // --------------------------------------------------------------------- chat

  /** `limit` query of GET /chat: 1..200, 100 by default. */
  function chatLimit(url: URL): number {
    const raw = url.searchParams.get('limit');
    if (raw === null) return CHAT_LIMIT_DEFAULT;
    if (!/^\d+$/.test(raw)) throw new HttpError(400, 'El límite debe ser un número entero');
    const limit = Number(raw);
    if (limit < 1 || limit > CHAT_LIMIT_MAX) {
      throw new HttpError(400, `El límite debe estar entre 1 y ${CHAT_LIMIT_MAX}`);
    }
    return limit;
  }

  async function handleChat(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
    url: URL,
  ): Promise<void> {
    const resolved = resolveGroup(req, groupId);
    const group = resolved.group;

    if (req.method === 'GET') {
      const conversation = url.searchParams.get('conversation');
      if (
        conversation !== null &&
        conversation !== '' &&
        !findMember(db, group.id, conversation)
      ) {
        throw new HttpError(400, 'Esa conversación no es de un miembro del grupo');
      }
      const after = url.searchParams.get('after');
      if (after !== null && after !== '' && Number.isNaN(Date.parse(after))) {
        throw new HttpError(400, '«after» debe ser una fecha y hora ISO 8601');
      }
      const messages = listChatMessages(db, group.id, {
        conversationId: conversation === null || conversation === '' ? null : conversation,
        after: after === null || after === '' ? null : after,
        limit: chatLimit(url),
      });
      sendJson(
        res,
        200,
        messages.map((message) => withGroupToken(message, resolved)),
      );
      return;
    }

    if (req.method === 'POST') {
      assertWritable(resolved);
      const input = parsePostChat(await readJson(req));
      if (!findMember(db, group.id, input.authorId)) {
        throw new HttpError(400, 'Datos no válidos', ['Ese miembro no pertenece al grupo']);
      }
      for (const attachmentId of input.attachmentIds) {
        if (!getAttachment(db, group.id, attachmentId)) {
          throw new HttpError(400, 'Datos no válidos', [
            'Los adjuntos deben ser fotos o PDFs del grupo',
          ]);
        }
      }
      if (input.text === '' && input.attachmentIds.length === 0) {
        throw new HttpError(400, 'Datos no válidos', [
          'Escribe un mensaje o adjunta una foto del ticket',
        ]);
      }
      const result = createChatMessage(db, group.id, {
        conversationId: input.authorId,
        role: 'user',
        authorId: input.authorId,
        text: input.text,
        attachmentIds: input.attachmentIds,
        status: 'pending',
      });
      if (!result) throw new HttpError(404, 'Grupo no encontrado');
      // Chat is private noise: version + SSE, but no activity entry and no push.
      hub.publish(group.id, result.version);
      sendJson(res, 201, withGroupToken(result.message, resolved));
      return;
    }

    methodNotAllowed(res, 'GET, POST');
  }

  /** GET /chat/pending: what an assistant polls, every conversation, oldest first. */
  function handleChatPending(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
  ): void {
    if (ensureReadMethod(res, req)) return;
    const resolved = resolveGroup(req, groupId);
    sendJson(
      res,
      200,
      listPendingChatMessages(db, resolved.group.id).map((message) =>
        withGroupToken(message, resolved),
      ),
    );
  }

  async function handleChatReply(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
    messageId: string,
  ): Promise<void> {
    if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
    const resolved = resolveGroup(req, groupId);
    assertWritable(resolved);
    const group = resolved.group;
    const original = getChatMessage(db, group.id, messageId);
    if (!original) throw new HttpError(404, 'Mensaje no encontrado');
    if (original.role !== 'user') {
      throw new HttpError(400, 'Datos no válidos', [
        'Solo se puede responder a un mensaje del usuario',
      ]);
    }
    const input = parseReplyChat(await readJson(req), {
      currency: group.currency,
      memberIds: new Set(group.members.map((member) => member.id)),
    });
    const result = replyToChatMessage(db, group.id, messageId, input);
    if (!result) throw new HttpError(404, 'Mensaje no encontrado');
    hub.publish(group.id, result.version);

    // The answer goes only to the devices of whoever owns the conversation.
    const pushService = push();
    if (pushService) {
      await sendGroupPush(db, pushService, group, {
        body: result.message.text.slice(0, CHAT_PUSH_MAX),
        data: { chatId: result.message.id, conversationId: original.conversationId },
        onlyMemberIds: [original.conversationId],
      });
    }
    sendJson(res, 201, withGroupToken(result.message, resolved));
  }

  async function handleChatMessage(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
    messageId: string,
  ): Promise<void> {
    if (req.method !== 'PATCH') return methodNotAllowed(res, 'PATCH');
    const resolved = resolveGroup(req, groupId);
    assertWritable(resolved);
    const group = resolved.group;
    if (!getChatMessage(db, group.id, messageId)) {
      throw new HttpError(404, 'Mensaje no encontrado');
    }
    const transactionIds = parseChatTransactions(await readJson(req));
    for (const transactionId of transactionIds) {
      if (!getTransaction(db, group.id, transactionId)) {
        throw new HttpError(400, 'Datos no válidos', [
          'Los movimientos deben ser del grupo',
        ]);
      }
    }
    const result = updateChatTransactions(db, group.id, messageId, transactionIds);
    if (!result) throw new HttpError(404, 'Mensaje no encontrado');
    hub.publish(group.id, result.version);
    sendJson(res, 200, withGroupToken(result.message, resolved));
  }

  // ---------------------------------------------------------- purchase memory

  function memoryPriceLimit(url: URL): number {
    const raw = url.searchParams.get('limit');
    if (raw === null) return MEMORY_PRICE_LIMIT_DEFAULT;
    if (!/^\d+$/.test(raw)) throw new HttpError(400, 'El límite debe ser un número entero');
    const limit = Number(raw);
    if (limit < 1 || limit > MEMORY_PRICE_LIMIT_MAX) {
      throw new HttpError(400, `El límite debe estar entre 1 y ${MEMORY_PRICE_LIMIT_MAX}`);
    }
    return limit;
  }

  /** Everything the purchase memory knows about a group, computed from its transactions. */
  function purchasesOf(groupId: string) {
    return purchaseRecords(listTransactions(db, groupId), listTicketMerchants(db, groupId));
  }

  function handleMemoryPrices(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
    url: URL,
  ): void {
    if (ensureReadMethod(res, req)) return;
    const resolved = resolveGroup(req, groupId);
    const prices = priceMemory(purchasesOf(resolved.group.id), {
      q: url.searchParams.get('q') ?? '',
      merchant: url.searchParams.get('merchant') ?? '',
      limit: memoryPriceLimit(url),
    });
    sendJson(res, 200, prices);
  }

  function handleMemoryPatterns(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
    url: URL,
  ): void {
    if (ensureReadMethod(res, req)) return;
    const resolved = resolveGroup(req, groupId);
    const item = url.searchParams.get('item');
    if (item === null || item.trim() === '') {
      throw new HttpError(400, 'Indica el artículo («item»)');
    }
    const rawQty = url.searchParams.get('qty');
    let qty: number | null = null;
    if (rawQty !== null) {
      const parsed = Number(rawQty);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new HttpError(400, 'La cantidad debe ser un número mayor que 0');
      }
      qty = parsed;
    }
    // &author=<mid>: only what that member added (each member has their own habits).
    const author = url.searchParams.get('author')?.trim() || null;
    const transactions = listTransactions(db, resolved.group.id).filter(
      (transaction) => author === null || transaction.createdBy === author,
    );
    const patterns = participationPatterns(
      purchaseRecords(transactions, listTicketMerchants(db, resolved.group.id)),
      normalizeItem(item).key,
      qty,
    );
    sendJson(res, 200, patterns);
  }

  async function handleMemorySuggest(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
  ): Promise<void> {
    if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
    // Read access is enough: suggesting prices changes nothing in the group.
    const resolved = resolveGroup(req, groupId);
    const input = parseSuggest(await readJson(req));
    if (input.authorId !== null && !findMember(db, resolved.group.id, input.authorId)) {
      throw new HttpError(400, 'Datos no válidos', ['Ese miembro no pertenece al grupo']);
    }
    const result = suggest(
      listTransactions(db, resolved.group.id),
      listTicketMerchants(db, resolved.group.id),
      input,
    );
    sendJson(res, 200, result);
  }

  // ------------------------------------------------------------------ exports

  function sendExport(
    req: IncomingMessage,
    res: ServerResponse,
    payload: Buffer,
    extension: string,
    contentType: string,
    name: string,
  ): void {
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': contentType,
      'Content-Length': String(payload.length),
      'Content-Disposition': attachmentFor(name, extension),
      'Cache-Control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : payload);
  }

  function handleExportCsv(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
  ): void {
    if (ensureReadMethod(res, req)) return;
    const resolved = resolveGroup(req, groupId);
    const csv = transactionsToCSV(resolved.group, listTransactions(db, resolved.group.id));
    sendExport(
      req,
      res,
      Buffer.from(csv, 'utf8'),
      'csv',
      'text/csv; charset=utf-8',
      resolved.group.name,
    );
  }

  function handleExportXlsx(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
  ): void {
    if (ensureReadMethod(res, req)) return;
    const resolved = resolveGroup(req, groupId);
    const group = resolved.group;
    const sheets = workbookSheets(group, listTransactions(db, group.id), today());
    const payload = buildXlsx(sheets);
    sendExport(req, res, payload, 'xlsx', XLSX_CONTENT_TYPE, group.name);
  }

  // -------------------------------------------------------------------- events

  function handleEvents(
    req: IncomingMessage,
    res: ServerResponse,
    groupId: string,
  ): void {
    if (req.method !== 'GET') {
      methodNotAllowed(res, 'GET');
      return;
    }
    const resolved = resolveGroup(req, groupId);
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    req.socket.setNoDelay(true);
    res.write(
      `event: version\ndata: ${JSON.stringify({ version: resolved.group.version })}\n\n`,
    );
    hub.subscribe(resolved.group.id, res);
  }

  // ------------------------------------------------------------------ routing

  function decodeSegment(segment: string): string {
    try {
      return decodeURIComponent(segment);
    } catch {
      throw new HttpError(400, 'Ruta no válida');
    }
  }

  async function handleApi(
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
    url: URL,
  ): Promise<void> {
    const segments = pathname.split('/').filter((s) => s.length > 0).map(decodeSegment);
    // segments[0] is 'api' because the caller checked the prefix.
    const length = segments.length;

    if (length === 2 && segments[1] === 'health') return handleHealth(req, res);
    if (length === 2 && segments[1] === 'rates') return handleRates(req, res, url);
    if (length === 2 && segments[1] === 'groups') {
      if (req.method === 'GET') return handleListGroups(req, res);
      return handleCreateGroup(req, res);
    }

    if (segments[1] === 'groups' && length >= 3) {
      const groupId = segments[2] as string;
      if (length === 3) return handleGroup(req, res, groupId);
      const resource = segments[3] as string;
      if (length === 4) {
        if (resource === 'members') return handleAddMember(req, res, groupId);
        if (resource === 'transactions') return handleTransactions(req, res, groupId);
        if (resource === 'activity') return handleActivity(req, res, groupId, url);
        if (resource === 'tickets') return handleTickets(req, res, groupId, url);
        if (resource === 'chat') return handleChat(req, res, groupId, url);
        if (resource === 'attachments') return handleAttachmentUpload(req, res, groupId);
        if (resource === 'devices') return handleRegisterDevice(req, res, groupId);
        if (resource === 'nudge') return handleNudge(req, res, groupId);
        if (resource === 'export.csv') return handleExportCsv(req, res, groupId);
        if (resource === 'export.xlsx') return handleExportXlsx(req, res, groupId);
        if (resource === 'events') return handleEvents(req, res, groupId);
      }
      if (length === 5) {
        const id = segments[4] as string;
        if (resource === 'members') return handleMember(req, res, groupId, id);
        if (resource === 'transactions') return handleTransaction(req, res, groupId, id);
        if (resource === 'tickets') return handleTicket(req, res, groupId, id);
        if (resource === 'chat') {
          if (id === 'pending') return handleChatPending(req, res, groupId);
          return handleChatMessage(req, res, groupId, id);
        }
        if (resource === 'memory') {
          if (id === 'prices') return handleMemoryPrices(req, res, groupId, url);
          if (id === 'patterns') return handleMemoryPatterns(req, res, groupId, url);
          if (id === 'suggest') return handleMemorySuggest(req, res, groupId);
        }
        if (resource === 'attachments') return handleAttachment(req, res, groupId, id);
        if (resource === 'devices') return handleUnregisterDevice(req, res, groupId, id);
      }
      if (length === 6 && resource === 'chat' && segments[5] === 'reply') {
        return handleChatReply(req, res, groupId, segments[4] as string);
      }
    }

    throw new HttpError(404, 'Ruta no encontrada');
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = url.pathname;

    if (pathname === '/mcp' && options.mcpHandler) {
      await options.mcpHandler(req, res);
      return;
    }

    if (pathname === '/api' || pathname.startsWith('/api/')) {
      if (req.method === 'OPTIONS') {
        sendPreflight(res, 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        return;
      }
      // Resolved once per request (and only for the API: /mcp checks its own bearer token).
      keyRequests.set(req, keyAuthFor(req));
      await handleApi(req, res, pathname, url);
      return;
    }

    if (staticHandler) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        methodNotAllowed(res, 'GET');
        return;
      }
      staticHandler.handle(req, res, pathname);
      return;
    }

    throw new HttpError(404, 'Ruta no encontrada');
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      await route(req, res);
    } catch (error) {
      if (error instanceof HttpError) {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        sendError(res, error.status, error.message, error.details);
        return;
      }
      console.error('[cuadra] error inesperado al atender', req.method, req.url, error);
      if (res.headersSent) {
        res.destroy();
        return;
      }
      sendError(res, 500, 'Error interno del servidor');
    }
  }

  // ------------------------------------------------------------------ timers

  function runRecurringSweep(): void {
    try {
      for (const entry of generateAllDueRecurring(db, today())) {
        hub.publish(entry.group.id, entry.version);
        pushRecurring(entry.group, entry.created).catch((error: unknown) => {
          console.error('[cuadra] no se pudieron notificar los periódicos:', messageOf(error));
        });
      }
    } catch (error) {
      console.error('[cuadra] no se pudieron generar los movimientos periódicos:', messageOf(error));
    }
  }

  function runReminderSweep(): void {
    sendWeeklyReminders(db, push(), clock()).catch((error: unknown) => {
      console.error('[cuadra] no se pudieron enviar los recordatorios:', messageOf(error));
    });
  }

  const server = createServer((req, res) => {
    void handleRequest(req, res);
  });

  const pingTimer = setInterval(() => hub.ping(), PING_INTERVAL_MS);
  const recurringTimer = setInterval(runRecurringSweep, HOUR_MS);
  const reminderTimer = setInterval(runReminderSweep, DAY_MS);
  pingTimer.unref();
  recurringTimer.unref();
  reminderTimer.unref();

  server.on('close', () => {
    clearInterval(pingTimer);
    clearInterval(recurringTimer);
    clearInterval(reminderTimer);
    hub.closeAll();
    try {
      db.close();
    } catch {
      // Already closed.
    }
  });

  return server;
}

/** RFC 6266 / RFC 5987 attachment header: ASCII fallback plus the real name. */
function attachmentFor(name: string, extension: string): string {
  const fallback = `cuadra-grupo.${extension}`;
  const encoded = encodeURIComponent(`${name}.${extension}`).replace(
    /['()!*]/g,
    (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase(),
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/** Minor units as a decimal number in the currency's own units, for Excel cells. */
function amountUnits(cents: number, currency: string): number {
  return cents / 10 ** currencyInfo(currency).digits;
}

function moneyCell(cents: number, currency: string): CellValue {
  return { value: amountUnits(cents, currency), format: 'money' };
}

function amountText(cents: number, currency: string): string {
  return amountUnits(cents, currency).toFixed(currencyInfo(currency).digits);
}

/**
 * Workbook for GET /export.xlsx: Movimientos, Saldos, Pagos sugeridos, Por categoría
 * and Por persona. Scheduled (future) transactions are included in Movimientos but
 * left out of the balances, like everywhere else.
 */
function workbookSheets(group: Group, transactions: Transaction[], today: ISODate): Sheet[] {
  const kindLabels: Record<Transaction['kind'], string> = {
    expense: 'Gasto',
    income: 'Ingreso',
    transfer: 'Pago',
  };
  const nameOf = (memberId: string): string =>
    group.members.find((member) => member.id === memberId)?.name ?? memberId;

  const rows = [...transactions].sort(
    (a, b) => a.date.localeCompare(b.date) || String(a.createdAt).localeCompare(String(b.createdAt)),
  );
  const movimientos: CellValue[][] = [
    [
      'Fecha',
      'Tipo',
      'Concepto',
      'Categoría',
      'Importe',
      'Moneda',
      'Cambio',
      'Importe en moneda del grupo',
      'Pagado por',
      'Reparto',
      'Nota',
      'Periódico',
    ],
  ];
  for (const tx of rows) {
    const shares = splitAmount(tx.amount, tx.split);
    movimientos.push([
      { value: excelDate(tx.date), format: 'date' },
      kindLabels[tx.kind],
      tx.title,
      categoryInfo(group, tx.category).label,
      moneyCell(tx.amount, tx.currency),
      tx.currency,
      tx.rate,
      moneyCell(toGroupCents(tx, group.currency), group.currency),
      tx.payers
        .map((payer) => `${nameOf(payer.memberId)}: ${amountText(payer.amount, tx.currency)}`)
        .join('; '),
      tx.split.parts
        .map(
          (part) =>
            `${nameOf(part.memberId)}: ${amountText(shares[part.memberId] ?? 0, tx.currency)}`,
        )
        .join('; '),
      tx.note,
      tx.recurrence === null ? 'No' : 'Sí',
    ]);
  }

  const active = activeTransactions(transactions, today);
  const balances = computeBalances(group, active);
  const saldos: CellValue[][] = [['Miembro', 'Pagado', 'Consumido', 'Saldo']];
  for (const balance of balances) {
    saldos.push([
      nameOf(balance.memberId),
      moneyCell(balance.paid, group.currency),
      moneyCell(balance.share, group.currency),
      moneyCell(balance.net, group.currency),
    ]);
  }

  const pagos: CellValue[][] = [['De', 'A', 'Importe']];
  for (const debt of settlementPlan(group, active)) {
    pagos.push([nameOf(debt.from), nameOf(debt.to), moneyCell(debt.amount, group.currency)]);
  }

  const stats = groupStats(group, active);
  const categorias: CellValue[][] = [['Categoría', 'Importe']];
  for (const entry of stats.byCategory) {
    categorias.push([categoryInfo(group, entry.category).label, moneyCell(entry.amount, group.currency)]);
  }

  const personas: CellValue[][] = [['Miembro', 'Pagado', 'Consumido', 'Saldo']];
  const paidById = new Map(balances.map((balance) => [balance.memberId, balance]));
  for (const entry of stats.byMember) {
    const balance = paidById.get(entry.memberId);
    personas.push([
      nameOf(entry.memberId),
      moneyCell(entry.paid, group.currency),
      moneyCell(entry.share, group.currency),
      moneyCell(balance?.net ?? 0, group.currency),
    ]);
  }

  return [
    { name: 'Movimientos', rows: movimientos },
    { name: 'Saldos', rows: saldos },
    { name: 'Pagos sugeridos', rows: pagos },
    { name: 'Por categoría', rows: categorias },
    { name: 'Por persona', rows: personas },
  ];
}
