// Date row of the transaction editor. iOS expands an inline calendar inside the
// inset grouped form, Android opens the native dialog, the web build falls back to
// a text field so the form still works in a browser.

import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { useEffect, useState } from 'react';
import { Platform, View } from 'react-native';

import { Button, Row, TextField } from '@/components/ui';
import { dateFromIso, isoFromDate, longDate } from '@/lib/dates';
import { isISODate } from '@/lib/domain';
import { spacing, useTheme } from '@/theme';

export interface DateFieldProps {
  /** "YYYY-MM-DD" */
  value: string;
  onChange: (iso: string) => void;
  disabled?: boolean;
}

export function DateField({ value, onChange, disabled }: DateFieldProps) {
  const { colors, dark } = useTheme();
  const [expanded, setExpanded] = useState(false);
  const [webDraft, setWebDraft] = useState(value);

  useEffect(() => {
    setWebDraft(value);
  }, [value]);

  if (Platform.OS === 'web') {
    return (
      <TextField
        label="Fecha"
        value={webDraft}
        onChangeText={(text) => {
          setWebDraft(text);
          const iso = text.trim();
          if (isISODate(iso)) onChange(iso);
        }}
        placeholder="AAAA-MM-DD"
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={10}
        editable={!disabled}
        onBlur={() => setWebDraft(value)}
        accessibilityLabel="Fecha"
        accessibilityHint="Escríbela como año, mes y día"
      />
    );
  }

  if (Platform.OS === 'android') {
    return (
      <Row
        title="Fecha"
        value={longDate(value)}
        chevron
        disabled={disabled}
        accessibilityLabel={`Fecha, ${longDate(value)}`}
        accessibilityHint="Abre el calendario"
        onPress={() => {
          DateTimePickerAndroid.open({
            value: dateFromIso(value),
            mode: 'date',
            onValueChange: (_event, date) => onChange(isoFromDate(date)),
          });
        }}
      />
    );
  }

  return (
    <>
      <Row
        title="Fecha"
        value={longDate(value)}
        chevron
        disabled={disabled}
        accessibilityLabel={`Fecha, ${longDate(value)}`}
        accessibilityHint="Muestra u oculta el calendario"
        onPress={() => setExpanded((open) => !open)}
      />
      {expanded ? (
        <View style={{ paddingBottom: spacing.sm, alignItems: 'center' }}>
          <DateTimePicker
            value={dateFromIso(value)}
            mode="date"
            display="inline"
            locale="es-ES"
            themeVariant={dark ? 'dark' : 'light'}
            accentColor={colors.tint}
            onChange={(_event, date) => {
              if (date) onChange(isoFromDate(date));
            }}
          />
          <Button
            title="Listo"
            variant="plain"
            size="small"
            onPress={() => setExpanded(false)}
            style={{ alignSelf: 'flex-end', marginRight: spacing.md }}
          />
        </View>
      ) : null}
    </>
  );
}
