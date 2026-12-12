// The "Saldos" tab: every member's net balance with a diverging bar, the suggested
// payments that settle the group («Saldar», «Recordar»), «Saldar todo», «Recordar a
// todos», the same amounts in another currency (display only) and «¿Cómo se ha
// calculado?». The props are unchanged: the group screen keeps rendering it.

import { router } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { Alert, Pressable, Share, StyleSheet, View } from 'react-native';

import { CalculationSheet } from '@/components/settle/CalculationSheet';
import { convertCents, formatRate, rateOf } from '@/components/settle/money';
import { transferInput } from '@/components/settle/transfer';
import { AppText, Avatar, Button, Icon, MoneyText, Row, Section } from '@/components/ui';
import { presentActions } from '@/components/ui/ActionSheet';
import { ApiError } from '@/lib/api';
import {
  CURRENCIES,
  formatMoney,
  reminderText,
  type Balance,
  type Cents,
  type Debt,
  type Group,
  type Member,
  type RatesTable,
} from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { useGroup } from '@/lib/store';
import { radius, SCREEN_MARGIN, spacing, useTheme } from '@/theme';

import { DivergingBar } from './Bars';
import { balancePhrase } from './helpers';

export interface BalancesTabProps {
  group: Group;
  balances: Balance[];
  debts: Debt[];
  /** undefined = not chosen yet, '' = just looking. */
  meId: string | undefined;
  onSettle: (debt: Debt) => void;
}

