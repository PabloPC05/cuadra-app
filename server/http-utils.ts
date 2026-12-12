// Small helpers on top of node:http: JSON responses, body reading, errors,
// security headers and a tiny in-memory rate limiter.

import type { IncomingMessage, ServerResponse } from 'node:http';

/** Maximum accepted JSON request body: 100 KB. Attachments have their own 8 MB limit. */
export const MAX_BODY_BYTES = 100 * 1024;

/**
 * Headers added to every response, whatever its origin. The Expo web build used for
 * testing calls the API cross-origin, so the API is open to any origin (there are no
 * cookies: the group token in the URL is the credential).
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Access-Control-Allow-Origin': '*',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

/**
 * Headers a browser preflight may ask for: the author and idempotency key on writes and the
 * server key (`Authorization`, personal server / CLI / MCP) on any request.
 */
export const CORS_ALLOW_HEADERS = 'Content-Type, X-Cuadra-Author, Idempotency-Key, Authorization';

/** Error that maps directly to an HTTP response. */
export class HttpError extends Error {
  status: number;
  details: string[] | undefined;

  constructor(status: number, message: string, details?: string[]) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.details = details;
  }
}

export interface ApiErrorBody {
  error: string;
  details?: string[];
}

export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(payload)),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

export function sendError(
  res: ServerResponse,
  status: number,
  error: string,
  details?: string[],
): void {
  const body: ApiErrorBody = details && details.length > 0 ? { error, details } : { error };
  sendJson(res, status, body);
}

export function sendNoContent(res: ServerResponse): void {
  res.writeHead(204, { ...SECURITY_HEADERS, 'Cache-Control': 'no-store' });
  res.end();
}

/** CORS preflight answer for /api: which methods and headers a browser may use. */
export function sendPreflight(res: ServerResponse, methods: string): void {
  res.writeHead(204, {
    ...SECURITY_HEADERS,
    'Access-Control-Allow-Methods': methods,
    'Access-Control-Allow-Headers': CORS_ALLOW_HEADERS,
    'Access-Control-Max-Age': '86400',
    'Cache-Control': 'no-store',
  });
  res.end();
}

/** Read the raw request body, rejecting anything over `limit` bytes. */
export async function readBody(
  req: IncomingMessage,
  limit = MAX_BODY_BYTES,
  tooLarge = 'El cuerpo de la petición es demasiado grande (máximo 100 KB)',
): Promise<Buffer> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) {
    throw new HttpError(413, tooLarge);
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    total += buffer.length;
    if (total > limit) {
      throw new HttpError(413, tooLarge);
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

/** Read and parse a JSON body. Empty, malformed or oversized bodies become HttpErrors. */
export async function readJson(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<unknown> {
  const buffer = await readBody(req, limit);
  if (buffer.length === 0) {
    throw new HttpError(400, 'Se esperaba un cuerpo JSON');
  }
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    throw new HttpError(400, 'JSON no válido');
  }
}

/** Client address used for rate limiting (the socket, not spoofable headers). */
/**
 * Client address for rate limiting. Behind a reverse proxy (Caddy, nginx) set
 * TRUST_PROXY=1 so the first X-Forwarded-For hop is used instead of the proxy's address.
 */
export function clientIp(req: IncomingMessage): string {
  if (process.env.TRUST_PROXY === '1') {
    const forwarded = req.headers['x-forwarded-for'];
    const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress ?? 'desconocido';
}

export interface RateLimiter {
  /** Returns true when the call is allowed, false when the limit is exhausted. */
  check(key: string, now?: number): boolean;
}

/** Fixed-window-in-sliding-form limiter: at most `limit` hits per `windowMs` per key. */
export function createRateLimiter(limit: number, windowMs: number): RateLimiter {
  const hits = new Map<string, number[]>();
  return {
    check(key: string, now = Date.now()): boolean {
      const recent = (hits.get(key) ?? []).filter((time) => now - time < windowMs);
      if (recent.length >= limit) {
        hits.set(key, recent);
        return false;
      }
      recent.push(now);
      hits.set(key, recent);
      if (hits.size > 5000) {
        for (const [otherKey, times] of hits) {
          if (times.length === 0) hits.delete(otherKey);
        }
      }
      return true;
    },
  };
}
