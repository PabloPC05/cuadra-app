// "Importar saldos": type, per person, how much they owe (−) or are owed (+). Nothing is
// written until the typed amounts add up to zero: then the sheet hands back the transfers
// (debtors -> creditors) that recreate those balances, titled «Saldo importado».

import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { MemberAvatar } from './MemberAvatar';
import { Sheet } from './Sheet';
import { AppText, Button } from '@/components/ui';
import { formatMoney, parseMoney, simplifyDebts, type Debt, type Group } from '@/lib/domain';
import { radius, spacing, typography, useTheme } from '@/theme';

type Entry = { negative: boolean; text: string };

export interface ImportBalancesSheetProps {
  visible: boolean;
  group: Group;
  gid: string;
  busy?: boolean;
  onSubmit: (debts: Debt[]) => void;
  onClose: () => void;
}

export function ImportBalancesSheet({ visible, group, gid, busy, onSubmit, onClose }: ImportBalancesSheetProps) {
  const { colors } = useTheme();
  const [entries, setEntries] = useState<Record<string, Entry>>({});

  // Empty amounts every time the sheet opens: it is a one-off transcription of balances.
  useEffect(() => {
    if (visible) setEntries({});
  }, [visible]);

  const members = useMemo(() => {
    const active = group.members.filter((member) => !member.archived);
    return active.length > 0 ? active : group.members;
  }, [group.members]);

  const entryOf = (memberId: string): Entry => entries[memberId] ?? { negative: false, text: '' };

  const balances = useMemo(
    () =>
      members.map((member) => {
        const entry = entries[member.id] ?? { negative: false, text: '' };
        const cents = parseMoney(entry.text, group.currency) ?? 0;
        return { memberId: member.id, net: entry.negative ? -cents : cents };
      }),
    [members, entries, group.currency],
  );

  const pending = balances.reduce((total, balance) => total + balance.net, 0);
  const debts = useMemo(() => simplifyDebts(balances.filter((balance) => balance.net !== 0)), [balances]);
  const canImport = pending === 0 && debts.length > 0 && !busy;

  const setEntry = (memberId: string, patch: Partial<Entry>) =>
    setEntries((prev) => ({ ...prev, [memberId]: { ...entryOf(memberId), ...patch } }));

  return (
    <Sheet
      visible={visible}
      title="Importar saldos"
      message="Escribe lo que debe (−) o le deben (+) cada persona. Cuando la suma sea cero, Cuadra crea los pagos «Saldo importado»."
      onClose={onClose}
      footer={
        <>
          <Button title="Cancelar" variant="tinted" onPress={onClose} style={{ flex: 1 }} />
          <Button
            title="Importar"
            onPress={() => onSubmit(debts)}
            disabled={!canImport}
            loading={busy}
            style={{ flex: 1 }}
          />
        </>
      }
    >
      {members.map((member) => {
        const entry = entryOf(member.id);
        return (
          <View key={member.id} style={styles.row}>
            <MemberAvatar member={member} size={32} gid={gid} />
            <AppText style={styles.name} numberOfLines={1}>
              {member.name}
            </AppText>
            <Pressable
              onPress={() => setEntry(member.id, { negative: !entry.negative })}
              accessibilityRole="button"
              accessibilityLabel={`${member.name}: ${entry.negative ? 'debe' : 'le deben'}`}
              accessibilityHint="Cambia el signo del saldo"
              style={({ pressed }) => [
                styles.sign,
                {
                  backgroundColor: entry.negative ? colors.tintSoft : colors.fill,
                  opacity: pressed ? 0.6 : 1,
                },
              ]}
            >
              <AppText weight="700" color={entry.negative ? 'tint' : 'secondary'}>
                {entry.negative ? '−' : '+'}
              </AppText>
            </Pressable>
            <TextInput
              value={entry.text}
              onChangeText={(text) => setEntry(member.id, { text })}
              placeholder="0"
              placeholderTextColor={colors.tertiaryLabel}
              selectionColor={colors.tint}
              keyboardType="decimal-pad"
              accessibilityLabel={`Saldo de ${member.name}`}
              style={[typography.body, styles.input, { color: colors.label, backgroundColor: colors.fill }]}
            />
          </View>
        );
      })}
      <AppText variant="footnote" color={pending === 0 ? 'secondary' : 'negative'}>
        {pending === 0
          ? 'Las cuentas cuadran.'
          : `Falta por cuadrar ${formatMoney(Math.abs(pending), group.currency)}`}
      </AppText>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44 },
  name: { flex: 1 },
  sign: {
    width: 34,
    height: 34,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: {
    minWidth: 92,
    textAlign: 'right',
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 8,
  },
});
