// Typed HTTP client for the Cuadra REST API (see shared/api.ts).
// No dependencies beyond fetch; every failure becomes an ApiError so the tool
// layer can turn it into a Spanish message.
//
// Writes carry the author of the change in `X-Cuadra-Author` (who "yo" am in the
// group, from set_me or an explicit as_member), which the server stores in
// createdBy/updatedBy and in the activity log.
//
// SERVER KEY (shared/api.ts): with `serverKey` every request carries
// `Authorization: Bearer <key>` and `:gid` may be the group's internal id; GET /api/groups
// then lists them all. The key only ever travels in that header: never in a URL, a body
// or a message, so a terminal that masks one credential can use every group.
//
// DRY RUN (`dryRun`, the CLI's --simular): writes are recorded in `captured` and answered
// with a synthetic response instead of being sent; reads still go to the API.

import type {
  AddMemberBody,
  ApiError as ApiErrorPayload,
  CreateGroupBody,
  CreateTicketBody,
  GroupSnapshot,
  NudgeBody,
  ReplyChatBody,
  SuggestBody,
  SuggestResult,
  UpdateGroupBody,
  UpdateMemberBody,
  ActivityPage,
  UpdateTicketBody,
} from '../shared/api.ts';
import type {
  Attachment,
  ChatMessage,
  Group,
  Member,
  ParticipationPattern,
  PriceMemory,
  RatesTable,
  Ticket,
  TicketStatus,
  Transaction,
  TransactionInput,
} from '../shared/types.ts';
import type { ServerGroupSummary } from '../shared/api.ts';
import { simulateWrite } from './simulate.ts';

/**
 * Failure talking to the API. Status 0 means "could not reach the server"; `kind` says
 * whether it was the HTTP answer, the network or an unreadable answer (the CLI exits 3
 * for the last two).
 */
export class CuadraApiError extends Error {
  readonly status: number;
  readonly details: string[];
  readonly kind: 'http' | 'network' | 'protocol';

  constructor(
    status: number,
    message: string,
    details: string[] = [],
    kind: 'http' | 'network' | 'protocol' = status === 0 ? 'network' : 'http',
  ) {
    super(message);
    this.name = 'CuadraApiError';
    this.status = status;
    this.details = details;
    this.kind = kind;
  }

  get notFound(): boolean {
    return this.status === 404;
  }

  get unauthorized(): boolean {
    return this.status === 401 || this.status === 403;
  }

  /** Archive / read-only tokens: the server explained which one. */
  get forbidden(): boolean {
    return this.status === 403;
  }

  /** Message plus the details the API sent, one per line. */
  describe(): string {
    if (this.details.length === 0) return this.message;
    return [this.message, ...this.details.map((detail) => `· ${detail}`)].join('\n');
  }
}

/** Extra body of a PATCH /groups: the group colour is accepted by newer servers. */
export interface GroupPatchBody extends UpdateGroupBody {
  color?: string;
}

interface RequestOptions {
  method: string;
  path: string;
  body?: unknown;
  /** Bytes for an attachment upload (raw body). */
  bytes?: Uint8Array;
  contentType?: string;
  /** Member id sent as X-Cuadra-Author. */
  author?: string | null;
}

/** One write that --simular did not send. */
export interface CapturedRequest {
  method: string;
  path: string;
  /** JSON body as it would have gone out (undefined when there is none). */
  body: unknown;
  /** For raw uploads: bytes and content type. */
  bytes?: number;
  contentType?: string;
}

export interface ClientOptions {
  /** `CUADRA_TOKEN`: sent only as `Authorization: Bearer <key>`. */
  serverKey?: string;
  /** true = record writes instead of sending them (--simular). */
  dryRun?: boolean;
}

export class CuadraClient {
  readonly baseUrl: string;
  /** Server key (never printed); undefined in the per-group token mode. */
  readonly serverKey: string | undefined;
  /** true = writes are not sent (see `captured`). */
  dryRun: boolean;
  /** Writes recorded while `dryRun` is on, in order. */
  readonly captured: CapturedRequest[] = [];

