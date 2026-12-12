// Expo push fan-out: pick the registered devices of a group, build the title and
// drop the tokens the push service reports as DeviceNotRegistered.

import type { DatabaseSync } from 'node:sqlite';
import type { Group } from '../shared/types.ts';
import { deleteDeviceTokens, listDevices } from './db.ts';
import type { PushMessage, PushResult, PushService } from './push.ts';

/** Notification title: the group emoji and name, e.g. "🏖️ Viaje a Cádiz". */
export function pushTitle(group: Group): string {
  return `${group.emoji} ${group.name}`;
}

/** "Ana añadió «Cena» (45,00 €)": the activity summary with the author in front. */
export function withAuthorName(authorName: string | null, summary: string): string {
  return authorName === null ? summary : `${authorName} ${summary}`;
}

export interface NotifyOptions {
  body: string;
  /** Extra payload for the app, e.g. { groupId, txId }. */
  data?: Record<string, string>;
  /** Devices of this member are skipped (they made the change themselves). */
  skipMemberId?: string | null;
  /** When set, only the devices of these members are notified. */
  onlyMemberIds?: readonly string[];
}

const NOBODY: PushResult = { sent: 0, invalidTokens: [] };

/** Notify the devices of a group (never throws: the push service swallows failures). */
export async function sendGroupPush(
  db: DatabaseSync,
  push: PushService | null,
  group: Group,
  options: NotifyOptions,
): Promise<PushResult> {
  if (!push) return NOBODY;
  const only = options.onlyMemberIds ? new Set(options.onlyMemberIds) : null;
  const title = pushTitle(group);
  const messages: PushMessage[] = [];
  for (const device of listDevices(db, group.id)) {
    if (options.skipMemberId !== null && options.skipMemberId !== undefined) {
      if (device.memberId === options.skipMemberId) continue;
    }
    if (only) {
      if (device.memberId === null || !only.has(device.memberId)) continue;
    }
    // data.groupId = the link this device registered with (never a stronger token, and
    // the app can open the group with it); other data (txId…) is passed through.
    const data: Record<string, string> = { ...(options.data ?? {}) };
    delete data.groupId;
    if (device.link) data.groupId = device.link;
    messages.push({
      to: device.token,
      title,
      body: options.body,
      ...(Object.keys(data).length > 0 ? { data } : {}),
    });
  }
  if (messages.length === 0) return NOBODY;
  const result = await push.send(messages);
  if (result.invalidTokens.length > 0) deleteDeviceTokens(db, result.invalidTokens);
  return result;
}
