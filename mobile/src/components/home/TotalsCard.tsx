// Summary card at the top of Home: how much I am owed or owe across every group,
// one line per currency (amounts in different currencies can't be added up).

import { StyleSheet, View } from 'react-native';

import { AppText, MoneyText } from '@/components/ui';
import { formatMoney, type Cents, type CurrencyCode } from '@/lib/domain';
import { radius, SCREEN_MARGIN, spacing, useTheme } from '@/theme';

export interface CurrencyTotal {
  currency: CurrencyCode;
  /** Sum of my net balances in groups with this currency. */
  net: Cents;
}

export function TotalsCard({ totals }: { totals: CurrencyTotal[] }) {
  const { colors } = useTheme();
  if (totals.length === 0) return null;

  return (
    <View style={[styles.card, { backgroundColor: colors.card }]}>
      {totals.map((total, index) => {
        const owed = total.net > 0;
        const label = owed ? 'En total te deben' : 'En total debes';
        const amount = formatMoney(owed ? total.net : -total.net, total.currency);
        return (
          <View key={total.currency}>
            {index > 0 ? <View style={[styles.divider, { backgroundColor: colors.separator }]} /> : null}
            <View
              style={styles.row}
              accessible
              accessibilityRole="text"
              accessibilityLabel={`${label} ${amount}`}
            >
              {totals.length > 1 ? (
                <View style={[styles.code, { backgroundColor: colors.fill }]}>
                  <AppText variant="caption1" color="secondary">
                    {total.currency}
                  </AppText>
                </View>
              ) : null}
              <AppText color="secondary" style={styles.label} numberOfLines={2}>
                {label}
              </AppText>
              <MoneyText
                variant="title3"
                cents={owed ? total.net : -total.net}
                currency={total.currency}
                color={owed ? 'positive' : 'negative'}
                numberOfLines={1}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { marginHorizontal: SCREEN_MARGIN, marginTop: spacing.lg, borderRadius: radius.md, paddingHorizontal: spacing.lg },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.md },
  label: { flex: 1 },
  divider: { height: StyleSheet.hairlineWidth },
  code: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.sm },
});
