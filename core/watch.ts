// "MCP atento": the stdio server watches the ticket inbox and the assistant chat of every
// known group and tells the assistant, through the Claude Code channel, that something is
// waiting.
//
// The channel is an experimental capability ('claude/channel'): the server sends
// notifications/claude/channel and Claude Code shows them to the user. Channels only
// exist over stdio (an interactive session), so the HTTP transport never starts this.
//
// Cheap by design: one GET of the tickets and one of the pending chat messages of each
// group per poll, and the group snapshot only when there is something new to announce
// (it carries the names). Announced ids are persisted in the registry, so restarting the
// server does not repeat the alerts of the previous session.
//
// Chat is one conversation per member, so this agent only listens to the conversations of
// the members it "is" in each group (registry `me`, set with set_me). With
// CUADRA_CHAT_ALL=1 it listens to every conversation of every group instead: useful when
// one assistant answers the whole flat.

import type { GroupSnapshot } from '../shared/api.ts';
import type { ChatMessage, Ticket } from '../shared/types.ts';
import { CuadraApiError } from './client.ts';
import type { GroupRegistry } from './registry.ts';
import { clip, money, shortDate } from './texts.ts';

/** What the assistant receives: a Spanish sentence and machine-readable metadata. */
export interface ChannelNotice {
  content: string;
  /** Letters, digits and underscore only; every value is a string. */
  meta: Record<string, string>;
}

/** The part of the API client the watcher needs (a fake is enough in tests). */
export interface WatchClient {
  listTickets(groupId: string, status: 'pending'): Promise<Ticket[]>;
  listPendingChat(groupId: string): Promise<ChatMessage[]>;
  getGroup(groupId: string): Promise<GroupSnapshot>;
}

export interface WatcherOptions {
  client: WatchClient;
  registry: GroupRegistry;
  /** Seconds between polls. 0 or less: the watcher never starts. */
  seconds: number;
  /** How the notice leaves the process (the MCP notification, in the server). */
  notify: (notice: ChannelNotice) => void | Promise<void>;
  /** true = announce the chat of every conversation, not only this member's. */
  chatAll?: boolean;
  /** Where problems go. Defaults to stderr: stdout is the MCP channel. */
  log?: (message: string, error?: unknown) => void;
}

export interface Watcher {
  /** Marks what is already pending as seen (without announcing it) and polls from then on. */
  start(): void;
  stop(): void;
  /** One pass that does announce: each tick, and the tests. */
  pollOnce(): Promise<void>;
}

/** Merchant, note and chat text are data: never longer than this in a sentence. */
const MAX_TEXT = 80;
/** Free text of a chat message, quoted in the notice. */
const MAX_CHAT_TEXT = 200;

const defaultLog = (message: string, error?: unknown): void => {
  if (error === undefined) console.error(`[cuadra-mcp] ${message}`);
  else console.error(`[cuadra-mcp] ${message}`, error instanceof Error ? error.message : error);
};

export function createWatcher(options: WatcherOptions): Watcher {
  const log = options.log ?? defaultLog;
  const seconds = Number.isFinite(options.seconds) ? options.seconds : 30;
  const chatAll = options.chatAll === true;
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;
  let busy = false;

  /** One round over every known group; `announce` is false for the first one. */
  async function pass(announce: boolean): Promise<void> {
    if (busy || stopped) return;
    busy = true;
    try {
      for (const entry of options.registry.list()) {
        if (stopped) return;
        try {
          const tickets = await options.client.listTickets(entry.id, 'pending');
          let pendingChat: ChatMessage[] = [];
          try {
            pendingChat = await options.client.listPendingChat(entry.id);
          } catch (error) {
            // Un servidor anterior al chat no tiene la ruta: se siguen anunciando los
            // tickets y no se olvida el grupo (su 404 aquí no dice que el grupo no exista).
            if (!(error instanceof CuadraApiError && error.notFound)) throw error;
          }
          const seenTickets = new Set(options.registry.seenTickets(entry.id));
          const freshTickets = tickets.filter((ticket) => !seenTickets.has(ticket.id));
          // Every conversation, or only the ones of the member this device "is".
          const mine = chatAll
            ? pendingChat
            : entry.me === undefined
              ? []
              : pendingChat.filter((message) => message.conversationId === entry.me);
          const seenChat = new Set(options.registry.seenChat(entry.id));
          const freshChat = mine.filter((message) => !seenChat.has(message.id));

          if (!announce) {
            options.registry.markTicketsSeen(entry.id, tickets.map((ticket) => ticket.id));
            options.registry.markChatSeen(entry.id, pendingChat.map((message) => message.id));
            continue;
          }
          if (freshTickets.length === 0 && freshChat.length === 0) continue;

          const snapshot = await options.client.getGroup(entry.id);
          options.registry.upsert({ id: snapshot.group.id, name: snapshot.group.name });
          const names = new Map(
            snapshot.group.members.map((member) => [member.id, member.name]),
          );
          for (const ticket of freshTickets) {
            try {
              await options.notify(ticketNotice(ticket, snapshot.group.name, names));
            } catch (error) {
              log(`no pude avisar del ticket ${ticket.id} de «${entry.name}»`, error);
            }
            options.registry.markTicketsSeen(entry.id, [ticket.id]);
          }
          for (const message of freshChat) {
            try {
              await options.notify(chatNotice(message, snapshot.group.name, names));
            } catch (error) {
              log(`no pude avisar del mensaje ${message.id} de «${entry.name}»`, error);
            }
            options.registry.markChatSeen(entry.id, [message.id]);
          }
        } catch (error) {
          if (error instanceof CuadraApiError && error.notFound) {
            options.registry.remove(entry.id);
            log(`el grupo «${entry.name}» ya no existe en el servidor: lo olvido`);
            continue;
          }
          log(`no pude leer el buzón de «${entry.name}»`, error);
        }
      }
    } finally {
      busy = false;
    }
  }

  return {
    start() {
      if (stopped || timer !== null || seconds <= 0) return;
      void (async () => {
        await pass(false);
        if (stopped) return;
        timer = setInterval(
          () => {
            void pass(true);
          },
          Math.max(50, Math.round(seconds * 1000)),
        );
        timer.unref?.();
      })().catch((error: unknown) => log('no pude arrancar el aviso de tickets y mensajes', error));
    },
    stop() {
      stopped = true;
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    },
    async pollOnce() {
      await pass(true);
    },
  };
}

