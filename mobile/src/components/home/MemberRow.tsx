// Editable member row for the new-group screen: a text field, an optional "cuenta como"
// stepper (how much this person counts when an expense is split, so a couple can count
// twice) and a remove button on the rows that can be removed.

import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { AppText, Icon } from '@/components/ui';
import { MIN_TOUCH, spacing, typography, useTheme } from '@/theme';

export interface MemberRowProps {
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  accessibilityLabel: string;
  /** Omit on the row that can't be removed (you). */
  onRemove?: () => void;
  /** Default share ("cuenta como"). 1 = one person. */
  weight?: number;
  /** Shows the stepper. Omit it to keep the row single-line. */
  onWeightChange?: (weight: number) => void;
  returnKeyType?: 'next' | 'done';
  onSubmitEditing?: () => void;
}

/** Range and step of the stepper (the server accepts 0.01..100; this keeps it simple). */
const MIN_WEIGHT = 0.5;
const MAX_WEIGHT = 10;
const STEP = 0.5;

/** 1 -> "1", 1.5 -> "1,5". */
function weightLabel(weight: number): string {
  return Number.isInteger(weight) ? String(weight) : weight.toFixed(1).replace('.', ',');
}

function Stepper({ weight, name, onChange }: { weight: number; name: string; onChange: (weight: number) => void }) {
  const { colors } = useTheme();
  const who = name.trim() || 'esta persona';
  const canDecrease = weight > MIN_WEIGHT;
  const canIncrease = weight < MAX_WEIGHT;

  const change = (delta: number) => {
    const next = Math.min(MAX_WEIGHT, Math.max(MIN_WEIGHT, weight + delta));
    if (next !== weight) onChange(next);
  };

  return (
    <View
      style={styles.stepper}
      accessibilityRole="adjustable"
      accessibilityLabel={`Cuenta como de ${who}`}
      accessibilityValue={{ min: MIN_WEIGHT, max: MAX_WEIGHT, now: weight, text: `cuenta como ${weightLabel(weight)}` }}
      accessibilityHint="Cuánto cuenta esta persona al repartir un gasto"
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(event) => change(event.nativeEvent.actionName === 'increment' ? STEP : -STEP)}
    >
      <Pressable
        onPress={() => change(-STEP)}
        disabled={!canDecrease}
        accessibilityRole="button"
        accessibilityLabel={`Reducir lo que cuenta ${who}`}
        accessibilityState={{ disabled: !canDecrease }}
        hitSlop={10}
        style={({ pressed }) => [
          styles.stepButton,
          { backgroundColor: colors.fill, opacity: !canDecrease ? 0.35 : pressed ? 0.6 : 1 },
        ]}
      >
        <Icon ios="minus" android="remove" size={14} color={colors.tint} />
      </Pressable>
      <AppText variant="subheadline" tabular numberOfLines={1} style={styles.stepValue}>
        {`×${weightLabel(weight)}`}
      </AppText>
      <Pressable
        onPress={() => change(STEP)}
        disabled={!canIncrease}
        accessibilityRole="button"
        accessibilityLabel={`Aumentar lo que cuenta ${who}`}
        accessibilityState={{ disabled: !canIncrease }}
        hitSlop={10}
        style={({ pressed }) => [
          styles.stepButton,
          { backgroundColor: colors.fill, opacity: !canIncrease ? 0.35 : pressed ? 0.6 : 1 },
        ]}
      >
        <Icon ios="plus" android="add" size={14} color={colors.tint} />
      </Pressable>
    </View>
  );
}

export function MemberRow({
  value,
  onChangeText,
  placeholder,
  accessibilityLabel,
  onRemove,
  weight = 1,
  onWeightChange,
  returnKeyType,
  onSubmitEditing,
}: MemberRowProps) {
  const { colors } = useTheme();
  const showWeight = !!onWeightChange && value.trim().length > 0;

  return (
    <View style={styles.row}>
      <View style={styles.main}>
        <TextInput
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={colors.tertiaryLabel}
          selectionColor={colors.tint}
          accessibilityLabel={accessibilityLabel}
          autoCapitalize="words"
          autoCorrect={false}
          returnKeyType={returnKeyType ?? (onRemove ? 'next' : 'done')}
          onSubmitEditing={onSubmitEditing}
          maxLength={40}
          style={[typography.body, styles.input, { color: colors.label }]}
        />
        {onRemove ? (
          <Pressable
            onPress={onRemove}
            accessibilityRole="button"
            accessibilityLabel={`Quitar ${value.trim() || 'esta persona'}`}
            hitSlop={8}
            style={({ pressed }) => [styles.remove, { opacity: pressed ? 0.5 : 1 }]}
          >
            <Icon ios="minus.circle.fill" android="remove_circle" size={22} color={colors.negative} />
          </Pressable>
        ) : null}
      </View>
      {showWeight && onWeightChange ? (
        <View style={styles.weightRow}>
          <AppText variant="footnote" color="secondary" style={styles.weightLabel} numberOfLines={1}>
            Cuenta como
          </AppText>
          <Stepper weight={weight} name={value} onChange={onWeightChange} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: MIN_TOUCH,
    paddingLeft: spacing.lg,
    paddingRight: spacing.md,
    paddingVertical: 10,
    gap: 4,
  },
  main: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  input: { flex: 1, paddingVertical: 0, minHeight: 24 },
  remove: { width: MIN_TOUCH, height: MIN_TOUCH, alignItems: 'center', justifyContent: 'center' },
  weightRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  weightLabel: { flex: 1 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  stepButton: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  stepValue: { minWidth: 40, textAlign: 'center' },
});
