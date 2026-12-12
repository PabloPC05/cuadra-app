// Movements: expenses, incomes, payments, edits, copies, recurrence, settling up, activity,
// statistics and exports. All of them over the shared `Cuadra` object.

import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  activeTransactions,
  computeBalances,
  filteredStats,
  groupStats,
  isScheduled,
  recurrenceLabel,
  reminderText,
  settlementPlan,
  splitAmount,
  toGroupCents,
  todayISO,
  whoPaysNext,
} from '../../shared/domain.ts';
import type { GroupStats } from '../../shared/domain.ts';
import type { Debt, Group, Transaction } from '../../shared/types.ts';
import type { Cuadra, MovementArgs, OpResult, RepeatInput } from '../cuadra.ts';
import { kindName } from '../cuadra.ts';
import { CuadraApiError } from '../client.ts';
import { ToolError } from '../errors.ts';
import { parseAmount } from '../money.ts';
import { debtsLines, memberNames, money, nameOf, transactionLine } from '../texts.ts';
import { normalize, resolveMember } from '../resolve.ts';

// -------------------------------------------------------- list_transactions

export interface ListTransactionsInput {
  group: string;
  query?: string;
  member?: string;
  kind?: 'expense' | 'income' | 'transfer';
  from_date?: string;
  to_date?: string;
  limit?: number;
  /** Filter by category key or label (CLI --categoria). */
  category?: string;
}

export async function listTransactions(
  c: Cuadra,
  input: ListTransactionsInput,
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  let rows = snapshot.transactions;

  if (input.member !== undefined) {
    const member = resolveMember(group, input.member);
    rows = rows.filter(
      (tx) =>
        tx.payers.some((payer) => payer.memberId === member.id) ||
        tx.split.parts.some((part) => part.memberId === member.id),
    );
  }
  if (input.kind !== undefined) {
    const kind = input.kind;
    rows = rows.filter((tx) => tx.kind === kind);
  }
  if (input.category !== undefined && input.category.trim() !== '') {
    const key = c.resolveCategory(group, input.category, '', []);
    rows = rows.filter((tx) => tx.category === key);
  }
  if (input.from_date !== undefined) {
    const from = c.requireDate(input.from_date, 'from_date');
    rows = rows.filter((tx) => tx.date >= from);
  }
  if (input.to_date !== undefined) {
    const to = c.requireDate(input.to_date, 'to_date');
    rows = rows.filter((tx) => tx.date <= to);
  }
  if (input.query !== undefined && input.query.trim() !== '') {
    const needle = normalize(input.query);
    rows = rows.filter((tx) =>
      normalize(`${tx.title} ${tx.note} ${c.categoryText(group, tx.category)}`).includes(needle),
    );
  }

  const total = rows.length;
  const limit = input.limit === undefined ? 20 : input.limit;
  const shown = limit > 0 ? rows.slice(0, limit) : rows;
  if (shown.length === 0) {
    return {
      text: `No hay movimientos en «${group.name}» que encajen con esos filtros.`,
      data: { groupId: group.id, total: 0, transactions: [] },
    };
  }
  const header =
    shown.length === total
      ? `Movimientos de «${group.name}» (${total}):`
      : `Movimientos de «${group.name}» (mostrando ${shown.length} de ${total}):`;
  return {
    text: [header, ...shown.map((tx) => `· ${transactionLine(group, tx)}`)].join('\n'),
    data: {
      groupId: group.id,
      groupName: group.name,
      currency: group.currency,
      total,
      returned: shown.length,
      transactions: shown.map((tx) => c.transactionPayload(group, tx)),
    },
  };
}

// --------------------------------------------------------------- add_expense

export async function addMovement(
  c: Cuadra,
  input: { group: string; kind: 'expense' | 'income'; args: MovementArgs },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const author = c.authorFor(group, input.args.as_member);
  const tx = await c.storeMovement({
    group,
    kind: input.kind,
    args: input.args,
    history: snapshot.transactions,
    author,
  });
  const verb = input.kind === 'income' ? 'Ingreso' : 'Gasto';
  return {
    text: [`${verb} apuntado en «${group.name}»:`, c.movementSummary(group, tx)].join('\n'),
    data: { transaction: c.transactionPayload(group, tx) },
  };
}

