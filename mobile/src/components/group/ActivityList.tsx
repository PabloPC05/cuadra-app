// The group history ("Actividad"): who did what and when, with an icon per kind. The list
// is paginated by the server (newest first); the screen pushes older pages on scroll.

import { memo, type ReactNode } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Platform,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
} from 'react-native';

import { AppText, Avatar, EmptyState, Icon, type IconProps } from '@/components/ui';
import type { Activity, ActivityKind, Member } from '@/lib/domain';
import { radius, SCREEN_MARGIN, spacing, useTheme } from '@/theme';

import { relativeTime } from './helpers';

const KIND_ICONS: Record<ActivityKind, Pick<IconProps, 'ios' | 'android'>> = {
  'group.create': { ios: 'person.3', android: 'groups' },
  'group.update': { ios: 'gearshape', android: 'settings' },
  'group.archive': { ios: 'archivebox', android: 'archive' },
  'group.restore': { ios: 'arrow.uturn.left', android: 'undo' },
  'member.add': { ios: 'person.badge.plus', android: 'person_add' },
  'member.update': { ios: 'pencil', android: 'edit' },
  'member.delete': { ios: 'person.badge.minus', android: 'person_remove' },
  'tx.create': { ios: 'plus.circle', android: 'add_circle' },
  'tx.update': { ios: 'pencil', android: 'edit' },
  'tx.delete': { ios: 'trash', android: 'delete' },
  'tx.recurring': { ios: 'repeat', android: 'repeat' },
  nudge: { ios: 'bell', android: 'notifications' },
  'ticket.add': { ios: 'qrcode.viewfinder', android: 'qr_code_scanner' },
  'ticket.resolve': { ios: 'tray.and.arrow.up', android: 'move_to_inbox' },
  'ticket.discard': { ios: 'trash', android: 'delete' },
  'chat.message': { ios: 'bubble.left.and.text.bubble.right', android: 'chat' },
};

const UNKNOWN_AUTHOR: Pick<IconProps, 'ios' | 'android'> = { ios: 'sparkles', android: 'auto_awesome' };

export interface ActivityListProps {
  items: Activity[];
  /** Members of the group, to show who did each thing. */
  members: Member[];
  header?: ReactNode;
  /** First page still loading. */
  loading: boolean;
  loadingMore: boolean;
  refreshing: boolean;
  error: string | null;
  onRefresh: () => void;
  onEndReached: () => void;
  /** True when the entry points at a movement that still exists. */
  isOpenable: (entry: Activity) => boolean;
  onOpen: (entry: Activity) => void;
}

export function ActivityList({
  items,
  members,
  header,
  loading,
  loadingMore,
  refreshing,
  error,
  onRefresh,
  onEndReached,
  isOpenable,
  onOpen,
}: ActivityListProps) {
  const { colors } = useTheme();
  const byId = new Map(members.map((member) => [member.id, member]));

  if (loading && items.length === 0) {
    return (
      <View style={[styles.center, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.tint} accessibilityLabel="Cargando la actividad" />
      </View>
    );
  }

  return (
    <FlatList
      data={items}
      keyExtractor={(entry) => entry.id}
      renderItem={({ item }) => (
        <ActivityRow
          entry={item}
          author={item.authorId === null ? null : byId.get(item.authorId) ?? null}
          openable={isOpenable(item)}
          onOpen={onOpen}
        />
      )}
      ListHeaderComponent={
        <View>
          {header}
          {error ? (
            <AppText variant="footnote" color="warning" style={styles.error}>
              {error}
            </AppText>
          ) : null}
        </View>
      }
      ListEmptyComponent={
        error ? (
          <EmptyState emoji="📡" title="No se pudo cargar la actividad" message={error} />
        ) : (
          <EmptyState
            emoji="🕰️"
            title="Sin actividad todavía"
            message="Aquí verás quién añadió, editó o borró cada movimiento."
          />
        )
      }
      ListFooterComponent={
        loadingMore ? (
          <ActivityIndicator color={colors.tint} style={styles.footer} accessibilityLabel="Cargando más" />
        ) : (
          <View style={styles.footerSpace} />
        )
      }
      onEndReached={onEndReached}
      onEndReachedThreshold={0.4}
      contentInsetAdjustmentBehavior="automatic"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.tint} />}
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={styles.content}
    />
  );
}

interface ActivityRowProps {
  entry: Activity;
  author: Member | null;
  openable: boolean;
  onOpen: (entry: Activity) => void;
}

const ActivityRow = memo(function ActivityRow({ entry, author, openable, onOpen }: ActivityRowProps) {
  const { colors } = useTheme();
  // Unknown author: someone without "who are you" or an external tool. Only recurring
  // copies are made by Cuadra itself.
  const who = author?.name ?? (entry.kind === 'tx.recurring' ? 'Cuadra' : 'Alguien');
  const when = relativeTime(entry.at);
  const icon = KIND_ICONS[entry.kind] ?? UNKNOWN_AUTHOR;
  const label = `${who} ${entry.summary}, ${when}`;

  const body = (
    <View style={styles.row}>
      <View style={styles.leading}>
        {author ? (
          <Avatar member={author} size={32} />
        ) : (
          <View style={[styles.system, { backgroundColor: colors.cardElevated }]}>
            <Icon {...UNKNOWN_AUTHOR} size={16} color={colors.secondaryLabel} />
          </View>
        )}
      </View>
      <View style={styles.text}>
        <AppText numberOfLines={3}>
          <AppText weight="600">{who}</AppText>
          {` ${entry.summary}`}
        </AppText>
        <AppText variant="caption1" color="secondary" numberOfLines={1}>
          {when}
        </AppText>
      </View>
      <Icon {...icon} size={16} color={colors.tertiaryLabel} />
    </View>
  );

  if (!openable) {
    return (
      <View accessibilityLabel={label} accessible style={styles.wrap}>
        <View style={[styles.card, { backgroundColor: colors.card }]}>{body}</View>
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      <View style={[styles.card, { backgroundColor: colors.card, overflow: 'hidden' }]}>
        <Pressable
          onPress={() => onOpen(entry)}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint="Abre el movimiento"
          android_ripple={{ color: colors.fill }}
          style={({ pressed }) => (pressed && Platform.OS !== 'android' ? { backgroundColor: colors.fill } : null)}
        >
          {body}
        </Pressable>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  content: { paddingBottom: spacing.xxl * 2 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  wrap: { marginHorizontal: SCREEN_MARGIN, marginTop: spacing.md },
  card: { borderRadius: radius.md },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    minHeight: 60,
  },
  leading: { alignItems: 'center', justifyContent: 'center' },
  system: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, gap: 2 },
  error: { marginHorizontal: SCREEN_MARGIN + spacing.lg, marginTop: spacing.md },
  footer: { paddingVertical: spacing.xl },
  footerSpace: { height: spacing.xxl },
});
