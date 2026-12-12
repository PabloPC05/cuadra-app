// "Autocategorizar…": applies guessCategory to the movements of the group, in bulk. The
// scope limits which movements are looked at and the sheet shows, before touching
// anything, how many would get a new category. Updates run one by one with a progress bar.

import { useMemo, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';

import { BulkProgress } from './BulkProgress';
import { Sheet } from './Sheet';
import { describe, inputFrom } from './helpers';
import { AppText, Button, Chip } from '@/components/ui';
import { haptics } from '@/lib/haptics';
import { guessCategory, type Group, type ISODate, type Transaction, type TransactionInput } from '@/lib/domain';
import { spacing } from '@/theme';

export type AutoScope = 'all' | 'other' | 'new';

const SCOPES: { key: AutoScope; label: string; hint: string }[] = [
  { key: 'all', label: 'Todos', hint: 'todos los gastos e ingresos del grupo' },
  { key: 'other', label: 'Sin categoría', hint: 'solo los que están en «Otros»' },
  { key: 'new', label: 'Nuevos', hint: 'solo los de los últimos 30 días' },
];

const RECENT_DAYS = 30;

function recentFrom(today: ISODate): ISODate {
  const date = new Date(`${today}T00:00:00`);
  date.setDate(date.getDate() - RECENT_DAYS);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export interface AutoCategorySheetProps {
  visible: boolean;
  group: Group;
  transactions: Transaction[];
  /** Today, "YYYY-MM-DD" (passed in so the sheet and the screen agree). */
  today: ISODate;
  onApply: (tid: string, input: TransactionInput) => Promise<unknown>;
  onClose: () => void;
  /** Called after a full run so the screen can refresh. */
  onFinished?: () => void;
}

export function AutoCategorySheet({
  visible,
  group,
  transactions,
  today,
  onApply,
  onClose,
  onFinished,
}: AutoCategorySheetProps) {
  const [scope, setScope] = useState<AutoScope>('other');
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(0);
  const [total, setTotal] = useState(0);

  // guessCategory looks at the history in chronological order (the last match wins).
  const matches = useMemo(() => {
    const history = [...transactions].sort((a, b) => a.date.localeCompare(b.date));
    const recent = recentFrom(today);
    return transactions
      .filter((tx) => tx.kind !== 'transfer')
      .filter((tx) => (scope === 'other' ? tx.category === 'other' : scope === 'new' ? tx.date >= recent : true))
      .map((tx) => ({ tx, guess: guessCategory(tx.title, history) }))
      .filter((entry): entry is { tx: Transaction; guess: string } => !!entry.guess && entry.guess !== entry.tx.category);
  }, [scope, today, transactions]);

  const apply = async () => {
    if (matches.length === 0) return;
    setRunning(true);
    setDone(0);
    setTotal(matches.length);
    try {
      for (const [index, match] of matches.entries()) {
        await onApply(match.tx.id, { ...inputFrom(match.tx), category: match.guess });
        setDone(index + 1);
      }
      haptics.success();
      onFinished?.();
      onClose();
    } catch (e) {
      haptics.error();
      Alert.alert('No se pudo terminar', describe(e, 'Se han cambiado las categorías de los movimientos anteriores.'));
    } finally {
      setRunning(false);
    }
  };

  const current = SCOPES.find((entry) => entry.key === scope) ?? SCOPES[0];

  return (
    <Sheet
      visible={visible}
      title="Autocategorizar"
      message="Cuadra adivina la categoría por el concepto y por cómo has categorizado antes movimientos parecidos."
      onClose={running ? () => undefined : onClose}
      footer={
        <>
          <Button title="Cancelar" variant="tinted" onPress={onClose} disabled={running} style={{ flex: 1 }} />
          <Button
            title={matches.length > 0 ? `Aplicar a ${matches.length}` : 'Aplicar'}
            onPress={() => void apply()}
            disabled={matches.length === 0}
            loading={running}
            style={{ flex: 1 }}
          />
        </>
      }
    >
      <View style={styles.chips}>
        {SCOPES.map((entry) => (
          <Chip
            key={entry.key}
            label={entry.label}
            selected={scope === entry.key}
            onPress={() => {
              haptics.selection();
              setScope(entry.key);
            }}
          />
        ))}
      </View>
      <AppText variant="footnote" color="secondary">
        {matches.length === 0
          ? `No hay nada que categorizar en ${current.hint}.`
          : `${matches.length === 1 ? '1 movimiento' : `${matches.length} movimientos`} de ${current.hint} cambiarán de categoría.`}
      </AppText>
      {running ? <BulkProgress done={done} total={total} label="Categorizando" /> : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
});
