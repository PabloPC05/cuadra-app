// "Tipo de cambio" of a movement in a currency other than the group's: the rate row, where
// it comes from (the group's fixed rate, the day's reference rates or what the user typed)
// and the switch to remember it for future movements.

import { ActivityIndicator, StyleSheet, Switch, TextInput, View } from 'react-native';

import { AppText } from '@/components/ui';
import type { CurrencyCode } from '@/lib/domain';
import { MIN_TOUCH, radius, spacing, tabularNums, typography, useTheme } from '@/theme';

/** Where the rate on screen comes from. */
export type RateSource = 'loading' | 'fixed' | 'live' | 'manual';

export interface RateSectionProps {
  currency: CurrencyCode;
  groupCurrency: CurrencyCode;
  rateText: string;
  onChangeRate: (text: string) => void;
  onBlurRate?: () => void;
  source: RateSource;
  /** The day's rates could not be fetched and the user has not typed a rate yet. */
  failed?: boolean;
  disabled?: boolean;
  /** "Usar este cambio en adelante" (saved as a fixed rate of the group). */
  useForward: boolean;
  onChangeUseForward: (value: boolean) => void;
}

export function RateSection({
  currency,
  groupCurrency,
  rateText,
  onChangeRate,
  onBlurRate,
  source,
  failed,
  disabled,
  useForward,
  onChangeUseForward,
}: RateSectionProps) {
  const { colors } = useTheme();

  const footer =
    source === 'loading'
      ? 'Buscando el cambio del día…'
      : source === 'fixed'
        ? 'Cambio fijo del grupo. Puedes cambiarlo en los ajustes del grupo.'
        : source === 'live'
          ? 'Cambio del día (fuente: BCE). Puedes escribirlo a mano.'
          : failed
            ? 'No se pudo obtener el cambio del día. Escríbelo a mano.'
            : 'Cambio escrito a mano. Los saldos del grupo se calculan con él.';

  return (
    <View>
      <View style={styles.headerRow}>
        <AppText variant="footnote" color="secondary" accessibilityRole="header">
          Tipo de cambio
        </AppText>
      </View>
      <View style={[styles.card, { backgroundColor: colors.card }]}>
        <View style={styles.rateRow}>
          <AppText color="secondary">{`1 ${currency} =`}</AppText>
          {source === 'loading' ? (
            <ActivityIndicator style={styles.spinner} />
          ) : (
            <TextInput
              value={rateText}
              onChangeText={onChangeRate}
              onBlur={onBlurRate}
              editable={!disabled}
              keyboardType="decimal-pad"
              inputMode="decimal"
              placeholder="1"
              placeholderTextColor={colors.tertiaryLabel}
              selectionColor={colors.tint}
              accessibilityLabel={`Tipo de cambio de ${currency} a ${groupCurrency}`}
              accessibilityHint="Escribe cuántos euros vale una unidad de la moneda del movimiento"
              style={[typography.body, tabularNums, styles.input, { color: colors.label }]}
            />
          )}
          <AppText color="secondary">{groupCurrency}</AppText>
        </View>
        <View style={[styles.separator, { backgroundColor: colors.separator }]} />
        <View style={styles.switchRow}>
          <AppText style={styles.flex1}>Usar este cambio en adelante</AppText>
          <Switch
            value={useForward}
            onValueChange={(value) => onChangeUseForward(value)}
            disabled={disabled}
            trackColor={{ true: colors.tint, false: colors.fill }}
            ios_backgroundColor={colors.fill}
            accessibilityLabel="Usar este cambio en adelante"
            accessibilityHint="Guarda este cambio en el grupo para los próximos movimientos"
          />
        </View>
      </View>
      <AppText variant="footnote" color="secondary" style={styles.footer}>
        {footer}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  headerRow: { marginHorizontal: spacing.xxl, marginTop: spacing.xl, marginBottom: 6 },
  card: { marginHorizontal: spacing.lg, borderRadius: radius.md, overflow: 'hidden' },
  rateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing.lg,
  },
  spinner: { flex: 1 },
  input: { flex: 1, minHeight: 32, paddingVertical: 0, textAlign: 'right' },
  separator: { height: StyleSheet.hairlineWidth, marginLeft: spacing.lg },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing.lg,
  },
  flex1: { flex: 1 },
  footer: { marginHorizontal: spacing.xxl, marginTop: 6 },
});
