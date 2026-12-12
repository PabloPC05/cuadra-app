// Sort switch above the group list ("Nombre" / "Fecha"), as two chips so both options
// are visible and one tap away, like iOS filter bars.

import { StyleSheet, View } from 'react-native';

import { AppText, Chip } from '@/components/ui';
import { haptics } from '@/lib/haptics';
import { SCREEN_MARGIN, spacing } from '@/theme';

import type { GroupSort } from './sort';

export function SortControl({ sort, onChange }: { sort: GroupSort; onChange: (sort: GroupSort) => void }) {
  return (
    <View style={styles.row}>
      <AppText variant="footnote" color="secondary" style={styles.label}>
        Ordenar por
      </AppText>
      <Chip
        label="Fecha"
        selected={sort === 'date'}
        onPress={() => {
          haptics.selection();
          onChange('date');
        }}
        accessibilityLabel="Ordenar por fecha, primero los grupos con cambios más recientes"
      />
      <Chip
        label="Nombre"
        selected={sort === 'name'}
        onPress={() => {
          haptics.selection();
          onChange('name');
        }}
        accessibilityLabel="Ordenar por nombre"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginHorizontal: SCREEN_MARGIN + spacing.lg,
    marginTop: spacing.lg,
  },
  label: { flex: 1 },
});
