// Confirmation form of an expense draft: every value says where it came from (del ticket,
// recordado, lo dijiste tú, supuesto, falta) and can be corrected before saving. Starts
// with a summary of what is known and what is still missing, and offers the group's habits
// ("Normalmente: Marta, Irene, Dani y Ana · 4 de 5 veces") with one tap to use them.

import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';

import { SourceBadge } from '@/components/chat/SourceBadge';
import { CategoryChips } from '@/components/editor/CategoryChips';
import { DateField } from '@/components/editor/DateField';
import { ReceiptsSection } from '@/components/editor/ReceiptsSection';
import { amountCents, toAmountText } from '@/components/editor/utils';
import { AppText, Banner, Button, Chip, HeaderButton, Icon, Row, ScrollScreen, Section, TextField } from '@/components/ui';
import { ApiError } from '@/lib/api';
import {
  splitFromItems,
  suggestedRate,
  todayISO,
  validateTransaction,
  type Cents,
  type ChatMessage,
  type CurrencyCode,
  type DraftField,
  type ExpenseDraft,
  type Group,
  type Itemization,
  type Member,
  type ReceiptItem,
  type Split,
  type SuggestResult,
  type TransactionInput,
} from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { isLocalId } from '@/lib/outbox';
import { useChat, useGroup, useStore } from '@/lib/store';
import { radius, spacing, useTheme } from '@/theme';

/** Route params arrive as a string, or as an array when the URL repeats them. */
function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

/** The eight things the summary counts, in the order they are shown. */
const SUMMARY_KEYS = ['title', 'merchant', 'category', 'date', 'amount', 'payerId', 'memberIds', 'items'] as const;

const SUMMARY_LABELS: Record<(typeof SUMMARY_KEYS)[number], string> = {
  title: 'concepto',
  merchant: 'comercio',
  category: 'categoría',
  date: 'fecha',
  amount: 'importe',
  payerId: 'quién pagó',
  memberIds: 'para quién',
  items: 'artículos',
};

interface ItemForm {
  id: string;
  title: string;
  amountText: string;
  qtyText: string;
  unit: string;
  memberIds: string[];
  /** Where the line came from, when the assistant said. */
  field?: DraftField;
}

interface DraftForm {
  title: string;
  merchant: string;
  category: string;
  /** "YYYY-MM-DD"; always set, the draft may not know it. */
  date: string;
  amountText: string;
  payerId: string;
  memberIds: string[];
  items: ItemForm[];
  taxText: string;
  tipText: string;
  note: string;
  receipts: string[];
}

