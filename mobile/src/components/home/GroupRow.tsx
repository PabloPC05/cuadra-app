// One row of the home list: the group's tile (its colour, or a neutral fill, with the
// emoji), the name and size, who should pay next, and my position in the group (or what
// the group has spent when I haven't said who I am).

import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { AppText, MoneyText } from '@/components/ui';
import { formatMoney, type Cents, type CurrencyCode } from '@/lib/domain';
import { MIN_TOUCH, radius, spacing, useTheme } from '@/theme';

export interface GroupRowProps {
  name: string;
  emoji: string;
  /** Group colour "#rrggbb" (group.color); the neutral theme fill when absent. */
  color?: string;
  /** Members that have not been archived; null while the snapshot is still loading. */
  memberCount: number | null;
  /** My net position in this group (group currency), null when I haven't chosen who I am. */
  net: Cents | null;
  /** What the group has spent; only shown when `net` is unknown. */
  total?: Cents | null;
  currency: CurrencyCode;
  /** "Te toca pagar" / "Le toca pagar a Ana"; null when nobody owes anything. */
  hint?: string | null;
  /** The hint is about me: shown in the tint colour. */
  hintMine?: boolean;
  /** Read-only link: the group can be browsed but not changed. */
  readOnly?: boolean;
  /** The group is in the "Archivados" section. */
  archived?: boolean;
  /** The server answered 404: deleted group or a wrong link. */
  notFound?: boolean;
  onPress: () => void;
  onLongPress: () => void;
}

function membersLabel(count: number): string {
  return count === 1 ? '1 miembro' : `${count} miembros`;
}

export function GroupRow({
  name,
  emoji,
  color,
  memberCount,
  net,
  total,
  currency,
  hint,
  hintMine,
  readOnly,
  archived,
  notFound,
  onPress,
  onLongPress,
}: GroupRowProps) {
  const { colors } = useTheme();

  const meta = notFound ? 'Grupo eliminado o enlace no válido' : memberCount === null ? 'Cargando…' : membersLabel(memberCount);

  const hasBalance = net !== null;
  const shownTotal = hasBalance ? null : (total ?? null);
  const caption = hasBalance ? (net > 0 ? 'te deben' : net < 0 ? 'debes' : 'en paz') : shownTotal !== null ? 'gastado' : null;

  let spoken = '';
  if (hasBalance && net !== null) {
    spoken = net > 0 ? `te deben ${formatMoney(net, currency)}` : net < 0 ? `debes ${formatMoney(-net, currency)}` : 'estás en paz';
  } else if (shownTotal !== null) {
    spoken = `gastado ${formatMoney(shownTotal, currency)}`;
  }

  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole="button"
      accessibilityLabel={[name, readOnly ? 'solo lectura' : null, meta, hint, spoken].filter(Boolean).join(', ')}
      accessibilityHint="Abre el grupo. Mantén pulsado para más opciones."
      android_ripple={{ color: colors.fill }}
      style={({ pressed }) => [
        styles.row,
        {
          opacity: notFound ? 0.55 : 1,
          backgroundColor: pressed && Platform.OS !== 'android' ? colors.fill : 'transparent',
        },
      ]}
    >
      <View
        style={[styles.tile, { backgroundColor: color ?? colors.fill, opacity: archived ? 0.7 : 1 }]}
        accessibilityElementsHidden
        importantForAccessibility="no"
      >
        <Text style={styles.emoji} allowFontScaling={false}>
          {emoji}
        </Text>
      </View>
      <View style={styles.text}>
        <View style={styles.titleRow}>
          <AppText numberOfLines={1} style={styles.title}>
            {name}
          </AppText>
          {readOnly ? (
            <View style={[styles.tag, { backgroundColor: colors.fill }]}>
              <AppText variant="caption2" color="secondary" numberOfLines={1}>
                Solo lectura
              </AppText>
            </View>
          ) : null}
        </View>
        <AppText variant="subheadline" color={notFound ? 'negative' : 'secondary'} numberOfLines={2}>
          {meta}
        </AppText>
        {hint ? (
          <AppText variant="subheadline" color={hintMine ? 'tint' : 'secondary'} numberOfLines={1}>
            {hint}
          </AppText>
        ) : null}
      </View>
      {hasBalance && net !== null ? (
        <View style={styles.value}>
          <MoneyText cents={net} currency={currency} colorBySign signed numberOfLines={1} />
          <AppText variant="caption1" color="secondary" numberOfLines={1}>
            {caption}
          </AppText>
        </View>
      ) : shownTotal !== null ? (
        <View style={styles.value}>
          <MoneyText cents={shownTotal} currency={currency} color="secondary" numberOfLines={1} />
          <AppText variant="caption1" color="secondary" numberOfLines={1}>
            gastado
          </AppText>
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: MIN_TOUCH + 8,
    paddingHorizontal: spacing.lg,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  tile: { width: 44, height: 44, borderRadius: radius.sm + 2, alignItems: 'center', justifyContent: 'center' },
  emoji: { fontSize: 24 },
  text: { flex: 1, gap: 2 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { flexShrink: 1 },
  tag: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: radius.pill },
  value: { alignItems: 'flex-end', gap: 1, maxWidth: '46%' },
});
