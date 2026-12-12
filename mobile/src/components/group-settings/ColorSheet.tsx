// Group colour picker: the eight swatches of the member palette used as the group tile
// colour (the app falls back to the tint when the group has none).

import { Pressable, StyleSheet, View } from 'react-native';

import { Icon } from '@/components/ui';
import { MEMBER_COLORS } from '@/lib/domain';
import { radius, spacing, useTheme } from '@/theme';

import { Sheet } from './Sheet';

export interface GroupColor {
  /** "#rrggbb". */
  value: string;
  /** Spanish name, read by VoiceOver. */
  label: string;
}

/** Spanish names for the first swatches, read out by VoiceOver (colour is never the only signal). */
const COLOR_NAMES: readonly string[] = ['Naranja', 'Azul', 'Verde', 'Morado', 'Ámbar', 'Turquesa', 'Rosa', 'Oliva'];

/** Eight swatches taken from the member palette, so a group and its people match. */
export const GROUP_COLORS: readonly GroupColor[] = MEMBER_COLORS.slice(0, 8).map((value, index) => ({
  value,
  label: COLOR_NAMES[index] ?? value,
}));

export interface ColorSheetProps {
  visible: boolean;
  /** Current colour of the group, if it has one. */
  value?: string;
  onSelect: (color: string) => void;
  onClose: () => void;
}

export function ColorSheet({ visible, value, onSelect, onClose }: ColorSheetProps) {
  const { colors } = useTheme();
  return (
    <Sheet
      visible={visible}
      title="Color del grupo"
      message="Se usa en el icono del grupo y en sus estadísticas."
      onClose={onClose}
    >
      <View style={styles.grid}>
        {GROUP_COLORS.map((color) => {
          const selected = value?.toLowerCase() === color.value;
          return (
            <Pressable
              key={color.value}
              onPress={() => onSelect(color.value)}
              accessibilityRole="button"
              accessibilityLabel={color.label}
              accessibilityState={{ selected }}
              style={({ pressed }) => [
                styles.cell,
                {
                  backgroundColor: color.value,
                  borderColor: selected ? colors.label : 'transparent',
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              {selected ? <Icon ios="checkmark" android="check" size={20} color="#FFFFFF" /> : null}
            </Pressable>
          );
        })}
      </View>
    </Sheet>
  );
}

const CELL = 56;

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md, justifyContent: 'center' },
  cell: {
    width: CELL,
    height: CELL,
    borderRadius: radius.md,
    borderWidth: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