// -------------------------------------------------------------- add_payment

export async function addPayment(
  c: Cuadra,
  input: { group: string; from: string; to: string; amount: string | number; date?: string; as_member?: string },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const author = c.authorFor(group, input.as_member);
  const amount = parseAmount(input.amount, group.currency, 'el importe del pago');
  const txInput = c.validateInput(
    c.buildTransfer({ group, amount, from: input.from, to: input.to, date: input.date }),
    group,
  );
  const tx = await c.client.createTransaction(group.id, txInput, author);
  const names = memberNames(group);
  const from = tx.payers.length > 0 ? nameOf(names, tx.payers[0].memberId) : input.from;
  const to = tx.split.parts.length > 0 ? nameOf(names, tx.split.parts[0].memberId) : input.to;
  return {
    text: `Pago apuntado en «${group.name}»: ${from} → ${to} · ${money(tx.amount, group.currency)} (${tx.date}).`,
    data: { transaction: c.transactionPayload(group, tx) },
  };
}

// --------------------------------------------------------- get_transaction

export async function getTransaction(
  c: Cuadra,
  input: { group: string; transaction_id: string },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const tx = c.findTransaction(group, snapshot.transactions, input.transaction_id);
  const names = memberNames(group);
  const today = todayISO();
  const shares = splitAmount(tx.amount, tx.split);
  const category = tx.kind === 'transfer' ? '' : ` · ${c.categoryText(group, tx.category)}`;
  const lines = [
    `${kindName(tx.kind)} «${tx.title}»${category} · ${money(tx.amount, tx.currency)}`,
    `Fecha: ${tx.date}${isScheduled(tx, today) ? ' (programado, todavía no cuenta)' : ''}`,
  ];
  if (tx.kind === 'transfer') {
    const from = tx.payers.length > 0 ? nameOf(names, tx.payers[0].memberId) : '?';
    const to = tx.split.parts.length > 0 ? nameOf(names, tx.split.parts[0].memberId) : '?';
    lines.push(`${from} → ${to}`);
  } else {
    const verb = tx.kind === 'income' ? 'lo recibió' : 'pagó';
    lines.push(
      `${verb} ${tx.payers
        .map((payer) => `${nameOf(names, payer.memberId)} ${money(payer.amount, tx.currency)}`)
        .join(', ')}`,
    );
    lines.push('Reparto por persona:');
    for (const part of tx.split.parts) {
      lines.push(`· ${nameOf(names, part.memberId)}: ${money(shares[part.memberId] ?? 0, tx.currency)}`);
    }
  }
  if (tx.currency !== group.currency) {
    lines.push(
      `Cambio: 1 ${tx.currency} = ${tx.rate} ${group.currency} · ` +
        `en total ${money(toGroupCents(tx, group.currency), group.currency)}`,
    );
  }
  if (tx.itemization !== null) {
    lines.push('Por artículos:');
    for (const item of tx.itemization.items) {
      lines.push(
        `· ${item.title}: ${money(item.amount, tx.currency)} ` +
          `(${item.memberIds.map((memberId) => nameOf(names, memberId)).join(', ')})`,
      );
    }
    if (tx.itemization.tax > 0) {
      lines.push(`· Impuestos: ${money(tx.itemization.tax, tx.currency)}`);
    }
    if (tx.itemization.tip > 0) lines.push(`· Propina: ${money(tx.itemization.tip, tx.currency)}`);
  }
  if (tx.receipts.length > 0) {
    lines.push('Tickets:');
    for (const attachmentId of tx.receipts) {
      lines.push(`· ${c.client.attachmentUrl(group.id, attachmentId)}`);
    }
  }
  if (tx.recurrence !== null) lines.push(`Se repite: ${recurrenceLabel(tx.recurrence)}`);
  if (tx.recurringFrom !== null) {
    lines.push(`Generado por el movimiento periódico ${tx.recurringFrom}.`);
  }
  if (tx.createdBy !== null) lines.push(`Creado por ${nameOf(names, tx.createdBy)}.`);
  if (tx.updatedBy !== null) lines.push(`Editado por ${nameOf(names, tx.updatedBy)}.`);
  if (tx.note.trim() !== '') lines.push(`Nota: «${tx.note}»`);
  lines.push(`id: ${tx.id}`);

  return {
    text: lines.join('\n'),
    data: { transaction: c.transactionPayload(group, tx) },
  };
}

