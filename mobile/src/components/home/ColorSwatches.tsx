// Group colour picker: "sin color" (the neutral tile) plus eight colours from the same
// palette the server uses for members, so a group and its people look like one family.

import { Pressable, StyleSheet, View } from 'react-native';

import { Icon } from '@/components/ui';
import { MEMBER_COLORS } from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { MIN_TOUCH, radius, spacing, useTheme } from '@/theme';

const SWATCH = 38;

/** The first eight member colours, named so screen readers don't read hex codes. */
const PALETTE: { color: string; name: string }[] = [
  { color: MEMBER_COLORS[0] ?? '#e8590c', name: 'Naranja' },
  { color: MEMBER_COLORS[1] ?? '#1c7ed6', name: 'Azul' },
  { color: MEMBER_COLORS[2] ?? '#2f9e44', name: 'Verde' },
  { color: MEMBER_COLORS[3] ?? '#ae3ec9', name: 'Morado' },
  { color: MEMBER_COLORS[4] ?? '#f08c00', name: 'Ámbar' },
  { color: MEMBER_COLORS[5] ?? '#0c8599', name: 'Turquesa' },
  { color: MEMBER_COLORS[6] ?? '#e64980', name: 'Rosa' },
  { color: MEMBER_COLORS[7] ?? '#5c940d', name: 'Oliva' },
];

export function ColorSwatches({ value, onChange }: { value: string | null; onChange: (color: string | null) => void }) {
  const { colors } = useTheme();

  const pick = (color: string | null) => {
    haptics.selection();
    // Tapping the colour that is already chosen removes it: the group goes back to the
    // neutral tile.
    onChange(color === value ? null : color);
  };

  return (
    <View style={styles.grid}>
      <Pressable
        onPress={() => pick(null)}
        accessibilityRole="button"
        accessibilityLabel="Sin color, icono sobre el fondo del sistema"
        accessibilityState={{ selected: value === null }}
        hitSlop={4}
        style={({ pressed }) => [
          styles.swatch,
          styles.none,
          {
            backgroundColor: colors.fill,
            borderColor: value === null ? colors.tint : colors.separator,
            opacity: pressed ? 0.6 : 1,
          },
        ]}
      >
        <Icon ios={value === null ? 'checkmark' : 'minus'} android={value === null ? 'check' : 'remove'} size={18} color={value === null ? colors.tint : colors.secondaryLabel} />
      </Pressable>
      {PALETTE.map((option) => {
        const selected = option.color === value;
        return (
          <Pressable
            key={option.color}
            onPress={() => pick(option.color)}
            accessibilityRole="button"
            accessibilityLabel={`Color ${option.name}`}
            accessibilityState={{ selected }}
            hitSlop={4}
            style={({ pressed }) => [
              styles.swatch,
              {
                backgroundColor: option.color,
                borderColor: selected ? colors.label : 'transparent',
                opacity: pressed ? 0.6 : 1,
              },
            ]}
          >
            {selected ? <Icon ios="checkmark" android="check" size={18} color="#FFFFFF" /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm + 2,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    minHeight: MIN_TOUCH,
  },
  swatch: {
    width: SWATCH,
    height: SWATCH,
    borderRadius: SWATCH / 2,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  none: { width: SWATCH + 10, borderRadius: radius.pill },
});
