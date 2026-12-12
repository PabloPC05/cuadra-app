// Header card of the transaction detail: category badge, amount (and its conversion when
// the movement is in another currency), the date or «Programado para…» and the kind.

import { StyleSheet, View } from 'react-native';

import { AppText, Icon } from '@/components/ui';
import { longDate } from '@/lib/dates';
import { categoryInfo, formatMoney, isScheduled, todayISO, type Group, type Transaction } from '@/lib/domain';
import { radius, SCREEN_MARGIN, spacing, typography, useTheme } from '@/theme';

import { conversionSentence, kindLabel, splitAmounts } from './helpers';

export function DetailHeader({ tx, group }: { tx: Transaction; group: Group }) {
  const { colors } = useTheme();
  const category = categoryInfo(group, tx.kind === 'transfer' ? 'transfer' : tx.category);
  const foreign = tx.currency !== group.currency;
  const converted = splitAmounts(tx, group).total;
  const rate = conversionSentence(tx, group);
  const scheduled = isScheduled(tx, todayISO());
  const date = longDate(tx.date);

  return (
    <View
      accessible
      accessibilityLabel={[
        `${kindLabel(tx)}: ${tx.title}`,
        formatMoney(tx.amount, tx.currency),
        foreign ? `equivalen a ${formatMoney(converted, group.currency)}` : '',
        rate ?? '',
        scheduled ? `programado para el ${date}` : date,
        category.label,
      ]
        .filter((part) => part !== '')
        .join('. ')}
      style={[styles.card, { backgroundColor: colors.card }]}
    >
      <View
        style={[styles.badge, { backgroundColor: category.color ? `${category.color}29` : colors.tintSoft }]}
        accessibilityElementsHidden
        importantForAccessibility="no"
      >
        <AppText style={{ fontSize: 30 }}>{category.emoji}</AppText>
      </View>

      <AppText tabular align="center" style={[typography.title1, { color: colors.label }]} numberOfLines={1}>
        {formatMoney(tx.amount, tx.currency)}
      </AppText>
      {foreign ? (
        <AppText variant="subheadline" color="secondary" tabular align="center">
          ≈ {formatMoney(converted, group.currency)}
        </AppText>
      ) : null}
      {rate ? (
        <AppText variant="caption1" color="tertiary" align="center">
          {rate}
        </AppText>
      ) : null}

      <View style={styles.metaRow}>
        <Icon ios={scheduled ? 'clock' : 'calendar'} android={scheduled ? 'schedule' : 'calendar_today'} size={14} color={colors.secondaryLabel} />
        <AppText variant="subheadline" color={scheduled ? 'warning' : 'secondary'} align="center">
          {scheduled ? `Programado para el ${date}` : date}
        </AppText>
      </View>

      <AppText variant="caption1" color="secondary" align="center">
        {kindLabel(tx)} · {category.label}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: SCREEN_MARGIN,
    marginTop: spacing.md,
    paddingVertical: spacing.xl,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.lg,
    alignItems: 'center',
    gap: spacing.xs,
  },
  badge: {
    width: 60,
    height: 60,
    borderRadius: 30,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.xs,
  },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: spacing.sm },
});