// ------------------------------------------------------ update_transaction

export async function updateTransaction(
  c: Cuadra,
  input: MovementArgs & { group: string; transaction_id: string },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const author = c.authorFor(group, input.as_member);
  const base = c.findTransaction(group, snapshot.transactions, input.transaction_id);
  const txInput =
    base.kind === 'transfer'
      ? c.validateInput(c.mergeTransfer(group, base, input), group)
      : c.validateInput(
          await c.buildMovement({
            group,
            kind: base.kind,
            args: input,
            base,
            history: snapshot.transactions,
            author,
          }),
          group,
        );
  const tx = await c.client.updateTransaction(group.id, base.id, txInput, author);
  return {
    text: [`Movimiento actualizado en «${group.name}»:`, c.movementSummary(group, tx)].join('\n'),
    data: { transaction: c.transactionPayload(group, tx) },
  };
}

// ------------------------------------------------------ delete_transaction

export async function deleteTransaction(
  c: Cuadra,
  input: { group: string; transaction_id: string; as_member?: string },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const author = c.authorFor(group, input.as_member);
  const tx = c.findTransaction(group, snapshot.transactions, input.transaction_id);
  await c.client.deleteTransaction(group.id, tx.id, author);
  return {
    text: `Borrado de «${group.name}»: ${kindName(tx.kind).toLowerCase()} «${tx.title}» · ${money(tx.amount, tx.currency)} (${tx.date}).`,
    data: { deleted: tx.id },
  };
}

// --------------------------------------------------- duplicate_transaction

export async function duplicateTransaction(
  c: Cuadra,
  input: { group: string; transaction_id: string; title?: string; date?: string; as_member?: string },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const author = c.authorFor(group, input.as_member);
  const base = c.findTransaction(group, snapshot.transactions, input.transaction_id);
  const date = input.date === undefined ? todayISO() : c.requireDate(input.date, 'date');
  const txInput = c.validateInput(
    {
      ...c.inputFromTransaction(base),
      title: (input.title ?? base.title).trim(),
      date,
    },
    group,
  );
  const tx = await c.client.createTransaction(group.id, txInput, author);
  return {
    text: [`Copia apuntada en «${group.name}»:`, c.movementSummary(group, tx)].join('\n'),
    data: { transaction: c.transactionPayload(group, tx), copiedFrom: base.id },
  };
}

// --------------------------------------------------------- set_recurrence

export async function setRecurrence(
  c: Cuadra,
  input: { group: string; transaction_id: string; repeat?: RepeatInput; as_member?: string },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const author = c.authorFor(group, input.as_member);
  const base = c.findTransaction(group, snapshot.transactions, input.transaction_id);
  if (base.kind === 'transfer') {
    throw new ToolError('Un pago no se puede repetir: solo gastos e ingresos.');
  }
  const recurrence = input.repeat === undefined ? null : c.buildRecurrence(input.repeat);
  const txInput = c.validateInput({ ...c.inputFromTransaction(base), recurrence }, group);
  const tx = await c.client.updateTransaction(group.id, base.id, txInput, author);
  return {
    text:
      recurrence === null
        ? `«${tx.title}» ya no se repite en «${group.name}».`
        : `«${tx.title}» se repite en «${group.name}»: ${recurrenceLabel(recurrence)}.`,
    data: { transaction: c.transactionPayload(group, tx) },
  };
}

// ---------------------------------------------------------------- settle_up

