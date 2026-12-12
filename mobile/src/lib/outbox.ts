// Offline queue ("funciona sin conexión"). When creating/updating/deleting a transaction
// fails with a network error the change is queued, persisted in AsyncStorage, applied
// optimistically on top of the cached snapshot (the store does that) and replayed in order
// when the server is reachable again: on a successful refresh, when the app comes back to
// the foreground, and every 15 s while there is something pending (no NetInfo needed).
//
// 4xx conflicts on replay (the transaction was deleted on another phone, the group got
// archived, the token lost its edit permission...) are dropped instead of retried, and
// reported once through `onConflict` so the UI can show a Spanish message.
//
// Creates carry a client-generated id ("local-<random>") and are sent with an
// `Idempotency-Key` header (the local id) so a restart after the server accepted but before
// the queue was cleared cannot create the transaction twice.

import { AppState, type AppStateStatus } from 'react-native';

import { ApiError, type Api } from './api';
import type { ISODateTime, TransactionInput } from './domain';
import * as storage from './storage';

/** Prefix of the ids of transactions that only exist on the device. */
export const LOCAL_ID_PREFIX = 'local-';

/** How often the queue is retried while the app is open and something is pending. */
export const FLUSH_INTERVAL_MS = 15_000;

export function isLocalId(id: string): boolean {
  return String(id).startsWith(LOCAL_ID_PREFIX);
}

export type OutboxOp =
  | {
      kind: 'create';
      gid: string;
      /** Client id of the optimistic transaction, e.g. "local-9f2k1a". */
      localId: string;
      input: TransactionInput;
      /** When it was queued (used as createdAt/updatedAt of the optimistic transaction). */
      at?: ISODateTime;
    }
  | { kind: 'update'; gid: string; tid: string; input: TransactionInput; at?: ISODateTime }
  | { kind: 'delete'; gid: string; tid: string; at?: ISODateTime };

export interface Outbox {
  /** Number of queued ops for a group. */
  pendingFor(gid: string): number;
  /** Queue an op (after a network failure). Triggers a re-render through subscribe(). */
  enqueue(op: OutboxOp): void;
  /** Try to send everything now. Resolves when done or when still offline. */
  flush(): Promise<void>;
  /** All queued ops (for optimistic application to snapshots). */
  ops(): OutboxOp[];
  /** Forgets the queued changes of a group (when I remove it from this device). */
  dropGroup(gid: string): void;
  /** Re-render hook: returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /** Loads the queue persisted by the previous session. Called automatically. */
  load(): Promise<void>;
}

export interface OutboxDeps {
  getApi: () => Api;
  refresh: (gid: string) => Promise<void>;
  /** Called once per dropped op with a Spanish message for the user. */
  onConflict?: (message: string) => void;
}

/** Spanish sentence for an op the server rejected (it will not be retried). */
function conflictMessage(op: OutboxOp, error: ApiError): string {
  const title = op.kind === 'delete' ? null : op.input?.title;
  const name = title ? `«${title}»` : 'un movimiento';
  const dropped = 'El cambio guardado sin conexión se ha descartado.';
  if (error.status === 404) return `No se pudo enviar ${name}: ya no existe en el grupo. ${dropped}`;
  if (error.status === 401 || error.status === 403) {
    return `No se pudo enviar ${name}: ya no tienes permiso para cambiar este grupo. ${dropped}`;
  }
  return `No se pudo enviar ${name}: ${error.message}. ${dropped}`;
}

