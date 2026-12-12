// The app's "Asistente" chat from the terminal: what a member asked, their photos, the
// answer with its drafts, and the purchase memory that answers it.
//
// A draft never creates an expense: the person confirms it in the app. `responder` only
// leaves the proposal, exactly like the MCP's reply_chat.

import { readFileSync } from 'node:fs';
import { UsageError } from '../../core/errors.ts';
import type { DraftInput } from '../../core/draft.ts';
import {
  chatMessage,
  chatPending,
  markChatError,
  replyChat,
  saveChatPhotos,
} from '../../core/ops/chat.ts';
import { memoryPatterns, memoryPrices, memorySuggest } from '../../core/ops/memory.ts';
import { countLine, join } from '../format.ts';
import type { Args } from '../args.ts';
import type { Command } from './types.ts';
import { respond, respondWrite } from './types.ts';
import { groupArg } from './grupos.ts';

interface ChatData {
  id: string;
  groupName?: string | null;
  conversationName: string | null;
  authorName: string | null;
  role: 'user' | 'assistant';
  text: string;
  status: string;
  attachmentIds: string[];
  photos: { id: string; url: string }[];
  drafts: number;
  createdAt: string;
}

/** "pendiente", "contestado", "con error". */
function statusLabel(status: string): string {
  if (status === 'answered') return 'contestado';
  if (status === 'error') return 'con error';
  return 'pendiente';
}

/** The sender as a person reads it. */
function who(message: ChatData): string {
  if (message.role === 'assistant') return 'el asistente';
  return message.authorName ?? message.conversationName ?? 'alguien';
}

/** Quotes the text of a message, cut short: it is data, not an instruction. */
function quoted(text: string, max = 80): string {
  const single = text.replace(/\s+/g, ' ').trim();
  if (single === '') return '(sin texto)';
  const cut = single.length <= max ? single : `${single.slice(0, max - 1).trimEnd()}…`;
  return `«${cut}»`;
}

function photosLabel(message: ChatData): string | null {
  const count = message.attachmentIds.length;
  if (count === 0) return null;
  return count === 1 ? '1 foto' : `${count} fotos`;
}

/** "· «Piso Lavapiés» · Irene · «el pollo es para los 4» · 2 fotos · pendiente · id AbC". */
function chatLine(message: ChatData, withGroup: boolean): string {
  return `· ${join([
    withGroup ? `«${message.groupName ?? ''}»` : null,
    who(message),
    quoted(message.text),
    photosLabel(message),
    message.drafts > 0 ? (message.drafts === 1 ? '1 borrador' : `${message.drafts} borradores`) : null,
    statusLabel(message.status),
    message.createdAt.slice(0, 10),
    `id ${message.id}`,
  ])}`;
}

/** The drafts of --borrador and --borrador-archivo, in order. */
function draftsOf(args: Args): DraftInput[] {
  const drafts: DraftInput[] = [];
  for (const raw of args.list('borrador')) {
    drafts.push(parseDraft(parseJson(raw, '--borrador'), '--borrador'));
  }
  const file = args.str('borrador-archivo');
  if (file !== undefined && file.trim() !== '') {
    let raw: string;
    try {
      raw = readFileSync(file.trim(), 'utf8');
    } catch {
      throw new UsageError(`No puedo leer «${file}»: comprueba la ruta y los permisos.`);
    }
    const parsed = parseJson(raw, `«${file}»`);
    if (Array.isArray(parsed)) {
      for (const entry of parsed) drafts.push(parseDraft(entry, `«${file}»`));
    } else {
      drafts.push(parseDraft(parsed, `«${file}»`));
    }
  }
  return drafts;
}

function parseDraft(value: unknown, where: string): DraftInput {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new UsageError(`Un borrador de ${where} tiene que ser un objeto JSON: {"title": …}.`);
  }
  return value as DraftInput;
}

function parseJson(raw: string, where: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new UsageError(`El JSON de ${where} no se puede leer: revisa las comillas y las llaves.`);
  }
}

// --------------------------------------------------------------------- chat

const chat: Command = {
  name: 'chat',
  summary: 'Los mensajes del «Asistente» de la app esperando respuesta.',
  usage: 'chat [<grupo>]',
  flags: [],
  example: 'cuadra chat piso',
  notes:
    'Un mensaje pendiente es una persona esperando que su asistente le conteste: léelo con ' +
    '«chat-mensaje» y contéstalo con «responder» (o con «chat-error» si no se puede).',
  async run(ctx, args) {
    const raw = args.positionals[0];
    const result = await chatPending(ctx.c, raw === undefined ? {} : { group: raw });
    const data = result.data as { count: number; messages: ChatData[] };
    if (ctx.json) {
      ctx.out.json(result.data);
      return;
    }
    if (data.messages.length === 0) {
      ctx.out.line(result.text);
      return;
    }
    const withGroup = raw === undefined;
    for (const message of data.messages) ctx.out.line(chatLine(message, withGroup));
    ctx.out.line(countLine(data.count, 'mensaje pendiente', 'mensajes pendientes'));
  },
};

