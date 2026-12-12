// Editor for one movement, shared by the "new", "duplicate" and "edit" routes. One form
// covers expenses, incomes and payments: amount (with a calculator), currency and exchange
// rate, tickets, title, category, date (future = scheduled), payers, split — by hand,
// proportional or by receipt items — and repetition. Amounts are parsed to integer cents
// with the shared domain and previewed with splitAmount/splitFromItems, so what is on
// screen is what the server stores.

import { Stack, router } from 'expo-router';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Switch, View } from 'react-native';

import { AmountField } from './AmountField';
import { CategoryChips } from './CategoryChips';
import { CurrencyPicker } from './CurrencyPicker';
import { DateField } from './DateField';
import { ItemizationSection, createItemDraft, type ItemDraft, type ItemSuggestion } from './ItemizationSection';
import { MemberPicker } from './MemberPicker';
import { MemberRow } from './MemberRow';
import { RateSection, type RateSource } from './RateSection';
import { ReceiptsSection } from './ReceiptsSection';
import { RecurrenceField, type RecurrenceDraft } from './RecurrenceField';
import { Segmented } from './Segmented';
import { amountCents, decimalText, expressionHint, plainText, plural, toAmountText } from './utils';
import {
  AppText,
  Banner,
  Button,
  EmptyState,
  HeaderButton,
  Icon,
  Row,
  ScrollScreen,
  Section,
  TextField,
} from '@/components/ui';
import { ApiError } from '@/lib/api';
import { longDate } from '@/lib/dates';
import {
  defaultSplit,
  formatMoney,
  guessCategory,
  randomId,
  splitAmount,
  splitFromItems,
  suggestedRate,
  toGroupCents,
  todayISO,
  validateTransaction,
  type Cents,
  type CurrencyCode,
  type Group,
  type Itemization,
  type Member,
  type Payer,
  type PriceMemory,
  type ReceiptItem,
  type Recurrence,
  type Split,
  type SplitMode,
  type SplitPart,
  type Ticket,
  type Transaction,
  type TransactionInput,
  type TransactionKind,
} from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { isLocalId, LOCAL_ID_PREFIX } from '@/lib/outbox';
import { useGroup, useStore } from '@/lib/store';
import { subscribeTicketFill, takeTicketFill, type TicketFill } from '@/lib/ticketScan';
import { MIN_TOUCH, SCREEN_MARGIN, spacing, typography, useTheme } from '@/theme';

// ---------------------------------------------------------------------------- state

interface FormState {
  kind: TransactionKind;
  amountText: string;
  currency: CurrencyCode;
  rateText: string;
  title: string;
  category: string;
  date: string;
  note: string;
  /** Payment: who gives the money and who receives it. */
  fromId: string;
  toId: string;
  /** Expense / income: the single payer, or one entry per payer amount. */
  singlePayerId: string;
  multiPayer: boolean;
  payerTexts: Record<string, string>;
  /** Reparto: "Iguales" keeps a list of members, the other modes keep their amounts. */
  splitMode: SplitMode;
  equalMembers: string[];
  splitTexts: Record<string, string>;
  /** Attachment ids of the ticket photos. */
  receipts: string[];
  /** "Repetir": none, or every N days/weeks/months/years until a date. */
  recurrenceFreq: RecurrenceDraft['freq'];
  recurrenceInterval: number;
  recurrenceUntil: string | null;
  /** "Por artículos": the exact split comes from the receipt lines. */
  byItems: boolean;
  items: ItemDraft[];
  taxText: string;
  tipText: string;
}

const EMPTY_FORM: FormState = {
  kind: 'expense',
  amountText: '',
  currency: 'EUR',
  rateText: '1',
  title: '',
  category: 'food',
  date: '',
  note: '',
  fromId: '',
  toId: '',
  singlePayerId: '',
  multiPayer: false,
  payerTexts: {},
  splitMode: 'equal',
  equalMembers: [],
  splitTexts: {},
  receipts: [],
  recurrenceFreq: 'none',
  recurrenceInterval: 1,
  recurrenceUntil: null,
  byItems: false,
  items: [],
  taxText: '',
  tipText: '',
};

const KIND_OPTIONS: readonly { kind: TransactionKind; label: string }[] = [
  { kind: 'expense', label: 'Gasto' },
  { kind: 'income', label: 'Ingreso' },
  { kind: 'transfer', label: 'Pago' },
];

const KIND_NOUN: Record<TransactionKind, string> = { expense: 'gasto', income: 'ingreso', transfer: 'pago' };

const MODE_OPTIONS: readonly { mode: SplitMode; label: string }[] = [
  { mode: 'equal', label: 'Iguales' },
  { mode: 'exact', label: 'Importes' },
  { mode: 'shares', label: 'Partes' },
  { mode: 'percent', label: '%' },
];

const SETTLE_MESSAGE = 'Se guardará cuando vuelva la conexión.';

/** Options the routes pass as query params to prefill a new movement. */
export interface TransactionEditorOptions {
  /** Copy the fields of this transaction, dated today, without receipts nor repetition. */
  duplicate?: string;
  /** Member who paid it. */
  payer?: string;
  kind?: TransactionKind;
  /** Payment: who pays, who receives and how much. */
  from?: string;
  to?: string;
  amount?: string;
  /** Ticket of the inbox ("Bandeja de tickets") that this movement files. */
  ticket?: string;
}

// ---------------------------------------------------------------------------- helpers

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return [error.message, ...error.details].join('\n');
  return 'Inténtalo de nuevo.';
}

function safeValidate(input: TransactionInput, group: Group): string[] {
  try {
    return validateTransaction(input, group);
  } catch {
    return [];
  }
}

/** Active members plus archived ones that still take part in this form. */
function visibleMembersOf(group: Group, form: FormState): Member[] {
  const referenced = new Set<string>([
    form.singlePayerId,
    form.fromId,
    form.toId,
    ...form.equalMembers,
    ...form.items.flatMap((item) => item.memberIds),
  ]);
  for (const [memberId, text] of Object.entries(form.splitTexts)) {
    if (text.trim() !== '') referenced.add(memberId);
  }
  for (const [memberId, text] of Object.entries(form.payerTexts)) {
    if (text.trim() !== '') referenced.add(memberId);
  }
  return group.members.filter((member) => !member.archived || referenced.has(member.id));
}

/** Who takes part in the reparto: the listed members, or everyone with an amount. */
function includedMembersOf(form: FormState, visibleMembers: Member[]): string[] {
  if (form.splitMode === 'equal') return form.equalMembers.filter((id) => visibleMembers.some((m) => m.id === id));
  return visibleMembers.filter((member) => (form.splitTexts[member.id] ?? '').trim() !== '').map((member) => member.id);
}

function splitPartsOf(form: FormState, included: string[]): SplitPart[] {
  return included.map((memberId) => {
    if (form.splitMode === 'equal') return { memberId, value: 1 };
    const text = form.splitTexts[memberId] ?? '';
    if (form.splitMode === 'exact') return { memberId, value: amountCents(text, form.currency) ?? 0 };
    return { memberId, value: decimalValue(text) };
  });
}

/** Shares and percentages are plain numbers, written with a comma or a dot ("2", "12,5"). */
function decimalValue(text: string): number {
  const clean = text.trim().replace(/\s/g, '').replace(',', '.');
  if (clean === '' || !/^\d*\.?\d*$/.test(clean)) return 0;
  const value = Number(clean);
  return Number.isFinite(value) ? value : 0;
}

function payersOf(form: FormState, visibleMembers: Member[], amount: Cents | null): Payer[] {
  if (form.multiPayer) {
    return visibleMembers
      .filter((member) => (form.payerTexts[member.id] ?? '').trim() !== '')
      .map((member) => ({
        memberId: member.id,
        amount: amountCents(form.payerTexts[member.id] ?? '', form.currency) ?? 0,
      }));
  }
  if (!form.singlePayerId) return [];
  return [{ memberId: form.singlePayerId, amount: amount ?? 0 }];
}

/** Equal division in the transaction currency, as editable text. */
function equalAmountTexts(ids: string[], total: Cents, currency: CurrencyCode): Record<string, string> {
  const texts: Record<string, string> = {};
  if (ids.length === 0) return texts;
  let shares: Record<string, Cents> = {};
  if (total > 0) {
    try {
      shares = splitAmount(total, { mode: 'equal', parts: ids.map((memberId) => ({ memberId, value: 1 })) });
    } catch {
      shares = {};
    }
  }
  for (const memberId of ids) texts[memberId] = shares[memberId] === undefined ? '' : toAmountText(shares[memberId], currency);
  return texts;
}

