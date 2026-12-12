// The ticket inbox: list, read (and download the photo), capture, turn into an expense,
// discard, and read a VERI*FACTU QR with no network.

import { UsageError } from '../../core/errors.ts';
import {
  addTicket,
  discardTicket,
  getTicket,
  listTickets,
  parseTicketQr,
  resolveTicket,
  saveTicketPhoto,
} from '../../core/ops/tickets.ts';
import { countLine, join, money, movementLine } from '../format.ts';
import type { TxPayload } from '../format.ts';
import {
  amountInput,
  parseAmountArg,
  parseDateArg,
  parsePairs,
  parsePayers,
  parseSplitMode,
  parseTicketStatus,
  splitNames,
} from '../parse.ts';
import type { Command, CommandContext } from './types.ts';
import { asMember, requireSi, respond, respondWrite } from './types.ts';
import { groupArg } from './grupos.ts';

interface TicketData {
  id: string;
  groupName?: string | null;
  status: string;
  amount: number | null;
  amountText: string | null;
  currency: string;
  date: string | null;
  merchant: string;
  nif: string | null;
  numserie: string | null;
  hasAttachment: boolean;
  attachmentUrl: string | null;
  note: string;
  suggestion: { title: string; category: string } | null;
}

/** The group's currency, for parsing amounts of the flags. */
async function currencyOf(ctx: CommandContext, group: string): Promise<string> {
  const snapshot = await ctx.c.fetchGroup(group);
  return snapshot.group.currency;
}

// -------------------------------------------------------------------- tickets

const tickets: Command = {
  name: 'tickets',
  summary: 'La bandeja de tickets: lo que está por apuntar, de un grupo o de todos.',
  usage: 'tickets [<grupo>] [--estado pendiente|hechos|todos]',
  flags: [
    { name: 'estado', kind: 'string', value: 'pendiente|hechos|todos', help: 'Qué tickets enseñar (por defecto, los pendientes).' },
    { name: 'limite', kind: 'number', value: '20', help: 'Cuántos enseñar (0 = todos).' },
  ],
  example: 'cuadra tickets piso',
  async run(ctx, args) {
    const raw = args.positionals[0];
    const estado = args.str('estado');
    const result = await listTickets(ctx.c, {
      ...(raw === undefined || raw.trim() === '' ? {} : { group: raw }),
      ...(estado === undefined ? {} : { status: parseTicketStatus(estado) }),
    });
    const data = result.data as { count: number; tickets: TicketData[] };
    if (ctx.json) {
      ctx.out.json(result.data);
      return;
    }
    if (data.tickets.length === 0) {
      ctx.out.line(result.text);
      return;
    }
    const limit = args.num('limite');
    const shown = limit === undefined || limit <= 0 ? data.tickets : data.tickets.slice(0, limit);
    for (const ticket of shown) {
      ctx.out.line(
        `· ${join([
          raw === undefined || raw.trim() === '' ? `«${ticket.groupName}»` : null,
          ticket.amount === null ? 'importe por leer' : money(ticket.amount, ticket.currency),
          ticket.merchant === '' ? null : ticket.merchant,
          ticket.nif === null ? null : `NIF ${ticket.nif}`,
          ticket.date,
          ticket.hasAttachment ? 'con foto' : null,
          ticket.suggestion === null ? null : `sugerencia «${ticket.suggestion.title}»`,
          `id ${ticket.id}`,
        ])}`,
      );
    }
    ctx.out.line(
      shown.length < data.count
        ? `${countLine(data.count, 'ticket', 'tickets')} · enseñando ${shown.length}`
        : countLine(data.count, 'ticket', 'tickets'),
    );
  },
};

// --------------------------------------------------------------------- ticket

const ticket: Command = {
  name: 'ticket',
  summary: 'Un ticket con su detalle; con --foto te lo descarga para abrirlo.',
  usage: 'ticket <grupo> <id> [--foto RUTA]',
  flags: [{ name: 'foto', kind: 'string', value: 'RUTA', help: 'Dónde guardar la foto del ticket.' }],
  example: 'cuadra ticket piso AbC123 --foto /tmp/ticket.jpg',
  async run(ctx, args) {
    const group = groupArg(args, 'ticket');
    const id = args.require(1, 'el id del ticket');
    const path = args.str('foto');
    const result = await getTicket(ctx.c, { group, ticket_id: id });
    const data = result.data as { ticket: TicketData };
    if (ctx.json) {
      const saved = path === undefined ? null : await saveTicketPhoto(ctx.c, { group, ticket_id: id, path });
      ctx.out.json({ ...(result.data as Record<string, unknown>), photo: saved === null ? null : saved.data });
      return;
    }
    const saved = path === undefined ? null : await saveTicketPhoto(ctx.c, { group, ticket_id: id, path });
    const ticket = data.ticket;
    ctx.out.line(
      `Ticket · ${join([statusLabel(ticket.status), ticket.amount === null ? null : money(ticket.amount, ticket.currency), ticket.date])}`,
    );
    ctx.out.line(`· ${join([ticket.merchant === '' ? null : ticket.merchant, ticket.nif === null ? null : `NIF ${ticket.nif}`, ticket.numserie === null ? null : `serie ${ticket.numserie}`, `id ${ticket.id}`])}`);
    if (ticket.note.trim() !== '') ctx.out.line(`· nota «${ticket.note.trim()}»`);
    if (ticket.suggestion !== null) {
      ctx.out.line(`· la última vez en esta tienda fue «${ticket.suggestion.title}»`);
    }
    if (saved !== null) ctx.out.line(saved.text);
    else if (ticket.attachmentUrl !== null) ctx.out.line(`· foto ${ticket.attachmentUrl}`);
    else ctx.out.line('· sin foto');
  },
};

