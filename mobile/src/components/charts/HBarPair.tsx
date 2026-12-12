// Two horizontal bars per row ("Pagado" vs "Consumido"), scaled to the largest value of
// the list. The formatted number sits at the end of every bar and the legend names the
// two series, so the colour is never the only signal. Rows can be dimmed (archived
// members) and carry an optional leading view (an avatar).

import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui';
import { spacing, useTheme } from '@/theme';

export interface HBarPairDatum {
  key: string;
  /** Row title, e.g. the member name. */
  label: string;
  /** Optional leading view (Avatar, Icon). */
  leading?: ReactNode;
  /** Draws the row muted (archived members). */
  dimmed?: boolean;
  /** First series value in cents. */
  first: number;
  /** Second series value in cents. */
  second: number;
  /** Formatted first value ("12,00 €"). */
  firstText: string;
  /** Formatted second value. */
  secondText: string;
  /** Full sentence read by VoiceOver. */
  accessibilityLabel: string;
}

export interface HBarPairProps {
  data: HBarPairDatum[];
  /** Names of the two series: "Pagado" / "Consumido". */
  labels: { first: string; second: string };
  /** Colours of the two series. */
  colors: { first: string; second: string };
  /** Optional maximum; defaults to the largest value. */
  max?: number;
  emptyMessage?: string;
}

function fraction(value: number, max: number): `${number}%` {
  if (!(max > 0) || !(value > 0)) return '0%';
  return `${Math.min(100, (value / max) * 100)}%` as `${number}%`;
}

export function HBarPair({ data, labels, colors, max, emptyMessage = 'Sin datos en este periodo' }: HBarPairProps) {
  const theme = useTheme();

  if (data.length === 0) {
    return (
      <View style={styles.empty}>
        <AppText variant="subheadline" color="secondary">{emptyMessage}</AppText>
      </View>
    );
  }

  const top = max ?? Math.max(1, ...data.flatMap((datum) => [datum.first, datum.second]));

  return (
    <View>
      <View style={styles.legend}>
        <LegendEntry color={colors.first} label={labels.first} />
        <LegendEntry color={colors.second} label={labels.second} />
      </View>
      {data.map((datum, index) => (
        <View
          key={datum.key}
          accessible
          accessibilityLabel={datum.accessibilityLabel}
          style={[
            styles.row,
            index > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.separator } : null,
            datum.dimmed ? styles.dimmed : null,
          ]}
        >
          {datum.leading}
          <View style={styles.main}>
            <AppText variant="subheadline" numberOfLines={1}>{datum.label}</AppText>
            <PairBar value={datum.first} text={datum.firstText} color={colors.first} max={top} />
            <PairBar value={datum.second} text={datum.secondText} color={colors.second} max={top} />
          </View>
        </View>
      ))}
    </View>
  );
}

function LegendEntry({ color, label }: { color: string; label: string }) {
  return (
    <View style={styles.legendEntry}>
      <View style={[styles.swatch, { backgroundColor: color }]} />
      <AppText variant="caption1" color="secondary">{label}</AppText>
    </View>
  );
}

function PairBar({ value, text, color, max }: { value: number; text: string; color: string; max: number }) {
  const { colors } = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={styles.barRow}
    >
      <View style={[styles.track, { backgroundColor: colors.fill }]}>
        <View style={[styles.fill, { width: fraction(value, max), backgroundColor: color }]} />
      </View>
      <AppText variant="caption1" color="secondary" tabular style={styles.value} numberOfLines={1}>
        {text}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  legend: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.lg,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  legendEntry: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  swatch: { width: 10, height: 10, borderRadius: 3 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  dimmed: { opacity: 0.5 },
  main: { flex: 1, gap: 5 },
  barRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  track: { flex: 1, height: 7, borderRadius: 4, overflow: 'hidden' },
  fill: { height: 7, borderRadius: 4 },
  value: { minWidth: 78, textAlign: 'right' },
  empty: { paddingHorizontal: spacing.lg, paddingVertical: spacing.lg },
});