export function createOutbox(deps: OutboxDeps): Outbox {
  let queue: OutboxOp[] = [];
  let loadPromise: Promise<void> | null = null;
  let inFlight: Promise<void> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let appActive = AppState.currentState !== 'background';
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // A broken listener must not stop the queue.
      }
    }
  };

  /** Replaces the queue, persists it and re-renders. */
  const setQueue = (next: OutboxOp[]) => {
    queue = next;
    void storage.saveOutbox(next);
    notify();
  };

  const load = (): Promise<void> => {
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
      const saved = await storage.loadOutbox();
      // Ops persisted by a previous session go first: the queue is replayed in order.
      if (saved.length > 0) setQueue([...saved, ...queue]);
    })();
    return loadPromise;
  };

  const send = async (op: OutboxOp): Promise<void> => {
    const api = deps.getApi();
    if (op.kind === 'create') {
      // Idempotency-Key = the local id: a retry after a crash cannot duplicate the create.
      await api.createTransaction(op.gid, op.input, op.localId);
    } else if (op.kind === 'update') {
      await api.updateTransaction(op.gid, op.tid, op.input);
    } else {
      await api.deleteTransaction(op.gid, op.tid);
    }
  };

  const drain = async (): Promise<void> => {
    await load();
    const touched = new Set<string>();
    while (queue.length > 0) {
      const op = queue[0];
      try {
        await send(op);
      } catch (error) {
        const err = error instanceof ApiError ? error : new ApiError(String(error), 0, [], true);
        if (err.network || err.status === 0 || err.status >= 500) {
          // Still offline or the server is unwell: keep everything and retry later.
          break;
        }
        // Rejected by the server (4xx): retrying would never work. Drop it, tell the user.
        setQueue(queue.filter((queued) => queued !== op));
        deps.onConflict?.(conflictMessage(op, err));
        touched.add(op.gid);
        continue;
      }
      setQueue(queue.filter((queued) => queued !== op));
      touched.add(op.gid);
    }
    if (touched.size > 0) {
      await Promise.all([...touched].map((gid) => deps.refresh(gid).catch(() => undefined)));
    }
  };

  const flush = (): Promise<void> => {
    if (inFlight) return inFlight;
    inFlight = drain().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };

  const retryIfPending = () => {
    if (queue.length > 0 && appActive) void flush();
  };

  const startTimers = () => {
    if (timer !== null) return;
    timer = setInterval(retryIfPending, FLUSH_INTERVAL_MS);
    AppState.addEventListener('change', (status: AppStateStatus) => {
      appActive = status === 'active';
      if (appActive) void flush();
    });
  };

  startTimers();
  void load();

  return {
    pendingFor: (gid) => queue.reduce((count, op) => (op.gid === gid ? count + 1 : count), 0),
    enqueue: (op) => {
      const at = op.at ?? new Date().toISOString();
      if (op.kind === 'delete' && isLocalId(op.tid)) {
        // Deleting something that only exists on the device: forget the pending create.
        setQueue(queue.filter((queued) => !(queued.kind === 'create' && queued.localId === op.tid)));
        return;
      }
      if (op.kind === 'update' && isLocalId(op.tid)) {
        // Editing a transaction that never reached the server: edit the queued create.
        const index = queue.findIndex(
          (queued) => queued.kind === 'create' && queued.localId === op.tid,
        );
        if (index >= 0) {
          const next = queue.slice();
          next[index] = { kind: 'create', gid: op.gid, localId: op.tid, input: op.input, at };
          setQueue(next);
          return;
        }
      }
      // Only the latest change for a transaction matters: replace earlier queued ones.
      const withoutEarlier =
        op.kind === 'update' || op.kind === 'delete'
          ? queue.filter(
              (queued) =>
                !((queued.kind === 'update' || queued.kind === 'delete') && queued.tid === op.tid),
            )
          : queue;
      const stamped: OutboxOp =
        op.kind === 'create'
          ? { kind: 'create', gid: op.gid, localId: op.localId, input: op.input, at }
          : op.kind === 'update'
            ? { kind: 'update', gid: op.gid, tid: op.tid, input: op.input, at }
            : { kind: 'delete', gid: op.gid, tid: op.tid, at };
      setQueue([...withoutEarlier, stamped]);
    },
    flush,
    ops: () => queue,
    dropGroup: (gid) => {
      if (!queue.some((op) => op.gid === gid)) return;
      setQueue(queue.filter((op) => op.gid !== gid));
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    load,
  };
}
