// Navigation bar button that opens the "Asistente", with a dot when Claude has answered
// and nobody has read it yet. It exists apart from the generic HeaderButton because of the dot.

import { Pressable, StyleSheet, View } from 'react-native';

import { Icon } from '@/components/ui';
import { MIN_TOUCH, useTheme } from '@/theme';

export interface ChatHeaderButtonProps {
  /** A new assistant reply is waiting to be read. */
  unread: boolean;
  onPress: () => void;
}

export function ChatHeaderButton({ unread, onPress }: ChatHeaderButtonProps) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={unread ? 'Asistente. Hay una respuesta sin leer' : 'Asistente'}
      accessibilityHint="Abre el chat con el asistente del grupo"
      style={({ pressed }) => [styles.button, { opacity: pressed ? 0.5 : 1 }]}
    >
      <View>
        <Icon ios="bubble.left.and.text.bubble.right" android="chat" size={22} color={colors.tint} />
        {unread ? <View style={[styles.dot, { backgroundColor: colors.negative }]} /> : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minWidth: MIN_TOUCH - 12,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 2,
  },
  dot: {
    position: 'absolute',
    top: -1,
    right: -2,
    width: 9,
    height: 9,
    borderRadius: 5,
  },
});
