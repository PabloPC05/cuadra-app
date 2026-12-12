// CONTRACT (implemented by the server-modules agent): exchange rates with caching.
// Provider: Frankfurter (ECB reference rates, no API key):
//   GET https://api.frankfurter.dev/v1/latest?base=EUR  (live)
//   GET https://api.frankfurter.dev/v1/2026-11-30?base=EUR  (historic, past dates only)
// -> { "base": "EUR", "date": "2026-12-04", "rates": { "USD": 1.08, ... } }.
// Currencies the provider lacks (e.g. ARS, COP, CLP, MAD) are simply absent.

import type { CurrencyCode, RatesTable } from '../shared/types.ts';

export interface RatesService {
  /**
   * Rates for `base` (3 upper-case letters). Without `date` they are the live rates,
   * served from cache when younger than `ttlMs` (default 6 h). With `date` (a past
   * "YYYY-MM-DD" date) they are the provider's rates for that day, cached for good:
   * a past day never changes. On provider failure returns the last cached table if
   * any, else throws Error('No se pudieron obtener los tipos de cambio').
   */
  getRates(base: string, date?: string): Promise<RatesTable>;
}

export interface RatesOptions {
  /** Injected for tests; defaults to globalThis.fetch. */
  fetch?: typeof globalThis.fetch;
  /** Provider base URL, default 'https://api.frankfurter.dev/v1'. */
  baseUrl?: string;
  ttlMs?: number;
  /** Request timeout, default 8000 ms. */
  timeoutMs?: number;
  /** Clock in ms, injected for tests; defaults to Date.now. */
  now?: () => number;
}

const DEFAULT_BASE_URL = 'https://api.frankfurter.dev/v1';
const DEFAULT_TTL_MS = 6 * 60 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 8000;
const CURRENCY_RE = /^[A-Z]{3}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const FAILURE_MESSAGE = 'No se pudieron obtener los tipos de cambio';

interface CacheEntry {
  fetchedAt: number;
  table: RatesTable;
}

interface ProviderBody {
  base?: unknown;
  date?: unknown;
  rates?: unknown;
}

/** Normalise the provider payload to a RatesTable, or throw if it is unusable. */
function normalise(base: string, body: unknown, fallbackDate: string): RatesTable {
  if (body === null || typeof body !== 'object') {
    throw new Error('Proveedor de tipos de cambio: respuesta no válida');
  }
  const payload = body as ProviderBody;
  const raw = payload.rates;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Proveedor de tipos de cambio: respuesta no válida');
  }
  const rates: Record<CurrencyCode, number> = {};
  for (const [code, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) continue;
    if (!CURRENCY_RE.test(code)) continue;
    rates[code] = value;
  }
  rates[base] = 1;
  const date =
    typeof payload.date === 'string' && ISO_DATE_RE.test(payload.date) ? payload.date : fallbackDate;
  return { base, date, rates };
}

export function createRatesService(opts: RatesOptions = {}): RatesService {
  const doFetch = opts.fetch ?? globalThis.fetch;
  const baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = opts.now ?? Date.now;

  const cache = new Map<string, CacheEntry>();
  const inFlight = new Map<string, Promise<RatesTable>>();

  function todayISO(): string {
    return new Date(now()).toISOString().slice(0, 10);
  }

  /** Cache key: the base alone for live rates, base+date for a historic table. */
  function cacheKey(base: string, date: string | null): string {
    return date === null ? base : `${base}|${date}`;
  }

  async function requestRates(base: string, date: string | null): Promise<RatesTable> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const path = date === null ? 'latest' : date;
    try {
      const response = await doFetch(`${baseUrl}/${path}?base=${encodeURIComponent(base)}`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`Proveedor de tipos de cambio: HTTP ${response.status}`);
      }
      const body: unknown = await response.json();
      return normalise(base, body, date ?? todayISO());
    } finally {
      clearTimeout(timer);
    }
  }

  async function refresh(base: string, date: string | null): Promise<RatesTable> {
    const key = cacheKey(base, date);
    const pending = inFlight.get(key);
    if (pending !== undefined) return pending;
    const promise = (async () => {
      try {
        const table = await requestRates(base, date);
        cache.set(key, { fetchedAt: now(), table });
        return table;
      } catch (error) {
        const cached = cache.get(key);
        if (cached !== undefined) {
          console.error(`rates: usando tipos en caché para ${key}:`, errorMessage(error));
          return cached.table;
        }
        throw new Error(FAILURE_MESSAGE);
      } finally {
        inFlight.delete(key);
      }
    })();
    inFlight.set(key, promise);
    return promise;
  }

  return {
    async getRates(base: string, date?: string): Promise<RatesTable> {
      if (typeof base !== 'string' || !CURRENCY_RE.test(base)) {
        throw new Error('Moneda no válida');
      }
      let day: string | null = null;
      if (date !== undefined) {
        if (typeof date !== 'string' || !ISO_DATE_RE.test(date)) {
          throw new Error('Fecha no válida');
        }
        day = date;
      }
      const cached = cache.get(cacheKey(base, day));
      // A past day is fixed: historic tables never expire, live ones age out.
      if (cached !== undefined && (day !== null || now() - cached.fetchedAt < ttlMs)) {
        return cached.table;
      }
      return refresh(base, day);
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
