// Modal sheet with a minimal header, used by the editor's inline pickers
// (currency, member for a payment). Styled like a native form sheet: the HIG
// pattern for a short list of choices inside a modal form.

import { Modal, StyleSheet, View } from 'react-native';
import type { ReactNode } from 'react';

import { AppText, HeaderButton, ScrollScreen } from '@/components/ui';
import { SCREEN_MARGIN, spacing, useTheme } from '@/theme';

export interface PickerSheetProps {
  visible: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}

export function PickerSheet({ visible, title, onClose, children }: PickerSheetProps) {
  const { colors } = useTheme();
  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={[styles.screen, { backgroundColor: colors.background }]}>
        <View style={[styles.header, { backgroundColor: colors.card, borderBottomColor: colors.separator }]}>
          <AppText variant="headline" accessibilityRole="header" numberOfLines={1} style={styles.title}>
            {title}
          </AppText>
          <HeaderButton title="Cerrar" onPress={onClose} />
        </View>
        <ScrollScreen>{children}</ScrollScreen>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    minHeight: 52,
    paddingHorizontal: SCREEN_MARGIN,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { flex: 1 },
});
