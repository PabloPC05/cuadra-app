// Typed client for the Cuadra REST API (contract in shared/api.ts).

import type {
  ActivityPage,
  AddMemberBody,
  ApiError as ApiErrorBody,
  Attachment,
  ChatMessage,
  CreateGroupBody,
  CreateTicketBody,
  Group,
  GroupSnapshot,
  Member,
  NudgeBody,
  ParticipationPattern,
  PostChatBody,
  PriceMemory,
  RatesTable,
  RegisterDeviceBody,
  ReplyChatBody,
  SuggestBody,
  SuggestResult,
  Ticket,
  TicketStatus,
  Transaction,
  TransactionInput,
  UpdateGroupBody,
  UpdateMemberBody,
  UpdateTicketBody,
} from './domain';

export class ApiError extends Error {
  status: number;
  details: string[];
  /** True when the server could not be reached at all (offline, wrong URL). */
  network: boolean;
  constructor(message: string, status: number, details: string[] = [], network = false) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
    this.network = network;
  }
}

const TIMEOUT_MS = 12_000;
const UPLOAD_TIMEOUT_MS = 60_000;

export interface ApiOptions {
  /** Returns my member id in a group (sent as X-Cuadra-Author on writes), if known. */
  authorFor?: (gid: string) => string | undefined;
}

async function send<T>(
  url: string,
  init: { method: string; headers?: Record<string, string>; body?: BodyInit | null },
  timeoutMs = TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: controller.signal });
  } catch {
    throw new ApiError('No se puede conectar con el servidor.', 0, [], true);
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 204) return undefined as T;
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = (data ?? {}) as Partial<ApiErrorBody>;
    throw new ApiError(err.error ?? `Error ${res.status}`, res.status, err.details ?? []);
  }
  return data as T;
}

