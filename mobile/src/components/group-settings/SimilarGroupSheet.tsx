// "Empezar un grupo similar": opens a brand-new group with the same people (keeping their
// "cuenta como" and payment details), the current debts as «Saldo importado» transfers and
// the recurring movements. Optionally archives the old group on the way out.

import { useState } from 'react';
import { Alert } from 'react-native';

import { Sheet } from './Sheet';
import { SwitchRow } from './SwitchRow';
import { describe, transferInput } from './helpers';
import { AppText, Button } from '@/components/ui';
import { haptics } from '@/lib/haptics';
import {
  type Debt,
  type Group,
  type Transaction,
  type TransactionInput,
  type UpdateGroupBody,
  type UpdateMemberBody,
} from '@/lib/domain';
import { useStore } from '@/lib/store';
import { spacing } from '@/theme';

export interface SimilarGroupSheetProps {
  visible: boolean;
  gid: string;
  group: Group;
  /** Current suggested payments, copied as imported balances. */
  debts: Debt[];
  /** Recurring templates to copy (transactions with `recurrence`). */
  templates: Transaction[];
  onClose: () => void;
  onDone: (newGid: string) => void;
}

/** A template for the new group: same fields, member ids translated, no old receipts. */
function copyTemplate(tx: Transaction, map: Map<string, string>): TransactionInput {
  const translate = (id: string) => map.get(id) ?? '';
  return {
    kind: tx.kind,
    title: tx.title,
    category: tx.category,
    amount: tx.amount,
    currency: tx.currency,
    rate: tx.rate,
    date: tx.date,
    payers: tx.payers.map((payer) => ({ memberId: translate(payer.memberId), amount: payer.amount })),
    split: {
      mode: tx.split.mode,
      parts: tx.split.parts.map((part) => ({ memberId: translate(part.memberId), value: part.value })),
    },
    note: tx.note,
    receipts: [],
    recurrence: tx.recurrence,
    itemization: tx.itemization
      ? {
          items: tx.itemization.items.map((item) => ({
            title: item.title,
            amount: item.amount,
            memberIds: item.memberIds.map(translate),
          })),
          tax: tx.itemization.tax,
          tip: tx.itemization.tip,
        }
      : null,
  };
}

export function SimilarGroupSheet({ visible, gid, group, debts, templates, onClose, onDone }: SimilarGroupSheetProps) {
  const { api, createGroup } = useStore();
  const [archiveOld, setArchiveOld] = useState(false);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true);
    try {
      const active = group.members.filter((member) => !member.archived);
      const copied = active.length > 0 ? active : group.members;
      const snapshot = await createGroup({
        name: group.name,
        emoji: group.emoji,
        currency: group.currency,
        members: copied.map((member) => member.name),
      });
      const newGid = snapshot.group.id;
      const created = snapshot.group.members;

      // Same order as `copied`, so index by index the people are the same person.
      const map = new Map<string, string>();
      copied.forEach((member, index) => {
        const target = created[index];
        if (target) map.set(member.id, target.id);
      });

      for (const [index, member] of copied.entries()) {
        const target = created[index];
        if (!target) continue;
        const patch: UpdateMemberBody = {};
        if (member.weight !== 1) patch.weight = member.weight;
        if (member.paymentInfo) patch.paymentInfo = member.paymentInfo;
        if (member.archived) patch.archived = true;
        if (Object.keys(patch).length > 0) await api.updateMember(newGid, target.id, patch);
      }

      const patch: UpdateGroupBody = {
        simplifyDebts: group.simplifyDebts,
        reminders: group.reminders,
      };
      if (group.customCategories.length > 0) patch.customCategories = group.customCategories;
      if (Object.keys(group.fixedRates).length > 0) patch.fixedRates = group.fixedRates;
      // `color` is not in the shared UpdateGroupBody yet (owner level follow-up).
      if (group.color) (patch as UpdateGroupBody & { color: string }).color = group.color;
      await api.updateGroup(newGid, patch);

      for (const debt of debts) {
        const from = map.get(debt.from);
        const to = map.get(debt.to);
        if (!from || !to) continue;
        await api.createTransaction(newGid, transferInput({ from, to, amount: debt.amount, currency: group.currency }));
      }

      for (const template of templates) {
        await api.createTransaction(newGid, copyTemplate(template, map));
      }

      if (archiveOld && !group.archived) await api.updateGroup(gid, { archived: true });

      haptics.success();
      onDone(newGid);
    } catch (e) {
      haptics.error();
      Alert.alert('No se pudo crear el grupo', describe(e, 'Vuelve a intentarlo.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      visible={visible}
      title="Empezar un grupo similar"
      message="Crea un grupo nuevo con las mismas personas, sus deudas actuales como «Saldo importado» y los movimientos periódicos."
      onClose={busy ? () => undefined : onClose}
      footer={
        <>
          <Button title="Cancelar" variant="tinted" onPress={onClose} disabled={busy} style={{ flex: 1 }} />
          <Button title="Crear grupo" onPress={() => void create()} loading={busy} style={{ flex: 1 }} />
        </>
      }
    >
      <SwitchRow
        title="Archivar este grupo"
        subtitle="El grupo actual deja de aceptar cambios; puedes restaurarlo cuando quieras."
        value={archiveOld}
        onValueChange={setArchiveOld}
        disabled={busy || group.archived}
      />
      <AppText variant="footnote" color="secondary" style={{ paddingHorizontal: spacing.lg }}>
        {debts.length === 0
          ? 'No hay deudas pendientes: el grupo nuevo empieza en paz.'
          : `Se copiarán ${debts.length === 1 ? '1 pago' : `${debts.length} pagos`} por valor de las deudas actuales.`}
        {templates.length > 0
          ? ` También ${templates.length === 1 ? '1 movimiento periódico' : `${templates.length} movimientos periódicos`}.`
          : ''}
      </AppText>
    </Sheet>
  );
}
