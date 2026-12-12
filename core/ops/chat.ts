// The assistant chat of the app ("Asistente"): what a member asked, with the photos they
// sent, and the answer an assistant leaves for them to confirm.
//
// Every conversation belongs to one member (conversationId = member id) and lives in a
// group. A user message stays pending until an assistant replies with text and, when it is
// an expense, one or more drafts; the member then confirms the draft in the app, which
// creates the transaction. Nothing here writes a transaction: the chat only proposes.

import { join } from 'node:path';
import type { ChatMessage, ExpenseDraft, Group } from '../../shared/types.ts';
import type { Cuadra, OpResult } from '../cuadra.ts';
import { MAX_TICKET_IMAGE_BYTES, TICKET_IMAGE_TYPES } from '../cuadra.ts';
import { CuadraApiError } from '../client.ts';
import type { DraftInput } from '../draft.ts';
import { buildDrafts, draftSources } from '../draft.ts';
import { ToolError } from '../errors.ts';
import { resolveMember } from '../resolve.ts';
import { clip, joinNames, memberNames, money, nameOf, shortDate } from '../texts.ts';

/** Free text of a chat message is data: never longer than this in the text of a result. */
const MAX_TEXT = 200;
/** Messages of the conversation shown before the one being read. */
const CONTEXT_MESSAGES = 10;
/** Photos a single answer may carry back to the model. */
const MAX_IMAGES = 5;

/** What a chat message shows in the results of the MCP and the CLI. */
export interface ChatPayload {
  id: string;
  groupId: string;
  groupName: string | null;
  conversationId: string;
  conversationName: string | null;
  role: 'user' | 'assistant';
  authorId: string | null;
  authorName: string | null;
  text: string;
  status: string;
  attachmentIds: string[];
  photos: { id: string; url: string }[];
  drafts: number;
  replyTo: string | null;
  createdAt: string;
}

// ------------------------------------------------------------ chat_pending

export async function chatPending(
  c: Cuadra,
  input: { group?: string } = {},
): Promise<OpResult> {
  const asked = (input.group ?? '').trim();
  const targets: { id: string; name: string }[] = [];
  if (asked === '') {
    if (c.client.usesServerKey) {
      for (const summary of await c.serverGroups()) targets.push({ id: summary.id, name: summary.name });
    } else {
      for (const entry of c.registry.list()) targets.push({ id: entry.id, name: entry.name });
    }
  } else {
    targets.push({ id: await c.resolveGroup(asked), name: '' });
  }
  if (targets.length === 0) {
    return {
      text:
        'Todavía no conozco ningún grupo, así que no hay conversaciones que mirar: ' +
        'añade uno con su enlace o créalo antes.',
      data: { count: 0, messages: [] },
    };
  }

  const rows: { group: Group; message: ChatMessage }[] = [];
  for (const target of targets) {
    let messages: ChatMessage[];
    try {
      messages = await c.client.listPendingChat(target.id);
    } catch (error) {
      if (error instanceof CuadraApiError && error.notFound) {
        c.registry.remove(target.id);
        continue;
      }
      throw error;
    }
    if (messages.length === 0) continue;
    const snapshot = await c.fetchGroup(target.id);
    for (const message of messages) rows.push({ group: snapshot.group, message });
  }
  rows.sort((a, b) => b.message.createdAt.localeCompare(a.message.createdAt));

  if (rows.length === 0) {
    const where = asked === '' ? 'en tus grupos' : `en «${(await c.fetchGroup(asked)).group.name}»`;
    return {
      text: `No hay mensajes pendientes de contestar ${where}.`,
      data: { count: 0, messages: [] },
    };
  }

  return {
    text: [
      `Mensajes esperando respuesta (${rows.length}):`,
      ...rows.map((row) => chatLine(row.group, row.message)),
      '',
      'Usa get_chat_message para leer uno (y sus fotos) y reply_chat para contestarlo.',
    ].join('\n'),
    data: {
      count: rows.length,
      messages: rows.map((row) => chatPayload(c, row.group, row.message)),
    },
  };
}

// ----------------------------------------------------------- chat_message

export interface ChatMessageInput {
  group: string;
  message_id: string;
}

