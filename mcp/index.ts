// Entry point: MCP over stdio.
//   CUADRA_URL=http://localhost:8787 node mcp/index.ts
// stdout is the MCP channel, so every log goes to stderr.
//
// This is also the transport that turns the "MCP atento" on: the ticket inbox and the
// assistant chat of every known group are watched, and every new ticket and every message
// waiting for an answer is announced to Claude Code through the experimental channel
// capability. CUADRA_WATCH_SECONDS sets the interval (default 30, 0 disables the watcher).
// CUADRA_CHAT_ALL=1 listens to every chat conversation, not only the ones of the member
// this device is in each group (registry `me`, set with set_me).

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { defaultRegistryFile } from '../core/registry.ts';
import { createCuadraMcpServer } from './server.ts';

const baseUrl = process.env.CUADRA_URL ?? 'http://localhost:8787';
const registryFile = process.env.CUADRA_MCP_REGISTRY ?? defaultRegistryFile();
/** CUADRA_TOKEN: owner of every group, sent only as `Authorization: Bearer`. */
const serverKey = (process.env.CUADRA_TOKEN ?? '').trim();

/** CUADRA_CHAT_ALL: announce the chat of every conversation, not only this member's. */
function chatAllFromEnv(raw: string | undefined): boolean {
  const text = (raw ?? '').trim().toLowerCase();
  return text === '1' || text === 'true' || text === 'si' || text === 'sí' || text === 'yes';
}

/** Seconds between polls of the ticket inbox and the chat: 30 by default, 0 disables it. */
function watchSecondsFromEnv(raw: string | undefined): number {
  const text = (raw ?? '').trim();
  if (text === '') return 30;
  const seconds = Number(text.replace(',', '.'));
  if (!Number.isFinite(seconds) || seconds < 0) {
    console.error(`[cuadra-mcp] CUADRA_WATCH_SECONDS no válido («${text}»): uso 30 s`);
    return 30;
  }
  return seconds;
}

async function main(): Promise<void> {
  const watchSeconds = watchSecondsFromEnv(process.env.CUADRA_WATCH_SECONDS);
  const chatAll = chatAllFromEnv(process.env.CUADRA_CHAT_ALL);
  const server = createCuadraMcpServer({
    baseUrl,
    registryFile,
    ...(serverKey === '' ? {} : { serverKey }),
    channel: true,
    watchSeconds,
    chatAll,
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[cuadra-mcp] escuchando en stdio · API: ${baseUrl} · grupos: ${registryFile}`);
  if (serverKey !== '') {
    console.error('[cuadra-mcp] CUADRA_TOKEN definido: acceso de administrador a todos los grupos');
  }
  console.error(
    watchSeconds > 0
      ? `[cuadra-mcp] avisos de tickets y mensajes del chat cada ${watchSeconds} s ` +
        `(canal de Claude Code${chatAll ? ', todas las conversaciones' : ', solo la tuya por grupo'})`
      : '[cuadra-mcp] avisos de tickets y chat desactivados (CUADRA_WATCH_SECONDS=0)',
  );
}

main().catch((error: unknown) => {
  console.error('[cuadra-mcp] no se pudo arrancar:', error);
  process.exit(1);
});
