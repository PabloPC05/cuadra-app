// Filtering of the movements list: the model, the matching rules, the removable chips that
// show the active filters and the sheet where they are chosen (type, person, category and a
// date range).

import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText, Avatar, Button, Chip, Row, Section, TextField } from '@/components/ui';
import { dateFromIso, dayLabel, isoFromDate } from '@/lib/dates';
import {
  isISODate,
  todayISO,
  type Category,
  type Member,
  type Transaction,
  type TransactionKind,
} from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { radius, SCREEN_MARGIN, spacing, useTheme } from '@/theme';

export type KindFilter = 'all' | TransactionKind;

export interface TransactionFilters {
  kind: KindFilter;
  memberId: string | null;
  category: string | null;
  /** Inclusive ISO dates, or null when unbounded. */
  from: string | null;
  to: string | null;
}

export type FilterKey = keyof TransactionFilters;

export const NO_FILTERS: TransactionFilters = {
  kind: 'all',
  memberId: null,
  category: null,
  from: null,
  to: null,
};

const KIND_LABELS: Record<KindFilter, string> = {
  all: 'Todos',
  expense: 'Gasto',
  income: 'Ingreso',
  transfer: 'Pago',
};

export function filtersActive(filters: TransactionFilters): boolean {
  return (
    filters.kind !== 'all' ||
    filters.memberId !== null ||
    filters.category !== null ||
    filters.from !== null ||
    filters.to !== null
  );
}

/** Removes one filter (the chips' × button). */
export function clearFilter(filters: TransactionFilters, key: FilterKey): TransactionFilters {
  if (key === 'kind') return { ...filters, kind: 'all' };
  return { ...filters, [key]: null };
}

export function applyFilters(transactions: Transaction[], filters: TransactionFilters): Transaction[] {
  if (!filtersActive(filters)) return transactions;
  return transactions.filter((tx) => {
    if (filters.kind !== 'all' && tx.kind !== filters.kind) return false;
    if (filters.category !== null && tx.category !== filters.category) return false;
    if (filters.from !== null && tx.date < filters.from) return false;
    if (filters.to !== null && tx.date > filters.to) return false;
    if (filters.memberId !== null) {
      const involved =
        tx.payers.some((payer) => payer.memberId === filters.memberId) ||
        tx.split.parts.some((part) => part.memberId === filters.memberId);
      if (!involved) return false;
    }
    return true;
  });
}

export interface FilterChip {
  key: FilterKey;
  label: string;
}

/** Active filters as chip labels, in a stable order. */
export function filterChips(
  filters: TransactionFilters,
  members: Member[],
  categories: Category[],
): FilterChip[] {
  const chips: FilterChip[] = [];
  if (filters.kind !== 'all') chips.push({ key: 'kind', label: KIND_LABELS[filters.kind] });
  const member = members.find((entry) => entry.id === filters.memberId);
  if (member) chips.push({ key: 'memberId', label: member.name });
  const category = categories.find((entry) => entry.key === filters.category);
  if (category) chips.push({ key: 'category', label: `${category.emoji} ${category.label}` });
  if (filters.from !== null) chips.push({ key: 'from', label: `Desde ${dayLabel(filters.from)}` });
  if (filters.to !== null) chips.push({ key: 'to', label: `Hasta ${dayLabel(filters.to)}` });
  return chips;
}

/** Row of removable chips plus «Limpiar», shown above the list. */
export function FilterChips({
  filters,
  members,
  categories,
  onRemove,
  onClear,
}: {
  filters: TransactionFilters;
  members: Member[];
  categories: Category[];
  onRemove: (key: FilterKey) => void;
  onClear: () => void;
}) {
  const chips = filterChips(filters, members, categories);
  if (chips.length === 0) return null;

  return (
    <View style={styles.chipRow}>
      {chips.map((chip) => (
        <Chip
          key={chip.key}
          label={`${chip.label} ×`}
          selected
          onPress={() => onRemove(chip.key)}
          accessibilityLabel={`Quitar filtro ${chip.label}`}
        />
      ))}
      <Pressable
        onPress={onClear}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="Limpiar los filtros"
        style={({ pressed }) => [styles.clear, { opacity: pressed ? 0.6 : 1 }]}
      >
        <AppText variant="subheadline" color="tint">
          Limpiar
        </AppText>
      </Pressable>
    </View>
  );
}

export interface FilterSheetProps {
  visible: boolean;
  filters: TransactionFilters;
  members: Member[];
  categories: Category[];
  onChange: (filters: TransactionFilters) => void;
  onClear: () => void;
  onDismiss: () => void;
}