/** Percentages that add up to 100, as editable text. */
function percentTexts(ids: string[]): Record<string, string> {
  const texts: Record<string, string> = {};
  const count = Math.max(1, ids.length);
  const each = Math.round((100 / count) * 100) / 100;
  ids.forEach((memberId, index) => {
    const value = index === 0 ? Math.round((100 - each * (count - 1)) * 100) / 100 : each;
    texts[memberId] = decimalText(value);
  });
  return texts;
}

/** The group's default reparto as form fields (mode "equal", or "shares" with the weights). */
function defaultSplitFields(group: Group): Pick<FormState, 'splitMode' | 'equalMembers' | 'splitTexts'> {
  const base = defaultSplit(group);
  return {
    splitMode: base.mode,
    equalMembers: base.parts.map((part) => part.memberId),
    splitTexts:
      base.mode === 'shares'
        ? Object.fromEntries(base.parts.map((part) => [part.memberId, decimalText(part.value)]))
        : {},
  };
}

/** Itemisation draft -> domain value, with the first problem in Spanish or null. */
function buildItemization(
  items: ItemDraft[],
  taxText: string,
  tipText: string,
  currency: CurrencyCode,
): { itemization: Itemization | null; error: string | null } {
  // A line with neither concept nor amount is not part of the ticket, even if it has people.
  const filled = items.filter((item) => item.title.trim() !== '' || item.amountText.trim() !== '');
  if (filled.length === 0) return { itemization: null, error: 'Añade al menos un producto del ticket.' };

  const built: ReceiptItem[] = [];
  for (const item of filled) {
    const amount = amountCents(item.amountText, currency);
    if (amount === null || amount <= 0) return { itemization: null, error: 'Cada producto necesita un importe mayor que 0.' };
    if (item.memberIds.length === 0) return { itemization: null, error: 'Cada producto necesita al menos una persona.' };
    built.push({ title: item.title.trim(), amount, memberIds: [...new Set(item.memberIds)] });
  }

  const tax = taxText.trim() === '' ? 0 : amountCents(taxText, currency);
  if (tax === null) return { itemization: null, error: 'Los impuestos deben ser un importe.' };
  const tip = tipText.trim() === '' ? 0 : amountCents(tipText, currency);
  if (tip === null) return { itemization: null, error: 'La propina debe ser un importe.' };

  return { itemization: { items: built, tax, tip }, error: null };
}

function splitOfItems(itemization: Itemization | null): { amount: Cents; split: Split } | null {
  if (!itemization) return null;
  try {
    return splitFromItems(itemization);
  } catch {
    return null;
  }
}

/** A split is worth previewing only when its numbers mean something (review fix). */
function previewable(form: FormState, parts: SplitPart[]): boolean {
  if (parts.length === 0) return false;
  if (form.splitMode === 'shares') return parts.some((part) => part.value > 0);
  if (form.splitMode === 'percent') {
    return Math.abs(parts.reduce((sum, part) => sum + part.value, 0) - 100) <= 0.01;
  }
  return true;
}

/**
 * Per-member preview in the group currency: the converted total is distributed with the
 * shares of the transaction currency, so the labels add up to the "≈ total" (review fix).
 */
function convertedShares(
  preview: Record<string, Cents>,
  amount: Cents | null,
  currency: CurrencyCode,
  rate: number,
  groupCurrency: CurrencyCode,
): Record<string, Cents> | null {
  if (currency === groupCurrency) return null;
  const entries = Object.entries(preview);
  if (amount === null || amount <= 0 || rate <= 0 || entries.length === 0) return null;
  if (!entries.some(([, cents]) => cents > 0)) return null;
  try {
    const total = toGroupCents({ amount, currency, rate }, groupCurrency);
    return splitAmount(total, {
      mode: 'shares',
      parts: entries.map(([memberId, cents]) => ({ memberId, value: cents })),
    });
  } catch {
    return null;
  }
}

function buildRecurrence(form: FormState): Recurrence | null {
  if (form.recurrenceFreq === 'none') return null;
  return { freq: form.recurrenceFreq, interval: form.recurrenceInterval, until: form.recurrenceUntil };
}

/** Fields of a ticket of the inbox: amount, currency, date, shop and category. */
function withTicket(
  base: FormState,
  group: Group,
  ticket: Ticket | null,
  history: Pick<Transaction, 'title' | 'category' | 'kind'>[],
): FormState {
  if (!ticket) return base;
  const title = ticket.suggestion?.title || ticket.merchant.trim();
  const guessed = ticket.suggestion?.category ? null : title === '' ? null : guessCategory(title, history);
  const category = ticket.suggestion?.category || guessed;
  const next: FormState = {
    ...base,
    date: ticket.date ?? base.date,
    receipts: ticket.attachmentId ? [ticket.attachmentId] : base.receipts,
  };
  if (ticket.amount !== null && ticket.amount > 0) {
    next.amountText = toAmountText(ticket.amount, ticket.currency);
    next.currency = ticket.currency;
  }
  if (title !== '') next.title = title;
  if (category) next.category = category;
  return next;
}

function newForm(
  group: Group,
  meId: string | undefined,
  options: TransactionEditorOptions | undefined,
  ticket: Ticket | null,
  history: Pick<Transaction, 'title' | 'category' | 'kind'>[],
): FormState {
  const active = group.members.filter((member) => !member.archived);
  const mine = active.find((member) => member.id === meId) ?? null;
  const payer = options?.payer && group.members.some((member) => member.id === options.payer)
    ? options.payer
    : mine?.id ?? active[0]?.id ?? '';
  const other = active.find((member) => member.id !== payer)?.id ?? '';
  const kind = options?.kind ?? 'expense';

  const base: FormState = {
    ...EMPTY_FORM,
    kind,
    currency: group.currency,
    rateText: '1',
    date: todayISO(),
    category: kind === 'transfer' ? 'transfer' : 'food',
    singlePayerId: kind === 'transfer' ? '' : payer,
    fromId: payer,
    toId: other,
    ...defaultSplitFields(group),
  };
  return withOptions(withTicket(base, group, ticket, history), group, options);
}

/** Applies the route params of a new movement (kind, payer, payment endpoints, amount). */
function withOptions(base: FormState, group: Group, options: TransactionEditorOptions | undefined): FormState {
  if (!options) return base;
  let next = base;

  if (options.kind && options.kind !== next.kind) {
    next = { ...next, kind: options.kind, category: options.kind === 'transfer' ? 'transfer' : next.category };
  }

  if (next.kind === 'transfer') {
    const from = options.from && group.members.some((member) => member.id === options.from) ? options.from : next.fromId;
    const to = options.to && group.members.some((member) => member.id === options.to) ? options.to : next.toId;
    next = { ...next, fromId: from, toId: to, currency: group.currency, rateText: '1' };
    const amount = options.amount ? amountCents(options.amount, next.currency) : null;
    if (amount !== null && amount > 0) next = { ...next, amountText: toAmountText(amount, next.currency) };
    return next;
  }

  if (options.payer && group.members.some((member) => member.id === options.payer)) {
    next = { ...next, singlePayerId: options.payer, multiPayer: false, payerTexts: {} };
  }
  return next;
}

