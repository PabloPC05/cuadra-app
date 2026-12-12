// Server-Sent Events hub: one set of open responses per group.
// Clients get the initial version when they connect (the app sends it) and then
// one `event: version` message per change, plus a `: ping` comment every 25 s.

import type { ServerResponse } from 'node:http';

export interface EventHub {
  /** Register an open SSE response for a group; it is removed automatically on close. */
  subscribe(groupId: string, res: ServerResponse): void;
  /** Notify every listener of a group of the new version. */
  publish(groupId: string, version: number): void;
  /** Send a keep-alive comment to every listener. */
  ping(): void;
  /** End every open stream (used when the server stops). */
  closeAll(): void;
  /** Number of open streams, for tests and diagnostics. */
  count(groupId: string): number;
}

function writeVersion(res: ServerResponse, version: number): boolean {
  try {
    res.write(`event: version\ndata: ${JSON.stringify({ version })}\n\n`);
    return true;
  } catch {
    return false;
  }
}

export function createEventHub(): EventHub {
  const listeners = new Map<string, Set<ServerResponse>>();

  function remove(groupId: string, res: ServerResponse): void {
    const set = listeners.get(groupId);
    if (!set) return;
    set.delete(res);
    if (set.size === 0) listeners.delete(groupId);
  }

  return {
    subscribe(groupId: string, res: ServerResponse): void {
      let set = listeners.get(groupId);
      if (!set) {
        set = new Set<ServerResponse>();
        listeners.set(groupId, set);
      }
      set.add(res);
      const openSet = set;
      res.on('close', () => {
        openSet.delete(res);
        if (openSet.size === 0) listeners.delete(groupId);
      });
    },

    publish(groupId: string, version: number): void {
      const set = listeners.get(groupId);
      if (!set) return;
      for (const res of [...set]) {
        if (!writeVersion(res, version)) remove(groupId, res);
      }
    },

    ping(): void {
      for (const [groupId, set] of [...listeners]) {
        for (const res of [...set]) {
          try {
            res.write(': ping\n\n');
          } catch {
            remove(groupId, res);
          }
        }
      }
    },

    closeAll(): void {
      for (const set of [...listeners.values()]) {
        for (const res of [...set]) {
          try {
            res.end();
          } catch {
            // The client is already gone; nothing to close.
          }
        }
      }
      listeners.clear();
    },

    count(groupId: string): number {
      return listeners.get(groupId)?.size ?? 0;
    },
  };
}
