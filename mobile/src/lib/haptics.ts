// Light haptic feedback (HIG: confirm meaningful actions, never spam). No-op on web.
import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

const enabled = Platform.OS === 'ios' || Platform.OS === 'android';

export const haptics = {
  /** Selection changed (segmented control, chips, toggles). */
  selection: () => {
    if (enabled) void Haptics.selectionAsync().catch(() => undefined);
  },
  /** Something was saved / created. */
  success: () => {
    if (enabled) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
  },
  /** Validation problem or failed request. */
  error: () => {
    if (enabled) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => undefined);
  },
  /** Destructive confirmation (delete). */
  warning: () => {
    if (enabled) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => undefined);
  },
};