/** Form fields of an existing movement; `duplicate` copies it into today's new one. */
function formFromTransaction(tx: Transaction, duplicate: boolean): FormState {
  return {
    kind: tx.kind,
    amountText: toAmountText(tx.amount, tx.currency),
    currency: tx.currency,
    rateText: decimalText(tx.rate),
    title: tx.title,
    category: tx.category,
    date: duplicate ? todayISO() : tx.date,
    note: tx.note,
    fromId: tx.kind === 'transfer' ? tx.payers[0]?.memberId ?? '' : '',
    toId: tx.kind === 'transfer' ? tx.split.parts[0]?.memberId ?? '' : '',
    singlePayerId: tx.kind === 'transfer' ? '' : tx.payers[0]?.memberId ?? '',
    multiPayer: tx.kind !== 'transfer' && tx.payers.length > 1,
    payerTexts: Object.fromEntries(tx.payers.map((payer) => [payer.memberId, toAmountText(payer.amount, tx.currency)])),
    splitMode: tx.split.mode,
    equalMembers: tx.split.parts.map((part) => part.memberId),
    splitTexts: Object.fromEntries(
      tx.split.parts.map((part) => [
        part.memberId,
        tx.split.mode === 'exact' ? toAmountText(part.value, tx.currency) : decimalText(part.value),
      ]),
    ),
    receipts: duplicate ? [] : [...(tx.receipts ?? [])],
    recurrenceFreq: duplicate ? 'none' : tx.recurrence?.freq ?? 'none',
    recurrenceInterval: duplicate ? 1 : tx.recurrence?.interval ?? 1,
    recurrenceUntil: duplicate || !tx.recurrence ? null : tx.recurrence.until,
    byItems: Boolean(tx.itemization),
    items: tx.itemization
      ? tx.itemization.items.map((item, index) =>
          createItemDraft([...item.memberIds], item.title, toAmountText(item.amount, tx.currency)),
        )
      : [],
    taxText: tx.itemization && tx.itemization.tax > 0 ? toAmountText(tx.itemization.tax, tx.currency) : '',
    tipText: tx.itemization && tx.itemization.tip > 0 ? toAmountText(tx.itemization.tip, tx.currency) : '',
  };
}

// ---------------------------------------------------------------------------- screen

