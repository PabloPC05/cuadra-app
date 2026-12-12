// One foreign currency's exchange rate: the rate of the day, the fixed rate the group chose,
// and the two ways of changing it («usar este cambio en adelante» or back to automatic).
// Applying a rate to the movements already saved is a separate, confirmed action.

import { useEffect, useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';

import { BulkProgress } from './BulkProgress';
import { Sheet } from './Sheet';
import { parseDecimal } from './helpers';
import { AppText, Button } from '@/components/ui';
import { currencyInfo, type CurrencyCode } from '@/lib/domain';
import { radius, spacing, typography, useTheme } from '@/theme';

/** 1.0864 -> "1,0864", 0.92 -> "0,92" (up to four decimals, no trailing zeroes). */
export function rateText(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return '';
  return Number(rate.toFixed(4)).toLocaleString('es-ES', { maximumFractionDigits: 4, useGrouping: false });
}

export interface RateSheetProps {
  visible: boolean;
  /** Foreign currency, e.g. "USD". */
  currency: CurrencyCode;
  /** Group currency, e.g. "EUR". */
  target: CurrencyCode;
  /** Live rate of the day (units of `target` per 1 `currency`), or null if unavailable. */
  liveRate: number | null;
  /** Fixed rate stored in the group, if any. */
  fixedRate?: number;
  /** Movements already saved in this currency. */
  usedBy: number;
  busy?: boolean;
  progress?: { done: number; total: number } | null;
  onSave: (rate: number | null) => void;
  onApplyExisting: (rate: number) => void;
  onClose: () => void;
}

export function RateSheet({
  visible,
  currency,
  target,
  liveRate,
  fixedRate,
  usedBy,
  busy,
  progress,
  onSave,
  onApplyExisting,
  onClose,
}: RateSheetProps) {
  const { colors } = useTheme();
  const [text, setText] = useState('');

  useEffect(() => {
    if (!visible) return;
    setText(rateText(fixedRate ?? liveRate ?? 0));
  }, [visible, fixedRate, liveRate]);

  const parsed = parseDecimal(text);
  const valid = parsed !== null && parsed > 0;
  const info = currencyInfo(currency);
  const targetInfo = currencyInfo(target);

  return (
    <Sheet
      visible={visible}
      title={`${info.name} (${currency})`}
      message={`Cuántos ${targetInfo.symbol} (${target}) vale 1 ${info.symbol} (${currency}).`}
      onClose={busy ? () => undefined : onClose}
      footer={
        <>
          <Button title="Cerrar" variant="tinted" onPress={onClose} disabled={busy} style={{ flex: 1 }} />
          <Button
            title="Guardar tipo fijo"
            onPress={() => {
              if (parsed !== null && parsed > 0) onSave(parsed);
            }}
            disabled={!valid || parsed === fixedRate}
            loading={busy}
            style={{ flex: 1 }}
          />
        </>
      }
    >
      <View style={styles.rateRow}>
        <AppText variant="title3">{`1 ${info.symbol} =`}</AppText>
        <TextInput
          value={text}
          onChangeText={setText}
          keyboardType="decimal-pad"
          returnKeyType="done"
          selectTextOnFocus
          accessibilityLabel={`Cambio del ${currency} al ${target}`}
          style={[typography.title3, styles.input, { color: colors.label, backgroundColor: colors.fill }]}
        />
        <AppText variant="title3">{targetInfo.symbol}</AppText>
      </View>

      <AppText variant="footnote" color="secondary">
        {liveRate === null
          ? 'No hay cambio del día disponible ahora mismo: puedes fijar uno a mano.'
          : `Cambio de hoy: 1 ${currency} = ${rateText(liveRate)} ${target}.`}
        {fixedRate === undefined ? '' : ` Tipo fijo del grupo: 1 ${currency} = ${rateText(fixedRate)} ${target}.`}
      </AppText>

      {fixedRate !== undefined ? (
        <Button
          title="Volver al automático"
          variant="tinted"
          onPress={() => onSave(null)}
          disabled={busy}
        />
      ) : null}

      {usedBy > 0 ? (
        <>
          <Button
            title={`Aplicar a los ${usedBy} ${usedBy === 1 ? 'movimiento' : 'movimientos'} en ${currency}`}
            variant="plain"
            onPress={() => {
              if (parsed !== null && parsed > 0) onApplyExisting(parsed);
            }}
            disabled={!valid || busy}
            accessibilityHint={`Cambia el cambio de los movimientos ya guardados en ${info.name}`}
          />
          <AppText variant="footnote" color="secondary">
            Solo cambia el cambio usado para pasar a {target}: los importes en {currency} no se tocan.
          </AppText>
        </>
      ) : null}

      {progress ? <BulkProgress done={progress.done} total={progress.total} label="Aplicando" /> : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  rateRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  input: {
    flex: 1,
    textAlign: 'right',
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    minHeight: 44,
  },
});
