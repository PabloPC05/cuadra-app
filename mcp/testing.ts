// Shared harness for the MCP tests (not a test file itself).
//
// Every test gets a real API on a random port (server/app.ts with a temporary dataDir),
// deterministic exchange rates, no push notifications, a real MCP client over the
// in-memory transport and a temporary registry file.

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createApp } from '../server/app.ts';
import type { RatesService } from '../server/rates.ts';
import type { RatesTable } from '../shared/types.ts';
import { createCuadraMcpServer } from './server.ts';

export interface ToolCallResult {
  text: string;
  isError: boolean;
  structured: Record<string, unknown> | undefined;
}

export interface ToolInfo {
  name: string;
  description: string;
  readOnlyHint: boolean | undefined;
  destructiveHint: boolean | undefined;
}

export interface RegistryEntry {
  id: string;
  name: string;
  me?: string;
  seenTickets?: string[];
}

/** A notification the server sent on its own (the Claude Code channel). */
export interface CapturedNotice {
  method: string;
  params: Record<string, unknown>;
}

export interface TestEnv {
  base: string;
  registryFile: string;
  dataDir: string;
  client: Client;
  /** Notifications the server sent to the client, in order. */
  notices: CapturedNotice[];
  call(name: string, args?: Record<string, unknown>): Promise<ToolCallResult>;
  tools(): Promise<ToolInfo[]>;
  prompts(): Promise<{ name: string; description: string }[]>;
  prompt(name: string, args?: Record<string, string>): Promise<string>;
  readResource(uri: string): Promise<string>;
  registry(): RegistryEntry[];
}

/** 1 EUR = x units. The fake only knows these; anything else is "no rate". */
export const EUR_RATES: Record<string, number> = {
  EUR: 1,
  USD: 1.25,
  CHF: 0.95,
  GBP: 0.85,
};

/** Deterministic rates table for any base, derived from EUR_RATES. */
export function rateTableFor(base: string, date = '2026-12-04'): RatesTable {
  const baseRate = EUR_RATES[base] ?? 1;
  const rates: Record<string, number> = {};
  for (const [code, value] of Object.entries(EUR_RATES)) {
    if (code === base) continue;
    rates[code] = Number((value / baseRate).toPrecision(6));
  }
  return { base, date, rates };
}

export interface FakeRatesOptions {
  /** Make getRates throw, as when the provider is down. */
  down?: boolean;
  /** Table per base override. */
  table?: (base: string) => RatesTable;
}

/** In-memory RatesService; no network in tests. */
export function fakeRatesService(options: FakeRatesOptions = {}): RatesService {
  return {
    async getRates(base: string): Promise<RatesTable> {
      if (options.down === true) throw new Error('No se pudieron obtener los tipos de cambio');
      const table = options.table === undefined ? rateTableFor(base) : options.table(base);
      return table;
    },
  };
}

export interface SetupOptions {
  rates?: FakeRatesOptions;
  /** false to check the "no local files" behaviour of the HTTP transport. */
  localFiles?: boolean;
  /** Declare the Claude Code channel (stdio) and, with watchSeconds, start the watcher. */
  channel?: boolean;
  /** Seconds between polls of the ticket inbox; 0 disables the watcher. */
  watchSeconds?: number;
}

