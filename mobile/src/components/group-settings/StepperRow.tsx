// Decimal stepper row: a label, a − / value / + group with 44 pt buttons and an editable
// field, so "cuenta como 1,5" can be typed or stepped. Values are positive decimals
// (weights 0.01..100, exchange rates).

import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { AppText, Icon } from '@/components/ui';
import { decimalText, parseDecimal } from '@/components/group-settings/helpers';
import { MIN_TOUCH, radius, spacing, typography, useTheme } from '@/theme';

export interface StepperRowProps {
  title: string;
  subtitle?: string;
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  /** Step applied by the − and + buttons (default 1). */
  step?: number;
  /** Decimal places kept (default 2). */
  decimals?: number;
  disabled?: boolean;
  accessibilityLabel?: string;
}

export function StepperRow({
  title,
  subtitle,
  value,
  onChange,
  min,
  max,
  step = 1,
  decimals = 2,
  disabled,
  accessibilityLabel,
}: StepperRowProps) {
  const { colors } = useTheme();
  const [text, setText] = useState(decimalText(value));

  // Follow the stored value unless the user is typing it.
  useEffect(() => {
    setText(decimalText(value));
  }, [value]);

  const clamp = (next: number) => Math.min(max, Math.max(min, Number(next.toFixed(decimals))));
  const bump = (direction: 1 | -1) => {
    if (disabled) return;
    const base = parseDecimal(text) ?? value;
    if (direction > 0) {
      // From below 1 the first step goes to 1, so 0,01 -> 1 -> 2 is possible.
      onChange(clamp(base < 1 ? 1 : base + step));
    } else {
      onChange(clamp(base <= 1 ? min : base - step));
    }
  };

  const commit = () => {
    const parsed = parseDecimal(text);
    if (parsed === null) {
      setText(decimalText(value));
      return;
    }
    const next = clamp(parsed);
    setText(decimalText(next));
    if (next !== value) onChange(next);
  };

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
      <View style={styles.stepper}>
        <Pressable
          onPress={() => bump(-1)}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={`Quitar a ${title}`}
          hitSlop={6}
          style={({ pressed }) => [styles.button, { backgroundColor: colors.fill, opacity: pressed ? 0.6 : 1 }]}
        >
          <Icon ios="minus" android="remove" size={18} color={colors.label} />
        </Pressable>
        <TextInput
          value={text}
          onChangeText={setText}
          onBlur={commit}
          onSubmitEditing={commit}
          editable={!disabled}
          keyboardType="decimal-pad"
          returnKeyType="done"
          selectTextOnFocus
          accessibilityLabel={accessibilityLabel ?? title}
          style={[typography.body, styles.input, { color: colors.label, backgroundColor: colors.fill }]}
        />
        <Pressable
          onPress={() => bump(1)}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={`Añadir a ${title}`}
          hitSlop={6}
          style={({ pressed }) => [styles.button, { backgroundColor: colors.fill, opacity: pressed ? 0.6 : 1 }]}
        >
          <Icon ios="plus" android="add" size={18} color={colors.label} />
        </Pressable>
      </View>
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
  stepper: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  button: {
    width: 34,
    height: 34,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: {
    // Fixed width: on some platforms an unsized input grows and squeezes the title away.
    width: 64,
    textAlign: 'center',
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
  },
});
