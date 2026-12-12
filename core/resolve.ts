// Turning what the model (or the user) typed into ids.
//
// Groups: a bare id, a share link that contains "/g/<id>" and the name of a group
// this device knows (case/accent-insensitive, unique prefix allowed).
// Members: an id, a name, or a unique prefix of a name.
//
// A reference that matches nothing or matches several things is the caller's mistake,
// so it is a UsageError: the CLI answers exit code 2 and lists the options.

import type { Group, Member } from '../shared/types.ts';
import { UsageError } from './errors.ts';
import type { RegistryEntry } from './registry.ts';

/** Lower case, no accents, single spaces: the comparison form used everywhere. */
export function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const GROUP_ID_IN_LINK = /\/(?:g|groups)\/([A-Za-z0-9_-]{6,})/;
const BARE_ID = /^[A-Za-z0-9_-]{16,}$/;

/** The id inside a share link ("https://host/#/g/<id>", "/g/<id>"), or null. */
export function groupIdFromLink(value: string): string | null {
  const text = value.trim();
  const match = GROUP_ID_IN_LINK.exec(text);
  if (match) return match[1];
  // Tolerate "g/<id>" without the leading slash.
  const loose = /^#?\/?(?:g|groups)\/([A-Za-z0-9_-]{6,})$/.exec(text);
  return loose ? loose[1] : null;
}

/** Group ids are 22 base64url chars; anything that long and clean is taken as one. */
export function looksLikeGroupId(value: string): boolean {
  return BARE_ID.test(value.trim());
}

/**
 * Resolve the `group` argument to a group id.
 * Ids and links are trusted as they are (the API answers 404 if they are wrong);
 * names are looked up in the local registry, exact match first, then unique prefix.
 */
export function resolveGroupId(reference: string, entries: RegistryEntry[]): string {
  const text = reference.trim();
  if (text === '') {
    throw new UsageError(
      'Dime de qué grupo hablas: su id, su enlace o su nombre tal y como lo conoces.',
    );
  }

  const fromLink = groupIdFromLink(text);
  if (fromLink !== null) return fromLink;

  // A known name wins over the id heuristic: a group called "piso-de-chamberi" is a name,
  // not a 16-character token.
  const wanted = normalize(text);
  const exact = entries.filter((entry) => normalize(entry.name) === wanted);
  if (exact.length === 1) return exact[0].id;
  if (exact.length > 1) throw new UsageError(ambiguousGroup(text, exact));

  if (looksLikeGroupId(text)) return text;

  const prefixed = entries.filter((entry) => normalize(entry.name).startsWith(wanted));
  if (prefixed.length === 1) return prefixed[0].id;
  if (prefixed.length > 1) throw new UsageError(ambiguousGroup(text, prefixed));

  // "cádiz" for "Viaje a Cádiz": a whole word of the name, when nothing else matched.
  if (wanted.length >= 3) {
    const byWord = entries.filter((entry) =>
      normalize(entry.name)
        .split(/[^a-z0-9]+/)
        .some((word) => word.startsWith(wanted)),
    );
    if (byWord.length === 1) return byWord[0].id;
    if (byWord.length > 1) throw new UsageError(ambiguousGroup(text, byWord));
  }

  throw new UsageError(`No conozco ningún grupo llamado «${text}». ${knownGroups(entries)}`);
}

/** Resolve a member name (or id) inside a group. */
export function resolveMember(group: Group, reference: string): Member {
  const text = reference.trim();
  if (text === '') {
    throw new UsageError(`Dime qué persona del grupo «${group.name}»: ${memberOptions(group)}.`);
  }

  const byId = group.members.find((member) => member.id === text);
  if (byId) return byId;

  const wanted = normalize(text);
  const exact = group.members.filter((member) => normalize(member.name) === wanted);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) throw new UsageError(ambiguousMember(group, text, exact));

  const prefixed = group.members.filter((member) => normalize(member.name).startsWith(wanted));
  if (prefixed.length === 1) return prefixed[0];
  if (prefixed.length > 1) throw new UsageError(ambiguousMember(group, text, prefixed));

  throw new UsageError(`«${text}» no es nadie en el grupo «${group.name}». ${memberOptions(group)}.`);
}

/** "Ana, Luis y Marta (archivado)" — the list shown when a name does not match. */
export function memberOptions(group: Group): string {
  if (group.members.length === 0) return 'el grupo no tiene miembros';
  return `miembros: ${group.members
    .map((member) => (member.archived ? `${member.name} (archivado)` : member.name))
    .join(', ')}`;
}

function knownGroups(entries: RegistryEntry[]): string {
  if (entries.length === 0) {
    return 'Todavía no conozco ningún grupo: créalo o añádelo con su enlace.';
  }
  const names = entries.map((entry) => `«${entry.name}»`).join(', ');
  return `Los grupos que conozco son ${names}. También puedes darme un id o un enlace.`;
}

function ambiguousGroup(text: string, candidates: RegistryEntry[]): string {
  return (
    `«${text}» encaja con varios grupos: ${candidates.map((entry) => `«${entry.name}»`).join(', ')}. ` +
    'Dime el nombre completo o el id.'
  );
}

function ambiguousMember(group: Group, text: string, candidates: Member[]): string {
  return (
    `«${text}» puede ser ${candidates.map((member) => member.name).join(' o ')} en «${group.name}». ` +
    'Escribe el nombre completo.'
  );
}