export interface SettleUpInput {
  group: string;
  record?: boolean;
  only?: { from?: string; to?: string };
  as_member?: string;
  /** Date of the transfers written with record (CLI --fecha). */
  date?: string;
  /** Sentence that tells how to record them (each surface names its own switch). */
  hint?: string;
}

export async function settleUp(c: Cuadra, input: SettleUpInput): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const author = c.authorFor(group, input.as_member);
  const names = memberNames(group);
  const today = todayISO();
  const planned = settlementPlan(group, activeTransactions(snapshot.transactions, today));
  const toPayment = (debt: Debt): Record<string, unknown> => ({
    from: debt.from,
    fromName: nameOf(names, debt.from),
    to: debt.to,
    toName: nameOf(names, debt.to),
    amount: debt.amount,
    text: `${nameOf(names, debt.from)} → ${nameOf(names, debt.to)}: ${money(debt.amount, group.currency)}`,
  });

  let debts = planned;
  if (input.only !== undefined) {
    const fromId = input.only.from === undefined ? null : resolveMember(group, input.only.from).id;
    const toId = input.only.to === undefined ? null : resolveMember(group, input.only.to).id;
    if (fromId === null && toId === null) {
      throw new ToolError('only necesita from (quien paga) o to (quien cobra).');
    }
    debts = planned.filter(
      (debt) => (fromId === null || debt.from === fromId) && (toId === null || debt.to === toId),
    );
    if (debts.length === 0) {
      throw new ToolError(
        [
          'No hay ningún pago sugerido que encaje con eso.',
          ...(planned.length === 0
            ? ['No hay deudas pendientes.']
            : ['Los pagos sugeridos son:', ...debtsLines(group, planned)]),
        ].join('\n'),
      );
    }
  }

  const payments = debts.map(toPayment);

  if (planned.length === 0) {
    return {
      text: `Todo cuadrado en «${group.name}»: nadie debe nada.`,
      data: { groupId: group.id, currency: group.currency, payments: [], recorded: [] },
    };
  }

  if (input.record !== true) {
    return {
      text: [
        `Para saldar «${group.name}» hacen falta ${debts.length} ${debts.length === 1 ? 'pago' : 'pagos'}:`,
        ...debtsLines(group, debts),
        '',
        input.hint ?? 'Llámame otra vez con record=true para apuntarlos tal cual.',
      ].join('\n'),
      data: { groupId: group.id, currency: group.currency, payments, recorded: [] },
    };
  }

  const recorded: Transaction[] = [];
  for (const debt of debts) {
    const txInput = c.validateInput(
      c.buildTransfer({ group, amount: debt.amount, from: debt.from, to: debt.to, date: input.date }),
      group,
    );
    recorded.push(await c.client.createTransaction(group.id, txInput, author));
  }

  const after = await c.client.getGroup(group.id);
  const remaining = settlementPlan(after.group, activeTransactions(after.transactions, today));
  const lines = [
    `Apuntados ${recorded.length} ${recorded.length === 1 ? 'pago' : 'pagos'} en «${group.name}»:`,
    ...recorded.map(
      (tx) =>
        `· ${tx.payers.length > 0 ? nameOf(names, tx.payers[0].memberId) : '?'} → ${tx.split.parts.length > 0 ? nameOf(names, tx.split.parts[0].memberId) : '?'}: ${money(tx.amount, group.currency)}`,
    ),
    '',
    remaining.length === 0
      ? 'Ahora todos los saldos están a cero.'
      : `Quedan ${remaining.length} pagos pendientes: ${remaining
          .map((debt) => `${nameOf(names, debt.from)} → ${nameOf(names, debt.to)}: ${money(debt.amount, group.currency)}`)
          .join(', ')}`,
  ];
  return {
    text: lines.join('\n'),
    data: {
      groupId: group.id,
      currency: group.currency,
      payments,
      recorded: recorded.map((tx) => c.transactionPayload(group, tx)),
      remaining: remaining.map(toPayment),
    },
  };
}

// ------------------------------------------------------------ who_pays_next

