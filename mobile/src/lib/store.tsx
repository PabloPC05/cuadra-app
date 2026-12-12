// App-wide state: my groups and their latest snapshots, who I am in each group and the
// server URL. Screens use `useStore()` for the list and `useGroup(gid)` for one group.
//
// Sync model: the server is the source of truth. Every mutation calls the API and then
// refetches the snapshot. While a group screen is focused it is refreshed every few
// seconds and whenever the app comes back to the foreground, so changes made by friends
// show up live. The last snapshot is cached on the device for offline reading.
//
// Offline: transaction creates/edits/deletes that fail with a network error are queued in
// the outbox (outbox.ts) and applied optimistically on top of the cached snapshot, so the
// screen shows them right away with a "pendiente" marker (`pendingIds`). Group and member
// settings need the server, so they stay disabled while offline (`canEditOnline`).

import { useFocusEffect } from 'expo-router';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { ApiError, createApi, type Api } from './api';
import { loadChatSeen, saveChatSeen } from './chatReads';
import { defaultServerUrl, stripSlash } from './config';
import {
  activeTransactions,
  categoriesFor,
  computeBalances,
  settlementPlan,
  todayISO,
  whoPaysNext,
  type Access,
  type ActivityPage,
  type Attachment,
  type Balance,
  type Category,
  type ChatMessage,
  type CreateGroupBody,
  type CreateTicketBody,
  type Debt,
  type Group,
  type GroupSnapshot,
  type Member,
  type NudgeBody,
  type RatesTable,
  type Ticket,
  type Transaction,
  type TransactionInput,
  type UpdateGroupBody,
  type UpdateMemberBody,
} from './domain';
import { createNotifications, type NotificationsController } from './notifications';
import { createOutbox, LOCAL_ID_PREFIX, type Outbox, type OutboxOp } from './outbox';
import * as storage from './storage';

export interface GroupState {
  snapshot: GroupSnapshot | null;
  loading: boolean;
  /** Last error message (Spanish), null when the last refresh worked. */
  error: string | null;
  /** True when the last refresh could not reach the server (showing cached data). */
  offline: boolean;
  /** True when the server answered 404: the group was deleted or the link is wrong. */
  notFound: boolean;
}

const EMPTY_GROUP: GroupState = { snapshot: null, loading: false, error: null, offline: false, notFound: false };
const NO_TRANSACTIONS: Transaction[] = [];
const NO_TICKETS: Ticket[] = [];
const RATES_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * A ticket that was filed from a movement but whose PATCH never reached the server
 * (the movement was saved while offline). Kept in AsyncStorage and retried after any
 * successful refresh, like the transaction outbox.
 */
interface TicketResolution {
  gid: string;
  tid: string;
  transactionId: string;
}

const TICKET_RESOLUTIONS_KEY = 'cuadra:ticketResolutions';

async function loadTicketResolutions(): Promise<TicketResolution[]> {
  try {
    const raw = await AsyncStorage.getItem(TICKET_RESOLUTIONS_KEY);
    const parsed = raw === null ? [] : (JSON.parse(raw) as unknown);
    return Array.isArray(parsed) ? (parsed as TicketResolution[]) : [];
  } catch {
    return [];
  }
}

async function saveTicketResolutions(list: TicketResolution[]): Promise<void> {
  try {
    await AsyncStorage.setItem(TICKET_RESOLUTIONS_KEY, JSON.stringify(list));
  } catch {
    // Best effort: the ticket stays pending in the inbox, which is recoverable by hand.
  }
}

/** "local-xxxxxxxx": id of a transaction that only exists on this device. */
function newLocalId(): string {
  return `${LOCAL_ID_PREFIX}${Math.random().toString(36).slice(2, 10)}`;
}

/** A Transaction for a change that is still in the offline queue. */
function optimisticTransaction(
  gid: string,
  id: string,
  input: TransactionInput,
  at: string,
  authorId: string | null,
): Transaction {
  return {
    ...input,
    id,
    groupId: gid,
    recurringFrom: null,
    createdBy: authorId,
    updatedBy: null,
    createdAt: at,
    updatedAt: at,
  };
}

/**
 * The snapshot transactions with the queued changes on top: creates appended, updates
 * replaced, deletes removed, and the result ordered like the server (newest date first,
 * ties newest createdAt first) so a new expense appears where it will live in the list.
 */
function withQueuedOps(
  base: Transaction[],
  ops: OutboxOp[],
  gid: string,
  authorId: string | null,
): Transaction[] {
  if (ops.length === 0) return base;
  const list = base.slice();
  for (const op of ops) {
    const at = op.at ?? new Date().toISOString();
    if (op.kind === 'create') {
      if (!list.some((tx) => tx.id === op.localId)) {
        list.push(optimisticTransaction(gid, op.localId, op.input, at, authorId));
      }
      continue;
    }
    if (op.kind === 'update') {
      const index = list.findIndex((tx) => tx.id === op.tid);
      const updated = { ...op.input, updatedAt: at };
      if (index >= 0) list[index] = { ...list[index], ...updated };
      else list.push(optimisticTransaction(gid, op.tid, op.input, at, authorId));
      continue;
    }
    // delete
    const index = list.findIndex((tx) => tx.id === op.tid);
    if (index >= 0) list.splice(index, 1);
  }
  list.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
  return list;
}

