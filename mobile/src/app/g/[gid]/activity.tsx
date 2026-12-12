// Group history ("Actividad"): who added, edited or deleted what, newest first. The server
// paginates it; scrolling to the bottom loads the next page, pulling down reloads it.

import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { ActivityList } from '@/components/group/ActivityList';
import { EmptyState } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { type Activity } from '@/lib/domain';
import { useGroup } from '@/lib/store';

export default function ActivityScreen() {
  const params = useLocalSearchParams<{ gid: string | string[] }>();
  const rawGid = params.gid;
  const gid = Array.isArray(rawGid) ? rawGid[0] ?? '' : rawGid ?? '';
  const groupState = useGroup(gid);

  const [items, setItems] = useState<Activity[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The store recreates the action on every render, so it is read through a ref to keep the
  // effects below from re-running on each refresh of the group.
  const loadActivity = useRef(groupState.loadActivity);
  loadActivity.current = groupState.loadActivity;

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const first = useCallback(async () => {
    if (!gid) return;
    setLoading(true);
    setError(null);
    try {
      const page = await loadActivity.current();
      if (!mounted.current) return;
      setItems(page.items);
      setNext(page.next);
    } catch (e) {
      if (!mounted.current) return;
      setError(e instanceof ApiError ? e.message : 'No se pudo cargar la actividad.');
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [gid]);

  useEffect(() => {
    void first();
  }, [first]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const page = await loadActivity.current();
      if (!mounted.current) return;
      setItems(page.items);
      setNext(page.next);
      setError(null);
    } catch (e) {
      if (!mounted.current) return;
      setError(e instanceof ApiError ? e.message : 'No se pudo cargar la actividad.');
    } finally {
      if (mounted.current) setRefreshing(false);
    }
  }, []);

  const loadMore = useCallback(async () => {
    if (next === null || loading || loadingMore || refreshing) return;
    setLoadingMore(true);
    try {
      const page = await loadActivity.current(next);
      if (!mounted.current) return;
      setItems((previous) => [...previous, ...page.items]);
      setNext(page.next);
    } catch {
      // Keep what we already have; the next scroll tries again.
    } finally {
      if (mounted.current) setLoadingMore(false);
    }
  }, [loading, loadingMore, next, refreshing]);

  const transactions = groupState.transactions;
  const existing = useMemo(() => new Set(transactions.map((tx) => tx.id)), [transactions]);

  const isOpenable = useCallback(
    (entry: Activity) =>
      entry.kind.startsWith('tx.') && entry.targetId !== null && existing.has(entry.targetId),
    [existing],
  );

  const open = useCallback(
    (entry: Activity) => {
      if (entry.targetId === null || !existing.has(entry.targetId)) return;
      router.push(`/g/${gid}/t/${entry.targetId}`);
    },
    [existing, gid],
  );

  if (!gid) {
    return (
      <>
        <Stack.Screen options={{ title: 'Actividad' }} />
        <EmptyState emoji="🕳️" title="Este grupo no existe o el enlace no es válido" />
      </>
    );
  }

  return (
    <>
      <Stack.Screen options={{ title: 'Actividad' }} />
      <ActivityList
        items={items}
        members={groupState.group?.members ?? []}
        loading={loading}
        loadingMore={loadingMore}
        refreshing={refreshing}
        error={error}
        onRefresh={() => void refresh()}
        onEndReached={() => void loadMore()}
        isOpenable={isOpenable}
        onOpen={open}
      />
    </>
  );
}
