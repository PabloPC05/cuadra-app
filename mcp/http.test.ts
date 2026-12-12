// Tests of the Streamable HTTP transport: token required, stateless JSON-RPC, and the
// standalone entry point (CUADRA_MCP_PORT=0 so the OS picks the port).

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../server/app.ts';
import { createMcpHttpHandler, startMcpHttpServer } from './http.ts';
import { fakeRatesService } from './testing.ts';

const TOKEN = 'secreto-de-prueba';

interface HttpEnv {
  apiBase: string;
  mcpBase: string;
  registryFile: string;
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('sin puerto');
  return (address as AddressInfo).port;
}

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
}

function initializeBody(): string {
  return JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'cuadra-http-test', version: '1.0.0' },
    },
  });
}

async function setupHttp(t: TestContext): Promise<HttpEnv> {
  const dataDir = mkdtempSync(join(tmpdir(), 'cuadra-http-data-'));
  const registryDir = mkdtempSync(join(tmpdir(), 'cuadra-http-reg-'));
  const registryFile = join(registryDir, 'groups.json');

  const api = createApp({ dataDir, ratesService: fakeRatesService(), pushService: null });
  const apiPort = await listen(api);
  const apiBase = `http://127.0.0.1:${apiPort}`;

  const handler = createMcpHttpHandler({ baseUrl: apiBase, registryFile, token: TOKEN });
  const mcp = createServer((req, res) => {
    void handler(req, res);
  });
  const mcpPort = await listen(mcp);
  const mcpBase = `http://127.0.0.1:${mcpPort}`;

  t.after(async () => {
    await closeServer(mcp);
    await closeServer(api);
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(registryDir, { recursive: true, force: true });
  });

  return { apiBase, mcpBase, registryFile };
}

function httpHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...extra,
  };
}

// --------------------------------------------------------------------- tests

test('el endpoint HTTP exige un Bearer token', async (t) => {
  const env = await setupHttp(t);

  const withoutToken = await fetch(`${env.mcpBase}/mcp`, {
    method: 'POST',
    headers: httpHeaders(),
    body: initializeBody(),
  });
  assert.equal(withoutToken.status, 401);
  assert.equal(withoutToken.headers.get('www-authenticate'), 'Bearer');
  const payload = (await withoutToken.json()) as { error: string };
  assert.match(payload.error, /Bearer/);

  const wrongToken = await fetch(`${env.mcpBase}/mcp`, {
    method: 'POST',
    headers: httpHeaders({ authorization: 'Bearer no-es-el-token' }),
    body: initializeBody(),
  });
  assert.equal(wrongToken.status, 401);

  const notBearer = await fetch(`${env.mcpBase}/mcp`, {
    method: 'POST',
    headers: httpHeaders({ authorization: `Basic ${TOKEN}` }),
    body: initializeBody(),
  });
  assert.equal(notBearer.status, 401);

  // The handler refuses to be built without a token.
  assert.throws(
    () => createMcpHttpHandler({ baseUrl: env.apiBase, registryFile: env.registryFile, token: '  ' }),
    /token/,
  );
});