export async function whoPaysNextOp(c: Cuadra, input: { group: string }): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const active = activeTransactions(snapshot.transactions, todayISO());
  const balances = computeBalances(group, active);
  const nextId = whoPaysNext(group, balances);
  const debts = settlementPlan(group, active);
  const names = memberNames(group);
  if (nextId === null) {
    return {
      text: `Nadie debe nada en «${group.name}»: no hay siguiente pago.`,
      data: { groupId: group.id, whoPaysNext: null },
    };
  }
  const net = balances.find((balance) => balance.memberId === nextId)?.net ?? 0;
  const payments = debts
    .filter((debt) => debt.from === nextId)
    .map((debt) => ({
      to: debt.to,
      toName: nameOf(names, debt.to),
      amount: debt.amount,
      text: `${nameOf(names, debt.to)}: ${money(debt.amount, group.currency)}`,
    }));
  const lines = [
    `Le toca pagar a ${nameOf(names, nextId)}: debe ${money(-net, group.currency)} en «${group.name}».`,
  ];
  if (payments.length === 0) {
    lines.push('Con la simplificación actual no tiene un pago directo asignado.');
  } else {
    for (const payment of payments) lines.push(`· a ${payment.toName}: ${money(payment.amount, group.currency)}`);
  }
  return {
    text: lines.join('\n'),
    data: {
      groupId: group.id,
      whoPaysNext: {
        memberId: nextId,
        name: nameOf(names, nextId),
        net,
        owes: money(-net, group.currency),
        payments,
      },
    },
  };
}

// ------------------------------------------------------------- get_activity

export async function getActivity(
  c: Cuadra,
  input: { group: string; limit?: number; before?: string },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const page = await c.client.getActivity(group.id, input.limit ?? 25, input.before);
  const names = memberNames(group);
  const items = page.items.map((item) => ({
    id: item.id,
    at: item.at,
    kind: item.kind,
    authorId: item.authorId,
    authorName: item.authorId === null ? null : nameOf(names, item.authorId),
    targetId: item.targetId,
    summary: item.summary,
  }));
  if (items.length === 0) {
    return {
      text: `«${group.name}» no tiene actividad todavía.`,
      data: { groupId: group.id, items: [], next: null },
    };
  }
  const lines = [`Actividad de «${group.name}» (${items.length}):`];
  for (const item of items) {
    const when = item.at.slice(0, 16).replace('T', ' ');
    const who = item.authorName === null ? '' : `${item.authorName} `;
    lines.push(`· ${when} · ${who}${item.summary}`);
  }
  if (page.next !== null) lines.push('', `Hay más: pide otra página con before=${page.next}.`);
  return {
    text: lines.join('\n'),
    data: { groupId: group.id, items, next: page.next },
  };
}

// -------------------------------------------------------------------- remind

export interface RemindInput {
  group: string;
  from?: string;
  to?: string;
  all?: boolean;
  as_member?: string;
}

export async function remind(c: Cuadra, input: RemindInput): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const names = memberNames(group);
  const debts = settlementPlan(group, activeTransactions(snapshot.transactions, todayISO()));
  if (debts.length === 0) {
    return {
      text: `No hay deudas pendientes en «${group.name}»: no hay a quién recordar nada.`,
      data: { groupId: group.id, reminders: [] },
    };
  }
  const fromId = input.from === undefined ? null : resolveMember(group, input.from).id;
  const toId = input.to === undefined ? null : resolveMember(group, input.to).id;
  let targets = debts;
  if (input.all !== true) {
    if (fromId === null && toId === null) {
      throw new ToolError('Dime a quién recordar: from (quien debe), to (quien cobra) o all: true.');
    }
    targets = debts.filter(
      (debt) => (fromId === null || debt.from === fromId) && (toId === null || debt.to === toId),
    );
    if (targets.length === 0) {
      throw new ToolError(
        [
          'No hay ninguna deuda pendiente que encaje con eso.',
          'Las pendientes son:',
          ...debtsLines(group, debts),
        ].join('\n'),
      );
    }
  }

  const reminders: Record<string, unknown>[] = [];
  const failed: { text: string }[] = [];
  for (const debt of targets) {
    const text = reminderText(group, debt);
    try {
      await c.client.nudge(group.id, { from: debt.to, to: debt.from, amount: debt.amount });
      reminders.push({
        from: debt.from,
        fromName: nameOf(names, debt.from),
        to: debt.to,
        toName: nameOf(names, debt.to),
        amount: debt.amount,
        amountText: money(debt.amount, group.currency),
        reminderText: text,
      });
    } catch (error) {
      const reason =
        error instanceof CuadraApiError
          ? error.describe()
          : error instanceof Error
            ? error.message
            : String(error);
      failed.push({ text: `No pude recordar a ${nameOf(names, debt.from)}: ${reason}` });
    }
  }

  const lines = [`Recordatorios enviados (${reminders.length}):`];
  for (const reminder of reminders) {
    lines.push(
      `· a ${String(reminder.fromName)} por ${String(reminder.amountText)} → «${String(reminder.reminderText)}»`,
    );
  }
  for (const item of failed) lines.push(`· ${item.text}`);
  lines.push('', 'Copia el texto que te sirva y pégalo en WhatsApp si prefieres avisar a mano.');
  return {
    text: lines.join('\n'),
    data: {
      groupId: group.id,
      reminders,
      failed: failed.map((item) => item.text),
    },
  };
}

