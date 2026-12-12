// «Pagado por», «Reparto», my part of the movement and the itemised receipt lines: the
// same per-person amounts the balances use, in the transaction currency and, when the
// movement is in another currency, also in the group currency.

import { StyleSheet, View } from 'react-native';

import { namesList } from '@/components/group/helpers';
import { AppText, Avatar, Icon, MoneyText, Row, Section } from '@/components/ui';
import {
  formatMoney,
  type Cents,
  type CurrencyCode,
  type Group,
  type Transaction,
} from '@/lib/domain';
import { SCREEN_MARGIN, spacing, useTheme } from '@/theme';

import { consumerIds, effectPhrase, payerIds, splitAmounts } from './helpers';

function AmountColumn({
  cents,
  currency,
  groupCents,
  groupCurrency,
}: {
  cents: Cents;
  currency: CurrencyCode;
  groupCents?: Cents;
  groupCurrency: CurrencyCode;
}) {
  const showConverted = currency !== groupCurrency && typeof groupCents === 'number';
  return (
    <View style={styles.amountColumn}>
      <AppText tabular numberOfLines={1}>
        {formatMoney(cents, currency)}
      </AppText>
      {showConverted ? (
        <AppText variant="caption1" color="secondary" tabular numberOfLines={1}>
          ≈ {formatMoney(groupCents, groupCurrency)}
        </AppText>
      ) : null}
    </View>
  );
}

export function PaidBySection({ tx, group }: { tx: Transaction; group: Group }) {
  const amounts = splitAmounts(tx, group);
  return (
    <Section header="Pagado por" separatorInset={60}>
      {payerIds(tx).map((memberId) => {
        const member = group.members.find((entry) => entry.id === memberId);
        if (!member) return null;
        const inTx = tx.payers.find((payer) => payer.memberId === memberId)?.amount ?? 0;
        return (
          <Row
            key={memberId}
            leading={<Avatar member={member} />}
            title={member.name}
            value={
              <AmountColumn
                cents={inTx}
                currency={tx.currency}
                groupCents={amounts.paid[memberId]}
                groupCurrency={group.currency}
              />
            }
            accessibilityLabel={`${member.name} pagó ${formatMoney(inTx, tx.currency)}`}
          />
        );
      })}
    </Section>
  );
}

export function SplitSection({
  tx,
  group,
  meId,
}: {
  tx: Transaction;
  group: Group;
  meId: string | undefined;
}) {
  const amounts = splitAmounts(tx, group);
  const ids = consumerIds(tx);
  return (
    <Section
      header="Reparto"
      separatorInset={60}
      footer={ids.length === 0 ? 'Este movimiento no tiene reparto.' : undefined}
    >
      {ids.map((memberId) => {
        const member = group.members.find((entry) => entry.id === memberId);
        if (!member) return null;
        const isMe = !!meId && member.id === meId;
        const inTx = amounts.inTx[memberId] ?? 0;
        const inGroup = amounts.inGroup[memberId] ?? inTx;
        return (
          <Row
            key={memberId}
            leading={<Avatar member={member} />}
            title={isMe ? `${member.name} (tú)` : member.name}
            action={isMe}
            value={
              <AmountColumn
                cents={inTx}
                currency={tx.currency}
                groupCents={inGroup}
                groupCurrency={group.currency}
              />
            }
            accessibilityLabel={`${member.name}${isMe ? ', tú' : ''}: ${formatMoney(inTx, tx.currency)}`}
          />
        );
      })}
    </Section>
  );
}

/** Highlighted line with what this movement does to my balance. */
export function MyEffect({ effect, currency }: { effect: Cents; currency: CurrencyCode }) {
  const { colors } = useTheme();
  const positive = effect > 0;
  // Owed to me = positive colour, I owe = negative colour (with the words saying it too).
  const tone = effect > 0 ? colors.positive : effect < 0 ? colors.negative : colors.secondaryLabel;
  return (
    <View
      accessible
      accessibilityLabel={`${effectPhrase(effect, currency)} con este movimiento`}
      style={[styles.effect, { backgroundColor: colors.card, borderWidth: StyleSheet.hairlineWidth, borderColor: tone }]}
    >
      <Icon
        ios={positive ? 'arrow.down.left.circle.fill' : 'arrow.up.right.circle.fill'}
        android={positive ? 'south_west' : 'north_east'}
        size={20}
        color={tone}
      />
      <AppText variant="headline" color={effect > 0 ? 'positive' : effect < 0 ? 'negative' : 'secondary'}>
        {effectPhrase(effect, currency)}
      </AppText>
      <AppText variant="footnote" color="secondary" style={{ flexShrink: 1 }}>
        con este movimiento
      </AppText>
    </View>
  );
}

export function ItemsSection({ tx, group }: { tx: Transaction; group: Group }) {
  const itemization = tx.itemization;
  if (!itemization || itemization.items.length === 0) return null;
  return (
    <Section header="Productos" separatorInset={16}>
      {itemization.items.map((item, index) => (
        <Row
          key={`${index}-${item.title}`}
          title={item.title}
          subtitle={namesList(item.memberIds.map((id) => group.members.find((m) => m.id === id)?.name ?? 'Alguien'))}
          value={formatMoney(item.amount, tx.currency)}
          accessibilityLabel={`${item.title}, ${formatMoney(item.amount, tx.currency)}`}
        />
      ))}
      {itemization.tax > 0 ? (
        <Row title="Impuestos" value={formatMoney(itemization.tax, tx.currency)} />
      ) : null}
      {itemization.tip > 0 ? (
        <Row title="Propina" value={formatMoney(itemization.tip, tx.currency)} />
      ) : null}
      <Row
        title="Total"
        value={
          <View style={styles.total}>
            <AppText tabular weight="600">
              {formatMoney(tx.amount, tx.currency)}
            </AppText>
            {tx.currency !== group.currency ? (
              <MoneyText
                cents={splitAmounts(tx, group).total}
                currency={group.currency}
                variant="caption1"
                color="secondary"
              />
            ) : null}
          </View>
        }
        accessibilityLabel={`Total ${formatMoney(tx.amount, tx.currency)}`}
      />
    </Section>
  );
}

const styles = StyleSheet.create({
  amountColumn: { alignItems: 'flex-end', gap: 1 },
  effect: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
    marginHorizontal: SCREEN_MARGIN,
    marginTop: spacing.lg,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: 16,
  },
  total: { alignItems: 'flex-end' },
});
