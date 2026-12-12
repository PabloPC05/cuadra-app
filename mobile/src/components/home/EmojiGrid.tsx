// Emoji picker for a group: a grid of one-glyph icons, the chosen one tinted. The list of
// icons is shared with the rest of the app (src/lib/emojis.ts).

import { Pressable, StyleSheet, Text, View } from 'react-native';

import { GROUP_EMOJIS } from '@/lib/emojis';
import { haptics } from '@/lib/haptics';
import { MIN_TOUCH, radius, spacing, useTheme } from '@/theme';

const COLUMNS = 5;

export function EmojiGrid({ value, onChange }: { value: string; onChange: (emoji: string) => void }) {
  const { colors } = useTheme();
  const rows: string[][] = [];
  for (let i = 0; i < GROUP_EMOJIS.length; i += COLUMNS) {
    rows.push(GROUP_EMOJIS.slice(i, i + COLUMNS));
  }

  return (
    <View style={styles.grid}>
      {rows.map((row, rowIndex) => (
        <View key={rowIndex} style={styles.row}>
          {row.map((emoji) => {
            const selected = emoji === value;
            return (
              <Pressable
                key={emoji}
                onPress={() => {
                  haptics.selection();
                  onChange(emoji);
                }}
                accessibilityRole="button"
                accessibilityLabel={`Icono ${emoji}`}
                accessibilityState={{ selected }}
                style={({ pressed }) => [
                  styles.cell,
                  {
                    backgroundColor: selected ? colors.tintSoft : colors.fill,
                    borderColor: selected ? colors.tint : 'transparent',
                    opacity: pressed ? 0.65 : 1,
                  },
                ]}
              >
                <Text style={styles.glyph} allowFontScaling={false}>
                  {emoji}
                </Text>
              </Pressable>
            );
          })}
          {row.length < COLUMNS
            ? Array.from({ length: COLUMNS - row.length }, (_, i) => <View key={`filler-${i}`} style={styles.filler} />)
            : null}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md, gap: spacing.sm },
  row: { flexDirection: 'row', gap: spacing.sm },
  cell: {
    flex: 1,
    aspectRatio: 1,
    minHeight: MIN_TOUCH,
    borderRadius: radius.sm + 2,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filler: { flex: 1 },
  glyph: { fontSize: 22 },
});
