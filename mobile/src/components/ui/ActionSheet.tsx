// Action sheets for every platform: the native ActionSheetIOS on iOS; on Android and web a
// bottom sheet rendered by <ActionSheetHost /> (mounted once in the root layout), because
// Android's Alert silently drops buttons beyond three.
//
// Usage: presentActions({ title, message, actions: [{ label, onPress, destructive }] })

import { useEffect, useState } from 'react';
import { ActionSheetIOS, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MIN_TOUCH, radius, spacing, typography, useTheme } from '@/theme';

export interface SheetAction {
  label: string;
  onPress: () => void;
  /** Red text (delete, remove…). */
  destructive?: boolean;
  disabled?: boolean;
}

export interface ActionSheetRequest {
  title?: string;
  message?: string;
  actions: SheetAction[];
  /** Label of the cancel button (default "Cancelar"). */
  cancelLabel?: string;
}

type Listener = (request: ActionSheetRequest | null) => void;
let listener: Listener | null = null;

export function presentActions(request: ActionSheetRequest): void {
  const actions = request.actions.filter((a) => !a.disabled);
  const cancelLabel = request.cancelLabel ?? 'Cancelar';
  if (Platform.OS === 'ios') {
    const labels = [...actions.map((a) => a.label), cancelLabel];
    const destructiveButtonIndex = actions.map((a, i) => (a.destructive ? i : -1)).filter((i) => i >= 0);
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: request.title,
        message: request.message,
        options: labels,
        cancelButtonIndex: labels.length - 1,
        destructiveButtonIndex: destructiveButtonIndex.length ? destructiveButtonIndex : undefined,
      },
      (index) => {
        // Defer so a follow-up sheet/alert/share can present after this one has closed.
        const action = actions[index];
        if (action) setTimeout(action.onPress, 250);
      },
    );
    return;
  }
  listener?.({ ...request, actions, cancelLabel });
}

/** Renders the Android/web action sheet. Mount once, near the root. */
export function ActionSheetHost() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [request, setRequest] = useState<ActionSheetRequest | null>(null);

  useEffect(() => {
    listener = setRequest;
    return () => {
      if (listener === setRequest) listener = null;
    };
  }, []);

  const close = () => setRequest(null);
  const run = (action: SheetAction) => {
    close();
    setTimeout(action.onPress, 200);
  };

  return (
    <Modal visible={!!request} transparent animationType="fade" onRequestClose={close} statusBarTranslucent>
      <Pressable style={styles.backdrop} onPress={close} accessibilityRole="button" accessibilityLabel="Cerrar" />
      <View
        accessibilityViewIsModal
        style={[styles.sheet, { backgroundColor: colors.card, paddingBottom: Math.max(insets.bottom, spacing.md) }]}
      >
        {request?.title ? <Text style={[typography.headline, styles.title, { color: colors.label }]}>{request.title}</Text> : null}
        {request?.message ? (
          <Text style={[typography.footnote, styles.message, { color: colors.secondaryLabel }]}>{request.message}</Text>
        ) : null}
        {request?.actions.map((action) => (
          <Pressable
            key={action.label}
            onPress={() => run(action)}
            accessibilityRole="button"
            accessibilityLabel={action.label}
            android_ripple={{ color: colors.fill }}
            style={styles.item}
          >
            <Text style={[typography.body, { color: action.destructive ? colors.negative : colors.label }]}>{action.label}</Text>
          </Pressable>
        ))}
        <Pressable onPress={close} accessibilityRole="button" accessibilityLabel={request?.cancelLabel ?? 'Cancelar'} android_ripple={{ color: colors.fill }} style={styles.item}>
          <Text style={[typography.body, { color: colors.tint, fontWeight: '600' }]}>{request?.cancelLabel ?? 'Cancelar'}</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    paddingTop: spacing.md,
    maxWidth: 640,
    alignSelf: 'center',
    width: '100%',
  },
  title: { paddingHorizontal: spacing.xl, paddingBottom: spacing.xs },
  message: { paddingHorizontal: spacing.xl, paddingBottom: spacing.sm },
  item: { minHeight: MIN_TOUCH + 4, justifyContent: 'center', paddingHorizontal: spacing.xl },
});
