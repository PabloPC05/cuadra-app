// "Por artículos" of the editor: one block per receipt line (concepto, importe and the
// people who shared it) plus the tax and the tip. The editor turns it into the exact split
// with splitFromItems(), so the amount and the shares always add up.

import { Pressable, StyleSheet, View } from 'react-native';

import { expressionHint, plainText } from './utils';
import { AppText, Button, Chip, Icon, Row, TextField } from '@/components/ui';
import type { CurrencyCode, Member } from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { MIN_TOUCH, spacing, tabularNums, useTheme } from '@/theme';

/** One line of the breakdown while it is being edited (amounts are text: "12,50", "2*4"). */
export interface ItemDraft {
  id: string;
  title: string;
  amountText: string;
  memberIds: string[];
}

let itemSeed = 0;

/** A new empty line, shared by the editor and the "Añadir artículo" row. */
export function createItemDraft(memberIds: string[] = [], title = '', amountText = ''): ItemDraft {
  itemSeed += 1;
  return { id: `item-${itemSeed}`, title, amountText, memberIds };
}

/**
 * Who usually shares a line, learnt from the group's past itemised expenses
 * ("Pollo → Marta, Irene, Dani y Ana · 80%").
 */
export interface ItemSuggestion {
  /** Sentence shown under the line. */
  label: string;
  memberIds: string[];
}

export interface ItemizationSectionProps {
  items: ItemDraft[];
  taxText: string;
  tipText: string;
  currency: CurrencyCode;
  /** Members offered for each line (archived ones already in the line included). */
  members: Member[];
  /** People a new line starts shared with. */
  newItemMembers?: string[];
  disabled?: boolean;
  onChangeItems: (items: ItemDraft[]) => void;
  onChangeTax: (text: string) => void;
  onChangeTip: (text: string) => void;
  /** "24,50 €" when the breakdown is complete, for the total row. */
  totalText?: string | null;
  /** Per line (by item id): who usually shares it, from the purchase memory. */
  participation?: Record<string, ItemSuggestion>;
  /** One tap on "Aplicar": that line is shared by those members. */
  onApplyParticipation?: (itemId: string, memberIds: string[]) => void;
}