// --------------------------------------------------------------------- stats

function statsData(
  c: Cuadra,
  group: Group,
  stats: GroupStats,
  filter: Record<string, unknown> | null,
): OpResult {
  const rendered = c.renderStats(group, stats);
  return {
    text: rendered.lines.join('\n'),
    data: filter === null ? rendered.payload : { ...rendered.payload, filter },
  };
}

export async function groupStatsOp(c: Cuadra, input: { group: string }): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const stats = groupStats(group, activeTransactions(snapshot.transactions, todayISO()));
  return statsData(c, group, stats, null);
}

export async function statsOp(
  c: Cuadra,
  input: { group: string; from?: string; to?: string; member?: string },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const from = input.from === undefined ? undefined : c.requireDate(input.from, 'from');
  const to = input.to === undefined ? undefined : c.requireDate(input.to, 'to');
  if (from !== undefined && to !== undefined && from > to) {
    throw new ToolError(`El rango no tiene sentido: from (${from}) es posterior a to (${to}).`);
  }
  const memberId = input.member === undefined ? undefined : resolveMember(group, input.member).id;
  const stats = filteredStats(group, activeTransactions(snapshot.transactions, todayISO()), {
    from,
    to,
    memberId,
  });
  return statsData(c, group, stats, {
    from: from ?? null,
    to: to ?? null,
    memberId: memberId ?? null,
  });
}

// --------------------------------------------------------------- export_csv

export async function exportCsv(c: Cuadra, input: { group: string }): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const csv = await c.client.exportCsv(group.id);
  return {
    text: csv,
    data: {
      groupId: group.id,
      groupName: group.name,
      filename: `${group.name}.csv`,
      rows: snapshot.transactions.length,
      csv,
    },
  };
}

// -------------------------------------------------------------- export_xlsx

export async function exportXlsx(
  c: Cuadra,
  input: { group: string; path?: string },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  if (!c.localFiles) {
    throw new ToolError(
      'Con el servidor MCP por HTTP no puedo escribir archivos en tu equipo: ' +
        'usa export_csv, o descarga el Excel desde la app.',
    );
  }
  const bytes = await c.client.exportXlsx(group.id);
  const target =
    input.path === undefined || input.path.trim() === ''
      ? join(process.cwd(), `${c.safeFileName(group.name)}.xlsx`)
      : input.path.trim();
  if (!target.toLowerCase().endsWith('.xlsx')) {
    throw new ToolError(`La ruta «${target}» tiene que acabar en .xlsx.`);
  }
  try {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  } catch (error) {
    throw new ToolError(
      `No pude escribir «${target}»: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return {
    text: `Excel de «${group.name}» guardado en ${target} (${bytes.length} bytes).`,
    data: {
      groupId: group.id,
      groupName: group.name,
      path: target,
      filename: basename(target),
      bytes: bytes.length,
    },
  };
}