export async function setup(t: TestContext, options: SetupOptions = {}): Promise<TestEnv> {
  const dataDir = mkdtempSync(join(tmpdir(), 'cuadra-mcp-data-'));
  const registryDir = mkdtempSync(join(tmpdir(), 'cuadra-mcp-reg-'));
  const registryFile = join(registryDir, 'groups.json');

  const api: Server = createApp({
    dataDir,
    ratesService: fakeRatesService(options.rates),
    pushService: null,
  });
  await new Promise<void>((resolve) => {
    api.listen(0, '127.0.0.1', () => resolve());
  });
  const address = api.address();
  if (address === null || typeof address === 'string') throw new Error('La API no tiene puerto');
  const base = `http://127.0.0.1:${(address as AddressInfo).port}`;

  const serverOptions = {
    baseUrl: base,
    registryFile,
    ...(options.localFiles === undefined ? {} : { localFiles: options.localFiles }),
    ...(options.channel === undefined ? {} : { channel: options.channel }),
    ...(options.watchSeconds === undefined ? {} : { watchSeconds: options.watchSeconds }),
  };
  const mcp = createCuadraMcpServer(serverOptions);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const notices: CapturedNotice[] = [];
  const client = new Client({ name: 'cuadra-mcp-test', version: '1.0.0' }, { capabilities: {} });
  // The channel method is one the SDK does not know: catch everything else.
  client.fallbackNotificationHandler = async (notification) => {
    notices.push({
      method: notification.method,
      params: (notification.params ?? {}) as Record<string, unknown>,
    });
  };
  await Promise.all([mcp.connect(serverTransport), client.connect(clientTransport)]);

  t.after(async () => {
    await client.close();
    await mcp.close();
    api.closeAllConnections();
    await new Promise<void>((resolve) => {
      api.close(() => resolve());
    });
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(registryDir, { recursive: true, force: true });
  });

  return {
    base,
    registryFile,
    dataDir,
    client,
    notices,
    async call(name, args = {}) {
      const result = await client.callTool({ name, arguments: args });
      const content = Array.isArray(result.content) ? result.content : [];
      const texts: string[] = [];
      for (const item of content) {
        if (item.type === 'text' && typeof item.text === 'string') texts.push(item.text);
      }
      return {
        text: texts.join('\n'),
        isError: result.isError === true,
        structured: result.structuredContent as Record<string, unknown> | undefined,
      };
    },
    async tools() {
      const listed = await client.listTools();
      return listed.tools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? '',
        readOnlyHint: tool.annotations?.readOnlyHint,
        destructiveHint: tool.annotations?.destructiveHint,
      }));
    },
    async prompts() {
      const listed = await client.listPrompts();
      return listed.prompts.map((prompt) => ({
        name: prompt.name,
        description: prompt.description ?? '',
      }));
    },
    async prompt(name, args = {}) {
      const result = await client.getPrompt({ name, arguments: args });
      const texts: string[] = [];
      for (const message of result.messages) {
        if (message.content.type === 'text' && typeof message.content.text === 'string') {
          texts.push(message.content.text);
        }
      }
      return texts.join('\n');
    },
    async readResource(uri) {
      const result = await client.readResource({ uri });
      const texts: string[] = [];
      for (const content of result.contents) {
        if ('text' in content && typeof content.text === 'string') texts.push(content.text);
      }
      return texts.join('\n');
    },
    registry() {
      if (!existsSync(registryFile)) return [];
      const raw = readFileSync(registryFile, 'utf8');
      if (raw.trim() === '') return [];
      return JSON.parse(raw) as RegistryEntry[];
    },
  };
}

// ------------------------------------------------------------------- helpers

export async function newGroup(
  env: TestEnv,
  options: { name?: string; members?: string[]; currency?: string; emoji?: string } = {},
): Promise<string> {
  const result = await env.call('create_group', {
    name: options.name ?? 'Viaje a Cádiz',
    currency: options.currency ?? 'EUR',
    members: options.members ?? ['Ana', 'Luis', 'Marta'],
    ...(options.emoji === undefined ? {} : { emoji: options.emoji }),
  });
  assert.equal(result.isError, false, result.text);
  const group = result.structured?.group as { id: string } | undefined;
  assert.ok(group, 'create_group debe devolver el grupo');
  return group.id;
}

export async function transactionId(env: TestEnv, group: string, title: string): Promise<string> {
  const listed = await env.call('list_transactions', { group, query: title });
  assert.equal(listed.isError, false, listed.text);
  const rows = listed.structured?.transactions as { id: string; title: string }[];
  const row = rows.find((entry) => entry.title === title);
  assert.ok(row, `no encuentro el movimiento «${title}»`);
  return row.id;
}

export async function rawCreateGroup(
  env: TestEnv,
  name: string,
  members: string[],
  currency = 'EUR',
): Promise<string> {
  const response = await fetch(`${env.base}/api/groups`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, currency, members }),
  });
  assert.equal(response.status, 201);
  const snapshot = (await response.json()) as { group: { id: string } };
  return snapshot.group.id;
}

export async function rawDeleteGroup(env: TestEnv, groupId: string): Promise<void> {
  const response = await fetch(`${env.base}/api/groups/${groupId}`, { method: 'DELETE' });
  assert.equal(response.status, 204);
}

export function structuredList<T>(result: ToolCallResult, key: string): T[] {
  const value = result.structured?.[key];
  assert.ok(Array.isArray(value), `structuredContent.${key} debe ser una lista`);
  return value as T[];
}

/** The Spanish sentence of a channel notification. */
export function noticeContent(notice: CapturedNotice): string {
  const content = notice.params.content;
  return typeof content === 'string' ? content : '';
}

/** Waits until `check` holds (3 s by default), polling every 25 ms. */
export async function waitFor(
  check: () => boolean,
  what: string,
  timeoutMs = 3000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 25);
    });
  }
  throw new Error(`Se agotó el tiempo esperando ${what}`);
}

/** Smallest valid PNG (1x1, transparent) as bytes, for receipt upload tests. */
export const TINY_PNG: Uint8Array = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);
