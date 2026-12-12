// Donut chart for "Por categoría": one arc per slice drawn with a dashed stroke on a
// circle (react-native-svg), so a single slice filling 100 % still renders correctly.
// The middle shows the total; the numbers live in the legend, never only in the colour.

import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle, G } from 'react-native-svg';

import { AppText } from '@/components/ui';
import { spacing, useTheme } from '@/theme';

export interface DonutSlice {
  key: string;
  /** Label used in the legend and the accessibility sentence. */
  label: string;
  /** Non-negative amount in cents. */
  value: number;
  color: string;
}

export interface DonutChartProps {
  slices: DonutSlice[];
  /** Outer diameter in points. */
  size?: number;
  /** Ring thickness in points. */
  thickness?: number;
  /** Small caption inside the ring ("Total"). */
  centerCaption?: string;
  /** Value inside the ring, already formatted. */
  centerValue?: string;
  /** Sentence read by VoiceOver, listing every slice with its amount. */
  accessibilityLabel: string;
}

export function DonutChart({
  slices,
  size = 176,
  thickness = 26,
  centerCaption,
  centerValue,
  accessibilityLabel,
}: DonutChartProps) {
  const { colors } = useTheme();

  const arcs = useMemo(() => {
    const total = slices.reduce((sum, slice) => sum + Math.max(0, slice.value), 0);
    if (total <= 0) return [];
    const radius = (size - thickness) / 2;
    const circumference = 2 * Math.PI * radius;
    let cursor = 0;
    return slices
      .filter((slice) => slice.value > 0)
      .map((slice) => {
        const length = (slice.value / total) * circumference;
        const arc = {
          key: slice.key,
          color: slice.color,
          // A dasharray of [length, rest] draws exactly one arc of the ring.
          dash: `${Math.max(0, length)} ${Math.max(0, circumference - length)}`,
          // Negative offsets walk clockwise from the top (the group is rotated -90°).
          offset: -cursor,
        };
        cursor += length;
        return arc;
      });
  }, [slices, size, thickness]);

  const radius = (size - thickness) / 2;
  const center = size / 2;

  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel}
      style={{ width: size, height: size }}
    >
      <Svg width={size} height={size}>
        <G rotation={-90} origin={`${center}, ${center}`}>
          <Circle cx={center} cy={center} r={radius} fill="none" stroke={colors.fill} strokeWidth={thickness} />
          {arcs.map((arc) => (
            <Circle
              key={arc.key}
              cx={center}
              cy={center}
              r={radius}
              fill="none"
              stroke={arc.color}
              strokeWidth={thickness}
              strokeDasharray={arc.dash}
              strokeDashoffset={arc.offset}
            />
          ))}
        </G>
      </Svg>
      <View style={styles.center} pointerEvents="none">
        {centerValue ? (
          <AppText variant="title3" tabular numberOfLines={1}>
            {centerValue}
          </AppText>
        ) : null}
        {centerCaption ? (
          <AppText variant="caption1" color="secondary" numberOfLines={1}>
            {centerCaption}
          </AppText>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  center: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs / 2,
    paddingHorizontal: spacing.md,
  },
});
