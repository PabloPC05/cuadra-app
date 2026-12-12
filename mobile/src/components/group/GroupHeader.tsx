// Header of the group screen: my balance card, the circles of who owes what, the
// read-only / archived / connection banners, the tab selector and (on web only) a
// search field, since the native header search bar does not exist there.

import SegmentedControl, {
  type SegmentedControlProps,
} from '@react-native-segmented-control/segmented-control';
import type { ComponentType } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { AppText, Avatar, Banner, Button, Icon, MoneyText, type TextColor } from '@/components/ui';
import { formatMoney, type Balance, type Cents, type Group, type Member } from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { radius, SCREEN_MARGIN, spacing, typography, useTheme } from '@/theme';

import { Circles } from './Circles';

export type GroupTab = 'movs' | 'saldos' | 'stats';

export const GROUP_TABS: { key: GroupTab; label: string }[] = [
  { key: 'movs', label: 'Movimientos' },
  { key: 'saldos', label: 'Saldos' },
  { key: 'stats', label: 'Estadísticas' },
];

// The package types its control as a pre-React-19 class component, which the current
// JSX typings reject; the runtime component is a normal function component.
const Segments = SegmentedControl as unknown as ComponentType<SegmentedControlProps>;

export interface GroupHeaderProps {
  group: Group;
  /** undefined = not chosen yet, '' = just looking. */
  meId: string | undefined;
  meMember: Member | null;
  /** My net balance, or null when we do not know who I am. */
  myNet: Cents | null;
  total: Cents;
  balances: Balance[];
  /** "Le toca pagar a…" member id, or null. */
  nextPayer: string | null;
  /** Opened from a read-only link: everything is visible, nothing can change. */
  readOnly: boolean;
  archived: boolean;
  /** Restoring is only offered with owner/edit access. */
  canRestore: boolean;
  onRestore: () => void;
  restoring?: boolean;
  /** Starts a movement paid by this member (circles). */
  onPressMember: (member: Member) => void;
  /** Long-press on a circle: that person's settings. */
  onPressMemberSettings: (member: Member) => void;
  offline: boolean;
  error: string | null;
  tab: GroupTab;
  onTabChange: (tab: GroupTab) => void;
  onPressMe: () => void;
  onRetry: () => void;
  /** Web-only search field; the native screens use the header search bar. */
  showSearch?: boolean;
  query?: string;
  onQueryChange?: (value: string) => void;
}

