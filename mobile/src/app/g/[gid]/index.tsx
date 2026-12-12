// Group screen: my balance, the circles of who owes what, the movements / balances /
// statistics tabs, activity, sharing, settings, «¿Quién eres?» and the way into the settle
// flow. Opening a group link (cuadra://g/<id>) joins the group automatically.

import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  RefreshControl,
  StyleSheet,
  View,
  type NativeSyntheticEvent,
} from 'react-native';

import { ChatHeaderButton } from '@/components/chat/ChatHeaderButton';
import { AddExpenseButton } from '@/components/group/AddExpenseButton';
import { BalancesTab } from '@/components/group/BalancesTab';
import { FilterSheet, NO_FILTERS, clearFilter, type FilterKey, type TransactionFilters } from '@/components/group/Filters';
import { GroupHeader, type GroupTab } from '@/components/group/GroupHeader';
import { MemberPickerSheet } from '@/components/group/MemberPickerSheet';
import { StatsTab } from '@/components/group/StatsTab';
import { TicketsBanner } from '@/components/group/TicketsBanner';
import { TransactionsList } from '@/components/group/TransactionsList';
import { AppText, Button, EmptyState, HeaderButton, ScrollScreen } from '@/components/ui';
import { presentActions } from '@/components/ui/ActionSheet';
import { ApiError } from '@/lib/api';
import { formatMoney, groupStats, type Cents, type Debt, type Member, type Transaction } from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { useChatBadge, useGroup, useStore, type UseGroupResult } from '@/lib/store';
import { spacing, useTheme } from '@/theme';

/** Movements queued offline, once the store exposes them ("Pendiente de enviar"). */
function pendingTransactionIds(state: UseGroupResult): string[] {
  if (!('pendingIds' in state)) return [];
  const ids = (state as UseGroupResult & { pendingIds?: unknown }).pendingIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
}

