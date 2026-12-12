// The ticket inbox: list, read (with the photo), capture, turn into an expense, discard,
// and reading the VERI*FACTU QR of a Spanish receipt with no network.

import { basename } from 'node:path';
import { activeTransactions, computeBalances, todayISO } from '../../shared/domain.ts';
import type { CreateTicketBody } from '../../shared/api.ts';
import type { Group, Ticket, TicketStatus } from '../../shared/types.ts';
import { parseVerifactuQr } from '../../shared/verifactu.ts';
import type { Cuadra, MovementArgs, OpResult } from '../cuadra.ts';
import { MAX_TICKET_IMAGE_BYTES, TICKET_IMAGE_TYPES } from '../cuadra.ts';
import { CuadraApiError } from '../client.ts';
import { ToolError } from '../errors.ts';
import { parseAmount } from '../money.ts';
import { balancesLines, clip, memberNames, money, nameOf, signedMoney } from '../texts.ts';
import { readUploadFile } from '../uploads.ts';

// ------------------------------------------------------------ list_tickets

export async function listTickets(
  c: Cuadra,
  input: { group?: string; status?: TicketStatus | 'all' },
): Promise<OpResult> {
  const status = input.status ?? 'pending';
  const asked = input.group === undefined ? '' : input.group.trim();
  const targets: { id: string; name: string }[] = [];
  if (asked === '') {
    if (c.client.usesServerKey) {
      for (const summary of await c.serverGroups()) {
        if (summary.pendingTickets === 0 && status === 'pending') continue;
        targets.push({ id: summary.id, name: summary.name });
      }
    } else {
      for (const entry of c.registry.list()) targets.push({ id: entry.id, name: entry.name });
    }
  } else {
    targets.push({ id: await c.resolveGroup(asked), name: '' });
  }
  if (targets.length === 0) {
    return {
      text:
        'Todavía no conozco ningún grupo, así que no hay buzón que mirar: ' +
        'añade uno con su enlace o créalo antes.',
      data: { count: 0, tickets: [] },
    };
  }

  const rows: { group: Group; ticket: Ticket }[] = [];
  for (const target of targets) {
    let tickets: Ticket[];
    try {
      tickets = await c.client.listTickets(target.id, status);
    } catch (error) {
      if (error instanceof CuadraApiError && error.notFound) {
        c.registry.remove(target.id);
        continue;
      }
      throw error;
    }
    if (tickets.length === 0) continue;
    const snapshot = await c.fetchGroup(target.id);
    for (const ticket of tickets) rows.push({ group: snapshot.group, ticket });
  }
  rows.sort((a, b) => b.ticket.createdAt.localeCompare(a.ticket.createdAt));

  if (rows.length === 0) {
    const where = asked === '' ? 'en tus grupos' : `en «${(await c.fetchGroup(asked)).group.name}»`;
    return {
      text: `No hay tickets ${c.ticketStatusPlural(status)} ${where}.`,
      data: { count: 0, tickets: [] },
    };
  }

  const lines = [
    `Tickets ${c.ticketStatusPlural(status)} (${rows.length}):`,
    ...rows.map((row) => c.ticketLine(row.group, row.ticket)),
    '',
    'Usa get_ticket para ver uno (y su foto) y resolve_ticket para apuntarlo como gasto.',
  ];
  return {
    text: lines.join('\n'),
    data: {
      count: rows.length,
      tickets: rows.map((row) => c.ticketPayload(row.group, row.ticket)),
    },
  };
}

// --------------------------------------------------------------- get_ticket

