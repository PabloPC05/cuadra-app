// Emoji grid for the group icon. One emoji per group covers the usual kinds of groups
// (trips, home, food, plans), plus whatever icon the group already has. The list itself
// lives in @/lib/emojis so every screen offers the same one.

import { Pressable, StyleSheet, Text, View } from 'react-native';

import { GROUP_EMOJIS } from '@/lib/emojis';
import { radius, spacing, useTheme } from '@/theme';

import { Sheet } from './Sheet';

const ITEM = 52;

export interface EmojiSheetProps {
  visible: boolean;
  value: string;
  onSelect: (emoji: string) => void;
  onClose: () => void;
}

export function EmojiSheet({ visible, value, onSelect, onClose }: EmojiSheetProps) {
  const { colors } = useTheme();
  const options = GROUP_EMOJIS.includes(value) ? GROUP_EMOJIS : [value, ...GROUP_EMOJIS];
  return (
    <Sheet visible={visible} title="Icono del grupo" message="Elige el emoji que se verá junto al nombre." onClose={onClose}>
      <View style={styles.grid}>
        {options.map((emoji) => {
          const selected = emoji === value;
          return (
            <Pressable
              key={emoji}
              onPress={() => onSelect(emoji)}
              accessibilityRole="button"
              accessibilityLabel={emoji}
              accessibilityState={{ selected }}
              style={({ pressed }) => [
                styles.cell,
                {
                  backgroundColor: selected ? colors.tintSoft : colors.cardElevated,
                  borderColor: selected ? colors.tint : 'transparent',
                  opacity: pressed ? 0.6 : 1,
                },
              ]}
            >
              <Text style={styles.emoji}>{emoji}</Text>
            </Pressable>
          );
        })}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, justifyContent: 'center' },
  cell: {
    width: ITEM,
    height: ITEM,
    borderRadius: radius.md,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emoji: { fontSize: 26, lineHeight: 32 },
});
