// Entry point: reads PORT / DATA_DIR / NODE_ENV / CUADRA_TOKEN(_FILE), starts the server
// and shuts down cleanly on SIGINT / SIGTERM.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from './app.ts';

/** A shorter key would be guessable, so it is refused instead of accepted silently. */
const MIN_SERVER_TOKEN_LENGTH = 24;

/**
 * Server key: `CUADRA_TOKEN` (inline) or the first line of `CUADRA_TOKEN_FILE`. Too short,
 * unreadable or empty turns the key mode off with a Spanish error. The value is never logged.
 */
function serverTokenFromEnv(): string | undefined {
  const inline = process.env.CUADRA_TOKEN?.trim();
  if (inline !== undefined && inline !== '') return checkedServerToken(inline, 'CUADRA_TOKEN');
  const file = process.env.CUADRA_TOKEN_FILE?.trim();
  if (file === undefined || file === '') return undefined;
  let firstLine: string;
  try {
    firstLine = (readFileSync(file, 'utf8').split('\n')[0] ?? '').trim();
  } catch {
    console.error('No se pudo leer CUADRA_TOKEN_FILE: la llave del servidor queda desactivada');
    return undefined;
  }
  return checkedServerToken(firstLine, 'La primera línea de CUADRA_TOKEN_FILE');
}

function checkedServerToken(value: string, source: string): string | undefined {
  if (value.length >= MIN_SERVER_TOKEN_LENGTH) return value;
  console.error(
    `${source} debe tener al menos ${MIN_SERVER_TOKEN_LENGTH} caracteres: ` +
      'la llave del servidor queda desactivada',
  );
  return undefined;
}

const port = Number(process.env.PORT ?? 8787);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`PORT no válido: ${process.env.PORT}`);
  process.exit(1);
}

const dataDir = process.env.DATA_DIR ?? './data';
// Cuadra is a mobile app: the server is API-only. STATIC_DIR can still serve files if ever needed.
const staticDir = process.env.STATIC_DIR || undefined;

// Remote MCP for Claude and other agents at /mcp, only when a token is configured. Loaded on
// demand: without it the server has no dependencies at all (the MCP needs its SDK installed).
const mcpToken = process.env.CUADRA_MCP_TOKEN?.trim();
const mcpHandler = mcpToken
  ? (await import('../mcp/http.ts')).createMcpHttpHandler({
      baseUrl: `http://127.0.0.1:${port}`,
      registryFile: process.env.CUADRA_MCP_REGISTRY ?? join(dataDir, 'mcp-groups.json'),
      token: mcpToken,
    })
  : undefined;

// HOST: where to listen. Unset = every interface (handy in development: the phone reaches the
// computer on the LAN); behind a reverse proxy set HOST=127.0.0.1.
const host = process.env.HOST?.trim() || undefined;

// Server key: lets the CLI, the MCP and the terminal act as owner of every group.
const serverToken = serverTokenFromEnv();

const server = createApp({ dataDir, staticDir, mcpHandler, serverToken });

server.listen(port, host, () => {
  const mode = staticDir ? `sirviendo estáticos desde ${staticDir}` : 'solo API';
  const mcp = mcpHandler ? ', MCP en /mcp' : '';
  const key = serverToken ? ', llave del servidor activa' : '';
  console.log(
    `Cuadra escuchando en http://${host ?? 'localhost'}:${port} (${mode}${mcp}${key}, datos en ${dataDir})`,
  );
});

let closing = false;

function shutdown(signal: string): void {
  if (closing) return;
  closing = true;
  console.log(`\n${signal}: cerrando Cuadra…`);
  server.close(() => {
    process.exit(0);
  });
  // Open SSE streams would keep close() waiting forever.
  server.closeAllConnections();
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