export async function getTicket(
  c: Cuadra,
  input: { group: string; ticket_id: string },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const ticket = await c.findTicket(group, input.ticket_id);

  const lines = [
    `Ticket de «${group.name}» · ${c.ticketStatusLabel(ticket.status)}`,
    `Importe: ${ticket.amount === null ? 'por leer (no tiene importe todavía)' : money(ticket.amount, ticket.currency)}`,
    `Fecha: ${ticket.date === null ? 'sin fecha' : ticket.date}`,
  ];
  const merchant = clip(ticket.merchant, 80);
  if (merchant !== '') lines.push(`Tienda: ${merchant}`);
  if (ticket.qr !== null) {
    lines.push(
      `NIF: ${ticket.qr.nif} · serie ${clip(ticket.qr.numserie, 60)} · ` +
        (ticket.qr.verifiable ? 'VERI*FACTU' : 'sin VERI*FACTU'),
      `QR de la AEAT: ${ticket.qr.url}`,
    );
  }
  if (ticket.note.trim() !== '') lines.push(`Nota: «${clip(ticket.note, 200)}»`);
  if (ticket.suggestion !== null) {
    lines.push(
      `La última vez en esta tienda fue «${clip(ticket.suggestion.title, 80)}» ` +
        `(${clip(ticket.suggestion.category, 80)}).`,
    );
  }
  const uploader =
    ticket.createdBy === null ? null : memberNames(group).get(ticket.createdBy) ?? null;
  if (uploader !== null) lines.push(`Lo subió ${uploader}.`);
  if (ticket.transactionId !== null) lines.push(`Es el gasto ${ticket.transactionId}.`);

  const images: { mimeType: string; data: string }[] = [];
  if (ticket.attachmentId === null) {
    lines.push('No tiene foto: apúntalo con los datos que te dé el usuario.');
  } else {
    const url = c.client.attachmentUrl(ticket.groupId, ticket.attachmentId);
    try {
      const info = await c.client.attachmentInfo(ticket.groupId, ticket.attachmentId);
      if (!TICKET_IMAGE_TYPES.includes(info.contentType)) {
        lines.push(
          info.contentType === 'application/pdf'
            ? `El ticket está en PDF, que no puedo leer como imagen: ${url}`
            : `El archivo está en ${info.contentType}, que no puedo leer como imagen: ${url}`,
        );
      } else if (info.size > MAX_TICKET_IMAGE_BYTES) {
        const megabytes = (info.size / (1024 * 1024)).toFixed(1);
        lines.push(`La foto ocupa ${megabytes} MB (más de 5 MB, el máximo que puedo adjuntar): ${url}`);
      } else {
        const bytes = await c.client.attachmentBytes(ticket.groupId, ticket.attachmentId);
        images.push({
          mimeType: info.contentType,
          data: Buffer.from(bytes).toString('base64'),
        });
        lines.push('La foto va adjunta como imagen: léela para sacar la tienda, los artículos y el total.');
      }
    } catch (error) {
      lines.push(`No pude descargar la foto (${describe(error)}): ${url}`);
    }
  }

  return {
    text: lines.join('\n'),
    data: {
      ticket: c.ticketPayload(group, ticket),
      imageIncluded: images.length > 0,
    },
    images,
  };
}

// --------------------------------------------------------------- add_ticket

export interface AddTicketInput {
  group: string;
  qr_text?: string;
  image_path?: string;
  amount?: string | number;
  date?: string;
  merchant?: string;
  note?: string;
  as_member?: string;
}

export async function addTicket(c: Cuadra, input: AddTicketInput): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const author = c.authorFor(group, input.as_member);
  const qrText = (input.qr_text ?? '').trim();
  const imagePath = (input.image_path ?? '').trim();
  if (qrText === '' && imagePath === '' && input.amount === undefined) {
    throw new ToolError(
      'Necesito el QR del ticket, una foto o al menos el importe: si no, no hay nada que guardar.',
    );
  }
  if (qrText !== '') {
    if (parseVerifactuQr(qrText) === null) {
      throw new ToolError(
        'Ese texto no es el QR de un ticket español (VERI*FACTU). Pega la URL de la AEAT ' +
          'que abre el QR o mándame una foto del ticket.',
      );
    }
  }

  let attachmentId: string | null = null;
  if (imagePath !== '') {
    if (!c.localFiles) {
      throw new ToolError(
        'Con el servidor MCP por HTTP no puedo leer archivos de tu equipo: ' +
          'sube la foto desde la app de Cuadra.',
      );
    }
    const file = readUploadFile(imagePath);
    const attachment = await c.client.uploadAttachment(group.id, file.bytes, file.contentType, author);
    attachmentId = attachment.id;
  }

  const body: CreateTicketBody = {};
  if (qrText !== '') body.qrText = qrText;
  if (input.amount !== undefined) {
    body.amount = parseAmount(input.amount, group.currency, 'el importe del ticket');
  }
  if (input.date !== undefined && input.date.trim() !== '') body.date = c.requireDate(input.date, 'date');
  if (input.merchant !== undefined && input.merchant.trim() !== '') body.merchant = input.merchant.trim();
  if (input.note !== undefined && input.note.trim() !== '') body.note = input.note.trim();
  if (attachmentId !== null) body.attachmentId = attachmentId;

  const { ticket, duplicate } = await c.client.createTicket(group.id, body, author);
  if (duplicate) {
    if (attachmentId !== null) {
      // The photo of a ticket we did not keep would be an orphan attachment.
      try {
        await c.client.deleteAttachment(group.id, attachmentId, author);
      } catch (error) {
        console.error('[cuadra] no pude borrar la foto sobrante', error);
      }
    }
    return {
      text: [
        `Ese ticket ya estaba en el buzón de «${group.name}»:`,
        c.ticketLine(group, ticket),
        '',
        'No lo he añadido otra vez. Si quieres apuntarlo como gasto, usa resolve_ticket.',
      ].join('\n'),
      data: { ticket: c.ticketPayload(group, ticket), duplicate: true },
    };
  }

  return {
    text: [
      `Ticket guardado en el buzón de «${group.name}»:`,
      c.ticketLine(group, ticket),
      '',
      'Cuando sepas quién lo pagó y entre quiénes se reparte, apúntalo con resolve_ticket.',
    ].join('\n'),
    data: { ticket: c.ticketPayload(group, ticket), duplicate: false },
  };
}