export function BalancesTab({ group, balances, debts, meId, onSettle }: BalancesTabProps) {
  const data = useGroup(group.id, { live: false });
  const [rates, setRates] = useState<RatesTable | null>(null);
  const [displayCurrency, setDisplayCurrency] = useState<string | null>(null);
  const [showCalculation, setShowCalculation] = useState(false);
  const [busy, setBusy] = useState(false);

  const members = useMemo(
    () => new Map<string, Member>(group.members.map((member) => [member.id, member])),
    [group.members],
  );
  const rows = balances.filter((balance) => {
    const member = members.get(balance.memberId);
    if (!member) return false;
    return !member.archived || balance.net !== 0;
  });
  const maxAbs = Math.max(1, ...rows.map((row) => Math.abs(row.net)));

  const nameOf = useCallback(
    (memberId: string, fallback: string) => members.get(memberId)?.name ?? fallback,
    [members],
  );

  const displayRate = displayCurrency ? rateOf(rates, group.currency, displayCurrency) : null;
  const shownCurrency = displayCurrency ?? group.currency;
  const shown = useCallback(
    (cents: Cents) =>
      displayCurrency && displayRate ? convertCents(cents, displayRate, group.currency, displayCurrency) : cents,
    [displayCurrency, displayRate, group.currency],
  );

  // ---------------------------------------------------------------- «Saldar todo»
  const runSettleAll = useCallback(async () => {
    setBusy(true);
    try {
      for (const debt of debts) {
        await data.addTransaction(transferInput(debt.from, debt.to, debt.amount, group.currency));
      }
      haptics.success();
    } catch (error) {
      haptics.error();
      const apiError = error instanceof ApiError ? error : null;
      Alert.alert(
        'No se pudieron apuntar todos los pagos',
        [apiError?.message ?? String(error), ...(apiError?.details ?? [])].join('\n'),
      );
    } finally {
      setBusy(false);
    }
  }, [data, debts, group.currency]);

  const confirmSettleAll = useCallback(() => {
    if (debts.length === 0) return;
    const lines = debts
      .slice(0, 8)
      .map(
        (debt) =>
          `${nameOf(debt.from, 'Alguien')} → ${nameOf(debt.to, 'alguien')}: ${formatMoney(debt.amount, group.currency)}`,
      );
    if (debts.length > 8) lines.push(`y ${debts.length - 8} más`);
    Alert.alert(
      debts.length === 1 ? 'Saldar la deuda' : `Saldar ${debts.length} deudas`,
      `Se apuntarán como «Pago»:\n\n${lines.join('\n')}\n\nEl grupo quedará a cero.`,
      [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Saldar todo', onPress: () => void runSettleAll() },
      ],
    );
  }, [debts, group.currency, nameOf, runSettleAll]);

  // ------------------------------------------------------------------- «Recordar»
  const nudge = useCallback(
    async (debt: Debt) => {
      try {
        await data.nudge({ from: debt.to, to: debt.from, amount: debt.amount });
        haptics.success();
        Alert.alert(
          'Recordatorio enviado',
          `${nameOf(debt.from, 'Esta persona')} recibirá un aviso de que te debe ${formatMoney(debt.amount, group.currency)}.`,
        );
      } catch (error) {
        haptics.error();
        const apiError = error instanceof ApiError ? error : null;
        if (apiError?.status === 429) {
          Alert.alert(
            'Ya le has recordado hace poco',
            `${nameOf(debt.from, 'Esta persona')} recibió un aviso hace menos de 12 horas. Prueba más tarde o envíale un mensaje.`,
          );
          return;
        }
        Alert.alert(
          'No se pudo enviar el recordatorio',
          [apiError?.message ?? String(error), ...(apiError?.details ?? [])].join('\n'),
        );
      }
    },
    [data, group.currency, nameOf],
  );

  const sendMessage = useCallback(
    async (debt: Debt) => {
      try {
        await Share.share({ message: reminderText(group, debt) });
      } catch {
        haptics.error();
        Alert.alert('No se pudo abrir el mensaje', 'Copia el recordatorio y pégalo donde quieras enviarlo.');
      }
    },
    [group],
  );

  const remind = useCallback(
    (debt: Debt) => {
      const debtor = nameOf(debt.from, 'esta persona');
      presentActions({
        title: `Recordar a ${debtor}`,
        message: `Le recuerdas que te debe ${formatMoney(debt.amount, group.currency)}.`,
        actions: [
          { label: 'Enviar recordatorio (notificación)', onPress: () => void nudge(debt) },
          { label: 'Enviar mensaje…', onPress: () => void sendMessage(debt) },
        ],
      });
    },
    [group.currency, nameOf, nudge, sendMessage],
  );

  const debtsToMe = useMemo(
    () => (meId ? debts.filter((debt) => debt.to === meId) : []),
    [debts, meId],
  );

  const remindAll = useCallback(async () => {
    setBusy(true);
    let sent = 0;
    let tooSoon = 0;
    let failed = 0;
    for (const debt of debtsToMe) {
      try {
        await data.nudge({ from: debt.to, to: debt.from, amount: debt.amount });
        sent += 1;
      } catch (error) {
        if (error instanceof ApiError && error.status === 429) tooSoon += 1;
        else failed += 1;
      }
    }
    setBusy(false);
    if (sent > 0) haptics.success();
    else haptics.error();
    const parts = [`Recordatorio enviado a ${sent} ${sent === 1 ? 'persona' : 'personas'}.`];
    if (tooSoon > 0) parts.push(`${tooSoon} ya ${tooSoon === 1 ? 'tenía' : 'tenían'} un aviso reciente.`);
    if (failed > 0) parts.push(`${failed} no se ${failed === 1 ? 'pudo' : 'pudieron'} enviar.`);
    Alert.alert('Recordar a todos', parts.join('\n'));
  }, [data, debtsToMe]);

  const confirmRemindAll = useCallback(() => {
    if (debtsToMe.length === 0) return;
    const names = debtsToMe.map((debt) => nameOf(debt.from, 'alguien'));
    Alert.alert(
      'Recordar a todos',
      `Se enviará una notificación a ${names.join(', ')}. Como máximo un aviso cada 12 horas por persona.`,
      [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Enviar', onPress: () => void remindAll() },
      ],
    );
  }, [debtsToMe, nameOf, remindAll]);

  // ------------------------------------------------------------- «Otra moneda»
  const pickCurrency = useCallback(
    async (code: string | null) => {
      if (!code || code === group.currency) {
        setDisplayCurrency(null);
        return;
      }
      let table = rates;
      if (!table || rateOf(table, group.currency, code) === null) table = await data.getRates(group.currency);
      const rate = rateOf(table, group.currency, code);
      if (!table || rate === null) {
        haptics.error();
        Alert.alert(
          'Sin cambio del día',
          'No se ha podido obtener el tipo de cambio. Comprueba tu conexión y vuelve a intentarlo.',
        );
        return;
      }
      setRates(table);
      setDisplayCurrency(code);
    },
    [data, group.currency, rates],
  );

  const openCurrencyPicker = useCallback(() => {
    presentActions({
      title: 'Ver en otra moneda',
      message: 'Solo cambia cómo se muestran los importes. Las deudas no cambian.',
      actions: [
        { label: `Moneda del grupo (${group.currency})`, onPress: () => setDisplayCurrency(null) },
        ...CURRENCIES.filter((currency) => currency.code !== group.currency).map((currency) => ({
          label: `${currency.code} — ${currency.name}`,
          onPress: () => void pickCurrency(currency.code),
        })),
      ],
    });
  }, [group.currency, pickCurrency]);

  const simplifyNote = group.simplifyDebts
    ? 'Deudas simplificadas: menos pagos en total.'
    : 'Cada uno paga solo lo que debe directamente.';

  return (
    <View>
      <Section separatorInset={64}>
        {rows.map((row) => {
          const member = members.get(row.memberId);
          if (!member) return null;
          const net = shown(row.net);
          return (
            <View
              key={row.memberId}
              accessible
              accessibilityLabel={`${member.name}${meId && member.id === meId ? ' (tú)' : ''}${member.archived ? ', archivado' : ''}, ${balancePhrase(net, shownCurrency)}, pagó ${formatMoney(shown(row.paid), shownCurrency)} y consumió ${formatMoney(shown(row.share), shownCurrency)}`}
              style={[styles.balanceRow, member.archived ? styles.muted : null]}
            >
              <Avatar member={member} />
              <View style={styles.balanceMain}>
                <View style={styles.balanceHead}>
                  <AppText numberOfLines={1} style={{ flexShrink: 1 }}>
                    {member.name}
                    {meId && member.id === meId ? ' (tú)' : ''}
                    {member.archived ? ' · archivado' : ''}
                  </AppText>
                  <MoneyText cents={net} currency={shownCurrency} signed colorBySign variant="callout" />
                </View>
                <DivergingBar fraction={Math.abs(row.net) / maxAbs} positive={row.net > 0} />
                <AppText variant="caption1" color="secondary" numberOfLines={1}>
                  Pagó {formatMoney(shown(row.paid), shownCurrency)} · consumió{' '}
                  {formatMoney(shown(row.share), shownCurrency)}
                </AppText>
              </View>
            </View>
          );
        })}
      </Section>

      {debts.length > 0 && data.canEdit ? (
        <View style={styles.actions}>
          <Button
            title="Saldar todo"
            variant="tinted"
            size="medium"
            onPress={confirmSettleAll}
            loading={busy}
            disabled={busy}
            icon={{ ios: 'checkmark.circle', android: 'check_circle' }}
            style={{ flexGrow: 1, flexBasis: 140 }}
            accessibilityHint="Apunta un pago por cada deuda pendiente"
          />
          {debtsToMe.length > 0 ? (
            <Button
              title="Recordar a todos"
              variant="tinted"
              size="medium"
              onPress={confirmRemindAll}
              disabled={busy}
              icon={{ ios: 'bell.badge', android: 'notifications_active' }}
              style={{ flexGrow: 1, flexBasis: 140 }}
              accessibilityHint="Envía una notificación a quienes te deben"
            />
          ) : null}
        </View>
      ) : null}

      <Section header="Cómo saldar cuentas" separatorInset={16}>
        {debts.length === 0 ? (
          <View style={styles.settled}>
            <AppText variant="title3" align="center">
              🎉
            </AppText>
            <AppText color="secondary" align="center">
              ¡Todo cuadrado! Nadie debe nada.
            </AppText>
          </View>
        ) : (
          debts.map((debt) => (
            <DebtRow
              key={`${debt.from}-${debt.to}-${debt.amount}`}
              debt={debt}
              members={members}
              currency={group.currency}
              shownAmount={shown(debt.amount)}
              shownCurrency={shownCurrency}
              canRemind={!!meId && debt.to === meId && data.canEdit}
              canSettle={data.canEdit}
              onSettle={onSettle}
              onRemind={remind}
            />
          ))
        )}
      </Section>

      <View style={styles.note}>
        <AppText variant="footnote" color="secondary">
          {simplifyNote}{' '}
        </AppText>
        <Pressable
          onPress={() => router.push(`/g/${group.id}/settings`)}
          accessibilityRole="link"
          accessibilityLabel="Abrir los ajustes del grupo para cambiar la simplificación de deudas"
          hitSlop={8}
          style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
        >
          <AppText variant="footnote" color="tint">
            Cambiar en los ajustes del grupo
          </AppText>
        </Pressable>
      </View>

      <Section>
        <Row
          title="Ver en otra moneda"
          value={displayCurrency ?? `Solo ${group.currency}`}
          onPress={openCurrencyPicker}
          accessibilityLabel="Ver los saldos en otra moneda"
          chevron
          accessibilityHint="Solo cambia cómo se muestran los importes"
        />
        <Row
          title="¿Cómo se ha calculado?"
          onPress={() => setShowCalculation(true)}
          chevron
          accessibilityHint="Explica los saldos y los pagos sugeridos"
        />
      </Section>
      <AppText variant="footnote" color="secondary" style={styles.ratesNote}>
        {displayCurrency !== null && displayRate !== null
          ? `Cambio del día: 1 ${group.currency} = ${formatRate(displayRate)} ${displayCurrency}`
          : 'Los importes se muestran en la moneda del grupo.'}
      </AppText>

      <CalculationSheet
        visible={showCalculation}
        onClose={() => setShowCalculation(false)}
        group={group}
        balances={balances}
        debts={debts.length}
        meId={meId}
      />
    </View>
  );
}

