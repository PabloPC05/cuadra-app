// Determinate progress for the bulk operations (autocategorise, change rates): a thin bar
// and "3 de 12", announced to VoiceOver so a long update is not silent.

import { useEffect } from 'react';
import { AccessibilityInfo, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui';
import { radius, spacing, useTheme } from '@/theme';

export interface BulkProgressProps {
  done: number;
  total: number;
  /** Verb shown before the counter, e.g. "Actualizando". */
  label?: string;
}

export function BulkProgress({ done, total, label = 'Actualizando' }: BulkProgressProps) {
  const { colors } = useTheme();
  const ratio = total > 0 ? Math.min(1, done / total) : 0;

  useEffect(() => {
    if (total > 0 && done === total) AccessibilityInfo.announceForAccessibility('Listo');
  }, [done, total]);

  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={`${label} ${done} de ${total}`}
      accessibilityValue={{ min: 0, max: total, now: done }}
      style={styles.wrap}
    >
      <View style={[styles.track, { backgroundColor: colors.fill }]}>
        <View style={[styles.fill, { backgroundColor: colors.tint, width: `${Math.round(ratio * 100)}%` }]} />
      </View>
      <AppText variant="footnote" color="secondary">
        {`${label} ${done} de ${total}`}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.sm },
  track: { height: 6, borderRadius: radius.pill, overflow: 'hidden' },
  fill: { height: 6, borderRadius: radius.pill },
});
