// "Bandeja de tickets": the tickets captured from the group screen that are not an expense
// yet. Tap one to file it as a movement (the editor opens prefilled); long press for the
// extra actions (check it at the AEAT, see the photo, discard). Pull to refresh.

import { Image } from 'expo-image';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Platform, Pressable, RefreshControl, StyleSheet, View } from 'react-native';

import { relativeTime } from '@/components/group/helpers';
import { AppText, EmptyState, HeaderButton, Icon, Section, ScrollScreen } from '@/components/ui';
import { presentActions } from '@/components/ui/ActionSheet';
import { ApiError } from '@/lib/api';
import { longDate } from '@/lib/dates';
import { formatMoney, type Ticket } from '@/lib/domain';
import { haptics } from '@/lib/haptics';
import { useGroup } from '@/lib/store';
import { radius, spacing, useTheme } from '@/theme';

/** Route params arrive as a string, or as an array when the URL repeats them. */
function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

function ticketName(ticket: Ticket): string {
  return ticket.merchant.trim() || ticket.suggestion?.title || 'Ticket sin nombre';
}

export default function TicketsScreen() {
  const { colors } = useTheme();
  const params = useLocalSearchParams<{ gid?: string | string[] }>();
  const gid = first(params.gid);
  const {
    group,
    tickets,
    loading,
    offline,
    error,
    canEditOnline,
    refresh,
    refreshTickets,
    discardTicket,
    attachmentUrl,
  } = useGroup(gid);
  const [refreshing, setRefreshing] = useState(false);

  const memberName = useCallback(
    (memberId: string | null): string => {
      if (!memberId) return '';
      return group?.members.find((member) => member.id === memberId)?.name ?? '';
    },
    [group],
  );

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.allSettled([refresh(), refreshTickets()]);
    } finally {
      setRefreshing(false);
    }
  }, [refresh, refreshTickets]);

  const openEditor = useCallback(
    (ticket: Ticket) => {
      haptics.selection();
      router.push(`/g/${gid}/tx/new?ticket=${ticket.id}`);
    },
    [gid],
  );

  const confirmDiscard = useCallback(
    (ticket: Ticket) => {
      if (!canEditOnline) {
        haptics.error();
        Alert.alert(
          'No se puede descartar',
          offline
            ? 'Necesitas conexión para descartar el ticket.'
            : 'Este enlace es de solo lectura o el grupo está archivado.',
        );
        return;
      }
      haptics.warning();
      Alert.alert(
        `¿Descartar «${ticketName(ticket)}»?`,
        'El ticket saldrá de la bandeja para todos. La foto se queda en el grupo, pero no se apuntará como gasto.',
        [
          { text: 'Cancelar', style: 'cancel' },
          {
            text: 'Descartar',
            style: 'destructive',
            onPress: () => {
              void discardTicket(ticket.id)
                .then(() => haptics.success())
                .catch((failure: unknown) => {
                  haptics.error();
                  Alert.alert(
                    'No se pudo descartar el ticket',
                    failure instanceof ApiError ? failure.message : 'Vuelve a intentarlo en un momento.',
                  );
                });
            },
          },
        ],
      );
    },
    [canEditOnline, discardTicket, offline],
  );

  const ticketActions = useCallback(
    (ticket: Ticket) => {
      const actions = [
        { label: 'Apuntar', onPress: () => openEditor(ticket) },
        ...(ticket.attachmentId
          ? [
              {
                label: 'Ver ticket',
                onPress: () => router.push(`/g/${gid}/receipt/${ticket.attachmentId}`),
              },
            ]
          : []),
        ...(ticket.qr?.verifiable
          ? [
              {
                label: 'Comprobar en Hacienda',
                onPress: () => {
                  if (!ticket.qr) return;
                  void Linking.openURL(ticket.qr.url).catch(() =>
                    Alert.alert('No se pudo abrir Hacienda', 'Copia el número del ticket y búscalo en la web de la AEAT.'),
                  );
                },
              },
            ]
          : []),
        { label: 'Descartar', destructive: true, onPress: () => confirmDiscard(ticket) },
      ];
      presentActions({
        title: ticketName(ticket),
        message: ticket.amount === null ? 'Sin importe' : formatMoney(ticket.amount, ticket.currency),
        actions,
      });
    },
    [confirmDiscard, gid, openEditor],
  );

  const header = (
    <Stack.Screen
      options={{
        title: 'Bandeja de tickets',
        headerRight: () => (
          <HeaderButton
            title="Escanear ticket"
            icon={{ ios: 'qrcode.viewfinder', android: 'qr_code_scanner' }}
            onPress={() => router.push(`/g/${gid}/ticket-scan`)}
          />
        ),
      }}
    />
  );

  if (!gid) {
    return (
      <View style={[styles.center, { backgroundColor: colors.background }]}>
        <EmptyState emoji="🕳️" title="Este grupo no existe o el enlace no es válido" />
      </View>
    );
  }

  return (
    <>
      {header}
      <ScrollScreen
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={colors.tint} />}
        contentContainerStyle={styles.content}
      >
        {tickets.length === 0 ? (
          loading || refreshing ? (
            <View style={styles.center}>
              <ActivityIndicator color={colors.tint} accessibilityLabel="Cargando tickets" />
            </View>
          ) : (
            <EmptyState
              emoji="📥"
              title="No hay tickets pendientes"
              message={
                'Apunta un ticket con el QR de Hacienda o con una foto y quedará aquí hasta que alguien diga quién pagó y para quién. Claude también puede apuntarlos desde el MCP.' +
                (error !== null || offline ? '\n\nNo se pudo actualizar: comprueba la conexión.' : '')
              }
            />
          )
        ) : (
          <Section
            header={`${tickets.length} ${tickets.length === 1 ? 'ticket' : 'tickets'} por apuntar`}
            separatorInset={76}
            footer="Toca un ticket para apuntarlo como movimiento. Mantenlo pulsado para ver la foto o descartarlo."
          >
            {tickets.map((ticket) => {
              const name = ticketName(ticket);
              const amount = ticket.amount === null ? 'Sin importe' : formatMoney(ticket.amount, ticket.currency);
              const date = ticket.date === null ? 'Sin fecha' : longDate(ticket.date);
              const author = memberName(ticket.createdBy);
              const meta = [date, ticket.qr ? `NIF ${ticket.qr.nif}` : 'Sin QR', relativeTime(ticket.createdAt)];
              if (author !== '') meta.push(`lo subió ${author}`);
              return (
                <Pressable
                  key={ticket.id}
                  onPress={() => openEditor(ticket)}
                  onLongPress={() => ticketActions(ticket)}
                  accessibilityRole="button"
                  accessibilityLabel={`${name}, ${amount}, ${date}`}
                  accessibilityHint="Toca para apuntarlo como movimiento; mantén pulsado para más opciones"
                  android_ripple={{ color: colors.fill }}
                  style={({ pressed }) => [
                    styles.row,
                    pressed && Platform.OS !== 'android' ? { backgroundColor: colors.fill } : null,
                  ]}
                >
                  {ticket.attachmentId ? (
                    <Image
                      source={{ uri: attachmentUrl(ticket.attachmentId) }}
                      style={styles.thumb}
                      contentFit="cover"
                      transition={150}
                    />
                  ) : (
                    <View style={[styles.thumb, styles.thumbEmpty, { backgroundColor: colors.fill }]}>
                      <Icon ios="doc.text.viewfinder" android="document_scanner" size={22} color={colors.secondaryLabel} />
                    </View>
                  )}
                  <View style={styles.text}>
                    <View style={styles.topLine}>
                      <AppText numberOfLines={1} style={styles.flex}>
                        {name}
                      </AppText>
                      <AppText tabular color={ticket.amount === null ? 'secondary' : 'label'}>
                        {amount}
                      </AppText>
                    </View>
                    <AppText variant="subheadline" color="secondary" numberOfLines={2}>
                      {meta.join(' · ')}
                    </AppText>
                  </View>
                  <Icon ios="chevron.right" android="chevron_right" size={14} color={colors.tertiaryLabel} />
                </Pressable>
              );
            })}
          </Section>
        )}
      </ScrollScreen>
    </>
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: spacing.xxl, gap: spacing.sm },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: spacing.xxl * 2 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    minHeight: 64,
  },
  thumb: { width: 48, height: 48, borderRadius: radius.sm },
  thumbEmpty: { alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, gap: 2 },
  topLine: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  flex: { flex: 1 },
});