// ----------------------------------------------------------- resolve_ticket

export interface ResolveTicketInput {
  group: string;
  ticket_id: string;
  title?: string;
  paid_by: string | { member: string; amount: string | number }[];
  split_between?: string[];
  split_mode?: 'equal' | 'exact' | 'shares' | 'percent';
  split_values?: Record<string, string | number>;
  items?: { title: string; amount: string | number; members: string[] }[];
  tax?: string | number;
  tip?: string | number;
  category?: string;
  note?: string;
  as_member?: string;
}

export async function resolveTicket(c: Cuadra, input: ResolveTicketInput): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const author = c.authorFor(group, input.as_member);
  const ticket = await c.findTicket(group, input.ticket_id);
  if (ticket.status === 'done') {
    throw new ToolError(
      `Ese ticket ya está apuntado como gasto` +
        (ticket.transactionId === null ? ' ' : ` (movimiento ${ticket.transactionId}) `) +
        ': búscalo en los movimientos del grupo si quieres cambiarlo.',
    );
  }
  if (ticket.status === 'discarded') {
    throw new ToolError(
      'Ese ticket está descartado: si quieres apuntarlo igualmente, vuelve a darlo de alta.',
    );
  }
  if (ticket.amount === null) {
    throw new ToolError(
      'El ticket no tiene importe (el QR no lo traía): dime cuánto fue para apuntarlo a mano.',
    );
  }

  const movementArgs: MovementArgs = {
    title: input.title ?? c.defaultTicketTitle(ticket),
    amount: c.amountText(ticket.amount, ticket.currency),
    currency: ticket.currency,
    category: ticket.suggestion === null ? input.category : ticket.suggestion.category,
    note: input.note ?? (ticket.note.trim() === '' ? undefined : ticket.note.trim()),
    paid_by: input.paid_by,
    split_between: input.split_between,
    split_mode: input.split_mode,
    split_values: input.split_values,
    items: input.items,
    tax: input.tax,
    tip: input.tip,
  };
  if (ticket.date !== null) movementArgs.date = ticket.date;

  const tx = await c.storeMovement({
    group,
    kind: 'expense',
    args: movementArgs,
    history: snapshot.transactions,
    author,
    receipts: ticket.attachmentId === null ? [] : [ticket.attachmentId],
  });

  let resolved: Ticket = ticket;
  let patchError: string | null = null;
  try {
    resolved = await c.client.updateTicket(
      group.id,
      ticket.id,
      { status: 'done', transactionId: tx.id },
      author,
    );
  } catch (error) {
    patchError = describe(error);
  }

  const names = memberNames(group);
  const involved = [
    ...new Set([
      ...tx.payers.map((payer) => payer.memberId),
      ...tx.split.parts.map((part) => part.memberId),
    ]),
  ];
  let balances: ReturnType<typeof computeBalances> = [];
  try {
    const after = await c.client.getGroup(group.id);
    balances = computeBalances(after.group, activeTransactions(after.transactions, todayISO()));
  } catch (error) {
    console.error('[cuadra] no pude releer los saldos', error);
  }
  const mine = balances.filter((balance) => involved.includes(balance.memberId));

  const lines = [`Gasto apuntado en «${group.name}» desde el ticket:`, c.movementSummary(group, tx)];
  if (mine.length > 0) {
    lines.push('', 'Cómo quedan los que participan:', ...balancesLines(group, mine));
  }
  lines.push(
    '',
    patchError === null
      ? `Ticket ${resolved.id} marcado como hecho.`
      : `Ojo: el gasto está creado, pero no pude marcar el ticket como hecho (${patchError}).`,
  );

  return {
    text: lines.join('\n'),
    data: {
      transaction: c.transactionPayload(group, tx),
      ticket: c.ticketPayload(group, resolved),
      balances: mine.map((balance) => ({
        memberId: balance.memberId,
        name: nameOf(names, balance.memberId),
        net: balance.net,
        netText: signedMoney(balance.net, group.currency),
      })),
    },
  };
}

