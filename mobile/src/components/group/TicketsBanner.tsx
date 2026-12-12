// Row above the movements list when the group has tickets waiting in its inbox: tapping it
// opens "Bandeja de tickets". Nothing is rendered when there is nothing to file.

import { Platform, Pressable, StyleSheet, View } from 'react-native';

import { AppText, Icon } from '@/components/ui';
import { radius, SCREEN_MARGIN, spacing, useTheme } from '@/theme';

export function TicketsBanner({ count, onPress }: { count: number; onPress: () => void }) {
  const { colors } = useTheme();
  if (count <= 0) return null;
  const label = count === 1 ? '1 ticket por apuntar' : `${count} tickets por apuntar`;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint="Abre la bandeja de tickets del grupo"
      android_ripple={{ color: colors.fill }}
      style={({ pressed }) => [
        styles.row,
        { backgroundColor: colors.card, opacity: pressed && Platform.OS !== 'android' ? 0.7 : 1 },
      ]}
    >
      <View accessibilityElementsHidden importantForAccessibility="no">
        <AppText style={styles.emoji}>📥</AppText>
      </View>
      <View style={styles.text}>
        <AppText numberOfLines={1}>{label}</AppText>
        <AppText variant="footnote" color="secondary" numberOfLines={1}>
          Toca para apuntarlos como movimientos
        </AppText>
      </View>
      <Icon ios="chevron.right" android="chevron_right" size={14} color={colors.tertiaryLabel} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginHorizontal: SCREEN_MARGIN,
    marginTop: spacing.sm,
    paddingLeft: spacing.lg,
    paddingRight: spacing.md,
    paddingVertical: spacing.md,
    minHeight: 44,
    borderRadius: radius.md,
  },
  emoji: { fontSize: 22 },
  text: { flex: 1, gap: 1 },
});
