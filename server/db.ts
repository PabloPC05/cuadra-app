// SQLite persistence for Cuadra (node:sqlite, synchronous).
// Schema, row mapping and the queries the HTTP layer needs. Every write bumps
// the group version and its updatedAt inside the same SQL transaction.
//
// Schema v5 (assistant chat) upgrades older databases in place: new columns are added
// with ALTER TABLE when PRAGMA table_info does not list them, new tables are created
// with IF NOT EXISTS, tokens are backfilled and meta.schema_version is set to the
// current version. Fresh databases are created straight with the v5 shape.
//
// TOKENS: `groups.id` is the internal row id and is never a credential. The three
// secret tokens live in their own unique columns: owner_token (everything),
// edit_token (transactions, members, settings) and read_token (GET only). Groups
// migrated from v2 get `legacy_owner = 1`: their old id becomes the edit token and
// that token keeps acting as owner until the owner token is used for the first time.

import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ActivityPage, GroupSnapshot, ServerGroupSummary } from '../shared/api.ts';
import type {
  Access,
  Activity,
  ActivityKind,
  Attachment,
  Category,
  ChatMessage,
  ChatStatus,
  ExpenseDraft,
  Group,
  ISODateTime,
  Itemization,
  Member,
  Payer,
  Recurrence,
  Split,
  Ticket,
  TicketQr,
  TicketStatus,
  Transaction,
  TransactionInput,
} from '../shared/types.ts';
import { MEMBER_COLORS } from '../shared/types.ts';
import type { VerifactuQr } from '../shared/verifactu.ts';

const SCHEMA_VERSION = 5;