// ------------------------------------------------------------ discard_ticket

export async function discardTicket(
  c: Cuadra,
  input: { group: string; ticket_id: string; as_member?: string },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const author = c.authorFor(group, input.as_member);
  const ticket = await c.findTicket(group, input.ticket_id);
  if (ticket.status === 'done') {
    throw new ToolError('Ese ticket ya es un gasto: si no debería estar, bórralo de los movimientos del grupo.');
  }
  if (ticket.status === 'discarded') {
    return {
      text: `Ese ticket ya estaba descartado (id ${ticket.id}).`,
      data: { ticket: c.ticketPayload(group, ticket) },
    };
  }
  const discarded = await c.client.updateTicket(group.id, ticket.id, { status: 'discarded' }, author);
  return {
    text: [`Ticket descartado en «${group.name}»:`, c.ticketLine(group, discarded)].join('\n'),
    data: { ticket: c.ticketPayload(group, discarded) },
  };
}

// ----------------------------------------------------------- parse_ticket_qr

export async function parseTicketQr(
  c: Cuadra,
  input: { text: string },
): Promise<OpResult> {
  const qr = parseVerifactuQr(input.text);
  if (qr === null) {
    throw new ToolError(
      'Ese texto no es el QR de un ticket español: tiene que ser una URL de la AEAT del tipo ' +
        'https://www2.agenciatributaria.gob.es/wlpl/TIKE-CONT/ValidarQR?nif=B12345678&numserie=A-321&fecha=05-01-2025&importe=567.00',
    );
  }
  const lines = [
    'QR leído:',
    `· NIF: ${qr.nif}`,
    `· Serie y número: ${qr.numserie}`,
    `· Fecha: ${qr.date}`,
    `· Total: ${money(qr.amount, 'EUR')}`,
    `· ${qr.verifiable ? 'VERI*FACTU (la AEAT puede comprobarlo)' : 'sin VERI*FACTU'}`,
  ];
  if (qr.test) lines.push('· Ojo: es el entorno de pruebas de la AEAT.');
  return {
    text: lines.join('\n'),
    data: {
      nif: qr.nif,
      numserie: qr.numserie,
      date: qr.date,
      amount: qr.amount,
      amountText: c.amountText(qr.amount, 'EUR'),
      verifiable: qr.verifiable,
      test: qr.test,
      url: qr.url,
    },
  };
}

// ------------------------------------------------------- ticket photo to disk

/** Downloads the photo of a ticket to `path`, so an agent can open the file. */
export async function saveTicketPhoto(
  c: Cuadra,
  input: { group: string; ticket_id: string; path: string },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const ticket = await c.findTicket(group, input.ticket_id);
  if (ticket.attachmentId === null) {
    throw new ToolError(`El ticket ${ticket.id} de «${group.name}» no tiene foto.`);
  }
  const bytes = await c.client.attachmentBytes(ticket.groupId, ticket.attachmentId);
  const target = input.path.trim() === '' ? `${ticket.id}.jpg` : input.path.trim();
  c.writeFile(target, bytes);
  return {
    text: `Foto del ticket ${ticket.id} guardada en ${target} (${bytes.length} bytes).`,
    data: {
      ticketId: ticket.id,
      path: target,
      filename: basename(target),
      bytes: bytes.length,
    },
  };
}

/** Attachment URL of the ticket (for the CLI's --json). */
export function ticketUrl(c: Cuadra, ticket: Ticket): string | null {
  return ticket.attachmentId === null
    ? null
    : c.client.attachmentUrl(ticket.groupId, ticket.attachmentId);
}

function describe(error: unknown): string {
  if (error instanceof CuadraApiError) {
    return `El servidor de Cuadra rechazó la operación (${error.status || 'sin conexión'}): ${error.describe()}`;
  }
  return error instanceof Error ? error.message : String(error);
}