// ---------------------------------------------------------------- ticket-nuevo

const ticketNuevo: Command = {
  name: 'ticket-nuevo',
  summary: 'Mete un ticket en la bandeja: con su QR, una foto o el importe.',
  usage: 'ticket-nuevo <grupo> [--qr TEXTO] [--foto RUTA] [--importe X] [--comercio T] [--fecha F]',
  flags: [
    { name: 'qr', kind: 'string', value: 'TEXTO', help: 'El texto o la URL del QR del ticket (VERI*FACTU).' },
    { name: 'foto', kind: 'string', value: 'RUTA', help: 'Foto o PDF del ticket que se sube.' },
    { name: 'importe', kind: 'string', value: 'X', help: 'Total del ticket, cuando el QR no lo trae.' },
    { name: 'comercio', kind: 'string', value: 'T', help: 'Nombre de la tienda.' },
    { name: 'fecha', kind: 'string', value: 'F', help: 'Fecha del ticket.' },
    { name: 'nota', kind: 'string', value: 'T', help: 'Nota libre.' },
  ],
  example: 'cuadra ticket-nuevo piso --qr "https://www2.agenciatributaria.gob.es/wlpl/TIKE-CONT/ValidarQR?nif=B12345678&numserie=A-321&fecha=05-01-2025&importe=44.70"',
  async run(ctx, args) {
    const group = groupArg(args, 'ticket-nuevo');
    const qr = args.str('qr');
    const foto = args.str('foto');
    const importe = args.str('importe');
    if (qr === undefined && foto === undefined && importe === undefined) {
      throw new UsageError(
        'Falta el QR, una foto o el importe: «cuadra ticket-nuevo <grupo> --qr … --foto … --importe 12,50».',
      );
    }
    const currency = await currencyOf(ctx, group);
    const fecha = args.str('fecha');
    const result = await addTicket(ctx.c, {
      group,
      ...asMember(ctx),
      ...(qr === undefined ? {} : { qr_text: qr }),
      ...(foto === undefined ? {} : { image_path: foto }),
      ...(importe === undefined
        ? {}
        : { amount: amountInput(parseAmountArg(importe, currency, 'del ticket'), currency) }),
      ...(args.str('comercio') === undefined ? {} : { merchant: args.str('comercio') }),
      ...(fecha === undefined ? {} : { date: parseDateArg(fecha) }),
      ...(args.str('nota') === undefined ? {} : { note: args.str('nota') }),
    });
    if (ctx.simulate) {
      respondWrite(ctx, result);
      return;
    }
    if (ctx.json) {
      ctx.out.json(result.data);
      return;
    }
    const data = result.data as { ticket: TicketData; duplicate: boolean };
    ctx.out.line(
      data.duplicate
        ? `Ese ticket ya estaba en el buzón de «${group}»`
        : `Ticket guardado en el buzón de «${group}»`,
    );
    ctx.out.line(`· ${ticketSummary(data.ticket)}`);
    if (!data.duplicate) {
      ctx.out.line(`Cuando sepas quién pagó, apúntalo: cuadra apuntar-ticket ${group} ${data.ticket.id} --pago …`);
    }
  },
};

// ------------------------------------------------------------- apuntar-ticket