  constructor(baseUrl: string, options: ClientOptions = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    const key = (options.serverKey ?? '').trim();
    this.serverKey = key === '' ? undefined : key;
    this.dryRun = options.dryRun === true;
  }

  /** true when this client talks to the API with the personal server key. */
  get usesServerKey(): boolean {
    return this.serverKey !== undefined;
  }

  // ------------------------------------------------------------------- meta

  async health(): Promise<{ ok: boolean }> {
    return this.json<{ ok: boolean }>({ method: 'GET', path: '/api/health' });
  }

  /**
   * Exchange rates for base `base` (3 upper-case letters): today's, or those of `date`
   * ("YYYY-MM-DD") when given (the provider keeps history).
   */
  async getRates(base: string, date?: string): Promise<RatesTable> {
    const query = date === undefined ? '' : `&date=${encode(date)}`;
    return this.json<RatesTable>({
      method: 'GET',
      path: `/api/rates?base=${encode(base)}${query}`,
    });
  }

  // ------------------------------------------------------------------- groups

  async createGroup(body: CreateGroupBody): Promise<GroupSnapshot> {
    return this.json<GroupSnapshot>({ method: 'POST', path: '/api/groups', body });
  }

  /** Every group of the server (server key only, else 401). */
  async listServerGroups(): Promise<ServerGroupSummary[]> {
    return this.json<ServerGroupSummary[]>({ method: 'GET', path: '/api/groups' });
  }

  async getGroup(groupId: string): Promise<GroupSnapshot> {
    return this.json<GroupSnapshot>({ method: 'GET', path: `/api/groups/${encode(groupId)}` });
  }

  async updateGroup(groupId: string, body: GroupPatchBody, author?: string | null): Promise<Group> {
    return this.json<Group>({
      method: 'PATCH',
      path: `/api/groups/${encode(groupId)}`,
      body,
      author,
    });
  }

  async deleteGroup(groupId: string, author?: string | null): Promise<void> {
    await this.text({ method: 'DELETE', path: `/api/groups/${encode(groupId)}`, author });
  }

  // ------------------------------------------------------------------ members

  async addMember(groupId: string, body: AddMemberBody, author?: string | null): Promise<Member> {
    return this.json<Member>({
      method: 'POST',
      path: `/api/groups/${encode(groupId)}/members`,
      body,
      author,
    });
  }

  async updateMember(
    groupId: string,
    memberId: string,
    body: UpdateMemberBody,
    author?: string | null,
  ): Promise<Member> {
    return this.json<Member>({
      method: 'PATCH',
      path: `/api/groups/${encode(groupId)}/members/${encode(memberId)}`,
      body,
      author,
    });
  }

  // ------------------------------------------------------------- transactions

  async createTransaction(
    groupId: string,
    input: TransactionInput,
    author?: string | null,
  ): Promise<Transaction> {
    return this.json<Transaction>({
      method: 'POST',
      path: `/api/groups/${encode(groupId)}/transactions`,
      body: input,
      author,
    });
  }

  async updateTransaction(
    groupId: string,
    transactionId: string,
    input: TransactionInput,
    author?: string | null,
  ): Promise<Transaction> {
    return this.json<Transaction>({
      method: 'PUT',
      path: `/api/groups/${encode(groupId)}/transactions/${encode(transactionId)}`,
      body: input,
      author,
    });
  }

  async deleteTransaction(
    groupId: string,
    transactionId: string,
    author?: string | null,
  ): Promise<void> {
    await this.text({
      method: 'DELETE',
      path: `/api/groups/${encode(groupId)}/transactions/${encode(transactionId)}`,
      author,
    });
  }

  // ---------------------------------------------------------------- activity

