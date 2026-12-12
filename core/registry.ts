// Local list of groups this device knows about, kept in a small JSON file
// ([{id, name, me?, seenTickets?}]). Groups have no accounts: the id is the share token, so
// this file is just a shortcut so the model can say "el viaje a Cádiz" instead of
// pasting 22 random characters. `me` is the member that set_me marked as "yo" in
// that group: writes then carry it as X-Cuadra-Author. `seenTickets` is what the stdio
// channel already announced, so a restart does not repeat the alerts.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface RegistryEntry {
  id: string;
  name: string;
  /** Member id of "yo" in this group (no name: ids never change, names do). */
  me?: string;
  /**
   * Ticket ids the stdio channel already announced (newest last, bounded). Persisted so a
   * restart does not repeat the alerts of the event that started it.
   */
  seenTickets?: string[];
  /** Chat message ids the channel already announced, same idea as `seenTickets`. */
  seenChat?: string[];
}

/** How many announced ticket ids are remembered per group. */
const MAX_SEEN_TICKETS = 200;

/** How many announced chat message ids are remembered per group. */
const MAX_SEEN_CHAT = 200;

/** ~/.config/cuadra-mcp/groups.json (the MCP server's list). */
export function defaultRegistryFile(): string {
  return join(homedir(), '.config', 'cuadra-mcp', 'groups.json');
}

/** ~/.config/cuadra/grupos.json (the CLI's list). */
export function defaultCliRegistryFile(): string {
  return join(homedir(), '.config', 'cuadra', 'grupos.json');
}

export interface RegistryOptions {
  /**
   * Other files read for their groups but never written: the CLI shares the groups the
   * MCP already knew (~/.config/cuadra-mcp/groups.json). Entries of `file` win.
   */
  readAlso?: string[];
  /** Prefix of the warnings, so each program says who could not write. */
  label?: string;
  /** true = never write the file (--simular must not invent groups). */
  readOnly?: boolean;
}

export class GroupRegistry {
  readonly file: string;
  private readonly label: string;
  private readonly readOnly: boolean;
  private entries: RegistryEntry[];

  constructor(file: string, options: RegistryOptions = {}) {
    this.file = file;
    this.label = options.label ?? 'cuadra-mcp';
    this.readOnly = options.readOnly === true;
    const merged = readEntries(file);
    const known = new Set(merged.map((entry) => entry.id));
    for (const other of options.readAlso ?? []) {
      if (other === file) continue;
      for (const entry of readEntries(other)) {
        if (known.has(entry.id)) continue;
        known.add(entry.id);
        merged.push(entry);
      }
    }
    this.entries = merged;
  }

  list(): RegistryEntry[] {
    return this.entries.map(copy);
  }

  find(id: string): RegistryEntry | undefined {
    const entry = this.entries.find((candidate) => candidate.id === id);
    return entry ? copy(entry) : undefined;
  }

  /** The member this device is in that group, if set_me was called. */
  me(id: string): string | undefined {
    return this.entries.find((candidate) => candidate.id === id)?.me;
  }

  /** Adds the group or refreshes its name / "me". Returns true when the file changed. */
  upsert(entry: RegistryEntry): boolean {
    const name = entry.name.trim();
    const me = typeof entry.me === 'string' && entry.me !== '' ? entry.me : undefined;
    const index = this.entries.findIndex((candidate) => candidate.id === entry.id);
    if (index < 0) {
      this.entries.push(me === undefined ? { id: entry.id, name } : { id: entry.id, name, me });
      this.persist();
      return true;
    }
    const current = this.entries[index];
    const nextMe = me === undefined ? current.me : me;
    if (current.name === name && current.me === nextMe) return false;
    current.name = name;
    if (nextMe === undefined) delete current.me;
    else current.me = nextMe;
    this.persist();
    return true;
  }

  /** Remembers (or forgets, with null) who "yo" is in a known group. */
  setMe(id: string, memberId: string | null): boolean {
    const index = this.entries.findIndex((candidate) => candidate.id === id);
    if (index < 0) return false;
    const current = this.entries[index];
    const next = memberId === null || memberId === '' ? undefined : memberId;
    if (current.me === next) return false;
    if (next === undefined) delete current.me;
    else current.me = next;
    this.persist();
    return true;
  }