export function TransactionEditor({
  gid,
  tid,
  options,
}: {
  gid: string;
  tid?: string;
  options?: TransactionEditorOptions;
}) {
  const { dark, colors } = useTheme();
  const { outbox, api } = useStore();
  const {
    group,
    transactions,
    meId,
    loading,
    notFound,
    offline,
    readOnly,
    archived,
    error: groupError,
    categories,
    refresh,
    addTransaction,
    updateTransaction,
    deleteTransaction,
    updateGroup,
    uploadAttachment,
    attachmentUrl,
    getRates,
    tickets,
    resolveTicket,
    refreshTickets,
  } = useGroup(gid, { live: false });

  const editing = Boolean(tid);
  const duplicateId = options?.duplicate ?? '';
  const ticketId = editing ? '' : options?.ticket ?? '';
  const needsLookup = editing || duplicateId !== '';

  const existing = useMemo(
    () => (tid ? transactions.find((transaction) => transaction.id === tid) ?? null : null),
    [tid, transactions],
  );
  const source = useMemo(
    () =>
      existing ??
      (duplicateId ? transactions.find((transaction) => transaction.id === duplicateId) ?? null : null),
    [existing, duplicateId, transactions],
  );
  /** The inbox ticket this movement files, once the inbox has it. */
  const ticket = useMemo(
    () => (ticketId === '' ? null : tickets.find((entry) => entry.id === ticketId) ?? null),
    [ticketId, tickets],
  );

  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [initialForm, setInitialForm] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [serverErrors, setServerErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [currencyOpen, setCurrencyOpen] = useState(false);
  const [memberPicker, setMemberPicker] = useState<'from' | 'to' | null>(null);
  const [lookupFinished, setLookupFinished] = useState(!needsLookup);
  const [ticketLookupFinished, setTicketLookupFinished] = useState(ticketId === '');
  const [categoryTouched, setCategoryTouched] = useState(false);
  const [liveRate, setLiveRate] = useState<number | null>(null);
  const [rateLoading, setRateLoading] = useState(false);
  const [rateFailed, setRateFailed] = useState(false);
  const [useForward, setUseForward] = useState(false);
  /** What the group paid last time for the typed concept (purchase memory). */
  const [priceMemory, setPriceMemory] = useState<PriceMemory | null>(null);
  /** Who usually shares each receipt line, learnt from past itemised expenses. */
  const [itemParticipation, setItemParticipation] = useState<Record<string, ItemSuggestion>>({});

  const rateTouched = useRef(true);
  // A long press on a member also ends with onPress on some platforms: ignore that one.
  const longPressedAt = useRef(0);
  const groupRef = useRef(group);
  groupRef.current = group;

  const update = (patch: Partial<FormState>) => setForm((current) => ({ ...current, ...patch }));

  // The modal can be opened from a link, before the group screen has loaded the data.
  const fetchedGroup = useRef(false);
  useEffect(() => {
    if (group || loading || notFound || fetchedGroup.current) return;
    fetchedGroup.current = true;
    void refresh();
  }, [group, loading, notFound, refresh]);

  // Edit / duplicate: the snapshot may be stale and the movement may be gone.
  const startedLookup = useRef(false);
  useEffect(() => {
    if (!needsLookup || source) {
      if (needsLookup) setLookupFinished(true);
      return;
    }
    if (!group || startedLookup.current) return;
    startedLookup.current = true;
    void refresh().finally(() => setLookupFinished(true));
  }, [needsLookup, source, group, refresh]);

  // Opening from the inbox: the pending tickets may not be loaded yet (deep link).
  const startedTicketLookup = useRef(false);
  useEffect(() => {
    if (ticketId === '' || ticket) {
      if (ticketId !== '') setTicketLookupFinished(true);
      return;
    }
    if (!group || startedTicketLookup.current) return;
    startedTicketLookup.current = true;
    void refreshTickets().finally(() => setTicketLookupFinished(true));
  }, [ticketId, ticket, group, refreshTickets]);

  // Prefill once: the group screen underneath keeps polling, so the snapshot changes.
  const prefilled = useRef(false);
  useEffect(() => {
    if (!group || prefilled.current) return;
    if (needsLookup && !source) return;
    if (ticketId !== '' && !ticket && !ticketLookupFinished) return;
    prefilled.current = true;

    const next = source
      ? formFromTransaction(source, !editing)
      : newForm(group, meId, options, ticket, transactions);
    rateTouched.current = Boolean(source);
    setCategoryTouched(Boolean(source) || next.kind === 'transfer' || Boolean(ticket?.suggestion?.category));
    setForm(next);
    setInitialForm(JSON.stringify(next));
    setReady(true);
  }, [group, source, needsLookup, editing, meId, options, ticket, ticketId, ticketLookupFinished, transactions]);

  // ------------------------------------------------------------------ derived values

  const groupCurrency = group?.currency ?? form.currency;
  const isTransfer = form.kind === 'transfer';
  const typedRate = form.currency === groupCurrency ? 1 : parseRate(form.rateText);
  const rate = typedRate !== null && typedRate > 0 ? typedRate : 0;
  const canConvert = form.currency === groupCurrency || rate > 0;

  const itemizationDraft = form.byItems
    ? buildItemization(form.items, form.taxText, form.tipText, form.currency)
    : null;
  const itemsSplit = splitOfItems(itemizationDraft ? itemizationDraft.itemization : null);
  const typedAmount = amountCents(form.amountText, form.currency);
  const amount = form.byItems ? itemsSplit?.amount ?? null : typedAmount;

  const visibleMembers = group ? visibleMembersOf(group, form) : [];
  const activeMemberCount = group ? group.members.filter((member) => !member.archived).length : 0;
  const included = includedMembersOf(form, visibleMembers);
  const manualParts = splitPartsOf(form, included);
  const splitParts = form.byItems && itemsSplit ? itemsSplit.split.parts : manualParts;
  const payerList = payersOf(form, visibleMembers, amount);

  let preview: Record<string, Cents> = {};
  if (amount !== null && amount > 0 && canConvert && splitParts.length > 0) {
    if (form.byItems) {
      if (itemsSplit) {
        preview = Object.fromEntries(itemsSplit.split.parts.map((part) => [part.memberId, part.value]));
      }
    } else if (previewable(form, manualParts)) {
      try {
        preview = splitAmount(amount, { mode: form.splitMode, parts: manualParts });
      } catch {
        preview = {};
      }
    }
  }

  const groupShares = convertedShares(preview, amount, form.currency, rate, groupCurrency);

  const shareLabel = (memberId: string): string | null => {
    if (form.currency === groupCurrency) {
      const share = preview[memberId];
      return share === undefined ? null : formatMoney(share, groupCurrency);
    }
    const convertedShare = groupShares ? groupShares[memberId] : undefined;
    return convertedShare === undefined ? null : formatMoney(convertedShare, groupCurrency);
  };

  const converted =
    amount !== null && amount > 0 && canConvert && form.currency !== groupCurrency
      ? `≈ ${formatMoney(toGroupCents({ amount, currency: form.currency, rate }, groupCurrency), groupCurrency)}`
      : null;

  const payerDifference = (amount ?? 0) - payerList.reduce((sum, payer) => sum + payer.amount, 0);
  const splitSum = manualParts.reduce((sum, part) => sum + part.value, 0);

  let remainingText: string | null = null;
  let remainingSeverity: 'warning' | 'negative' = 'warning';
  if (!isTransfer && !form.byItems) {
    if (form.splitMode === 'exact' && amount !== null) {
      const difference = amount - splitSum;
      if (difference !== 0) {
        remainingText =
          difference > 0
            ? `Falta por asignar ${formatMoney(difference, form.currency)}`
            : `Sobran ${formatMoney(-difference, form.currency)}`;
        remainingSeverity = difference > 0 ? 'warning' : 'negative';
      }
    } else if (form.splitMode === 'percent') {
      const difference = Math.round((100 - splitSum) * 100) / 100;
      if (Math.abs(difference) > 0.005) {
        remainingText =
          difference > 0 ? `Falta por asignar ${decimalText(difference)} %` : `Sobran ${decimalText(-difference)} %`;
        remainingSeverity = difference > 0 ? 'warning' : 'negative';
      }
    } else if (form.splitMode === 'shares' && splitSum <= 0) {
      remainingText = 'Falta por repartir';
    } else if (form.splitMode === 'equal' && included.length === 0) {
      remainingText = 'Falta por repartir';
    }
  }

  const simpleSplit = group ? defaultSplit(group) : null;
  const currentSplitParts: SplitPart[] =
    form.splitMode === 'equal'
      ? form.equalMembers.map((memberId) => ({ memberId, value: 1 }))
      : included.map((memberId) => ({
          memberId,
          value: form.splitMode === 'shares' ? decimalValue(form.splitTexts[memberId] ?? '') : 0,
        }));
  const isSimpleSplit =
    !form.byItems &&
    simpleSplit !== null &&
    form.splitMode === simpleSplit.mode &&
    splitKey(currentSplitParts, form.splitMode) === splitKey(simpleSplit.parts, simpleSplit.mode);

  const locked = !group || readOnly || archived || notFound;
  const editable = !locked;
  const dirty = initialForm !== null && JSON.stringify(form) !== initialForm;
  const transferComplete = !isTransfer || (!!form.fromId && !!form.toId && form.fromId !== form.toId);
  const itemizationOk = !form.byItems || (itemsSplit !== null && !itemizationDraft?.error);
  // "Guardar" waits for an amount and, in a payment, both people. Everything else is
  // reported inline after the first attempt, so the user always gets a reason.
  const canSave =
    editable && !saving && amount !== null && amount > 0 && transferComplete && itemizationOk;
  const heading = `${editing ? 'Editar' : duplicateId ? 'Duplicar' : 'Nuevo'} ${KIND_NOUN[form.kind]}`;
  const scheduled = form.date !== '' && form.date > todayISO();

  const memberName = (memberId: string): string =>
    group?.members.find((member) => member.id === memberId)?.name ?? 'Elegir';

  // The suggestion of the day for the currency, once per currency change.
  const fixedRate = group && form.currency !== groupCurrency ? group.fixedRates?.[form.currency] : undefined;
  useEffect(() => {
    if (!group) return;
    if (form.currency === groupCurrency) {
      setLiveRate(null);
      setRateLoading(false);
      setRateFailed(false);
      return;
    }
    if (typeof fixedRate === 'number' && fixedRate > 0) {
      setLiveRate(null);
      setRateLoading(false);
      setRateFailed(false);
      return;
    }
    let cancelled = false;
    setRateLoading(true);
    setRateFailed(false);
    void getRates(form.currency).then((table) => {
      if (cancelled) return;
      const current = groupRef.current;
      const suggested = current ? suggestedRate(current, form.currency, table) : null;
      setLiveRate(suggested);
      setRateLoading(false);
      setRateFailed(suggested === null || suggested <= 0);
      if (suggested !== null && suggested > 0 && !rateTouched.current) {
        setForm((state) =>
          state.currency === form.currency ? { ...state, rateText: decimalText(suggested) } : state,
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [form.currency, groupCurrency, fixedRate, getRates]);

  const rateSource: RateSource =
    typeof fixedRate === 'number' && fixedRate > 0
      ? 'fixed'
      : rateLoading
        ? 'loading'
        : liveRate !== null && Math.abs(liveRate - rate) < 1e-9
          ? 'live'
          : 'manual';

  // Category guessed from the title until the user picks one by hand.
  useEffect(() => {
    if (!ready || categoryTouched || form.kind === 'transfer') return;
    const guessed = guessCategory(form.title, transactions);
    if (!guessed || guessed === form.category) return;
    if (!categories.some((category) => category.key === guessed)) return;
    setForm((current) => (current.category === guessed ? current : { ...current, category: guessed }));
  }, [ready, categoryTouched, form.title, form.kind, form.category, transactions, categories]);

  // Values read by the scanner in "mode=fill" (see ticketScan.ts): amount, date and shop.
  useEffect(() => {
    const apply = (fill: TicketFill) => {
      haptics.success();
      setAttempted(false);
      setCategoryTouched(false);
      // The rate is suggested again for the currency the QR comes in.
      rateTouched.current = false;
      setForm((current) => ({
        ...current,
        currency: fill.currency,
        rateText: fill.currency === groupCurrency ? '1' : current.rateText,
        amountText: toAmountText(fill.amount, fill.currency),
        date: fill.date,
        title: current.title.trim() === '' ? fill.merchant : current.title,
      }));
    };
    const unsubscribe = subscribeTicketFill(apply);
    const parked = takeTicketFill();
    if (parked) apply(parked);
    return unsubscribe;
  }, [groupCurrency]);

  // Purchase memory: the price of the last time, while the concept is written and the
  // amount is still empty. Debounced and silent: it is a hint, not a form field.
  const memoryTitle = form.title.trim();
  const memoryAmountEmpty = form.amountText.trim() === '';
  useEffect(() => {
    if (!ready || !group || isTransfer || memoryTitle.length < 2 || !memoryAmountEmpty) {
      setPriceMemory(null);
      return undefined;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void api
        .memoryPrices(gid, memoryTitle)
        .then((list) => {
          if (cancelled) return;
          setPriceMemory(list.find((entry) => entry.count > 0) ?? null);
        })
        .catch(() => {
          if (!cancelled) setPriceMemory(null);
        });
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [api, gid, ready, group, isTransfer, memoryTitle, memoryAmountEmpty]);

  // Itemised: who usually shares each line ("Pollo → Marta, Irene, Dani y Ana · 80%").
  const itemTitlesKey = form.items.map((item) => `${item.title.trim()}|${item.amountText}`).join('§');
  useEffect(() => {
    if (!ready || !group || !form.byItems) {
      setItemParticipation({});
      return undefined;
    }
    const lines = form.items.filter((item) => item.title.trim().length >= 2);
    if (lines.length === 0) {
      setItemParticipation({});
      return undefined;
    }
    let cancelled = false;
    const currencyCode = form.currency;
    const timer = setTimeout(() => {
      void api
        .suggest(gid, {
          items: lines.map((item) => ({
            title: item.title.trim(),
            amount: amountCents(item.amountText, currencyCode) ?? undefined,
          })),
        })
        .then((result) => {
          if (cancelled) return;
          const next: Record<string, ItemSuggestion> = {};
          for (const item of lines) {
            const entry =
              result.items.find((candidate) => candidate.title.trim().toLowerCase() === item.title.trim().toLowerCase()) ??
              result.items[lines.indexOf(item)] ??
              null;
            const pattern = entry?.patterns?.[0];
            if (!pattern || pattern.probability <= 0 || pattern.memberIds.length === 0) continue;
            const names = pattern.memberIds
              .map((memberId) => group.members.find((member) => member.id === memberId)?.name ?? '')
              .filter((name) => name !== '');
            if (names.length === 0) continue;
            next[item.id] = {
              label: `${item.title.trim()} → ${names.join(', ')} · ${Math.round(pattern.probability * 100)}%`,
              memberIds: [...pattern.memberIds],
            };
          }
          setItemParticipation(next);
        })
        .catch(() => {
          if (!cancelled) setItemParticipation({});
        });
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // itemTitlesKey stands for the lines: the array identity changes on every keystroke.
  }, [api, gid, ready, group, form.byItems, form.currency, itemTitlesKey]);

  // ------------------------------------------------------------------------ handlers

  function close() {
    if (router.canGoBack()) router.back();
    else router.replace(`/g/${gid}`);
  }

  /** Reads the QR of a ticket and fills amount, date and shop without using the inbox. */
  function scanTicket() {
    if (!editable) return;
    haptics.selection();
    router.push(`/g/${gid}/ticket-scan?mode=fill`);
  }

  function requestCancel() {
    if (!dirty) {
      close();
      return;
    }
    Alert.alert('¿Descartar los cambios?', 'Se perderá lo que has escrito.', [
      { text: 'Seguir editando', style: 'cancel' },
      { text: 'Descartar', style: 'destructive', onPress: close },
    ]);
  }

  function buildInput(): TransactionInput | null {
    if (!group) return null;
    const total = amount ?? 0;
    const recurrence = isTransfer ? null : buildRecurrence(form);
    const itemization = form.byItems ? itemizationDraft?.itemization ?? null : null;

    if (isTransfer) {
      return {
        kind: 'transfer',
        title: 'Pago',
        category: 'transfer',
        amount: total,
        currency: form.currency,
        rate: form.currency === groupCurrency ? 1 : rate,
        date: form.date,
        payers: [{ memberId: form.fromId, amount: total }],
        split: { mode: 'exact', parts: [{ memberId: form.toId, value: total }] },
        note: form.note.trim(),
        receipts: form.receipts,
        recurrence: null,
        itemization: null,
      };
    }

    return {
      kind: form.kind,
      title: form.title.trim(),
      category: form.category,
      amount: total,
      currency: form.currency,
      rate: form.currency === groupCurrency ? 1 : rate,
      date: form.date,
      payers: payerList,
      split: form.byItems && itemsSplit ? itemsSplit.split : { mode: form.splitMode, parts: manualParts },
      note: form.note.trim(),
      receipts: form.receipts,
      recurrence,
      itemization,
    };
  }

  function queueOffline(input: TransactionInput): void {
    const at = new Date().toISOString();
    if (tid) outbox.enqueue({ kind: 'update', gid, tid, input, at });
    else outbox.enqueue({ kind: 'create', gid, localId: `${LOCAL_ID_PREFIX}${randomId(8)}`, input, at });
    haptics.warning();
    Alert.alert('Sin conexión', SETTLE_MESSAGE, [{ text: 'Entendido', onPress: close }]);
  }

  async function onSave() {
    if (!group || saving || !editable) return;
    setAttempted(true);
    setServerErrors([]);
    const input = buildInput();
    if (!input) return;
    if (safeValidate(input, group).length > 0) {
      haptics.error();
      return;
    }

    setSaving(true);
    try {
      const saved = tid ? await updateTransaction(tid, input) : await addTransaction(input);
      // The ticket leaves the inbox with the movement that resolved it. A queued movement
      // (offline) has no server id yet: the ticket stays pending until it is sent.
      if (ticketId !== '' && !tid && !isLocalId(saved.id)) {
        void resolveTicket(ticketId, saved.id).catch(() => undefined);
      }
      if (form.currency !== groupCurrency && useForward && rate > 0) {
        try {
          await updateGroup({ fixedRates: { ...(group.fixedRates ?? {}), [form.currency]: rate } });
        } catch {
          // The movement is saved; remembering the rate is best effort.
        }
      }
      haptics.success();
      close();
    } catch (error) {
      if (error instanceof ApiError && error.network) {
        queueOffline(input);
        return;
      }
      haptics.error();
      const apiError = error instanceof ApiError ? error : null;
      const details =
        apiError && apiError.details.length > 0
          ? apiError.details
          : [apiError?.message ?? 'No se pudo guardar el movimiento.'];
      setServerErrors(details);
      Alert.alert(
        apiError ? apiError.message : 'No se pudo guardar el movimiento',
        apiError && apiError.details.length > 0
          ? apiError.details.join('\n')
          : 'Comprueba tu conexión e inténtalo de nuevo.',
      );
    } finally {
      setSaving(false);
    }
  }

  async function removeTransaction() {
    if (!tid) return;
    setSaving(true);
    try {
      await deleteTransaction(tid);
      haptics.warning();
      close();
    } catch (error) {
      if (error instanceof ApiError && error.network) {
        outbox.enqueue({ kind: 'delete', gid, tid, at: new Date().toISOString() });
        haptics.warning();
        Alert.alert('Sin conexión', 'Se borrará cuando vuelva la conexión.', [{ text: 'Entendido', onPress: close }]);
        return;
      }
      haptics.error();
      Alert.alert('No se pudo eliminar el movimiento', errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  function requestDelete() {
    if (!tid) return;
    Alert.alert(
      '¿Eliminar el movimiento?',
      'Se borrará del grupo para todos y los saldos se recalcularán. No se puede deshacer.',
      [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Eliminar', style: 'destructive', onPress: () => void removeTransaction() },
      ],
    );
  }

  function changeKind(next: TransactionKind) {
    if (next === form.kind || !group) return;
    haptics.selection();
    setAttempted(false);
    setServerErrors([]);
    const active = group.members.filter((member) => !member.archived);

    if (next === 'transfer') {
      const from = form.singlePayerId || form.fromId || active[0]?.id || '';
      const fallbackTo = active.find((member) => member.id !== from)?.id ?? '';
      update({
        kind: next,
        category: 'transfer',
        byItems: false,
        fromId: from,
        toId: form.toId && form.toId !== from ? form.toId : fallbackTo,
      });
      return;
    }

    if (isTransfer) {
      update({
        kind: next,
        title: form.title.trim().toLowerCase() === 'pago' ? '' : form.title,
        category: form.category === 'transfer' ? 'food' : form.category,
        singlePayerId: form.fromId || form.singlePayerId || active[0]?.id || '',
        multiPayer: false,
        payerTexts: {},
        splitMode: 'equal',
        equalMembers: active.map((member) => member.id),
        splitTexts: {},
      });
      return;
    }

    update({ kind: next, byItems: next === 'expense' ? form.byItems : false });
  }

  function changeSplitMode(next: SplitMode) {
    if (next === form.splitMode) return;
    haptics.selection();
    setAttempted(false);
    const people = included.length > 0 ? included : visibleMembers.map((member) => member.id);
    if (next === 'equal') {
      update({ splitMode: next, equalMembers: people });
      return;
    }
    if (next === 'exact') {
      update({ splitMode: next, splitTexts: equalAmountTexts(people, amount ?? 0, form.currency) });
      return;
    }
    if (next === 'shares') {
      const texts: Record<string, string> = {};
      for (const memberId of people) {
        const previous = form.splitMode === 'shares' ? decimalValue(form.splitTexts[memberId] ?? '') : 0;
        texts[memberId] = previous > 0 ? decimalText(previous) : '1';
      }
      update({ splitMode: next, splitTexts: texts });
      return;
    }
    const keepPercentages = form.splitMode === 'percent';
    const texts: Record<string, string> = keepPercentages ? {} : percentTexts(people);
    if (keepPercentages) {
      for (const memberId of people) texts[memberId] = form.splitTexts[memberId] ?? '';
    }
    update({ splitMode: next, splitTexts: texts });
  }

  function toggleEqualMember(memberId: string) {
    haptics.selection();
    setAttempted(false);
    update({
      equalMembers: form.equalMembers.includes(memberId)
        ? form.equalMembers.filter((id) => id !== memberId)
        : [...form.equalMembers, memberId],
    });
  }

  function onlyMember(memberId: string) {
    haptics.selection();
    setAttempted(false);
    update({ equalMembers: [memberId] });
  }

  function resetSplit() {
    if (!group) return;
    haptics.selection();
    setAttempted(false);
    update({ byItems: false, ...defaultSplitFields(group) });
  }

  function selectAllMembers() {
    haptics.selection();
    const people = visibleMembers.map((member) => member.id);
    if (form.splitMode === 'equal') update({ equalMembers: people });
    else if (form.splitMode === 'exact') update({ splitTexts: equalAmountTexts(people, amount ?? 0, form.currency) });
    else if (form.splitMode === 'shares') {
      const texts: Record<string, string> = {};
      for (const memberId of people) texts[memberId] = '1';
      update({ splitTexts: texts });
    } else update({ splitTexts: percentTexts(people) });
  }

  function selectNoMembers() {
    haptics.selection();
    setAttempted(false);
    if (form.splitMode === 'equal') update({ equalMembers: [] });
    else update({ splitTexts: {} });
  }

  function toggleMultiPayer(next: boolean) {
    haptics.selection();
    setAttempted(false);
    if (!next) {
      const first = Object.keys(form.payerTexts)[0] ?? form.singlePayerId;
      update({ multiPayer: false, singlePayerId: first, payerTexts: {} });
      return;
    }
    const texts: Record<string, string> = {};
    if (form.singlePayerId) texts[form.singlePayerId] = toAmountText(amount ?? 0, form.currency);
    for (const [memberId, text] of Object.entries(form.payerTexts)) {
      if (text.trim() !== '') texts[memberId] = text;
    }
    update({ multiPayer: true, payerTexts: texts });
  }

  function selectCurrency(code: CurrencyCode) {
    if (code === form.currency) return;
    haptics.selection();
    setAttempted(false);
    setUseForward(false);
    rateTouched.current = false;

    const previous = form.currency;
    // Keep the amount by re-formatting it in the new currency (review fix).
    const keep = amountCents(form.amountText, previous);
    const amountText = keep !== null ? toAmountText(keep, code) : form.amountText;
    const reformat = (text: string): string => {
      const cents = amountCents(text, previous);
      return cents === null ? text : toAmountText(cents, code);
    };
    const reformatTexts = (texts: Record<string, string>): Record<string, string> =>
      Object.fromEntries(Object.entries(texts).map(([memberId, text]) => [memberId, reformat(text)]));

    update({
      currency: code,
      amountText,
      rateText: '1',
      items: form.items.map((item) => ({ ...item, amountText: reformat(item.amountText) })),
      taxText: reformat(form.taxText),
      tipText: reformat(form.tipText),
      splitTexts: form.splitMode === 'exact' ? reformatTexts(form.splitTexts) : form.splitTexts,
      payerTexts: form.multiPayer
        ? reformatTexts(form.payerTexts)
        : form.singlePayerId
          ? { [form.singlePayerId]: amountText }
          : {},
    });
  }

  function toggleByItems(next: boolean) {
    if (!editable) return;
    haptics.selection();
    setAttempted(false);
    if (!next) {
      update({ byItems: false });
      return;
    }
    const people = included.length > 0 ? included : visibleMembers.map((member) => member.id);
    const seed =
      form.items.length > 0
        ? form.items
        : [createItemDraft(people, form.title.trim(), form.amountText)];
    update({ byItems: true, items: seed });
  }

  function changeItems(items: ItemDraft[]) {
    update({ items });
  }

  /** "Usar" on the price memory: the amount (and currency) of the last time. */
  function applyPriceMemory() {
    if (!priceMemory) return;
    haptics.selection();
    rateTouched.current = false;
    setAttempted(false);
    update({
      amountText: toAmountText(priceMemory.lastAmount, priceMemory.currency),
      currency: priceMemory.currency,
      rateText: priceMemory.currency === groupCurrency ? '1' : form.rateText,
    });
    setPriceMemory(null);
  }

  /** "Aplicar" on a line suggestion: that line is shared by those members. */
  function applyParticipation(itemId: string, memberIds: string[]) {
    haptics.selection();
    setAttempted(false);
    changeItems(form.items.map((item) => (item.id === itemId ? { ...item, memberIds: [...memberIds] } : item)));
  }

  function changeRecurrence(patch: Partial<RecurrenceDraft>) {
    setForm((current) => {
      const next = { ...current };
      if (patch.freq !== undefined) next.recurrenceFreq = patch.freq;
      if (patch.interval !== undefined) next.recurrenceInterval = patch.interval;
      if (patch.until !== undefined) next.recurrenceUntil = patch.until;
      return next;
    });
  }

  // --------------------------------------------------------------------------- render

  const input = buildInput();
  const problems = attempted && input && group ? safeValidate(input, group) : [];
  const shownErrors = [...new Set([...problems, ...serverErrors])];

  const segmentedProps = {
    backgroundColor: colors.fill,
    tintColor: colors.card,
    appearance: dark ? ('dark' as const) : ('light' as const),
    fontStyle: { color: colors.secondaryLabel, fontSize: typography.subheadline.fontSize },
    activeFontStyle: { color: colors.label, fontSize: typography.subheadline.fontSize, fontWeight: '600' as const },
  };

  const screenOptions = {
    title: heading,
    headerLeft: () => <HeaderButton title={editable ? 'Cancelar' : 'Cerrar'} onPress={editable ? requestCancel : close} />,
    headerRight: () =>
      !editable ? null : saving ? (
        <ActivityIndicator style={styles.savingSpinner} />
      ) : (
        <HeaderButton title="Guardar" bold disabled={!canSave} onPress={() => void onSave()} />
      ),
  };

  let content: ReactNode;

  if (!group) {
    if (notFound) {
      content = (
        <ScrollScreen>
          <EmptyState
            emoji="🕳️"
            title="Este grupo no existe"
            message="Revisa el enlace que has abierto."
            action={<Button title="Volver" onPress={close} />}
          />
        </ScrollScreen>
      );
    } else if (groupError && !loading) {
      content = (
        <ScrollScreen>
          <EmptyState
            emoji="📡"
            title="No se pudo cargar el grupo"
            message={groupError}
            action={<Button title="Reintentar" variant="tinted" onPress={() => void refresh()} />}
          />
        </ScrollScreen>
      );
    } else {
      content = (
        <View style={styles.center}>
          <ActivityIndicator />
        </View>
      );
    }
  } else if (needsLookup && !source) {
    content = !lookupFinished ? (
      <View style={styles.center}>
        <ActivityIndicator />
      </View>
    ) : (
      <ScrollScreen>
        <EmptyState
          emoji="🔎"
          title="Este movimiento ya no existe"
          message="Puede que lo haya eliminado otra persona del grupo."
          action={<Button title="Volver al grupo" onPress={close} />}
        />
      </ScrollScreen>
    );
  } else if (!ready) {
    content = (
      <View style={styles.center}>
        <ActivityIndicator />
      </View>
    );
  } else {
    const recurrence: RecurrenceDraft = {
      freq: form.recurrenceFreq,
      interval: form.recurrenceInterval,
      until: form.recurrenceUntil,
    };
    const splitFooter = form.byItems
      ? itemsSplit
        ? 'Impuestos y propina se reparten en proporción a los productos de cada persona.'
        : 'Cada producto se reparte entre las personas que lo comparten.'
      : form.splitMode === 'shares'
        ? 'Reparto proporcional a las partes: 2 pesa el doble que 1.'
        : form.splitMode === 'equal'
          ? 'Mantén pulsada una persona para repartir solo con ella.'
          : 'Escribe un importe para incluir a alguien; déjalo vacío para excluirlo.';

    content = (
      <ScrollScreen>
          {archived ? (
            <Banner
              tone="warning"
              icon={{ ios: 'archivebox', android: 'archive' }}
              text="Este grupo está archivado: no se pueden añadir ni cambiar movimientos."
            />
          ) : readOnly ? (
            <Banner
              tone="warning"
              icon={{ ios: 'lock', android: 'lock' }}
              text="Este enlace es de solo lectura: puedes ver el movimiento, pero no guardar cambios."
            />
          ) : offline ? (
            <Banner
              tone="info"
              icon={{ ios: 'wifi.slash', android: 'wifi_off' }}
              text={`Sin conexión. ${SETTLE_MESSAGE}`}
            />
          ) : null}

          {scheduled ? (
            <Banner
              tone="info"
              icon={{ ios: 'clock', android: 'schedule' }}
              text={`Programado: contará a partir del ${longDate(form.date)}`}
            />
          ) : null}

          {ticket ? (
            <Banner tone="info" icon={{ ios: 'tray.full', android: 'inbox' }} text="Desde la bandeja de tickets" />
          ) : ticketId !== '' && ticketLookupFinished ? (
            <Banner
              tone="warning"
              icon={{ ios: 'exclamationmark.triangle.fill', android: 'warning' }}
              text="Ese ticket ya no está en la bandeja: puede que ya se haya apuntado o descartado."
            />
          ) : null}

          <View style={styles.kindWrap}>
            <Segmented
              values={KIND_OPTIONS.map((option) => option.label)}
              selectedIndex={Math.max(
                0,
                KIND_OPTIONS.findIndex((option) => option.kind === form.kind),
              )}
              onChange={(event) => changeKind(KIND_OPTIONS[event.nativeEvent.selectedSegmentIndex]?.kind ?? 'expense')}
              enabled={editable}
              accessibilityLabel="Tipo de movimiento"
              {...segmentedProps}
            />
          </View>

          <Section
            footer={
              form.byItems
                ? 'El importe sale de los productos, impuestos y propina del ticket.'
                : form.amountText.trim() !== '' && typedAmount === null
                  ? 'Escribe un importe que se pueda leer, por ejemplo 12,50 o 12+3,5.'
                  : undefined
            }
          >
            <AmountField
              value={
                form.byItems
                  ? amount !== null && amount > 0
                    ? toAmountText(amount, form.currency)
                    : ''
                  : form.amountText
              }
              onChangeText={(text) => update({ amountText: text })}
              onBlur={() => {
                if (form.byItems) return;
                update({ amountText: plainText(form.amountText, form.currency) });
              }}
              currency={form.currency}
              onPressCurrency={editable ? () => setCurrencyOpen(true) : undefined}
              autoFocus={!editing && duplicateId === '' && !options?.amount}
              disabled={!editable}
              readOnly={form.byItems}
              hint={form.byItems ? null : expressionHint(form.amountText, form.currency)}
              converted={converted}
            />
            {!editing && form.kind === 'expense' ? (
              <Row
                title="Escanear QR del ticket"
                leading={<Icon ios="qrcode.viewfinder" android="qr_code_scanner" size={20} color={colors.tint} />}
                action
                disabled={!editable}
                onPress={scanTicket}
                accessibilityLabel="Escanear QR del ticket"
                accessibilityHint="Rellena importe, fecha y comercio leyendo el QR del ticket"
              />
            ) : null}
          </Section>

          {form.currency !== groupCurrency ? (
            <RateSection
              currency={form.currency}
              groupCurrency={groupCurrency}
              rateText={form.rateText}
              onChangeRate={(text) => {
                rateTouched.current = true;
                update({ rateText: text });
              }}
              onBlurRate={() => {
                const typed = parseRate(form.rateText);
                if (typed !== null && typed > 0) update({ rateText: decimalText(typed) });
              }}
              source={rateSource}
              failed={rateFailed}
              disabled={!editable}
              useForward={useForward}
              onChangeUseForward={(value) => {
                haptics.selection();
                setUseForward(value);
              }}
            />
          ) : null}

          {isTransfer ? (
            <Section
              header="Detalles"
              footer={
                activeMemberCount < 2
                  ? 'Necesitas al menos dos personas en el grupo para registrar un pago.'
                  : form.fromId === form.toId
                    ? 'Elige a dos personas distintas.'
                    : undefined
              }
            >
              <Row
                title="De"
                value={memberName(form.fromId)}
                chevron
                disabled={!editable}
                accessibilityLabel={`De, ${memberName(form.fromId)}`}
                accessibilityHint="Elige quién entrega el dinero"
                onPress={() => setMemberPicker('from')}
              />
              <Row
                title="Para"
                value={memberName(form.toId)}
                chevron
                disabled={!editable}
                accessibilityLabel={`Para, ${memberName(form.toId)}`}
                accessibilityHint="Elige quién recibe el dinero"
                onPress={() => setMemberPicker('to')}
              />
              <DateField value={form.date} onChange={(iso) => update({ date: iso })} disabled={!editable} />
            </Section>
          ) : (
            <>
              <Section header="Detalles">
                <TextField
                  label="Concepto"
                  value={form.title}
                  onChangeText={(text) => update({ title: text })}
                  placeholder="Cena, gasolina, hotel…"
                  maxLength={120}
                  editable={editable}
                  returnKeyType="done"
                  accessibilityLabel="Concepto"
                  accessibilityHint="Un nombre corto para el movimiento"
                />
                {priceMemory ? (
                  <View style={styles.memoryRow}>
                    <Icon ios="clock.arrow.circlepath" android="history" size={15} color={colors.secondaryLabel} />
                    <AppText variant="footnote" color="secondary" style={styles.flex1} numberOfLines={2}>
                      {`La última vez: ${formatMoney(priceMemory.lastAmount, priceMemory.currency)}${
                        priceMemory.merchant.trim() === '' ? '' : ` en ${priceMemory.merchant}`
                      } (${priceMemory.count === 1 ? '1 vez' : `${priceMemory.count} veces`})`}
                    </AppText>
                    <Button
                      title="Usar"
                      size="small"
                      variant="plain"
                      onPress={applyPriceMemory}
                      disabled={!editable}
                      accessibilityHint="Rellena el importe con el de la última vez"
                    />
                  </View>
                ) : null}
                <DateField value={form.date} onChange={(iso) => update({ date: iso })} disabled={!editable} />
              </Section>

              <Section header="Categoría">
                <CategoryChips
                  categories={categories}
                  value={form.category}
                  disabled={!editable}
                  onChange={(key) => {
                    setCategoryTouched(true);
                    update({ category: key });
                  }}
                />
              </Section>
            </>
          )}

          <ReceiptsSection
            gid={gid}
            receipts={form.receipts}
            attachmentUrl={attachmentUrl}
            upload={uploadAttachment}
            onChange={(receipts) => update({ receipts })}
            disabled={!editable}
            offline={offline}
          />

          {isTransfer ? null : (
            <>
              <Section
                header={form.kind === 'income' ? 'Recibido por' : 'Pagado por'}
                separatorInset={60}
                footer={form.multiPayer ? 'Reparte el total entre quienes pusieron el dinero.' : undefined}
              >
                <View style={styles.switchRow}>
                  <AppText style={styles.flex1}>Varios pagadores</AppText>
                  <Switch
                    value={form.multiPayer}
                    onValueChange={toggleMultiPayer}
                    disabled={!editable}
                    trackColor={{ true: colors.tint, false: colors.fill }}
                    ios_backgroundColor={colors.fill}
                    accessibilityLabel="Varios pagadores"
                  />
                </View>
                {form.multiPayer
                  ? visibleMembers.map((member) => {
                      const text = form.payerTexts[member.id] ?? '';
                      return (
                        <MemberRow
                          key={member.id}
                          member={member}
                          selected={text.trim() !== ''}
                          disabled={!editable}
                          value={{
                            text,
                            onChangeText: (next) => update({ payerTexts: { ...form.payerTexts, [member.id]: next } }),
                            onBlur: () =>
                              update({
                                payerTexts: { ...form.payerTexts, [member.id]: plainText(text, form.currency) },
                              }),
                            label: `Importe que puso ${member.name}`,
                            hint: expressionHint(text, form.currency),
                          }}
                        />
                      );
                    })
                  : visibleMembers.map((member) => (
                      <MemberRow
                        key={member.id}
                        member={member}
                        selected={form.singlePayerId === member.id}
                        disabled={!editable}
                        onPress={() => {
                          haptics.selection();
                          update({ singlePayerId: member.id });
                        }}
                      />
                    ))}
                {form.multiPayer && payerDifference !== 0 ? (
                  <View style={styles.noteRow}>
                    <AppText variant="footnote" color={payerDifference > 0 ? 'warning' : 'negative'}>
                      {payerDifference > 0
                        ? `Falta por asignar ${formatMoney(payerDifference, form.currency)}`
                        : `Sobran ${formatMoney(-payerDifference, form.currency)}`}
                    </AppText>
                  </View>
                ) : null}
              </Section>

              <Section header="Para quién" separatorInset={60} footer={splitFooter}>
                {form.kind === 'expense' ? (
                  <View style={styles.switchRow}>
                    <AppText style={styles.flex1}>Dividir por artículos</AppText>
                    <Switch
                      value={form.byItems}
                      onValueChange={toggleByItems}
                      disabled={!editable}
                      trackColor={{ true: colors.tint, false: colors.fill }}
                      ios_backgroundColor={colors.fill}
                      accessibilityLabel="Dividir por artículos"
                      accessibilityHint="Reparte el ticket producto a producto"
                    />
                  </View>
                ) : null}

                {form.byItems ? (
                  <>
                    <ItemizationSection
                      items={form.items}
                      taxText={form.taxText}
                      tipText={form.tipText}
                      currency={form.currency}
                      members={visibleMembers}
                      newItemMembers={included.length > 0 ? included : visibleMembers.map((member) => member.id)}
                      disabled={!editable}
                      onChangeItems={changeItems}
                      onChangeTax={(text) => update({ taxText: text })}
                      onChangeTip={(text) => update({ tipText: text })}
                      totalText={amount !== null && amount > 0 ? formatMoney(amount, form.currency) : null}
                      participation={itemParticipation}
                      onApplyParticipation={applyParticipation}
                    />
                    {itemsSplit ? (
                      <>
                        {itemsSplit.split.parts.map((part) => {
                          const member = group.members.find((entry) => entry.id === part.memberId);
                          if (!member) return null;
                          return (
                            <MemberRow key={part.memberId} member={member} selected share={shareLabel(part.memberId)} />
                          );
                        })}
                        {participationNote(itemsSplit.split.parts, group.members)}
                      </>
                    ) : null}
                    {itemizationDraft?.error ? (
                      <View style={styles.noteRow}>
                        <AppText variant="footnote" color="negative">
                          {itemizationDraft.error}
                        </AppText>
                      </View>
                    ) : null}
                  </>
                ) : (
                  <>
                    <View style={styles.segmentedWrap}>
                      <Segmented
                        values={MODE_OPTIONS.map((option) => option.label)}
                        selectedIndex={Math.max(
                          0,
                          MODE_OPTIONS.findIndex((option) => option.mode === form.splitMode),
                        )}
                        onChange={(event) =>
                          changeSplitMode(MODE_OPTIONS[event.nativeEvent.selectedSegmentIndex]?.mode ?? 'equal')
                        }
                        enabled={editable}
                        accessibilityLabel="Forma de reparto"
                        {...segmentedProps}
                      />
                    </View>
                    <View style={styles.quickRow}>
                      <Button title="Todos" size="small" variant="plain" onPress={selectAllMembers} disabled={!editable} />
                      <Button title="Ninguno" size="small" variant="plain" onPress={selectNoMembers} disabled={!editable} />
                      <View style={styles.flex1} />
                      <AppText variant="footnote" color="secondary">
                        {plural(included.length, 'persona', 'personas')}
                      </AppText>
                    </View>
                    {visibleMembers.map((member) => {
                      const memberIncluded = included.includes(member.id);
                      const text = form.splitTexts[member.id] ?? '';
                      return (
                        <MemberRow
                          key={member.id}
                          member={member}
                          selected={memberIncluded}
                          disabled={!editable}
                          onPress={
                            form.splitMode === 'equal'
                              ? () => {
                                  if (Date.now() - longPressedAt.current < 500) return;
                                  toggleEqualMember(member.id);
                                }
                              : undefined
                          }
                          onLongPress={
                            form.splitMode === 'equal'
                              ? () => {
                                  longPressedAt.current = Date.now();
                                  onlyMember(member.id);
                                }
                              : undefined
                          }
                          value={
                            form.splitMode === 'equal'
                              ? undefined
                              : {
                                  text,
                                  onChangeText: (next) => update({ splitTexts: { ...form.splitTexts, [member.id]: next } }),
                                  onBlur:
                                    form.splitMode === 'exact'
                                      ? () =>
                                          update({
                                            splitTexts: {
                                              ...form.splitTexts,
                                              [member.id]: plainText(text, form.currency),
                                            },
                                          })
                                      : undefined,
                                  label: `${
                                    form.splitMode === 'exact' ? 'Importe' : form.splitMode === 'shares' ? 'Partes' : 'Porcentaje'
                                  } para ${member.name}`,
                                  suffix: form.splitMode === 'shares' ? '×' : form.splitMode === 'percent' ? '%' : undefined,
                                  hint: form.splitMode === 'exact' ? expressionHint(text, form.currency) : null,
                                }
                          }
                          share={memberIncluded ? shareLabel(member.id) : null}
                        />
                      );
                    })}
                    {remainingText ? (
                      <View style={styles.noteRow}>
                        <AppText variant="footnote" color={remainingSeverity}>
                          {remainingText}
                        </AppText>
                      </View>
                    ) : null}
                  </>
                )}

                {isSimpleSplit ? null : (
                  <Row
                    title="Volver al reparto simple"
                    leading={<Icon ios="arrow.counterclockwise" android="restart_alt" size={18} color={colors.tint} />}
                    action
                    disabled={!editable}
                    onPress={resetSplit}
                    accessibilityLabel="Volver al reparto simple"
                    accessibilityHint="Reparte con el peso de cada persona del grupo"
                  />
                )}
              </Section>
            </>
          )}

          <Section
            header="Repetición"
            footer={
              isTransfer
                ? 'Los pagos no se repiten.'
                : 'Se creará automáticamente cada vez y se avisará a todos.'
            }
          >
            <RecurrenceField
              value={recurrence}
              onChange={changeRecurrence}
              date={form.date}
              disabled={!editable}
              transfer={isTransfer}
            />
            {existing?.recurringFrom ? (
              <Row
                title="Generado a partir de un movimiento periódico"
                leading={<Icon ios="repeat" android="repeat" size={18} color={colors.secondaryLabel} />}
              />
            ) : null}
          </Section>

          <Section header="Nota (opcional)">
            <TextField
              value={form.note}
              onChangeText={(text) => update({ note: text })}
              placeholder="Para qué fue, con quién…"
              multiline
              maxLength={500}
              editable={editable}
              accessibilityLabel="Nota (opcional)"
              style={styles.noteInput}
            />
          </Section>

          {shownErrors.length > 0 ? (
            <Section header="Revisa esto">
              {shownErrors.map((message) => (
                <View key={message} style={styles.errorRow}>
                  <Icon ios="exclamationmark.circle" android="error" size={17} color={colors.negative} />
                  <AppText variant="subheadline" color="negative" style={styles.flex1}>
                    {message}
                  </AppText>
                </View>
              ))}
            </Section>
          ) : null}

          {editing ? (
            <View style={styles.actions}>
              <Button
                title="Eliminar movimiento"
                variant="destructive"
                icon={{ ios: 'trash', android: 'delete' }}
                onPress={requestDelete}
                disabled={!editable || saving}
              />
            </View>
          ) : null}
      </ScrollScreen>
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <Stack.Screen options={screenOptions} />
      {content}
      <CurrencyPicker
        visible={currencyOpen}
        value={form.currency}
        onSelect={selectCurrency}
        onClose={() => setCurrencyOpen(false)}
      />
      <MemberPicker
        visible={memberPicker !== null}
        title={memberPicker === 'to' ? 'Para quién' : 'De quién'}
        members={visibleMembers}
        value={memberPicker === 'to' ? form.toId : form.fromId}
        onSelect={(memberId) => update(memberPicker === 'to' ? { toId: memberId } : { fromId: memberId })}
        onClose={() => setMemberPicker(null)}
      />
    </View>
  );
}

/** "Personas" note under the itemised preview, so it is clear who is in the split. */
function participationNote(parts: SplitPart[], members: Member[]): ReactNode {
  const count = parts.filter((part) => part.value !== 0).length;
  const archived = parts.filter((part) => members.some((member) => member.id === part.memberId && member.archived)).length;
  if (count === 0) return null;
  return (
    <View style={styles.noteRow}>
      <AppText variant="footnote" color="secondary">
        {`${plural(count, 'persona', 'personas')}${archived > 0 ? ' · incluye a alguien archivado' : ''}`}
      </AppText>
    </View>
  );
}

/** Rate text with comma decimals ("1,08"); null when it is not a number. */
function parseRate(text: string): number | null {
  const clean = text.trim().replace(/\s/g, '').replace(',', '.');
  if (clean === '' || !/^\d*\.?\d*$/.test(clean)) return null;
  const value = Number(clean);
  return Number.isFinite(value) ? value : null;
}

/**
 * Comparable key of a split: mode + the parts (values only in shares mode, where they
 * matter), so the editor knows whether the reparto is still the group's default one.
 */
function splitKey(parts: SplitPart[], mode: SplitMode): string {
  return [
    mode,
    ...parts.map((part) => `${part.memberId}:${mode === 'shares' ? part.value : 1}`).sort(),
  ].join('|');
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  flex: { flex: 1 },
  flex1: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  kindWrap: { marginHorizontal: SCREEN_MARGIN, marginTop: spacing.md },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing.lg,
  },
  segmentedWrap: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  quickRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: MIN_TOUCH,
    paddingLeft: spacing.md,
    paddingRight: spacing.lg,
  },
  noteRow: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  errorRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: 8,
  },
  noteInput: { minHeight: 64, paddingVertical: spacing.sm, textAlignVertical: 'top' },
  memoryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.lg,
    paddingRight: spacing.sm,
  },
  actions: { marginHorizontal: SCREEN_MARGIN, marginTop: spacing.xl },
  savingSpinner: { marginRight: spacing.sm },
});
