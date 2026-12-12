// Home: the groups saved on this device, split into "Mis grupos" and a collapsible
// "Archivados" section, with the total of what I am owed or owe per currency. Each row shows
// my position in the group (from the cached snapshot, refreshed whenever the screen is
// focused, when the app comes back to the foreground, and on pull-to-refresh).
// Creating a group, joining with a link and scanning a QR code are the actions of "+".

import { Stack, router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, AppState, RefreshControl, Share, StyleSheet, View } from 'react-native';

import { ArchivedSection } from '@/components/home/ArchivedSection';
import { GroupRow } from '@/components/home/GroupRow';
import { SortControl } from '@/components/home/SortControl';
import { TotalsCard, type CurrencyTotal } from '@/components/home/TotalsCard';
import { sortGroups, useGroupSort } from '@/components/home/sort';
import { presentActions } from '@/components/ui/ActionSheet';
import { AppText, Banner, Button, EmptyState, HeaderButton, ScrollScreen, Section } from '@/components/ui';
import { shareMessage } from '@/lib/config';
import {
  activeTransactions,
  computeBalances,
  groupStats,
  todayISO,
  whoPaysNext,
  type Cents,
  type CurrencyCode,
} from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { useStore } from '@/lib/store';
import { SCREEN_MARGIN, spacing, useTheme } from '@/theme';

interface HomeRow {
  gid: string;
  name: string;
  emoji: string;
  /** Group colour, or undefined for the neutral tile. */
  color?: string;
  currency: CurrencyCode;
  memberCount: number | null;
  net: Cents | null;
  total: Cents | null;
  /** "Te toca pagar" / "Le toca pagar a Ana". */
  hint: string | null;
  hintMine: boolean;
  readOnly: boolean;
  archived: boolean;
  notFound: boolean;
  offline: boolean;
  /** group.updatedAt, used to sort by date. */
  updatedAt: string;
}

