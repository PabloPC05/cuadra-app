// Push tests: a fake fetch stands in for the Expo service, so nothing leaves the process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createPushService, isExpoPushToken } from './push.ts';
import type { PushMessage } from './push.ts';

const TOKEN_A = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]';
const TOKEN_B = 'ExpoPushToken[bbbbbbbbbbbbbbbbbbbbbb]';
const TOKEN_GONE = 'ExponentPushToken[gonegonegonegonegonego]';

interface Request {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  body: unknown;
}

function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : headers[key];
}

function capturingFetch(handler: (request: Request) => Response | Promise<Response>) {
  const requests: Request[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries((init?.headers ?? {}) as Record<string, string>)) {
      headers[key] = value;
    }
    const request: Request = {
      url,
      method: init?.method,
      headers,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
    };
    requests.push(request);
    return handler(request);
  }) as typeof globalThis.fetch;
  return { requests, fetch };
}

function okResponse(count: number): Response {
  return new Response(
    JSON.stringify({ data: Array.from({ length: count }, () => ({ status: 'ok', id: 'x' })) }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function messages(count: number, to = TOKEN_A): PushMessage[] {
  return Array.from({ length: count }, (_value, index) => ({
    to,
    title: 'Cuadra',
    body: `Mensaje ${index}`,
    data: { groupId: 'g1', txId: `t${index}` },
  }));
}

describe('isExpoPushToken', () => {
  it('accepts both token prefixes', () => {
    assert.equal(isExpoPushToken(TOKEN_A), true);
    assert.equal(isExpoPushToken(TOKEN_B), true);
    assert.equal(isExpoPushToken(' ExponentPushToken[abc_-123] '), true);
  });

  it('rejects anything else', () => {
    for (const token of [
      '',
      'ExponentPushToken',
      'ExponentPushToken[]',
      'ExponentPushToken[espacio aqui]',
      'exponentpushtoken[abc]',
      'FCMToken[abc]',
      'ExponentPushToken[abc',
      'ExponentPushToken[abc]]',
      'abc',
    ]) {
      assert.equal(isExpoPushToken(token), false, JSON.stringify(token));
    }
  });
});

describe('createPushService', () => {
  it('posts messages in chunks of 100', async () => {
    const { requests, fetch } = capturingFetch((request) => okResponse((request.body as unknown[]).length));
    const service = createPushService({ fetch, enabled: true });
    const result = await service.send(messages(250));

    assert.equal(requests.length, 3, '250 messages -> 3 requests');
    assert.deepEqual(
      requests.map((request) => (request.body as unknown[]).length),
      [100, 100, 50],
    );
    assert.equal(result.sent, 250);
    assert.deepEqual(result.invalidTokens, []);
    assert.deepEqual(service.sentLog, [], 'nothing recorded when the service is enabled');
  });

  it('sends the documented headers and payload', async () => {
    const { requests, fetch } = capturingFetch(() => okResponse(1));
    const service = createPushService({ fetch, enabled: true });
    await service.send([
      { to: TOKEN_A, title: 'Nuevo gasto', body: 'Marta añadió "Cena"', data: { groupId: 'g1' } },
      { to: TOKEN_B, title: 'Sin datos', body: 'x' },
    ]);

    const request = requests[0];
    assert.equal(request.url, 'https://exp.host/--/api/v2/push/send');
    assert.equal(request.method, 'POST');
    assert.equal(headerValue(request.headers, 'Accept'), 'application/json');
    assert.equal(headerValue(request.headers, 'Content-Type'), 'application/json');
    assert.equal(headerValue(request.headers, 'Accept-Encoding'), 'gzip, deflate');
    assert.deepEqual(request.body, [
      {
        to: TOKEN_A,
        title: 'Nuevo gasto',
        body: 'Marta añadió "Cena"',
        data: { groupId: 'g1' },
        sound: 'default',
      },
      { to: TOKEN_B, title: 'Sin datos', body: 'x', sound: 'default' },
    ]);
  });

  it('collects DeviceNotRegistered tokens', async () => {
    const { fetch } = capturingFetch(() =>
      new Response(
        JSON.stringify({
          data: [
            { status: 'ok', id: '1' },
            { status: 'error', message: 'not registered', details: { error: 'DeviceNotRegistered' } },
            { status: 'error', message: 'too big', details: { error: 'MessageTooBig' } },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const service = createPushService({ fetch, enabled: true });
    const result = await service.send([
      { to: TOKEN_A, title: 'a', body: 'a' },
      { to: TOKEN_GONE, title: 'b', body: 'b' },
      { to: TOKEN_B, title: 'c', body: 'c' },
    ]);

    assert.deepEqual(result.invalidTokens, [TOKEN_GONE]);
    assert.equal(result.sent, 1, 'only the ok ticket counts as sent');
  });

  it('collects invalid tokens across chunks', async () => {
    const { fetch } = capturingFetch((request) =>
      new Response(
        JSON.stringify({
          data: (request.body as { to: string }[]).map((message) => ({
            status: message.to === TOKEN_GONE ? 'error' : 'ok',
            details: message.to === TOKEN_GONE ? { error: 'DeviceNotRegistered' } : undefined,
          })),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const service = createPushService({ fetch, enabled: true });
    const list = messages(150);
    list[120] = { to: TOKEN_GONE, title: 'x', body: 'y' };
    list[130] = { to: TOKEN_GONE, title: 'x', body: 'y' };
    const result = await service.send(list);
    assert.equal(result.sent, 148);
    assert.deepEqual(result.invalidTokens, [TOKEN_GONE]);
  });

  it('never throws on network errors', async () => {
    const { fetch } = capturingFetch(() => {
      throw new Error('ECONNRESET');
    });
    const service = createPushService({ fetch, enabled: true });
    const result = await service.send(messages(5));
    assert.deepEqual(result, { sent: 0, invalidTokens: [] });
  });

  it('never throws on HTTP errors or broken bodies', async () => {
    const serverError = capturingFetch(() => new Response('boom', { status: 500 }));
    const service = createPushService({ fetch: serverError.fetch, enabled: true });
    assert.deepEqual(await service.send(messages(2)), { sent: 0, invalidTokens: [] });

    const broken = capturingFetch(() => new Response('not json', { status: 200 }));
    const brokenService = createPushService({ fetch: broken.fetch, enabled: true });
    assert.deepEqual(await brokenService.send(messages(2)), { sent: 0, invalidTokens: [] });
  });

  it('does nothing but record messages when disabled', async () => {
    const { requests, fetch } = capturingFetch(() => okResponse(1));
    const service = createPushService({ fetch, enabled: false });
    const list = messages(3);
    const result = await service.send(list);

    assert.equal(requests.length, 0, 'no network when disabled');
    assert.equal(service.sentLog.length, 3);
    assert.deepEqual(service.sentLog, list);
    assert.equal(result.sent, 0);
  });

  it('is enabled by default and disabled by CUADRA_PUSH=off', async () => {
    const previous = process.env.CUADRA_PUSH;
    try {
      const first = capturingFetch(() => okResponse(1));
      const enabledService = createPushService({ fetch: first.fetch });
      await enabledService.send(messages(1));
      assert.equal(first.requests.length, 1, 'enabled by default');

      process.env.CUADRA_PUSH = 'off';
      const second = capturingFetch(() => okResponse(1));
      const disabledService = createPushService({ fetch: second.fetch });
      await disabledService.send(messages(1));
      assert.equal(second.requests.length, 0, 'CUADRA_PUSH=off disables sending');
      assert.equal(disabledService.sentLog.length, 1);
    } finally {
      if (previous === undefined) delete process.env.CUADRA_PUSH;
      else process.env.CUADRA_PUSH = previous;
    }
  });

  it('reports non-Expo tokens as invalid without calling the service', async () => {
    const { requests, fetch } = capturingFetch(() => okResponse(1));
    const service = createPushService({ fetch, enabled: true });
    const result = await service.send([
      { to: 'no-es-un-token', title: 'a', body: 'a' },
      { to: TOKEN_A, title: 'b', body: 'b' },
    ]);
    assert.deepEqual(result.invalidTokens, ['no-es-un-token']);
    assert.equal(result.sent, 1);
    assert.equal(requests.length, 1);
    assert.deepEqual((requests[0].body as { to: string }[]).map((message) => message.to), [TOKEN_A]);
  });

  it('accepts an empty list and a custom endpoint', async () => {
    const { requests, fetch } = capturingFetch(() => okResponse(0));
    const service = createPushService({ fetch, enabled: true, endpoint: 'http://localhost:1/push' });
    assert.deepEqual(await service.send([]), { sent: 0, invalidTokens: [] });
    assert.equal(requests.length, 0);

    await service.send(messages(1));
    assert.equal(requests[0].url, 'http://localhost:1/push');
  });

  it('handles a single ticket returned as an object', async () => {
    const { fetch } = capturingFetch(() =>
      new Response(JSON.stringify({ data: { status: 'error', details: { error: 'DeviceNotRegistered' } } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const service = createPushService({ fetch, enabled: true });
    const result = await service.send(messages(1));
    assert.deepEqual(result.invalidTokens, [TOKEN_A]);
  });
});
