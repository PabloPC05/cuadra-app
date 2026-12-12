// The Cuadra object every operation shares: the HTTP client, the registry of known groups,
// name resolution and the helpers that build and render movements.
//
// Nothing here knows about MCP or about argv: `mcp/server.ts` wraps these in tools and
// `cli/` wraps them in commands.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { GroupSnapshot, ServerGroupSummary } from '../shared/api.ts';
import {
  categoryInfo,
  currencyInfo,
  defaultSplit,
  guessCategory,
  isISODate,
  isScheduled,
  recurrenceLabel,
  simplifyDebts,
  splitAmount,
  splitFromItems,
  suggestedRate,
  toGroupCents,
  todayISO,
  validateTransaction,
} from '../shared/domain.ts';
import type { GroupStats } from '../shared/domain.ts';
import type {
  Cents,
  CurrencyCode,
  Debt,
  Group,
  Itemization,
  Member,
  Payer,
  RatesTable,
  Recurrence,
  RecurrenceFreq,
  Split,
  SplitPart,
  Ticket,
  TicketStatus,
  Transaction,
  TransactionInput,
} from '../shared/types.ts';
import { CATEGORIES } from '../shared/types.ts';
import { CuadraApiError, CuadraClient } from './client.ts';
import { ToolError } from './errors.ts';
import type { AmountInput } from './money.ts';
import { parseAmount, parseNumberInput, parseSignedAmount } from './money.ts';
import type { GroupRegistry } from './registry.ts';
import { normalize, resolveGroupId, resolveMember } from './resolve.ts';
import {
  clip,
  kindLabel,
  memberNames,
  money,
  nameOf,
  shortDate,
  signedMoney,
  splitLabel,
} from './texts.ts';
import { readUploadFile } from './uploads.ts';

/** What every operation answers: a Spanish text, its machine-readable twin, images to see. */
export interface OpResult {
  /** Human text: one or more lines, as the MCP shows them. */
  text: string;
  /** Same data, structured (structuredContent in MCP, --json in the CLI). */
  data: unknown;
  /** Files the caller has to look at (a receipt photo). */
  images?: { mimeType: string; data: string }[];
}

/** "Cada mes", "cada 2 semanas hasta junio": the shape the callers send. */
export interface RepeatInput {
  /** day, week, month, year (día/semana/mes/año also accepted). */
  every: string;
  interval?: number;
  until?: string;
}

/** One payer: a member reference and what they put in. */
export interface PayerInput {
  member: string;
  amount: AmountInput;
}

/** One line of a receipt ("por artículos"): what it is, what it cost, who had it. */
export interface ItemInput {
  title: string;
  amount: AmountInput;
  members: string[];
}

/** Everything a movement can be told, for add_expense / add_income / update_transaction. */
export interface MovementArgs {
  title?: string;
  amount?: AmountInput;
  currency?: string;
  rate?: AmountInput;
  date?: string;
  category?: string;
  note?: string;
  paid_by?: string | PayerInput[];
  split_between?: string[];
  split_mode?: 'equal' | 'exact' | 'shares' | 'percent';
  split_values?: Record<string, AmountInput>;
  repeat?: RepeatInput;
  items?: ItemInput[];
  tax?: AmountInput;
  tip?: AmountInput;
  receipt_paths?: string[];
  as_member?: string;
}

/** Who is "yo" in a group: the author header value, or undefined. */
export type Author = string | undefined;

export interface CuadraOptions {
  /** Base URL of the API, e.g. http://localhost:8787 */
  baseUrl: string;
  registry: GroupRegistry;
  /** `CUADRA_TOKEN` (shared/api.ts "SERVER KEY"): owner of every group. */
  serverKey?: string;
  /**
   * Whether this process can read and write files of the machine it runs on
   * (receipt paths, export xlsx, Splitwise CSV). false for the remote HTTP transport.
   */
  localFiles?: boolean;
  /** Public origin for share links; defaults to the API URL. */
  origin?: string;
  /** true = record writes instead of sending them (--simular). */
  dryRun?: boolean;
}

/** Image types the model can look at; HEIC and PDF get a URL instead. */
export const TICKET_IMAGE_TYPES: readonly string[] = ['image/jpeg', 'image/png', 'image/webp'];
export const MAX_TICKET_IMAGE_BYTES = 5 * 1024 * 1024;

export class Cuadra {
  readonly client: CuadraClient;
  readonly registry: GroupRegistry;
  readonly origin: string;
  readonly localFiles: boolean;