/** Quantity typed by hand ("2", "1,5"), or undefined. */
function qtyValue(text: string): number | undefined {
  const clean = text.trim().replace(',', '.');
  if (clean === '') return undefined;
  const value = Number(clean);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function formFromDraft(draft: ExpenseDraft, group: Group, currency: CurrencyCode): DraftForm {
  return {
    title: draft.title,
    merchant: draft.merchant,
    category: draft.category.trim() === '' ? 'other' : draft.category,
    date: draft.date ?? todayISO(),
    amountText: draft.amount === null ? '' : toAmountText(draft.amount, currency),
    payerId: draft.payerId ?? '',
    memberIds: draft.memberIds.length > 0 ? [...draft.memberIds] : activeIds(group),
    items: draft.items.map((item, index) => ({
      id: `draft-item-${index}`,
      title: item.title,
      amountText: toAmountText(item.amount, currency),
      qtyText: item.qty === undefined ? '' : String(item.qty).replace('.', ','),
      unit: item.unit ?? '',
      memberIds: [...item.memberIds],
      field: item.field,
    })),
    taxText: draft.tax > 0 ? toAmountText(draft.tax, currency) : '',
    tipText: draft.tip > 0 ? toAmountText(draft.tip, currency) : '',
    note: draft.note,
    receipts: [...draft.attachmentIds],
  };
}

function activeIds(group: Group): string[] {
  const active = group.members.filter((member) => !member.archived);
  return (active.length > 0 ? active : group.members).map((member) => member.id);
}

/** Lines that count: a row with neither concept nor amount is not part of the ticket. */
function filledItems(items: ItemForm[]): ItemForm[] {
  return items.filter((item) => item.title.trim() !== '' || item.amountText.trim() !== '');
}

function memberNamesOf(ids: string[], members: Member[]): string[] {
  return ids.map((id) => members.find((member) => member.id === id)?.name ?? '').filter((name) => name !== '');
}

/** "Marta, Irene y Dani". */
function joinNames(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
}

export default function DraftScreen() {
  const { colors } = useTheme();
  const params = useLocalSearchParams<{ gid?: string | string[]; mid?: string | string[]; i?: string | string[] }>();
  const gid = first(params.gid);
  const mid = first(params.mid);
  const draftIndex = Number(first(params.i)) || 0;

  const { api } = useStore();
  const groupState = useGroup(gid, { live: false });
  const {
    group,
    loading,
    notFound,
    error: groupError,
    readOnly,
    archived,
    offline,
    categories,
    addTransaction,
    uploadAttachment,
    attachmentUrl,
    getRates,
    resolveTicket,
    refresh,
  } = groupState;
  const chat = useChat(gid, { live: false });

  const message = useMemo<ChatMessage | null>(
    () => chat.messages.find((entry) => entry.id === mid) ?? null,
    [chat.messages, mid],
  );
  const draft = message?.drafts[draftIndex] ?? null;
  const currency = draft?.currency || group?.currency || 'EUR';

  const [form, setForm] = useState<DraftForm | null>(null);
  const [touched, setTouched] = useState<Set<string>>(() => new Set());
  const [attempted, setAttempted] = useState(false);
  const [serverErrors, setServerErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [rate, setRate] = useState(1);
  const [suggestion, setSuggestion] = useState<SuggestResult | null>(null);
  const prefilled = useRef(false);
  /** The form as it came from the draft: only a changed one asks before closing. */
  const initial = useRef<string | null>(null);

  // Opened from a link: the group and the conversation may not be in memory yet.
  const fetchedGroup = useRef(false);
  useEffect(() => {
    if (!gid || group || loading || notFound || fetchedGroup.current) return;
    fetchedGroup.current = true;
    void refresh();
  }, [gid, group, loading, notFound, refresh]);

  useEffect(() => {
    if (!group || !draft || prefilled.current) return;
    prefilled.current = true;
    const next = formFromDraft(draft, group, draft.currency || group.currency);
    initial.current = JSON.stringify(next);
    setForm(next);
  }, [group, draft]);

  // A draft in a currency the group does not use is converted with the usual rate.
  const groupCurrency = group?.currency ?? currency;
  useEffect(() => {
    if (!group || currency === groupCurrency) {
      setRate(1);
      return undefined;
    }
    let cancelled = false;
    void getRates(currency).then((table) => {
      if (cancelled) return;
      const suggested = group ? suggestedRate(group, currency, table) : null;
      setRate(suggested !== null && suggested > 0 ? suggested : 1);
    });
    return () => {
      cancelled = true;
    };
  }, [group, currency, groupCurrency, getRates]);

  const byItems = (form?.items.length ?? 0) > 0;

  const update = (patch: Partial<DraftForm>) => setForm((current) => (current ? { ...current, ...patch } : current));

  /** Marks a field as hand-written, so its badge stops saying "Falta" or "Del ticket". */
  const touch = (key: string) => setTouched((current) => (current.has(key) ? current : new Set([...current, key])));

  const fieldOf = (key: string): DraftField | undefined => {
    if (touched.has(key)) return { source: 'usuario' };
    return draft?.fields[key];
  };

  // ------------------------------------------------------------------ values

  const itemizationResult = useMemo((): { itemization: Itemization | null; error: string | null } => {
    if (!form || !byItems) return { itemization: null, error: null };
    const lines = filledItems(form.items);
    if (lines.length === 0) return { itemization: null, error: 'Añade al menos un producto del ticket.' };
    const built: ReceiptItem[] = [];
    for (const line of lines) {
      const amount = amountCents(line.amountText, currency);
      if (amount === null || amount <= 0) {
        return { itemization: null, error: `«${line.title.trim() || 'La línea'}» necesita un importe mayor que 0.` };
      }
      if (line.memberIds.length === 0) {
        return { itemization: null, error: `Elige quién comparte «${line.title.trim() || 'la línea'}».` };
      }
      built.push({
        title: line.title.trim() === '' ? 'Producto' : line.title.trim(),
        amount,
        memberIds: [...new Set(line.memberIds)],
        ...(qtyValue(line.qtyText) !== undefined ? { qty: qtyValue(line.qtyText) } : {}),
        ...(line.unit.trim() !== '' ? { unit: line.unit.trim() } : {}),
      });
    }
    const tax = form.taxText.trim() === '' ? 0 : amountCents(form.taxText, currency);
    if (tax === null) return { itemization: null, error: 'Los impuestos deben ser un importe.' };
    const tip = form.tipText.trim() === '' ? 0 : amountCents(form.tipText, currency);
    if (tip === null) return { itemization: null, error: 'La propina debe ser un importe.' };
    return { itemization: { items: built, tax, tip }, error: null };
  }, [form, byItems, currency]);

  const itemsSplit = useMemo(() => {
    if (!itemizationResult.itemization) return null;
    try {
      return splitFromItems(itemizationResult.itemization);
    } catch {
      return null;
    }
  }, [itemizationResult]);

  const typedAmount = form ? amountCents(form.amountText, currency) : null;
  const amount: Cents | null = byItems ? itemsSplit?.amount ?? null : typedAmount;

  const input = useMemo((): TransactionInput | null => {
    if (!group || !draft || !form || amount === null || amount <= 0) return null;
    const split: Split = byItems && itemsSplit
      ? itemsSplit.split
      : { mode: 'equal', parts: form.memberIds.map((memberId) => ({ memberId, value: 1 })) };
    return {
      kind: draft.kind,
      title: form.title.trim() === '' ? 'Gasto' : form.title.trim(),
      category: form.category,
      amount,
      currency,
      rate: currency === groupCurrency ? 1 : rate,
      date: form.date,
      payers: form.payerId === '' ? [] : [{ memberId: form.payerId, amount }],
      split,
      note: form.note.trim(),
      receipts: form.receipts,
      recurrence: null,
      itemization: byItems ? itemizationResult.itemization : null,
    };
  }, [group, draft, form, amount, byItems, itemsSplit, currency, groupCurrency, rate, itemizationResult]);

  const problems = useMemo((): string[] => {
    if (!group || !input) return [];
    try {
      return validateTransaction(input, group);
    } catch {
      return [];
    }
  }, [group, input]);

  // ------------------------------------------------------------------ summary

  const summary = useMemo(() => {
    if (!form) return { known: 0, total: 0, missing: [] as string[] };
    const keys = SUMMARY_KEYS.filter((key) => key !== 'items' || byItems);
    const known = keys.filter((key) => {
      switch (key) {
        case 'title':
          return form.title.trim() !== '';
        case 'merchant':
          return form.merchant.trim() !== '';
        case 'category':
          return form.category !== '';
        case 'date':
          return form.date !== '';
        case 'amount':
          return amount !== null && amount > 0;
        case 'payerId':
          return form.payerId !== '';
        case 'memberIds':
          return byItems || form.memberIds.length > 0;
        default:
          return byItems;
      }
    });
    return {
      known: known.length,
      total: keys.length,
      missing: keys.filter((key) => !known.includes(key)).map((key) => SUMMARY_LABELS[key]),
    };
  }, [form, amount, byItems]);

  // ------------------------------------------------------------------ suggestions

  /** Posts the lines to the purchase memory while the form is edited (debounced). */
  useEffect(() => {
    if (!gid || !form || !group) return undefined;
    const items = filledItems(form.items).map((line) => ({
      title: line.title.trim(),
      amount: amountCents(line.amountText, currency) ?? undefined,
      qty: qtyValue(line.qtyText),
      unit: line.unit.trim() === '' ? undefined : line.unit.trim(),
    }));
    const merchant = form.merchant.trim();
    if (items.length === 0 && merchant === '') return undefined;
    const timer = setTimeout(() => {
      void api
        .suggest(gid, {
          items: items.length === 0 ? [{ title: merchant }] : items,
          merchant: merchant || undefined,
          // Who is adding it: their own habits weigh more than the group's (byAuthor).
          authorId: groupState.meId || undefined,
        })
        .then(setSuggestion)
        .catch(() => undefined);
    }, 600);
    return () => clearTimeout(timer);
  }, [api, gid, group, form, currency]);

  const suggestionsByTitle = useMemo(() => {
    const map = new Map<string, SuggestResult['items'][number]>();
    for (const entry of suggestion?.items ?? []) map.set(entry.title.trim().toLowerCase(), entry);
    return map;
  }, [suggestion]);

  // ------------------------------------------------------------------ handlers

  function close(): void {
    if (router.canGoBack()) router.back();
    else router.replace(`/g/${gid}/chat`);
  }

  function requestCancel(): void {
    if (!form || initial.current === null || JSON.stringify(form) === initial.current) {
      close();
      return;
    }
    Alert.alert('¿Descartar los cambios?', 'El gasto seguirá en el chat y podrás revisarlo otra vez.', [
      { text: 'Seguir editando', style: 'cancel' },
      { text: 'Descartar', style: 'destructive', onPress: close },
    ]);
  }

  async function save(): Promise<void> {
    if (!group || !draft || !message || saving) return;
    setAttempted(true);
    setServerErrors([]);
    if (!input) {
      haptics.error();
      return;
    }
    if (problems.length > 0) {
      haptics.error();
      return;
    }
    setSaving(true);
    try {
      const created = await addTransaction(input);
      // What the draft became: the chat shows "Guardado · Ver movimiento".
      try {
        await chat.recordSaved(message.id, [...message.transactionIds, created.id]);
      } catch {
        // The movement is saved: the chat catches up on its next refresh.
      }
      if (draft.ticketId && !isLocalId(created.id)) {
        void resolveTicket(draft.ticketId, created.id).catch(() => undefined);
      }
      haptics.success();
      close();
    } catch (error) {
      haptics.error();
      const apiError = error instanceof ApiError ? error : null;
      const details =
        apiError && apiError.details.length > 0
          ? apiError.details
          : [apiError?.message ?? 'No se pudo guardar el movimiento.'];
      setServerErrors(details);
      Alert.alert(apiError ? apiError.message : 'No se pudo guardar el movimiento', details.join('\n'));
    } finally {
      setSaving(false);
    }
  }

  // ------------------------------------------------------------------ render

  // The button stays enabled while something is missing: the first attempt explains what.
  const canSave = !!form && !!input && !saving && !readOnly && !archived;
  const screenOptions = {
    title: 'Revisar y guardar',
    headerLeft: () => <HeaderButton title="Cancelar" onPress={requestCancel} />,
    headerRight: () =>
      saving ? (
        <ActivityIndicator style={styles.saving} />
      ) : (
        <HeaderButton title="Guardar" bold disabled={!canSave} onPress={() => void save()} />
      ),
  };

  if (!group || !form || !draft || !message) {
    const loadingChat = (group ? chat.loading : loading) || (!chat.error && !groupError);
    return (
      <View style={[styles.screen, { backgroundColor: colors.background }]}>
        <Stack.Screen options={{ title: 'Revisar y guardar' }} />
        <View style={styles.center}>
          {notFound || (group && !loading && !chat.loading && !draft) ? (
            <>
              <AppText variant="title3" align="center">
                Ese borrador ya no está
              </AppText>
              <AppText color="secondary" align="center">
                Puede que el asistente haya cambiado la conversación. Vuelve al chat para verlo.
              </AppText>
              <Button title="Volver al chat" variant="tinted" onPress={close} />
            </>
          ) : loadingChat ? (
            <ActivityIndicator color={colors.tint} accessibilityLabel="Cargando el borrador" />
          ) : (
            <>
              <AppText color="secondary" align="center">
                {groupError ?? chat.error ?? 'No se pudo cargar el borrador.'}
              </AppText>
              <Button title="Reintentar" variant="tinted" onPress={() => void Promise.all([refresh(), chat.reload()])} />
            </>
          )}
        </View>
      </View>
    );
  }

  const members = group.members.filter((member) => !member.archived || memberTakesPart(member, form));
  const peopleNames = memberNamesOf(
    byItems ? [...new Set(form.items.flatMap((item) => item.memberIds))] : form.memberIds,
    group.members,
  );
  const payerName = memberNamesOf([form.payerId], group.members)[0] ?? '';
  const shownErrors = [...new Set([...(attempted ? problems : []), ...serverErrors])];
  const missingText = summary.missing.length === 0 ? 'Está todo' : `Faltan: ${joinNames(summary.missing)}`;

  // This member's own habits first (when they have ≥ 3 similar expenses), then the group's.
  const ownPeople = suggestion?.byAuthor?.members?.[0] ?? null;
  const ownPayer = suggestion?.byAuthor?.payers?.[0] ?? null;
  const overallPeople = ownPeople && ownPeople.total >= 3 ? ownPeople : suggestion?.members?.[0] ?? null;
  const overallPayer = ownPayer && ownPayer.count >= 3 ? ownPayer : suggestion?.payers?.[0] ?? null;

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <Stack.Screen options={screenOptions} />
      <ScrollScreen>
        {readOnly || archived ? (
          <Banner
            tone="warning"
            icon={{ ios: 'lock', android: 'lock' }}
            text={
              readOnly
                ? 'Este enlace es de solo lectura: puedes revisar el borrador, pero no guardarlo.'
                : 'Este grupo está archivado: restáuralo para guardar movimientos.'
            }
          />
        ) : offline ? (
          <Banner tone="info" icon={{ ios: 'wifi.slash', android: 'wifi_off' }} text="Sin conexión: se guardará cuando vuelva." />
        ) : null}

        <View style={styles.summaryWrap}>
          <View style={[styles.summary, { backgroundColor: colors.card }]}>
            <AppText variant="headline">{`Sabemos ${summary.known} de ${summary.total} datos`}</AppText>
            <AppText variant="subheadline" color={summary.missing.length === 0 ? 'positive' : 'warning'}>
              {missingText}
            </AppText>
            <AppText variant="footnote" color="secondary">
              Cada dato dice de dónde sale. Corrige lo que haga falta antes de guardar.
            </AppText>
          </View>
        </View>

        <Section header="El gasto" footer={currency !== groupCurrency ? `Importe en ${currency}: se convierte con el cambio del grupo.` : undefined}>
          <View>
            <TextField
              label="Concepto"
              value={form.title}
              onChangeText={(text) => {
                touch('title');
                update({ title: text });
              }}
              placeholder="Cena, gasolina, compra…"
              maxLength={120}
              returnKeyType="done"
              accessibilityLabel="Concepto"
            />
            <SourceBadge field={fieldOf('title')} style={styles.badge} />
          </View>
          <View>
            <TextField
              label="Comercio"
              value={form.merchant}
              onChangeText={(text) => {
                touch('merchant');
                update({ merchant: text });
              }}
              placeholder="Mercadona, Bar Pepe…"
              maxLength={80}
              accessibilityLabel="Comercio"
            />
            <SourceBadge field={fieldOf('merchant')} style={styles.badge} />
          </View>
          <View>
            <TextField
              label="Importe"
              value={byItems ? (amount !== null && amount > 0 ? toAmountText(amount, currency) : '') : form.amountText}
              onChangeText={(text) => {
                touch('amount');
                update({ amountText: text });
              }}
              placeholder="0,00"
              keyboardType="decimal-pad"
              inputMode="decimal"
              editable={!byItems}
              style={styles.right}
              accessibilityLabel="Importe"
              accessibilityHint={byItems ? 'Sale de los artículos del ticket' : 'Escribe el importe o una operación, por ejemplo 12+3,5'}
            />
            <View style={styles.badgeRow}>
              <SourceBadge field={fieldOf('amount')} />
              {byItems ? (
                <AppText variant="caption1" color="secondary">
                  Sale de los artículos
                </AppText>
              ) : (
                <AppText variant="caption1" color="secondary">
                  {currency}
                </AppText>
              )}
            </View>
          </View>
          <View>
            <DateField value={form.date} onChange={(iso) => {
              touch('date');
              update({ date: iso });
            }} />
            <SourceBadge field={fieldOf('date')} style={styles.badge} />
          </View>
        </Section>

        <Section header="Categoría">
          <View>
            <CategoryChips
              categories={categories}
              value={form.category}
              onChange={(key) => {
                touch('category');
                update({ category: key });
              }}
            />
            <SourceBadge field={fieldOf('category')} style={styles.badge} />
          </View>
        </Section>

        <Section
          header={draft.kind === 'income' ? 'Recibido por' : 'Pagado por'}
          footer={overallPayer && form.payerId === '' ? undefined : 'Si no lo sabes, déjalo vacío: se puede completar luego.'}
        >
          <View>
            {members.map((member) => (
              <Row
                key={member.id}
                title={member.name}
                checked={form.payerId === member.id}
                onPress={() => {
                  haptics.selection();
                  touch('payerId');
                  update({ payerId: member.id });
                }}
                accessibilityLabel={`Pagó ${member.name}`}
              />
            ))}
            <SourceBadge field={fieldOf('payerId')} style={styles.badge} />
          </View>
          {overallPayer && overallPayer.memberId !== form.payerId ? (
            <SuggestionRow
              text={`Suele pagar ${memberNamesOf([overallPayer.memberId], group.members)[0] ?? 'alguien'} · ${Math.round(overallPayer.probability * 100)}%`}
              onUse={() => {
                haptics.selection();
                touch('payerId');
                update({ payerId: overallPayer.memberId });
              }}
              accessibilityLabel={`Sugerencia: suele pagar ${memberNamesOf([overallPayer.memberId], group.members)[0] ?? 'alguien'}. Usar`}
            />
          ) : null}
        </Section>

        {byItems ? (
          <Section
            header="Artículos"
            footer="Impuestos y propina se reparten en proporción a lo que consumió cada persona."
          >
            {form.items.map((item, index) => {
              const entry = suggestionsByTitle.get(item.title.trim().toLowerCase());
              // Prefer this member's own statistics when they have enough data (≥ 3 times).
              const entryIndex = suggestion?.items.indexOf(entry as SuggestResult['items'][number]) ?? -1;
              const own = entryIndex >= 0 ? suggestion?.byAuthor?.items[entryIndex]?.[0] ?? null : null;
              const pattern = own && own.total >= 3 ? own : entry?.patterns?.[0] ?? null;
              const names = pattern ? memberNamesOf(pattern.memberIds, group.members) : [];
              return (
                <View key={item.id} style={[styles.item, { borderTopColor: colors.separator }]}>
                  <View style={styles.itemHead}>
                    <AppText variant="footnote" color="secondary" style={styles.flex1}>
                      {`Artículo ${index + 1}`}
                    </AppText>
                    {form.items.length > 1 ? (
                      <Pressable
                        onPress={() => {
                          haptics.selection();
                          update({ items: form.items.filter((line) => line.id !== item.id) });
                        }}
                        hitSlop={10}
                        accessibilityRole="button"
                        accessibilityLabel={`Quitar el artículo ${index + 1}`}
                        style={styles.itemDelete}
                      >
                        <Icon ios="trash" android="delete" size={17} color={colors.negative} />
                      </Pressable>
                    ) : null}
                  </View>
                  <TextField
                    value={item.title}
                    onChangeText={(text) =>
                      update({ items: form.items.map((line) => (line.id === item.id ? { ...line, title: text } : line)) })
                    }
                    placeholder="Producto"
                    maxLength={60}
                    accessibilityLabel={`Concepto del artículo ${index + 1}`}
                  />
                  <SourceBadge field={item.field} style={styles.badge} />
                  <TextField
                    label="Importe"
                    value={item.amountText}
                    onChangeText={(text) =>
                      update({
                        items: form.items.map((line) => (line.id === item.id ? { ...line, amountText: text } : line)),
                      })
                    }
                    placeholder="0,00"
                    keyboardType="decimal-pad"
                    inputMode="decimal"
                    style={styles.right}
                    accessibilityLabel={`Importe del artículo ${index + 1}`}
                  />
                  <View style={styles.qtyRow}>
                    <TextField
                      label="Cantidad"
                      value={item.qtyText}
                      onChangeText={(text) =>
                        update({ items: form.items.map((line) => (line.id === item.id ? { ...line, qtyText: text } : line)) })
                      }
                      placeholder="2"
                      keyboardType="decimal-pad"
                      inputMode="decimal"
                      style={styles.right}
                      accessibilityLabel={`Cantidad del artículo ${index + 1}`}
                    />
                    <TextField
                      label="Unidad"
                      value={item.unit}
                      onChangeText={(text) =>
                        update({ items: form.items.map((line) => (line.id === item.id ? { ...line, unit: text } : line)) })
                      }
                      placeholder="kg, ud"
                      maxLength={10}
                      accessibilityLabel={`Unidad del artículo ${index + 1}`}
                    />
                  </View>
                  <View style={styles.chips}>
                    {members.map((member) => (
                      <Chip
                        key={member.id}
                        label={member.name}
                        selected={item.memberIds.includes(member.id)}
                        onPress={() => {
                          haptics.selection();
                          update({
                            items: form.items.map((line) =>
                              line.id === item.id
                                ? {
                                    ...line,
                                    memberIds: line.memberIds.includes(member.id)
                                      ? line.memberIds.filter((id) => id !== member.id)
                                      : [...line.memberIds, member.id],
                                  }
                                : line,
                            ),
                          });
                        }}
                        accessibilityLabel={`${member.name} en el artículo ${index + 1}`}
                      />
                    ))}
                  </View>
                  {pattern && names.length > 0 ? (
                    <SuggestionRow
                      text={`Normalmente: ${joinNames(names)} · ${pattern.count} de ${pattern.total} veces`}
                      onUse={() => {
                        haptics.selection();
                        update({
                          items: form.items.map((line) =>
                            line.id === item.id ? { ...line, memberIds: [...pattern.memberIds] } : line,
                          ),
                        });
                      }}
                      accessibilityLabel={`Sugerencia para el artículo ${index + 1}: normalmente ${joinNames(names)}. Usar`}
                    />
                  ) : null}
                </View>
              );
            })}

            <View>
              <TextField
                label="Impuestos"
                value={form.taxText}
                onChangeText={(text) => update({ taxText: text })}
                placeholder="0,00"
                keyboardType="decimal-pad"
                inputMode="decimal"
                style={styles.right}
                accessibilityLabel="Impuestos"
              />
            </View>
            <View>
              <TextField
                label="Propina"
                value={form.tipText}
                onChangeText={(text) => update({ tipText: text })}
                placeholder="0,00"
                keyboardType="decimal-pad"
                inputMode="decimal"
                style={styles.right}
                accessibilityLabel="Propina"
              />
            </View>
          </Section>
        ) : (
          <Section
            header="Para quién"
            footer={
              overallPeople && overallPeople.memberIds.some((id) => !form.memberIds.includes(id))
                ? undefined
                : 'Se reparte a partes iguales entre las personas elegidas.'
            }
          >
            <View>
              <View style={styles.chips}>
                {members.map((member) => (
                  <Chip
                    key={member.id}
                    label={member.name}
                    selected={form.memberIds.includes(member.id)}
                    onPress={() => {
                      haptics.selection();
                      touch('memberIds');
                      update({
                        memberIds: form.memberIds.includes(member.id)
                          ? form.memberIds.filter((id) => id !== member.id)
                          : [...form.memberIds, member.id],
                      });
                    }}
                    accessibilityLabel={`${member.name} comparte el gasto`}
                  />
                ))}
              </View>
              <SourceBadge field={fieldOf('memberIds')} style={styles.badge} />
            </View>
            {overallPeople && overallPeople.memberIds.length > 0 ? (
              <SuggestionRow
                text={`Normalmente: ${joinNames(memberNamesOf(overallPeople.memberIds, group.members))} · ${overallPeople.count} de ${overallPeople.total} veces`}
                onUse={() => {
                  haptics.selection();
                  touch('memberIds');
                  update({ memberIds: [...overallPeople.memberIds] });
                }}
                accessibilityLabel={`Sugerencia: normalmente van ${joinNames(memberNamesOf(overallPeople.memberIds, group.members))}. Usar`}
              />
            ) : null}
          </Section>
        )}

        <ReceiptsSection
          gid={gid}
          receipts={form.receipts}
          attachmentUrl={attachmentUrl}
          upload={uploadAttachment}
          onChange={(receipts) => update({ receipts })}
          offline={offline}
        />

        <Section header="Nota (opcional)">
          <TextField
            value={form.note}
            onChangeText={(text) => update({ note: text })}
            placeholder="Para qué fue, con quién…"
            multiline
            maxLength={500}
            accessibilityLabel="Nota (opcional)"
            style={styles.noteInput}
          />
        </Section>

        {itemizationResult.error && byItems ? (
          <View style={styles.note}>
            <AppText variant="footnote" color="warning">
              {itemizationResult.error}
            </AppText>
          </View>
        ) : null}

        {shownErrors.length > 0 ? (
          <Section header="Revisa esto">
            {shownErrors.map((error) => (
              <View key={error} style={styles.errorRow}>
                <Icon ios="exclamationmark.circle" android="error" size={17} color={colors.negative} />
                <AppText variant="subheadline" color="negative" style={styles.flex1}>
                  {error}
                </AppText>
              </View>
            ))}
          </Section>
        ) : null}

        <View style={styles.actions}>
          <Button
            title="Guardar movimiento"
            icon={{ ios: 'checkmark', android: 'check' }}
            onPress={() => void save()}
            disabled={!canSave}
            loading={saving}
            accessibilityHint={
              problems.length > 0 ? 'Faltan datos: revísalos antes de guardar' : 'Crea el movimiento en el grupo'
            }
          />
          <AppText variant="footnote" color="secondary" align="center">
            {`${payerName === '' ? 'Sin pagador' : `Pagó ${payerName}`} · ${
              peopleNames.length === 0 ? 'sin personas' : joinNames(peopleNames)
            }`}
          </AppText>
        </View>
      </ScrollScreen>
    </View>
  );
}

/** A member that still takes part in the draft even if the group archived them. */
function memberTakesPart(member: Member, form: DraftForm): boolean {
  if (form.payerId === member.id) return true;
  if (form.memberIds.includes(member.id)) return true;
  return form.items.some((item) => item.memberIds.includes(member.id));
}

/** "Normalmente: …" with a single tap to use it. */
function SuggestionRow({
  text,
  onUse,
  accessibilityLabel,
}: {
  text: string;
  onUse: () => void;
  accessibilityLabel: string;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.suggestion}>
      <Icon ios="sparkles" android="auto_awesome" size={14} color={colors.tint} />
      <AppText variant="caption1" color="secondary" style={styles.flex1} numberOfLines={2}>
        {text}
      </AppText>
      <Pressable
        onPress={onUse}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        hitSlop={8}
        style={({ pressed }) => [styles.useButton, { backgroundColor: colors.tintSoft, opacity: pressed ? 0.6 : 1 }]}
      >
        <AppText variant="caption1" color="tint" weight="600">
          Usar
        </AppText>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, paddingHorizontal: spacing.lg },
  flex1: { flex: 1 },
  summaryWrap: { paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  summary: { borderRadius: radius.md, padding: spacing.md, gap: 2 },
  badge: { marginLeft: spacing.lg, marginBottom: spacing.sm },
  badgeRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingBottom: spacing.sm },
  item: { borderTopWidth: StyleSheet.hairlineWidth, paddingBottom: spacing.xs },
  itemHead: { flexDirection: 'row', alignItems: 'center', minHeight: 34, paddingLeft: spacing.lg, paddingRight: spacing.sm },
  itemDelete: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  qtyRow: { flexDirection: 'row' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.xs },
  suggestion: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.lg,
    paddingRight: spacing.md,
    paddingVertical: spacing.sm,
  },
  useButton: { paddingHorizontal: spacing.sm + 2, paddingVertical: 5, borderRadius: radius.pill, minHeight: 30, justifyContent: 'center' },
  right: { textAlign: 'right' },
  note: { paddingHorizontal: spacing.lg * 1.5, paddingTop: spacing.sm },
  noteInput: { minHeight: 64, paddingVertical: spacing.sm, textAlignVertical: 'top' },
  errorRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  actions: { marginHorizontal: spacing.lg, marginTop: spacing.xl, gap: spacing.sm },
  saving: { marginRight: spacing.sm },
});
