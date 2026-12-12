// Bottom card used by the group settings pickers and prompts: dimmed backdrop, rounded
// sheet that slides in from the bottom, a title row with a close button and an optional
// pinned footer. One implementation for iOS, Android and web so all three read the same.

import type { ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText, Icon } from '@/components/ui';
import { radius, spacing, useTheme } from '@/theme';

export interface SheetProps {
  visible: boolean;
  title: string;
  /** Explanatory line under the title. */
  message?: string;
  onClose: () => void;
  children?: ReactNode;
  /** Actions pinned below the scrollable body (Cancel / Confirm). */
  footer?: ReactNode;
}

export function Sheet({ visible, title, message, onClose, children, footer }: SheetProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const maxBodyHeight = Math.max(160, Math.round(window.height * 0.55));

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.fill}>
        <Pressable
          style={styles.backdrop}
          onPress={onClose}
          accessible={false}
          importantForAccessibility="no-hide-descendants"
        />
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.lift}>
          <View
            accessibilityViewIsModal
            style={[styles.sheet, { backgroundColor: colors.card, paddingBottom: Math.max(insets.bottom, spacing.lg) }]}
          >
            <View style={[styles.grabber, { backgroundColor: colors.separator }]} />
            <View style={styles.header}>
              <AppText variant="title3" style={{ flex: 1 }} accessibilityRole="header">
                {title}
              </AppText>
              <Pressable
                onPress={onClose}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Cerrar"
                style={({ pressed }) => [styles.close, { backgroundColor: colors.fill, opacity: pressed ? 0.6 : 1 }]}
              >
                <Icon ios="xmark" android="close" size={16} color={colors.secondaryLabel} />
              </Pressable>
            </View>
            {message ? (
              <AppText variant="subheadline" color="secondary" style={styles.message}>
                {message}
              </AppText>
            ) : null}
            {children ? (
              <ScrollView
                style={{ maxHeight: maxBodyHeight }}
                contentContainerStyle={styles.body}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="interactive"
              >
                {children}
              </ScrollView>
            ) : null}
            {footer ? <View style={styles.footer}>{footer}</View> : null}
          </View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, justifyContent: 'flex-end' },
  lift: { pointerEvents: 'box-none' },
  backdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.4)',
  },
  sheet: {
    borderTopLeftRadius: radius.lg + 4,
    borderTopRightRadius: radius.lg + 4,
    paddingTop: spacing.sm,
    paddingHorizontal: spacing.lg,
  },
  grabber: { width: 36, height: 5, borderRadius: radius.pill, alignSelf: 'center', marginBottom: spacing.md },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  close: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', minWidth: 30, minHeight: 30 },
  message: { marginTop: spacing.xs },
  body: { paddingTop: spacing.md, gap: spacing.md },
  footer: { flexDirection: 'row', gap: spacing.md, paddingTop: spacing.lg },
});
