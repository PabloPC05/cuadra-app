// The "Movimientos" tab: the scheduled movements on top, then the movements grouped by
// day, with a month row showing what that month cost. Rows are memoised and the sections
// are built once per snapshot / query / filter so scrolling stays smooth.

import { memo, useMemo, type ReactNode } from 'react';
import {
  Platform,
  Pressable,
  RefreshControl,
  SectionList,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { AppText, Button, EmptyState, Icon, MoneyText } from '@/components/ui';
import { dayLabel, monthLabel } from '@/lib/dates';
import {
  formatMoney,
  todayISO,
  transactionEffects,
  type Category,
  type Cents,
  type Group,
  type Transaction,
} from '@/lib/domain';
import { radius, SCREEN_MARGIN, spacing, useTheme } from '@/theme';

import {
  FilterChips,
  applyFilters,
  filterChips,
  filtersActive,
  type FilterKey,
  type TransactionFilters,
} from './Filters';
import {
  categoryFor,
  effectText,
  lowerFirst,
  matchesQuery,
  monthKeyOf,
  monthlyExpenseTotals,
  scheduledOn,
  transactionSubtitle,
} from './helpers';

interface Row {
  tx: Transaction;
  subtitle: string;
  /** My share of the movement in group cents, or null when we do not know who I am. */
  effect: Cents | null;
  /** Queued offline, waiting to be sent. */
  pending: boolean;
  /** Future-dated: it does not count yet. */
  scheduled: boolean;
  /** Repeat icon: a recurring template or a movement generated from one. */
  recurring: boolean;
}

interface MonthHead {
  key: string;
  label: string;
  total: Cents;
}

interface Section {
  key: string;
  title: string;
  data: Row[];
  /** Month row above the first day of each month, null for the scheduled section. */
  month: MonthHead | null;
  scheduled: boolean;
}

export interface TransactionsListProps {
  group: Group;
  /** All movements, including scheduled ones. */
  transactions: Transaction[];
  /** Future-dated movements ("Programados"), soonest first. */
  scheduled: Transaction[];
  categories: Category[];
  /** undefined = not chosen yet, '' = just looking. */
  meId: string | undefined;
  query: string;
  filters: TransactionFilters;
  /** Ids of movements queued offline, shown as "Pendiente de enviar". */
  pendingIds: string[];
  header: ReactNode;
  refreshing: boolean;
  onRefresh: () => void;
  /** Long-press menu (edit / duplicate / delete) is only offered when editable. */
  canEdit: boolean;
  onOpenTransaction: (tx: Transaction) => void;
  onLongPressTransaction: (tx: Transaction) => void;
  onAdd: () => void;
  onOpenFilters: () => void;
  onRemoveFilter: (key: FilterKey) => void;
  onClearFilters: () => void;
}

function buildSections(
  group: Group,
  transactions: Transaction[],
  scheduled: Transaction[],
  meId: string | undefined,
  query: string,
  filters: TransactionFilters,
  pendingIds: string[],
): Section[] {
  const today = todayISO();
  const pending = new Set(pendingIds);

  const row = (tx: Transaction): Row => ({
    tx,
    subtitle: transactionSubtitle(tx, group),
    effect: meId ? transactionEffects(tx, group.currency)[meId] ?? 0 : null,
    pending: pending.has(tx.id),
    scheduled: tx.date > today,
    recurring: tx.recurrence !== null || tx.recurringFrom !== null,
  });

  const keep = (tx: Transaction) => matchesQuery(tx, group, query);
  const upcoming = applyFilters(scheduled, filters)
    .filter(keep)
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));

  const scheduledIds = new Set(scheduled.map((tx) => tx.id));
  const past = transactions.filter((tx) => !scheduledIds.has(tx.id));
  // The month totals describe the group, not the current search: they stay put while typing.
  const totals = monthlyExpenseTotals(group, past);

  const filtered = applyFilters(past, filters).filter(keep).sort(
    (a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt),
  );

  const byDay = new Map<string, Row[]>();
  for (const tx of filtered) {
    const entry = row(tx);
    const bucket = byDay.get(tx.date);
    if (bucket) bucket.push(entry);
    else byDay.set(tx.date, [entry]);
  }

  const sections: Section[] = [];
  if (upcoming.length > 0) {
    sections.push({
      key: '__scheduled',
      title: 'Programados',
      data: upcoming.map(row),
      month: null,
      scheduled: true,
    });
  }

  let lastMonth = '';
  for (const [date, data] of byDay) {
    const key = monthKeyOf(date);
    const month: MonthHead | null =
      key === lastMonth ? null : { key, label: monthLabel(key), total: totals.get(key) ?? 0 };
    lastMonth = key;
    sections.push({ key: date, title: dayLabel(date), data, month, scheduled: false });
  }
  return sections;
}

