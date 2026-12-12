// Thin proportional bars used by the balances and statistics tabs. They are
// decorative: the number next to them always carries the same information.

import { StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme';

/** Percentage string for width/left styles, clamped to 0…100. */
export function percent(value: number): `${number}%` {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
  return `${clamped}%` as `${number}%`;
}

export interface ThinBarProps {
  /** 0…1 (values above 1 are clamped). */
  fraction: number;
  color: string;
  height?: number;
}

/** Left-aligned bar on a soft track. */
export function ThinBar({ fraction, color, height = 5 }: ThinBarProps) {
  const { colors } = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={{ height, borderRadius: height / 2, backgroundColor: colors.fill, overflow: 'hidden' }}
    >
      <View style={{ height, width: percent(fraction * 100), borderRadius: height / 2, backgroundColor: color }} />
    </View>
  );
}

export interface DivergingBarProps {
  /** 0…1, relative to the largest balance in the list. */
  fraction: number;
  /** Positive balances grow to the right of the centre line, negative ones to the left. */
  positive: boolean;
  height?: number;
}

/** Balance bar around a centre line: positive to the right, negative to the left. */
export function DivergingBar({ fraction, positive, height = 6 }: DivergingBarProps) {
  const { colors } = useTheme();
  const half = percent(fraction * 50);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={{ height, borderRadius: height / 2, backgroundColor: colors.fill, overflow: 'hidden' }}
    >
      <View
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: '50%',
          width: StyleSheet.hairlineWidth,
          backgroundColor: colors.separator,
        }}
      />
      {fraction > 0 ? (
        <View
          style={{
            position: 'absolute',
            top: 0,
            height,
            width: half,
            borderRadius: height / 2,
            backgroundColor: positive ? colors.positive : colors.negative,
            left: positive ? '50%' : percent(50 - fraction * 50),
          }}
        />
      ) : null}
    </View>
  );
}