  /** Ticket ids the channel already announced for this group. */
  seenTickets(id: string): string[] {
    const entry = this.entries.find((candidate) => candidate.id === id);
    return entry?.seenTickets === undefined ? [] : [...entry.seenTickets];
  }

  /** Records announced tickets (dropping the oldest when the list is full). */
  markTicketsSeen(id: string, ticketIds: string[]): boolean {
    const entry = this.entries.find((candidate) => candidate.id === id);
    if (entry === undefined || ticketIds.length === 0) return false;
    const seen = new Set(entry.seenTickets ?? []);
    const before = seen.size;
    for (const ticketId of ticketIds) seen.add(ticketId);
    if (seen.size === before) return false;
    entry.seenTickets = [...seen].slice(-MAX_SEEN_TICKETS);
    this.persist();
    return true;
  }

  /** Chat message ids the channel already announced for this group. */
  seenChat(id: string): string[] {
    const entry = this.entries.find((candidate) => candidate.id === id);
    return entry?.seenChat === undefined ? [] : [...entry.seenChat];
  }

  /** Records announced chat messages (dropping the oldest when the list is full). */
  markChatSeen(id: string, messageIds: string[]): boolean {
    const entry = this.entries.find((candidate) => candidate.id === id);
    if (entry === undefined || messageIds.length === 0) return false;
    const seen = new Set(entry.seenChat ?? []);
    const before = seen.size;
    for (const messageId of messageIds) seen.add(messageId);
    if (seen.size === before) return false;
    entry.seenChat = [...seen].slice(-MAX_SEEN_CHAT);
    this.persist();
    return true;
  }

  /** Drops a group (e.g. the server answered 404). Returns true when it was known. */
  remove(id: string): boolean {
    const index = this.entries.findIndex((candidate) => candidate.id === id);
    if (index < 0) return false;
    this.entries.splice(index, 1);
    this.persist();
    return true;
  }

  private persist(): void {
    if (this.readOnly) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, `${JSON.stringify(this.entries, null, 2)}\n`, 'utf8');
    } catch (error) {
      // A read-only or full disk must not break the tool call: the registry is a cache.
      console.error(`[${this.label}] no se pudo escribir ${this.file}`, error);
    }
  }
}

function copy(entry: RegistryEntry): RegistryEntry {
  const clone: RegistryEntry =
    entry.me === undefined ? { id: entry.id, name: entry.name } : { id: entry.id, name: entry.name, me: entry.me };
  if (entry.seenTickets !== undefined) clone.seenTickets = [...entry.seenTickets];
  if (entry.seenChat !== undefined) clone.seenChat = [...entry.seenChat];
  return clone;
}

/** Best effort read: a missing or broken file means "no known groups". */
function readEntries(file: string): RegistryEntry[] {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.error(`[cuadra] ${file} no es JSON válido: lo ignoro`);
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const entries: RegistryEntry[] = [];
  for (const item of parsed) {
    if (item === null || typeof item !== 'object') continue;
    const candidate = item as {
      id?: unknown;
      name?: unknown;
      me?: unknown;
      seenTickets?: unknown;
      seenChat?: unknown;
    };
    if (typeof candidate.id !== 'string' || candidate.id === '') continue;
    const name = typeof candidate.name === 'string' ? candidate.name : candidate.id;
    const entry: RegistryEntry = { id: candidate.id, name };
    if (typeof candidate.me === 'string' && candidate.me !== '') entry.me = candidate.me;
    if (Array.isArray(candidate.seenTickets)) {
      const seen = candidate.seenTickets.filter(
        (ticketId): ticketId is string => typeof ticketId === 'string' && ticketId !== '',
      );
      if (seen.length > 0) entry.seenTickets = seen.slice(-MAX_SEEN_TICKETS);
    }
    if (Array.isArray(candidate.seenChat)) {
      const seen = candidate.seenChat.filter(
        (messageId): messageId is string => typeof messageId === 'string' && messageId !== '',
      );
      if (seen.length > 0) entry.seenChat = seen.slice(-MAX_SEEN_CHAT);
    }
    entries.push(entry);
  }
  return entries;
}