/** How long an Idempotency-Key keeps returning the transaction it created. */
export const IDEMPOTENCY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  emoji TEXT NOT NULL,
  currency TEXT NOT NULL,
  read_token TEXT,
  edit_token TEXT,
  owner_token TEXT,
  legacy_owner INTEGER NOT NULL DEFAULT 0,
  color TEXT,
  simplify_debts INTEGER NOT NULL DEFAULT 1,
  reminders INTEGER NOT NULL DEFAULT 1,
  archived INTEGER NOT NULL DEFAULT 0,
  fixed_rates TEXT NOT NULL DEFAULT '{}',
  custom_categories TEXT NOT NULL DEFAULT '[]',
  last_reminder_at TEXT,
  version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  weight REAL NOT NULL DEFAULT 1,
  payment_info TEXT NOT NULL DEFAULT '',
  photo TEXT,
  position INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL,
  rate REAL NOT NULL,
  date TEXT NOT NULL,
  payers TEXT NOT NULL,
  split TEXT NOT NULL,
  note TEXT NOT NULL,
  receipts TEXT NOT NULL DEFAULT '[]',
  recurrence TEXT,
  recurring_from TEXT,
  recurrence_last TEXT,
  itemization TEXT,
  created_by TEXT,
  updated_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS activity (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  author_id TEXT,
  target_id TEXT,
  summary TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS devices (
  token TEXT NOT NULL,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  member_id TEXT,
  platform TEXT NOT NULL,
  link TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (token, group_id)
);

CREATE TABLE IF NOT EXISTS nudges (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS idempotency (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (group_id, key)
);

CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending',
  qr_nif TEXT,
  qr_numserie TEXT,
  qr_verifiable INTEGER,
  qr_url TEXT,
  amount INTEGER,
  currency TEXT NOT NULL,
  date TEXT,
  merchant TEXT NOT NULL DEFAULT '',
  attachment_id TEXT,
  note TEXT NOT NULL DEFAULT '',
  transaction_id TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS merchants (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  nif TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (group_id, nif)
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL,
  role TEXT NOT NULL,
  author_id TEXT,
  text TEXT NOT NULL DEFAULT '',
  attachment_ids TEXT NOT NULL DEFAULT '[]',
  drafts TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',
  reply_to TEXT,
  transaction_ids TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS members_by_group ON members (group_id, position);
CREATE INDEX IF NOT EXISTS transactions_by_group ON transactions (group_id, date, created_at);
CREATE INDEX IF NOT EXISTS activity_by_group ON activity (group_id, at);
CREATE INDEX IF NOT EXISTS attachments_by_group ON attachments (group_id, created_at);
CREATE INDEX IF NOT EXISTS devices_by_group ON devices (group_id, member_id);
CREATE INDEX IF NOT EXISTS nudges_by_pair ON nudges (group_id, from_id, to_id, at);
CREATE INDEX IF NOT EXISTS tickets_by_group ON tickets (group_id, status, created_at);
CREATE INDEX IF NOT EXISTS tickets_by_transaction ON tickets (group_id, transaction_id);
CREATE INDEX IF NOT EXISTS chat_by_conversation ON chat_messages (group_id, conversation_id, created_at);
CREATE INDEX IF NOT EXISTS chat_by_status ON chat_messages (group_id, role, status, created_at);
-- The same seller + series/number is one ticket: a second scan of the same QR is a duplicate.
CREATE UNIQUE INDEX IF NOT EXISTS tickets_by_qr ON tickets (group_id, qr_nif, qr_numserie)
  WHERE qr_nif IS NOT NULL;
`;

/** Columns added to v1 tables; ALTER TABLE ADD COLUMN when PRAGMA table_info lacks them. */
const ADDED_COLUMNS: readonly { table: string; column: string; ddl: string }[] = [
  { table: 'groups', column: 'read_token', ddl: 'TEXT' },
  { table: 'groups', column: 'edit_token', ddl: 'TEXT' },
  { table: 'groups', column: 'owner_token', ddl: 'TEXT' },
  { table: 'groups', column: 'legacy_owner', ddl: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'groups', column: 'color', ddl: 'TEXT' },
  { table: 'groups', column: 'simplify_debts', ddl: 'INTEGER NOT NULL DEFAULT 1' },
  { table: 'groups', column: 'reminders', ddl: 'INTEGER NOT NULL DEFAULT 1' },
  { table: 'groups', column: 'archived', ddl: 'INTEGER NOT NULL DEFAULT 0' },
  { table: 'groups', column: 'fixed_rates', ddl: "TEXT NOT NULL DEFAULT '{}'" },
  { table: 'groups', column: 'custom_categories', ddl: "TEXT NOT NULL DEFAULT '[]'" },
  { table: 'groups', column: 'last_reminder_at', ddl: 'TEXT' },
  { table: 'members', column: 'weight', ddl: 'REAL NOT NULL DEFAULT 1' },
  { table: 'members', column: 'payment_info', ddl: "TEXT NOT NULL DEFAULT ''" },
  { table: 'members', column: 'photo', ddl: 'TEXT' },
  { table: 'transactions', column: 'receipts', ddl: "TEXT NOT NULL DEFAULT '[]'" },
  { table: 'transactions', column: 'recurrence', ddl: 'TEXT' },
  { table: 'transactions', column: 'recurring_from', ddl: 'TEXT' },
  { table: 'transactions', column: 'recurrence_last', ddl: 'TEXT' },
  { table: 'transactions', column: 'itemization', ddl: 'TEXT' },
  { table: 'transactions', column: 'created_by', ddl: 'TEXT' },
  { table: 'transactions', column: 'updated_by', ddl: 'TEXT' },
  // The group token the device registered with: pushes carry it back so the app can open
  // the group, and a device never receives a stronger token than the one it already had.
  { table: 'devices', column: 'link', ddl: 'TEXT' },
];

type Row = Record<string, unknown>;
type Param = string | number | null;

function all(db: DatabaseSync, sql: string, ...params: Param[]): Row[] {
  return db.prepare(sql).all(...params) as unknown as Row[];
}

function one(db: DatabaseSync, sql: string, ...params: Param[]): Row | undefined {
  return db.prepare(sql).get(...params) as unknown as Row | undefined;
}

/** Secret id: 16 bytes -> 22 base64url chars (groups, read tokens), 9 bytes -> 12 chars (members, transactions, activity). */
export function newId(bytes: number): string {
  return randomBytes(bytes).toString('base64url');
}

export function nowISO(): string {
  return new Date().toISOString();
}

/** A fresh secret token: 16 bytes -> 22 base64url chars. */
function newToken(): string {
  return newId(16);
}

function columnNames(db: DatabaseSync, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Row[];
  return new Set(rows.map((row) => String(row.name)));
}

function metaValue(db: DatabaseSync, key: string): string | null {
  const row = one(db, 'SELECT value FROM meta WHERE key = ?', key);
  return row ? String(row.value) : null;
}

function setMetaValue(db: DatabaseSync, key: string, value: string): void {
  db.prepare(
    'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, value);
}

/**
 * Upgrade an older database in place: missing columns, backfilled tokens, the unique
 * indexes of the three tokens and the schema version. Groups that already exist when
 * the owner token is introduced become "legacy": their old id turns into the edit
 * token and keeps acting as owner until the owner token is used for the first time.
 */
function migrate(db: DatabaseSync): void {
  for (const entry of ADDED_COLUMNS) {
    const columns = columnNames(db, entry.table);
    if (columns.size === 0) continue; // table missing entirely: SCHEMA already created it
    if (columns.has(entry.column)) continue;
    db.exec(`ALTER TABLE ${entry.table} ADD COLUMN ${entry.column} ${entry.ddl}`);
  }

  const updateReadToken = db.prepare(
    "UPDATE groups SET read_token = ? WHERE id = ? AND (read_token IS NULL OR read_token = '')",
  );
  for (const row of all(db, "SELECT id FROM groups WHERE read_token IS NULL OR read_token = ''")) {
    updateReadToken.run(newToken(), String(row.id));
  }

  // Before v2.1 the row id was the edit token: keep those links working.
  db.exec("UPDATE groups SET edit_token = id WHERE edit_token IS NULL OR edit_token = ''");

  const updateOwnerToken = db.prepare(
    'UPDATE groups SET owner_token = ?, legacy_owner = 1 WHERE id = ?',
  );
  for (const row of all(db, "SELECT id FROM groups WHERE owner_token IS NULL OR owner_token = ''")) {
    updateOwnerToken.run(newToken(), String(row.id));
  }

  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS groups_by_read_token ON groups (read_token)');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS groups_by_edit_token ON groups (edit_token)');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS groups_by_owner_token ON groups (owner_token)');
  setMetaValue(db, 'schema_version', String(SCHEMA_VERSION));
}

/** Open (creating or upgrading if needed) the database file of a data directory. */
export function openDatabase(dataDir: string): DatabaseSync {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'cuadra.db'));
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  withTransaction(db, () => migrate(db));
  return db;
}

/** Schema version recorded in the meta table (null when the row is missing). */
export function schemaVersion(db: DatabaseSync): number | null {
  const value = metaValue(db, 'schema_version');
  return value === null ? null : Number(value);
}

/** Run `fn` inside a SQL transaction, rolling back if it throws. */
export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // The transaction was already rolled back by SQLite; nothing to do.
    }
    throw error;
  }
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string' || value === '') return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function parseNullableJson<T>(value: unknown): T | null {
  if (typeof value !== 'string' || value === '') return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed === null ? null : (parsed as T);
  } catch {
    return null;
  }
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function numberOr(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function rowToMember(row: Row): Member {
  return {
    id: String(row.id),
    name: String(row.name),
    color: String(row.color),
    archived: Number(row.archived) === 1,
    weight: numberOr(row.weight, 1),
    paymentInfo: typeof row.payment_info === 'string' ? row.payment_info : '',
    photo: optionalString(row.photo),
  };
}

function rowToGroup(row: Row, members: Member[]): Group {
  const color = optionalString(row.color);
  return {
    id: String(row.id),
    name: String(row.name),
    emoji: String(row.emoji),
    currency: String(row.currency),
    members,
    simplifyDebts: Number(row.simplify_debts) === 1,
    reminders: Number(row.reminders) === 1,
    archived: Number(row.archived) === 1,
    fixedRates: parseJson<Record<string, number>>(row.fixed_rates, {}),
    customCategories: parseJson<Category[]>(row.custom_categories, []),
    ...(color === null ? {} : { color }),
    version: Number(row.version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToTransaction(row: Row): Transaction {
  return {
    id: String(row.id),
    groupId: String(row.group_id),
    kind: String(row.kind) as Transaction['kind'],
    title: String(row.title),
    category: String(row.category),
    amount: Number(row.amount),
    currency: String(row.currency),
    rate: Number(row.rate),
    date: String(row.date),
    payers: parseJson<Payer[]>(row.payers, []),
    split: parseJson<Split>(row.split, { mode: 'equal', parts: [] }),
    note: String(row.note),
    receipts: parseJson<string[]>(row.receipts, []),
    recurrence: parseNullableJson<Recurrence>(row.recurrence),
    recurringFrom: optionalString(row.recurring_from),
    itemization: parseNullableJson<Itemization>(row.itemization),
    createdBy: optionalString(row.created_by),
    updatedBy: optionalString(row.updated_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToActivity(row: Row): Activity {
  return {
    id: String(row.id),
    groupId: String(row.group_id),
    at: String(row.at),
    kind: String(row.kind) as ActivityKind,
    authorId: optionalString(row.author_id),
    targetId: optionalString(row.target_id),
    summary: String(row.summary),
  };
}

/** Bump version + updatedAt and return the new version. Call inside a transaction. */
function bumpVersion(db: DatabaseSync, groupId: string): number {
  db.prepare('UPDATE groups SET version = version + 1, updated_at = ? WHERE id = ?').run(
    nowISO(),
    groupId,
  );
  const row = one(db, 'SELECT version FROM groups WHERE id = ?', groupId);
  return row ? Number(row.version) : 0;
}

/** Bump the version and updatedAt of a group inside an open transaction. */
export function touchGroup(db: DatabaseSync, groupId: string): number {
  return bumpVersion(db, groupId);
}

function listMembers(db: DatabaseSync, groupId: string): Member[] {
  return all(
    db,
    'SELECT * FROM members WHERE group_id = ? ORDER BY position ASC, created_at ASC',
    groupId,
  ).map(rowToMember);
}

/**
 * A group as resolved for one request: the domain group (row id, no tokens), the access
 * its token grants, the token itself and the three secrets. The HTTP layer decides
 * which tokens the caller may see; nothing here depends on where the request came from.
 */
export interface GroupRecord {
  group: Group;
  access: Access;
  /** Token that authenticated this request; responses echo it as `group.id`. */
  token: string;
  readToken: string;
  editToken: string;
  ownerToken: string;
}

function recordFromRow(db: DatabaseSync, row: Row, access: Access, token: string): GroupRecord {
  const groupId = String(row.id);
  return {
    group: rowToGroup(row, listMembers(db, groupId)),
    access,
    token,
    readToken: String(row.read_token),
    editToken: String(row.edit_token),
    ownerToken: String(row.owner_token),
  };
}

/** Full record of a group by its internal id (owner view, for server-side callers). */
export function getGroupRecord(db: DatabaseSync, groupId: string): GroupRecord | null {
  const row = one(db, 'SELECT * FROM groups WHERE id = ?', groupId);
  return row ? recordFromRow(db, row, 'owner', String(row.owner_token)) : null;
}

/**
 * Resolve a `:gid` segment against the three tokens, strongest first. Using the owner
 * token for the first time turns a legacy group (migrated from v2) into a normal one:
 * from then on its edit token grants plain edit access.
 */
export function findGroupByToken(db: DatabaseSync, token: string): GroupRecord | null {
  if (typeof token !== 'string' || token === '') return null;

  const byOwnerToken = one(db, 'SELECT * FROM groups WHERE owner_token = ?', token);
  if (byOwnerToken) {
    if (Number(byOwnerToken.legacy_owner) === 1) {
      db.prepare('UPDATE groups SET legacy_owner = 0 WHERE id = ?').run(String(byOwnerToken.id));
      byOwnerToken.legacy_owner = 0;
    }
    return recordFromRow(db, byOwnerToken, 'owner', token);
  }

  const byEditToken = one(db, 'SELECT * FROM groups WHERE edit_token = ?', token);
  if (byEditToken) {
    const legacy = Number(byEditToken.legacy_owner) === 1;
    return recordFromRow(db, byEditToken, legacy ? 'owner' : 'edit', token);
  }

  const byReadToken = one(db, 'SELECT * FROM groups WHERE read_token = ?', token);
  return byReadToken ? recordFromRow(db, byReadToken, 'read', token) : null;
}

export function getGroup(db: DatabaseSync, groupId: string): Group | null {
  const row = one(db, 'SELECT * FROM groups WHERE id = ?', groupId);
  return row ? rowToGroup(row, listMembers(db, groupId)) : null;
}

function rowToGroupSummary(row: Row): ServerGroupSummary {
  const color = optionalString(row.color);
  return {
    id: String(row.id),
    name: String(row.name),
    emoji: String(row.emoji),
    ...(color === null ? {} : { color }),
    currency: String(row.currency),
    members: Number(row.member_count),
    transactions: Number(row.transaction_count),
    pendingTickets: Number(row.pending_ticket_count),
    archived: Number(row.archived) === 1,
    version: Number(row.version),
    updatedAt: String(row.updated_at),
  };
}

/**
 * Every group of the server with the three counts the list shows, newest activity first.
 * Internal ids only: only the server key may see them (GET /api/groups).
 */
export function listGroupSummaries(db: DatabaseSync): ServerGroupSummary[] {
  return all(
    db,
    `SELECT g.*,
        (SELECT COUNT(*) FROM members m WHERE m.group_id = g.id) AS member_count,
        (SELECT COUNT(*) FROM transactions t WHERE t.group_id = g.id) AS transaction_count,
        (SELECT COUNT(*) FROM tickets k WHERE k.group_id = g.id AND k.status = 'pending')
          AS pending_ticket_count
      FROM groups g
      ORDER BY g.updated_at DESC, g.created_at DESC`,
  ).map(rowToGroupSummary);
}

export interface NewGroup {
  name: string;
  emoji: string;
  currency: string;
  members: string[];
  color?: string;
}

/** Create a group with its three tokens; the owner token identifies it in the response. */
export function createGroup(db: DatabaseSync, input: NewGroup): GroupRecord {
  const groupId = newId(16);
  const readToken = newToken();
  const editToken = newToken();
  const ownerToken = newToken();
  const createdAt = nowISO();
  return withTransaction(db, () => {
    db.prepare(
      `INSERT INTO groups
        (id, name, emoji, currency, read_token, edit_token, owner_token, legacy_owner, color,
         simplify_debts, reminders, archived, fixed_rates, custom_categories, last_reminder_at,
         version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 1, 1, 0, '{}', '[]', NULL, 1, ?, ?)`,
    ).run(
      groupId,
      input.name,
      input.emoji,
      input.currency,
      readToken,
      editToken,
      ownerToken,
      input.color ?? null,
      createdAt,
      createdAt,
    );

    const insertMember = db.prepare(
      `INSERT INTO members
        (id, group_id, name, color, archived, weight, payment_info, photo, position, created_at)
       VALUES (?, ?, ?, ?, 0, 1, '', NULL, ?, ?)`,
    );
    input.members.forEach((name, index) => {
      insertMember.run(
        newId(9),
        groupId,
        name,
        MEMBER_COLORS[index % MEMBER_COLORS.length] as string,
        index,
        createdAt,
      );
    });

    const created = getGroupRecord(db, groupId);
    if (!created) throw new Error('El grupo recién creado no existe');
    return created;
  });
}

export interface GroupPatch {
  name?: string;
  emoji?: string;
  currency?: string;
  color?: string;
  simplifyDebts?: boolean;
  reminders?: boolean;
  archived?: boolean;
  fixedRates?: Record<string, number>;
  customCategories?: Category[];
}

export interface GroupMutation {
  group: Group;
  version: number;
}

export function updateGroup(
  db: DatabaseSync,
  groupId: string,
  patch: GroupPatch,
): GroupMutation | null {
  const current = getGroup(db, groupId);
  if (!current) return null;
  return withTransaction(db, () => {
    db.prepare(
      `UPDATE groups SET
         name = ?, emoji = ?, currency = ?, color = ?, simplify_debts = ?, reminders = ?,
         archived = ?, fixed_rates = ?, custom_categories = ?
       WHERE id = ?`,
    ).run(
      patch.name ?? current.name,
      patch.emoji ?? current.emoji,
      patch.currency ?? current.currency,
      patch.color ?? current.color ?? null,
      (patch.simplifyDebts ?? current.simplifyDebts) ? 1 : 0,
      (patch.reminders ?? current.reminders) ? 1 : 0,
      (patch.archived ?? current.archived) ? 1 : 0,
      JSON.stringify(patch.fixedRates ?? current.fixedRates),
      JSON.stringify(patch.customCategories ?? current.customCategories),
      groupId,
    );
    const version = bumpVersion(db, groupId);
    const group = getGroup(db, groupId);
    if (!group) throw new Error('El grupo desapareció al actualizarlo');
    return { group, version };
  });
}

/** New read token: the old read-only link stops working immediately. */
export function rotateReadToken(db: DatabaseSync, groupId: string): GroupMutation | null {
  if (!getGroup(db, groupId)) return null;
  return withTransaction(db, () => {
    db.prepare('UPDATE groups SET read_token = ? WHERE id = ?').run(newToken(), groupId);
    const version = bumpVersion(db, groupId);
    const group = getGroup(db, groupId);
    if (!group) throw new Error('El grupo desapareció al rotar el enlace');
    return { group, version };
  });
}

/** New edit token: the old edit link stops working immediately. */
export function rotateEditToken(db: DatabaseSync, groupId: string): GroupMutation | null {
  if (!getGroup(db, groupId)) return null;
  return withTransaction(db, () => {
    db.prepare('UPDATE groups SET edit_token = ? WHERE id = ?').run(newToken(), groupId);
    const version = bumpVersion(db, groupId);
    const group = getGroup(db, groupId);
    if (!group) throw new Error('El grupo desapareció al rotar el enlace');
    return { group, version };
  });
}

export function deleteGroup(db: DatabaseSync, groupId: string): boolean {
  const result = db.prepare('DELETE FROM groups WHERE id = ?').run(groupId);
  // Members, transactions, activity, attachments, devices, nudges, tickets and
  // merchants go away through ON DELETE CASCADE.
  return result.changes > 0;
}

export interface MemberMutation {
  member: Member;
  version: number;
}

export interface NewMember {
  name: string;
  weight?: number;
}

export function addMember(
  db: DatabaseSync,
  groupId: string,
  input: NewMember,
): MemberMutation | null {
  if (!getGroup(db, groupId)) return null;
  return withTransaction(db, () => {
    const positionRow = one(
      db,
      'SELECT COALESCE(MAX(position), -1) + 1 AS position FROM members WHERE group_id = ?',
      groupId,
    );
    const position = positionRow ? Number(positionRow.position) : 0;
    const memberId = newId(9);
    db.prepare(
      `INSERT INTO members
        (id, group_id, name, color, archived, weight, payment_info, photo, position, created_at)
       VALUES (?, ?, ?, ?, 0, ?, '', NULL, ?, ?)`,
    ).run(
      memberId,
      groupId,
      input.name,
      MEMBER_COLORS[position % MEMBER_COLORS.length] as string,
      input.weight ?? 1,
      position,
      nowISO(),
    );
    const version = bumpVersion(db, groupId);
    const row = one(db, 'SELECT * FROM members WHERE id = ?', memberId);
    if (!row) throw new Error('El miembro recién creado no existe');
    return { member: rowToMember(row), version };
  });
}

export interface MemberPatch {
  name?: string;
  archived?: boolean;
  weight?: number;
  paymentInfo?: string;
  photo?: string | null;
}

export function updateMember(
  db: DatabaseSync,
  groupId: string,
  memberId: string,
  patch: MemberPatch,
): MemberMutation | null {
  const current = findMember(db, groupId, memberId);
  if (!current) return null;
  return withTransaction(db, () => {
    db.prepare(
      `UPDATE members SET name = ?, archived = ?, weight = ?, payment_info = ?, photo = ?
       WHERE id = ? AND group_id = ?`,
    ).run(
      patch.name ?? current.name,
      (patch.archived ?? current.archived) ? 1 : 0,
      patch.weight ?? current.weight,
      patch.paymentInfo ?? current.paymentInfo,
      patch.photo === undefined ? current.photo : patch.photo,
      memberId,
      groupId,
    );
    const version = bumpVersion(db, groupId);
    const row = one(db, 'SELECT * FROM members WHERE id = ? AND group_id = ?', memberId, groupId);
    if (!row) throw new Error('El miembro desapareció al actualizarlo');
    return { member: rowToMember(row), version };
  });
}

export function findMember(db: DatabaseSync, groupId: string, memberId: string): Member | null {
  const row = one(db, 'SELECT * FROM members WHERE id = ? AND group_id = ?', memberId, groupId);
  return row ? rowToMember(row) : null;
}

/** True when the member appears as a payer, in the split or in an itemised item. */
export function memberInUse(db: DatabaseSync, groupId: string, memberId: string): boolean {
  for (const row of all(
    db,
    'SELECT payers, split, itemization FROM transactions WHERE group_id = ?',
    groupId,
  )) {
    const payers = parseJson<Payer[]>(row.payers, []);
    if (payers.some((payer) => payer.memberId === memberId)) return true;
    const split = parseJson<Split>(row.split, { mode: 'equal', parts: [] });
    if (split.parts.some((part) => part.memberId === memberId)) return true;
    const itemization = parseNullableJson<Itemization>(row.itemization);
    if (itemization?.items.some((item) => item.memberIds.includes(memberId))) return true;
  }
  return false;
}

export function deleteMember(db: DatabaseSync, groupId: string, memberId: string): number | null {
  if (!findMember(db, groupId, memberId)) return null;
  return withTransaction(db, () => {
    db.prepare('DELETE FROM members WHERE id = ? AND group_id = ?').run(memberId, groupId);
    return bumpVersion(db, groupId);
  });
}

export function countTransactions(db: DatabaseSync, groupId: string): number {
  const row = one(db, 'SELECT COUNT(*) AS count FROM transactions WHERE group_id = ?', groupId);
  return row ? Number(row.count) : 0;
}

export function listTransactions(db: DatabaseSync, groupId: string): Transaction[] {
  return all(
    db,
    `SELECT * FROM transactions
     WHERE group_id = ?
     ORDER BY date DESC, created_at DESC, rowid DESC`,
    groupId,
  ).map(rowToTransaction);
}

export function getTransaction(
  db: DatabaseSync,
  groupId: string,
  transactionId: string,
): Transaction | null {
  const row = one(
    db,
    'SELECT * FROM transactions WHERE id = ? AND group_id = ?',
    transactionId,
    groupId,
  );
  return row ? rowToTransaction(row) : null;
}

/**
 * Full snapshot of a group by its internal id. It carries no tokens: the HTTP layer
 * masks ids and adds exactly the tokens the requesting token is allowed to see.
 */
export function getSnapshot(db: DatabaseSync, groupId: string): GroupSnapshot | null {
  const group = getGroup(db, groupId);
  if (!group) return null;
  return { group, access: 'edit', transactions: listTransactions(db, groupId) };
}

export interface TransactionMutation {
  transaction: Transaction;
  version: number;
}

/** Columns shared by insert and update; JSON is serialised here, never in callers. */
function transactionParams(input: TransactionInput): Param[] {
  return [
    input.kind,
    input.title,
    input.category,
    input.amount,
    input.currency,
    input.rate,
    input.date,
    JSON.stringify(input.payers),
    JSON.stringify(input.split),
    input.note,
    JSON.stringify(input.receipts ?? []),
    input.recurrence === null || input.recurrence === undefined
      ? null
      : JSON.stringify(input.recurrence),
    input.itemization === null || input.itemization === undefined
      ? null
      : JSON.stringify(input.itemization),
  ];
}

// -------------------------------------------------------------- idempotency

export interface IdempotentHit {
  transactionId: string;
  /** When the key was stored, so stale entries can be pruned. */
  createdAt: string;
}

/** The transaction a key created in this group, when it was stored at/after `notBefore`. */
export function findIdempotencyKey(
  db: DatabaseSync,
  groupId: string,
  key: string,
  notBefore: string,
): IdempotentHit | null {
  const row = one(
    db,
    'SELECT transaction_id, created_at FROM idempotency WHERE group_id = ? AND key = ? AND created_at >= ?',
    groupId,
    key,
    notBefore,
  );
  return row ? { transactionId: String(row.transaction_id), createdAt: String(row.created_at) } : null;
}

/** Remember which transaction a key created (replacing an expired entry for the key). */
export function saveIdempotencyKey(
  db: DatabaseSync,
  groupId: string,
  key: string,
  transactionId: string,
  at: ISODateTime,
): void {
  db.prepare(
    `INSERT INTO idempotency (group_id, key, transaction_id, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(group_id, key) DO UPDATE SET
       transaction_id = excluded.transaction_id,
       created_at = excluded.created_at`,
  ).run(groupId, key, transactionId, at);
}

/** Drop keys older than `before` (they are no longer honoured). */
export function pruneIdempotencyKeys(db: DatabaseSync, before: string): void {
  db.prepare('DELETE FROM idempotency WHERE created_at < ?').run(before);
}

export function createTransaction(
  db: DatabaseSync,
  groupId: string,
  input: TransactionInput,
  author: string | null,
  idempotencyKey: string | null = null,
): TransactionMutation | null {
  if (!getGroup(db, groupId)) return null;
  return withTransaction(db, () => {
    const transactionId = newId(9);
    const createdAt = nowISO();
    db.prepare(
      `INSERT INTO transactions
        (id, group_id, kind, title, category, amount, currency, rate, date, payers, split, note,
         receipts, recurrence, itemization, created_by, updated_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      transactionId,
      groupId,
      ...transactionParams(input),
      author,
      author,
      createdAt,
      createdAt,
    );
    if (idempotencyKey !== null) {
      saveIdempotencyKey(db, groupId, idempotencyKey, transactionId, createdAt);
      pruneIdempotencyKeys(db, new Date(Date.parse(createdAt) - IDEMPOTENCY_TTL_MS).toISOString());
    }
    const version = bumpVersion(db, groupId);
    const transaction = getTransaction(db, groupId, transactionId);
    if (!transaction) throw new Error('La transacción recién creada no existe');
    return { transaction, version };
  });
}

export function replaceTransaction(
  db: DatabaseSync,
  groupId: string,
  transactionId: string,
  input: TransactionInput,
  author: string | null,
): TransactionMutation | null {
  if (!getTransaction(db, groupId, transactionId)) return null;
  return withTransaction(db, () => {
    db.prepare(
      `UPDATE transactions SET
         kind = ?, title = ?, category = ?, amount = ?, currency = ?, rate = ?, date = ?,
         payers = ?, split = ?, note = ?, receipts = ?, recurrence = ?, itemization = ?,
         updated_by = ?, updated_at = ?
       WHERE id = ? AND group_id = ?`,
    ).run(
      ...transactionParams(input),
      author,
      nowISO(),
      transactionId,
      groupId,
    );
    const version = bumpVersion(db, groupId);
    const transaction = getTransaction(db, groupId, transactionId);
    if (!transaction) throw new Error('La transacción desapareció al actualizarla');
    return { transaction, version };
  });
}

export function deleteTransaction(
  db: DatabaseSync,
  groupId: string,
  transactionId: string,
): number | null {
  if (!getTransaction(db, groupId, transactionId)) return null;
  return withTransaction(db, () => {
    db.prepare('DELETE FROM transactions WHERE id = ? AND group_id = ?').run(transactionId, groupId);
    // A ticket that had been filed as this movement goes back to the inbox.
    reopenTicketsForTransaction(db, groupId, transactionId);
    return bumpVersion(db, groupId);
  });
}

// ------------------------------------------------------------------- tickets

/** What the last resolved ticket of a seller became, used to prefill the next one. */
export interface MerchantSuggestion {
  title: string;
  category: string;
}

function rowToQr(row: Row): TicketQr | null {
  const nif = optionalString(row.qr_nif);
  if (nif === null) return null;
  return {
    nif,
    numserie: typeof row.qr_numserie === 'string' ? row.qr_numserie : '',
    verifiable: Number(row.qr_verifiable) === 1,
    url: typeof row.qr_url === 'string' ? row.qr_url : '',
  };
}

function rowToTicket(row: Row): Ticket {
  return {
    id: String(row.id),
    groupId: String(row.group_id),
    status: String(row.status) as TicketStatus,
    qr: rowToQr(row),
    amount: row.amount === null || row.amount === undefined ? null : Number(row.amount),
    currency: String(row.currency),
    date: optionalString(row.date),
    merchant: typeof row.merchant === 'string' ? row.merchant : '',
    attachmentId: optionalString(row.attachment_id),
    note: typeof row.note === 'string' ? row.note : '',
    suggestion: null,
    transactionId: optionalString(row.transaction_id),
    createdBy: optionalString(row.created_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

/** Learned NIF -> { title, category } of the group, for the prefill of new tickets. */
function merchantSuggestions(db: DatabaseSync, groupId: string): Map<string, MerchantSuggestion> {
  const map = new Map<string, MerchantSuggestion>();
  for (const row of all(
    db,
    'SELECT nif, title, category FROM merchants WHERE group_id = ?',
    groupId,
  )) {
    map.set(String(row.nif), { title: String(row.title), category: String(row.category) });
  }
  return map;
}

function withSuggestion(
  ticket: Ticket,
  suggestions: Map<string, MerchantSuggestion>,
): Ticket {
  if (ticket.qr === null) return ticket;
  const hit = suggestions.get(ticket.qr.nif);
  return hit ? { ...ticket, suggestion: { title: hit.title, category: hit.category } } : ticket;
}

/** Inbox of a group, newest first; `status` null lists every ticket. */
export function listTickets(
  db: DatabaseSync,
  groupId: string,
  status: TicketStatus | null,
): Ticket[] {
  const suggestions = merchantSuggestions(db, groupId);
  const rows =
    status === null
      ? all(
          db,
          'SELECT * FROM tickets WHERE group_id = ? ORDER BY created_at DESC, rowid DESC',
          groupId,
        )
      : all(
          db,
          `SELECT * FROM tickets WHERE group_id = ? AND status = ?
           ORDER BY created_at DESC, rowid DESC`,
          groupId,
          status,
        );
  return rows.map((row) => withSuggestion(rowToTicket(row), suggestions));
}

export function getTicket(
  db: DatabaseSync,
  groupId: string,
  ticketId: string,
): Ticket | null {
  const row = one(
    db,
    'SELECT * FROM tickets WHERE id = ? AND group_id = ?',
    ticketId,
    groupId,
  );
  return row ? withSuggestion(rowToTicket(row), merchantSuggestions(db, groupId)) : null;
}

/** The ticket of this seller + series/number already in the group, or null. */
export function findTicketByQr(
  db: DatabaseSync,
  groupId: string,
  nif: string,
  numserie: string,
): Ticket | null {
  const row = one(
    db,
    'SELECT * FROM tickets WHERE group_id = ? AND qr_nif = ? AND qr_numserie = ?',
    groupId,
    nif,
    numserie,
  );
  return row ? withSuggestion(rowToTicket(row), merchantSuggestions(db, groupId)) : null;
}

export interface NewTicket {
  /** Data read from the QR, or null for a photo / manual ticket. */
  qr: Pick<VerifactuQr, 'nif' | 'numserie' | 'verifiable' | 'url'> | null;
  amount: number | null;
  currency: string;
  date: string | null;
  merchant: string;
  attachmentId: string | null;
  note: string;
}

export interface TicketMutation {
  ticket: Ticket;
  version: number;
}

export function createTicket(
  db: DatabaseSync,
  groupId: string,
  input: NewTicket,
  author: string | null,
): TicketMutation | null {
  if (!getGroup(db, groupId)) return null;
  return withTransaction(db, () => {
    const ticketId = newId(9);
    const createdAt = nowISO();
    const qr = input.qr;
    db.prepare(
      `INSERT INTO tickets
        (id, group_id, status, qr_nif, qr_numserie, qr_verifiable, qr_url, amount, currency, date,
         merchant, attachment_id, note, transaction_id, created_by, created_at, updated_at)
       VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    ).run(
      ticketId,
      groupId,
      qr === null ? null : qr.nif,
      qr === null ? null : qr.numserie,
      qr === null ? null : qr.verifiable ? 1 : 0,
      qr === null ? null : qr.url,
      input.amount,
      input.currency,
      input.date,
      input.merchant,
      input.attachmentId,
      input.note,
      author,
      createdAt,
      createdAt,
    );
    const version = bumpVersion(db, groupId);
    const ticket = getTicket(db, groupId, ticketId);
    if (!ticket) throw new Error('El ticket recién creado no existe');
    return { ticket, version };
  });
}

export interface TicketPatch {
  status?: TicketStatus;
  transactionId?: string | null;
  amount?: number | null;
  date?: string | null;
  merchant?: string;
  attachmentId?: string | null;
  note?: string;
}

export function updateTicket(
  db: DatabaseSync,
  groupId: string,
  ticketId: string,
  patch: TicketPatch,
): TicketMutation | null {
  const current = getTicket(db, groupId, ticketId);
  if (!current) return null;
  return withTransaction(db, () => {
    db.prepare(
      `UPDATE tickets SET
         status = ?, transaction_id = ?, amount = ?, date = ?, merchant = ?, attachment_id = ?,
         note = ?, updated_at = ?
       WHERE id = ? AND group_id = ?`,
    ).run(
      patch.status ?? current.status,
      patch.transactionId === undefined ? current.transactionId : patch.transactionId,
      patch.amount === undefined ? current.amount : patch.amount,
      patch.date === undefined ? current.date : patch.date,
      patch.merchant ?? current.merchant,
      patch.attachmentId === undefined ? current.attachmentId : patch.attachmentId,
      patch.note ?? current.note,
      nowISO(),
      ticketId,
      groupId,
    );
    const version = bumpVersion(db, groupId);
    const ticket = getTicket(db, groupId, ticketId);
    if (!ticket) throw new Error('El ticket desapareció al actualizarlo');
    return { ticket, version };
  });
}

export function deleteTicket(
  db: DatabaseSync,
  groupId: string,
  ticketId: string,
): number | null {
  if (!getTicket(db, groupId, ticketId)) return null;
  return withTransaction(db, () => {
    db.prepare('DELETE FROM tickets WHERE id = ? AND group_id = ?').run(ticketId, groupId);
    return bumpVersion(db, groupId);
  });
}

/** Remember what a seller's ticket became, so the next one is prefilled. */
export function upsertMerchant(
  db: DatabaseSync,
  groupId: string,
  nif: string,
  suggestion: MerchantSuggestion,
  at: ISODateTime,
): void {
  db.prepare(
    `INSERT INTO merchants (group_id, nif, title, category, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(group_id, nif) DO UPDATE SET
       title = excluded.title,
       category = excluded.category,
       updated_at = excluded.updated_at`,
  ).run(groupId, nif, suggestion.title, suggestion.category, at);
}

/** Put back into the inbox the tickets that had been filed as this movement. */
export function reopenTicketsForTransaction(
  db: DatabaseSync,
  groupId: string,
  transactionId: string,
): void {
  db.prepare(
    `UPDATE tickets SET status = 'pending', transaction_id = NULL, updated_at = ?
     WHERE group_id = ? AND transaction_id = ?`,
  ).run(nowISO(), groupId, transactionId);
}

// ------------------------------------------------------------------ activity

export interface NewActivity {
  kind: ActivityKind;
  authorId: string | null;
  targetId: string | null;
  summary: string;
  /** Timestamp of the entry; defaults to now. Kept strictly increasing per group. */
  at?: ISODateTime;
}

/**
 * Append one history entry. Timestamps inside a group are forced to increase, so
 * paginating with `before=<at>` never skips entries created in the same millisecond.
 */
export function appendActivity(db: DatabaseSync, groupId: string, entry: NewActivity): Activity {
  const last = one(db, 'SELECT MAX(at) AS at FROM activity WHERE group_id = ?', groupId);
  const lastAt = last && typeof last.at === 'string' ? last.at : null;
  let at = entry.at ?? nowISO();
  if (lastAt !== null && at <= lastAt) {
    const bumped = new Date(Date.parse(lastAt) + 1).toISOString();
    at = bumped > lastAt ? bumped : lastAt;
  }
  const id = newId(9);
  db.prepare(
    `INSERT INTO activity (id, group_id, at, kind, author_id, target_id, summary)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, groupId, at, entry.kind, entry.authorId, entry.targetId, entry.summary);
  return {
    id,
    groupId,
    at,
    kind: entry.kind,
    authorId: entry.authorId,
    targetId: entry.targetId,
    summary: entry.summary,
  };
}

/** Newest first, `limit` entries after the `before` cursor, plus the next cursor. */
export function listActivity(
  db: DatabaseSync,
  groupId: string,
  limit: number,
  before: string | null,
): ActivityPage {
  const rows =
    before === null
      ? all(
          db,
          'SELECT * FROM activity WHERE group_id = ? ORDER BY at DESC LIMIT ?',
          groupId,
          limit + 1,
        )
      : all(
          db,
          'SELECT * FROM activity WHERE group_id = ? AND at < ? ORDER BY at DESC LIMIT ?',
          groupId,
          before,
          limit + 1,
        );
  const items = rows.slice(0, limit).map(rowToActivity);
  const next = rows.length > limit ? (items[items.length - 1]?.at ?? null) : null;
  return { items, next };
}

// ------------------------------------------------------------------ devices

export interface DeviceRecord {
  token: string;
  groupId: string;
  memberId: string | null;
  platform: string;
  /** Group token used to register (owner, edit or read link), or null for old rows. */
  link: string | null;
  createdAt: string;
}

export interface NewDevice {
  token: string;
  memberId: string | null;
  platform: string;
  link?: string | null;
}

export function upsertDevice(db: DatabaseSync, groupId: string, device: NewDevice): void {
  db.prepare(
    `INSERT INTO devices (token, group_id, member_id, platform, link, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(token, group_id) DO UPDATE SET
       member_id = excluded.member_id,
       platform = excluded.platform,
       link = excluded.link`,
  ).run(device.token, groupId, device.memberId, device.platform, device.link ?? null, nowISO());
}

export function deleteDevice(db: DatabaseSync, groupId: string, token: string): boolean {
  const result = db
    .prepare('DELETE FROM devices WHERE group_id = ? AND token = ?')
    .run(groupId, token);
  return result.changes > 0;
}

/** Tokens the push service reported as DeviceNotRegistered (every group they were in). */
export function deleteDeviceTokens(db: DatabaseSync, tokens: readonly string[]): void {
  const remove = db.prepare('DELETE FROM devices WHERE token = ?');
  for (const token of tokens) remove.run(token);
}

export function listDevices(db: DatabaseSync, groupId: string): DeviceRecord[] {
  return all(db, 'SELECT * FROM devices WHERE group_id = ? ORDER BY created_at ASC', groupId).map(
    (row) => ({
      token: String(row.token),
      groupId: String(row.group_id),
      memberId: optionalString(row.member_id),
      platform: String(row.platform),
      link: optionalString(row.link),
      createdAt: String(row.created_at),
    }),
  );
}

// -------------------------------------------------------------- attachments

export interface NewAttachment {
  id: string;
  contentType: string;
  size: number;
}

export function insertAttachment(
  db: DatabaseSync,
  groupId: string,
  attachment: NewAttachment,
): Attachment {
  const createdAt = nowISO();
  db.prepare(
    `INSERT INTO attachments (id, group_id, content_type, size, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(attachment.id, groupId, attachment.contentType, attachment.size, createdAt);
  return {
    id: attachment.id,
    groupId,
    contentType: attachment.contentType,
    size: attachment.size,
    createdAt,
  };
}

export function getAttachment(
  db: DatabaseSync,
  groupId: string,
  attachmentId: string,
): Attachment | null {
  const row = one(
    db,
    'SELECT * FROM attachments WHERE id = ? AND group_id = ?',
    attachmentId,
    groupId,
  );
  return row
    ? {
        id: String(row.id),
        groupId: String(row.group_id),
        contentType: String(row.content_type),
        size: Number(row.size),
        createdAt: String(row.created_at),
      }
    : null;
}

export function deleteAttachment(
  db: DatabaseSync,
  groupId: string,
  attachmentId: string,
): boolean {
  const result = db
    .prepare('DELETE FROM attachments WHERE id = ? AND group_id = ?')
    .run(attachmentId, groupId);
  return result.changes > 0;
}

/**
 * True when a transaction receipt, a member photo or a ticket photo still points at the
 * attachment.
 */
export function attachmentInUse(
  db: DatabaseSync,
  groupId: string,
  attachmentId: string,
): boolean {
  for (const row of all(db, 'SELECT receipts FROM transactions WHERE group_id = ?', groupId)) {
    if (parseJson<string[]>(row.receipts, []).includes(attachmentId)) return true;
  }
  const photo = one(
    db,
    'SELECT COUNT(*) AS count FROM members WHERE group_id = ? AND photo = ?',
    groupId,
    attachmentId,
  );
  if (photo && Number(photo.count) > 0) return true;
  const ticket = one(
    db,
    'SELECT COUNT(*) AS count FROM tickets WHERE group_id = ? AND attachment_id = ?',
    groupId,
    attachmentId,
  );
  return ticket ? Number(ticket.count) > 0 : false;
}

// ------------------------------------------------------------------- nudges

export function recordNudge(
  db: DatabaseSync,
  groupId: string,
  fromId: string,
  toId: string,
  at: ISODateTime,
): void {
  db.prepare('INSERT INTO nudges (group_id, from_id, to_id, at) VALUES (?, ?, ?, ?)').run(
    groupId,
    fromId,
    toId,
    at,
  );
}

/** Most recent nudge from `fromId` to `toId`, or null (rate limit of 12 h). */
export function lastNudgeAt(
  db: DatabaseSync,
  groupId: string,
  fromId: string,
  toId: string,
): string | null {
  const row = one(
    db,
    `SELECT at FROM nudges WHERE group_id = ? AND from_id = ? AND to_id = ?
     ORDER BY at DESC LIMIT 1`,
    groupId,
    fromId,
    toId,
  );
  return row && typeof row.at === 'string' ? row.at : null;
}

// ------------------------------------------------- recurring and reminders

export interface RecurringTemplate {
  transaction: Transaction;
  /** Last date a copy was generated for (server bookkeeping, not part of the API). */
  lastDate: string | null;
}

export function listRecurringTemplates(db: DatabaseSync, groupId: string): RecurringTemplate[] {
  return all(
    db,
    `SELECT * FROM transactions
     WHERE group_id = ? AND recurrence IS NOT NULL AND recurrence != ''
     ORDER BY date ASC, created_at ASC`,
    groupId,
  ).map((row) => ({
    transaction: rowToTransaction(row),
    lastDate: optionalString(row.recurrence_last),
  }));
}

/** Insert the copy of a recurring template for `date`; returns the new transaction id. */
export function insertRecurringCopy(
  db: DatabaseSync,
  groupId: string,
  template: Transaction,
  date: string,
): string {
  const id = newId(9);
  const createdAt = nowISO();
  db.prepare(
    `INSERT INTO transactions
      (id, group_id, kind, title, category, amount, currency, rate, date, payers, split, note,
       receipts, recurrence, recurring_from, itemization, created_by, updated_by,
       created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', NULL, ?, ?, ?, NULL, ?, ?)`,
  ).run(
    id,
    groupId,
    template.kind,
    template.title,
    template.category,
    template.amount,
    template.currency,
    template.rate,
    date,
    JSON.stringify(template.payers),
    JSON.stringify(template.split),
    template.note,
    template.id,
    template.itemization === null ? null : JSON.stringify(template.itemization),
    template.createdBy,
    createdAt,
    createdAt,
  );
  return id;
}

export function setRecurrenceLast(
  db: DatabaseSync,
  transactionId: string,
  date: string,
): void {
  db.prepare('UPDATE transactions SET recurrence_last = ? WHERE id = ?').run(date, transactionId);
}

/** Ids of the groups that hold at least one recurring template. */
export function listRecurringGroupIds(db: DatabaseSync): string[] {
  return all(
    db,
    "SELECT DISTINCT group_id FROM transactions WHERE recurrence IS NOT NULL AND recurrence != ''",
  ).map((row) => String(row.group_id));
}

export interface ReminderCandidate {
  group: Group;
  lastReminderAt: string | null;
}

/**
 * Groups with automatic reminders that were never reminded or whose last reminder is
 * older than `olderThan` (an ISO timestamp), newest activity first.
 */
export function listReminderCandidates(db: DatabaseSync, olderThan: string): ReminderCandidate[] {
  const rows = all(
    db,
    `SELECT * FROM groups
     WHERE reminders = 1 AND archived = 0 AND (last_reminder_at IS NULL OR last_reminder_at < ?)
     ORDER BY created_at ASC`,
    olderThan,
  );
  return rows.map((row) => {
    const groupId = String(row.id);
    return {
      group: rowToGroup(row, listMembers(db, groupId)),
      lastReminderAt: optionalString(row.last_reminder_at),
    };
  });
}

export function markReminderSent(db: DatabaseSync, groupId: string, at: ISODateTime): void {
  db.prepare('UPDATE groups SET last_reminder_at = ? WHERE id = ?').run(at, groupId);
}

// --------------------------------------------------------------------- chat

function rowToChatMessage(row: Row): ChatMessage {
  return {
    id: String(row.id),
    groupId: String(row.group_id),
    conversationId: String(row.conversation_id),
    role: String(row.role) as ChatMessage['role'],
    authorId: optionalString(row.author_id),
    text: typeof row.text === 'string' ? row.text : '',
    attachmentIds: parseJson<string[]>(row.attachment_ids, []),
    drafts: parseJson<ExpenseDraft[]>(row.drafts, []),
    status: String(row.status) as ChatStatus,
    replyTo: optionalString(row.reply_to),
    transactionIds: parseJson<string[]>(row.transaction_ids, []),
    createdAt: String(row.created_at),
  };
}

/**
 * Timestamp of a new message, forced to increase inside the group so `after=<created_at>`
 * never skips a message written in the same millisecond (same rule as the activity log).
 */
function nextChatTimestamp(db: DatabaseSync, groupId: string): ISODateTime {
  const last = one(
    db,
    'SELECT MAX(created_at) AS at FROM chat_messages WHERE group_id = ?',
    groupId,
  );
  const lastAt = last && typeof last.at === 'string' ? last.at : null;
  const at = nowISO();
  if (lastAt === null || at > lastAt) return at;
  return new Date(Date.parse(lastAt) + 1).toISOString();
}

export interface ChatQuery {
  /** Member id of the conversation, or null for every conversation of the group. */
  conversationId: string | null;
  /** Only messages created strictly after this timestamp. */
  after: ISODateTime | null;
  limit: number;
}

/** A conversation (or all of them) oldest first, which is how the app renders it. */
export function listChatMessages(
  db: DatabaseSync,
  groupId: string,
  query: ChatQuery,
): ChatMessage[] {
  const clauses = ['group_id = ?'];
  const params: Param[] = [groupId];
  if (query.conversationId !== null) {
    clauses.push('conversation_id = ?');
    params.push(query.conversationId);
  }
  if (query.after !== null) {
    clauses.push('created_at > ?');
    params.push(query.after);
  }
  params.push(query.limit);
  return all(
    db,
    `SELECT * FROM chat_messages WHERE ${clauses.join(' AND ')}
     ORDER BY created_at ASC, rowid ASC LIMIT ?`,
    ...params,
  ).map(rowToChatMessage);
}

/** User messages waiting for an answer, across every conversation, oldest first. */
export function listPendingChatMessages(db: DatabaseSync, groupId: string): ChatMessage[] {
  return all(
    db,
    `SELECT * FROM chat_messages
     WHERE group_id = ? AND role = 'user' AND status = 'pending'
     ORDER BY created_at ASC, rowid ASC`,
    groupId,
  ).map(rowToChatMessage);
}

export function getChatMessage(
  db: DatabaseSync,
  groupId: string,
  messageId: string,
): ChatMessage | null {
  const row = one(
    db,
    'SELECT * FROM chat_messages WHERE id = ? AND group_id = ?',
    messageId,
    groupId,
  );
  return row ? rowToChatMessage(row) : null;
}

export interface NewChatMessage {
  /** The member whose conversation this is (member id), also the author of user messages. */
  conversationId: string;
  role: ChatMessage['role'];
  authorId: string | null;
  text: string;
  attachmentIds: string[];
  drafts?: ExpenseDraft[];
  status: ChatStatus;
  replyTo?: string | null;
}

export interface ChatMutation {
  message: ChatMessage;
  version: number;
}

function insertChatMessage(
  db: DatabaseSync,
  groupId: string,
  input: NewChatMessage,
): string {
  const id = newId(9);
  db.prepare(
    `INSERT INTO chat_messages
      (id, group_id, conversation_id, role, author_id, text, attachment_ids, drafts, status,
       reply_to, transaction_ids, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?)`,
  ).run(
    id,
    groupId,
    input.conversationId,
    input.role,
    input.authorId,
    input.text,
    JSON.stringify(input.attachmentIds),
    JSON.stringify(input.drafts ?? []),
    input.status,
    input.replyTo ?? null,
    nextChatTimestamp(db, groupId),
  );
  return id;
}

export function createChatMessage(
  db: DatabaseSync,
  groupId: string,
  input: NewChatMessage,
): ChatMutation | null {
  if (!getGroup(db, groupId)) return null;
  return withTransaction(db, () => {
    const messageId = insertChatMessage(db, groupId, input);
    const version = bumpVersion(db, groupId);
    const message = getChatMessage(db, groupId, messageId);
    if (!message) throw new Error('El mensaje recién creado no existe');
    return { message, version };
  });
}

/**
 * Assistant answer to a user message: marks the question answered (or failed) and appends
 * the reply in the same conversation. One version bump for both changes.
 */
export function replyToChatMessage(
  db: DatabaseSync,
  groupId: string,
  messageId: string,
  input: { text: string; drafts: ExpenseDraft[]; error: boolean },
): ChatMutation | null {
  const original = getChatMessage(db, groupId, messageId);
  if (!original) return null;
  return withTransaction(db, () => {
    db.prepare('UPDATE chat_messages SET status = ? WHERE id = ? AND group_id = ?').run(
      input.error ? 'error' : 'answered',
      messageId,
      groupId,
    );
    const replyId = insertChatMessage(db, groupId, {
      conversationId: original.conversationId,
      role: 'assistant',
      authorId: null,
      text: input.text,
      attachmentIds: [],
      drafts: input.drafts,
      status: 'answered',
      replyTo: messageId,
    });
    const version = bumpVersion(db, groupId);
    const message = getChatMessage(db, groupId, replyId);
    if (!message) throw new Error('La respuesta recién creada no existe');
    return { message, version };
  });
}

/** Remember which movements a draft of this message became. */
export function updateChatTransactions(
  db: DatabaseSync,
  groupId: string,
  messageId: string,
  transactionIds: string[],
): ChatMutation | null {
  if (!getChatMessage(db, groupId, messageId)) return null;
  return withTransaction(db, () => {
    db.prepare('UPDATE chat_messages SET transaction_ids = ? WHERE id = ? AND group_id = ?').run(
      JSON.stringify(transactionIds),
      messageId,
      groupId,
    );
    const version = bumpVersion(db, groupId);
    const message = getChatMessage(db, groupId, messageId);
    if (!message) throw new Error('El mensaje actualizado no existe');
    return { message, version };
  });
}

// ----------------------------------------------------------- ticket merchants

/** Shop of a filed ticket: its name when typed, else its NIF. */
export interface TicketMerchant {
  merchant: string;
  nif: string;
}

/**
 * For every transaction of the group that came from a ticket: the merchant to use for the
 * purchase memory (the ticket name, else its NIF). Tickets without a transaction never
 * count: only money actually spent has a price.
 */
export function listTicketMerchants(
  db: DatabaseSync,
  groupId: string,
): Map<string, TicketMerchant> {
  const map = new Map<string, TicketMerchant>();
  for (const row of all(
    db,
    `SELECT transaction_id, merchant, qr_nif FROM tickets
     WHERE group_id = ? AND transaction_id IS NOT NULL`,
    groupId,
  )) {
    const transactionId = optionalString(row.transaction_id);
    if (transactionId === null) continue;
    map.set(transactionId, {
      merchant: typeof row.merchant === 'string' ? row.merchant.trim() : '',
      nif: optionalString(row.qr_nif) ?? '',
    });
  }
  return map;
}