  async getActivity(groupId: string, limit?: number, before?: string): Promise<ActivityPage> {
    const params = new URLSearchParams();
    if (limit !== undefined) params.set('limit', String(limit));
    if (before !== undefined && before !== '') params.set('before', before);
    const query = params.size === 0 ? '' : `?${params.toString()}`;
    return this.json<ActivityPage>({
      method: 'GET',
      path: `/api/groups/${encode(groupId)}/activity${query}`,
    });
  }

  // ------------------------------------------------------------- attachments

  async uploadAttachment(
    groupId: string,
    bytes: Uint8Array,
    contentType: string,
    author?: string | null,
  ): Promise<Attachment> {
    return this.json<Attachment>({
      method: 'POST',
      path: `/api/groups/${encode(groupId)}/attachments`,
      bytes,
      contentType,
      author,
    });
  }

  /** Public URL of an attachment of the group (receipt photo, PDF, member photo). */
  attachmentUrl(groupId: string, attachmentId: string): string {
    return `${this.baseUrl}${this.attachmentPath(groupId, attachmentId)}`;
  }

  /** Content type and size of an attachment, without downloading it. */
  async attachmentInfo(
    groupId: string,
    attachmentId: string,
  ): Promise<{ contentType: string; size: number }> {
    const response = await this.send({
      method: 'HEAD',
      path: this.attachmentPath(groupId, attachmentId),
    });
    if (!response.ok) throw failure(response.status, await response.text());
    const contentType = (response.headers.get('content-type') ?? 'application/octet-stream')
      .split(';')[0]
      .trim()
      .toLowerCase();
    const declared = Number(response.headers.get('content-length') ?? '');
    return { contentType, size: Number.isFinite(declared) ? declared : 0 };
  }

  async attachmentBytes(groupId: string, attachmentId: string): Promise<Uint8Array> {
    return this.binary({ method: 'GET', path: this.attachmentPath(groupId, attachmentId) });
  }

  async deleteAttachment(
    groupId: string,
    attachmentId: string,
    author?: string | null,
  ): Promise<void> {
    await this.text({ method: 'DELETE', path: this.attachmentPath(groupId, attachmentId), author });
  }

  // ------------------------------------------------------------------ tickets

  /** Tickets of the inbox, newest first (default: the pending ones). */
  async listTickets(groupId: string, status: TicketStatus | 'all' = 'pending'): Promise<Ticket[]> {
    const query = status === 'pending' ? '' : `?status=${encode(status)}`;
    return this.json<Ticket[]>({
      method: 'GET',
      path: `/api/groups/${encode(groupId)}/tickets${query}`,
    });
  }

  /**
   * Puts a ticket in the inbox. A 409 means the group already had it: the API sends the
   * existing ticket, which comes back with duplicate: true instead of as an error.
   */
  async createTicket(
    groupId: string,
    body: CreateTicketBody,
    author?: string | null,
  ): Promise<{ ticket: Ticket; duplicate: boolean }> {
    const response = await this.send({
      method: 'POST',
      path: `/api/groups/${encode(groupId)}/tickets`,
      body,
      author,
    });
    const raw = await response.text();
    if (response.status === 409) {
      const existing = ticketFromBody(raw);
      if (existing !== null) return { ticket: existing, duplicate: true };
    }
    if (!response.ok) throw failure(response.status, raw);
    const ticket = ticketFromBody(raw);
    if (ticket === null) {
      throw new CuadraApiError(
        response.status,
        'El servidor de Cuadra devolvió una respuesta ilegible al guardar el ticket.',
        [],
        'protocol',
      );
    }
    return { ticket, duplicate: false };
  }

  async updateTicket(
    groupId: string,
    ticketId: string,
    body: UpdateTicketBody,
    author?: string | null,
  ): Promise<Ticket> {
    return this.json<Ticket>({
      method: 'PATCH',
      path: `/api/groups/${encode(groupId)}/tickets/${encode(ticketId)}`,
      body,
      author,
    });
  }

