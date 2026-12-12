// One-field text prompt in a sheet: renaming a person, adding someone and confirming the
// group deletion by typing its name. Validation is passed in, so every caller decides what
// "valid" means and the sheet shows the message without closing.

import { useEffect, useState } from 'react';
import { StyleSheet, TextInput, View, type TextInputProps } from 'react-native';

import { AppText, Button } from '@/components/ui';
import { radius, spacing, typography, useTheme } from '@/theme';

import { Sheet } from './Sheet';

export interface PromptSheetProps {
  visible: boolean;
  title: string;
  message?: string;
  /** Small caption above the input, e.g. «Escribe Viaje para confirmar». */
  label?: string;
  placeholder?: string;
  initialValue?: string;
  maxLength?: number;
  /** Keyboard capitals; "none" for texts that must match exactly (delete confirmation). */
  autoCapitalize?: TextInputProps['autoCapitalize'];
  confirmLabel: string;
  destructive?: boolean;
  busy?: boolean;
  /** Returns a message when the current text cannot be submitted. */
  validate?: (value: string) => string | null;
  onSubmit: (value: string) => void;
  onClose: () => void;
}

export function PromptSheet({
  visible,
  title,
  message,
  label,
  placeholder,
  initialValue,
  maxLength,
  autoCapitalize = 'words',
  confirmLabel,
  destructive,
  busy,
  validate,
  onSubmit,
  onClose,
}: PromptSheetProps) {
  const { colors } = useTheme();
  const [value, setValue] = useState(initialValue ?? '');

  useEffect(() => {
    if (!visible) return;
    setValue(initialValue ?? '');
  }, [visible, initialValue]);

  const error = validate ? validate(value) : value.trim().length === 0 ? 'Escribe un nombre.' : null;

  return (
    <Sheet
      visible={visible}
      title={title}
      message={message}
      onClose={onClose}
      footer={
        <>
          <Button title="Cancelar" variant="tinted" onPress={onClose} style={{ flex: 1 }} />
          <Button
            title={confirmLabel}
            variant={destructive ? 'destructive' : 'filled'}
            onPress={() => onSubmit(value)}
            disabled={!!error}
            loading={busy}
            style={{ flex: 1 }}
          />
        </>
      }
    >
      <View style={styles.field}>
        {label ? (
          <AppText variant="footnote" color="secondary">
            {label}
          </AppText>
        ) : null}
        <TextInput
          value={value}
          autoFocus
          onChangeText={setValue}
          placeholder={placeholder}
          placeholderTextColor={colors.tertiaryLabel}
          selectionColor={colors.tint}
          maxLength={maxLength}
          autoCorrect={false}
          autoCapitalize={autoCapitalize}
          returnKeyType="done"
          onSubmitEditing={() => {
            if (!error) onSubmit(value);
          }}
          accessibilityLabel={label ?? title}
          style={[
            styles.input,
            typography.body,
            {
              color: colors.label,
              backgroundColor: colors.fill,
              borderColor: error && value.trim().length > 0 ? colors.negative : 'transparent',
            },
          ]}
        />
        {error && value.trim().length > 0 ? (
          <AppText variant="footnote" color="negative">
            {error}
          </AppText>
        ) : null}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  field: { gap: spacing.sm },
  input: {
    borderRadius: radius.sm,
    borderWidth: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    minHeight: 44,
  },
});