  constructor(options: CuadraOptions) {
    this.client = new CuadraClient(options.baseUrl, {
      ...(options.serverKey === undefined ? {} : { serverKey: options.serverKey }),
      ...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }),
    });
    this.registry = options.registry;
    this.origin = (options.origin ?? options.baseUrl).replace(/\/+$/, '').replace(/\/api$/, '');
    this.localFiles = options.localFiles ?? true;
  }

  // ------------------------------------------------------------------ groups

  /** Every group of the server (server key only; the token mode answers 401). */
  async serverGroups(): Promise<ServerGroupSummary[]> {
    return this.client.listServerGroups();
  }

  /**
   * The group id behind a name, id or link. With the server key the names come from
   * GET /api/groups (all groups, by internal id); without it, from the local registry.
   */
  async resolveGroup(reference: string): Promise<string> {
    if (this.client.usesServerKey) {
      const summaries = await this.serverGroups();
      return resolveGroupId(
        reference,
        summaries.map((summary) => ({ id: summary.id, name: summary.name })),
      );
    }
    return resolveGroupId(reference, this.registry.list());
  }

  /** Snapshot of a group, remembering its name (and forgetting it when it is gone). */
  async fetchGroup(reference: string): Promise<GroupSnapshot> {
    const groupId = await this.resolveGroup(reference);
    let snapshot: GroupSnapshot;
    try {
      snapshot = await this.client.getGroup(groupId);
    } catch (error) {
      if (error instanceof CuadraApiError && error.notFound) this.registry.remove(groupId);
      throw error;
    }
    this.registry.upsert({ id: snapshot.group.id, name: snapshot.group.name });
    return snapshot;
  }

  /** "cuadra://g/<token>": the app deep link and the code to paste. */
  linkFor(token: string): string {
    return `cuadra://g/${token}`;
  }

  /** Member this device is in the group (set_me / `cuadra yo`), if any. */
  me(groupId: string): Author {
    return this.registry.me(groupId);
  }

  /** X-Cuadra-Author for a write: an explicit as_member wins over set_me. */
  authorFor(group: Group, asMember: string | undefined): Author {
    if (asMember !== undefined && asMember.trim() !== '') return resolveMember(group, asMember).id;
    return this.registry.me(group.id);
  }

  // ------------------------------------------------------------------ inputs

  /** A filter date, which has to be AAAA-MM-DD. */
  requireDate(value: string, field: string): string {
    const text = value.trim();
    if (!isISODate(text)) {
      throw new ToolError(`El filtro ${field} debe ser una fecha AAAA-MM-DD (he recibido «${value}»).`);
    }
    return text;
  }

  /** Validates a TransactionInput, turning the API rules into one readable message. */
  validateInput(input: TransactionInput, group: Group): TransactionInput {
    const errors = validateTransaction(input, group);
    if (errors.length > 0) {
      throw new ToolError(
        ['No se ha guardado el movimiento:', ...errors.map((message) => `· ${message}`)].join('\n'),
      );
    }
    return input;
  }

  /** Category key from what the caller sent, or guessed from the title. */
  resolveCategory(
    group: Group,
    value: string | undefined,
    title: string,
    history: Transaction[],
  ): string {
    const text = (value ?? '').trim();
    if (text !== '') {
      const wanted = normalize(text);
      const all = [...CATEGORIES, ...(group.customCategories ?? [])];
      const found =
        all.find((category) => normalize(category.key) === wanted) ??
        all.find((category) => normalize(category.label) === wanted) ??
        all.find((category) => category.emoji === text);
      return found ? found.key : 'other';
    }
    return guessCategory(title, history) ?? 'other';
  }

  /** Rate to the group currency: explicit, fixed in the group, or live from /api/rates. */
  async rateFor(
    group: Group,
    currency: CurrencyCode,
    explicit: AmountInput | undefined,
  ): Promise<number> {
    if (currency === group.currency) return 1;
    if (explicit !== undefined) {
      const parsed = parseNumberInput(explicit, 'el tipo de cambio');
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new ToolError('El tipo de cambio (rate) tiene que ser mayor que 0.');
      }
      return parsed;
    }
    const fixed = group.fixedRates?.[currency];
    if (typeof fixed === 'number' && Number.isFinite(fixed) && fixed > 0) return fixed;

    let table: RatesTable | null = null;
    let reason = '';
    try {
      table = await this.client.getRates(group.currency);
    } catch (error) {
      reason = error instanceof CuadraApiError ? error.describe() : String(error);
    }
    const live = table === null ? null : suggestedRate(group, currency, table);
    if (live !== null && Number.isFinite(live) && live > 0) return live;

    const why =
      reason === ''
        ? `no tengo el cambio de ${currency}`
        : `no pude consultar los tipos de cambio (${reason})`;
    throw new ToolError(
      `El grupo lleva las cuentas en ${group.currency} y ${why}. ` +
        `Dime el tipo de cambio: rate (1 ${currency} = rate ${group.currency}).`,
    );
  }

  /** "Cada 2 semanas hasta el 3 jun 2026" -> Recurrence, or null. */
  buildRecurrence(repeat: RepeatInput | undefined): Recurrence | null {
    if (repeat === undefined) return null;
    const units: Record<string, RecurrenceFreq> = {
      day: 'day',
      days: 'day',
      dia: 'day',
      dias: 'day',
      week: 'week',
      weeks: 'week',
      semana: 'week',
      semanas: 'week',
      month: 'month',
      months: 'month',
      mes: 'month',
      meses: 'month',
      year: 'year',
      years: 'year',
      ano: 'year',
      anos: 'year',
    };
    const freq = units[normalize(repeat.every ?? '')];
    if (freq === undefined) {
      throw new ToolError(
        `«${repeat.every}» no es una periodicidad válida: usa day, week, month o year.`,
      );
    }
    const interval = repeat.interval === undefined ? 1 : Math.trunc(Number(repeat.interval));
    if (!Number.isFinite(interval) || interval < 1 || interval > 365) {
      throw new ToolError('El intervalo de repetición tiene que ser un número entero entre 1 y 365.');
    }
    const until = repeat.until === undefined ? null : this.requireDate(repeat.until, 'until');
    return { freq, interval, until };
  }

  /** Receipt lines + tax + tip -> the itemisation, its total and its exact split. */
  buildItemization(
    group: Group,
    items: ItemInput[],
    tax: AmountInput | undefined,
    tip: AmountInput | undefined,
    currency: CurrencyCode,
  ): { itemization: Itemization; amount: Cents; split: Split } {
    const lines = items.map((item) => {
      const amount = parseAmount(item.amount, currency, `el importe de «${item.title}»`);
      const memberIds = [
        ...new Set(item.members.map((reference) => resolveMember(group, reference).id)),
      ];
      return { title: item.title.trim(), amount, memberIds };
    });
    const itemization: Itemization = {
      items: lines,
      tax: tax === undefined ? 0 : Math.max(0, parseSignedAmount(tax, currency, 'los impuestos')),
      tip: tip === undefined ? 0 : Math.max(0, parseSignedAmount(tip, currency, 'la propina')),
    };
    try {
      const computed = splitFromItems(itemization);
      return { itemization, amount: computed.amount, split: computed.split };
    } catch (error) {
      throw new ToolError(error instanceof Error ? error.message : String(error));
    }
  }

  /** Uploads the receipt paths as attachments of the group; ids in order. */
  async uploadReceipts(
    group: Group,
    paths: string[] | undefined,
    author: Author,
    current: number,
  ): Promise<string[]> {
    const list = paths ?? [];
    if (list.length === 0) return [];
    if (!this.localFiles) {
      throw new ToolError(
        'Con el servidor MCP por HTTP no puedo leer archivos de tu equipo: ' +
          'sube el ticket desde la app de Cuadra y edítalo allí.',
      );
    }
    if (current + list.length > 10) {
      throw new ToolError(
        `Un movimiento admite como máximo 10 tickets y ya tiene ${current}: quita alguno.`,
      );
    }
    const ids: string[] = [];
    for (const path of list) {
      const file = readUploadFile(path);
      const attachment = await this.client.uploadAttachment(group.id, file.bytes, file.contentType, author);
      ids.push(attachment.id);
    }
    return ids;
  }

  /** Creates one transfer per debt, with the given title ("Saldo importado"). */
  async recordDebtTransfers(params: {
    group: Group;
    debts: Debt[];
    title: string;
    date: string;
    author: Author;
    note: string;
  }): Promise<Transaction[]> {
    const created: Transaction[] = [];
    for (const debt of params.debts) {
      if (debt.amount <= 0) continue;
      const input = this.validateInput(
        this.buildTransfer({
          group: params.group,
          amount: debt.amount,
          from: debt.from,
          to: debt.to,
          date: params.date,
          title: params.title,
          note: params.note,
        }),
        params.group,
      );
      created.push(await this.client.createTransaction(params.group.id, input, params.author));
    }
    return created;
  }

  /**
   * Creates one "Saldo importado" transfer per debt that the given nets imply.
   * A transfer adds its amount to the payer's balance and subtracts it from the receiver's,
   * so to reach the given nets from an empty group the creditor pays and the debtor
   * receives: the imported movement stands for "this is what the creditor covered".
   */
  recordBalanceTransfers(params: {
    group: Group;
    nets: { memberId: string; net: Cents }[];
    title: string;
    date: string;
    author: Author;
    note: string;
  }): Promise<Transaction[]> {
    const debts = simplifyDebts(params.nets).map((debt) => ({
      from: debt.to,
      to: debt.from,
      amount: debt.amount,
    }));
    return this.recordDebtTransfers({ ...params, debts });
  }

  /** A stored movement back into the body the API takes (for copies and edits). */
  inputFromTransaction(base: Transaction): TransactionInput {
    return {
      kind: base.kind,
      title: base.title,
      category: base.category,
      amount: base.amount,
      currency: base.currency,
      rate: base.rate,
      date: base.date,
      payers: base.payers,
      split: base.split,
      note: base.note,
      receipts: base.receipts,
      recurrence: base.recurrence,
      itemization: base.itemization,
    };
  }

  /** {member: amount} -> the nets (cents, signed) plus the payload for the result. */
  parseBalances(
    group: Group,
    balances: Record<string, AmountInput>,
    field: string,
  ): { nets: { memberId: string; net: Cents }[]; payload: Record<string, number> } {
    const entries = Object.entries(balances ?? {});
    const seen = new Set<string>();
    const nets: { memberId: string; net: Cents }[] = [];
    const payload: Record<string, number> = {};
    for (const [reference, raw] of entries) {
      const member = resolveMember(group, reference);
      if (seen.has(member.id)) {
        throw new ToolError(`«${member.name}» aparece dos veces en ${field}.`);
      }
      seen.add(member.id);
      const net = parseSignedAmount(raw, group.currency, `el saldo de ${member.name}`);
      nets.push({ memberId: member.id, net });
      payload[member.id] = net;
    }
    return { nets, payload };
  }

  /** Name that can be a file name in any system. */
  safeFileName(name: string): string {
    const cleaned = name.replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim();
    return cleaned === '' ? 'cuadra' : cleaned;
  }

  /** Writes bytes to `target` (creating its folder), or throws a ToolError. */
  writeFile(target: string, bytes: Uint8Array): void {
    try {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    } catch (error) {
      throw new ToolError(
        `No pude escribir «${target}»: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Reads a local text file (a Splitwise CSV), or throws a ToolError. */
  readTextFile(target: string): string {
    try {
      return readFileSync(target, 'utf8');
    } catch {
      throw new ToolError(`No puedo leer «${target}»: comprueba la ruta y los permisos.`);
    }
  }

  // ------------------------------------------------------------------ stats

  /** Text + structuredContent of a GroupStats, shared by group_stats and stats. */
  renderStats(group: Group, stats: GroupStats): { lines: string[]; payload: Record<string, unknown> } {
    const names = memberNames(group);
    const lines = [
      `Resumen de «${group.name}» (${group.currency})`,
      `Total gastado: ${money(stats.total, group.currency)}`,
      '',
      'Por categoría:',
    ];
    if (stats.byCategory.length === 0) lines.push('· (sin gastos)');
    for (const row of stats.byCategory) {
      lines.push(
        `· ${categoryInfo(group, row.category).emoji} ${categoryInfo(group, row.category).label}: ${money(row.amount, group.currency)}`,
      );
    }
    lines.push('', 'Por persona:');
    for (const row of stats.byMember) {
      const net = row.paid - row.share;
      lines.push(
        `· ${nameOf(names, row.memberId)}: pagó ${money(row.paid, group.currency)}, ` +
          `le corresponde ${money(row.share, group.currency)} (saldo ${signedMoney(net, group.currency)})`,
      );
    }
    lines.push('', 'Por mes:');
    if (stats.byMonth.length === 0) lines.push('· (sin gastos)');
    for (const row of stats.byMonth) {
      lines.push(`· ${row.month}: ${money(row.amount, group.currency)}`);
    }
    return {
      lines,
      payload: {
        groupId: group.id,
        currency: group.currency,
        total: stats.total,
        totalText: money(stats.total, group.currency),
        byCategory: stats.byCategory.map((row) => ({
          category: row.category,
          label: categoryInfo(group, row.category).label,
          amount: row.amount,
          text: money(row.amount, group.currency),
        })),
        byMember: stats.byMember.map((row) => ({
          memberId: row.memberId,
          name: nameOf(names, row.memberId),
          paid: row.paid,
          share: row.share,
          net: row.paid - row.share,
        })),
        byMonth: stats.byMonth.map((row) => ({
          month: row.month,
          amount: row.amount,
          text: money(row.amount, group.currency),
        })),
      },
    };
  }

  /** Label of a category key, including the group's own categories. */
  categoryText(group: Group, key: string): string {
    return categoryInfo(group, key).label;
  }

  categoryGlyph(group: Group, key: string): string {
    return categoryInfo(group, key).emoji;
  }

  // -------------------------------------------------------------- movements

  /** Short, human summary of a stored transaction. */
  movementSummary(group: Group, tx: Transaction): string {
    const converted =
      tx.currency === group.currency
        ? ''
        : ` (${money(toGroupCents(tx, group.currency), group.currency)})`;
    const category = tx.kind === 'transfer' ? '' : ` (${this.categoryText(group, tx.category)})`;
    const kindLabel = kindName(tx.kind);
    const lines = [
      `${kindLabel}: ${tx.title}${category} · ${money(tx.amount, tx.currency)}${converted}`,
      `${tx.date}${tx.note.trim() === '' ? '' : ` · nota: «${tx.note}»`}`,
    ];
    if (tx.kind === 'transfer') {
      const names = memberNames(group);
      const from = tx.payers.length > 0 ? nameOf(names, tx.payers[0].memberId) : '?';
      const to = tx.split.parts.length > 0 ? nameOf(names, tx.split.parts[0].memberId) : '?';
      lines.push(`${from} → ${to}`);
    } else {
      const names = memberNames(group);
      const verb = tx.kind === 'income' ? 'lo recibió' : 'pagó';
      const payers = tx.payers
        .map((payer) => `${nameOf(names, payer.memberId)} ${money(payer.amount, tx.currency)}`)
        .join(', ');
      lines.push(`${verb} ${payers}`);
      lines.push(`Reparto ${splitModeLabel(tx.split.mode)}: ${this.splitPartsText(group, tx)}`);
    }
    if (tx.itemization !== null) {
      const extras: string[] = [];
      if (tx.itemization.tax > 0) extras.push(`impuestos ${money(tx.itemization.tax, tx.currency)}`);
      if (tx.itemization.tip > 0) extras.push(`propina ${money(tx.itemization.tip, tx.currency)}`);
      lines.push(
        `Por artículos: ${tx.itemization.items.length} ${tx.itemization.items.length === 1 ? 'línea' : 'líneas'}` +
          (extras.length === 0 ? '' : ` · ${extras.join(' · ')}`),
      );
    }
    if (tx.recurrence !== null) lines.push(`Se repite: ${recurrenceLabel(tx.recurrence)}`);
    if (tx.receipts.length > 0) {
      lines.push(`Tickets: ${tx.receipts.length === 1 ? '1 adjunto' : `${tx.receipts.length} adjuntos`}`);
    }
    if (isScheduled(tx, todayISO())) {
      lines.push(`Programado: no cuenta en los saldos hasta el ${tx.date}.`);
    }
    lines.push(`id: ${tx.id}`);
    return lines.join('\n');
  }

  /** "Ana 15,07 €, Luis 15,07 €" in the transaction currency. */
  splitPartsText(group: Group, tx: Transaction): string {
    const names = memberNames(group);
    const shares = splitAmount(tx.amount, tx.split);
    return tx.split.parts
      .map((part) => `${nameOf(names, part.memberId)} ${money(shares[part.memberId] ?? 0, tx.currency)}`)
      .join(', ');
  }

  transactionPayload(group: Group, tx: Transaction): Record<string, unknown> {
    const names = memberNames(group);
    const shares = splitAmount(tx.amount, tx.split);
    const memberRef = (memberId: string | null): Record<string, unknown> | null =>
      memberId === null ? null : { memberId, name: nameOf(names, memberId) };
    return {
      id: tx.id,
      groupId: group.id,
      kind: tx.kind,
      title: tx.title,
      category: tx.category,
      categoryLabel: this.categoryText(group, tx.category),
      amount: tx.amount,
      amountText: money(tx.amount, tx.currency),
      amountInGroupCurrency: toGroupCents(tx, group.currency),
      currency: tx.currency,
      rate: tx.rate,
      date: tx.date,
      scheduled: isScheduled(tx, todayISO()),
      note: tx.note,
      payers: tx.payers.map((payer) => ({
        memberId: payer.memberId,
        name: nameOf(names, payer.memberId),
        amount: payer.amount,
      })),
      split: {
        mode: tx.split.mode,
        parts: tx.split.parts.map((part) => ({
          memberId: part.memberId,
          name: nameOf(names, part.memberId),
          value: part.value,
          amount: shares[part.memberId] ?? 0,
        })),
      },
      receipts: tx.receipts.map((attachmentId) => ({
        id: attachmentId,
        url: this.client.attachmentUrl(group.id, attachmentId),
      })),
      itemization: tx.itemization,
      recurrence: tx.recurrence,
      recurrenceLabel: tx.recurrence === null ? null : recurrenceLabel(tx.recurrence),
      recurringFrom: tx.recurringFrom,
      createdBy: memberRef(tx.createdBy),
      updatedBy: memberRef(tx.updatedBy),
      createdAt: tx.createdAt,
      updatedAt: tx.updatedAt,
    };
  }

  findTransaction(group: Group, transactions: Transaction[], reference: string): Transaction {
    const text = reference.trim();
    const byId = transactions.find((tx) => tx.id === text);
    if (byId) return byId;
    const prefixed = text === '' ? [] : transactions.filter((tx) => tx.id.startsWith(text));
    if (prefixed.length === 1) return prefixed[0];
    if (prefixed.length > 1) {
      throw new ToolError(
        `«${text}» encaja con ${prefixed.length} movimientos de «${group.name}»: usa el id completo.`,
      );
    }
    const available = transactions
      .slice(0, 10)
      .map((tx) => `· ${tx.date} · ${kindName(tx.kind)} · ${tx.title || '(sin título)'} · id ${tx.id}`);
    throw new ToolError(
      [
        `No encuentro el movimiento «${text}» en «${group.name}».`,
        available.length > 0 ? 'Los últimos son:' : 'El grupo no tiene movimientos todavía.',
        ...available,
      ].join('\n'),
    );
  }

  // -------------------------------------------------------- building movements

  defaultSplitMembers(group: Group): Member[] {
    const active = group.members.filter((member) => !member.archived);
    return active.length > 0 ? active : group.members;
  }

  splitValue(
    mode: 'equal' | 'exact' | 'shares' | 'percent',
    raw: AmountInput,
    currency: CurrencyCode,
    name: string,
  ): number {
    if (mode === 'exact') return parseAmount(raw, currency, `la parte de ${name}`);
    if (mode === 'shares') {
      const weight = parseNumberInput(raw, `las partes de ${name}`);
      if (weight < 0) throw new ToolError(`Las partes de ${name} no pueden ser negativas.`);
      return weight;
    }
    if (mode === 'percent') {
      const percent = parseNumberInput(raw, `el porcentaje de ${name}`);
      if (percent < 0) throw new ToolError(`El porcentaje de ${name} no puede ser negativo.`);
      return percent;
    }
    return 1;
  }

  rescaleSplit(group: Group, base: Transaction, amount: Cents): Split {
    const parts = base.split.parts;
    if (parts.length === 0) {
      return {
        mode: 'equal',
        parts: this.defaultSplitMembers(group).map((member) => ({ memberId: member.id, value: 1 })),
      };
    }
    if (base.split.mode === 'equal') {
      return { mode: 'equal', parts: parts.map((part) => ({ memberId: part.memberId, value: 1 })) };
    }
    if (base.split.mode === 'percent' || base.split.mode === 'shares') {
      return {
        mode: base.split.mode,
        parts: parts.map((part) => ({ memberId: part.memberId, value: part.value })),
      };
    }
    // exact: keep the proportions of the old amounts but fit the new total
    const perMember = splitAmount(base.amount, base.split);
    const weights = parts.map((part) => ({
      memberId: part.memberId,
      value: Math.max(0, perMember[part.memberId] ?? 0),
    }));
    const distributed = splitAmount(amount, { mode: 'shares', parts: weights });
    return {
      mode: 'exact',
      parts: weights.map((part) => ({
        memberId: part.memberId,
        value: distributed[part.memberId] ?? 0,
      })),
    };
  }

  rescalePayers(base: Transaction, amount: Cents): Payer[] {
    const totals = new Map<string, Cents>();
    for (const payer of base.payers) {
      totals.set(payer.memberId, (totals.get(payer.memberId) ?? 0) + payer.amount);
    }
    const entries = [...totals.entries()];
    if (entries.length === 0) {
      throw new ToolError('El movimiento no tiene pagadores: dime quién puso el dinero (paid_by).');
    }
    if (entries.length === 1) return [{ memberId: entries[0][0], amount }];
    const weights = entries.map(([memberId, cents]) => ({ memberId, value: cents }));
    const distributed = splitAmount(amount, { mode: 'shares', parts: weights });
    return weights.map((part) => ({
      memberId: part.memberId,
      amount: distributed[part.memberId] ?? 0,
    }));
  }

  buildPayers(params: {
    group: Group;
    payers: string | PayerInput[] | undefined;
    base: Transaction | undefined;
    amount: Cents;
    currency: CurrencyCode;
  }): Payer[] {
    const { group, amount, currency } = params;
    const payers = params.payers;
    if (payers === undefined) {
      if (params.base !== undefined) return this.rescalePayers(params.base, amount);
      throw new ToolError('Falta quién puso el dinero: dime la persona que pagó.');
    }
    if (typeof payers === 'string') {
      const member = resolveMember(group, payers);
      return [{ memberId: member.id, amount }];
    }
    if (payers.length === 0) {
      throw new ToolError('Hace falta al menos una persona que haya pagado.');
    }
    const merged = new Map<string, Cents>();
    for (const payer of payers) {
      if (payer === null || typeof payer !== 'object' || typeof payer.member !== 'string') {
        throw new ToolError('Cada pagador debe tener la forma {member, amount}.');
      }
      const member = resolveMember(group, payer.member);
      if (payer.amount === undefined || payer.amount === null) {
        throw new ToolError(`Falta el importe que puso ${member.name}.`);
      }
      const cents = parseAmount(payer.amount, currency, `lo que puso ${member.name}`);
      merged.set(member.id, (merged.get(member.id) ?? 0) + cents);
    }
    return [...merged.entries()].map(([memberId, cents]) => ({ memberId, amount: cents }));
  }

  buildSplit(params: {
    group: Group;
    args: MovementArgs;
    base: Transaction | undefined;
    amount: Cents;
    currency: CurrencyCode;
  }): Split {
    const { group, args, base, amount, currency } = params;
    const mode = args.split_mode ?? base?.split.mode ?? 'equal';

    if (args.split_values !== undefined) {
      const entries = Object.entries(args.split_values);
      if (entries.length === 0) {
        throw new ToolError(
          'split_values está vacío: dime cuánto (o cuántas partes) le toca a cada persona.',
        );
      }
      const seen = new Set<string>();
      const parts: SplitPart[] = [];
      for (const [reference, raw] of entries) {
        const member = resolveMember(group, reference);
        if (seen.has(member.id)) {
          throw new ToolError(`«${member.name}» aparece dos veces en split_values.`);
        }
        seen.add(member.id);
        parts.push({ memberId: member.id, value: this.splitValue(mode, raw, currency, member.name) });
      }
      return { mode, parts };
    }

    if (mode !== 'equal') {
      if (base !== undefined && args.split_mode === undefined) return this.rescaleSplit(group, base, amount);
      const hint =
        mode === 'exact'
          ? 'los importes de cada persona.'
          : mode === 'percent'
            ? 'los porcentajes de cada persona (tienen que sumar 100).'
            : 'las partes o pesos de cada persona.';
      throw new ToolError(`Con split_mode «${mode}» hace falta split_values con ${hint}`);
    }

    // A new movement without split arguments uses the group defaults: every active
    // member, with their "cuenta como" weight when it is not 1.
    if (args.split_between === undefined && base === undefined) return defaultSplit(group);

    let memberIds: string[];
    if (args.split_between !== undefined) {
      memberIds = args.split_between.map((reference) => resolveMember(group, reference).id);
    } else if (base !== undefined) {
      memberIds = base.split.parts.map((part) => part.memberId);
    } else {
      memberIds = this.defaultSplitMembers(group).map((member) => member.id);
    }
    const unique = [...new Set(memberIds)];
    if (unique.length === 0) {
      throw new ToolError('El reparto necesita al menos una persona.');
    }
    return { mode: 'equal', parts: unique.map((memberId) => ({ memberId, value: 1 })) };
  }

  async buildMovement(params: {
    group: Group;
    kind: 'expense' | 'income';
    args: MovementArgs;
    base?: Transaction;
    history: Transaction[];
    author: Author;
  }): Promise<TransactionInput> {
    const { group, kind, args, base } = params;

    const currency = (args.currency ?? base?.currency ?? group.currency).trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) {
      throw new ToolError(`«${currency}» no es un código de moneda válido (3 letras, por ejemplo EUR).`);
    }

    const reuseRate = base !== undefined && base.currency === currency ? base.rate : undefined;
    const rate = await this.rateFor(group, currency, args.rate ?? reuseRate);

    let amount: Cents;
    let split: Split;
    let itemization: Itemization | null = args.items === undefined ? base?.itemization ?? null : null;

    if (args.items !== undefined) {
      if (
        args.split_between !== undefined ||
        args.split_values !== undefined ||
        args.split_mode !== undefined
      ) {
        throw new ToolError(
          'Con items (por artículos) el reparto sale de las líneas: ' +
            'quita split_mode, split_between y split_values.',
        );
      }
      const built = this.buildItemization(group, args.items, args.tax, args.tip, currency);
      amount = built.amount;
      split = built.split;
      itemization = built.itemization;
      if (args.amount !== undefined) {
        const declared = parseAmount(args.amount, currency, 'el total');
        if (declared !== amount) {
          throw new ToolError(
            `El total no cuadra: los artículos con impuestos y propina suman ` +
              `${money(amount, currency)} y has puesto ${money(declared, currency)}.`,
          );
        }
      }
    } else {
      const parsedAmount =
        args.amount === undefined ? base?.amount : parseAmount(args.amount, currency, 'el total');
      if (parsedAmount === undefined) {
        throw new ToolError('Falta el importe: dime el total (amount) o las líneas del ticket (items).');
      }
      amount = parsedAmount;
      split = this.buildSplit({ group, args, base, amount, currency });
    }

    const title = (args.title ?? base?.title ?? '').trim();
    if (title === '') {
      throw new ToolError('Falta el título: una palabra o dos que digan de qué es el movimiento.');
    }

    const date = (args.date ?? base?.date ?? todayISO()).trim();
    if (!isISODate(date)) {
      throw new ToolError(`La fecha «${date}» no es válida: usa AAAA-MM-DD.`);
    }

    const category =
      base !== undefined && args.category === undefined
        ? base.category
        : this.resolveCategory(group, args.category, title, params.history);

    const uploaded = await this.uploadReceipts(
      group,
      args.receipt_paths,
      params.author,
      base?.receipts.length ?? 0,
    );
    const receipts = [...(base?.receipts ?? []), ...uploaded];
    const recurrence =
      args.repeat === undefined ? base?.recurrence ?? null : this.buildRecurrence(args.repeat);

    return {
      kind,
      title,
      category,
      amount,
      currency,
      rate,
      date,
      payers: this.buildPayers({
        group,
        payers: args.paid_by,
        base,
        amount,
        currency,
      }),
      split,
      note: (args.note ?? base?.note ?? '').trim(),
      receipts,
      recurrence,
      itemization,
    };
  }

  /**
   * Builds, validates and stores one movement. Shared by add_expense, add_income and
   * resolve_ticket so the rules (split, rates, items, categories) live in one place.
   * `receipts` adds attachment ids that are already in the server (the ticket photo).
   */
  async storeMovement(params: {
    group: Group;
    kind: 'expense' | 'income';
    args: MovementArgs;
    history: Transaction[];
    author: Author;
    receipts?: string[];
  }): Promise<Transaction> {
    const input = this.validateInput(
      await this.buildMovement({
        group: params.group,
        kind: params.kind,
        args: params.args,
        history: params.history,
        author: params.author,
      }),
      params.group,
    );
    const extra = params.receipts ?? [];
    if (extra.length > 0) input.receipts = [...new Set([...input.receipts, ...extra])];
    return this.client.createTransaction(params.group.id, input, params.author);
  }

  buildTransfer(params: {
    group: Group;
    amount: Cents;
    from: string;
    to: string;
    date?: string;
    title?: string;
    note?: string;
  }): TransactionInput {
    const { group, amount } = params;
    const from = resolveMember(group, params.from);
    const to = resolveMember(group, params.to);
    if (from.id === to.id) {
      throw new ToolError('Un pago tiene que ser entre dos personas distintas.');
    }
    const date = (params.date ?? todayISO()).trim();
    if (!isISODate(date)) {
      throw new ToolError(`La fecha «${date}» no es válida: usa AAAA-MM-DD.`);
    }
    return {
      kind: 'transfer',
      title: (params.title ?? `Pago de ${from.name} a ${to.name}`).trim(),
      category: 'transfer',
      amount,
      currency: group.currency,
      rate: 1,
      date,
      payers: [{ memberId: from.id, amount }],
      split: { mode: 'exact', parts: [{ memberId: to.id, value: amount }] },
      note: (params.note ?? '').trim(),
      receipts: [],
      recurrence: null,
      itemization: null,
    };
  }

  /** A payment cannot be split: only amount, date, title and note are editable. */
  mergeTransfer(group: Group, base: Transaction, args: MovementArgs): TransactionInput {
    if (
      args.paid_by !== undefined ||
      args.split_between !== undefined ||
      args.split_values !== undefined ||
      args.split_mode !== undefined
    ) {
      throw new ToolError(
        'Un pago no se reparte entre varias personas: cambia solo el importe, la fecha o la nota, ' +
          'o bórralo y crea otro con add_payment.',
      );
    }
    const amount =
      args.amount === undefined
        ? base.amount
        : parseAmount(args.amount, group.currency, 'el importe del pago');
    const date = (args.date ?? base.date).trim();
    if (!isISODate(date)) {
      throw new ToolError(`La fecha «${date}» no es válida: usa AAAA-MM-DD.`);
    }
    const payer = base.payers[0];
    const receiver = base.split.parts[0];
    return {
      kind: 'transfer',
      title: (args.title ?? base.title).trim(),
      category: 'transfer',
      amount,
      currency: group.currency,
      rate: 1,
      date,
      payers: payer === undefined ? [] : [{ memberId: payer.memberId, amount }],
      split:
        receiver === undefined
          ? { mode: 'exact', parts: [] }
          : { mode: 'exact', parts: [{ memberId: receiver.memberId, value: amount }] },
      note: (args.note ?? base.note ?? '').trim(),
      receipts: base.receipts,
      recurrence: base.recurrence,
      itemization: null,
    };
  }

  // ------------------------------------------------------------------ tickets

  /** Cents as the decimal string parseAmount reads (4470 EUR -> "44.70"). */
  amountText(cents: Cents | null, currency: CurrencyCode): string {
    if (cents === null) return '0';
    const digits = currencyInfo(currency).digits;
    if (digits === 0) return String(cents);
    const unit = 10 ** digits;
    const absolute = Math.abs(cents);
    const fraction = String(absolute % unit).padStart(digits, '0');
    return `${cents < 0 ? '-' : ''}${Math.trunc(absolute / unit)}.${fraction}`;
  }

  ticketStatusLabel(status: TicketStatus): string {
    if (status === 'done') return 'apuntado como gasto';
    if (status === 'discarded') return 'descartado';
    return 'pendiente';
  }

  /** Plural for the header of list_tickets. */
  ticketStatusPlural(status: TicketStatus | 'all'): string {
    if (status === 'all') return 'del buzón';
    if (status === 'done') return 'apuntados como gasto';
    if (status === 'discarded') return 'descartados';
    return 'pendientes';
  }

  /** The ticket of the group by id or unique prefix, in any state. */
  async findTicket(group: Group, reference: string): Promise<Ticket> {
    const text = reference.trim();
    if (text === '') throw new ToolError('Dime el id del ticket.');
    const tickets = await this.client.listTickets(group.id, 'all');
    const byId = tickets.find((ticket) => ticket.id === text);
    if (byId) return byId;
    const prefixed = tickets.filter((ticket) => ticket.id.startsWith(text));
    if (prefixed.length === 1) return prefixed[0];
    if (prefixed.length > 1) {
      throw new ToolError(
        `«${text}» encaja con ${prefixed.length} tickets de «${group.name}»: usa el id completo.`,
      );
    }
    const available = tickets.slice(0, 10).map((ticket) => this.ticketLine(group, ticket));
    throw new ToolError(
      [
        `No encuentro el ticket «${text}» en «${group.name}».`,
        available.length > 0 ? 'Los últimos son:' : 'El buzón está vacío.',
        ...available,
      ].join('\n'),
    );
  }

  /** One line of the inbox: what it is, where, when, who uploaded it. */
  ticketLine(group: Group | null, ticket: Ticket): string {
    const parts: string[] = [];
    parts.push(ticket.amount === null ? 'importe por leer' : money(ticket.amount, ticket.currency));
    const merchant = clip(ticket.merchant, 80);
    const nif = ticket.qr === null ? null : ticket.qr.nif;
    if (merchant !== '' && nif !== null) parts.push(`${merchant} (NIF ${nif})`);
    else if (merchant !== '') parts.push(merchant);
    else if (nif !== null) parts.push(`NIF ${nif}`);
    if (ticket.date !== null) parts.push(shortDate(ticket.date));
    if (ticket.attachmentId !== null) parts.push('con foto');
    const uploader =
      group === null || ticket.createdBy === null
        ? null
        : memberNames(group).get(ticket.createdBy) ?? null;
    if (uploader !== null) parts.push(`lo subió ${clip(uploader, 80)}`);
    const suggestion =
      ticket.suggestion === null
        ? ''
        : ` · sugerencia: «${clip(ticket.suggestion.title, 80)}» (${clip(ticket.suggestion.category, 80)})`;
    const who = group === null ? '' : `«${group.name}»: `;
    return `· ${who}${parts.join(' · ')}${suggestion} · id ${ticket.id}`;
  }

  ticketPayload(group: Group | null, ticket: Ticket): Record<string, unknown> {
    const uploader =
      group === null || ticket.createdBy === null
        ? null
        : { memberId: ticket.createdBy, name: memberNames(group).get(ticket.createdBy) ?? null };
    return {
      id: ticket.id,
      groupId: ticket.groupId,
      groupName: group === null ? null : group.name,
      status: ticket.status,
      amount: ticket.amount,
      amountText: ticket.amount === null ? null : this.amountText(ticket.amount, ticket.currency),
      currency: ticket.currency,
      date: ticket.date,
      merchant: ticket.merchant,
      nif: ticket.qr === null ? null : ticket.qr.nif,
      numserie: ticket.qr === null ? null : ticket.qr.numserie,
      verifiable: ticket.qr === null ? null : ticket.qr.verifiable,
      qrUrl: ticket.qr === null ? null : ticket.qr.url,
      note: ticket.note,
      suggestion: ticket.suggestion,
      hasAttachment: ticket.attachmentId !== null,
      attachmentUrl:
        ticket.attachmentId === null
          ? null
          : this.client.attachmentUrl(ticket.groupId, ticket.attachmentId),
      uploadedBy: uploader,
      transactionId: ticket.transactionId,
      createdAt: ticket.createdAt,
      updatedAt: ticket.updatedAt,
    };
  }

  /** Title for the expense: what the last ticket of that shop became, the shop, or the id. */
  defaultTicketTitle(ticket: Ticket): string {
    const suggested = ticket.suggestion === null ? '' : ticket.suggestion.title.trim();
    if (suggested !== '') return suggested;
    const merchant = ticket.merchant.trim();
    if (merchant !== '') return merchant;
    if (ticket.qr !== null) return `Ticket ${ticket.qr.numserie}`.trim();
    return 'Ticket';
  }
}

// The two labels live in texts/ so every surface says the same thing; here they keep the
// names the operations use.
export const kindName = kindLabel;
export const splitModeLabel = splitLabel;