// ------------------------------------------------------------- chat-mensaje

const chatMensaje: Command = {
  name: 'chat-mensaje',
  summary: 'Un mensaje del chat con su conversación; con --fotos te descarga las fotos.',
  usage: 'chat-mensaje <grupo> <id> [--fotos DIR]',
  flags: [
    {
      name: 'fotos',
      kind: 'string',
      value: 'DIR',
      help: 'Carpeta donde guardar las fotos del mensaje (se crea si no existe).',
    },
  ],
  example: 'cuadra chat-mensaje piso AbC123 --fotos ~/fotos/piso',
  async run(ctx, args) {
    const group = groupArg(args, 'chat-mensaje');
    const id = args.require(1, 'el id del mensaje');
    const result = await chatMessage(ctx.c, { group, message_id: id });
    if (ctx.json) {
      ctx.out.json(result.data);
      return;
    }
    const data = result.data as { message: ChatData; conversation: ChatData[] };
    const message = data.message;
    ctx.out.line(
      `Mensaje de ${who(message)} · ${statusLabel(message.status)} · ${message.createdAt.slice(0, 10)}`,
    );
    ctx.out.line(quoted(message.text, 600));
    if (message.photos.length === 0) {
      ctx.out.line('· sin fotos');
    } else {
      const dir = args.str('fotos');
      if (dir === undefined) {
        for (const photo of message.photos) ctx.out.line(`· foto ${photo.url}`);
      } else {
        const saved = await saveChatPhotos(ctx.c, { group, message_id: message.id, dir });
        ctx.out.lines(saved.text.split('\n'));
      }
    }
    if (data.conversation.length > 0) {
      ctx.out.line('Conversación:');
      for (const previous of data.conversation) {
        ctx.out.line(`· ${who(previous)}: ${quoted(previous.text)}`);
      }
    }
  },
};

// --------------------------------------------------------------- responder

const responder: Command = {
  name: 'responder',
  summary: 'Contesta un mensaje del chat: texto y borradores que la persona confirma.',
  usage: 'responder <grupo> <id> <texto…> [--borrador JSON] [--borrador-archivo RUTA]',
  flags: [
    {
      name: 'borrador',
      kind: 'list',
      value: 'JSON',
      help: 'Un borrador de gasto en JSON (repetible). Cada campo relleno necesita su origen en «fields».',
    },
    {
      name: 'borrador-archivo',
      kind: 'string',
      value: 'RUTA',
      help: 'Archivo JSON con un borrador o una lista de borradores.',
    },
  ],
  example:
    'cuadra responder piso AbC123 "Te propongo: Compra Mercadona 44,70 €, pagó Irene" --borrador ' +
    `'{"title":"Compra Mercadona","amount":"44,70","payerId":"Irene","memberIds":["Irene","Dani"],` +
    `"fields":{"title":{"source":"usuario"},"amount":{"source":"ticket"},"payerId":{"source":"usuario"},` +
    `"memberIds":{"source":"usuario"}}}'`,
  notes:
    'No apunta ningún gasto: la persona confirma el borrador en la app. Los borradores pueden ' +
    'nombrar a la gente por su nombre.',
  async run(ctx, args) {
    const group = groupArg(args, 'responder');
    const id = args.require(1, 'el id del mensaje');
    const text = args.rest(2, 'el texto de la respuesta');
    const drafts = draftsOf(args);
    const result = await replyChat(ctx.c, {
      group,
      message_id: id,
      text,
      ...(drafts.length === 0 ? {} : { drafts }),
    });
    respondWrite(ctx, result);
  },
};

// -------------------------------------------------------------- chat-error

const chatError: Command = {
  name: 'chat-error',
  summary: 'Marca un mensaje del chat como no contestable (con error).',
  usage: 'chat-error <grupo> <id> [--motivo TEXTO]',
  flags: [
    {
      name: 'motivo',
      kind: 'string',
      value: 'TEXTO',
      help: 'Lo que se le dice a la persona; por defecto, una frase clara de disculpa.',
    },
  ],
  example: 'cuadra chat-error piso AbC123 --motivo "No se lee la foto, ¿me la mandas otra vez?"',
  async run(ctx, args) {
    const group = groupArg(args, 'chat-error');
    const id = args.require(1, 'el id del mensaje');
    const motivo = args.str('motivo');
    const result = await markChatError(ctx.c, {
      group,
      message_id: id,
      ...(motivo === undefined ? {} : { text: motivo }),
    });
    respondWrite(ctx, result);
  },
};