export default function HomeScreen() {
  const { colors } = useTheme();
  const { groupIds, groups, me, refreshAll, forgetGroup } = useStore();
  const [refreshing, setRefreshing] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [sort, setSort] = useGroupSort();

  useFocusEffect(
    useCallback(() => {
      void refreshAll();
    }, [refreshAll]),
  );

  // Coming back from the background also refreshes: the phone may have been away for hours
  // and the cached snapshots are stale.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (status) => {
      if (status === 'active') void refreshAll();
    });
    return () => sub.remove();
  }, [refreshAll]);

  const rows = useMemo<HomeRow[]>(() => {
    const today = todayISO();
    return groupIds.map((gid) => {
      const state = groups[gid];
      const snapshot = state?.snapshot ?? null;
      const group = snapshot?.group ?? null;
      const meId = me[gid] ?? '';

      let net: Cents | null = null;
      let total: Cents | null = null;
      let hint: string | null = null;
      let hintMine = false;
      if (group && snapshot) {
        try {
          const active = activeTransactions(snapshot.transactions, today);
          const balances = computeBalances(group, active);
          const mine = meId ? balances.find((balance) => balance.memberId === meId) : undefined;
          if (mine) net = mine.net;
          else total = groupStats(group, active).total;

          // An archived (closed) group doesn't push anyone to pay: no hint there.
          const nextPayer = group.archived ? null : whoPaysNext(group, balances);
          if (nextPayer) {
            hintMine = !!meId && nextPayer === meId;
            const name = group.members.find((member) => member.id === nextPayer)?.name ?? 'alguien';
            hint = hintMine ? 'Te toca pagar' : `Le toca pagar a ${name}`;
          }
        } catch {
          net = null;
          total = null;
          hint = null;
          hintMine = false;
        }
      }

      return {
        gid,
        name: group?.name ?? 'Grupo',
        emoji: group?.emoji ?? '🧾',
        color: group?.color,
        currency: group?.currency ?? 'EUR',
        memberCount: group ? group.members.filter((member) => !member.archived).length : null,
        net,
        total,
        hint,
        hintMine,
        readOnly: snapshot?.access === 'read',
        archived: !!group?.archived,
        notFound: state?.notFound ?? false,
        offline: state?.offline ?? false,
        updatedAt: group?.updatedAt ?? '',
      };
    });
  }, [groupIds, groups, me]);

  const live = useMemo(() => sortGroups(rows.filter((row) => !row.archived), sort), [rows, sort]);
  const archived = useMemo(() => sortGroups(rows.filter((row) => row.archived), sort), [rows, sort]);

  const totals = useMemo<CurrencyTotal[]>(() => {
    const byCurrency = new Map<CurrencyCode, Cents>();
    // Archived groups count too: money still owed there does not disappear because the
    // group is closed.
    for (const row of rows) {
      if (row.net === null || row.net === 0) continue;
      byCurrency.set(row.currency, (byCurrency.get(row.currency) ?? 0) + row.net);
    }
    return [...byCurrency.entries()]
      .filter(([, net]) => net !== 0)
      .sort((a, b) => (a[0] === 'EUR' ? -1 : b[0] === 'EUR' ? 1 : a[0].localeCompare(b[0])))
      .map(([currency, net]) => ({ currency, net }));
  }, [rows]);

  const offline = rows.some((row) => row.offline);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshAll();
    } finally {
      setRefreshing(false);
    }
  }, [refreshAll]);

  const openAddMenu = useCallback(() => {
    haptics.selection();
    presentActions({
      title: 'Añadir un grupo',
      actions: [
        { label: 'Nuevo grupo', onPress: () => router.push('/new-group') },
        { label: 'Unirme con un enlace', onPress: () => router.push('/join') },
        { label: 'Escanear código QR', onPress: () => router.push('/scan') },
      ],
    });
  }, []);

  const shareGroup = useCallback(
    (gid: string) => {
      const name = groups[gid]?.snapshot?.group.name ?? 'Cuadra';
      // presentActions already waits for its own sheet to close before calling us.
      void Share.share({ message: shareMessage(name, gid) }).catch(() => undefined);
    },
    [groups],
  );

  const confirmForget = useCallback(
    (gid: string, name: string) => {
      Alert.alert(
        'Quitar de este dispositivo',
        `«${name}» dejará de aparecer en esta lista. Los gastos siguen guardados: podrás volver cuando quieras con el enlace del grupo.`,
        [
          { text: 'Cancelar', style: 'cancel' },
          {
            text: 'Quitar',
            style: 'destructive',
            onPress: () => {
              haptics.warning();
              forgetGroup(gid);
            },
          },
        ],
      );
    },
    [forgetGroup],
  );

  const openGroupMenu = useCallback(
    (row: HomeRow) => {
      haptics.selection();
      presentActions({
        title: row.name,
        actions: [
          { label: 'Editar grupo', onPress: () => router.push(`/g/${row.gid}/settings`) },
          { label: 'Compartir', onPress: () => shareGroup(row.gid) },
          { label: 'Quitar de este dispositivo', destructive: true, onPress: () => confirmForget(row.gid, row.name) },
        ],
      });
    },
    [confirmForget, shareGroup],
  );

  const renderRow = (row: HomeRow) => (
    <GroupRow
      key={row.gid}
      name={row.name}
      emoji={row.emoji}
      color={row.color}
      memberCount={row.memberCount}
      net={row.net}
      total={row.total}
      currency={row.currency}
      hint={row.hint}
      hintMine={row.hintMine}
      readOnly={row.readOnly}
      archived={row.archived}
      notFound={row.notFound}
      onPress={() => router.push(`/g/${row.gid}`)}
      onLongPress={() => openGroupMenu(row)}
    />
  );

  return (
    <>
      <Stack.Screen
        options={{
          headerLeft: () => (
            <HeaderButton title="Ajustes" onPress={() => router.push('/settings')} icon={{ ios: 'gearshape', android: 'settings' }} />
          ),
          headerRight: () => <HeaderButton title="Añadir grupo" onPress={openAddMenu} icon={{ ios: 'plus', android: 'add' }} />,
        }}
      />
      <ScrollScreen
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.secondaryLabel} />}
      >
        {offline ? (
          <Banner
            tone="info"
            icon={{ ios: 'wifi.slash', android: 'wifi_off' }}
            text="Sin conexión. Se muestran los últimos datos guardados."
          />
        ) : null}

        {rows.length === 0 ? (
          <EmptyState
            emoji="🧾"
            title="Aún no tienes grupos"
            message="Crea uno para un viaje, una cena o el piso y pasa el enlace a quien quieras."
            action={
              <View style={{ gap: spacing.sm }}>
                <Button title="Crear un grupo" icon={{ ios: 'plus', android: 'add' }} onPress={() => router.push('/new-group')} />
                <Button
                  title="Unirme con un enlace"
                  variant="tinted"
                  icon={{ ios: 'link', android: 'link' }}
                  onPress={() => router.push('/join')}
                />
                <Button
                  title="Escanear código QR"
                  variant="tinted"
                  icon={{ ios: 'qrcode.viewfinder', android: 'qr_code_scanner' }}
                  onPress={() => router.push('/scan')}
                />
              </View>
            }
          />
        ) : (
          <>
            <TotalsCard totals={totals} />

            <SortControl sort={sort} onChange={setSort} />

            <Section header="Mis grupos" separatorInset={72}>
              {live.map(renderRow)}
            </Section>
            {live.length === 0 ? (
              <AppText variant="footnote" color="secondary" style={styles.note}>
                Todos tus grupos están archivados. Ábrelos en «Archivados» para consultarlos.
              </AppText>
            ) : null}

            {archived.length > 0 ? (
              <ArchivedSection
                count={archived.length}
                expanded={archivedOpen}
                onToggle={() => {
                  haptics.selection();
                  setArchivedOpen((open) => !open);
                }}
              >
                {archived.map(renderRow)}
              </ArchivedSection>
            ) : null}

            <AppText variant="footnote" color="secondary" align="center" style={styles.footer}>
              El enlace del grupo es la llave: quien lo tenga puede ver y apuntar gastos.
            </AppText>
          </>
        )}
      </ScrollScreen>
    </>
  );
}

const styles = StyleSheet.create({
  note: { marginHorizontal: SCREEN_MARGIN + spacing.lg, marginTop: spacing.md },
  footer: { marginHorizontal: SCREEN_MARGIN + spacing.lg, marginTop: spacing.xl },
});