function isNetworkError(error: unknown): boolean {
  return error instanceof ApiError && error.network;
}

interface StoreValue {
  /** False until persisted state has been loaded. Render a blank screen until then. */
  ready: boolean;
  /** URL of a member photo (attachment id) from any of my groups, or null if unknown. */
  photoUrl: (attachmentId: string) => string | null;
  serverUrl: string;
  /** Pass null to go back to the default URL. Refreshes every group with the new server. */
  setServerUrl: (url: string | null) => Promise<void>;
  api: Api;
  groupIds: string[];
  groups: Record<string, GroupState>;
  /** groupId -> my memberId ('' = only looking, missing = not asked yet). */
  me: Record<string, string>;
  setMe: (gid: string, memberId: string) => void;
  refresh: (gid: string) => Promise<void>;
  refreshAll: () => Promise<void>;
  /** When the last successful refresh finished (Date.now() ms); null before the first one. */
  lastRefreshAt: number | null;
  /** Creates the group on the server, adds it to my list and sets me = first member. */
  createGroup: (body: CreateGroupBody) => Promise<GroupSnapshot>;
  /** Adds an existing group (from a link or id) to my list. Throws ApiError if unknown. */
  joinGroup: (gid: string) => Promise<GroupSnapshot>;
  /** Removes the group from this device only. */
  forgetGroup: (gid: string) => void;
  /** Runs an API call for a group and refreshes it afterwards. Errors are re-thrown. */
  mutate: <T>(gid: string, fn: (api: Api) => Promise<T>) => Promise<T>;
  /** Live exchange rates for a base currency (cached 6 h; null if unavailable). */
  getRates: (base: string) => Promise<RatesTable | null>;
  /** Pending tickets of each group ("Bandeja de tickets"), refreshed with the snapshot. */
  tickets: Record<string, Ticket[]>;
  /** Re-reads the inbox of a group (pending tickets). */
  refreshTickets: (gid: string) => Promise<void>;
  /** Adds a ticket to the inbox; the server reads `qrText` when given. Throws ApiError. */
  createTicket: (gid: string, body: CreateTicketBody) => Promise<Ticket>;
  /**
   * Files a ticket as the movement that resolved it. A network error keeps it queued on
   * the device and it is retried after the next successful refresh.
   */
  resolveTicket: (gid: string, tid: string, transactionId: string) => Promise<void>;
  /** Throws the ticket away (status "discarded"). */
  discardTicket: (gid: string, tid: string) => Promise<void>;
  /** Offline queue of transaction changes made without connection (see outbox.ts). */
  outbox: Outbox;
  /** Bumped whenever the offline queue changes: use it as a memo dependency. */
  outboxRevision: number;
  /** A queued change the server rejected (Spanish). Show it once, then clearOutboxError(). */
  lastOutboxError: string | null;
  clearOutboxError: () => void;
  /** Push notifications for my groups (see notifications.ts). */
  notifications: NotificationsController;
  /** Whether push notifications are on (re-renders when they change). */
  notificationsEnabled: boolean;
  /** Why they could not be turned on (Spanish), or null. */
  notificationsReason: string | null;
}

