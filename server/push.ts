// CONTRACT (implemented by the server-modules agent): Expo push notifications.
// POST https://exp.host/--/api/v2/push/send with a JSON array of messages (max 100 per
// request): { to, title, body, data, sound: 'default' }. No credentials needed.

export interface PushMessage {
  /** Expo push token "ExponentPushToken[...]". */
  to: string;
  title: string;
  body: string;
  /** e.g. { groupId, txId } so the app can open the right screen. */
  data?: Record<string, string>;
}

export interface PushResult {
  sent: number;
  /** Tokens the service reported as DeviceNotRegistered: the caller should delete them. */
  invalidTokens: string[];
}

export interface PushService {
  /** Sends in chunks of 100; never throws (network errors are logged and counted as not sent). */
  send(messages: PushMessage[]): Promise<PushResult>;
}

export interface PushOptions {
  fetch?: typeof globalThis.fetch;
  /** Default 'https://exp.host/--/api/v2/push/send'. */
  endpoint?: string;
  /** When false (env CUADRA_PUSH=off or in tests), send() is a no-op that records messages. */
  enabled?: boolean;
}

const DEFAULT_ENDPOINT = 'https://exp.host/--/api/v2/push/send';

/** Expo accepts at most 100 messages per request. */
const MAX_MESSAGES_PER_REQUEST = 100;

const TOKEN_RE = /^(?:Exponent|Expo)PushToken\[[^[\]\s]{1,200}\]$/;

/** Valid Expo push token shape. */
export function isExpoPushToken(token: string): boolean {
  return typeof token === 'string' && TOKEN_RE.test(token.trim());
}

interface ExpoTicket {
  status?: unknown;
  details?: unknown;
}

interface ExpoResponseBody {
  data?: unknown;
}

interface ExpoDetails {
  error?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

/** Tickets of one response, accepting the single-object shape too. */
function ticketsOf(body: unknown): ExpoTicket[] {
  if (!isRecord(body)) return [];
  const { data } = body as ExpoResponseBody;
  if (Array.isArray(data)) return data.filter(isRecord) as ExpoTicket[];
  if (isRecord(data)) return [data as ExpoTicket];
  return [];
}

function errorCode(ticket: ExpoTicket): string | null {
  if (!isRecord(ticket.details)) return null;
  const { error } = ticket.details as ExpoDetails;
  return typeof error === 'string' ? error : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createPushService(opts: PushOptions = {}): PushService & { sentLog: PushMessage[] } {
  const doFetch = opts.fetch ?? globalThis.fetch;
  const endpoint = opts.endpoint ?? DEFAULT_ENDPOINT;
  const enabled = opts.enabled ?? process.env.CUADRA_PUSH !== 'off';
  const sentLog: PushMessage[] = [];

  const payloadOf = (message: PushMessage): PushMessage & { sound: 'default' } => ({
    to: message.to,
    title: message.title,
    body: message.body,
    ...(message.data === undefined ? {} : { data: message.data }),
    sound: 'default',
  });

  async function sendChunk(chunk: PushMessage[], result: PushResult): Promise<void> {
    let response: Response;
    try {
      response = await doFetch(endpoint, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'Accept-Encoding': 'gzip, deflate',
        },
        body: JSON.stringify(chunk.map(payloadOf)),
      });
    } catch (error) {
      console.error('push: no se pudo contactar con el servicio:', errorMessage(error));
      return;
    }
    if (!response.ok) {
      console.error(`push: el servicio respondió HTTP ${response.status}`);
      return;
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      console.error('push: respuesta no válida:', errorMessage(error));
      return;
    }
    const tickets = ticketsOf(body);
    for (let index = 0; index < tickets.length && index < chunk.length; index += 1) {
      const ticket = tickets[index];
      if (ticket.status === 'ok') {
        result.sent += 1;
        continue;
      }
      const code = errorCode(ticket);
      if (code === 'DeviceNotRegistered') {
        const token = chunk[index].to;
        if (!result.invalidTokens.includes(token)) result.invalidTokens.push(token);
      } else {
        console.error(`push: mensaje rechazado (${code ?? 'sin detalles'})`);
      }
    }
  }

  return {
    sentLog,
    async send(messages: PushMessage[]): Promise<PushResult> {
      const result: PushResult = { sent: 0, invalidTokens: [] };
      const list = Array.isArray(messages) ? messages : [];

      // Tokens that are not Expo tokens can never be delivered: report them so the
      // caller deletes them, exactly like DeviceNotRegistered.
      const deliverable: PushMessage[] = [];
      for (const message of list) {
        if (message !== null && typeof message === 'object' && isExpoPushToken(message.to)) {
          deliverable.push(message);
        } else {
          const token = isRecord(message) && typeof message.to === 'string' ? message.to : '';
          if (token !== '' && !result.invalidTokens.includes(token)) result.invalidTokens.push(token);
        }
      }

      if (!enabled) {
        for (const message of list) sentLog.push(message);
        return result;
      }

      for (let start = 0; start < deliverable.length; start += MAX_MESSAGES_PER_REQUEST) {
        const chunk = deliverable.slice(start, start + MAX_MESSAGES_PER_REQUEST);
        await sendChunk(chunk, result);
      }
      return result;
    },
  };
}
