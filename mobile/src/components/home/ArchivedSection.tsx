// The "Archivados" block of the home screen: a tappable header that shows or hides the
// archived groups, so closed trips stop taking space without disappearing.

import type { ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';

import { AppText, Icon, Section } from '@/components/ui';
import { MIN_TOUCH, SCREEN_MARGIN, spacing, useTheme } from '@/theme';

export function ArchivedSection({
  count,
  expanded,
  onToggle,
  children,
}: {
  count: number;
  expanded: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const label = expanded
    ? 'Ocultar los grupos archivados'
    : count === 1
      ? 'Mostrar el grupo archivado'
      : `Mostrar los ${count} grupos archivados`;

  return (
    <View>
      <Pressable
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded }}
        android_ripple={{ color: colors.fill }}
        style={({ pressed }) => [
          styles.header,
          { opacity: pressed && Platform.OS !== 'android' ? 0.6 : 1 },
        ]}
      >
        <Icon ios="archivebox" android="archive" size={16} color={colors.secondaryLabel} />
        <AppText variant="footnote" color="secondary" style={styles.title} numberOfLines={1}>
          {count === 1 ? 'Archivados (1 grupo)' : `Archivados (${count} grupos)`}
        </AppText>
        <Icon
          ios={expanded ? 'chevron.up' : 'chevron.down'}
          android={expanded ? 'expand_less' : 'expand_more'}
          size={14}
          color={colors.tertiaryLabel}
        />
      </Pressable>
      {expanded ? <Section separatorInset={72}>{children}</Section> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginHorizontal: SCREEN_MARGIN + spacing.lg,
    marginTop: spacing.xl,
    paddingHorizontal: spacing.sm,
  },
  title: { flex: 1 },
});
