// Device-local persistence (AsyncStorage): my groups, who I am in each one, the last
// snapshot of each group (offline reading), the server URL, the offline queue and the
// notification preference. Every call is safe: storage errors are swallowed and reads fall
// back to defaults.
//
// Snapshots are keyed by the token the user opened (the list entry / route param), not by
// `snapshot.group.id`: with a read-only link the server answers group.id === read token, but
// the entry must keep working when the user later joins with the edit link.

import AsyncStorage from '@react-native-async-storage/async-storage';

import type { GroupSnapshot } from './domain';
import type { OutboxOp } from './outbox';

const KEYS = {
  groups: 'cuadra:groups',
  me: 'cuadra:me',
  server: 'cuadra:server',
  outbox: 'cuadra:outbox',
  notifications: 'cuadra:notifications',
  pushToken: 'cuadra:pushToken',
  snapshot: (gid: string) => `cuadra:snapshot:${gid}`,
};

async function readJson<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

async function writeJson(key: string, value: unknown): Promise<void> {
  try {
    await AsyncStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Best effort: the app keeps working with in-memory state.
  }
}

export interface PersistedState {
  groupIds: string[];
  /** groupId -> memberId I am in that group ('' = just looking). */
  me: Record<string, string>;
  serverUrl: string | null;
  /** Keyed by the token the user opened (see the note above). */
  snapshots: Record<string, GroupSnapshot>;
}

export async function loadState(): Promise<PersistedState> {
  const groupIds = await readJson<string[]>(KEYS.groups, []);
  const me = await readJson<Record<string, string>>(KEYS.me, {});
  const serverUrl = await readJson<string | null>(KEYS.server, null);
  const snapshots: Record<string, GroupSnapshot> = {};
  for (const gid of groupIds) {
    const snap = await readJson<GroupSnapshot | null>(KEYS.snapshot(gid), null);
    if (snap) snapshots[gid] = snap;
  }
  return { groupIds, me, serverUrl, snapshots };
}

export const saveGroupIds = (ids: string[]) => writeJson(KEYS.groups, ids);
export const saveMe = (me: Record<string, string>) => writeJson(KEYS.me, me);
export const saveServerUrl = (url: string | null) => writeJson(KEYS.server, url);
export const saveSnapshot = (gid: string, snap: GroupSnapshot) => writeJson(KEYS.snapshot(gid), snap);
export async function removeSnapshot(gid: string): Promise<void> {
  try {
    await AsyncStorage.removeItem(KEYS.snapshot(gid));
  } catch {
    // ignore
  }
}

/** Offline queue of transaction changes (see outbox.ts). */
export const loadOutbox = () => readJson<OutboxOp[]>(KEYS.outbox, []);
export const saveOutbox = (ops: OutboxOp[]) => writeJson(KEYS.outbox, ops);

/** Push notifications preference (default off: permission is only asked when turning on). */
export async function loadNotificationsEnabled(): Promise<boolean> {
  return (await readJson<boolean>(KEYS.notifications, false)) === true;
}
export const saveNotificationsEnabled = (enabled: boolean) =>
  writeJson(KEYS.notifications, enabled === true);

/** Expo push token of this device, so it can be unregistered after a restart. */
export async function loadPushToken(): Promise<string | null> {
  const token = await readJson<string | null>(KEYS.pushToken, null);
  return typeof token === 'string' && token !== '' ? token : null;
}
export const savePushToken = (token: string | null) => writeJson(KEYS.pushToken, token);