  async deleteTicket(groupId: string, ticketId: string, author?: string | null): Promise<void> {
    await this.text({
      method: 'DELETE',
      path: `/api/groups/${encode(groupId)}/tickets/${encode(ticketId)}`,
      author,
    });
  }

  // ------------------------------------------------------------------ plumbing

  private attachmentPath(groupId: string, attachmentId: string): string {
    return `/api/groups/${encode(groupId)}/attachments/${encode(attachmentId)}`;
  }

  // --------------------------------------------------------------------- chat

  /** User messages waiting for an answer in this group, every conversation, oldest first. */
  async listPendingChat(groupId: string): Promise<ChatMessage[]> {
    return this.json<ChatMessage[]>({
      method: 'GET',
      path: `/api/groups/${encode(groupId)}/chat/pending`,
    });
  }

  /** Messages of a group, oldest first: one conversation's, or every one when omitted. */
  async listChat(
    groupId: string,
    options: { conversation?: string; after?: string; limit?: number } = {},
  ): Promise<ChatMessage[]> {
    const params = new URLSearchParams();
    if (options.conversation !== undefined && options.conversation !== '') {
      params.set('conversation', options.conversation);
    }
    if (options.after !== undefined && options.after !== '') params.set('after', options.after);
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    const query = params.size === 0 ? '' : `?${params.toString()}`;
    return this.json<ChatMessage[]>({
      method: 'GET',
      path: `/api/groups/${encode(groupId)}/chat${query}`,
    });
  }

  /** The assistant answer to a user message: text, drafts to confirm and the error flag. */
  async replyChatMessage(
    groupId: string,
    messageId: string,
    body: ReplyChatBody,
  ): Promise<ChatMessage> {
    return this.json<ChatMessage>({
      method: 'POST',
      path: `/api/groups/${encode(groupId)}/chat/${encode(messageId)}/reply`,
      body,
    });
  }

  // ---------------------------------------------------------- purchase memory

  /** What the group usually pays for some products: the price memory, newest first. */
  async memoryPrices(
    groupId: string,
    options: { q?: string; merchant?: string; limit?: number } = {},
  ): Promise<PriceMemory[]> {
    const params = new URLSearchParams();
    if (options.q !== undefined && options.q !== '') params.set('q', options.q);
    if (options.merchant !== undefined && options.merchant !== '') {
      params.set('merchant', options.merchant);
    }
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    const query = params.size === 0 ? '' : `?${params.toString()}`;
    return this.json<PriceMemory[]>({
      method: 'GET',
      path: `/api/groups/${encode(groupId)}/memory/prices${query}`,
    });
  }

  /** Who usually shares an item, optionally within ±25 % of a quantity and by author. */
  async memoryPatterns(
    groupId: string,
    options: { item: string; qty?: number; author?: string },
  ): Promise<ParticipationPattern[]> {
    const params = new URLSearchParams();
    params.set('item', options.item);
    if (options.qty !== undefined) params.set('qty', String(options.qty));
    if (options.author !== undefined && options.author !== '') {
      params.set('author', options.author);
    }
    return this.json<ParticipationPattern[]>({
      method: 'GET',
      path: `/api/groups/${encode(groupId)}/memory/patterns?${params.toString()}`,
    });
  }

  /** Price memory and participation patterns for some lines, plus who pays where. */
  async memorySuggest(groupId: string, body: SuggestBody): Promise<SuggestResult> {
    return this.json<SuggestResult>({
      method: 'POST',
      path: `/api/groups/${encode(groupId)}/memory/suggest`,
      body,
    });
  }

  // ------------------------------------------------------------------ nudge

  async nudge(groupId: string, body: NudgeBody, author?: string | null): Promise<void> {
    await this.text({
      method: 'POST',
      path: `/api/groups/${encode(groupId)}/nudge`,
      body,
      author,
    });
  }

  // ---------------------------------------------------------------- exports

  async exportCsv(groupId: string): Promise<string> {
    return this.text({ method: 'GET', path: `/api/groups/${encode(groupId)}/export.csv` });
  }

