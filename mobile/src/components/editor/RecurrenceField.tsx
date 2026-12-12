// "Repetir" of the editor: never / every N days, weeks, months or years, with an optional
// end date. The recurrence is stored on the movement and the server creates the copies
// when they fall due; every copy notifies the group.

import { useState } from 'react';
import { Pressable, StyleSheet, Switch, View } from 'react-native';

import { DateField } from './DateField';
import { PickerSheet } from './PickerSheet';
import { AppText, Icon, Row, Section } from '@/components/ui';
import { isoFromDate, dateFromIso, longDate } from '@/lib/dates';
import { recurrenceLabel, type RecurrenceFreq } from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { MIN_TOUCH, spacing, useTheme } from '@/theme';

/** Values of the "Repetir" row; `none` keeps the movement as a one-off. */
export interface RecurrenceDraft {
  freq: RecurrenceFreq | 'none';
  /** Every `interval` periods, 1..365. */
  interval: number;
  /** Last date an occurrence is created, or null. */
  until: string | null;
}

export const NO_RECURRENCE: RecurrenceDraft = { freq: 'none', interval: 1, until: null };

const OPTIONS: readonly { freq: RecurrenceFreq | 'none'; label: string }[] = [
  { freq: 'none', label: 'Nunca' },
  { freq: 'day', label: 'Cada día' },
  { freq: 'week', label: 'Cada semana' },
  { freq: 'month', label: 'Cada mes' },
  { freq: 'year', label: 'Cada año' },
];

const UNIT: Record<RecurrenceFreq, [string, string]> = {
  day: ['día', 'días'],
  week: ['semana', 'semanas'],
  month: ['mes', 'meses'],
  year: ['año', 'años'],
};

/** Spanish label of the current value ("Nunca", "Cada 2 semanas hasta el 3 dic 2026"). */
export function recurrenceText(value: RecurrenceDraft): string {
  if (value.freq === 'none') return 'Nunca';
  return recurrenceLabel({ freq: value.freq, interval: value.interval, until: value.until });
}

/** One year after the movement, the usual end date for a new recurrence. */
function defaultUntil(date: string): string {
  const next = dateFromIso(date);
  next.setFullYear(next.getFullYear() + 1);
  return isoFromDate(next);
}

export interface RecurrenceFieldProps {
  value: RecurrenceDraft;
  onChange: (patch: Partial<RecurrenceDraft>) => void;
  /** Date of the movement: an end date before it is a problem. */
  date: string;
  disabled?: boolean;
  /** Payments don't repeat. */
  transfer?: boolean;
}

export function RecurrenceField({ value, onChange, date, disabled, transfer }: RecurrenceFieldProps) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);

  const unit = value.freq === 'none' ? '' : UNIT[value.freq][value.interval === 1 ? 0 : 1];
  const untilTooEarly = value.until !== null && value.until < date;

  function setInterval(interval: number): void {
    const next = Math.min(365, Math.max(1, interval));
    if (next === value.interval) return;
    haptics.selection();
    onChange({ interval: next });
  }

  return (
    <>
      <Row
        title="Repetir"
        value={transfer ? 'Nunca' : recurrenceText(value)}
        chevron={!transfer}
        disabled={disabled || transfer}
        accessibilityLabel={`Repetir, ${transfer ? 'Nunca' : recurrenceText(value)}`}
        accessibilityHint={transfer ? 'Los pagos no se pueden repetir' : 'Elige cada cuánto se repite'}
        onPress={() => setOpen(true)}
      />

      <PickerSheet visible={open} title="Repetir" onClose={() => setOpen(false)}>
        <Section footer="Se creará automáticamente cada vez y se avisará a todos.">
          {OPTIONS.map((option) => (
            <Row
              key={option.freq}
              title={option.label}
              checked={value.freq === option.freq}
              onPress={() => {
                haptics.selection();
                if (option.freq === 'none') onChange({ freq: 'none', until: null });
                else onChange({ freq: option.freq, interval: value.freq === 'none' ? 1 : value.interval });
              }}
            />
          ))}
        </Section>

        {value.freq !== 'none' ? (
          <>
            <Section header="Frecuencia">
              <View style={styles.stepRow}>
                <AppText style={styles.flex1}>Repetir cada</AppText>
                <View
                  accessible
                  style={[styles.stepper, { backgroundColor: colors.fill }]}
                  accessibilityLabel={`Cada ${value.interval} ${unit}`}
                >
                  <Pressable
                    onPress={() => setInterval(value.interval - 1)}
                    disabled={value.interval <= 1}
                    accessibilityRole="button"
                    accessibilityLabel="Un periodo menos"
                    accessibilityState={{ disabled: value.interval <= 1 }}
                    style={({ pressed }) => [styles.stepButton, pressed ? { opacity: 0.5 } : null]}
                  >
                    <Icon
                      ios="minus"
                      android="remove"
                      size={16}
                      color={value.interval <= 1 ? colors.tertiaryLabel : colors.tint}
                    />
                  </Pressable>
                  <AppText tabular style={styles.stepValue}>
                    {String(value.interval)}
                  </AppText>
                  <Pressable
                    onPress={() => setInterval(value.interval + 1)}
                    disabled={value.interval >= 365}
                    accessibilityRole="button"
                    accessibilityLabel="Un periodo más"
                    accessibilityState={{ disabled: value.interval >= 365 }}
                    style={({ pressed }) => [styles.stepButton, pressed ? { opacity: 0.5 } : null]}
                  >
                    <Icon
                      ios="plus"
                      android="add"
                      size={16}
                      color={value.interval >= 365 ? colors.tertiaryLabel : colors.tint}
                    />
                  </Pressable>
                </View>
                <AppText color="secondary">{unit}</AppText>
              </View>
            </Section>

            <Section
              header="Hasta"
              footer={
                untilTooEarly
                  ? 'La fecha de fin no puede ser anterior a la del movimiento.'
                  : 'Si no pones fecha, se repetirá hasta que lo borres.'
              }
            >
              <View style={styles.switchRow}>
                <AppText style={styles.flex1}>Poner una fecha de fin</AppText>
                <Switch
                  value={value.until !== null}
                  onValueChange={(on) => {
                    haptics.selection();
                    onChange({ until: on ? defaultUntil(date) : null });
                  }}
                  trackColor={{ true: colors.tint, false: colors.fill }}
                  ios_backgroundColor={colors.fill}
                  accessibilityLabel="Poner una fecha de fin"
                />
              </View>
              {value.until !== null ? (
                <DateField value={value.until} onChange={(iso) => onChange({ until: iso })} />
              ) : null}
            </Section>

            <AppText variant="footnote" color="secondary" style={styles.summary}>
              {recurrenceText(value)}
              {value.until !== null && !untilTooEarly ? ` · termina el ${longDate(value.until)}` : ''}
            </AppText>
          </>
        ) : null}
      </PickerSheet>
    </>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  stepper: { flexDirection: 'row', alignItems: 'center', borderRadius: 8, overflow: 'hidden' },
  stepButton: { width: MIN_TOUCH, height: MIN_TOUCH, alignItems: 'center', justifyContent: 'center' },
  stepValue: { minWidth: 28, textAlign: 'center' },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing.lg,
  },
  summary: { marginHorizontal: spacing.xl, marginTop: spacing.md },
});
