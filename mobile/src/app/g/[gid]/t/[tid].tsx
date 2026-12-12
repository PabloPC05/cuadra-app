// Transaction detail (pushed screen): the movement in full — who paid, how it is split,
// what it does to my balance, tickets, recurrence, note and history — with «Editar» and a
// «…» menu (duplicar, repetir, eliminar) in the navigation bar.

import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, View } from 'react-native';

import { DetailHeader } from '@/components/detail/HeaderCard';
import { ItemsSection, MyEffect, PaidBySection, SplitSection } from '@/components/detail/Breakdown';
import { Receipts } from '@/components/detail/Receipts';
import { memberOf, stampText, transactionSentence } from '@/components/detail/helpers';
import { AppText, Banner, Button, EmptyState, HeaderButton, Row, ScrollScreen, Section } from '@/components/ui';
import { presentActions } from '@/components/ui/ActionSheet';
import { ApiError } from '@/lib/api';
import {
  isScheduled,
  recurrenceLabel,
  todayISO,
  transactionEffects,
  type Transaction,
} from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { useGroup } from '@/lib/store';
import { SCREEN_MARGIN, spacing, useTheme } from '@/theme';

function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

export default function TransactionDetailScreen() {
  const params = useLocalSearchParams<{ gid: string | string[]; tid: string | string[] }>();
  const gid = first(params.gid);
  const tid = first(params.tid);
  const { colors } = useTheme();
  const state = useGroup(gid);
  const group = state.group;
  const [deleting, setDeleting] = useState(false);

  const tx: Transaction | null = group ? state.transactions.find((entry) => entry.id === tid) ?? null : null;
  const myEffect = tx && group && state.meId ? transactionEffects(tx, group.currency)[state.meId] ?? 0 : 0;

  const close = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace(`/g/${gid}`);
  }, [gid]);

  const remove = useCallback(async () => {
    if (!tx) return;
    setDeleting(true);
    try {
      await state.deleteTransaction(tx.id);
      haptics.success();
      close();
    } catch (error) {
      haptics.error();
      const apiError = error instanceof ApiError ? error : null;
      Alert.alert('No se pudo eliminar', [apiError?.message ?? String(error), ...(apiError?.details ?? [])].join('\n'));
    } finally {
      setDeleting(false);
    }
  }, [close, state, tx]);

  const confirmDelete = useCallback(() => {
    if (!tx) return;
    Alert.alert(
      'Eliminar movimiento',
      `«${tx.title}» se borrará para todo el grupo y los saldos cambiarán.`,
      [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Eliminar', style: 'destructive', onPress: () => void remove() },
      ],
    );
  }, [remove, tx]);

  const openMenu = useCallback(() => {
    if (!tx) return;
    presentActions({
      title: tx.title,
      actions: [
        { label: 'Duplicar', onPress: () => router.push(`/g/${gid}/tx/new?duplicate=${tx.id}`) },
        { label: 'Repetir…', onPress: () => router.push(`/g/${gid}/tx/${tx.id}`) },
        { label: 'Eliminar', destructive: true, onPress: confirmDelete },
      ],
    });
  }, [confirmDelete, gid, tx]);

  const edit = useCallback(() => {
    if (!tx) return;
    router.push(`/g/${gid}/tx/${tx.id}`);
  }, [gid, tx]);

  const headerRight = useCallback(
    () => (
      <View style={styles.headerActions}>
        <HeaderButton title="Editar" onPress={edit} bold disabled={deleting} />
        <HeaderButton
          title="Más opciones"
          icon={{ ios: 'ellipsis.circle', android: 'more_horiz' }}
          onPress={openMenu}
          disabled={deleting}
        />
      </View>
    ),
    [deleting, edit, openMenu],
  );

  if (!group) {
    return (
      <>
        <Stack.Screen options={{ title: 'Movimiento' }} />
        <View style={[styles.center, { backgroundColor: colors.background }]}>
          {state.notFound ? (
            <EmptyState
              emoji="🕳️"
              title="Este grupo ya no existe"
              message="El grupo se ha eliminado o el enlace está mal copiado."
              action={<Button title="Volver al inicio" variant="tinted" onPress={() => router.replace('/')} />}
            />
          ) : (
            <>
              <ActivityIndicator size="large" color={colors.tint} accessibilityLabel="Cargando movimiento" />
              <AppText color="secondary">Cargando movimiento…</AppText>
            </>
          )}
        </View>
      </>
    );
  }

  if (!tx) {
    return (
      <>
        <Stack.Screen options={{ title: 'Movimiento' }} />
        <View style={[styles.center, { backgroundColor: colors.background }]}>
          <EmptyState
            emoji="🔍"
            title="Este movimiento ya no existe"
            message="Puede que alguien lo haya eliminado mientras lo mirabas."
            action={<Button title="Volver al grupo" variant="tinted" onPress={close} />}
          />
        </View>
      </>
    );
  }

  const scheduled = isScheduled(tx, todayISO());
  const creator = tx.createdBy ? memberOf(group, tx.createdBy) : null;
  const editor = tx.updatedBy ? memberOf(group, tx.updatedBy) : null;
  const edited = !!editor && tx.updatedAt !== tx.createdAt;
  const creatorSentence = creator
    ? `Creado por ${creator.name}${edited && editor ? ` · editado por ${editor.name}` : ''}`
    : edited && editor
      ? `Editado por ${editor.name}`
      : null;

  return (
    <>
      <Stack.Screen
        options={{
          title: tx.title,
          headerRight: state.canEdit ? headerRight : undefined,
        }}
      />
      <ScrollScreen>
        <DetailHeader tx={tx} group={group} />

        <AppText align="center" style={styles.sentence} accessibilityRole="text">
          {transactionSentence(tx, group)}
        </AppText>

        {scheduled ? (
          <Banner
            tone="info"
            icon={{ ios: 'clock', android: 'schedule' }}
            text="Está programado: contará en los saldos a partir de su fecha."
          />
        ) : null}

        {state.meId && myEffect !== 0 ? <MyEffect effect={myEffect} currency={group.currency} /> : null}

        <PaidBySection tx={tx} group={group} />
        <SplitSection tx={tx} group={group} meId={state.meId} />
        <ItemsSection tx={tx} group={group} />

        <Receipts
          receipts={tx.receipts ?? []}
          urlOf={(attachmentId) => state.attachmentUrl(attachmentId)}
          onOpen={(attachmentId) => router.push(`/g/${gid}/receipt/${attachmentId}`)}
        />

        {tx.recurrence ? (
          <Section header="Se repite" separatorInset={16}>
            <Row title={recurrenceLabel(tx.recurrence)} subtitle="Cada vez que toca se apunta sola en el grupo." />
          </Section>
        ) : null}

        {tx.recurringFrom ? (
          <Section separatorInset={16}>
            <Row
              title="Generado a partir de un movimiento periódico"
              subtitle="Para dejar de generarlo, edita el movimiento original."
              leading={<AppText style={{ fontSize: 20 }}>🔁</AppText>}
            />
          </Section>
        ) : null}

        {tx.note ? (
          <Section header="Nota" separatorInset={16}>
            <View style={styles.noteRow}>
              <AppText selectable>{tx.note}</AppText>
            </View>
          </Section>
        ) : null}

        <Section
          header="Historial"
          separatorInset={16}
          footer={creatorSentence ?? undefined}
        >
          <Row title="Creado" value={stampText(tx.createdAt)} subtitle={creator?.name ?? 'Alguien'} />
          {edited && editor ? <Row title="Editado" value={stampText(tx.updatedAt)} subtitle={editor.name} /> : null}
        </Section>
      </ScrollScreen>
    </>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm, paddingHorizontal: spacing.lg },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  sentence: { marginHorizontal: SCREEN_MARGIN + spacing.lg, marginTop: spacing.lg },
  noteRow: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
});