function DebtRow({
  debt,
  members,
  currency,
  shownAmount,
  shownCurrency,
  canRemind,
  canSettle,
  onSettle,
  onRemind,
}: {
  debt: Debt;
  members: Map<string, Member>;
  currency: string;
  shownAmount: Cents;
  shownCurrency: string;
  canRemind: boolean;
  canSettle: boolean;
  onSettle: (debt: Debt) => void;
  onRemind: (debt: Debt) => void;
}) {
  const { colors } = useTheme();
  const fromName = members.get(debt.from)?.name ?? 'Alguien';
  const toName = members.get(debt.to)?.name ?? 'alguien';
  const converted = shownCurrency !== currency;

  return (
    <View style={styles.debtRow}>
      <View
        accessible
        accessibilityLabel={`${fromName} paga a ${toName}, ${formatMoney(shownAmount, shownCurrency)}`}
        style={styles.debtText}
      >
        <AppText numberOfLines={2}>
          {fromName} paga a {toName}
        </AppText>
        <AppText variant="subheadline" tabular color="secondary">
          {converted ? `≈ ${formatMoney(shownAmount, shownCurrency)}` : formatMoney(debt.amount, currency)}
        </AppText>
      </View>
      <View style={styles.debtActions}>
        {canRemind ? (
          <Pressable
            onPress={() => onRemind(debt)}
            accessibilityRole="button"
            accessibilityLabel={`Recordar a ${fromName} que te pague ${formatMoney(debt.amount, currency)}`}
            hitSlop={8}
            style={({ pressed }) => [styles.remindButton, { borderColor: colors.separator, opacity: pressed ? 0.5 : 1 }]}
          >
            <Icon ios="bell" android="notifications" size={16} />
            <AppText variant="subheadline" color="tint">
              Recordar
            </AppText>
          </Pressable>
        ) : null}
        {canSettle ? (
          <Button
            title="Saldar"
            variant="tinted"
            size="small"
            onPress={() => onSettle(debt)}
            accessibilityHint={`Apunta el pago de ${fromName} a ${toName}`}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  balanceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: 11,
    minHeight: 60,
    borderRadius: radius.md,
  },
  muted: { opacity: 0.5 },
  balanceMain: { flex: 1, gap: 6 },
  balanceHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  settled: { alignItems: 'center', gap: spacing.xs, paddingHorizontal: spacing.lg, paddingVertical: spacing.lg },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginHorizontal: SCREEN_MARGIN,
    marginTop: spacing.lg,
  },
  debtRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: 11,
    minHeight: 56,
  },
  debtText: { flexGrow: 1, flexBasis: 150, gap: 2 },
  debtActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginLeft: 'auto' },
  remindButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 34,
    paddingHorizontal: 12,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  note: { marginHorizontal: SCREEN_MARGIN + spacing.lg, marginTop: 6, flexDirection: 'row', flexWrap: 'wrap' },
  ratesNote: { marginHorizontal: SCREEN_MARGIN + spacing.lg, marginTop: 6 },
});