export function GroupHeader({
  group,
  meId,
  meMember,
  myNet,
  total,
  balances,
  nextPayer,
  readOnly,
  archived,
  canRestore,
  onRestore,
  restoring,
  onPressMember,
  onPressMemberSettings,
  offline,
  error,
  tab,
  onTabChange,
  onPressMe,
  onRetry,
  showSearch,
  query = '',
  onQueryChange,
}: GroupHeaderProps) {
  const { dark, colors } = useTheme();

  const tone: TextColor = myNet === null ? 'secondary' : myNet > 0 ? 'positive' : myNet < 0 ? 'negative' : 'secondary';
  const headline =
    myNet === null ? (meId === '' ? 'Solo mirando' : '¿Quién eres?') : myNet > 0 ? 'Te deben' : myNet < 0 ? 'Debes' : 'Estás en paz';
  const amountLabel = myNet === null ? '—' : formatMoney(Math.abs(myNet), group.currency);
  const cardLabel =
    myNet === null
      ? 'Elige quién eres en este grupo'
      : `${headline}, ${amountLabel}. Toca para cambiar quién eres`;

  return (
    <View>
      <Pressable
        onPress={onPressMe}
        accessibilityRole="button"
        accessibilityLabel={cardLabel}
        accessibilityHint="Cambia quién eres en este grupo"
        android_ripple={{ color: colors.fill }}
        style={({ pressed }) => [
          styles.card,
          { backgroundColor: colors.card, opacity: pressed ? 0.85 : 1 },
        ]}
      >
        <View style={styles.cardTop}>
          <View style={styles.cardText}>
            <AppText variant="subheadline" color={tone}>
              {headline}
            </AppText>
            {myNet === null ? (
              <AppText variant="largeTitle" color="tertiary">
                —
              </AppText>
            ) : (
              <MoneyText
                cents={Math.abs(myNet)}
                currency={group.currency}
                variant="largeTitle"
                color={tone}
                numberOfLines={1}
              />
            )}
          </View>
          {meMember ? <Avatar member={meMember} size={44} /> : <Icon ios="person.crop.circle" android="account_circle" size={44} color={colors.tertiaryLabel} />}
        </View>

        <View style={[styles.cardFooter, { borderTopColor: colors.separator }]}>
          <AppText variant="footnote" color="secondary">
            Gasto total del grupo
          </AppText>
          <MoneyText cents={total} currency={group.currency} variant="footnote" color="secondary" />
        </View>

        <View style={styles.meRow}>
          <Icon ios="person.crop.circle" android="account_circle" size={16} color={colors.tint} />
          <AppText variant="subheadline" color="tint" numberOfLines={1} style={{ flex: 1 }}>
            {meMember ? `Eres ${meMember.name}` : meId === '' ? 'Solo estás mirando · elegir' : 'Elegir quién eres'}
          </AppText>
          <Icon ios="chevron.right" android="chevron_right" size={13} color={colors.tertiaryLabel} />
        </View>
      </Pressable>

      <Circles
        members={group.members}
        balances={balances}
        nextPayer={nextPayer}
        currency={group.currency}
        onPress={onPressMember}
        onLongPress={onPressMemberSettings}
      />

      {readOnly ? (
        <Banner
          tone="info"
          icon={{ ios: 'lock.fill', android: 'lock' }}
          text="Enlace de solo lectura: puedes ver pero no cambiar nada."
        />
      ) : null}

      {archived ? (
        <View>
          <Banner tone="info" icon={{ ios: 'archivebox', android: 'archive' }} text="Grupo archivado" />
          {canRestore ? (
            <Button
              title="Restaurar"
              variant="tinted"
              size="small"
              icon={{ ios: 'arrow.uturn.left', android: 'undo' }}
              loading={restoring}
              onPress={onRestore}
              style={styles.restore}
              accessibilityHint="Vuelve a permitir cambios en el grupo"
            />
          ) : null}
        </View>
      ) : null}

      {offline ? (
        <View>
          <Banner tone="warning" icon={{ ios: 'wifi.slash', android: 'wifi_off' }} text="Sin conexión: mostrando la última copia" />
          <Button
            title="Reintentar"
            variant="plain"
            size="small"
            onPress={onRetry}
            style={styles.retry}
            accessibilityHint="Vuelve a pedir el grupo al servidor"
          />
        </View>
      ) : error ? (
        <Banner tone="warning" icon={{ ios: 'exclamationmark.triangle', android: 'warning' }} text={error} />
      ) : null}

      <View style={styles.tabs}>
        <Segments
          values={GROUP_TABS.map((entry) => entry.label)}
          selectedIndex={GROUP_TABS.findIndex((entry) => entry.key === tab)}
          onChange={(event) => {
            const next = GROUP_TABS[event.nativeEvent.selectedSegmentIndex]?.key;
            if (!next || next === tab) return;
            haptics.selection();
            onTabChange(next);
          }}
          tintColor={colors.tint}
          appearance={dark ? 'dark' : 'light'}
          fontStyle={{ color: colors.label, fontSize: 13 }}
          activeFontStyle={{ color: colors.onTint, fontSize: 13, fontWeight: '600' }}
        />
      </View>

      {showSearch ? (
        <View style={[styles.search, { backgroundColor: colors.card }]}>
          <Icon ios="magnifyingglass" android="search" size={16} color={colors.tertiaryLabel} />
          <TextInput
            value={query}
            onChangeText={onQueryChange}
            placeholder="Buscar movimientos"
            placeholderTextColor={colors.tertiaryLabel}
            selectionColor={colors.tint}
            autoCorrect={false}
            returnKeyType="search"
            accessibilityLabel="Buscar movimientos"
            style={[typography.body, { flex: 1, color: colors.label, paddingVertical: 0, minHeight: 24 }]}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: SCREEN_MARGIN,
    marginTop: spacing.sm,
    borderRadius: radius.lg,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.md,
    overflow: 'hidden',
  },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  cardText: { flex: 1, gap: 2 },
  cardFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: spacing.md,
    paddingTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  meRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, marginTop: spacing.sm },
  retry: { alignSelf: 'flex-start', marginLeft: SCREEN_MARGIN },
  restore: { alignSelf: 'flex-start', marginLeft: SCREEN_MARGIN, marginTop: spacing.sm },
  tabs: { marginHorizontal: SCREEN_MARGIN, marginTop: spacing.lg },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginHorizontal: SCREEN_MARGIN,
    marginTop: spacing.md,
    paddingHorizontal: spacing.md,
    minHeight: 40,
    borderRadius: radius.md,
  },
});