export async function chatMessage(c: Cuadra, input: ChatMessageInput): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const { message, conversation } = await findChatMessage(c, group, input.message_id);
  const names = memberNames(group);
  const sender = message.authorId === null ? null : nameOf(names, message.authorId);

  const lines = [
    `Mensaje de ${sender ?? 'alguien'} en «${group.name}» · ${chatStatusLabel(message.status)} · ` +
      shortDate(message.createdAt.slice(0, 10)),
    message.text.trim() === '' ? 'Sin texto: solo las fotos.' : `«${clip(message.text, 600)}»`,
  ];

  const images: { mimeType: string; data: string }[] = [];
  if (message.attachmentIds.length === 0) {
    lines.push('No trae fotos.');
  } else {
    lines.push(fotoCountLine(message.attachmentIds.length));
    for (const attachmentId of message.attachmentIds) {
      if (images.length >= MAX_IMAGES) {
        lines.push(`(solo adjunto las ${MAX_IMAGES} primeras fotos)`);
        break;
      }
      const url = c.client.attachmentUrl(group.id, attachmentId);
      try {
        const info = await c.client.attachmentInfo(group.id, attachmentId);
        if (!TICKET_IMAGE_TYPES.includes(info.contentType)) {
          lines.push(`· ${attachmentLabel(info.contentType)}: ${url}`);
        } else if (info.size > MAX_TICKET_IMAGE_BYTES) {
          const megabytes = (info.size / (1024 * 1024)).toFixed(1);
          lines.push(`· foto de ${megabytes} MB (más de 5 MB, el máximo que puedo adjuntar): ${url}`);
        } else {
          const bytes = await c.client.attachmentBytes(group.id, attachmentId);
          images.push({
            mimeType: info.contentType,
            data: Buffer.from(bytes).toString('base64'),
          });
        }
      } catch (error) {
        lines.push(`· no pude descargar la foto (${describe(error)}): ${url}`);
      }
    }
    if (images.length > 0) {
      lines.push('Las fotos van adjuntas como imágenes: léelas para sacar la tienda, los artículos y el total.');
    }
  }

  if (conversation.length > 0) {
    lines.push('', `La conversación venía así (${conversation.length} ${conversation.length === 1 ? 'mensaje' : 'mensajes'}):`);
    for (const previous of conversation) {
      lines.push(contextLine(names, previous));
    }
  }

  return {
    text: lines.join('\n'),
    data: {
      message: chatPayload(c, group, message),
      conversation: conversation.map((previous) => chatPayload(c, group, previous)),
      imageIncluded: images.length > 0,
    },
    images,
  };
}

// ------------------------------------------------------------- reply_chat

export interface ReplyChatInput {
  group: string;
  message_id: string;
  text: string;
  drafts?: DraftInput[];
  /** true = the assistant could not process the message (marks it as error). */
  error?: boolean;
}

export async function replyChat(c: Cuadra, input: ReplyChatInput): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const { message } = await findChatMessage(c, group, input.message_id);
  if (message.role !== 'user') {
    throw new ToolError(
      'Ese mensaje ya es una respuesta del asistente: contesta al mensaje de la persona.',
    );
  }
  if (message.status !== 'pending') {
    throw new ToolError(
      `Ese mensaje ya está ${chatStatusLabel(message.status)}: no hace falta contestarlo otra vez.`,
    );
  }
  const text = input.text.trim();
  if (text === '') {
    throw new ToolError(
      'La respuesta necesita algo de texto: resume en una o dos frases lo que propones ' +
        '(o usa mark_chat_error si no has podido con el mensaje).',
    );
  }
  // The photos the member sent travel with the drafts: they are the receipts of the expense.
  const drafts = buildDrafts(group, input.drafts, { attachmentIds: message.attachmentIds });
  const error = input.error === true;

  const reply = await c.client.replyChatMessage(group.id, message.id, {
    text,
    ...(drafts.length === 0 ? {} : { drafts }),
    ...(error ? { error: true } : {}),
  });

  const names = memberNames(group);
  const owner = nameOf(names, message.conversationId);
  const lines = error
    ? [`Mensaje marcado con error en «${group.name}»: ${owner} verá que no he podido con él.`]
    : [`Respuesta enviada a ${owner} en «${group.name}»: «${clip(text, MAX_TEXT)}»`];
  if (drafts.length > 0) {
    lines.push('', `${drafts.length === 1 ? 'Borrador' : `Borradores (${drafts.length})`}:`);
    for (const draft of drafts) lines.push(draftLine(draft, names));
    lines.push(
      '',
      'No he apuntado ningún gasto: la persona lo confirma en la app (o lo corrige antes).',
    );
  } else if (!error) {
    lines.push('Sin borradores: la respuesta es solo texto.');
  }

  return {
    text: lines.join('\n'),
    data: {
      reply: chatPayload(c, group, reply),
      drafts,
      answered: !error,
      authorName: owner,
    },
  };
}

// --------------------------------------------------------- mark_chat_error

export interface ChatErrorInput {
  group: string;
  message_id: string;
  text?: string;
}

/** Default sentence when an assistant cannot do anything with the message. */
export const CHAT_ERROR_TEXT = 'No he podido con este mensaje. ¿Me lo cuentas de otra forma?';

