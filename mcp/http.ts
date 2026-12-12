// MCP over Streamable HTTP, so a remote agent (Claude with a custom connector, a VPS,
// a phone) can use Cuadra without a local checkout.
//
//   import { createMcpHttpHandler } from './mcp/http.ts';
//   const handler = createMcpHttpHandler({ baseUrl, registryFile, token });
//   // server/app.ts (or any node:http server):
//   if (url.pathname === '/mcp') return handler(req, res);
//
// The handler is stateless: every POST creates its own McpServer + transport (no session
// id), answers a single JSON-RPC exchange and closes. `Authorization: Bearer <token>` is
// required; the token is compared in constant time and never logged.
//
// Standalone, next to the API:
//   CUADRA_URL=http://localhost:8787 CUADRA_MCP_TOKEN=secreto node mcp/http.ts
// Optional: CUADRA_MCP_PORT (default 8788), CUADRA_MCP_REGISTRY (default ~/.config/...).

import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { defaultRegistryFile } from '../core/registry.ts';
import { createCuadraMcpServer } from './server.ts';

export interface McpHttpOptions {
  /** Base URL of the Cuadra API, e.g. http://localhost:8787 */
  baseUrl: string;
  /** JSON file that remembers known groups (and who "yo" is in each). */
  registryFile: string;
  /** Shared secret the client must send as `Authorization: Bearer <token>`. */
  token: string;
  /** CUADRA_TOKEN: owner of every group (shared/api.ts "SERVER KEY"), or undefined. */
  serverKey?: string;
}

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
};

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/** True when the Authorization header carries exactly `expected` as a bearer token. */
function authorized(header: string | undefined, expected: Buffer): boolean {
  if (typeof header !== 'string') return false;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (match === null) return false;
  const given = sha256(match[1].trim());
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { ...JSON_HEADERS, ...headers });
  res.end(JSON.stringify(body));
}

/**
 * Node HTTP handler for the MCP endpoint. Mount it at /mcp (or anywhere) and call it
 * with (req, res): it never throws, it answers 401 / 405 / 500 itself.
 */
export function createMcpHttpHandler(
  options: McpHttpOptions,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  if (typeof options.token !== 'string' || options.token.trim() === '') {
    throw new Error('createMcpHttpHandler: hace falta un token no vacío');
  }
  const expected = sha256(options.token);

  return async (req, res) => {
    const header = req.headers.authorization;
    if (!authorized(Array.isArray(header) ? header[0] : header, expected)) {
      sendJson(
        res,
        401,
        { error: 'No autorizado: manda «Authorization: Bearer <token>».' },
        { 'www-authenticate': 'Bearer' },
      );
      return;
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, { allow: 'POST, OPTIONS' });
      res.end();
      return;
    }
    if (req.method !== 'POST') {
      // Stateless: no SSE stream to resume (GET) and no session to delete (DELETE).
      sendJson(
        res,
        405,
        { error: 'Este servidor MCP es sin estado: habla por POST con JSON-RPC.' },
        { allow: 'POST, OPTIONS' },
      );
      return;
    }

    const server = createCuadraMcpServer({
      baseUrl: options.baseUrl,
      registryFile: options.registryFile,
      ...(options.serverKey === undefined ? {} : { serverKey: options.serverKey }),
      localFiles: false,
      // Channels (the "MCP atento") only exist over stdio, inside an interactive session.
      channel: false,
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (error) {
      console.error('[cuadra-mcp-http] error atendiendo la petición:', error);
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Fallo interno del servidor MCP de Cuadra.' });
      } else {
        res.end();
      }
    } finally {
      // One server per request: nothing to keep alive afterwards.
      try {
        await transport.close();
        await server.close();
      } catch (error) {
        console.error('[cuadra-mcp-http] error cerrando la petición:', error);
      }
    }
  };
}

/** Standalone entry: `node mcp/http.ts` with CUADRA_URL and CUADRA_MCP_TOKEN. */
export function startMcpHttpServer(env: NodeJS.ProcessEnv = process.env): ReturnType<typeof createServer> {
  const baseUrl = env.CUADRA_URL ?? 'http://localhost:8787';
  const token = env.CUADRA_MCP_TOKEN ?? '';
  if (token.trim() === '') {
    throw new Error('Falta CUADRA_MCP_TOKEN: es obligatorio para servir MCP por HTTP.');
  }
  const rawPort = env.CUADRA_MCP_PORT ?? '8788';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`CUADRA_MCP_PORT no válido: ${rawPort}`);
  }
  const registryFile = env.CUADRA_MCP_REGISTRY ?? defaultRegistryFile();
  const serverKey = (env.CUADRA_TOKEN ?? '').trim();
  const handler = createMcpHttpHandler({
    baseUrl,
    registryFile,
    token,
    ...(serverKey === '' ? {} : { serverKey }),
  });

  const server = createServer((req, res) => {
    void handler(req, res);
  });
  server.listen(port, () => {
    const address = server.address();
    const where = typeof address === 'object' && address !== null ? address.port : port;
    console.error(
      `[cuadra-mcp-http] MCP en http://localhost:${where}/mcp · API: ${baseUrl} · grupos: ${registryFile}`,
    );
  });
  return server;
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return import.meta.url === pathToFileURL(entry).href;
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  try {
    const server = startMcpHttpServer();
    const shutdown = (signal: string): void => {
      console.error(`[cuadra-mcp-http] ${signal}: cerrando…`);
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 2000).unref();
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  } catch (error) {
    console.error('[cuadra-mcp-http] no se pudo arrancar:', error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
