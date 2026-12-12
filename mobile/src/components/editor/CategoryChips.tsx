// Category chips of the transaction editor: the built-in categories plus the ones the
// group created, which carry their own colour (a dot on the chip, so colour is never the
// only signal: the emoji and the label are always there too).

import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { Category } from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { radius, spacing, typography, useTheme } from '@/theme';

export interface CategoryChipsProps {
  categories: Category[];
  /** Selected category key ("food", "c_…"). */
  value: string;
  onChange: (key: string) => void;
  disabled?: boolean;
}

export function CategoryChips({ categories, value, onChange, disabled }: CategoryChipsProps) {
  const { colors } = useTheme();

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.row}
    >
      {categories.map((category) => {
        const selected = category.key === value;
        return (
          <Pressable
            key={category.key}
            onPress={() => {
              haptics.selection();
              onChange(category.key);
            }}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityLabel={category.label}
            accessibilityHint={category.color ? 'Categoría propia del grupo' : undefined}
            accessibilityState={{ selected, disabled: !!disabled }}
            hitSlop={{ top: 6, bottom: 6, left: 3, right: 3 }}
            style={({ pressed }) => [
              styles.chip,
              {
                backgroundColor: selected ? colors.tint : colors.card,
                borderColor: selected ? colors.tint : colors.separator,
                opacity: disabled ? 0.5 : pressed ? 0.7 : 1,
              },
            ]}
          >
            {category.color ? (
              <View
                style={[styles.dot, { backgroundColor: category.color, borderColor: selected ? colors.onTint : colors.card }]}
                accessibilityElementsHidden
                importantForAccessibility="no"
              />
            ) : null}
            <Text style={[typography.subheadline, { color: selected ? colors.onTint : colors.label }]} numberOfLines={1}>
              {`${category.emoji} ${category.label}`}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  row: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md, gap: spacing.sm },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    minHeight: 34,
  },
  dot: { width: 9, height: 9, borderRadius: 4.5, borderWidth: 1 },
});
