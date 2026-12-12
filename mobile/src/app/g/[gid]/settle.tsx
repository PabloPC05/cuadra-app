// "Saldar deuda" form sheet: one member pays another. The amount is editable and is
// stored as a transfer, which cancels the debt in the balances. It also shows how to pay
// the creditor outside the app (IBAN with a SEPA QR, Bizum, PayPal, Revolut, Lightning).

import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, StyleSheet, TextInput, View } from 'react-native';

import { plainAmountText } from '@/components/group/helpers';
import { PaymentDetails } from '@/components/settle/PaymentDetails';
import { transferInput } from '@/components/settle/transfer';
import { AppText, Avatar, Button, HeaderButton, Icon, Row, ScrollScreen, Section } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { dayLabel } from '@/lib/dates';
import {
  currencyInfo,
  parseMoney,
  todayISO,
  validateTransaction,
  type Member,
} from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { useGroup } from '@/lib/store';
import { radius, SCREEN_MARGIN, spacing, typography, useTheme } from '@/theme';

function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

export default function SettleScreen() {
  const params = useLocalSearchParams<{
    gid: string | string[];
    from: string | string[];
    to: string | string[];
    amount: string | string[];
  }>();
  const gid = first(params.gid);
  const fromId = first(params.from);
  const toId = first(params.to);
  const amountParam = first(params.amount);

  const { colors } = useTheme();
  const groupState = useGroup(gid, { live: false });
  const group = groupState.group;

  // null until the user edits: until then the text follows the amount given by the screen.
  const [text, setText] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const currency = group?.currency ?? 'EUR';
  const initialCents = Number.parseInt(amountParam, 10);
  const value = text ?? (Number.isFinite(initialCents) && initialCents > 0 ? plainAmountText(initialCents, currency) : '');
  const typedCents = useMemo(() => parseMoney(value, currency) ?? 0, [currency, value]);

  const fromMember = group?.members.find((member) => member.id === fromId) ?? null;
  const toMember = group?.members.find((member) => member.id === toId) ?? null;
  const placeholderMember: Pick<Member, 'name' | 'color' | 'archived'> = {
    name: 'Alguien',
    color: colors.tertiaryLabel,
    archived: false,
  };
  const fromName = fromMember?.name ?? 'Alguien';
  const toName = toMember?.name ?? 'alguien';

  /** Closing a sheet: go back when possible, otherwise land on the group. */
  const close = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace(`/g/${gid}`);
  }, [gid]);

  const onSave = useCallback(async () => {
    if (!group) return;
    const cents = parseMoney(value, group.currency);
    if (cents === null || cents <= 0) {
      haptics.error();
      Alert.alert('Importe no válido', 'Escribe un importe mayor que 0, por ejemplo 12,50.');
      return;
    }

    const input = transferInput(fromId, toId, cents, group.currency);

    const errors = validateTransaction(input, group);
    if (errors.length > 0) {
      haptics.error();
      Alert.alert('Revisa el pago', errors.join('\n'));
      return;
    }

    setSaving(true);
    try {
      await groupState.addTransaction(input);
      haptics.success();
      close();
    } catch (error) {
      haptics.error();
      const apiError = error instanceof ApiError ? error : null;
      const message = [apiError?.message ?? String(error), ...(apiError?.details ?? [])].join('\n');
      Alert.alert('No se pudo registrar el pago', message);
    } finally {
      setSaving(false);
    }
  }, [close, fromId, group, groupState, toId, value]);

  return (
    <>
      <Stack.Screen
        options={{
          headerLeft: () => <HeaderButton title="Cancelar" onPress={close} />,
          headerRight: group ? () => <HeaderButton title="Guardar" bold onPress={() => void onSave()} disabled={saving} /> : undefined,
        }}
      />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1, backgroundColor: colors.background }}
      >
        <ScrollScreen>
          <View
            accessible
            accessibilityLabel={`${fromName} paga a ${toName}`}
            style={[styles.pair, { backgroundColor: colors.card }]}
          >
            <View style={styles.person}>
              <Avatar member={fromMember ?? placeholderMember} size={52} />
              <AppText align="center" numberOfLines={1}>
                {fromName}
              </AppText>
              <AppText variant="caption1" color="secondary">
                Paga
              </AppText>
            </View>
            <Icon ios="arrow.right" android="arrow_forward" size={22} color={colors.secondaryLabel} />
            <View style={styles.person}>
              <Avatar member={toMember ?? placeholderMember} size={52} />
              <AppText align="center" numberOfLines={1}>
                {toName}
              </AppText>
              <AppText variant="caption1" color="secondary">
                Recibe
              </AppText>
            </View>
          </View>

          <View style={[styles.amountCard, { backgroundColor: colors.card }]}>
            <AppText variant="footnote" color="secondary" align="center" accessibilityRole="header">
              Importe
            </AppText>
            <View style={styles.amountRow}>
              <TextInput
                value={value}
                onChangeText={setText}
                keyboardType="decimal-pad"
                inputMode="decimal"
                autoFocus
                selectTextOnFocus
                placeholder="0,00"
                placeholderTextColor={colors.tertiaryLabel}
                selectionColor={colors.tint}
                accessibilityLabel="Importe del pago"
                accessibilityHint="Céntimos con coma, por ejemplo 12,50"
                style={[typography.largeTitle, { color: colors.label, textAlign: 'center', paddingVertical: spacing.sm }]}
              />
              <AppText variant="title2" color="secondary">
                {currencyInfo(currency).symbol}
              </AppText>
            </View>
          </View>

          <PaymentDetails
            creditor={toMember}
            amountCents={typedCents}
            currency={currency}
            remittance={group ? `Pago de ${fromName} en ${group.name}` : 'Pago'}
            onOpenPaymentSettings={() => router.push(`/g/${gid}/members/${toId}`)}
          />

          <Section>
            <Row title="Fecha" subtitle="Se apunta como pagado hoy" value={dayLabel(todayISO())} />
          </Section>

          <View style={styles.actions}>
            <Button
              title="Marcar como pagado"
              icon={{ ios: 'checkmark.circle', android: 'check_circle' }}
              onPress={() => void onSave()}
              loading={saving}
              disabled={!group}
              accessibilityHint={`Registra el pago de ${fromName} a ${toName}`}
            />
          </View>

          <AppText variant="footnote" color="secondary" align="center" style={styles.hint}>
            Se apunta un movimiento «Pago» y la deuda de {fromName} con {toName} se reduce en esa cantidad.
          </AppText>
        </ScrollScreen>
      </KeyboardAvoidingView>
    </>
  );
}

const styles = StyleSheet.create({
  pair: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xl,
    marginHorizontal: SCREEN_MARGIN,
    marginTop: spacing.md,
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.lg,
  },
  person: { alignItems: 'center', gap: spacing.xs, maxWidth: 110 },
  amountCard: {
    marginHorizontal: SCREEN_MARGIN,
    marginTop: spacing.md,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.lg,
  },
  amountRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.xs },
  actions: { marginHorizontal: SCREEN_MARGIN, marginTop: spacing.xl },
  hint: { marginHorizontal: SCREEN_MARGIN + spacing.lg, marginTop: spacing.md },
});
