// The "Estadísticas" tab: filters (period + person) and the four views of the group's
// money — evolution over time, categories, people (paid vs consumed) and currencies.
// Every number comes from the shared domain (filteredStats, toGroupCents) so the app, the
// web client and the server count the same way. Charts are drawn with react-native-svg
// primitives from src/components/charts; the legend always repeats the numbers, so colour
// is never the only signal.

import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import SegmentedControl, {
  type SegmentedControlProps,
} from '@react-native-segmented-control/segmented-control';
import { useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';

import {
  BarChart,
  DonutChart,
  GRANULARITIES,
  HBarPair,
  categoryColor,
  daysBetween,
  granularityForSpan,
  granularityLabel,
  paletteColor,
  seriesTotal,
  timeBuckets,
  type BarDatum,
  type DonutSlice,
  type Granularity,
  type HBarPairDatum,
  type TimeBucket,
} from '@/components/charts';
import {
  AppText,
  Avatar,
  Chip,
  EmptyState,
  Icon,
  MoneyText,
  Row,
  Section,
  TextField,
} from '@/components/ui';
import { presentActions } from '@/components/ui/ActionSheet';
import { dateFromIso, isoFromDate, longDate } from '@/lib/dates';
import {
  activeTransactions,
  categoryInfo,
  currencyInfo,
  filteredStats,
  formatMoney,
  isISODate,
  toGroupCents,
  todayISO,
  type Cents,
  type Group,
  type ISODate,
  type Member,
  type StatsFilter,
  type Transaction,
} from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { useGroup } from '@/lib/store';
import { SCREEN_MARGIN, spacing, useTheme } from '@/theme';

export interface StatsTabProps {
  group: Group;
  transactions: Transaction[];
}

type PeriodKey = 'all' | 'month' | 'lastMonth' | 'year' | 'custom';

const PERIODS: { key: PeriodKey; label: string }[] = [
  { key: 'all', label: 'Todo' },
  { key: 'month', label: 'Este mes' },
  { key: 'lastMonth', label: 'Mes pasado' },
  { key: 'year', label: 'Este año' },
  { key: 'custom', label: 'Personalizado' },
];

interface DateRange {
  from?: ISODate;
  to?: ISODate;
}

// The package types its control as a pre-React-19 class component, which the current JSX
// typings reject; the runtime component is a normal function component.
const Segments = SegmentedControl as unknown as ComponentType<SegmentedControlProps>;

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** First and last day of the month at `offset` months from the current one (0 = this month). */
function monthBounds(offset: number): DateRange {
  const today = todayISO();
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const date = new Date(year, month - 1 + offset, 1);
  const y = date.getFullYear();
  const m = date.getMonth() + 1;
  const lastDay = new Date(y, m, 0).getDate();
  return { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(lastDay)}` };
}

function periodRange(period: PeriodKey, customFrom: ISODate, customTo: ISODate): DateRange {
  switch (period) {
    case 'month':
      return monthBounds(0);
    case 'lastMonth':
      return monthBounds(-1);
    case 'year': {
      const year = todayISO().slice(0, 4);
      return { from: `${year}-01-01`, to: `${year}-12-31` };
    }
    case 'custom':
      return { from: customFrom, to: customTo };
    default:
      return {};
  }
}

/**
 * Same selection as filteredStats (shared/domain.ts): inclusive dates and transactions
 * where the member paid or has a share. Used for the counts and the charts, which the
 * domain's GroupStats does not provide.
 */
function matchesFilter(tx: Transaction, range: DateRange, memberId: string): boolean {
  if (range.from !== undefined && tx.date < range.from) return false;
  if (range.to !== undefined && tx.date > range.to) return false;
  if (memberId !== '') {
    const paid = tx.payers.some((payer) => payer.memberId === memberId);
    const shared = tx.split.parts.some((part) => part.memberId === memberId);
    if (!paid && !shared) return false;
  }
  return true;
}

interface CategoryEntry {
  key: string;
  label: string;
  emoji: string;
  color: string;
  amount: Cents;
  /** Rounded percentage of the category total. */
  share: number;
}

function evolutionSummary(buckets: TimeBucket[], unit: Granularity, currency: string): string {
  const first = buckets[0];
  const last = buckets[buckets.length - 1];
  if (!first || !last) return 'Sin datos en el periodo';
  const head = `Gráfico de barras por ${granularityLabel(unit, buckets.length !== 1)}, de ${first.longLabel} a ${last.longLabel}. Total ${formatMoney(seriesTotal(buckets), currency)}`;
  if (buckets.length <= 8) {
    const values = buckets
      .map((bucket) => `${bucket.longLabel}, ${formatMoney(bucket.value, currency)}`)
      .join('; ');
    return `${head}. ${values}.`;
  }
  let peak = first;
  let low = first;
  for (const bucket of buckets) {
    if (bucket.value > peak.value) peak = bucket;
    if (bucket.value < low.value) low = bucket;
  }
  return `${head}. Máximo ${formatMoney(peak.value, currency)} en ${peak.longLabel}; mínimo ${formatMoney(low.value, currency)} en ${low.longLabel}.`;
}

function categorySummary(entries: CategoryEntry[], currency: string): string {
  if (entries.length === 0) return 'Sin gastos por categoría';
  const detail = entries
    .map((entry) => `${entry.label}, ${formatMoney(entry.amount, currency)}, ${entry.share} por ciento`)
    .join('; ');
  return `Gasto por categoría, ${entries.length} categorías: ${detail}.`;
}

export function StatsTab({ group, transactions }: StatsTabProps) {
  const { colors, dark } = useTheme();
  const groupState = useGroup(group.id, { live: false });

  const [period, setPeriod] = useState<PeriodKey>('all');
  const [personId, setPersonId] = useState('');
  const [customFrom, setCustomFrom] = useState<ISODate>(() => monthBounds(0).from ?? todayISO());
  const [customTo, setCustomTo] = useState<ISODate>(() => todayISO());
  // null = pick the granularity automatically from the length of the period.
  const [granularity, setGranularity] = useState<Granularity | null>(null);

  const today = todayISO();
  const active = useMemo(() => activeTransactions(transactions, today), [transactions, today]);
  const range = useMemo(() => periodRange(period, customFrom, customTo), [period, customFrom, customTo]);
  const filter = useMemo<StatsFilter>(
    () => ({ from: range.from, to: range.to, memberId: personId === '' ? undefined : personId }),
    [range, personId],
  );
  const stats = useMemo(() => filteredStats(group, active, filter), [group, active, filter]);
  const matching = useMemo(
    () => active.filter((tx) => matchesFilter(tx, range, personId)),
    [active, range, personId],
  );

  const members = useMemo(
    () => new Map<string, Member>(group.members.map((member) => [member.id, member])),
    [group.members],
  );
  const meId = groupState.meMember ? groupState.meMember.id : null;
  const selectedPerson = personId === '' ? null : members.get(personId) ?? null;

  // Span of the selected period, used to choose a starting granularity for the chart.
  const spanDays = useMemo(() => {
    let first: ISODate | null = null;
    let last: ISODate | null = null;
    for (const tx of matching) {
      if (first === null || tx.date < first) first = tx.date;
      if (last === null || tx.date > last) last = tx.date;
    }
    const from = range.from ?? first;
    const to = range.to ?? last;
    if (from === null || to === null) return 0;
    return Math.max(0, daysBetween(from, to));
  }, [matching, range]);

  const unit: Granularity = granularity ?? granularityForSpan(spanDays);
  const unitIndex = Math.max(0, GRANULARITIES.findIndex((entry) => entry.key === unit));

  const buckets = useMemo(
    () =>
      timeBuckets({
        group,
        txs: matching,
        from: range.from,
        to: range.to,
        granularity: unit,
      }),
    [group, matching, range, unit],
  );

  const barData = useMemo<BarDatum[]>(
    () =>
      buckets.map((bucket) => ({
        key: bucket.key,
        label: bucket.label,
        title: bucket.longLabel,
        value: bucket.value,
      })),
    [buckets],
  );

  const expenseCount = useMemo(
    () => matching.filter((tx) => tx.kind === 'expense').length,
    [matching],
  );

  const categoryEntries = useMemo<CategoryEntry[]>(() => {
    const positive = stats.byCategory.filter((entry) => entry.amount > 0);
    const total = positive.reduce((sum, entry) => sum + entry.amount, 0);
    return positive.map((entry) => {
      const info = categoryInfo(group, entry.category);
      return {
        key: entry.category,
        label: info.label,
        emoji: info.emoji,
        color: categoryColor(group, entry.category),
        amount: entry.amount,
        share: total > 0 ? Math.round((entry.amount / total) * 100) : 0,
      };
    });
  }, [group, stats.byCategory]);

  const donutSlices = useMemo<DonutSlice[]>(
    () =>
      categoryEntries.map((entry) => ({
        key: entry.key,
        label: entry.label,
        value: entry.amount,
        color: entry.color,
      })),
    [categoryEntries],
  );

  const categoryTotal = useMemo(
    () => categoryEntries.reduce((sum, entry) => sum + entry.amount, 0),
    [categoryEntries],
  );

  const people = useMemo(
    () => stats.byMember.filter((entry) => entry.paid !== 0 || entry.share !== 0),
    [stats.byMember],
  );

  const personRows = useMemo<HBarPairDatum[]>(
    () =>
      people.flatMap((entry) => {
        const member = members.get(entry.memberId);
        if (!member) return [];
        return [
          {
            key: entry.memberId,
            label: member.archived ? `${member.name} · archivado` : member.name,
            leading: <Avatar member={member} size={28} />,
            dimmed: member.archived,
            first: entry.paid,
            second: entry.share,
            firstText: formatMoney(entry.paid, group.currency),
            secondText: formatMoney(entry.share, group.currency),
            accessibilityLabel: `${member.name}${member.archived ? ', archivado' : ''}: pagó ${formatMoney(entry.paid, group.currency)}, consumió ${formatMoney(entry.share, group.currency)}`,
          },
        ];
      }),
    [people, members, group.currency],
  );

  const currencies = useMemo(() => {
    const sums = new Map<string, { original: Cents; converted: Cents }>();
    for (const tx of matching) {
      if (tx.kind === 'transfer') continue;
      const sign = tx.kind === 'income' ? -1 : 1;
      const current = sums.get(tx.currency) ?? { original: 0, converted: 0 };
      current.original += sign * tx.amount;
      current.converted += sign * toGroupCents(tx, group.currency);
      sums.set(tx.currency, current);
    }
    return [...sums.entries()]
      .map(([code, value]) => ({ code, ...value }))
      .sort((a, b) => {
        if (a.code === group.currency) return -1;
        if (b.code === group.currency) return 1;
        return Math.abs(b.converted) - Math.abs(a.converted);
      });
  }, [matching, group.currency]);

  const myShare = meId !== null ? stats.byMember.find((entry) => entry.memberId === meId)?.share ?? 0 : null;
  const showMyShare = myShare !== null && (personId === '' || personId === meId);
  const average = people.length > 0 ? Math.round(stats.total / people.length) : 0;

  const periodText = useMemo(() => {
    if (range.from !== undefined && range.to !== undefined) {
      return range.from === range.to
        ? longDate(range.from)
        : `Del ${longDate(range.from)} al ${longDate(range.to)}`;
    }
    if (range.from !== undefined) return `Desde el ${longDate(range.from)}`;
    if (range.to !== undefined) return `Hasta el ${longDate(range.to)}`;
    return 'Todo el historial del grupo';
  }, [range]);

  const selectPeriod = (key: PeriodKey) => {
    if (key === period) return;
    haptics.selection();
    setPeriod(key);
    setGranularity(null);
  };

  const selectGranularity = (index: number) => {
    const next = GRANULARITIES[index];
    if (!next || next.key === unit) return;
    haptics.selection();
    setGranularity(next.key);
  };

  const openPerson = () => {
    presentActions({
      title: 'Persona',
      message: 'Estadísticas de todo el grupo o de una sola persona.',
      actions: [
        { label: 'Todos', onPress: () => { haptics.selection(); setPersonId(''); } },
        ...group.members.map((member) => ({
          label: member.archived ? `${member.name} · archivado` : member.name,
          onPress: () => { haptics.selection(); setPersonId(member.id); },
        })),
      ],
    });
  };

  const setFrom = (value: ISODate) => {
    setCustomFrom(value);
    if (value > customTo) setCustomTo(value);
  };

  const setTo = (value: ISODate) => {
    setCustomTo(value);
    if (value < customFrom) setCustomFrom(value);
  };

  const hasAny = active.length > 0;
  const hasMatches = matching.length > 0;

  return (
    <View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.chipsScroll}
        contentContainerStyle={styles.chips}
      >
        {PERIODS.map((entry) => (
          <Chip
            key={entry.key}
            label={entry.label}
            selected={period === entry.key}
            onPress={() => selectPeriod(entry.key)}
          />
        ))}
      </ScrollView>

      <Section style={{ marginTop: spacing.sm }}>
        <Row
          title="Persona"
          subtitle={selectedPerson === null ? 'Todo el grupo' : undefined}
          leading={
            selectedPerson ? (
              <Avatar member={selectedPerson} size={28} />
            ) : (
              <Icon ios="person.2.fill" android="group" size={20} color={colors.tint} />
            )
          }
          value={selectedPerson ? selectedPerson.name : 'Todos'}
          chevron
          onPress={openPerson}
          accessibilityLabel={`Persona: ${selectedPerson ? selectedPerson.name : 'todos'}`}
          accessibilityHint="Elige de quién quieres ver las estadísticas"
        />
        {period === 'custom' ? (
          <FilterDateField
            title="Desde"
            value={customFrom}
            onChange={setFrom}
            maximumDate={dateFromIso(customTo)}
          />
        ) : null}
        {period === 'custom' ? (
          <FilterDateField
            title="Hasta"
            value={customTo}
            onChange={setTo}
            minimumDate={dateFromIso(customFrom)}
          />
        ) : null}
      </Section>

      {!hasAny ? (
        <EmptyState
          emoji="📊"
          title="Aún no hay números"
          message="Cuando apuntes gastos verás aquí la evolución, el reparto por categoría y lo que ha pagado y consumido cada persona."
        />
      ) : !hasMatches ? (
        <EmptyState
          emoji="🔍"
          title="Sin datos en este periodo"
          message="Prueba con otro periodo u otra persona."
        />
      ) : (
        <>
          <Section header="Resumen" footer={periodText}>
            <View style={styles.summaryRow}>
              <StatCell label="Total gastado">
                <MoneyText cents={stats.total} currency={group.currency} variant="title3" />
              </StatCell>
              {showMyShare ? (
                <StatCell label="Mi parte">
                  <MoneyText cents={myShare ?? 0} currency={group.currency} variant="title3" />
                </StatCell>
              ) : (
                <StatCell label="Gastos">
                  <AppText variant="title3" tabular>{expenseCount}</AppText>
                </StatCell>
              )}
            </View>
            <View style={styles.summaryRow}>
              <StatCell label="Media por persona">
                <MoneyText cents={average} currency={group.currency} variant="title3" />
              </StatCell>
              {showMyShare ? (
                <StatCell label="Gastos">
                  <AppText variant="title3" tabular>{expenseCount}</AppText>
                </StatCell>
              ) : (
                <StatCell label="Personas">
                  <AppText variant="title3" tabular>{people.length}</AppText>
                </StatCell>
              )}
            </View>
          </Section>

          <Section
            header="Evolución"
            footer="Gastos menos ingresos, en la moneda del grupo. Los pagos entre personas no cuentan."
          >
            <View style={styles.segmented}>
              <Segments
                values={GRANULARITIES.map((entry) => entry.short)}
                selectedIndex={unitIndex}
                onChange={(event) => selectGranularity(event.nativeEvent.selectedSegmentIndex)}
                tintColor={colors.tint}
                appearance={dark ? 'dark' : 'light'}
                fontStyle={{ color: colors.label, fontSize: 12 }}
                activeFontStyle={{ color: colors.onTint, fontSize: 12, fontWeight: '600' }}
              />
            </View>
            <View style={styles.chart}>
              <BarChart
                data={barData}
                formatValue={(value) => formatMoney(value, group.currency, { signed: value > 0 })}
                accessibilityLabel={evolutionSummary(buckets, unit, group.currency)}
                hint="Toca una barra para ver su importe"
                emptyMessage="Sin movimientos en este periodo"
              />
            </View>
          </Section>

          <Section header="Por categoría" separatorInset={56}>
            {categoryEntries.length === 0 ? (
              <View style={styles.donut}>
                <AppText variant="subheadline" color="secondary">
                  Sin gastos por categoría en este periodo
                </AppText>
              </View>
            ) : (
              [
                <View key="donut" style={styles.donut}>
                  <DonutChart
                    slices={donutSlices}
                    centerCaption="Total"
                    centerValue={formatMoney(categoryTotal, group.currency)}
                    accessibilityLabel={categorySummary(categoryEntries, group.currency)}
                  />
                </View>,
                ...categoryEntries.map((entry) => (
                  <CategoryLegendRow key={entry.key} entry={entry} currency={group.currency} />
                )),
              ]
            )}
          </Section>

          <Section
            header="Por persona"
            footer="Pagado es lo que puso cada persona; consumido, la parte que le corresponde."
            separatorInset={56}
          >
            <HBarPair
              data={personRows}
              labels={{ first: 'Pagado', second: 'Consumido' }}
              colors={{ first: colors.tint, second: paletteColor(1) }}
              emptyMessage="Nadie ha pagado ni consumido en este periodo"
            />
          </Section>

          {currencies.length > 1 ? (
            <Section
              header="Por moneda"
              footer={`Cada movimiento se convierte con su cambio a ${group.currency}.`}
            >
              {currencies.map((entry) => (
                <Row
                  key={entry.code}
                  title={entry.code}
                  subtitle={currencyInfo(entry.code).name}
                  value={
                    <View style={styles.currencyValue}>
                      <MoneyText cents={entry.original} currency={entry.code} variant="subheadline" />
                      {entry.code !== group.currency ? (
                        <AppText variant="caption1" color="secondary" tabular>
                          ≈ {formatMoney(entry.converted, group.currency)}
                        </AppText>
                      ) : null}
                    </View>
                  }
                />
              ))}
            </Section>
          ) : null}
        </>
      )}
    </View>
  );
}

/** Two-line summary cell of the "Resumen" card. */
function StatCell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={styles.statCell}>
      <AppText variant="footnote" color="secondary" numberOfLines={1}>{label}</AppText>
      {children}
    </View>
  );
}

function CategoryLegendRow({ entry, currency }: { entry: CategoryEntry; currency: string }) {
  return (
    <View
      accessible
      accessibilityLabel={`${entry.label}, ${formatMoney(entry.amount, currency)}, ${entry.share} % del total`}
      style={styles.categoryRow}
    >
      <View style={[styles.dot, { backgroundColor: entry.color }]} />
      <Text style={styles.emoji} allowFontScaling={false} accessibilityElementsHidden importantForAccessibility="no">
        {entry.emoji}
      </Text>
      <View style={styles.categoryMain}>
        <AppText numberOfLines={1}>{entry.label}</AppText>
        <AppText variant="caption1" color="secondary" tabular>{entry.share} % del total</AppText>
      </View>
      <MoneyText cents={entry.amount} currency={currency} variant="subheadline" />
    </View>
  );
}

/** Date row for the custom period: inline calendar on iOS, native dialog on Android, text on web. */
function FilterDateField({
  title,
  value,
  onChange,
  minimumDate,
  maximumDate,
}: {
  title: string;
  value: ISODate;
  onChange: (iso: ISODate) => void;
  minimumDate?: Date;
  maximumDate?: Date;
}) {
  const { colors, dark } = useTheme();
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  if (Platform.OS === 'web') {
    return (
      <TextField
        label={title}
        value={draft}
        onChangeText={(text) => {
          setDraft(text);
          const iso = text.trim();
          if (isISODate(iso)) onChange(iso);
        }}
        placeholder="AAAA-MM-DD"
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={10}
        onBlur={() => setDraft(value)}
        accessibilityLabel={title}
        accessibilityHint="Escríbela como año, mes y día"
      />
    );
  }

  if (Platform.OS === 'android') {
    return (
      <Row
        title={title}
        value={longDate(value)}
        chevron
        accessibilityLabel={`${title}, ${longDate(value)}`}
        accessibilityHint="Abre el calendario"
        onPress={() =>
          DateTimePickerAndroid.open({
            value: dateFromIso(value),
            mode: 'date',
            minimumDate,
            maximumDate,
            onValueChange: (_event, date) => onChange(isoFromDate(date)),
          })
        }
      />
    );
  }

  return (
    <View>
      <Row
        title={title}
        value={longDate(value)}
        chevron
        accessibilityLabel={`${title}, ${longDate(value)}`}
        accessibilityHint="Muestra u oculta el calendario"
        onPress={() => setExpanded((open) => !open)}
      />
      {expanded ? (
        <View style={styles.calendar}>
          <DateTimePicker
            value={dateFromIso(value)}
            mode="date"
            display="inline"
            locale="es-ES"
            minimumDate={minimumDate}
            maximumDate={maximumDate}
            themeVariant={dark ? 'dark' : 'light'}
            accentColor={colors.tint}
            onValueChange={(_event, date) => onChange(isoFromDate(date))}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  chipsScroll: { flexGrow: 0, marginTop: spacing.md },
  chips: { flexDirection: 'row', gap: spacing.sm, paddingHorizontal: SCREEN_MARGIN, paddingVertical: spacing.xs },
  summaryRow: { flexDirection: 'row', gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  statCell: { flex: 1, gap: 2 },
  segmented: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.sm },
  chart: { paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
  donut: { alignItems: 'center', paddingVertical: spacing.lg },
  categoryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: 10,
    minHeight: 52,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  emoji: { fontSize: 20, lineHeight: 24, width: 24, textAlign: 'center' },
  categoryMain: { flex: 1, gap: 1 },
  currencyValue: { alignItems: 'flex-end', gap: 1 },
  calendar: { alignItems: 'center', paddingBottom: spacing.sm },
});