  async exportXlsx(groupId: string): Promise<Uint8Array> {
    return this.binary({ method: 'GET', path: `/api/groups/${encode(groupId)}/export.xlsx` });
  }

  // ------------------------------------------------------------------ plumbing

  private async send(options: RequestOptions): Promise<Response> {
    const url = `${this.baseUrl}${options.path}`;
    const init: RequestInit = { method: options.method };
    const headers: Record<string, string> = {};
    if (this.serverKey !== undefined) {
      headers.authorization = `Bearer ${this.serverKey}`;
    }
    if (options.body !== undefined) {
      init.body = JSON.stringify(options.body);
      headers['content-type'] = 'application/json';
    }
    if (options.bytes !== undefined) {
      init.body = options.bytes as unknown as RequestInit['body'];
      headers['content-type'] = options.contentType ?? 'application/octet-stream';
    }
    if (typeof options.author === 'string' && options.author !== '') {
      headers['x-cuadra-author'] = options.author;
    }
    if (Object.keys(headers).length > 0) init.headers = headers;
    if (this.dryRun && options.method !== 'GET' && options.method !== 'HEAD') {
      // --simular: keep what would have been sent and answer as if the API had.
      const captured: CapturedRequest = { method: options.method, path: options.path, body: options.body };
      if (options.bytes !== undefined) {
        captured.bytes = options.bytes.length;
        captured.contentType = options.contentType ?? 'application/octet-stream';
      }
      this.captured.push(captured);
      return simulateWrite(options.method, options.path, options.body);
    }
    try {
      return await fetch(url, init);
    } catch {
      throw new CuadraApiError(
        0,
        `No se pudo conectar con el servidor de Cuadra en ${this.baseUrl}. ` +
          'Comprueba que está arrancado (npm run dev) y que CUADRA_URL apunta a él.',
        [],
        'network',
      );
    }
  }

  private async text(options: RequestOptions): Promise<string> {
    const response = await this.send(options);
    const payload = await response.text();
    if (!response.ok) throw failure(response.status, payload);
    return payload;
  }

  private async binary(options: RequestOptions): Promise<Uint8Array> {
    const response = await this.send(options);
    if (!response.ok) throw failure(response.status, await response.text());
    return new Uint8Array(await response.arrayBuffer());
  }

  private async json<T>(options: RequestOptions): Promise<T> {
    const response = await this.send(options);
    const raw = await response.text();
    if (!response.ok) throw failure(response.status, raw);
    if (raw.trim() === '') return undefined as T;
    try {
      return JSON.parse(raw) as T;
    } catch {
      throw new CuadraApiError(
        response.status,
        'El servidor de Cuadra devolvió una respuesta ilegible.',
        [],
        'protocol',
      );
    }
  }
}

/** Turn an error body (shared/api.ts ApiError) into an ApiError. */
function failure(status: number, raw: string): CuadraApiError {
  let payload: ApiErrorPayload | null = null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === 'object') payload = parsed as ApiErrorPayload;
  } catch {
    payload = null;
  }
  const message =
    payload && typeof payload.error === 'string' && payload.error.trim() !== ''
      ? payload.error
      : `El servidor de Cuadra respondió ${status}`;
  const details =
    payload && Array.isArray(payload.details)
      ? payload.details.filter((detail): detail is string => typeof detail === 'string')
      : [];
  return new CuadraApiError(status, message, details);
}

/** A 409 body carries the ticket that was already there ({ error, ticket }). */
function ticketFromBody(raw: string): Ticket | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object') return null;
  const wrapper = parsed as { ticket?: unknown };
  const value = wrapper.ticket ?? parsed;
  if (value === null || typeof value !== 'object') return null;
  const candidate = value as { id?: unknown };
  return typeof candidate.id === 'string' ? (value as Ticket) : null;
}

function encode(segment: string): string {
  return encodeURIComponent(segment);
}
