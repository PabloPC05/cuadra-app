// Hero amount field of the transaction editor: a big centred number, the currency
// code next to it (tappable to change it) and, for a foreign currency, the total
// converted to the group currency. Typing a simple operation ("12+3,5") shows the
// result underneath and the field converts it to a plain amount on blur.

import { Pressable, StyleSheet, TextInput, View, useWindowDimensions } from 'react-native';

import { AppText, Icon } from '@/components/ui';
import { currencyInfo, type CurrencyCode } from '@/lib/domain';
import { MIN_TOUCH, spacing, tabularNums, typography, useTheme } from '@/theme';

export interface AmountFieldProps {
  value: string;
  onChangeText: (text: string) => void;
  onBlur?: () => void;
  currency: CurrencyCode;
  /** Opens the currency picker. Leave undefined to show a fixed currency (payments). */
  onPressCurrency?: () => void;
  autoFocus?: boolean;
  disabled?: boolean;
  /** Shows a total computed elsewhere (por artículos): not editable, full opacity. */
  readOnly?: boolean;
  /** "= 15,50" while the text is an operation the calculator could solve. */
  hint?: string | null;
  /** "≈ 41,40 €" when the transaction is in a currency other than the group's. */
  converted?: string | null;
}

const DIGIT_WIDTH = 0.62; // tabular digits are ~0.62 em wide in the system font
const MAX_LENGTH = 40;

export function AmountField({
  value,
  onChangeText,
  onBlur,
  currency,
  onPressCurrency,
  autoFocus,
  disabled,
  readOnly,
  hint,
  converted,
}: AmountFieldProps) {
  const { colors } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const digits = currencyInfo(currency).digits;
  const locked = disabled || readOnly;

  // TextInput does not grow with its content, so reserve room for what is typed and
  // keep the number optically centred together with the currency code.
  const fontSize = typography.largeTitle.fontSize;
  const characters = Math.max(3, value.replace(/\s/g, '').length);
  const inputWidth = Math.min(
    width * 0.68,
    Math.max(72, characters * fontSize * DIGIT_WIDTH * fontScale + 12),
  );

  const currencyLabel = (
    <View style={styles.currencyLabel}>
      <AppText variant="title3" weight="600" color={onPressCurrency ? 'tint' : 'secondary'}>
        {currency}
      </AppText>
      {onPressCurrency ? (
        <Icon ios="chevron.down" android="expand_more" size={13} color={colors.tint} />
      ) : null}
    </View>
  );

  return (
    <View style={styles.wrap}>
      <View style={styles.row}>
        <TextInput
          value={value}
          onChangeText={onChangeText}
          onBlur={onBlur}
          placeholder={digits === 0 ? '0' : '0,00'}
          placeholderTextColor={colors.tertiaryLabel}
          selectionColor={colors.tint}
          keyboardType="decimal-pad"
          inputMode="decimal"
          maxLength={MAX_LENGTH}
          autoFocus={autoFocus}
          editable={!locked}
          accessibilityLabel="Importe"
          accessibilityHint={
            readOnly
              ? 'Se calcula con los productos del ticket'
              : 'Escribe el total o una operación, por ejemplo 12+3,5'
          }
          accessibilityValue={value ? { text: value } : undefined}
          style={[
            tabularNums,
            styles.input,
            {
              fontSize: typography.largeTitle.fontSize,
              width: inputWidth,
              color: colors.label,
              opacity: disabled ? 0.5 : 1,
            },
          ]}
        />
        {onPressCurrency ? (
          <Pressable
            onPress={onPressCurrency}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityLabel={`Moneda, ${currency}`}
            accessibilityHint="Elige otra moneda para este movimiento"
            hitSlop={8}
            style={({ pressed }) => (pressed ? { opacity: 0.5 } : null)}
          >
            {currencyLabel}
          </Pressable>
        ) : (
          currencyLabel
        )}
      </View>
      {hint ? (
        <AppText variant="footnote" color="secondary" align="center" tabular>
          {hint}
        </AppText>
      ) : null}
      {converted ? (
        <AppText variant="subheadline" color="secondary" align="center" tabular>
          {converted}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingVertical: spacing.lg, gap: 2 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  input: { padding: 0, margin: 0, textAlign: 'center', fontWeight: '700' },
  currencyLabel: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: MIN_TOUCH },
});
