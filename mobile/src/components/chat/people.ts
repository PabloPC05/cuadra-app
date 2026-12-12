// Small helpers shared by the draft card of the chat and the confirmation form: which
// people a draft involves and how to say their names in a sentence.

import type { ExpenseDraft, Member } from '@/lib/domain';

/** Everyone a draft involves: the union of the item lines, or its member list. */
export function draftPeopleIds(draft: ExpenseDraft): string[] {
  if (draft.items.length === 0) return [...new Set(draft.memberIds)];
  return [...new Set(draft.items.flatMap((item) => item.memberIds))];
}

/** Names of those members, skipping ones that are no longer in the group. */
export function draftPeopleNames(draft: ExpenseDraft, members: Member[]): string[] {
  return draftPeopleIds(draft)
    .map((id) => members.find((member) => member.id === id)?.name ?? '')
    .filter((name) => name !== '');
}

/** "Marta", "Marta e Irene", "Marta, Irene y Dani", "Marta, Irene, Dani y 2 más". */
export function joinNames(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length <= 3) return `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
  return `${names.slice(0, 3).join(', ')} y ${names.length - 3} más`;
}

/** "1 artículo" / "6 artículos". */
export function itemCountLabel(count: number): string {
  return count === 1 ? '1 artículo' : `${count} artículos`;
}
