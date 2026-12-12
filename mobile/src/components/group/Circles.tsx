// «Le toca pagar a…»: every member as a circle, sized by how much they owe or are owed,
// with the person who owes the most in the middle. Tapping a circle starts a movement paid
// by that person; long-pressing opens their settings.

import { Pressable, StyleSheet, View } from 'react-native';

import { AppText, Avatar, type TextColor } from '@/components/ui';
import { formatMoney, type Balance, type Cents, type CurrencyCode, type Member } from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { SCREEN_MARGIN, spacing, useTheme } from '@/theme';

import { netPhrase } from './helpers';

const MIN_SIZE = 46;
const MAX_SIZE = 78;

interface Entry {
  member: Member;
  net: Cents;
}

export interface CirclesProps {
  members: Member[];
  balances: Balance[];
  /** Member with the lowest balance ("le toca pagar a…"), or null when nobody owes. */
  nextPayer: string | null;
  currency: CurrencyCode;
  onPress: (member: Member) => void;
  onLongPress: (member: Member) => void;
}

/**
 * Sorted from the most negative balance to the most positive, with the person who owes the
 * most moved to the middle so they read as the focus of the row.
 */
function layout(members: Member[], balances: Balance[], nextPayer: string | null): Entry[] {
  const netById = new Map(balances.map((balance) => [balance.memberId, balance.net]));
  const entries: Entry[] = members
    .map((member) => ({ member, net: netById.get(member.id) ?? 0 }))
    .filter((entry) => !entry.member.archived || entry.net !== 0)
    .sort((a, b) => a.net - b.net || a.member.name.localeCompare(b.member.name));

  const index = entries.findIndex((entry) => entry.member.id === nextPayer);
  if (index >= 0 && entries.length > 2) {
    const [focus] = entries.splice(index, 1);
    if (focus) entries.splice(Math.floor(entries.length / 2), 0, focus);
  }
  return entries;
}

export function Circles({ members, balances, nextPayer, currency, onPress, onLongPress }: CirclesProps) {
  const { colors } = useTheme();
  const entries = layout(members, balances, nextPayer);
  if (entries.length === 0) return null;

  const top = entries.find((entry) => entry.member.id === nextPayer) ?? null;
  const maxAbs = Math.max(1, ...entries.map((entry) => Math.abs(entry.net)));

  return (
    <View style={styles.wrap}>
      <AppText variant="footnote" color="secondary" style={styles.title}>
        {top ? `Le toca pagar a ${top.member.name}` : 'Todos en paz'}
      </AppText>
      <View style={styles.row} accessibilityRole="none">
        {entries.map((entry) => {
          const size = Math.round(MIN_SIZE + (MAX_SIZE - MIN_SIZE) * (Math.abs(entry.net) / maxAbs));
          const tone: TextColor = entry.net > 0 ? 'positive' : entry.net < 0 ? 'negative' : 'secondary';
          const ring = entry.net > 0 ? colors.positive : entry.net < 0 ? colors.negative : colors.separator;
          const amount = entry.net === 0 ? 'en paz' : formatMoney(Math.abs(entry.net), currency);
          return (
            <Pressable
              key={entry.member.id}
              onPress={() => {
                haptics.selection();
                onPress(entry.member);
              }}
              onLongPress={() => onLongPress(entry.member)}
              delayLongPress={350}
              accessibilityRole="button"
              accessibilityLabel={`${entry.member.name}, ${netPhrase(entry.net, currency)}, toca para apuntar un gasto pagado por ${entry.member.name}`}
              accessibilityHint="Mantén pulsado para ver los ajustes de esta persona"
              android_ripple={{ color: colors.fill, borderless: true, radius: MAX_SIZE / 2 }}
              style={({ pressed }) => [styles.item, { opacity: pressed ? 0.7 : 1 }]}
            >
              <View
                style={[
                  styles.circle,
                  { width: size, height: size, borderRadius: size / 2, borderColor: ring },
                ]}
              >
                <Avatar member={entry.member} size={size - 8} />
              </View>
              <AppText variant="caption1" align="center" numberOfLines={2}>
                {entry.member.name}
              </AppText>
              <AppText variant="caption2" color={tone} align="center" tabular numberOfLines={1}>
                {amount}
              </AppText>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginTop: spacing.lg },
  title: { marginHorizontal: SCREEN_MARGIN + spacing.lg, marginBottom: spacing.xs },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    alignItems: 'flex-start',
    paddingHorizontal: SCREEN_MARGIN,
    rowGap: spacing.md,
    columnGap: spacing.lg,
  },
  item: { alignItems: 'center', gap: 3, minWidth: MAX_SIZE, maxWidth: MAX_SIZE + 24, paddingVertical: 2 },
  circle: {
    borderWidth: 3,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
});
