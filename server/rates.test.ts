// Rates tests: a fake fetch and an injected clock, so nothing touches the network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createRatesService } from './rates.ts';

interface Call {
  url: string;
  signal: AbortSignal | undefined;
}

interface FakeProvider {
  calls: Call[];
  fetch: typeof globalThis.fetch;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function fakeProvider(handler: (url: string) => Response | Promise<Response>): FakeProvider {
  const calls: Call[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, signal: init?.signal ?? undefined });
    return handler(url);
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

const EUR_BODY = {
  base: 'EUR',
  date: '2026-12-04',
  rates: { USD: 1.08, GBP: 0.85, JPY: 170 },
};

describe('createRatesService', () => {
  it('fetches, normalises and caches per base', async () => {
    const provider = fakeProvider(() => jsonResponse(EUR_BODY));
    let clock = 1_000_000;
    const service = createRatesService({ fetch: provider.fetch, now: () => clock });

    const first = await service.getRates('EUR');
    assert.equal(first.base, 'EUR');
    assert.equal(first.date, '2026-12-04');
    assert.equal(first.rates.USD, 1.08);
    assert.equal(first.rates.GBP, 0.85);
    assert.equal(first.rates.EUR, 1, 'the base currency is always 1');

    const second = await service.getRates('EUR');
    assert.deepEqual(second, first);
    assert.equal(provider.calls.length, 1, 'second call is served from cache');
    assert.match(provider.calls[0].url, /^https:\/\/api\.frankfurter\.dev\/v1\/latest\?base=EUR$/);

    clock += 1000;
    await service.getRates('EUR');
    assert.equal(provider.calls.length, 1, 'still fresh one second later');

    await service.getRates('USD');
    assert.equal(provider.calls.length, 2, 'each base has its own cache entry');
    assert.match(provider.calls[1].url, /base=USD$/);
  });

  it('refreshes after the TTL expires', async () => {
    const provider = fakeProvider(() => jsonResponse(EUR_BODY));
    let clock = 0;
    const service = createRatesService({
      fetch: provider.fetch,
      now: () => clock,
      ttlMs: 60_000,
    });

    await service.getRates('EUR');
    clock = 59_999;
    await service.getRates('EUR');
    assert.equal(provider.calls.length, 1);

    clock = 60_000;
    await service.getRates('EUR');
    assert.equal(provider.calls.length, 2, 'an entry at exactly ttl is stale');
  });

  it('serves the last cached table when the provider fails', async () => {
    let fail = false;
    const provider = fakeProvider(() =>
      fail ? jsonResponse({ error: 'boom' }, 503) : jsonResponse(EUR_BODY),
    );
    let clock = 0;
    const service = createRatesService({ fetch: provider.fetch, now: () => clock, ttlMs: 1000 });

    const fresh = await service.getRates('EUR');
    clock = 5000;
    fail = true;
    const stale = await service.getRates('EUR');
    assert.deepEqual(stale, fresh);
    assert.equal(provider.calls.length, 2, 'it did try the provider first');
  });

  it('falls back to the cache when the provider throws', async () => {
    let fail = false;
    const provider = fakeProvider(() => {
      if (fail) throw new Error('network down');
      return jsonResponse(EUR_BODY);
    });
    let clock = 0;
    const service = createRatesService({ fetch: provider.fetch, now: () => clock, ttlMs: 10 });

    await service.getRates('EUR');
    clock = 100;
    fail = true;
    const table = await service.getRates('EUR');
    assert.equal(table.base, 'EUR');
  });

  it('throws the Spanish error when there is no cache', async () => {
    const provider = fakeProvider(() => jsonResponse({ error: 'boom' }, 500));
    const service = createRatesService({ fetch: provider.fetch });
    await assert.rejects(() => service.getRates('EUR'), /^Error: No se pudieron obtener los tipos de cambio$/);
  });

  it('throws when the provider throws and nothing is cached', async () => {
    const provider = fakeProvider(() => {
      throw new Error('offline');
    });
    const service = createRatesService({ fetch: provider.fetch });
    await assert.rejects(service.getRates('USD'), /No se pudieron obtener los tipos de cambio/);
  });

  it('rejects invalid currency codes without calling the provider', async () => {
    const provider = fakeProvider(() => jsonResponse(EUR_BODY));
    const service = createRatesService({ fetch: provider.fetch });
    for (const base of ['eur', 'EU', 'EURO', '', 'EU1', ' EU']) {
      await assert.rejects(service.getRates(base), /^Error: Moneda no válida$/, base);
    }
    assert.equal(provider.calls.length, 0);
  });

  it('aborts the request after the timeout', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const hangingFetch = ((_input: string | URL | Request, init?: RequestInit) => {
      const signal = init?.signal ?? undefined;
      signals.push(signal);
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });
    }) as typeof globalThis.fetch;

    const service = createRatesService({ fetch: hangingFetch, timeoutMs: 20 });
    await assert.rejects(service.getRates('EUR'), /No se pudieron obtener los tipos de cambio/);
    assert.equal(signals.length, 1);
    assert.equal(signals[0]?.aborted, true, 'the provider request was aborted');
  });

  it('ignores junk in the provider payload', async () => {
    const provider = fakeProvider(() =>
      jsonResponse({
        base: 'EUR',
        date: 'no-es-fecha',
        rates: { USD: '1.08', GBP: 0.85, ARS: -3, eur: 2, XYZ: 1.5 },
      }),
    );
    const service = createRatesService({ fetch: provider.fetch });
    const table = await service.getRates('EUR');
    assert.deepEqual(table.rates, { GBP: 0.85, XYZ: 1.5, EUR: 1 });
    assert.match(table.date, /^\d{4}-\d{2}-\d{2}$/, 'falls back to today when the date is invalid');
  });

  it('rejects a payload without rates', async () => {
    const provider = fakeProvider(() => jsonResponse({ base: 'EUR', date: '2026-12-04' }));
    const service = createRatesService({ fetch: provider.fetch });
    await assert.rejects(service.getRates('EUR'), /No se pudieron obtener los tipos de cambio/);
  });

  it('honours a custom base URL', async () => {
    const provider = fakeProvider(() => jsonResponse(EUR_BODY));
    const service = createRatesService({ fetch: provider.fetch, baseUrl: 'http://localhost:9/v1/' });
    await service.getRates('EUR');
    assert.equal(provider.calls[0].url, 'http://localhost:9/v1/latest?base=EUR');
  });

  it('asks for the historic table of a date and caches it for good', async () => {
    const provider = fakeProvider((url) =>
      url.includes('/2026-11-30')
        ? jsonResponse({ base: 'EUR', date: '2026-11-30', rates: { USD: 1.05 } })
        : jsonResponse(EUR_BODY),
    );
    let clock = 0;
    const service = createRatesService({ fetch: provider.fetch, now: () => clock, ttlMs: 1000 });

    const table = await service.getRates('EUR', '2026-11-30');
    assert.equal(table.date, '2026-11-30');
    assert.equal(table.rates.USD, 1.05);
    assert.equal(table.rates.EUR, 1);
    assert.equal(
      provider.calls[0].url,
      'https://api.frankfurter.dev/v1/2026-11-30?base=EUR',
      'the date goes in the path, the base in the query',
    );

    // A past day never changes: the entry survives any TTL and any clock jump.
    clock = 10 * 365 * 24 * 60 * 60 * 1000;
    const again = await service.getRates('EUR', '2026-11-30');
    assert.deepEqual(again, table);
    assert.equal(provider.calls.length, 1);

    // The live table of the same base is a different cache entry.
    const live = await service.getRates('EUR');
    assert.equal(live.date, EUR_BODY.date);
    assert.equal(provider.calls.length, 2);
    assert.match(provider.calls[1].url, /\/v1\/latest\?base=EUR$/);

    // Another date is another entry.
    await service.getRates('EUR', '2026-11-29');
    assert.equal(provider.calls.length, 3);
    assert.match(provider.calls[2].url, /\/2026-11-29\?base=EUR$/);

    // And another base for the same date is fetched by its own base.
    await service.getRates('USD', '2026-11-29');
    assert.equal(provider.calls.length, 4);
    assert.match(provider.calls[3].url, /\/2026-11-29\?base=USD$/);
  });

  it('falls back to the requested date when the provider omits it', async () => {
    const provider = fakeProvider(() => jsonResponse({ base: 'EUR', rates: { USD: 1.1 } }));
    const service = createRatesService({ fetch: provider.fetch, now: () => 0 });
    const table = await service.getRates('EUR', '2026-11-30');
    assert.equal(table.date, '2026-11-30');
  });

  it('rejects a malformed historic date without calling the provider', async () => {
    const provider = fakeProvider(() => jsonResponse(EUR_BODY));
    const service = createRatesService({ fetch: provider.fetch });
    for (const date of ['30-11-2026', '2026-11-30T00:00:00Z', '', 'ayer']) {
      await assert.rejects(service.getRates('EUR', date), /^Error: Fecha no válida$/, date);
    }
    assert.equal(provider.calls.length, 0);
  });

  it('fails a historic request when the provider is down and nothing is cached', async () => {
    const provider = fakeProvider(() => jsonResponse({ error: 'boom' }, 500));
    const service = createRatesService({ fetch: provider.fetch });
    await assert.rejects(
      service.getRates('EUR', '2026-11-30'),
      /No se pudieron obtener los tipos de cambio/,
    );
  });

  it('deduplicates concurrent requests for the same base', async () => {
    const provider = fakeProvider(() => jsonResponse(EUR_BODY));
    const service = createRatesService({ fetch: provider.fetch });
    const [a, b, c] = await Promise.all([
      service.getRates('EUR'),
      service.getRates('EUR'),
      service.getRates('EUR'),
    ]);
    assert.deepEqual(a, b);
    assert.deepEqual(b, c);
    assert.equal(provider.calls.length, 1);
  });
});
