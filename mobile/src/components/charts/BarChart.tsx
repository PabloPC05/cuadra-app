// Vertical bars for the "Evolución" chart (react-native-svg). One bar per period bucket,
// centred on a zero line so months with more income than expenses hang below it. Tapping
// a bar shows its amount above the plot; with many buckets the chart scrolls sideways and
// the axis labels thin out so they never collide. Screen readers get one summary sentence
// built by the caller plus the full value list when the series is short.

import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import Svg, { Line, Rect } from 'react-native-svg';

import { AppText } from '@/components/ui';
import { haptics } from '@/lib/haptics';
import { SCREEN_MARGIN, spacing, useTheme } from '@/theme';

export interface BarDatum {
  key: string;
  /** Short axis label: "3 dic", "dic", "T1", "2026". */
  label: string;
  /** Signed value; negative bars grow downwards. */
  value: number;
  /** Longer label for the caption: "diciembre de 2026". */
  title: string;
}

export interface BarChartProps {
  data: BarDatum[];
  /** Formats an amount, e.g. (cents) => formatMoney(cents, currency). */
  formatValue: (value: number) => string;
  /** Colour of the positive bars; defaults to the theme tint. */
  color?: string;
  /** Colour of the negative bars; defaults to the theme negative colour. */
  negativeColor?: string;
  /** Height of the plot area in points. */
  height?: number;
  /** Maximum bar width in points; bars stay centred in their slot. */
  barWidth?: number;
  /** Caption shown while no bar is selected. */
  hint?: string;
  /** Sentence read by VoiceOver, summarising the series. Required: the chart is one element. */
  accessibilityLabel: string;
  emptyMessage?: string;
}

/** Minimum slot width before the plot starts scrolling. */
const MIN_SLOT = 26;

export function BarChart({
  data,
  formatValue,
  color,
  negativeColor,
  height = 150,
  barWidth = 30,
  hint = 'Toca una barra para ver su importe',
  accessibilityLabel,
  emptyMessage = 'Sin datos en este periodo',
}: BarChartProps) {
  const { colors } = useTheme();
  const window = useWindowDimensions();
  const [selected, setSelected] = useState<string | null>(null);

  const geometry = useMemo(() => {
    // The chart sits inside a card with 16 pt of padding on each side.
    const available = Math.max(160, window.width - 2 * SCREEN_MARGIN - 2 * spacing.lg);
    const slot = Math.max(MIN_SLOT, available / Math.max(1, data.length));
    const width = Math.max(available, data.length * slot);
    const max = Math.max(0, ...data.map((datum) => datum.value));
    const min = Math.min(0, ...data.map((datum) => datum.value));
    const span = max - min || 1;
    const yOf = (value: number) => height - ((value - min) / span) * height;
    return {
      slot,
      width,
      bar: Math.min(barWidth, Math.max(8, slot * 0.62)),
      y: yOf,
      zero: yOf(0),
      max,
    };
  }, [data, window.width, height, barWidth]);

  const current = data.find((datum) => datum.key === selected) ?? null;
  // A bucket can disappear when the filters change: drop the stale selection.
  const activeKey = current ? current.key : null;

  if (data.length === 0) {
    return (
      <View style={styles.empty}>
        <AppText variant="subheadline" color="secondary">{emptyMessage}</AppText>
      </View>
    );
  }

  // With narrow slots only every n-th label is drawn, so they never overlap.
  const labelEvery = Math.ceil(34 / geometry.slot);

  return (
    <View>
      <View style={styles.caption}>
        {current ? (
          <AppText variant="subheadline" tabular>
            {current.title} · {formatValue(current.value)}
          </AppText>
        ) : (
          <AppText variant="footnote" color="secondary">{hint}</AppText>
        )}
      </View>

      <View accessible accessibilityRole="image" accessibilityLabel={accessibilityLabel}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          bounces={false}
          contentContainerStyle={{ width: geometry.width }}
        >
          <View style={{ width: geometry.width }}>
            <Svg width={geometry.width} height={height + StyleSheet.hairlineWidth}>
              <Line
                x1={0}
                y1={geometry.y(geometry.max)}
                x2={geometry.width}
                y2={geometry.y(geometry.max)}
                stroke={colors.separator}
                strokeWidth={StyleSheet.hairlineWidth}
              />
              {data.map((datum, index) => {
                const top = Math.min(geometry.zero, geometry.y(datum.value));
                const barHeight = Math.max(2, Math.abs(geometry.y(datum.value) - geometry.zero));
                const isSelected = datum.key === activeKey;
                return (
                  <Rect
                    key={datum.key}
                    x={index * geometry.slot + (geometry.slot - geometry.bar) / 2}
                    y={top}
                    width={geometry.bar}
                    height={barHeight}
                    rx={Math.min(4, geometry.bar / 2)}
                    fill={datum.value < 0 ? negativeColor ?? colors.negative : color ?? colors.tint}
                    opacity={activeKey !== null && !isSelected ? 0.4 : 1}
                  />
                );
              })}
              <Line
                x1={0}
                y1={geometry.zero}
                x2={geometry.width}
                y2={geometry.zero}
                stroke={colors.separator}
                strokeWidth={StyleSheet.hairlineWidth}
              />
              {/* Whole column tappable: the bar itself is often only a few points wide. */}
              {data.map((datum, index) => (
                <Rect
                  key={`hit-${datum.key}`}
                  x={index * geometry.slot}
                  y={0}
                  width={geometry.slot}
                  height={height}
                  fill="transparent"
                  onPress={() => {
                    haptics.selection();
                    setSelected((previous) => (previous === datum.key ? null : datum.key));
                  }}
                />
              ))}
            </Svg>

            <View style={[styles.axis, { width: geometry.width }]}>
              {data.map((datum, index) => (
                <View key={datum.key} style={{ width: geometry.slot, alignItems: 'center' }}>
                  {index % labelEvery === 0 ? (
                    <AppText variant="caption2" color="secondary" numberOfLines={1}>
                      {datum.label}
                    </AppText>
                  ) : null}
                </View>
              ))}
            </View>
          </View>
        </ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  caption: { paddingBottom: spacing.sm, minHeight: 20 },
  axis: { flexDirection: 'row', paddingTop: 4 },
  empty: { paddingVertical: spacing.lg },
});