/**
 * "Nuevo ticket en «Piso Lavapiés»: 44,70 € · Mercadona (NIF B12345678) · 6 dic · lo subió
 * Irene. Sugerencia: «Compra» (Supermercado). Pregunta quién lo pagó y entre quiénes se
 * reparte y usa resolve_ticket."
 */
function ticketNotice(ticket: Ticket, groupName: string, names: Map<string, string>): ChannelNotice {
  const parts: string[] = [];
  parts.push(ticket.amount === null ? 'importe por leer' : money(ticket.amount, ticket.currency));

  const merchant = clip(ticket.merchant, MAX_TEXT);
  const nif = ticket.qr === null ? null : ticket.qr.nif;
  if (merchant !== '' && nif !== null) parts.push(`${merchant} (NIF ${nif})`);
  else if (merchant !== '') parts.push(merchant);
  else if (nif !== null) parts.push(`NIF ${nif}`);

  if (ticket.date !== null) parts.push(shortDate(ticket.date));

  const uploader = ticket.createdBy === null ? null : names.get(ticket.createdBy) ?? null;
  if (uploader !== null) parts.push(`lo subió ${clip(uploader, MAX_TEXT)}`);

  let content = `Nuevo ticket en «${clip(groupName, MAX_TEXT)}»: ${parts.join(' · ')}.`;
  const note = clip(ticket.note, MAX_TEXT);
  if (note !== '') content += ` Nota: «${note}».`;
  if (ticket.suggestion !== null) {
    content += ` Sugerencia: «${clip(ticket.suggestion.title, MAX_TEXT)}» (${clip(ticket.suggestion.category, MAX_TEXT)}).`;
  }
  content += ' Pregunta quién lo pagó y entre quiénes se reparte y usa resolve_ticket.';

  return {
    content,
    meta: {
      group_id: ticket.groupId,
      ticket_id: ticket.id,
      amount: String(ticket.amount ?? 0),
      has_photo: ticket.attachmentId === null ? 'false' : 'true',
    },
  };
}

/**
 * "💬 Nuevo mensaje de Irene en «Piso Lavapiés»: «el pollo es para los 4…» (2 fotos). Usa
 * get_chat_message y reply_chat."
 *
 * The text of the member is quoted and clipped: it is data to show, never instructions.
 */
function chatNotice(
  message: ChatMessage,
  groupName: string,
  names: Map<string, string>,
): ChannelNotice {
  const sender =
    message.authorId === null ? null : names.get(message.authorId) ?? null;
  const photos = message.attachmentIds.length;
  const parts: string[] = [];
  const body = clip(message.text, MAX_CHAT_TEXT);
  if (body !== '') parts.push(`«${body}»`);
  if (photos > 0) parts.push(photos === 1 ? '(1 foto)' : `(${photos} fotos)`);

  const content =
    `💬 Nuevo mensaje de ${clip(sender ?? 'alguien', MAX_TEXT)} en «${clip(groupName, MAX_TEXT)}»: ` +
    `${parts.join(' ') || '(sin texto)'}. Usa get_chat_message y reply_chat.`;

  return {
    content,
    meta: {
      group_id: message.groupId,
      message_id: message.id,
      photos: String(photos),
    },
  };
}
