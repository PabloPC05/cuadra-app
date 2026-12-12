// Weekly automatic reminders ("recordatorios"): groups with reminders on get one push
// per indebted member, at most once every seven days, with the amount they owe.
// Runs from a daily timer in createApp and is exported so tests can call it directly.

import type { DatabaseSync } from 'node:sqlite';
import { activeTransactions, computeBalances, formatMoney } from '../shared/domain.ts';
import {
  listReminderCandidates,
  listTransactions,
  markReminderSent,
} from './db.ts';
import { sendGroupPush } from './notify.ts';
import type { PushService } from './push.ts';

export const REMINDER_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

export interface ReminderOutcome {
  /** Groups that were due a reminder and are now marked as reminded. */
  groups: number;
  /** Pushes accepted by the service. */
  sent: number;
  /** Tokens the service reported as invalid and were deleted. */
  invalidTokens: number;
}

/**
 * Remind every debtor in every due group. Members with net < 0 get
 * "Debes 12,00 € en «Viaje»"; nobody else is notified. `last_reminder_at` is updated
 * even when nobody owes anything, so a quiet group is not scanned again for a week.
 */
export async function sendWeeklyReminders(
  db: DatabaseSync,
  push: PushService | null,
  now: Date,
): Promise<ReminderOutcome> {
  const at = now.toISOString();
  const today = at.slice(0, 10);
  const cutoff = new Date(now.getTime() - REMINDER_INTERVAL_MS).toISOString();
  let groups = 0;
  let sent = 0;
  let invalidTokens = 0;

  for (const { group } of listReminderCandidates(db, cutoff)) {
    groups += 1;
    const balances = computeBalances(group, activeTransactions(listTransactions(db, group.id), today));
    for (const balance of balances) {
      if (balance.net >= 0) continue;
      const body = `Debes ${formatMoney(-balance.net, group.currency)} en «${group.name}»`;
      const result = await sendGroupPush(db, push, group, {
        body,
        data: { groupId: group.id },
        onlyMemberIds: [balance.memberId],
      });
      sent += result.sent;
      invalidTokens += result.invalidTokens.length;
    }
    markReminderSent(db, group.id, at);
  }

  return { groups, sent, invalidTokens };
}
