// The expense the assistant proposes, summarised inside its bubble: what it is, how much,
// who paid and for whom, where each value comes from (SourceBadge) and the way into the
// confirmation form. Once saved it turns into "Guardado · Ver movimiento".

import { Pressable, StyleSheet, View } from 'react-native';

import { SourceBadge } from './SourceBadge';
import { draftPeopleNames, itemCountLabel, joinNames } from './people';
import { AppText, Button, Icon } from '@/components/ui';
import { longDate } from '@/lib/dates';
import { formatMoney, type CurrencyCode, type ExpenseDraft, type Member } from '@/lib/domain';
import { radius, spacing, useTheme } from '@/theme';

export interface DraftCardProps {
  draft: ExpenseDraft;
  members: Member[];
  /** Group currency, for the total of a draft priced in it. */
  currency: CurrencyCode;
  /** Movements already created from the message that carries this draft. */
  savedTransactionIds: string[];
  onReview: () => void;
  onOpenTransaction: (tid: string) => void;
}

export function DraftCard({
  draft,
  members,
  currency,
  savedTransactionIds,
  onReview,
  onOpenTransaction,
}: DraftCardProps) {
  const { colors } = useTheme();
  const payerName = draft.payerId ? members.find((member) => member.id === draft.payerId)?.name ?? null : null;
  const peopleNames = draftPeopleNames(draft, members);
  const money = draft.currency || currency;
  const total = draft.amount === null ? null : formatMoney(draft.amount, money);
  const date = draft.date === null ? null : longDate(draft.date);
  const savedId = savedTransactionIds[savedTransactionIds.length - 1] ?? null;

  return (
    <View style={[styles.card, { backgroundColor: colors.cardElevated }]}>
      <View style={styles.head}>
        <Icon ios="sparkles" android="auto_awesome" size={14} color={colors.tint} />
        <AppText variant="caption1" color="secondary" weight="600">
          {draft.kind === 'income' ? 'Ingreso propuesto' : 'Gasto propuesto'}
        </AppText>
      </View>

      <AppText variant="headline" numberOfLines={2}>
        {draft.title.trim() === '' ? 'Sin concepto' : draft.title}
      </AppText>
      <View style={styles.badges}>
        <SourceBadge field={draft.fields.title} />
        {draft.fields.amount ? <SourceBadge field={draft.fields.amount} /> : null}
        {draft.fields.date && date ? <SourceBadge field={draft.fields.date} /> : null}
      </View>

      {draft.merchant.trim() !== '' ? (
        <AppText variant="footnote" color="secondary" numberOfLines={1}>
          {draft.merchant.trim()}
        </AppText>
      ) : null}

      <View style={styles.totalRow}>
        <AppText variant="title3" tabular>
          {total ?? 'Sin importe'}
        </AppText>
        {draft.items.length > 0 ? (
          <AppText variant="footnote" color="secondary">
            {itemCountLabel(draft.items.length)}
          </AppText>
        ) : null}
      </View>

      <View style={styles.lines}>
        <View style={styles.line}>
          <Icon ios="person.fill" android="person" size={13} color={colors.secondaryLabel} />
          <AppText variant="footnote" color={payerName ? 'secondary' : 'warning'} style={styles.flex1} numberOfLines={1}>
            {payerName ? `Pagó ${payerName}` : 'Falta quién pagó'}
          </AppText>
          {draft.fields.payerId ? <SourceBadge field={draft.fields.payerId} /> : null}
        </View>
        <View style={styles.line}>
          <Icon ios="person.2" android="group" size={13} color={colors.secondaryLabel} />
          <AppText variant="footnote" color="secondary" style={styles.flex1} numberOfLines={2}>
            {peopleNames.length > 0 ? `Para ${joinNames(peopleNames)}` : 'Falta para quién'}
          </AppText>
          {draft.fields.memberIds ? <SourceBadge field={draft.fields.memberIds} /> : null}
        </View>
        {date ? (
          <View style={styles.line}>
            <Icon ios="clock" android="schedule" size={13} color={colors.secondaryLabel} />
            <AppText variant="footnote" color="secondary" style={styles.flex1} numberOfLines={1}>
              {date}
            </AppText>
          </View>
        ) : null}
      </View>

      {savedId ? (
        <Pressable
          onPress={() => onOpenTransaction(savedId)}
          accessibilityRole="button"
          accessibilityLabel="Guardado. Ver el movimiento"
          style={({ pressed }) => [styles.saved, { borderColor: colors.separator, opacity: pressed ? 0.6 : 1 }]}
        >
          <Icon ios="checkmark.circle.fill" android="check_circle" size={17} color={colors.positive} />
          <AppText variant="subheadline" color="positive" weight="600">
            Guardado
          </AppText>
          <AppText variant="subheadline" color="tint" style={styles.flex1} numberOfLines={1}>
            Ver movimiento
          </AppText>
          <Icon ios="chevron.right" android="chevron_right" size={13} color={colors.tertiaryLabel} />
        </Pressable>
      ) : (
        <Button
          title="Revisar y guardar"
          size="medium"
          icon={{ ios: 'square.and.pencil', android: 'edit' }}
          onPress={onReview}
          accessibilityHint="Abre el formulario con los datos que ha propuesto el asistente"
          style={styles.button}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.md, padding: spacing.md, gap: spacing.xs },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  totalRow: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm, marginTop: 2 },
  lines: { gap: 4, marginTop: 2 },
  line: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  saved: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    minHeight: 34,
  },
  button: { marginTop: spacing.sm },
  flex1: { flex: 1 },
});