export function ItemizationSection({
  items,
  taxText,
  tipText,
  currency,
  members,
  newItemMembers = [],
  disabled,
  onChangeItems,
  onChangeTax,
  onChangeTip,
  totalText,
  participation,
  onApplyParticipation,
}: ItemizationSectionProps) {
  const { colors } = useTheme();
  const taxHint = expressionHint(taxText, currency);
  const tipHint = expressionHint(tipText, currency);

  function patchItem(id: string, patch: Partial<ItemDraft>): void {
    onChangeItems(items.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }

  function toggleMember(item: ItemDraft, memberId: string): void {
    haptics.selection();
    patchItem(item.id, {
      memberIds: item.memberIds.includes(memberId)
        ? item.memberIds.filter((value) => value !== memberId)
        : [...item.memberIds, memberId],
    });
  }

  function removeItem(id: string): void {
    haptics.selection();
    onChangeItems(items.filter((item) => item.id !== id));
  }

  return (
    <View>
      {items.map((item, index) => {
        const hint = expressionHint(item.amountText, currency);
        const suggestion = participation ? participation[item.id] : undefined;
        return (
          <View key={item.id} style={[styles.item, { borderTopColor: colors.separator }]}>
            <View style={styles.itemHeader}>
              <AppText variant="footnote" color="secondary" style={styles.flex1}>
                {`Artículo ${index + 1}`}
              </AppText>
              {disabled ? null : (
                <Pressable
                  onPress={() => removeItem(item.id)}
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityLabel={`Quitar el artículo ${index + 1}`}
                  style={({ pressed }) => [styles.deleteButton, pressed ? { opacity: 0.5 } : null]}
                >
                  <Icon ios="trash" android="delete" size={17} color={colors.negative} />
                </Pressable>
              )}
            </View>
            <TextField
              value={item.title}
              onChangeText={(text) => patchItem(item.id, { title: text })}
              placeholder="Producto"
              maxLength={60}
              editable={!disabled}
              returnKeyType="next"
              accessibilityLabel={`Concepto del artículo ${index + 1}`}
            />
            <View style={[styles.separator, { backgroundColor: colors.separator }]} />
            <TextField
              label="Importe"
              value={item.amountText}
              onChangeText={(text) => patchItem(item.id, { amountText: text })}
              onBlur={() => patchItem(item.id, { amountText: plainText(item.amountText, currency) })}
              placeholder="0,00"
              keyboardType="decimal-pad"
              inputMode="decimal"
              editable={!disabled}
              style={[tabularNums, styles.right]}
              accessibilityLabel={`Importe del artículo ${index + 1}`}
              accessibilityHint="Escribe el importe o una operación, por ejemplo 2*4"
            />
            {hint ? (
              <AppText variant="caption2" color="secondary" tabular style={styles.hint}>
                {hint}
              </AppText>
            ) : null}
            <View style={styles.chips}>
              {members.map((member) => (
                <Chip
                  key={member.id}
                  label={member.name}
                  selected={item.memberIds.includes(member.id)}
                  onPress={disabled ? undefined : () => toggleMember(item, member.id)}
                  accessibilityLabel={`${member.name} en el artículo ${index + 1}`}
                />
              ))}
            </View>
            {suggestion && !disabled ? (
              <View style={styles.memory}>
                <Icon ios="sparkles" android="auto_awesome" size={13} color={colors.tint} />
                <AppText variant="caption1" color="secondary" style={styles.flex1} numberOfLines={2}>
                  {suggestion.label}
                </AppText>
                <Button
                  title="Aplicar"
                  size="small"
                  variant="plain"
                  onPress={() => onApplyParticipation?.(item.id, suggestion.memberIds)}
                  accessibilityHint={`Reparte el artículo ${index + 1} entre las personas de siempre`}
                />
              </View>
            ) : null}
          </View>
        );
      })}

      <Row
        title="Añadir artículo"
        leading={<Icon ios="plus" android="add" size={18} color={colors.tint} />}
        action
        onPress={() => {
          haptics.selection();
          onChangeItems([...items, createItemDraft(newItemMembers)]);
        }}
        disabled={disabled}
        accessibilityLabel="Añadir artículo"
        accessibilityHint="Añade otra línea del ticket"
      />

      <View style={[styles.separator, { backgroundColor: colors.separator }]} />
      <TextField
        label="Impuestos"
        value={taxText}
        onChangeText={onChangeTax}
        onBlur={() => onChangeTax(plainText(taxText, currency))}
        placeholder="0,00"
        keyboardType="decimal-pad"
        inputMode="decimal"
        editable={!disabled}
        style={[tabularNums, styles.right]}
        accessibilityLabel="Impuestos"
        accessibilityHint="Se reparten en proporción a lo que consumió cada persona"
      />
      {taxHint ? (
        <AppText variant="caption2" color="secondary" tabular style={styles.hint}>
          {taxHint}
        </AppText>
      ) : null}

      <View style={[styles.separator, { backgroundColor: colors.separator }]} />
      <TextField
        label="Propina"
        value={tipText}
        onChangeText={onChangeTip}
        onBlur={() => onChangeTip(plainText(tipText, currency))}
        placeholder="0,00"
        keyboardType="decimal-pad"
        inputMode="decimal"
        editable={!disabled}
        style={[tabularNums, styles.right]}
        accessibilityLabel="Propina"
        accessibilityHint="Se reparten en proporción a lo que consumió cada persona"
      />
      {tipHint ? (
        <AppText variant="caption2" color="secondary" tabular style={styles.hint}>
          {tipHint}
        </AppText>
      ) : null}

      {totalText ? (
        <>
          <View style={[styles.separator, { backgroundColor: colors.separator }]} />
          <View style={styles.totalRow}>
            <AppText color="secondary">Total del ticket</AppText>
            <AppText tabular weight="600">
              {totalText}
            </AppText>
          </View>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex1: { flex: 1 },
  item: { borderTopWidth: StyleSheet.hairlineWidth, paddingBottom: spacing.sm },
  itemHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: MIN_TOUCH,
    paddingLeft: spacing.lg,
    paddingRight: spacing.sm,
  },
  deleteButton: { width: MIN_TOUCH, height: MIN_TOUCH, alignItems: 'center', justifyContent: 'center' },
  separator: { height: StyleSheet.hairlineWidth, marginLeft: spacing.lg },
  right: { textAlign: 'right' },
  hint: { paddingHorizontal: spacing.lg, paddingTop: 4, textAlign: 'right' },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: 4,
  },
  memory: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingLeft: spacing.lg,
    paddingRight: spacing.sm,
    paddingTop: 2,
  },
  totalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing.lg,
  },
});
