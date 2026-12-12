// Recurring transactions ("movimientos periódicos"): each template holds a
// Recurrence; whenever an occurrence falls due the server copies the template for
// that date. Generation runs on every snapshot GET and in an hourly timer.

import type { DatabaseSync } from 'node:sqlite';
import { occurrencesBetween } from '../shared/domain.ts';
import type { Group, ISODate, Transaction } from '../shared/types.ts';
import { recurringSummary } from './activity.ts';
import {
  appendActivity,
  getGroup,
  getTransaction,
  insertRecurringCopy,
  listRecurringGroupIds,
  listRecurringTemplates,
  setRecurrenceLast,
  touchGroup,
  withTransaction,
} from './db.ts';

export interface GenerationResult {
  /** Copies created, oldest first. */
  created: Transaction[];
  /** New group version (0 when nothing was generated). */
  version: number;
}

/**
 * Generate every occurrence that fell due up to `today` for one group, inside a single
 * SQL transaction: copies with `recurringFrom` set, `recurrence` null and no receipts,
 * the template's `recurrence_last` advanced, one version bump and one activity entry
 * per copy. Dates come from occurrencesBetween so months clamp to the last day.
 */
export function generateDueRecurring(
  db: DatabaseSync,
  groupId: string,
  today: ISODate,
): GenerationResult {
  const templates = listRecurringTemplates(db, groupId);
  if (templates.length === 0) return { created: [], version: 0 };

  return withTransaction(db, () => {
    const createdIds: string[] = [];
    for (const { transaction, lastDate } of templates) {
      const recurrence = transaction.recurrence;
      if (recurrence === null) continue;
      const after = lastDate ?? transaction.date;
      const dates = occurrencesBetween(transaction.date, recurrence, after, today);
      if (dates.length === 0) continue;
      for (const date of dates) {
        const id = insertRecurringCopy(db, groupId, transaction, date);
        appendActivity(db, groupId, {
          kind: 'tx.recurring',
          authorId: null,
          targetId: id,
          summary: recurringSummary(transaction),
        });
        createdIds.push(id);
      }
      const last = dates[dates.length - 1];
      if (last !== undefined) setRecurrenceLast(db, transaction.id, last);
    }

    if (createdIds.length === 0) return { created: [], version: 0 };
    const version = touchGroup(db, groupId);
    const created: Transaction[] = [];
    for (const id of createdIds) {
      const transaction = getTransaction(db, groupId, id);
      if (transaction) created.push(transaction);
    }
    return { created, version };
  });
}

export interface GeneratedGroup {
  group: Group;
  created: Transaction[];
  version: number;
}

/** Sweep every group with templates; used by the hourly timer and by tests. */
export function generateAllDueRecurring(db: DatabaseSync, today: ISODate): GeneratedGroup[] {
  const generated: GeneratedGroup[] = [];
  for (const groupId of listRecurringGroupIds(db)) {
    const result = generateDueRecurring(db, groupId, today);
    if (result.created.length === 0) continue;
    const group = getGroup(db, groupId);
    if (group) generated.push({ group, created: result.created, version: result.version });
  }
  return generated;
}
