// «¿Cómo se ha calculado?»: the paid / consumed / net table behind the balances, plus a
// plain-language explanation of how the suggested payments are worked out.

import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText, Avatar, Button, Icon, MoneyText } from '@/components/ui';
import { balancePhrase } from '@/components/group/helpers';
import { formatMoney, type Balance, type Cents, type Group, type Member } from '@/lib/domain';
import { MIN_TOUCH, radius, SCREEN_MARGIN, spacing, useTheme } from '@/theme';

export interface CalculationSheetProps {
  visible: boolean;
  onClose: () => void;
  group: Group;
  balances: Balance[];
  /** Suggested payments shown in «Cómo saldar cuentas». */
  debts: number;
  /** undefined = not chosen yet, '' = just looking. */
  meId: string | undefined;
}

export function CalculationSheet({ visible, onClose, group, balances, debts, meId }: CalculationSheetProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const members = new Map<string, Member>(group.members.map((member) => [member.id, member]));
  const rows = balances.filter((balance) => {
    const member = members.get(balance.memberId);
    return !!member && (!member.archived || balance.net !== 0);
  });
  const totalPaid = rows.reduce((sum: Cents, row) => sum + row.paid, 0);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityRole="button" accessibilityLabel="Cerrar" />
      <View
        accessibilityViewIsModal
        style={[
          styles.sheet,
          { backgroundColor: colors.background, paddingBottom: Math.max(insets.bottom, spacing.md) },
        ]}
      >
        <View style={[styles.grabber, { backgroundColor: colors.separator }]} />
        <View style={styles.header}>
          <AppText variant="title3" accessibilityRole="header">
            ¿Cómo se ha calculado?
          </AppText>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Cerrar"
            hitSlop={10}
            style={styles.close}
          >
            <Icon ios="xmark" android="close" size={20} color={colors.secondaryLabel} />
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
          <View style={[styles.card, { backgroundColor: colors.card }]}>
            <View style={styles.columns}>
              <AppText variant="caption1" color="secondary" style={{ flex: 1 }} accessibilityRole="header">
                Persona
              </AppText>
              <AppText variant="caption1" color="secondary" align="right" accessibilityRole="header">
                Pagado / consumido
              </AppText>
              <AppText variant="caption1" color="secondary" align="right" accessibilityRole="header">
                Saldo
              </AppText>
            </View>
            {rows.map((row) => {
              const member = members.get(row.memberId);
              if (!member) return null;
              const isMe = !!meId && member.id === meId;
              return (
                <View
                  key={row.memberId}
                  accessible
                  accessibilityLabel={`${member.name}${isMe ? ', tú' : ''}: pagó ${formatMoney(row.paid, group.currency)}, consumió ${formatMoney(row.share, group.currency)}, ${balancePhrase(row.net, group.currency)}`}
                  style={[styles.row, { borderTopColor: colors.separator }]}
                >
                  <Avatar member={member} size={30} />
                  <View style={styles.names}>
                    <AppText numberOfLines={1}>
                      {member.name}
                      {isMe ? ' (tú)' : ''}
                    </AppText>
                    <AppText variant="caption1" color="secondary" tabular numberOfLines={1}>
                      Pagó {formatMoney(row.paid, group.currency)} · Consumió {formatMoney(row.share, group.currency)}
                    </AppText>
                  </View>
                  <MoneyText
                    cents={row.net}
                    currency={group.currency}
                    signed
                    colorBySign
                    variant="subheadline"
                    style={styles.netColumn}
                    align="right"
                    numberOfLines={1}
                  />
                </View>
              );
            })}
            <View style={[styles.row, styles.totalRow, { borderTopColor: colors.separator }]}>
              <View style={styles.names}>
                <AppText variant="subheadline" color="secondary">
                  Total pagado en el grupo
                </AppText>
              </View>
              <AppText variant="subheadline" tabular color="secondary" numberOfLines={1}>
                {formatMoney(totalPaid, group.currency)}
              </AppText>
            </View>
          </View>

          <AppText variant="footnote" color="secondary" style={styles.paragraph}>
            El saldo de cada persona es lo que ha pagado menos lo que le corresponde de cada gasto, más los
            pagos que ha hecho o recibido. Los ingresos cuentan al revés que los gastos y los movimientos
            programados no cuentan hasta su fecha. Si sumas todos los saldos, el resultado es siempre cero.
          </AppText>

          <AppText variant="footnote" color="secondary" style={styles.paragraph}>
            {group.simplifyDebts
              ? `Con la simplificación activada se busca el menor número de pagos posible: por eso puede que pagues a alguien a quien no le debías directamente, y con ${debts === 1 ? 'un solo pago' : `${debts} pagos`} todo el grupo queda a cero.`
              : `Con la simplificación desactivada cada persona paga solo lo que debe directamente, aunque hagan falta más pagos${debts > 0 ? ` (${debts})` : ''}.`}
          </AppText>
        </ScrollView>

        <View style={styles.footer}>
          <Button title="Entendido" onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    maxHeight: '88%',
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    maxWidth: 640,
    alignSelf: 'center',
    width: '100%',
  },
  grabber: { width: 36, height: 5, borderRadius: 3, alignSelf: 'center', marginTop: spacing.sm },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: SCREEN_MARGIN,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
    gap: spacing.md,
  },
  close: { width: MIN_TOUCH, height: MIN_TOUCH, alignItems: 'flex-end', justifyContent: 'center' },
  body: { paddingHorizontal: SCREEN_MARGIN, gap: spacing.md, paddingBottom: spacing.lg },
  card: { borderRadius: radius.md, overflow: 'hidden' },
  columns: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    minHeight: MIN_TOUCH,
  },
  names: { flex: 1, gap: 1 },
  netColumn: { minWidth: 76 },
  totalRow: { justifyContent: 'space-between' },
  paragraph: { paddingHorizontal: spacing.xs },
  footer: { paddingHorizontal: SCREEN_MARGIN, paddingTop: spacing.sm },
});