export function TransactionsList({
  group,
  transactions,
  scheduled,
  categories,
  meId,
  query,
  filters,
  pendingIds,
  header,
  refreshing,
  onRefresh,
  canEdit,
  onOpenTransaction,
  onLongPressTransaction,
  onAdd,
  onOpenFilters,
  onRemoveFilter,
  onClearFilters,
}: TransactionsListProps) {
  const { colors } = useTheme();
  // A stable key so a new array with the same ids does not rebuild every section.
  const pendingKey = pendingIds.join(',');
  const sections = useMemo(
    () =>
      buildSections(
        group,
        transactions,
        scheduled,
        meId,
        query,
        filters,
        pendingKey === '' ? [] : pendingKey.split(','),
      ),
    [filters, group, meId, pendingKey, query, scheduled, transactions],
  );
  const active = filtersActive(filters);
  const chipCount = filterChips(filters, group.members, categories).length;
  const searching = query.trim().length > 0;
  const narrowing = searching || active;

  return (
    <SectionList
      sections={sections}
      keyExtractor={(item) => item.tx.id}
      renderItem={({ item, index, section }) => (
        <TransactionRow
          row={item}
          currency={group.currency}
          group={group}
          first={index === 0}
          last={index === section.data.length - 1}
          onOpen={onOpenTransaction}
          onLongPress={canEdit ? onLongPressTransaction : undefined}
        />
      )}
      renderSectionHeader={({ section }) => (
        <View>
          {section.scheduled ? (
            <View style={styles.scheduledHead}>
              <Icon ios="clock" android="schedule" size={14} color={colors.secondaryLabel} />
              <AppText variant="footnote" color="secondary" accessibilityRole="header">
                {section.title}
              </AppText>
            </View>
          ) : (
            <>
              {section.month ? (
                <View
                  accessible
                  accessibilityRole="header"
                  accessibilityLabel={`${section.month.label}, gastado ${formatMoney(section.month.total, group.currency)}`}
                  style={styles.monthRow}
                >
                  <AppText variant="subheadline" weight="600" numberOfLines={1} style={{ flex: 1 }}>
                    {section.month.label}
                  </AppText>
                  <MoneyText
                    cents={section.month.total}
                    currency={group.currency}
                    variant="subheadline"
                    color="secondary"
                  />
                </View>
              ) : null}
              <AppText variant="footnote" color="secondary" accessibilityRole="header" style={styles.sectionHeader}>
                {section.title}
              </AppText>
            </>
          )}
        </View>
      )}
      ListHeaderComponent={
        <View>
          {header}
          <View style={styles.toolbar}>
            <Pressable
              onPress={onOpenFilters}
              accessibilityRole="button"
              accessibilityLabel={chipCount > 0 ? `Filtrar, ${chipCount} filtros activos` : 'Filtrar movimientos'}
              accessibilityHint="Elige tipo, persona, categoría y fechas"
              accessibilityState={{ selected: active }}
              android_ripple={{ color: colors.fill, borderless: true, radius: 18 }}
              style={({ pressed }) => [styles.filterButton, { opacity: pressed ? 0.6 : 1 }]}
            >
              <Icon
                ios="line.3.horizontal.decrease"
                android="filter_list"
                size={17}
                color={active ? colors.tint : colors.label}
              />
              <AppText variant="subheadline" color={active ? 'tint' : 'label'}>
                Filtrar
              </AppText>
            </Pressable>
          </View>
          <FilterChips
            filters={filters}
            members={group.members}
            categories={categories}
            onRemove={onRemoveFilter}
            onClear={onClearFilters}
          />
        </View>
      }
      ListEmptyComponent={
        narrowing ? (
          <EmptyState
            emoji="🔍"
            title="Nada coincide"
            message={searching ? 'Prueba con otra palabra.' : 'No hay movimientos con estos filtros.'}
            action={active ? <Button title="Limpiar filtros" variant="tinted" onPress={onClearFilters} /> : undefined}
          />
        ) : (
          <EmptyState
            emoji="🧾"
            title="Todavía no hay movimientos"
            message="Apunta el primer gasto y Cuadra reparte las cuentas por ti."
            action={<Button title="Añadir el primer gasto" icon={{ ios: 'plus', android: 'add' }} onPress={onAdd} />}
          />
        )
      }
      ListFooterComponent={<View style={styles.footer} />}
      stickySectionHeadersEnabled={false}
      contentInsetAdjustmentBehavior="automatic"
      keyboardDismissMode="on-drag"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.tint} />}
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={styles.content}
    />
  );
}