export function FilterSheet({
  visible,
  filters,
  members,
  categories,
  onChange,
  onClear,
  onDismiss,
}: FilterSheetProps) {
  const { dark, colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [picking, setPicking] = useState<'from' | 'to' | null>(null);
  const [webDraft, setWebDraft] = useState('');

  const update = (patch: Partial<TransactionFilters>) => {
    haptics.selection();
    onChange({ ...filters, ...patch });
  };

  const setDate = (which: 'from' | 'to', iso: string) => {
    const next: TransactionFilters = { ...filters, [which]: iso };
    // Never leave an empty range behind: move the other end along instead of showing nothing.
    if (which === 'from' && next.to !== null && iso > next.to) next.to = iso;
    if (which === 'to' && next.from !== null && iso < next.from) next.from = iso;
    haptics.selection();
    onChange(next);
  };

  const startPicking = (which: 'from' | 'to') => {
    const current = (which === 'from' ? filters.from : filters.to) ?? todayISO();
    if (Platform.OS === 'android') {
      DateTimePickerAndroid.open({
        value: dateFromIso(current),
        mode: 'date',
        onValueChange: (_event, date) => setDate(which, isoFromDate(date)),
      });
      return;
    }
    setWebDraft(current);
    setPicking(which);
  };

  const picked = picking === null ? null : (picking === 'from' ? filters.from : filters.to) ?? todayISO();

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onDismiss}>
      <View style={styles.fill}>
        <Pressable
          style={[StyleSheet.absoluteFill, styles.backdrop]}
          onPress={onDismiss}
          accessibilityRole="button"
          accessibilityLabel="Cerrar los filtros"
        />
        <View
          accessibilityViewIsModal
          style={[styles.sheet, { backgroundColor: colors.background, paddingBottom: insets.bottom + spacing.md }]}
        >
          <View style={[styles.grabber, { backgroundColor: colors.tertiaryLabel }]} />
          <View style={styles.headRow}>
            <AppText variant="title3" accessibilityRole="header">
              Filtrar
            </AppText>
            <Button title="Listo" variant="plain" size="small" onPress={onDismiss} />
          </View>

          <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={styles.body}>
            <Section header="Tipo">
              {(['all', 'expense', 'income', 'transfer'] as KindFilter[]).map((kind) => (
                <Row
                  key={kind}
                  title={KIND_LABELS[kind]}
                  checked={filters.kind === kind}
                  onPress={() => update({ kind })}
                  accessibilityLabel={`Tipo: ${KIND_LABELS[kind]}`}
                />
              ))}
            </Section>

            <Section header="Persona" separatorInset={44}>
              {members.map((member) => (
                <Row
                  key={member.id}
                  title={member.name}
                  leading={<Avatar member={member} size={28} />}
                  checked={filters.memberId === member.id}
                  onPress={() =>
                    update({ memberId: filters.memberId === member.id ? null : member.id })
                  }
                  accessibilityLabel={`Persona: ${member.name}`}
                />
              ))}
            </Section>

            <Section header="Categoría">
              {categories.map((category) => (
                <Row
                  key={category.key}
                  title={`${category.emoji} ${category.label}`}
                  checked={filters.category === category.key}
                  onPress={() =>
                    update({ category: filters.category === category.key ? null : category.key })
                  }
                  accessibilityLabel={`Categoría: ${category.label}`}
                />
              ))}
            </Section>

            <Section header="Fechas">
              <Row
                title="Desde"
                value={filters.from === null ? 'Cualquiera' : dayLabel(filters.from)}
                chevron
                onPress={() => startPicking('from')}
                accessibilityLabel={
                  filters.from === null ? 'Desde, cualquiera' : `Desde, ${dayLabel(filters.from)}`
                }
                accessibilityHint="Abre el calendario"
              />
              <Row
                title="Hasta"
                value={filters.to === null ? 'Cualquiera' : dayLabel(filters.to)}
                chevron
                onPress={() => startPicking('to')}
                accessibilityLabel={
                  filters.to === null ? 'Hasta, cualquiera' : `Hasta, ${dayLabel(filters.to)}`
                }
                accessibilityHint="Abre el calendario"
              />
            </Section>

            {picking !== null ? (
              Platform.OS === 'web' ? (
                <Section>
                  <TextField
                    label={picking === 'from' ? 'Desde' : 'Hasta'}
                    value={webDraft}
                    placeholder="AAAA-MM-DD"
                    autoCapitalize="none"
                    autoCorrect={false}
                    maxLength={10}
                    onChangeText={(text) => {
                      setWebDraft(text);
                      const iso = text.trim();
                      if (isISODate(iso)) setDate(picking, iso);
                    }}
                    accessibilityLabel={picking === 'from' ? 'Desde' : 'Hasta'}
                  />
                </Section>
              ) : (
                picked !== null && (
                  <View style={styles.picker}>
                    <DateTimePicker
                      value={dateFromIso(picked)}
                      mode="date"
                      display="inline"
                      locale="es-ES"
                      themeVariant={dark ? 'dark' : 'light'}
                      accentColor={colors.tint}
                      onChange={(_event, date) => {
                        if (date) setDate(picking, isoFromDate(date));
                      }}
                    />
                    <Button
                      title="Listo"
                      variant="plain"
                      size="small"
                      onPress={() => setPicking(null)}
                      style={{ alignSelf: 'flex-end', marginRight: spacing.md }}
                    />
                  </View>
                )
              )
            ) : null}

            <Button
              title="Limpiar filtros"
              variant="tinted"
              onPress={() => {
                setPicking(null);
                onClear();
              }}
              disabled={!filtersActive(filters)}
              style={styles.clearButton}
            />
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: {
    maxHeight: '90%',
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    paddingTop: spacing.sm,
  },
  grabber: {
    alignSelf: 'center',
    width: 36,
    height: 5,
    borderRadius: 3,
    marginBottom: spacing.xs,
    opacity: 0.5,
  },
  headRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: SCREEN_MARGIN + spacing.lg,
    paddingBottom: spacing.xs,
  },
  body: { paddingBottom: spacing.lg },
  picker: { marginTop: spacing.sm },
  clearButton: { marginHorizontal: SCREEN_MARGIN, marginTop: spacing.lg },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: SCREEN_MARGIN,
    marginTop: spacing.md,
  },
  clear: { paddingVertical: 6, paddingHorizontal: 4, minHeight: 34, justifyContent: 'center' },
});