test('GET y DELETE contestan 405: el transporte es sin estado', async (t) => {
  const env = await setupHttp(t);
  const get = await fetch(`${env.mcpBase}/mcp`, {
    headers: { accept: 'text/event-stream', authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST, OPTIONS');
  const body = (await get.json()) as { error: string };
  assert.match(body.error, /POST/);

  const del = await fetch(`${env.mcpBase}/mcp`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(del.status, 405);
});

test('un cliente MCP remoto hace initialize, tools/list y llama herramientas', async (t) => {
  const env = await setupHttp(t);
  const transport = new StreamableHTTPClientTransport(new URL(`${env.mcpBase}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
  });
  const client = new Client({ name: 'cuadra-http-test', version: '1.0.0' }, { capabilities: {} });
  await client.connect(transport);
  t.after(async () => {
    await client.close();
  });

  const listed = await client.listTools();
  const names = listed.tools.map((tool) => tool.name);
  assert.ok(names.includes('add_expense'));
  assert.ok(names.includes('similar_group'));
  assert.ok(names.length >= 34, `esperaba las 34 herramientas y hay ${names.length}`);

  const created = await client.callTool({
    name: 'create_group',
    arguments: { name: 'Piso remoto', currency: 'EUR', members: ['Ana', 'Luis'] },
  });
  assert.notEqual(created.isError, true);
  const group = (created.structuredContent as { group: { id: string } }).group;
  assert.equal(group.id.length, 22);

  const added = await client.callTool({
    name: 'add_expense',
    arguments: {
      group: 'Piso remoto',
      title: 'Cena',
      amount: '30',
      paid_by: 'Ana',
      as_member: 'Ana',
    },
  });
  assert.notEqual(added.isError, true);

  const view = await client.callTool({ name: 'get_group', arguments: { group: 'Piso remoto' } });
  assert.notEqual(view.isError, true);
  const balances = (view.structuredContent as { balances: { name: string; net: number }[] }).balances;
  assert.equal(balances.find((balance) => balance.name === 'Ana')?.net, 1500);

  // Remote agents cannot touch the API host's files.
  const xlsx = await client.callTool({ name: 'export_xlsx', arguments: { group: 'Piso remoto' } });
  assert.equal(xlsx.isError, true);
  const content = Array.isArray(xlsx.content) ? xlsx.content : [];
  const text = content
    .map((item) => (item.type === 'text' && typeof item.text === 'string' ? item.text : ''))
    .join('\n');
  assert.match(text, /HTTP/);

  // Stateless: a second, independent client sees the same registry.
  const second = new StreamableHTTPClientTransport(new URL(`${env.mcpBase}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
  });
  const other = new Client({ name: 'cuadra-http-test-2', version: '1.0.0' }, { capabilities: {} });
  await other.connect(second);
  t.after(async () => {
    await other.close();
  });
  const groups = await other.callTool({ name: 'list_groups', arguments: {} });
  assert.notEqual(groups.isError, true);
  const list = (groups.structuredContent as { groups: { name: string }[] }).groups;
  assert.equal(list[0].name, 'Piso remoto');
});

test('el arranque suelto (node mcp/http.ts) sirve MCP con su token', async (t) => {
  const env = await setupHttp(t);
  const standalone = startMcpHttpServer({
    CUADRA_URL: env.apiBase,
    CUADRA_MCP_TOKEN: TOKEN,
    CUADRA_MCP_PORT: '0',
    CUADRA_MCP_REGISTRY: env.registryFile,
  });
  t.after(async () => {
    await closeServer(standalone);
  });
  await new Promise<void>((resolve) => {
    if (standalone.listening) return resolve();
    standalone.once('listening', () => resolve());
  });
  const address = standalone.address();
  assert.ok(typeof address === 'object' && address !== null);
  const base = `http://127.0.0.1:${(address as AddressInfo).port}`;

  const rejected = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: httpHeaders({ authorization: 'Bearer otro' }),
    body: initializeBody(),
  });
  assert.equal(rejected.status, 401);

  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
  });
  const client = new Client({ name: 'cuadra-http-standalone', version: '1.0.0' }, { capabilities: {} });
  await client.connect(transport);
  t.after(async () => {
    await client.close();
  });
  const listed = await client.listTools();
  assert.ok(listed.tools.length >= 34);

  assert.throws(() => startMcpHttpServer({ CUADRA_URL: env.apiBase }), /CUADRA_MCP_TOKEN/);
  assert.throws(
    () =>
      startMcpHttpServer({
        CUADRA_URL: env.apiBase,
        CUADRA_MCP_TOKEN: TOKEN,
        CUADRA_MCP_PORT: 'nueve',
      }),
    /CUADRA_MCP_PORT/,
  );
});
