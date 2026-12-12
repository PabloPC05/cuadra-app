// Primary actions of the group screen: a filled button pinned above the safe area on iOS
// and web, and a circular floating button on Android (Material convention). The optional
// secondary action ("Escanear ticket") sits next to the primary one, tinted and icon-only.

import { Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText, Button, Icon } from '@/components/ui';
import { SCREEN_MARGIN, spacing, useTheme } from '@/theme';

/** A second, less prominent action next to "Añadir gasto" (icon only). */
export interface SecondaryAction {
  label: string;
  icon: { ios: 'qrcode.viewfinder'; android: 'qr_code_scanner' };
  onPress: () => void;
  disabled?: boolean;
  /** Why it is disabled, read out to screen readers. */
  disabledReason?: string;
}

export interface AddExpenseButtonProps {
  disabled: boolean;
  /** Why the action is disabled, shown next to it so it never looks broken. */
  disabledReason?: string;
  onPress: () => void;
  secondary?: SecondaryAction;
}

export function AddExpenseButton({ disabled, disabledReason, onPress, secondary }: AddExpenseButtonProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const secondaryDisabled = !secondary || secondary.disabled === true || disabled;

  const secondaryButton = secondary ? (
    <Pressable
      onPress={secondary.onPress}
      disabled={secondaryDisabled}
      accessibilityRole="button"
      accessibilityLabel={secondary.label}
      accessibilityHint={secondaryDisabled ? secondary.disabledReason : undefined}
      accessibilityState={{ disabled: secondaryDisabled }}
      android_ripple={{ color: colors.tint, borderless: true, radius: 27 }}
      style={({ pressed }) => [
        styles.secondary,
        { backgroundColor: colors.tintSoft, opacity: secondaryDisabled ? 0.4 : pressed ? 0.7 : 1 },
      ]}
    >
      <Icon ios={secondary.icon.ios} android={secondary.icon.android} size={24} color={colors.tint} />
    </Pressable>
  ) : null;

  if (Platform.OS === 'android') {
    return (
      <View style={[styles.fabWrap, { paddingBottom: insets.bottom + spacing.lg }]} pointerEvents="box-none">
        {disabled && disabledReason ? (
          <AppText variant="caption1" color="secondary" align="right" style={styles.fabHint}>
            {disabledReason}
          </AppText>
        ) : null}
        <View style={styles.fabRow}>
          {secondaryButton}
          <Pressable
            onPress={onPress}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityLabel="Añadir gasto"
            accessibilityHint={disabledReason ?? 'Abre el formulario de un gasto nuevo'}
            accessibilityState={{ disabled }}
            android_ripple={{ color: colors.onTint, borderless: true, radius: 28 }}
            style={({ pressed }) => [
              styles.fab,
              {
                backgroundColor: colors.tint,
                opacity: disabled ? 0.4 : pressed ? 0.8 : 1,
                shadowColor: colors.label,
              },
            ]}
          >
            <Icon ios="plus" android="add" size={26} color={colors.onTint} />
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <View
      style={[
        styles.bar,
        {
          backgroundColor: colors.background,
          borderTopColor: colors.separator,
          paddingBottom: insets.bottom + spacing.sm,
        },
      ]}
    >
      {disabled && disabledReason ? (
        <AppText variant="caption1" color="secondary" align="center">
          {disabledReason}
        </AppText>
      ) : null}
      <View style={styles.barRow}>
        <Button
          title="Añadir gasto"
          icon={{ ios: 'plus', android: 'add' }}
          onPress={onPress}
          disabled={disabled}
          accessibilityHint={disabledReason ?? 'Abre el formulario de un gasto nuevo'}
          style={styles.barButton}
        />
        {secondaryButton}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    paddingHorizontal: SCREEN_MARGIN,
    paddingTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: spacing.xs,
  },
  barRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  barButton: { flex: 1 },
  secondary: {
    width: 54,
    height: 50,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fabWrap: { position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'flex-end', paddingHorizontal: SCREEN_MARGIN + 4 },
  fabRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  fabHint: { marginBottom: spacing.sm, maxWidth: 220 },
  fab: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 6,
    shadowOpacity: 0.2,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
  },
});