export function createApi(base: string, opts: ApiOptions = {}) {
  const g = (gid: string) => `/groups/${encodeURIComponent(gid)}`;
  const json = <T,>(
    method: string,
    path: string,
    body?: unknown,
    gid?: string,
    extraHeaders?: Record<string, string>,
  ) => {
    const headers: Record<string, string> = { Accept: 'application/json', ...extraHeaders };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const author = gid ? opts.authorFor?.(gid) : undefined;
    if (author && method !== 'GET') headers['X-Cuadra-Author'] = author;
    return send<T>(`${base}/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  };
  return {
    base,
    health: () => json<{ ok: true }>('GET', '/health'),
    rates: (currency: string) => json<RatesTable>('GET', `/rates?base=${encodeURIComponent(currency)}`),
    createGroup: (body: CreateGroupBody) => json<GroupSnapshot>('POST', '/groups', body),
    getGroup: (gid: string) => json<GroupSnapshot>('GET', g(gid)),
    updateGroup: (gid: string, body: UpdateGroupBody) => json<Group>('PATCH', g(gid), body, gid),
    deleteGroup: (gid: string) => json<void>('DELETE', g(gid), undefined, gid),
    addMember: (gid: string, body: AddMemberBody) => json<Member>('POST', `${g(gid)}/members`, body, gid),
    updateMember: (gid: string, mid: string, body: UpdateMemberBody) =>
      json<Member>('PATCH', `${g(gid)}/members/${encodeURIComponent(mid)}`, body, gid),
    deleteMember: (gid: string, mid: string) => json<void>('DELETE', `${g(gid)}/members/${encodeURIComponent(mid)}`, undefined, gid),
    createTransaction: (gid: string, body: TransactionInput, idempotencyKey?: string) =>
      json<Transaction>(
        'POST',
        `${g(gid)}/transactions`,
        body,
        gid,
        // The offline queue replays creates after a crash; the key lets the server dedupe.
        idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      ),
    updateTransaction: (gid: string, tid: string, body: TransactionInput) =>
      json<Transaction>('PUT', `${g(gid)}/transactions/${encodeURIComponent(tid)}`, body, gid),
    deleteTransaction: (gid: string, tid: string) =>
      json<void>('DELETE', `${g(gid)}/transactions/${encodeURIComponent(tid)}`, undefined, gid),
    activity: (gid: string, before?: string, limit = 100) =>
      json<ActivityPage>('GET', `${g(gid)}/activity?limit=${limit}${before ? `&before=${encodeURIComponent(before)}` : ''}`),
    /**
     * Uploads a local file (file:// or content:// URI from expo-image-picker / document
     * picker) and returns the Attachment. `contentType` e.g. "image/jpeg".
     */
    uploadAttachment: async (gid: string, uri: string, contentType: string): Promise<Attachment> => {
      let blob: Blob;
      try {
        blob = await (await fetch(uri)).blob();
      } catch {
        throw new ApiError('No se pudo leer el archivo.', 0);
      }
      const headers: Record<string, string> = { 'Content-Type': contentType, Accept: 'application/json' };
      const author = opts.authorFor?.(gid);
      if (author) headers['X-Cuadra-Author'] = author;
      return send<Attachment>(`${base}/api${g(gid)}/attachments`, { method: 'POST', headers, body: blob }, UPLOAD_TIMEOUT_MS);
    },
    /** URL to display an attachment (works with the read token too). */
    attachmentUrl: (gid: string, aid: string) => `${base}/api${g(gid)}/attachments/${encodeURIComponent(aid)}`,
    deleteAttachment: (gid: string, aid: string) =>
      json<void>('DELETE', `${g(gid)}/attachments/${encodeURIComponent(aid)}`, undefined, gid),
    registerDevice: (gid: string, body: RegisterDeviceBody) => json<void>('POST', `${g(gid)}/devices`, body, gid),
    unregisterDevice: (gid: string, token: string) =>
      json<void>('DELETE', `${g(gid)}/devices/${encodeURIComponent(token)}`, undefined, gid),
    nudge: (gid: string, body: NudgeBody) => json<void>('POST', `${g(gid)}/nudge`, body, gid),
    /** Ticket inbox: newest first. */
    listTickets: (gid: string, status: TicketStatus | 'all' = 'pending') =>
      json<Ticket[]>('GET', `${g(gid)}/tickets?status=${status}`),
    createTicket: (gid: string, body: CreateTicketBody) => json<Ticket>('POST', `${g(gid)}/tickets`, body, gid),
    updateTicket: (gid: string, tid: string, body: UpdateTicketBody) =>
      json<Ticket>('PATCH', `${g(gid)}/tickets/${encodeURIComponent(tid)}`, body, gid),
    deleteTicket: (gid: string, tid: string) =>
      json<void>('DELETE', `${g(gid)}/tickets/${encodeURIComponent(tid)}`, undefined, gid),
    /**
     * Assistant chat: one conversation per member (`mid`), oldest message first. `after`
     * asks only for what arrived later, `limit` caps the number of messages.
     */
    chat: (gid: string, mid: string, opts: { after?: string; limit?: number } = {}) => {
      const query = [`conversation=${encodeURIComponent(mid)}`];
      if (opts.limit !== undefined) query.push(`limit=${opts.limit}`);
      if (opts.after) query.push(`after=${encodeURIComponent(opts.after)}`);
      return json<ChatMessage[]>('GET', `${g(gid)}/chat?${query.join('&')}`);
    },
    /** Messages of every conversation waiting for an assistant (what the MCP polls). */
    chatPending: (gid: string) => json<ChatMessage[]>('GET', `${g(gid)}/chat/pending`),
    postChat: (gid: string, body: PostChatBody) => json<ChatMessage>('POST', `${g(gid)}/chat`, body, gid),
    replyChat: (gid: string, mid: string, body: ReplyChatBody) =>
      json<ChatMessage>('POST', `${g(gid)}/chat/${encodeURIComponent(mid)}/reply`, body, gid),
    /** Records the movements a draft of that assistant message became. */
    patchChat: (gid: string, mid: string, body: { transactionIds: string[] }) =>
      json<ChatMessage>('PATCH', `${g(gid)}/chat/${encodeURIComponent(mid)}`, body, gid),
    /** What the group paid last time for something like `q`. */
    memoryPrices: (gid: string, q: string, merchant?: string, limit = 5) => {
      const query = [`q=${encodeURIComponent(q)}`, `limit=${limit}`];
      if (merchant) query.push(`merchant=${encodeURIComponent(merchant)}`);
      return json<PriceMemory[]>('GET', `${g(gid)}/memory/prices?${query.join('&')}`);
    },
    /** Who usually shares an item (optionally only purchases of a similar quantity). */
    memoryPatterns: (gid: string, item: string, qty?: number) => {
      const query = [`item=${encodeURIComponent(item)}`];
      if (qty !== undefined) query.push(`qty=${qty}`);
      return json<ParticipationPattern[]>('GET', `${g(gid)}/memory/patterns?${query.join('&')}`);
    },
    /** Price and participation suggestions for the lines of a draft. */
    suggest: (gid: string, body: SuggestBody) => json<SuggestResult>('POST', `${g(gid)}/memory/suggest`, body, gid),
    exportCsvUrl: (gid: string) => `${base}/api${g(gid)}/export.csv`,
    exportXlsxUrl: (gid: string) => `${base}/api${g(gid)}/export.xlsx`,
  };
}

export type Api = ReturnType<typeof createApi>;