interface TransactionRowProps {
  row: Row;
  currency: string;
  group: Group;
  first: boolean;
  last: boolean;
  onOpen: (tx: Transaction) => void;
  onLongPress?: (tx: Transaction) => void;
}

const TransactionRow = memo(function TransactionRow({
  row,
  currency,
  group,
  first,
  last,
  onOpen,
  onLongPress,
}: TransactionRowProps) {
  const { colors } = useTheme();
  const { tx, subtitle, effect, pending, scheduled, recurring } = row;
  const category = categoryFor(group, tx.category);
  const effectLabel = effect === null ? null : effectText(effect, currency);
  const status = pending ? 'pendiente de enviar' : scheduled ? `programado, ${scheduledOn(tx.date)}` : null;
  const label = [
    tx.title,
    formatMoney(tx.amount, tx.currency),
    lowerFirst(subtitle),
    effectLabel,
    status,
  ]
    .filter(Boolean)
    .join(', ');
  const hint = onLongPress
    ? 'Abre el movimiento; mantén pulsado para editarlo, duplicarlo o eliminarlo'
    : 'Abre el movimiento';

  return (
    <View style={{ marginHorizontal: SCREEN_MARGIN }}>
      <View
        style={{
          backgroundColor: colors.card,
          borderTopLeftRadius: first ? radius.md : 0,
          borderTopRightRadius: first ? radius.md : 0,
          borderBottomLeftRadius: last ? radius.md : 0,
          borderBottomRightRadius: last ? radius.md : 0,
          overflow: 'hidden',
        }}
      >
        {first ? null : (
          <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.separator, marginLeft: 60 }} />
        )}
        <Pressable
          onPress={() => onOpen(tx)}
          onLongPress={onLongPress ? () => onLongPress(tx) : undefined}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint={hint}
          android_ripple={{ color: colors.fill }}
          style={({ pressed }) => [
            styles.row,
            pressed && Platform.OS !== 'android' ? { backgroundColor: colors.fill } : null,
          ]}
        >
          <View style={[styles.tile, { backgroundColor: colors.cardElevated }]}>
            <Text style={styles.emoji} allowFontScaling={false} accessibilityElementsHidden importantForAccessibility="no">
              {category.emoji}
            </Text>
          </View>
          <View style={styles.rowText}>
            <View style={styles.titleRow}>
              <AppText numberOfLines={1} style={{ flexShrink: 1 }}>
                {tx.title}
              </AppText>
              {recurring ? (
                <Icon ios="repeat" android="repeat" size={12} color={colors.secondaryLabel} />
              ) : null}
            </View>
            <AppText variant="subheadline" color="secondary" numberOfLines={1}>
              {subtitle}
              {scheduled ? ` · ${scheduledOn(tx.date)}` : ''}
            </AppText>
            {pending ? (
              <AppText variant="caption1" color="warning" numberOfLines={1}>
                Pendiente de enviar
              </AppText>
            ) : null}
          </View>
          <View style={styles.rowSide}>
            <AppText tabular numberOfLines={1}>
              {formatMoney(tx.amount, tx.currency)}
            </AppText>
            {effectLabel ? (
              <AppText
                variant="caption1"
                tabular
                numberOfLines={1}
                color={effect !== null && effect > 0 ? 'positive' : effect !== null && effect < 0 ? 'negative' : 'secondary'}
              >
                {effectLabel}
              </AppText>
            ) : null}
          </View>
        </Pressable>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  content: { paddingBottom: spacing.xxl },
  footer: { height: spacing.xxl * 3 },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingHorizontal: SCREEN_MARGIN,
    marginTop: spacing.md,
  },
  filterButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 34,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
  },
  monthRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginHorizontal: SCREEN_MARGIN,
    marginTop: spacing.xl,
    marginBottom: 6,
    paddingHorizontal: spacing.lg,
  },
  scheduledHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginHorizontal: SCREEN_MARGIN + spacing.lg,
    marginTop: spacing.xl,
    marginBottom: 6,
  },
  sectionHeader: {
    marginHorizontal: SCREEN_MARGIN + spacing.lg,
    marginTop: spacing.md,
    marginBottom: 6,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: 10,
    minHeight: 56,
  },
  tile: { width: 36, height: 36, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
  emoji: { fontSize: 19, lineHeight: 24 },
  rowText: { flex: 1, gap: 2 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  rowSide: { alignItems: 'flex-end', gap: 2, maxWidth: '46%' },
});