export async function markChatError(c: Cuadra, input: ChatErrorInput): Promise<OpResult> {
  const motivo = (input.text ?? '').trim();
  return replyChat(c, {
    group: input.group,
    message_id: input.message_id,
    text: motivo === '' ? CHAT_ERROR_TEXT : motivo,
    error: true,
  });
}

// ------------------------------------------------------- chat photos to disk

export interface ChatPhotosInput {
  group: string;
  message_id: string;
  /** Directory where the photos go (created when it does not exist). */
  dir: string;
}

/** Downloads the photos of a chat message, so an agent (or a person) can open the files. */
export async function saveChatPhotos(c: Cuadra, input: ChatPhotosInput): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const { message } = await findChatMessage(c, group, input.message_id);
  if (message.attachmentIds.length === 0) {
    throw new ToolError(`El mensaje ${message.id} de «${group.name}» no tiene fotos.`);
  }
  const dir = input.dir.trim() === '' ? '.' : input.dir.trim();
  const paths: { attachmentId: string; path: string; contentType: string; bytes: number }[] = [];
  for (const attachmentId of message.attachmentIds) {
    const info = await c.client.attachmentInfo(group.id, attachmentId);
    const bytes = await c.client.attachmentBytes(group.id, attachmentId);
    const target = join(dir, `${attachmentId}.${extensionOf(info.contentType)}`);
    c.writeFile(target, bytes);
    paths.push({ attachmentId, path: target, contentType: info.contentType, bytes: bytes.length });
  }
  return {
    text: [
      message.attachmentIds.length === 1
        ? `Foto del mensaje ${message.id} guardada en ${dir}:`
        : `${message.attachmentIds.length} fotos del mensaje ${message.id} guardadas en ${dir}:`,
      ...paths.map((entry) => `· ${entry.path} (${entry.contentType}, ${entry.bytes} bytes)`),
    ].join('\n'),
    data: { messageId: message.id, dir, paths },
  };
}

/** "jpg", "png", "webp", "pdf": the extension of the file, from its content type. */
export function extensionOf(contentType: string): string {
  if (contentType === 'image/jpeg') return 'jpg';
  if (contentType === 'image/png') return 'png';
  if (contentType === 'image/webp') return 'webp';
  if (contentType === 'image/heic') return 'heic';
  if (contentType === 'application/pdf') return 'pdf';
  return 'bin';
}

// ------------------------------------------------------------ chat_history

export interface ChatHistoryInput {
  group: string;
  /** Member whose conversation it is (name or id). */
  conversation: string;
  limit?: number;
}

export async function chatHistory(c: Cuadra, input: ChatHistoryInput): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const owner = resolveMember(group, input.conversation).id;
  const limit = input.limit === undefined ? 50 : Math.max(1, Math.min(200, Math.trunc(input.limit)));
  const messages = await c.client.listChat(group.id, { conversation: owner, limit });
  const names = memberNames(group);
  if (messages.length === 0) {
    return {
      text: `La conversación de ${nameOf(names, owner)} en «${group.name}» está vacía.`,
      data: { conversationId: owner, conversationName: nameOf(names, owner), messages: [] },
    };
  }
  return {
    text: [
      `Conversación de ${nameOf(names, owner)} en «${group.name}» (${messages.length}):`,
      ...messages.map((message) => chatLine(group, message)),
    ].join('\n'),
    data: {
      conversationId: owner,
      conversationName: nameOf(names, owner),
      messages: messages.map((message) => chatPayload(c, group, message)),
    },
  };
}

// ------------------------------------------------------------------ helpers

/**
 * The message of a group by id or unique prefix, in any state, with the last messages of
 * its conversation (the context the assistant needs to understand it).
 */
export async function findChatMessage(
  c: Cuadra,
  group: Group,
  reference: string,
): Promise<{ message: ChatMessage; conversation: ChatMessage[] }> {
  const text = reference.trim();
  if (text === '') throw new ToolError('Dime el id del mensaje.');
  const messages = await c.client.listChat(group.id, { limit: 200 });
  const found = pickMessage(messages, text);
  if (found === null) {
    const pending = await c.client.listPendingChat(group.id);
    const fromPending = pickMessage(pending, text);
    if (fromPending === null) {
      const available = pending.slice(0, 10).map((message) => chatLine(group, message));
      throw new ToolError(
        [
          `No encuentro el mensaje «${text}» en «${group.name}».`,
          available.length > 0 ? 'Los pendientes son:' : 'No hay mensajes pendientes.',
          ...available,
        ].join('\n'),
      );
    }
    return { message: fromPending, conversation: [] };
  }
  const previous = messages
    .filter(
      (candidate) =>
        candidate.conversationId === found.conversationId &&
        candidate.createdAt <= found.createdAt &&
        candidate.id !== found.id,
    )
    .slice(-CONTEXT_MESSAGES);
  return { message: found, conversation: previous };
}