const StoreContext = createContext<StoreValue | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [savedServerUrl, setSavedServerUrl] = useState<string | null>(null);
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [groups, setGroups] = useState<Record<string, GroupState>>({});
  const [me, setMeState] = useState<Record<string, string>>({});
  const [lastRefreshAt, setLastRefreshAt] = useState<number | null>(null);
  const [lastOutboxError, setLastOutboxError] = useState<string | null>(null);
  const [outboxRevision, setOutboxRevision] = useState(0);
  const [notificationsRevision, setNotificationsRevision] = useState(0);
  /** Pending tickets per group, keyed by the token the user opened. */
  const [tickets, setTickets] = useState<Record<string, Ticket[]>>({});
  // group version the inbox of that group was fetched for: it is only re-read when the
  // version changes, so the live refresh does not double the requests for nothing.
  const lastTicketVersion = useRef<Record<string, number>>({});
  /** Ticket resolutions the server has not accepted yet (see TicketResolution). */
  const resolutions = useRef<TicketResolution[]>([]);

  const serverUrl = savedServerUrl ?? defaultServerUrl();
  const meRef = useRef(me);
  meRef.current = me;
  const api = useMemo(
    () => createApi(serverUrl, { authorFor: (gid) => meRef.current[gid] || undefined }),
    [serverUrl],
  );
  const apiRef = useRef(api);
  apiRef.current = api;
  const groupIdsRef = useRef(groupIds);
  groupIdsRef.current = groupIds;
  const refreshRef = useRef<(gid: string) => Promise<void>>(async () => undefined);

  // Offline queue and push notifications live in their own modules; they get what they
  // need through these callbacks, so the store stays the single source of truth.
  const outbox = useMemo(
    () =>
      createOutbox({
        getApi: () => apiRef.current,
        refresh: (gid) => refreshRef.current(gid),
        onConflict: (message) => setLastOutboxError(message),
      }),
    [],
  );
  const notifications = useMemo(
    () =>
      createNotifications({
        getApi: () => apiRef.current,
        getGroupIds: () => groupIdsRef.current,
        getMe: () => meRef.current,
      }),
    [],
  );
  const notificationsRef = useRef(notifications);
  notificationsRef.current = notifications;

  useEffect(() => {
    let cancelled = false;
    void storage.loadState().then((state) => {
      if (cancelled) return;
      setGroupIds(state.groupIds);
      groupIdsRef.current = state.groupIds;
      setMeState(state.me);
      meRef.current = state.me;
      setSavedServerUrl(state.serverUrl);
      const initial: Record<string, GroupState> = {};
      for (const gid of state.groupIds) {
        initial[gid] = { ...EMPTY_GROUP, snapshot: state.snapshots[gid] ?? null };
      }
      setGroups(initial);
      setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // The queue and the notification preference re-render the store when they change.
  useEffect(() => {
    const unsubscribe = outbox.subscribe(() => setOutboxRevision((value) => value + 1));
    setOutboxRevision((value) => value + 1);
    return unsubscribe;
  }, [outbox]);

  useEffect(() => {
    const unsubscribe = notifications.subscribe(() => setNotificationsRevision((value) => value + 1));
    setNotificationsRevision((value) => value + 1);
    return unsubscribe;
  }, [notifications]);

  // Ticket resolutions that never reached the server in a previous session.
  useEffect(() => {
    void loadTicketResolutions().then((list) => {
      resolutions.current = [...list, ...resolutions.current];
    });
  }, []);

  // Foreground handler and tap listeners, once my groups are loaded: a tap opens
  // /g/<id>, so the entry has to exist already.
  useEffect(() => {
    if (!ready) return;
    notifications.start();
  }, [ready, notifications]);

  // Register this device in every group again when I change member or join/create a group.
  useEffect(() => {
    if (!ready) return;
    void notifications.registerAll();
  }, [ready, me, groupIds, notifications]);

  const patchGroup = useCallback((gid: string, patch: Partial<GroupState>) => {
    setGroups((prev) => ({ ...prev, [gid]: { ...(prev[gid] ?? EMPTY_GROUP), ...patch } }));
  }, []);

  /** Reads the pending tickets of a group. A failure never breaks the group screen. */
  const loadTickets = useCallback(async (gid: string, client?: Api) => {
    try {
      const list = await (client ?? apiRef.current).listTickets(gid, 'pending');
      setTickets((prev) => ({ ...prev, [gid]: list }));
    } catch {
      // The inbox is extra information: the screen keeps whatever it had.
    }
  }, []);

  /** Sends the ticket resolutions that were waiting (after a refresh, i.e. we are online). */
  const flushTicketResolutions = useCallback(async () => {
    if (resolutions.current.length === 0) return;
    const waiting: TicketResolution[] = [];
    const touched = new Set<string>();
    for (const item of resolutions.current) {
      try {
        await apiRef.current.updateTicket(item.gid, item.tid, { status: 'done', transactionId: item.transactionId });
        touched.add(item.gid);
      } catch (e) {
        const err = e instanceof ApiError ? e : new ApiError(String(e), 0, [], true);
        // Offline or the server is unwell: keep it. A 4xx will never work: forget it.
        if (err.network || err.status === 0 || err.status >= 500) waiting.push(item);
      }
    }
    const changed = waiting.length !== resolutions.current.length;
    resolutions.current = waiting;
    if (changed) void saveTicketResolutions(waiting);
    for (const gid of touched) void loadTickets(gid);
  }, [loadTickets]);

  const resolveTicket = useCallback(
    async (gid: string, tid: string, transactionId: string): Promise<void> => {
      try {
        await apiRef.current.updateTicket(gid, tid, { status: 'done', transactionId });
      } catch (e) {
        const err = e instanceof ApiError ? e : new ApiError(String(e), 0, [], true);
        if (err.network || err.status === 0 || err.status >= 500) {
          // The movement is saved but the server did not hear about the ticket: retry later.
          resolutions.current = [...resolutions.current.filter((item) => item.tid !== tid), { gid, tid, transactionId }];
          void saveTicketResolutions(resolutions.current);
          return;
        }
        throw err;
      }
      await loadTickets(gid);
    },
    [loadTickets],
  );

  const createTicket = useCallback(
    async (gid: string, body: CreateTicketBody): Promise<Ticket> => {
      const ticket = await apiRef.current.createTicket(gid, body);
      await loadTickets(gid);
      return ticket;
    },
    [loadTickets],
  );

  const discardTicket = useCallback(
    async (gid: string, tid: string): Promise<void> => {
      await apiRef.current.updateTicket(gid, tid, { status: 'discarded' });
      await loadTickets(gid);
    },
    [loadTickets],
  );

  /** Stores a snapshot under the token the user opened (gid), which may be a read token. */
  const applySnapshot = useCallback(
    (gid: string, snapshot: GroupSnapshot, client?: Api) => {
      patchGroup(gid, { snapshot, loading: false, error: null, offline: false, notFound: false });
      setLastRefreshAt(Date.now());
      if (groupIdsRef.current.includes(gid)) void storage.saveSnapshot(gid, snapshot);
      // The inbox only changes with the group version, so one request per change is enough.
      if (lastTicketVersion.current[gid] !== snapshot.group.version) {
        lastTicketVersion.current[gid] = snapshot.group.version;
        void loadTickets(gid, client);
      }
    },
    [loadTickets, patchGroup],
  );

  const refreshWith = useCallback(
    async (client: Api, gid: string) => {
      patchGroup(gid, { loading: true });
      try {
        const snapshot = await client.getGroup(gid);
        applySnapshot(gid, snapshot, client);
        // Reachable again: send whatever is waiting in the offline queue, in order.
        void outbox.flush();
        void flushTicketResolutions();
      } catch (e) {
        const err = e instanceof ApiError ? e : new ApiError(String(e), 0, [], true);
        patchGroup(gid, {
          loading: false,
          error: err.message,
          offline: err.network,
          notFound: err.status === 404,
        });
      }
    },
    [applySnapshot, flushTicketResolutions, outbox, patchGroup],
  );

  const refresh = useCallback((gid: string) => refreshWith(apiRef.current, gid), [refreshWith]);
  refreshRef.current = refresh;

  const refreshAll = useCallback(async () => {
    await Promise.all(groupIdsRef.current.map((gid) => refreshRef.current(gid)));
  }, []);

  const addGroupId = useCallback((gid: string) => {
    setGroupIds((prev) => {
      if (prev.includes(gid)) return prev;
      const next = [gid, ...prev];
      groupIdsRef.current = next;
      void storage.saveGroupIds(next);
      return next;
    });
  }, []);

  const setMe = useCallback((gid: string, memberId: string) => {
    // Keep the ref in sync right away: the API author header and the push registration read it.
    meRef.current = { ...meRef.current, [gid]: memberId };
    setMeState((prev) => {
      const next = { ...prev, [gid]: memberId };
      void storage.saveMe(next);
      return next;
    });
  }, []);

  const createGroup = useCallback(
    async (body: CreateGroupBody) => {
      const snapshot = await apiRef.current.createGroup(body);
      const gid = snapshot.group.id;
      addGroupId(gid);
      applySnapshot(gid, snapshot);
      void storage.saveSnapshot(gid, snapshot);
      const first = snapshot.group.members[0];
      if (first) setMe(gid, first.id);
      void notificationsRef.current.registerGroup(gid);
      return snapshot;
    },
    [addGroupId, applySnapshot, setMe],
  );

  const joinGroup = useCallback(
    async (gid: string) => {
      const snapshot = await apiRef.current.getGroup(gid);
      addGroupId(gid);
      applySnapshot(gid, snapshot);
      void storage.saveSnapshot(gid, snapshot);
      void notificationsRef.current.registerGroup(gid);
      return snapshot;
    },
    [addGroupId, applySnapshot],
  );

  const forgetGroup = useCallback(
    (gid: string) => {
      setGroupIds((prev) => {
        const next = prev.filter((id) => id !== gid);
        groupIdsRef.current = next;
        void storage.saveGroupIds(next);
        return next;
      });
      setGroups((prev) => {
        const next = { ...prev };
        delete next[gid];
        return next;
      });
      void storage.removeSnapshot(gid);
      outbox.dropGroup(gid);
      setTickets((prev) => {
        if (!(gid in prev)) return prev;
        const next = { ...prev };
        delete next[gid];
        return next;
      });
      delete lastTicketVersion.current[gid];
      if (resolutions.current.some((item) => item.gid === gid)) {
        resolutions.current = resolutions.current.filter((item) => item.gid !== gid);
        void saveTicketResolutions(resolutions.current);
      }
      void notificationsRef.current.unregisterGroup(gid);
    },
    [outbox],
  );

  const mutate = useCallback(
    async <T,>(gid: string, fn: (api: Api) => Promise<T>): Promise<T> => {
      const result = await fn(apiRef.current);
      await refresh(gid);
      return result;
    },
    [refresh],
  );

  const ratesCache = useRef(new Map<string, { at: number; table: RatesTable }>());
  const getRates = useCallback(async (base: string) => {
    const hit = ratesCache.current.get(base);
    if (hit && Date.now() - hit.at < RATES_TTL_MS) return hit.table;
    try {
      const table = await apiRef.current.rates(base);
      ratesCache.current.set(base, { at: Date.now(), table });
      return table;
    } catch {
      return hit?.table ?? null;
    }
  }, []);

  const setServerUrl = useCallback(
    async (url: string | null) => {
      const clean = url ? stripSlash(url) : null;
      setSavedServerUrl(clean);
      await storage.saveServerUrl(clean);
      // Refresh every group against the new server now, without waiting for the re-render
      // that recreates `api` (and without leaving the list showing the old server's data).
      const nextApi = createApi(clean ?? defaultServerUrl(), {
        authorFor: (gid) => meRef.current[gid] || undefined,
      });
      await Promise.all(groupIdsRef.current.map((gid) => refreshWith(nextApi, gid)));
    },
    [refreshWith],
  );

  const clearOutboxError = useCallback(() => setLastOutboxError(null), []);

  // Member photo id -> the group token that can read it (photos live in their group).
  const photoGroup = useMemo(() => {
    const map = new Map<string, string>();
    for (const [gid, state] of Object.entries(groups)) {
      for (const member of state.snapshot?.group.members ?? []) if (member.photo) map.set(member.photo, gid);
    }
    return map;
  }, [groups]);
  const photoUrl = useCallback(
    (attachmentId: string) => {
      const gid = photoGroup.get(attachmentId);
      return gid ? api.attachmentUrl(gid, attachmentId) : null;
    },
    [photoGroup, api],
  );

  const value = useMemo<StoreValue>(
    () => ({
      ready,
      photoUrl,
      serverUrl,
      setServerUrl,
      api,
      groupIds,
      groups,
      me,
      setMe,
      refresh,
      refreshAll,
      lastRefreshAt,
      createGroup,
      joinGroup,
      forgetGroup,
      mutate,
      getRates,
      tickets,
      refreshTickets: loadTickets,
      createTicket,
      resolveTicket,
      discardTicket,
      outbox,
      outboxRevision,
      lastOutboxError,
      clearOutboxError,
      notifications,
      notificationsEnabled: notifications.enabled(),
      notificationsReason: notifications.reason(),
    }),
    [
      ready,
      photoUrl,
      serverUrl,
      setServerUrl,
      api,
      groupIds,
      groups,
      me,
      setMe,
      refresh,
      refreshAll,
      lastRefreshAt,
      createGroup,
      joinGroup,
      forgetGroup,
      mutate,
      getRates,
      tickets,
      loadTickets,
      createTicket,
      resolveTicket,
      discardTicket,
      outbox,
      outboxRevision,
      lastOutboxError,
      clearOutboxError,
      notifications,
      notificationsRevision,
    ],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreValue {
  const value = useContext(StoreContext);
  if (!value) throw new Error('useStore must be used inside <StoreProvider>');
  return value;
}

const LIVE_REFRESH_MS = 5000;

export interface UseGroupResult extends GroupState {
  group: Group | null;
  /** All transactions, including scheduled (future-dated) ones, queued changes and recurring templates. */
  transactions: Transaction[];
  /** Transactions that count today (activeTransactions): used for balances and stats. */
  active: Transaction[];
  /** Future-dated transactions ("Programados"), soonest first. */
  scheduled: Transaction[];
  /** 'edit' or 'read' (read-only link); null until loaded. */
  access: Access | null;
  readOnly: boolean;
  archived: boolean;
  /** My member id in this group: string, '' (just looking) or undefined (not chosen yet). */
  meId: string | undefined;
  meMember: Member | null;
  balances: Balance[];
  /** Suggested payments (settlementPlan: simplified or direct debts per group setting). */
  debts: Debt[];
  /** "Le toca pagar a…" member id, or null. */
  nextPayer: string | null;
  /** Built-in + custom categories for pickers. */
  categories: Category[];
  /**
   * Whether transaction changes are possible now: data loaded, not read-only, not archived.
   * Being offline does NOT disable it: addTransaction/updateTransaction/deleteTransaction
   * queue the change in the outbox and it shows immediately (see `pendingIds`).
   */
  canEdit: boolean;
  /**
   * Stricter than canEdit: also requires the server. Use it for group/member settings,
   * sharing links, archiving and anything else that cannot wait in the offline queue.
   */
  canEditOnline: boolean;
  /** Changes waiting in the offline queue for this group. */
  pending: number;
  /**
   * Ids of transactions with a queued change (optimistic ones start with "local-").
   * Use `pendingIds.has(tx.id)` to draw the "pendiente" clock.
   */
  pendingIds: Set<string>;
  refresh: () => Promise<void>;
  setMe: (memberId: string) => void;
  addTransaction: (input: TransactionInput) => Promise<Transaction>;
  updateTransaction: (tid: string, input: TransactionInput) => Promise<Transaction>;
  deleteTransaction: (tid: string) => Promise<void>;
  updateGroup: (patch: UpdateGroupBody) => Promise<Group>;
  addMember: (name: string) => Promise<Member>;
  updateMember: (mid: string, patch: UpdateMemberBody) => Promise<Member>;
  deleteMember: (mid: string) => Promise<void>;
  /** Deletes the group on the server for everybody and forgets it locally. */
  deleteGroup: () => Promise<void>;
  /** Page of the history ("Actividad"), newest first. */
  loadActivity: (before?: string) => Promise<ActivityPage>;
  uploadAttachment: (uri: string, contentType: string) => Promise<Attachment>;
  attachmentUrl: (aid: string) => string;
  nudge: (body: NudgeBody) => Promise<void>;
  getRates: (base: string) => Promise<RatesTable | null>;
  /** Tickets waiting in the inbox ("Bandeja de tickets") of this group, newest first. */
  tickets: Ticket[];
  /** How many tickets are waiting to be filed. */
  pendingTickets: number;
  /** Re-reads the inbox now (pull to refresh). */
  refreshTickets: () => Promise<void>;
  /** Adds a ticket to the inbox: the QR text, a photo, or both. */
  createTicket: (body: CreateTicketBody) => Promise<Ticket>;
  /** Marks the ticket as filed by that movement (queued on the device when offline). */
  resolveTicket: (tid: string, transactionId: string) => Promise<void>;
  /** Throws the ticket away ("Descartar"). Needs the server. */
  discardTicket: (tid: string) => Promise<void>;
}

/**
 * One group's data plus actions. Pass `live: true` (default) on the screen that shows
 * the group so it refreshes while focused and when the app returns to the foreground.
 */
export function useGroup(gid: string, opts: { live?: boolean } = {}): UseGroupResult {
  const live = opts.live ?? true;
  const store = useStore();
  const state = store.groups[gid] ?? EMPTY_GROUP;
  const { refresh, mutate, setMe, forgetGroup, api, outbox } = store;

  useFocusEffect(
    useCallback(() => {
      if (!live || !gid) return undefined;
      void refresh(gid);
      const timer = setInterval(() => void refresh(gid), LIVE_REFRESH_MS);
      const sub = AppState.addEventListener('change', (status) => {
        if (status === 'active') void refresh(gid);
      });
      return () => {
        clearInterval(timer);
        sub.remove();
      };
    }, [gid, live, refresh]),
  );

  const group = state.snapshot?.group ?? null;
  const access = state.snapshot?.access ?? null;
  const meId = store.me[gid];
  const meMember = group?.members.find((m) => m.id === meId) ?? null;
  const readOnly = access === 'read';
  const archived = !!group?.archived;

  const snapshotTransactions = state.snapshot?.transactions ?? NO_TRANSACTIONS;
  const tickets = store.tickets[gid] ?? NO_TICKETS;
  const queuedOps = useMemo(
    () => outbox.ops().filter((op) => op.gid === gid),
    // outboxRevision is the signal: outbox.ops() returns a stable array between changes.
    [outbox, gid, store.outboxRevision],
  );
  const transactions = useMemo(
    () => withQueuedOps(snapshotTransactions, queuedOps, gid, meId || null),
    [snapshotTransactions, queuedOps, gid, meId],
  );
  const pendingIds = useMemo(
    () => new Set(queuedOps.map((op) => (op.kind === 'create' ? op.localId : op.tid))),
    [queuedOps],
  );

  const today = todayISO();
  const active = useMemo(() => activeTransactions(transactions, today), [transactions, today]);
  const scheduled = useMemo(
    () => transactions.filter((t) => t.date > today).sort((a, b) => a.date.localeCompare(b.date)),
    [transactions, today],
  );
  const balances = useMemo(() => (group ? computeBalances(group, active) : []), [group, active]);
  const debts = useMemo(() => (group ? settlementPlan(group, active) : []), [group, active]);
  const nextPayer = useMemo(() => (group ? whoPaysNext(group, balances) : null), [group, balances]);
  const categories = useMemo(() => (group ? categoriesFor(group) : []), [group]);

  const canEdit = !!group && !state.notFound && !readOnly && !archived;

  /** Queues a change that failed with a network error, optimistically. */
  const addTransaction = async (input: TransactionInput): Promise<Transaction> => {
    try {
      return await mutate(gid, (a) => a.createTransaction(gid, input));
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      const at = new Date().toISOString();
      const localId = newLocalId();
      outbox.enqueue({ kind: 'create', gid, localId, input, at });
      return optimisticTransaction(gid, localId, input, at, meId || null);
    }
  };

  const updateTransaction = async (tid: string, input: TransactionInput): Promise<Transaction> => {
    try {
      return await mutate(gid, (a) => a.updateTransaction(gid, tid, input));
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      const at = new Date().toISOString();
      outbox.enqueue({ kind: 'update', gid, tid, input, at });
      const existing = transactions.find((tx) => tx.id === tid);
      return existing
        ? { ...existing, ...input, updatedAt: at }
        : optimisticTransaction(gid, tid, input, at, meId || null);
    }
  };

  const deleteTransaction = async (tid: string): Promise<void> => {
    try {
      await mutate(gid, (a) => a.deleteTransaction(gid, tid));
    } catch (error) {
      if (!isNetworkError(error)) throw error;
      outbox.enqueue({ kind: 'delete', gid, tid, at: new Date().toISOString() });
    }
  };

  return {
    ...state,
    group,
    transactions,
    active,
    scheduled,
    access,
    readOnly,
    archived,
    meId,
    meMember,
    balances,
    debts,
    nextPayer,
    categories,
    canEdit,
    canEditOnline: canEdit && !state.offline,
    pending: outbox.pendingFor(gid),
    pendingIds,
    refresh: () => refresh(gid),
    setMe: (memberId: string) => setMe(gid, memberId),
    addTransaction,
    updateTransaction,
    deleteTransaction,
    updateGroup: (patch) => mutate(gid, (a) => a.updateGroup(gid, patch)),
    addMember: (name) => mutate(gid, (a) => a.addMember(gid, { name })),
    updateMember: (mid, patch) => mutate(gid, (a) => a.updateMember(gid, mid, patch)),
    deleteMember: (mid) => mutate(gid, (a) => a.deleteMember(gid, mid)),
    deleteGroup: async () => {
      await api.deleteGroup(gid);
      forgetGroup(gid);
    },
    loadActivity: (before) => api.activity(gid, before),
    uploadAttachment: (uri, contentType) => api.uploadAttachment(gid, uri, contentType),
    attachmentUrl: (aid) => api.attachmentUrl(gid, aid),
    nudge: (body) => api.nudge(gid, body),
    getRates: store.getRates,
    tickets,
    pendingTickets: tickets.length,
    refreshTickets: () => store.refreshTickets(gid),
    createTicket: (body) => store.createTicket(gid, body),
    resolveTicket: (tid, transactionId) => store.resolveTicket(gid, tid, transactionId),
    discardTicket: (tid) => store.discardTicket(gid, tid),
  };
}

// ------------------------------------------------------------------ assistant chat

/** Messages that only exist on this device (optimistic, while they are being sent). */
const LOCAL_MESSAGE_PREFIX = 'local-msg-';

/** Polling while the assistant still owes me an answer, and when the chat is idle. */
const CHAT_WAITING_MS = 4000;
const CHAT_IDLE_MS = 20000;

export interface UseChatResult {
  /** My conversation, oldest first, with the optimistic messages on top. */
  messages: ChatMessage[];
  /** First load of the conversation. */
  loading: boolean;
  /** Spanish message of the last failure, or null. */
  error: string | null;
  /** One of my messages has not been answered yet: \"Esperando a tu Claude…\". */
  waiting: boolean;
  /** A message is on its way to the server (send button busy). */
  sending: boolean;
  /** The assistant answered and I have not opened the conversation since. */
  unread: boolean;
  send: (text: string, attachmentIds?: string[]) => Promise<void>;
  /** Sends a failed message again. */
  resend: (message: ChatMessage) => Promise<void>;
  /** Uploads a receipt photo and returns its attachment id. */
  uploadPhoto: (uri: string, contentType: string) => Promise<Attachment>;
  /** Re-reads the conversation now. */
  reload: () => Promise<void>;
  /** Remembers that I have read everything the assistant said. */
  markRead: () => void;
  /** Records the movements a draft of that assistant message became (PATCH). */
  recordSaved: (messageId: string, transactionIds: string[]) => Promise<void>;
}

/** Creation time of the newest assistant message, or null when there is none. */
function newestAssistantAt(messages: ChatMessage[]): string | null {
  let newest: string | null = null;
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    if (newest === null || message.createdAt > newest) newest = message.createdAt;
  }
  return newest;
}

/**
 * The server list is the truth; messages still being sent are kept until the server
 * catches up with them (same author and text, created at or after they left the device).
 */
function mergeServer(current: ChatMessage[], server: ChatMessage[]): ChatMessage[] {
  const pending = current.filter(
    (message) =>
      message.id.startsWith(LOCAL_MESSAGE_PREFIX) &&
      !server.some(
        (saved) =>
          saved.role === 'user' && saved.text === message.text && saved.createdAt >= message.createdAt,
      ),
  );
  if (pending.length === 0) return server;
  return [...server, ...pending].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/**
 * One member's conversation with the assistant (conversationId = my member id). Polls
 * every 4 s while the assistant owes an answer and every 20 s otherwise, only while the
 * screen is focused. Photos go through the normal attachment upload of the group.
 */
export function useChat(gid: string, opts: { live?: boolean } = {}): UseChatResult {
  const live = opts.live ?? true;
  const store = useStore();
  const { api } = store;
  const meId = store.me[gid] ?? '';

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unread, setUnread] = useState(false);
  const [seenReady, setSeenReady] = useState(false);

  const meRef = useRef(meId);
  meRef.current = meId;
  const apiRef = useRef(api);
  apiRef.current = api;
  /** Focused right now: new assistant messages count as read. */
  const focusedRef = useRef(false);
  /** Newest assistant message this device has already shown. */
  const seenRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // What this device had already read when the conversation opens.
  useEffect(() => {
    let cancelled = false;
    seenRef.current = null;
    setSeenReady(false);
    if (!gid) return undefined;
    void loadChatSeen(gid).then((value) => {
      if (cancelled) return;
      seenRef.current = value;
      setSeenReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [gid]);

  const reload = useCallback(async () => {
    const mid = meRef.current;
    if (!gid || !mid) return;
    try {
      const list = await apiRef.current.chat(gid, mid);
      if (!mountedRef.current) return;
      setMessages((current) => mergeServer(current, list));
      setError(null);
    } catch (e) {
      if (!mountedRef.current) return;
      setError(e instanceof ApiError ? e.message : 'No se pudo cargar la conversación.');
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [gid]);

  const waiting = messages.some((message) => message.role === 'user' && message.status === 'pending');
  const waitingRef = useRef(waiting);
  waitingRef.current = waiting;

  const newestAssistant = useMemo(() => newestAssistantAt(messages), [messages]);

  // While the chat is open it is being read: a reply that arrives here is not news.
  const markRead = useCallback(() => {
    if (!gid) return;
    const at = newestAssistant ?? new Date().toISOString();
    seenRef.current = at;
    setUnread(false);
    void saveChatSeen(gid, at);
  }, [gid, newestAssistant]);

  useEffect(() => {
    if (newestAssistant === null || !seenReady) return;
    const seen = seenRef.current;
    const fresh = seen === null || newestAssistant > seen;
    setUnread(fresh);
    if (fresh && focusedRef.current) markRead();
  }, [newestAssistant, seenReady, markRead]);

  useFocusEffect(
    useCallback(() => {
      if (!live || !gid) return undefined;
      let cancelled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      focusedRef.current = true;
      const tick = async (): Promise<void> => {
        if (cancelled) return;
        await reload();
        if (cancelled) return;
        timer = setTimeout(() => void tick(), waitingRef.current ? CHAT_WAITING_MS : CHAT_IDLE_MS);
      };
      void tick();
      const sub = AppState.addEventListener('change', (status) => {
        if (status === 'active') void reload();
      });
      return () => {
        cancelled = true;
        focusedRef.current = false;
        if (timer) clearTimeout(timer);
        sub.remove();
      };
    }, [gid, live, reload]),
  );

  // A modal that only needs the conversation once (the draft form) does not poll.
  useEffect(() => {
    if (live || !gid || !meId) return;
    void reload();
  }, [live, gid, meId, reload]);

  const send = useCallback(
    async (text: string, attachmentIds: string[] = []): Promise<void> => {
      const mid = meRef.current;
      const clean = text.trim();
      if (!gid || !mid) return;
      if (clean === '' && attachmentIds.length === 0) return;
      const at = new Date().toISOString();
      const localId = `${LOCAL_MESSAGE_PREFIX}${Math.random().toString(36).slice(2, 10)}`;
      const optimistic: ChatMessage = {
        id: localId,
        groupId: gid,
        conversationId: mid,
        role: 'user',
        authorId: mid,
        text: clean,
        attachmentIds,
        drafts: [],
        status: 'pending',
        replyTo: null,
        transactionIds: [],
        createdAt: at,
      };
      setSending(true);
      setMessages((current) => [...current, optimistic]);
      try {
        const created = await api.postChat(gid, { authorId: mid, text: clean, attachmentIds });
        if (!mountedRef.current) return;
        setMessages((current) => current.map((message) => (message.id === localId ? created : message)));
        setError(null);
      } catch (e) {
        if (!mountedRef.current) return;
        setMessages((current) =>
          current.map((message) => (message.id === localId ? { ...message, status: 'error' } : message)),
        );
        setError(e instanceof ApiError ? e.message : 'No se pudo enviar el mensaje.');
      } finally {
        if (mountedRef.current) setSending(false);
      }
    },
    [api, gid],
  );

  const resend = useCallback(
    async (message: ChatMessage): Promise<void> => {
      setMessages((current) => current.filter((entry) => entry.id !== message.id));
      await send(message.text, message.attachmentIds);
    },
    [send],
  );

  const uploadPhoto = useCallback(
    (uri: string, contentType: string): Promise<Attachment> => api.uploadAttachment(gid, uri, contentType),
    [api, gid],
  );

  const recordSaved = useCallback(
    async (messageId: string, transactionIds: string[]): Promise<void> => {
      const saved = await api.patchChat(gid, messageId, { transactionIds: [...new Set(transactionIds)] });
      if (!mountedRef.current) return;
      setMessages((current) => current.map((message) => (message.id === messageId ? saved : message)));
    },
    [api, gid],
  );

  return {
    messages,
    loading,
    error,
    waiting,
    sending,
    unread,
    send,
    resend,
    uploadPhoto,
    reload,
    markRead,
    recordSaved,
  };
}

/**
 * Whether the assistant answered in my conversation and I have not opened it since: the
 * dot on the group's chat button. Re-read when the group changes (a reply bumps its
 * version) and every time the group screen gets focus again.
 */
export function useChatBadge(gid: string, version: number): boolean {
  const store = useStore();
  const { api } = store;
  const meId = store.me[gid] ?? '';
  const [unread, setUnread] = useState(false);
  const [focusTick, setFocusTick] = useState(0);

  useFocusEffect(
    useCallback(() => {
      setFocusTick((value) => value + 1);
      return undefined;
    }, []),
  );

  useEffect(() => {
    if (!gid || !meId) {
      setUnread(false);
      return undefined;
    }
    let cancelled = false;
    void (async () => {
      try {
        const [list, seen] = await Promise.all([api.chat(gid, meId), loadChatSeen(gid)]);
        if (cancelled) return;
        const newest = newestAssistantAt(list);
        setUnread(newest !== null && (seen === null || newest > seen));
      } catch {
        // The dot is extra information: when the request fails it stays hidden.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, gid, meId, version, focusTick]);

  return unread;
}