const apuntarTicket: Command = {
  name: 'apuntar-ticket',
  summary: 'Convierte un ticket en gasto: quién pagó y entre quiénes se reparte.',
  usage: 'apuntar-ticket <grupo> <id> --pago P [--para A,B] [--concepto T] [--categoria C] [opciones de reparto]',
  flags: [
    { name: 'pago', kind: 'list', value: 'P[=12,5,Q=7]', help: 'Quién pagó el ticket (obligatorio).' },
    { name: 'para', kind: 'list', value: 'A,B', help: 'Entre quiénes se reparte (por defecto, todo el grupo).' },
    { name: 'concepto', kind: 'string', value: 'T', help: 'Concepto del gasto (por defecto, la tienda o la sugerencia).' },
    { name: 'categoria', kind: 'string', value: 'C', help: 'Categoría del gasto.' },
    { name: 'reparto', kind: 'string', value: 'MODO', help: 'iguales (por defecto), importes, partes o porcentaje.' },
    { name: 'valores', kind: 'list', value: 'A=1,B=2', help: 'El valor de cada persona con --reparto.' },
    { name: 'nota', kind: 'string', value: 'T', help: 'Nota del gasto.' },
  ],
  example: 'cuadra apuntar-ticket piso AbC123 --pago Ana --para Ana,Luis',
  async run(ctx, args) {
    const group = groupArg(args, 'apuntar-ticket');
    const id = args.require(1, 'el id del ticket');
    const pago = args.list('pago');
    if (pago.length === 0) {
      throw new UsageError('Falta --pago: dime quién pagó el ticket (--pago Ana).');
    }
    const currency = await currencyOf(ctx, group);
    const para = args.list('para');
    const valores = args.list('valores');
    const reparto = args.str('reparto');
    const mode = reparto === undefined ? undefined : parseSplitMode(reparto);
    if (valores.length > 0 && mode === undefined) {
      throw new UsageError('--valores necesita --reparto (importes, partes o porcentaje).');
    }
    const result = await resolveTicket(ctx.c, {
      group,
      ticket_id: id,
      ...asMember(ctx),
      paid_by: parsePayers(pago, currency),
      ...(args.str('concepto') === undefined ? {} : { title: args.str('concepto') }),
      ...(args.str('categoria') === undefined ? {} : { category: args.str('categoria') }),
      ...(args.str('nota') === undefined ? {} : { note: args.str('nota') }),
      ...(para.length === 0 ? {} : { split_between: splitNames(para) }),
      ...(mode === undefined ? {} : { split_mode: mode }),
      ...(valores.length === 0 ? {} : { split_values: parsePairs(valores, 'valores') }),
    });
    if (ctx.simulate) {
      respondWrite(ctx, result);
      return;
    }
    if (ctx.json) {
      ctx.out.json(result.data);
      return;
    }
    const data = result.data as { transaction: TxPayload; ticket: TicketData };
    ctx.out.line(`Ticket apuntado en «${group}»`);
    ctx.out.line(`· ${movementLine(data.transaction)}`);
    ctx.out.line(`Ticket ${data.ticket.id} marcado como hecho.`);
  },
};

// ----------------------------------------------------------- descartar-ticket

const descartarTicket: Command = {
  name: 'descartar-ticket',
  summary: 'Tira un ticket de la bandeja (no lo convierte en gasto). Requiere --si.',
  usage: 'descartar-ticket <grupo> <id> --si',
  flags: [],
  notes: 'El ticket se queda en el buzón como descartado: deja de aparecer como pendiente.',
  example: 'cuadra descartar-ticket piso AbC123 --si',
  async run(ctx, args) {
    const group = groupArg(args, 'descartar-ticket');
    const id = args.require(1, 'el id del ticket');
    const snapshot = await ctx.c.fetchGroup(group);
    const found = await ctx.c.findTicket(snapshot.group, id);
    requireSi(
      ctx,
      `Esto descartaría el ticket ${found.id} de «${snapshot.group.name}»` +
        (found.amount === null ? '.' : ` (${money(found.amount, found.currency)}).`),
    );
    const result = await discardTicket(ctx.c, { group, ticket_id: found.id, ...asMember(ctx) });
    if (ctx.simulate) {
      respondWrite(ctx, result);
      return;
    }
    if (ctx.json) {
      ctx.out.json(result.data);
      return;
    }
    const data = result.data as { ticket: TicketData };
    ctx.out.line(`Ticket descartado en «${group}»`);
    ctx.out.line(`· ${ticketSummary(data.ticket)}`);
  },
};

// ------------------------------------------------------------------------- qr

const qr: Command = {
  name: 'qr',
  summary: 'Lee el QR de un ticket español (VERI*FACTU) sin red.',
  usage: 'qr <texto>',
  flags: [],
  example: 'cuadra qr "https://www2.agenciatributaria.gob.es/wlpl/TIKE-CONT/ValidarQR?nif=B12345678&numserie=A-321&fecha=05-01-2025&importe=44.70"',
  async run(ctx, args) {
    const text = args.positionals.join(' ').trim();
    if (text === '') throw new UsageError('Falta el texto del QR (la URL de la AEAT entre comillas).');
    respond(ctx, await parseTicketQr(ctx.c, { text }));
  },
};

/** "pendiente", "apuntado como gasto", "descartado". */
function statusLabel(status: string): string {
  if (status === 'done') return 'apuntado como gasto';
  if (status === 'discarded') return 'descartado';
  return 'pendiente';
}

/** "44,70 € · Mercadona · NIF B12345678 · 2025-01-05 · id AbC". */
function ticketSummary(ticket: TicketData): string {
  return join([
    ticket.amount === null ? 'importe por leer' : money(ticket.amount, ticket.currency),
    ticket.merchant === '' ? null : ticket.merchant,
    ticket.nif === null ? null : `NIF ${ticket.nif}`,
    ticket.date,
    ticket.hasAttachment ? 'con foto' : null,
    `id ${ticket.id}`,
  ]);
}

export const TICKET_COMMANDS: readonly Command[] = [
  tickets,
  ticket,
  ticketNuevo,
  apuntarTicket,
  descartarTicket,
  qr,
];
