// A list row with a switch, mirroring the iOS settings toggles: title (+ optional
// subtitle) on the left, the platform switch on the right, 44 pt tall.

import { StyleSheet, Switch, View } from 'react-native';

import { AppText } from '@/components/ui';
import { MIN_TOUCH, spacing, useTheme } from '@/theme';

export interface SwitchRowProps {
  title: string;
  subtitle?: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
}

export function SwitchRow({
  title,
  subtitle,
  value,
  onValueChange,
  disabled,
  accessibilityLabel,
  accessibilityHint,
}: SwitchRowProps) {
  const { colors } = useTheme();
  return (
    <View style={[styles.row, disabled ? { opacity: 0.4 } : null]}>
      <View style={styles.text}>
        <AppText numberOfLines={2}>{title}</AppText>
        {subtitle ? (
          <AppText variant="subheadline" color="secondary" numberOfLines={3}>
            {subtitle}
          </AppText>
        ) : null}
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        disabled={disabled}
        trackColor={{ true: colors.tint, false: colors.fill }}
        accessibilityLabel={accessibilityLabel ?? title}
        accessibilityHint={accessibilityHint}
        accessibilityState={{ disabled: !!disabled }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing.lg,
    paddingVertical: 11,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  text: { flex: 1, gap: 2 },
});
