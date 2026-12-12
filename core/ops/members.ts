// Members of a group: add, rename, archive, change their defaults, and how to pay them.

import { parsePaymentInfo } from '../../shared/domain.ts';
import type { UpdateMemberBody } from '../../shared/api.ts';
import type { Group, Member } from '../../shared/types.ts';
import type { Cuadra, OpResult } from '../cuadra.ts';
import { ToolError } from '../errors.ts';
import { parseAmount } from '../money.ts';
import { money, nameOf, memberNames } from '../texts.ts';
import { resolveMember } from '../resolve.ts';

// --------------------------------------------------------------- add_member

export async function addMember(
  c: Cuadra,
  input: { group: string; name: string; weight?: number; as_member?: string },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const author = c.authorFor(group, input.as_member);
  const name = input.name.trim();
  if (name === '') throw new ToolError('El nombre del miembro no puede estar vacío.');
  const member = await c.client.addMember(
    group.id,
    input.weight === undefined ? { name } : { name, weight: input.weight },
    author,
  );
  return {
    text: `Añadido «${member.name}» a «${group.name}». Ahora el grupo tiene ${group.members.length + 1} miembros.`,
    data: { member: { id: member.id, name: member.name, archived: member.archived } },
  };
}

// ------------------------------------------------------------ rename_member

export async function renameMember(
  c: Cuadra,
  input: { group: string; member: string; new_name: string; as_member?: string },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const author = c.authorFor(group, input.as_member);
  const member = resolveMember(group, input.member);
  const newName = input.new_name.trim();
  if (newName === '') throw new ToolError('El nombre nuevo no puede estar vacío.');
  const updated = await c.client.updateMember(group.id, member.id, { name: newName }, author);
  return {
    text: `«${member.name}» ahora se llama «${updated.name}» en «${group.name}».`,
    data: { member: { id: updated.id, name: updated.name, archived: updated.archived } },
  };
}

// ----------------------------------------------------------- archive_member

export async function archiveMember(
  c: Cuadra,
  input: { group: string; member: string; archived?: boolean; as_member?: string },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const author = c.authorFor(group, input.as_member);
  const member = resolveMember(group, input.member);
  const archived = input.archived ?? true;
  const updated = await c.client.updateMember(group.id, member.id, { archived }, author);
  return {
    text: archived
      ? `«${updated.name}» queda archivado en «${group.name}»: sigue en los movimientos antiguos, pero no entrará en los repartos nuevos.`
      : `«${updated.name}» vuelve a estar activo en «${group.name}».`,
    data: { member: { id: updated.id, name: updated.name, archived: updated.archived } },
  };
}

// ------------------------------------------------------------- update_member

export async function updateMember(
  c: Cuadra,
  input: {
    group: string;
    member: string;
    name?: string;
    weight?: number;
    payment_info?: string;
    include_in_new?: boolean;
    as_member?: string;
  },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const author = c.authorFor(group, input.as_member);
  const member = resolveMember(group, input.member);
  const patch: UpdateMemberBody = {};
  const changes: string[] = [];
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (name === '') throw new ToolError('El nombre nuevo no puede estar vacío.');
    patch.name = name;
    changes.push(`nombre «${name}»`);
  }
  if (input.weight !== undefined) {
    if (!Number.isFinite(input.weight) || input.weight < 0.01 || input.weight > 100) {
      throw new ToolError('El peso («cuenta como») tiene que estar entre 0,01 y 100.');
    }
    patch.weight = input.weight;
    changes.push(`cuenta como ×${input.weight}`);
  }
  if (input.payment_info !== undefined) {
    patch.paymentInfo = input.payment_info.trim();
    changes.push(
      patch.paymentInfo === '' ? 'sin datos de pago' : `datos de pago «${patch.paymentInfo}»`,
    );
  }
  if (input.include_in_new !== undefined) {
    patch.archived = !input.include_in_new;
    changes.push(input.include_in_new ? 'vuelve a los repartos nuevos' : 'fuera de los repartos nuevos');
  }
  if (Object.keys(patch).length === 0) {
    throw new ToolError('No me has dicho qué cambiar: name, weight, payment_info o include_in_new.');
  }
  const updated = await c.client.updateMember(group.id, member.id, patch, author);
  return {
    text: `«${member.name}» actualizado en «${group.name}»: ${changes.join(' · ')}.`,
    data: {
      member: {
        id: updated.id,
        name: updated.name,
        weight: updated.weight,
        archived: updated.archived,
        paymentInfo: updated.paymentInfo,
      },
    },
  };
}

// ---------------------------------------------------------- payment_methods

export async function paymentMethods(
  c: Cuadra,
  input: { group: string; member?: string; amount?: string | number },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  let member: Member;
  if (input.member !== undefined) {
    member = resolveMember(group, input.member);
  } else {
    const me = c.registry.me(group.id);
    const found = me === undefined ? undefined : group.members.find((item) => item.id === me);
    if (found === undefined) {
      throw new ToolError(
        `Dime de quién quieres los datos de pago: member (miembros: ${group.members
          .map((item) => item.name)
          .join(', ')}).`,
      );
    }
    member = found;
  }
  const amount =
    input.amount === undefined ? undefined : parseAmount(input.amount, group.currency, 'el importe a pagar');
  const methods = parsePaymentInfo(member.paymentInfo, amount, group.currency);
  if (methods.length === 0) {
    return {
      text: `«${member.name}» no tiene datos de pago guardados en «${group.name}».`,
      data: { member: { id: member.id, name: member.name }, methods: [] },
    };
  }
  const lines = [
    `Datos de pago de «${member.name}» en «${group.name}»` +
      (amount === undefined ? ':' : ` para ${money(amount, group.currency)}:`),
  ];
  for (const method of methods) {
    lines.push(
      `· ${method.label} (${method.kind})` +
        (method.url === undefined ? '' : ` → ${method.url}`) +
        ` · copiar: ${method.copy}`,
    );
  }
  return {
    text: lines.join('\n'),
    data: { member: { id: member.id, name: member.name }, methods },
  };
}

/** "Ana (×2), Luis" like get_group lists them, for the CLI. */
export function memberLine(group: Group, member: Member): string {
  const names = memberNames(group);
  const who = nameOf(names, member.id);
  const parts = [who];
  if (member.weight !== 1) parts.push(`cuenta ×${member.weight}`);
  if (member.archived) parts.push('archivado');
  if (member.paymentInfo.trim() !== '') parts.push(`pago: ${member.paymentInfo.trim()}`);
  return parts.join(' · ');
}