function pickMessage(messages: readonly ChatMessage[], reference: string): ChatMessage | null {
  const byId = messages.find((message) => message.id === reference);
  if (byId) return byId;
  const prefixed = messages.filter((message) => message.id.startsWith(reference));
  if (prefixed.length === 1) return prefixed[0] as ChatMessage;
  if (prefixed.length > 1) {
    throw new ToolError(`«${reference}» encaja con ${prefixed.length} mensajes: usa el id completo.`);
  }
  return null;
}

/** "«Piso Lavapiés» · Irene · «el pollo es para los 4…» · 2 fotos · id AbC". */
export function chatLine(group: Group | null, message: ChatMessage): string {
  const names = group === null ? new Map<string, string>() : memberNames(group);
  const parts: string[] = [];
  if (group !== null) parts.push(`«${group.name}»`);
  parts.push(message.role === 'assistant' ? 'el asistente' : nameOf(names, message.authorId ?? ''));
  parts.push(
    message.text.trim() === '' ? '(sin texto)' : `«${clip(message.text, MAX_TEXT)}»`,
  );
  if (message.attachmentIds.length > 0) {
    parts.push(
      message.attachmentIds.length === 1 ? '1 foto' : `${message.attachmentIds.length} fotos`,
    );
  }
  if (message.drafts.length > 0) {
    parts.push(message.drafts.length === 1 ? '1 borrador' : `${message.drafts.length} borradores`);
  }
  parts.push(chatStatusLabel(message.status));
  parts.push(`id ${message.id}`);
  return `· ${parts.join(' · ')}`;
}

export function chatPayload(
  c: Cuadra,
  group: Group | null,
  message: ChatMessage,
): ChatPayload {
  const names = group === null ? new Map<string, string>() : memberNames(group);
  const groupId = group === null ? message.groupId : group.id;
  return {
    id: message.id,
    groupId,
    groupName: group === null ? null : group.name,
    conversationId: message.conversationId,
    conversationName: nameOf(names, message.conversationId),
    role: message.role,
    authorId: message.authorId,
    authorName: message.authorId === null ? null : nameOf(names, message.authorId),
    text: message.text,
    status: message.status,
    attachmentIds: message.attachmentIds,
    photos: message.attachmentIds.map((attachmentId) => ({
      id: attachmentId,
      url: c.client.attachmentUrl(groupId, attachmentId),
    })),
    drafts: message.drafts.length,
    replyTo: message.replyTo,
    createdAt: message.createdAt,
  };
}

/** "pendiente", "contestado", "con error". */
export function chatStatusLabel(status: string): string {
  if (status === 'answered') return 'contestado';
  if (status === 'error') return 'con error';
  return 'pendiente';
}

/** "Compra · 44,70 € · pagó Irene · para Irene, Dani · 3 líneas · leído del ticket". */
function draftLine(draft: ExpenseDraft, names: Map<string, string>): string {
  const parts: string[] = [draft.title];
  if (draft.amount !== null) parts.push(money(draft.amount, draft.currency));
  if (draft.payerId !== null) parts.push(`pagó ${nameOf(names, draft.payerId)}`);
  if (draft.memberIds.length > 0) {
    parts.push(`para ${joinNames(draft.memberIds.map((id) => nameOf(names, id)))}`);
  }
  if (draft.items.length > 0) {
    parts.push(draft.items.length === 1 ? '1 línea' : `${draft.items.length} líneas`);
  }
  if (draft.date !== null) parts.push(shortDate(draft.date));
  const sources = draftSources(draft);
  if (sources.length > 0) parts.push(sources.join(', '));
  return `· ${parts.join(' · ')}`;
}

function contextLine(names: Map<string, string>, message: ChatMessage): string {
  const who = message.role === 'assistant' ? 'Asistente' : nameOf(names, message.authorId ?? '');
  const body = message.text.trim() === '' ? '(sin texto)' : clip(message.text, MAX_TEXT);
  const photos = message.attachmentIds.length === 0 ? '' : ` [${message.attachmentIds.length} foto(s)]`;
  const drafts = message.drafts.length === 0 ? '' : ` [${message.drafts.length} borrador(es)]`;
  return `· ${who}: «${body}»${photos}${drafts}`;
}

function fotoCountLine(count: number): string {
  if (count === 1) return 'Trae 1 foto.';
  return `Trae ${count} fotos.`;
}

function attachmentLabel(contentType: string): string {
  return contentType === 'application/pdf' ? 'un PDF, que no puedo leer como imagen' : `un archivo ${contentType}`;
}

function describe(error: unknown): string {
  if (error instanceof CuadraApiError) {
    return `el servidor respondió ${error.status || 'sin conexión'}: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}