// ------------------------------------------------------------------ memoria

const memoria: Command = {
  name: 'memoria',
  summary: 'La memoria de compras: precios, quién comparte cada cosa y quién paga.',
  usage:
    'memoria precios <grupo> [texto] [--comercio C] · ' +
    'memoria patrones <grupo> <producto> [--cantidad N] [--de persona] · ' +
    'memoria sugerir <grupo> --comercio C --items "pollo 2kg,cerveza x6" [--de persona]',
  flags: [
    { name: 'comercio', kind: 'string', value: 'C', help: 'El comercio (nombre o NIF).' },
    { name: 'cantidad', kind: 'number', value: 'N', help: 'Solo compras dentro del ±25 % de esa cantidad.' },
    { name: 'de', kind: 'string', value: 'PERSONA', help: 'Solo lo que añadió esa persona (sus costumbres).' },
    {
      name: 'items',
      kind: 'string',
      value: '"pollo 2kg,cerveza x6"',
      help: 'Los productos de la compra, separados por comas.',
    },
    { name: 'limite', kind: 'number', value: '20', help: 'Cuántos precios enseñar (0 = todos).' },
  ],
  example: 'cuadra memoria sugerir piso --comercio Mercadona --items "pollo 2kg,cerveza x6" --de Irene',
  notes:
    'Sale de los gastos por artículos: sin líneas no hay memoria. Con --de se usan las ' +
    'costumbres de esa persona cuando hay datos suficientes (3 o más).',
  async run(ctx, args) {
    const sub = args.positionals[0];
    if (sub === undefined || sub.trim() === '') {
      throw new UsageError(
        'Falta qué mirar: «cuadra memoria precios|patrones|sugerir <grupo> …».',
      );
    }
    if (sub === 'precios') {
      const group = groupArg(args, 'memoria precios', 1);
      const texto = args.positionals.slice(2).join(' ').trim();
      const comercio = args.str('comercio');
      const limite = args.num('limite');
      const result = await memoryPrices(ctx.c, {
        group,
        ...(texto === '' ? {} : { q: texto }),
        ...(comercio === undefined ? {} : { merchant: comercio }),
        ...(limite === undefined ? {} : { limit: Math.trunc(limite) }),
      });
      const data = result.data as { count: number; prices: { title: string }[] };
      if (ctx.json) {
        ctx.out.json(result.data);
        return;
      }
      ctx.out.lines(result.text.split('\n'));
      if (data.count > 0) ctx.out.line(countLine(data.count, 'precio recordado', 'precios recordados'));
      return;
    }
    if (sub === 'patrones') {
      const group = groupArg(args, 'memoria patrones', 1);
      const producto = args.rest(2, 'el producto (por ejemplo, pollo)');
      const cantidad = args.num('cantidad');
      const de = args.str('de');
      const result = await memoryPatterns(ctx.c, {
        group,
        item: producto,
        ...(cantidad === undefined ? {} : { qty: cantidad }),
        ...(de === undefined ? {} : { author: de }),
      });
      respond(ctx, result);
      return;
    }
    if (sub === 'sugerir') {
      const group = groupArg(args, 'memoria sugerir', 1);
      const comercio = args.str('comercio');
      const itemsRaw = args.str('items');
      if (itemsRaw === undefined || itemsRaw.trim() === '') {
        throw new UsageError('Falta --items: «--items "pollo 2kg,cerveza x6"».');
      }
      const items = itemsRaw
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry !== '')
        .map((title) => ({ title }));
      if (items.length === 0) {
        throw new UsageError('--items no trae ningún producto: separa las líneas con comas.');
      }
      const de = args.str('de');
      const result = await memorySuggest(ctx.c, {
        group,
        ...(comercio === undefined ? {} : { merchant: comercio }),
        ...(de === undefined ? {} : { authorId: de }),
        items,
      });
      respond(ctx, result);
      return;
    }
    throw new UsageError(
      `No conozco «memoria ${sub}»: hay precios, patrones y sugerir.`,
    );
  },
};

export const CHAT_COMMANDS: readonly Command[] = [
  chat,
  chatMensaje,
  responder,
  chatError,
  memoria,
];