export default function GroupScreen() {
  const params = useLocalSearchParams<{ gid: string | string[] }>();
  const rawGid = params.gid;
  const gid = Array.isArray(rawGid) ? rawGid[0] ?? '' : rawGid ?? '';
  const { colors } = useTheme();
  const store = useStore();
  const known = store.groupIds.includes(gid);
  const { joinGroup } = store;

  const [tab, setTab] = useState<GroupTab>('movs');
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<TransactionFilters>(NO_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<ApiError | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const groupState = useGroup(gid, { live: known });
  const group = groupState.group;
  /** A reply of the assistant that I have not opened yet (dot on the chat button). */
  const chatUnread = useChatBadge(gid, group?.version ?? 0);
  // Kept in a ref so the header buttons stay stable while the group refreshes every few seconds.
  const groupRef = useRef(group);
  groupRef.current = group;

  // Opening an unknown group (share link / deep link) adds it to my list.
  const joinStarted = useRef(false);
  const join = useCallback(async () => {
    setJoining(true);
    setJoinError(null);
    try {
      await joinGroup(gid);
    } catch (error) {
      setJoinError(error instanceof ApiError ? error : new ApiError(String(error), 0, [], true));
    } finally {
      setJoining(false);
    }
  }, [gid, joinGroup]);

  useEffect(() => {
    if (!gid || known || joinStarted.current) return;
    joinStarted.current = true;
    void join();
  }, [gid, join, known]);

  // First visit: ask who I am. "Solo estoy mirando" answers the question too.
  useEffect(() => {
    if (group && groupState.meId === undefined) setAskOpen(true);
  }, [group, groupState.meId]);

  const myNet = useMemo<Cents | null>(() => {
    const member = groupState.meMember;
    if (!member) return null;
    return groupState.balances.find((balance) => balance.memberId === member.id)?.net ?? 0;
  }, [groupState.balances, groupState.meMember]);

  const total = useMemo(
    () => (group ? groupStats(group, groupState.active).total : 0),
    [group, groupState.active],
  );

  const pendingIds = pendingTransactionIds(groupState);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await groupState.refresh();
    } finally {
      setRefreshing(false);
    }
  }, [groupState]);

  const disabledReason = groupState.readOnly
    ? 'Enlace de solo lectura: no puedes apuntar gastos.'
    : groupState.archived
      ? 'Grupo archivado: restáuralo para añadir movimientos.'
      : groupState.offline
        ? 'Sin conexión: no puedes apuntar gastos ahora.'
        : groupState.notFound
          ? 'Este grupo ya no existe en el servidor.'
          : undefined;

  const addExpense = useCallback(() => {
    if (!groupState.canEdit) {
      haptics.error();
      Alert.alert('No se puede añadir el gasto', disabledReason ?? 'Vuelve a intentarlo en un momento.');
      return;
    }
    router.push(`/g/${gid}/tx/new`);
  }, [disabledReason, gid, groupState.canEdit]);

  const openChat = useCallback(() => {
    haptics.selection();
    router.push(`/g/${gid}/chat`);
  }, [gid]);

  /** "+" opens the add menu: the normal form, or the assistant (chat or photo). */
  const openAddMenu = useCallback(() => {
    if (!groupState.canEdit) {
      haptics.error();
      Alert.alert('No se puede añadir el gasto', disabledReason ?? 'Vuelve a intentarlo en un momento.');
      return;
    }
    haptics.selection();
    presentActions({
      title: 'Añadir un movimiento',
      actions: [
        { label: 'Añadir gasto', onPress: addExpense },
        { label: 'Añadir con el asistente', onPress: openChat },
      ],
    });
  }, [addExpense, disabledReason, groupState.canEdit, openChat]);

  /** Reads the QR of a ticket (or photographs it) and leaves it in the inbox. */
  const scanTicket = useCallback(() => {
    if (!groupState.canEditOnline) {
      haptics.error();
      Alert.alert(
        'No se puede escanear el ticket',
        disabledReason ?? 'Necesitas conexión para apuntar el ticket.',
      );
      return;
    }
    router.push(`/g/${gid}/ticket-scan`);
  }, [disabledReason, gid, groupState.canEditOnline]);

  const openTickets = useCallback(() => {
    haptics.selection();
    router.push(`/g/${gid}/tickets`);
  }, [gid]);

  /** Tapping a circle: a new movement paid by that person. */
  const addExpensePaidBy = useCallback(
    (member: Member) => {
      if (!groupState.canEdit) {
        haptics.error();
        Alert.alert('No se puede añadir el gasto', disabledReason ?? 'Vuelve a intentarlo en un momento.');
        return;
      }
      router.push(`/g/${gid}/tx/new?payer=${member.id}`);
    },
    [disabledReason, gid, groupState.canEdit],
  );

  const openMember = useCallback(
    (member: Member) => {
      router.push(`/g/${gid}/members/${member.id}`);
    },
    [gid],
  );

  const openTransaction = useCallback(
    (tx: Transaction) => {
      router.push(`/g/${gid}/t/${tx.id}`);
    },
    [gid],
  );

  const removeTransaction = useCallback(
    async (tx: Transaction) => {
      try {
        await groupState.deleteTransaction(tx.id);
        haptics.success();
      } catch (error) {
        haptics.error();
        Alert.alert(
          'No se pudo eliminar',
          error instanceof ApiError ? error.message : 'Vuelve a intentarlo en un momento.',
        );
      }
    },
    [groupState],
  );

  const confirmDelete = useCallback(
    (tx: Transaction) => {
      haptics.warning();
      Alert.alert(
        `¿Eliminar «${tx.title}»?`,
        `Se borrará para todos los del grupo (${formatMoney(tx.amount, tx.currency)}). No se puede deshacer.`,
        [
          { text: 'Cancelar', style: 'cancel' },
          { text: 'Eliminar', style: 'destructive', onPress: () => void removeTransaction(tx) },
        ],
      );
    },
    [removeTransaction],
  );

  const transactionActions = useCallback(
    (tx: Transaction) => {
      presentActions({
        title: tx.title,
        message: formatMoney(tx.amount, tx.currency),
        actions: [
          { label: 'Editar', onPress: () => router.push(`/g/${gid}/tx/${tx.id}`) },
          { label: 'Duplicar', onPress: () => router.push(`/g/${gid}/tx/new?duplicate=${tx.id}`) },
          { label: 'Eliminar', destructive: true, onPress: () => confirmDelete(tx) },
        ],
      });
    },
    [confirmDelete, gid],
  );

  const settleDebt = useCallback(
    (debt: Debt) => {
      router.push({
        pathname: '/g/[gid]/settle',
        params: { gid, from: debt.from, to: debt.to, amount: String(debt.amount) },
      });
    },
    [gid],
  );

  const chooseMe = useCallback(
    (memberId: string) => {
      groupState.setMe(memberId);
      haptics.selection();
      setAskOpen(false);
    },
    [groupState],
  );

  // Closing the sheet keeps who I am; if the question was never answered it counts as
  // "solo estoy mirando", so the sheet does not come back on every refresh.
  const closeAsk = useCallback(() => {
    if (groupState.meId === undefined) groupState.setMe('');
    setAskOpen(false);
  }, [groupState]);

  const lookAround = useCallback(() => {
    groupState.setMe('');
    setAskOpen(false);
  }, [groupState]);

  const createMeMember = useCallback(
    async (name: string) => groupState.addMember(name),
    [groupState],
  );

  const restoreGroup = useCallback(async () => {
    setRestoring(true);
    try {
      await groupState.updateGroup({ archived: false });
      haptics.success();
    } catch (error) {
      haptics.error();
      Alert.alert(
        'No se pudo restaurar',
        error instanceof ApiError ? error.message : 'Vuelve a intentarlo en un momento.',
      );
    } finally {
      setRestoring(false);
    }
  }, [groupState]);

  const searchBarOptions = useMemo(
    () => ({
      placeholder: 'Buscar movimientos',
      hideWhenScrolling: true,
      autoCapitalize: 'none' as const,
      tintColor: colors.tint,
      textColor: colors.label,
      hintTextColor: colors.tertiaryLabel,
      onChangeText: (event: NativeSyntheticEvent<{ text: string }>) => setQuery(event.nativeEvent.text),
      onCancelButtonPress: () => setQuery(''),
      onClose: () => setQuery(''),
    }),
    [colors],
  );

  const headerRight = useCallback(
    () => (
      <View style={styles.headerActions}>
        <ChatHeaderButton unread={chatUnread} onPress={openChat} />
        <HeaderButton
          title="Actividad del grupo"
          onPress={() => router.push(`/g/${gid}/activity`)}
          icon={{ ios: 'clock.arrow.circlepath', android: 'history' }}
        />
        <HeaderButton
          title="Compartir y permisos"
          onPress={() => router.push(`/g/${gid}/sharing`)}
          icon={{ ios: 'square.and.arrow.up', android: 'share' }}
        />
        <HeaderButton
          title="Ajustes del grupo"
          onPress={() => router.push(`/g/${gid}/settings`)}
          icon={{ ios: 'gearshape', android: 'settings' }}
        />
      </View>
    ),
    [chatUnread, gid, openChat],
  );

  const showSearchBar = tab === 'movs' && Platform.OS !== 'web';
  const title = group === null ? 'Grupo' : `${group.emoji} ${group.name}`;

  const screenOptions = useMemo(
    () => ({
      title,
      headerLargeTitle: true,
      headerRight,
      headerSearchBarOptions: showSearchBar ? searchBarOptions : undefined,
    }),
    [headerRight, searchBarOptions, showSearchBar, title],
  );

  if (!gid) {
    return (
      <>
        <Stack.Screen options={{ title: 'Grupo' }} />
        <View style={[styles.center, { backgroundColor: colors.background }]}>
          <EmptyState emoji="🕳️" title="Este grupo no existe o el enlace no es válido" />
        </View>
      </>
    );
  }

  if (joinError && !known) {
    const missing = joinError.status === 404;
    return (
      <>
        <Stack.Screen options={{ title: 'Grupo' }} />
        <View style={[styles.center, { backgroundColor: colors.background }]}>
          <EmptyState
            emoji={missing ? '🕳️' : '📡'}
            title={missing ? 'Este grupo no existe o el enlace no es válido' : 'No se puede conectar con el servidor'}
            message={
              missing
                ? 'Revisa el enlace: puede estar mal copiado o el grupo se ha eliminado.'
                : 'Comprueba tu conexión y vuelve a intentarlo.'
            }
            action={
              missing ? (
                <Button title="Volver al inicio" variant="tinted" onPress={() => router.replace('/')} />
              ) : (
                <Button title="Reintentar" onPress={() => void join()} loading={joining} />
              )
            }
          />
        </View>
      </>
    );
  }

  if (!group) {
    return (
      <>
        <Stack.Screen options={{ title: 'Grupo' }} />
        <View style={[styles.center, { backgroundColor: colors.background }]}>
          {groupState.notFound ? (
            <EmptyState
              emoji="🕳️"
              title="Este grupo no existe o el enlace no es válido"
              message="El grupo se ha eliminado o el enlace está mal copiado."
              action={<Button title="Volver al inicio" variant="tinted" onPress={() => router.replace('/')} />}
            />
          ) : (
            <>
              <ActivityIndicator size="large" color={colors.tint} accessibilityLabel="Cargando grupo" />
              <AppText color="secondary">Cargando grupo…</AppText>
            </>
          )}
        </View>
      </>
    );
  }

  const ticketsRow = <TicketsBanner count={groupState.pendingTickets} onPress={openTickets} />;

  const header = (
    <GroupHeader
      group={group}
      meId={groupState.meId}
      meMember={groupState.meMember}
      myNet={myNet}
      total={total}
      balances={groupState.balances}
      nextPayer={groupState.nextPayer}
      readOnly={groupState.readOnly}
      archived={groupState.archived}
      canRestore={groupState.access === 'owner' || groupState.access === 'edit'}
      onRestore={() => void restoreGroup()}
      restoring={restoring}
      onPressMember={addExpensePaidBy}
      onPressMemberSettings={openMember}
      offline={groupState.offline}
      error={groupState.error}
      tab={tab}
      onTabChange={(next) => {
        setQuery('');
        setTab(next);
      }}
      onPressMe={() => setAskOpen(true)}
      onRetry={() => void groupState.refresh()}
      showSearch={Platform.OS === 'web' && tab === 'movs'}
      query={query}
      onQueryChange={setQuery}
    />
  );

  return (
    <>
      <Stack.Screen options={screenOptions} />
      <View style={{ flex: 1, backgroundColor: colors.background }}>
        {tab === 'movs' ? (
          <TransactionsList
            group={group}
            transactions={groupState.transactions}
            scheduled={groupState.scheduled}
            categories={groupState.categories}
            meId={groupState.meId}
            query={query}
            filters={filters}
            pendingIds={pendingIds}
            header={
              <>
                {header}
                {ticketsRow}
              </>
            }
            refreshing={refreshing}
            onRefresh={onRefresh}
            canEdit={groupState.canEdit}
            onOpenTransaction={openTransaction}
            onLongPressTransaction={transactionActions}
            onAdd={addExpense}
            onOpenFilters={() => setFiltersOpen(true)}
            onRemoveFilter={(key: FilterKey) => setFilters((previous) => clearFilter(previous, key))}
            onClearFilters={() => setFilters(NO_FILTERS)}
          />
        ) : (
          <ScrollScreen
            contentContainerStyle={{ paddingBottom: spacing.xxl * 3 }}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.tint} />}
          >
            {header}
            {ticketsRow}
            {tab === 'saldos' ? (
              <BalancesTab
                group={group}
                balances={groupState.balances}
                debts={groupState.debts}
                meId={groupState.meId}
                onSettle={settleDebt}
              />
            ) : (
              <StatsTab group={group} transactions={groupState.transactions} />
            )}
          </ScrollScreen>
        )}
        <AddExpenseButton
          disabled={!groupState.canEdit}
          disabledReason={disabledReason}
          onPress={openAddMenu}
          secondary={
            groupState.canEdit
              ? {
                  label: 'Escanear ticket',
                  icon: { ios: 'qrcode.viewfinder', android: 'qr_code_scanner' },
                  onPress: scanTicket,
                  disabled: !groupState.canEditOnline,
                  disabledReason: 'Necesitas conexión para apuntar un ticket',
                }
              : undefined
          }
        />
      </View>

      <FilterSheet
        visible={filtersOpen}
        filters={filters}
        members={group.members.filter((member) => !member.archived)}
        categories={groupState.categories}
        onChange={setFilters}
        onClear={() => setFilters(NO_FILTERS)}
        onDismiss={() => setFiltersOpen(false)}
      />

      <MemberPickerSheet
        visible={askOpen}
        members={group.members}
        selectedId={groupState.meId}
        onSelect={chooseMe}
        onCreateMember={createMeMember}
        onDismiss={closeAsk}
        onLookAround={lookAround}
      />
    </>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
  },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
});
