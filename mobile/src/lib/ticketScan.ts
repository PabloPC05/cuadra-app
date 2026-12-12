// Bridge between the ticket scanner ("mode=fill") and the editor that opened it. The editor
// stays mounted under the fullScreenModal, so a module-level subscription is enough and no
// values need to travel through the URL. Values emitted before the listener is ready are
// kept and taken on mount.

import type { Cents, CurrencyCode, ISODate } from './domain';

export interface TicketFill {
  /** Total read from the QR, in cents. */
  amount: Cents;
  /** The QR of a Spanish ticket always carries euros. */
  currency: CurrencyCode;
  date: ISODate;
  /** Shop name learnt from a previous ticket of the same NIF, or '' when unknown. */
  merchant: string;
}

type Listener = (fill: TicketFill) => void;

const listeners = new Set<Listener>();
let pending: TicketFill | null = null;

/** Hands the values to the editor. Without listeners they wait for one (see take). */
export function emitTicketFill(fill: TicketFill): void {
  if (listeners.size === 0) {
    pending = fill;
    return;
  }
  for (const listener of [...listeners]) {
    try {
      listener(fill);
    } catch {
      // One broken listener must not stop the rest.
    }
  }
}

export function subscribeTicketFill(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Values emitted while nobody was listening, consumed once. */
export function takeTicketFill(): TicketFill | null {
  const fill = pending;
  pending = null;
  return fill;
}
