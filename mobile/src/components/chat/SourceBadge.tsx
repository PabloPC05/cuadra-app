// Where a value of an assistant draft comes from ("Del ticket", "Recordado · 80%"…),
// shown as a small pill next to every field of the confirmation form. Colour is never the
// only signal: the pill says it in words, and screen readers get a whole sentence.

import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { AppText } from '@/components/ui';
import type { DraftField, DraftSource } from '@/lib/domain';
import { radius, spacing, useTheme } from '@/theme';

/** "80%" from a 0..1 confidence, or null when the draft does not carry one. */
export function confidenceText(confidence?: number): string | null {
  if (confidence === undefined || !Number.isFinite(confidence)) return null;
  return `${Math.round(Math.min(1, Math.max(0, confidence)) * 100)}%`;
}

/** What the pill says: "Del ticket", "Recordado · 80%", "Lo dijiste tú", "Falta". */
export function sourceLabel(field?: DraftField | null): string {
  switch (field?.source) {
    case 'ticket':
      return 'Del ticket';
    case 'memoria': {
      const percent = confidenceText(field.confidence);
      return percent === null ? 'Recordado' : `Recordado · ${percent}`;
    }
    case 'usuario':
      return 'Lo dijiste tú';
    case 'supuesto':
      return 'Supuesto';
    default:
      return 'Falta';
  }
}

/** The same information for VoiceOver / TalkBack, as a sentence. */
export function sourceAccessibilityLabel(field?: DraftField | null): string {
  switch (field?.source) {
    case 'ticket':
      return 'Dato del ticket';
    case 'memoria': {
      const percent = confidenceText(field.confidence);
      return percent === null ? 'Recordado de otras compras' : `Recordado con un ${percent} de probabilidad`;
    }
    case 'usuario':
      return 'Lo dijiste tú';
    case 'supuesto':
      return 'Supuesto por el asistente';
    default:
      return 'Dato que falta';
  }
}

export interface SourceBadgeProps {
  field?: DraftField | null;
  style?: StyleProp<ViewStyle>;
}

export function SourceBadge({ field, style }: SourceBadgeProps) {
  const { colors } = useTheme();
  const source: DraftSource = field?.source ?? 'falta';
  const tone =
    source === 'falta'
      ? colors.warning
      : source === 'supuesto'
        ? colors.secondaryLabel
        : source === 'memoria'
          ? colors.positive
          : colors.tint;
  return (
    <View
      accessible
      accessibilityLabel={sourceAccessibilityLabel(field)}
      style={[styles.badge, { borderColor: tone }, style]}
    >
      <AppText variant="caption2" weight="600" numberOfLines={1} style={{ color: tone }}>
        {sourceLabel(field)}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignSelf: 'flex-start',
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
