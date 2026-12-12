// One member inside the editor's "Pagado por" / "Para quién" lists: avatar, name,
// either a checkmark (pick this member) or a numeric field for their part, and the
// computed share on the right.

import { Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';

import { AppText, Avatar, Icon } from '@/components/ui';
import type { Member } from '@/lib/domain';
import { MIN_TOUCH, spacing, tabularNums, typography, useTheme } from '@/theme';

export interface MemberRowValue {
  text: string;
  onChangeText: (text: string) => void;
  /** Accessibility label of the field, e.g. "Importe para Ana". */
  label: string;
  placeholder?: string;
  /** "×" for shares, "%" for percentages. */
  suffix?: string;
  /** "= 15,50" while the text is an operation the calculator could solve. */
  hint?: string | null;
  /** Converts an operation ("12+3,5") into a plain amount when the field loses focus. */
  onBlur?: () => void;
}

export interface MemberRowProps {
  member: Member;
  /** Included in the split / selected as payer. */
  selected: boolean;
  /** Makes the row a toggle (single payer, "Iguales" mode). */
  onPress?: () => void;
  /** "Iguales" mode: long-press to split only with this person. */
  onLongPress?: () => void;
  disabled?: boolean;
  /** Numeric input instead of the checkmark; membership is implied by the text. */
  value?: MemberRowValue;
  /** Already formatted share, e.g. "12,00 €". */
  share?: string | null;
}

export function MemberRow({ member, selected, onPress, onLongPress, disabled, value, share }: MemberRowProps) {
  const { colors } = useTheme();

  const content = (
    <View style={[styles.row, disabled ? { opacity: 0.5 } : null]}>
      <Avatar member={member} size={32} />
      <View style={styles.name}>
        <AppText numberOfLines={1}>{member.name}</AppText>
        {member.archived ? (
          <AppText variant="caption1" color="secondary">
            Archivado
          </AppText>
        ) : null}
      </View>
      <View style={styles.trailing}>
        {value ? (
          <View style={styles.inputWrap}>
            <TextInput
              value={value.text}
              onChangeText={value.onChangeText}
              onBlur={value.onBlur}
              editable={!disabled}
              keyboardType="decimal-pad"
              inputMode="decimal"
              placeholder={value.placeholder ?? '0'}
              placeholderTextColor={colors.tertiaryLabel}
              selectionColor={colors.tint}
              accessibilityLabel={value.label}
              style={[typography.body, tabularNums, styles.input, { color: colors.label }]}
            />
            {value.suffix ? (
              <AppText variant="subheadline" color="secondary" tabular>
                {value.suffix}
              </AppText>
            ) : null}
          </View>
        ) : null}
        {value?.hint ? (
          <AppText variant="caption2" color="secondary" tabular numberOfLines={1}>
            {value.hint}
          </AppText>
        ) : null}
        {share ? (
          <AppText variant="footnote" color="secondary" tabular numberOfLines={1}>
            {share}
          </AppText>
        ) : null}
      </View>
      {!value && selected ? <Icon ios="checkmark" android="check" size={18} /> : null}
    </View>
  );

  if (!onPress) return content;

  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      accessibilityRole="checkbox"
      accessibilityLabel={share ? `${member.name}, le toca ${share}` : member.name}
      accessibilityHint={onLongPress ? 'Mantén pulsado para repartir solo con esta persona' : undefined}
      accessibilityState={{ checked: selected, disabled: !!disabled }}
      android_ripple={{ color: colors.fill }}
      style={({ pressed }) => (pressed && Platform.OS !== 'android' ? { backgroundColor: colors.fill } : null)}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing.lg,
    paddingVertical: 8,
  },
  name: { flex: 1, gap: 1 },
  trailing: { alignItems: 'flex-end', gap: 2 },
  inputWrap: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  input: { minWidth: 64, paddingVertical: 0, textAlign: 'right' },
});
