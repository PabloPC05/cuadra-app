// Spanish sentences for the activity log ("Actividad").
// The server builds every summary here so the app never has to: the entries are
// stored ready to show, e.g. "añadió «Cena» (45,00 €)".

import { formatMoney } from '../shared/domain.ts';
import type { ActivityKind, Group, Member, Ticket, Transaction } from '../shared/types.ts';

/** Name of a member, with a neutral fallback for ids of deleted members. */
export function memberName(group: Group, memberId: string): string {
  return group.members.find((member) => member.id === memberId)?.name ?? 'alguien';
}

function amountText(tx: Transaction): string {
  return formatMoney(tx.amount, tx.currency);
}

function transferParties(tx: Transaction, group: Group): { from: string; to: string } {
  const payerId = tx.payers[0]?.memberId ?? '';
  const receiverId = tx.split.parts[0]?.memberId ?? '';
  return { from: memberName(group, payerId), to: memberName(group, receiverId) };
}

export type TxAction = 'create' | 'update' | 'delete';

/** "añadió «Cena» (45,00 €)", "editó «Cena»", "eliminó «Cena»", "registró un pago de Ana a Luis (20,00 €)". */
export function txSummary(tx: Transaction, group: Group, action: TxAction): string {
  if (tx.kind === 'transfer') {
    const { from, to } = transferParties(tx, group);
    const phrase = `un pago de ${from} a ${to}`;
    if (action === 'create') return `registró ${phrase} (${amountText(tx)})`;
    return action === 'update' ? `editó ${phrase}` : `eliminó ${phrase}`;
  }
  const quoted = `«${tx.title}»`;
  if (action === 'create') return `añadió ${quoted} (${amountText(tx)})`;
  return action === 'update' ? `editó ${quoted}` : `eliminó ${quoted}`;
}

/** "se generó «Alquiler» (movimiento periódico)"; the author is the server, so null. */
export function recurringSummary(tx: Transaction): string {
  return `se generó «${tx.title}» (movimiento periódico)`;
}

/** "Ana le recordó a Luis que le debe 12,00 €". */
export function nudgeSummary(
  group: Group,
  fromId: string,
  toId: string,
  amount: number,
): string {
  const money = formatMoney(amount, group.currency);
  return `${memberName(group, fromId)} le recordó a ${memberName(group, toId)} que le debe ${money}`;
}

export type MemberAction = 'add' | 'update' | 'delete';

/** "añadió a Marta", "editó a Marta", "eliminó a Marta". */
export function memberSummary(member: Member, action: MemberAction): string {
  if (action === 'add') return `añadió a ${member.name}`;
  if (action === 'delete') return `eliminó a ${member.name}`;
  return `editó a ${member.name}`;
}

/** "archivó a Marta" / "restauró a Marta". */
export function archivedMemberSummary(member: Member): string {
  return `${member.archived ? 'archivó' : 'restauró'} a ${member.name}`;
}

export interface GroupSummary {
  kind: ActivityKind;
  summary: string;
}

/** What the PATCH asked for besides plain fields (link rotations have their own sentence). */
export interface GroupUpdateFlags {
  rotateReadToken?: boolean;
  rotateEditToken?: boolean;
}

/**
 * "cambió el nombre del grupo a «X»", "archivó el grupo", "restauró el grupo",
 * "cambió el enlace de solo lectura", "cambió el enlace de edición" or the generic
 * "cambió los ajustes del grupo" for flags, rates and categories.
 */
export function groupUpdateSummary(
  before: Group,
  after: Group,
  flags: GroupUpdateFlags = {},
): GroupSummary {
  if (before.archived !== after.archived) {
    return after.archived
      ? { kind: 'group.archive', summary: 'archivó el grupo' }
      : { kind: 'group.restore', summary: 'restauró el grupo' };
  }
  if (before.name !== after.name) {
    return { kind: 'group.update', summary: `cambió el nombre del grupo a «${after.name}»` };
  }
  if (flags.rotateEditToken === true) {
    return { kind: 'group.update', summary: 'cambió el enlace de edición' };
  }
  if (flags.rotateReadToken === true) {
    return { kind: 'group.update', summary: 'cambió el enlace de solo lectura' };
  }
  return { kind: 'group.update', summary: 'cambió los ajustes del grupo' };
}

// ------------------------------------------------------------------- tickets

/** " de 44,70 €", or " sin importe" when the ticket has no amount yet. */
function ticketMoney(ticket: Ticket): string {
  return ticket.amount === null ? ' sin importe' : ` de ${formatMoney(ticket.amount, ticket.currency)}`;
}

/** Merchant as typed, else the seller's NIF, else "sin datos" ("un ticket de 3,20 € (Mercadona)"). */
function ticketSource(ticket: Ticket): string {
  return ticket.merchant !== '' ? ticket.merchant : (ticket.qr?.nif ?? 'sin datos');
}

/** "subió un ticket de 44,70 € (Mercadona)". */
export function ticketAddSummary(ticket: Ticket): string {
  return `subió un ticket${ticketMoney(ticket)} (${ticketSource(ticket)})`;
}

/** "cambió el ticket de 44,70 € (Mercadona)": an edit that did not resolve it. */
export function ticketUpdateSummary(ticket: Ticket): string {
  return `cambió el ticket${ticketMoney(ticket)} (${ticketSource(ticket)})`;
}

/** "apuntó el ticket de 44,70 € como «Compra»". */
export function ticketResolveSummary(ticket: Ticket, title: string): string {
  return `apuntó el ticket${ticketMoney(ticket)} como «${title}»`;
}

/** "descartó el ticket de 44,70 €". */
export function ticketDiscardSummary(ticket: Ticket): string {
  return `descartó el ticket${ticketMoney(ticket)}`;
}

/** "eliminó el ticket de 44,70 €". */
export function ticketDeleteSummary(ticket: Ticket): string {
  return `eliminó el ticket${ticketMoney(ticket)}`;
}

/** Push body: "subió un ticket de 44,70 € a la bandeja" (the author's name goes in front). */
export function ticketPushBody(ticket: Ticket): string {
  return `subió un ticket${ticketMoney(ticket)} a la bandeja`;
}
