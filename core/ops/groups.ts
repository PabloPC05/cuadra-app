// Operations on groups: list, create, join, read, change settings, links, a similar group.
//
// Every function is plain async code over `Cuadra` (the REST client + the registry) and
// answers `{ text, data }`: `text` is what a person reads, `data` is its structured twin.

import {
  activeTransactions,
  computeBalances,
  groupStats,
  isScheduled,
  recurrenceLabel,
  settlementPlan,
  whoPaysNext,
  todayISO,
} from '../../shared/domain.ts';
import type { GroupSnapshot, ServerGroupSummary } from '../../shared/api.ts';
import type { Group, Payer, SplitPart } from '../../shared/types.ts';
import type { Cuadra, OpResult } from '../cuadra.ts';
import { kindName } from '../cuadra.ts';
import { CuadraApiError } from '../client.ts';
import type { GroupPatchBody } from '../client.ts';
import { ToolError } from '../errors.ts';
import {
  balancesLines,
  debtsLines,
  joinNames,
  memberNames,
  money,
  nameOf,
  shareUrl,
  signedMoney,
} from '../texts.ts';
import { normalize, resolveGroupId, resolveMember } from '../resolve.ts';

/** What a group row of `grupos` shows. */
export interface GroupRow {
  id: string;
  name: string;
  emoji: string;
  currency: string;
  members: number;
  total: number;
  totalText: string;
  archived: boolean;
  pendingTickets: number;
}

function rowOf(group: Group, total: number, pendingTickets = 0): GroupRow {
  return {
    id: group.id,
    name: group.name,
    emoji: group.emoji,
    currency: group.currency,
    members: group.members.filter((member) => !member.archived).length,
    total,
    totalText: money(total, group.currency),
    archived: group.archived,
    pendingTickets,
  };
}

// ---------------------------------------------------------------- list_groups

/**
 * The groups this device knows (token mode) or all the groups of the server (key mode).
 * `all` includes the archived ones; a group that no longer exists is forgotten.
 */
export async function listGroups(
  c: Cuadra,
  input: { all?: boolean } = {},
): Promise<OpResult & { data: { groups: GroupRow[] } }> {
  const rows: GroupRow[] = [];

  if (c.client.usesServerKey) {
    const summaries: ServerGroupSummary[] = await c.serverGroups();
    for (const summary of summaries) {
      if (summary.archived && input.all !== true) continue;
      let snapshot: GroupSnapshot;
      try {
        snapshot = await c.client.getGroup(summary.id);
      } catch (error) {
        if (error instanceof CuadraApiError && error.notFound) continue;
        throw error;
      }
      c.registry.upsert({ id: snapshot.group.id, name: snapshot.group.name });
      const stats = groupStats(snapshot.group, snapshot.transactions);
      rows.push(rowOf(snapshot.group, stats.total, summary.pendingTickets));
    }
  } else {
    const entries = c.registry.list();
    if (entries.length === 0) {
      return {
        text: 'Todavía no conozco ningún grupo: créalo o añade uno con su enlace.',
        data: { groups: [] },
      };
    }
    for (const entry of entries) {
      let snapshot: GroupSnapshot;
      try {
        snapshot = await c.client.getGroup(entry.id);
      } catch (error) {
        if (error instanceof CuadraApiError && error.notFound) {
          c.registry.remove(entry.id);
          continue;
        }
        throw error;
      }
      c.registry.upsert({ id: snapshot.group.id, name: snapshot.group.name });
      if (snapshot.group.archived && input.all !== true) continue;
      rows.push(rowOf(snapshot.group, groupStats(snapshot.group, snapshot.transactions).total));
    }
  }

  if (rows.length === 0) {
    return {
      text: 'Los grupos que tenía apuntados ya no existen en el servidor: crea uno nuevo.',
      data: { groups: [] },
    };
  }
  const lines = rows.map(
    (row) =>
      `· ${row.emoji} ${row.name} — ${row.members} ${row.members === 1 ? 'miembro' : 'miembros'} — ${row.totalText}`,
  );
  return {
    text: [`Grupos conocidos (${rows.length}):`, ...lines].join('\n'),
    data: { groups: rows },
  };
}

// -------------------------------------------------------------- create_group

export interface CreateGroupInput {
  name: string;
  currency?: string;
  members: string[];
  emoji?: string;
}

export async function createGroup(c: Cuadra, input: CreateGroupInput): Promise<OpResult> {
  const currency = (input.currency ?? 'EUR').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new ToolError(`«${currency}» no es un código de moneda válido (3 letras, por ejemplo EUR).`);
  }
  const names = input.members.map((name) => name.trim()).filter((name) => name !== '');
  if (names.length === 0) throw new ToolError('Hace falta al menos un miembro para crear el grupo.');
  const name = input.name.trim();
  if (name === '') throw new ToolError('El grupo necesita un nombre.');
  const emoji = (input.emoji ?? '').trim();

  const snapshot = await c.client.createGroup({
    name,
    currency,
    members: names,
    ...(emoji === '' ? {} : { emoji }),
  });
  c.registry.upsert({ id: snapshot.group.id, name: snapshot.group.name });

  const group = snapshot.group;
  const link = shareUrl(c.origin, group.editToken ?? group.id);
  const text = [
    `Grupo «${group.name}» ${group.emoji} creado en ${group.currency} con ${group.members.length} ${group.members.length === 1 ? 'miembro' : 'miembros'}: ${joinNames(group.members.map((member) => member.name))}.`,
    `Id: ${group.id}`,
    `Enlace para compartir con el grupo (edición): ${link}`,
  ].join('\n');
  return {
    text,
    data: {
      group: {
        id: group.id,
        name: group.name,
        emoji: group.emoji,
        currency: group.currency,
        members: group.members.map((member) => ({ id: member.id, name: member.name })),
      },
      shareUrl: link,
    },
  };
}

// ---------------------------------------------------------------- join_group

export async function joinGroup(c: Cuadra, input: { link_or_id: string }): Promise<OpResult> {
  const reference = input.link_or_id.trim();
  if (reference === '') {
    throw new ToolError('Dime el enlace o el id del grupo al que unirme.');
  }
  // A link or a code: names are for the groups this device already knows.
  const groupId = resolveGroupId(reference, []);
  let snapshot: GroupSnapshot;
  try {
    snapshot = await c.client.getGroup(groupId);
  } catch (error) {
    if (error instanceof CuadraApiError && error.notFound) {
      throw new ToolError('Ese enlace o id no corresponde a ningún grupo de Cuadra.');
    }
    throw error;
  }
  c.registry.upsert({ id: snapshot.group.id, name: snapshot.group.name });
  const group = snapshot.group;
  const active = group.members.filter((member) => !member.archived);
  return {
    text: [
      `Grupo «${group.name}» ${group.emoji} añadido a tus grupos.`,
      `Miembros (${active.length}): ${joinNames(active.map((member) => member.name)) || 'ninguno'}`,
      `Movimientos: ${snapshot.transactions.length} · moneda ${group.currency}`,
      `Id: ${group.id}`,
    ].join('\n'),
    data: {
      group: { id: group.id, name: group.name, currency: group.currency, members: active.length },
      shareUrl: shareUrl(c.origin, group.editToken ?? group.id),
    },
  };
}

// ----------------------------------------------------------------- get_group

export async function getGroup(c: Cuadra, input: { group: string }): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const today = todayISO();
  const active = activeTransactions(snapshot.transactions, today);
  const scheduled = snapshot.transactions.filter((tx) => isScheduled(tx, today));
  const templates = snapshot.transactions.filter((tx) => tx.recurrence !== null);
  const balances = computeBalances(group, active);
  const debts = settlementPlan(group, active);
  const stats = groupStats(group, active);
  const names = memberNames(group);
  const nextPayerId = whoPaysNext(group, balances);
  const readOnly = snapshot.access === 'read';
  const ownerLink = group.ownerToken === undefined ? null : c.linkFor(group.ownerToken);
  const editLink = readOnly ? null : c.linkFor(group.editToken ?? group.id);
  const readLink = readOnly
    ? c.linkFor(group.id)
    : group.readToken === undefined
      ? null
      : c.linkFor(group.readToken);

  const lines = [
    `${group.emoji} Grupo «${group.name}» · ${group.currency} · ${snapshot.transactions.length} ${snapshot.transactions.length === 1 ? 'movimiento' : 'movimientos'}`,
    `Miembros: ${group.members.map((member) => (member.archived ? `${member.name} (archivado)` : member.weight === 1 ? member.name : `${member.name} (×${member.weight})`)).join(', ') || 'ninguno'}`,
    `Total gastado: ${money(stats.total, group.currency)}`,
  ];
  if (scheduled.length > 0) {
    lines.push(`Programados: ${scheduled.length} (todavía no cuentan en los saldos).`);
  }
  if (group.archived) {
    lines.push('El grupo está archivado: es de solo lectura hasta que lo restaures.');
  }
  if (readOnly) {
    lines.push('Estás usando el enlace de solo lectura: no puedo apuntar cambios.');
  }
  const settings = [
    group.simplifyDebts ? 'deudas simplificadas' : 'solo deudas directas',
    group.reminders ? 'recordatorios automáticos activados' : 'recordatorios automáticos apagados',
  ];
  lines.push(`Ajustes: ${settings.join(' · ')}`);
  const fixed = Object.entries(group.fixedRates ?? {});
  if (fixed.length > 0) {
    lines.push(
      `Cambios fijos: ${fixed
        .map(([code, rate]) => `1 ${code} = ${rate} ${group.currency}`)
        .join(' · ')}`,
    );
  }
  if (group.customCategories.length > 0) {
    lines.push(
      `Categorías propias: ${group.customCategories
        .map((category) => `${category.emoji} ${category.label}`)
        .join(' · ')}`,
    );
  }

  lines.push('', 'Saldos:', ...balancesLines(group, balances));

  if (nextPayerId !== null) {
    const nextNet = balances.find((balance) => balance.memberId === nextPayerId)?.net ?? 0;
    const owedTo = debts.find((debt) => debt.from === nextPayerId);
    lines.push(
      '',
      `Le toca pagar a ${nameOf(names, nextPayerId)}: debe ${money(-nextNet, group.currency)}` +
        (owedTo === undefined
          ? '.'
          : ` y el pago más directo es a ${nameOf(names, owedTo.to)} (${money(owedTo.amount, group.currency)}).`),
    );
  }

  lines.push(
    '',
    ...(debts.length === 0
      ? ['Está todo cuadrado: nadie debe nada.']
      : [
          `Pagos sugeridos para saldar (${group.simplifyDebts ? 'simplificados' : 'directos'}):`,
          ...debtsLines(group, debts),
        ]),
  );

  if (scheduled.length > 0) {
    lines.push('', 'Programados:');
    for (const tx of scheduled) {
      lines.push(
        `· ${tx.date} · ${kindName(tx.kind).toLowerCase()} «${tx.title}» · ${money(tx.amount, tx.currency)} · id ${tx.id}`,
      );
    }
  }
  if (templates.length > 0) {
    lines.push('', 'Se repiten:');
    for (const tx of templates) {
      lines.push(
        `· «${tx.title}» · ${tx.recurrence === null ? '' : recurrenceLabel(tx.recurrence)} · próximo desde ${tx.date} · id ${tx.id}`,
      );
    }
  }

  lines.push('');
  if (ownerLink !== null) {
    lines.push(`Enlace de administrador: ${ownerLink} (código: ${group.ownerToken ?? group.id})`);
  }
  if (editLink !== null) {
    lines.push(`Enlace de edición: ${editLink} (código: ${group.editToken ?? group.id})`);
  }
  if (readLink !== null) {
    lines.push(`Enlace de solo lectura: ${readLink} (código: ${group.readToken ?? group.id})`);
  }
  lines.push(
    `Enlace para compartir con el grupo (edición): ${shareUrl(c.origin, group.editToken ?? group.id)}`,
  );

  return {
    text: lines.join('\n'),
    data: {
      group: {
        id: group.id,
        name: group.name,
        emoji: group.emoji,
        currency: group.currency,
        color: group.color ?? null,
        version: group.version,
        access: snapshot.access,
        archived: group.archived,
        settings: {
          simplifyDebts: group.simplifyDebts,
          reminders: group.reminders,
          fixedRates: group.fixedRates ?? {},
          customCategories: group.customCategories,
        },
        links: { owner: ownerLink, edit: editLink, read: readLink },
        members: group.members.map((member) => ({
          id: member.id,
          name: member.name,
          archived: member.archived,
          weight: member.weight,
          paymentInfo: member.paymentInfo,
          photo: member.photo,
        })),
      },
      total: stats.total,
      totalText: money(stats.total, group.currency),
      balances: balances.map((balance) => ({
        memberId: balance.memberId,
        name: nameOf(names, balance.memberId),
        paid: balance.paid,
        share: balance.share,
        net: balance.net,
        netText: signedMoney(balance.net, group.currency),
      })),
      whoPaysNext:
        nextPayerId === null
          ? null
          : {
              memberId: nextPayerId,
              name: nameOf(names, nextPayerId),
              net: balances.find((balance) => balance.memberId === nextPayerId)?.net ?? 0,
              owes: money(
                -(balances.find((balance) => balance.memberId === nextPayerId)?.net ?? 0),
                group.currency,
              ),
            },
      suggestedPayments: debts.map((debt) => ({
        from: debt.from,
        fromName: nameOf(names, debt.from),
        to: debt.to,
        toName: nameOf(names, debt.to),
        amount: debt.amount,
        text: `${nameOf(names, debt.from)} → ${nameOf(names, debt.to)}: ${money(debt.amount, group.currency)}`,
      })),
      scheduled: scheduled.map((tx) => ({
        id: tx.id,
        title: tx.title,
        kind: tx.kind,
        date: tx.date,
        amount: tx.amount,
        text: money(tx.amount, tx.currency),
      })),
      recurring: templates.map((tx) => ({
        id: tx.id,
        title: tx.title,
        recurrence: tx.recurrence,
        label: tx.recurrence === null ? null : recurrenceLabel(tx.recurrence),
        date: tx.date,
      })),
      shareUrl: shareUrl(c.origin, group.editToken ?? group.id),
    },
  };
}

// --------------------------------------------------- update_group_settings

export interface UpdateGroupInput {
  group: string;
  name?: string;
  emoji?: string;
  currency?: string;
  color?: string;
  simplify_debts?: boolean;
  reminders?: boolean;
  archived?: boolean;
  fixed_rates?: Record<string, number>;
  custom_categories?: { key: string; label: string; emoji: string; color?: string }[];
  as_member?: string;
}

export async function updateGroupSettings(c: Cuadra, input: UpdateGroupInput): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const author = c.authorFor(group, input.as_member);
  const body: GroupPatchBody = {};
  const changes: string[] = [];
  if (input.name !== undefined) {
    body.name = input.name.trim();
    changes.push(`nombre «${body.name}»`);
  }
  if (input.emoji !== undefined) {
    body.emoji = input.emoji.trim();
    changes.push(`icono ${body.emoji}`);
  }
  if (input.currency !== undefined) {
    body.currency = input.currency.trim().toUpperCase();
    changes.push(`moneda ${body.currency}`);
  }
  if (input.color !== undefined) {
    body.color = input.color.trim();
    changes.push(`color ${body.color}`);
  }
  if (input.simplify_debts !== undefined) {
    body.simplifyDebts = input.simplify_debts;
    changes.push(input.simplify_debts ? 'deudas simplificadas' : 'solo deudas directas');
  }
  if (input.reminders !== undefined) {
    body.reminders = input.reminders;
    changes.push(input.reminders ? 'recordatorios activados' : 'recordatorios apagados');
  }
  if (input.archived !== undefined) {
    body.archived = input.archived;
    changes.push(input.archived ? 'grupo archivado' : 'grupo restaurado');
  }
  if (input.fixed_rates !== undefined) {
    body.fixedRates = input.fixed_rates;
    changes.push(
      Object.keys(input.fixed_rates).length === 0
        ? 'sin cambios fijos'
        : `cambios fijos para ${Object.keys(input.fixed_rates).join(', ')}`,
    );
  }
  if (input.custom_categories !== undefined) {
    body.customCategories = input.custom_categories;
    changes.push(`${input.custom_categories.length} categorías propias`);
  }
  if (Object.keys(body).length === 0) {
    throw new ToolError('No me has dicho qué cambiar de los ajustes del grupo.');
  }
  const updated = await c.client.updateGroup(group.id, body, author);
  c.registry.upsert({ id: updated.id, name: updated.name });
  const lines = [`Ajustes de «${updated.name}» actualizados: ${changes.join(' · ')}.`];
  if (input.color !== undefined && updated.color !== body.color) {
    lines.push(
      'El color no aparece en la respuesta del servidor: puede que esta versión todavía no lo guarde.',
    );
  }
  if (updated.archived) lines.push('El grupo queda archivado: solo lectura hasta restaurarlo.');
  return {
    text: lines.join('\n'),
    data: {
      group: {
        id: updated.id,
        name: updated.name,
        emoji: updated.emoji,
        currency: updated.currency,
        color: updated.color ?? null,
        archived: updated.archived,
        simplifyDebts: updated.simplifyDebts,
        reminders: updated.reminders,
        fixedRates: updated.fixedRates ?? {},
        customCategories: updated.customCategories,
        version: updated.version,
      },
    },
  };
}

// -------------------------------------------------------------- share_links

export async function shareLinks(
  c: Cuadra,
  input: { group: string; rotate_read?: boolean; as_member?: string },
): Promise<OpResult> {
  let snapshot = await c.fetchGroup(input.group);
  let group = snapshot.group;
  if (input.rotate_read === true) {
    const author = c.authorFor(group, input.as_member);
    await c.client.updateGroup(group.id, { rotateReadToken: true }, author);
    snapshot = await c.client.getGroup(group.id);
    group = snapshot.group;
    c.registry.upsert({ id: group.id, name: group.name });
  }
  const readOnly = snapshot.access === 'read';
  const ownerLink = group.ownerToken === undefined ? null : c.linkFor(group.ownerToken);
  const ownerCode = group.ownerToken ?? null;
  const editLink = readOnly ? null : c.linkFor(group.editToken ?? group.id);
  const editCode = readOnly ? null : group.editToken ?? group.id;
  const readLink = readOnly
    ? c.linkFor(group.id)
    : group.readToken === undefined
      ? null
      : c.linkFor(group.readToken);
  const lines = [`Enlaces de «${group.name}» (acceso ${snapshot.access}):`];
  if (ownerLink !== null) {
    lines.push(`· Administrador: ${ownerLink} · código ${ownerCode}`);
  }
  if (editLink !== null) lines.push(`· Edición: ${editLink} · código ${editCode}`);
  if (readLink !== null) {
    lines.push(`· Solo lectura: ${readLink} · código ${group.readToken ?? group.id}`);
  } else {
    lines.push('· Solo lectura: no disponible con este enlace.');
  }
  if (input.rotate_read === true) {
    lines.push('El enlace de solo lectura anterior ya no funciona.');
  }
  return {
    text: lines.join('\n'),
    data: {
      groupId: group.id,
      access: snapshot.access,
      ownerLink,
      ownerCode,
      editLink,
      editCode,
      readLink,
      readCode: readOnly ? group.id : group.readToken ?? null,
      rotated: input.rotate_read === true,
    },
  };
}

// ------------------------------------------------------------ similar_group

export async function similarGroup(
  c: Cuadra,
  input: { group: string; name?: string; archive_old?: boolean; as_member?: string },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const source = snapshot.group;
  const author = c.authorFor(source, input.as_member);
  const today = todayISO();
  const active = activeTransactions(snapshot.transactions, today);
  const plan = settlementPlan(source, active);
  const templates = snapshot.transactions.filter((tx) => tx.recurrence !== null);

  const created = await c.client.createGroup({
    name: (input.name ?? `${source.name} (nuevo)`).trim(),
    emoji: source.emoji,
    currency: source.currency,
    members: source.members.map((member) => member.name),
  });
  c.registry.upsert({ id: created.group.id, name: created.group.name });
  let target = created.group;

  const memberMap = new Map<string, string>();
  for (const member of source.members) {
    const copy = target.members.find(
      (candidate) => normalize(candidate.name) === normalize(member.name),
    );
    if (copy === undefined) continue;
    memberMap.set(member.id, copy.id);
    if (member.weight === copy.weight && member.paymentInfo === copy.paymentInfo) continue;
    await c.client.updateMember(
      target.id,
      copy.id,
      {
        weight: member.weight,
        paymentInfo: member.paymentInfo,
        archived: member.archived,
      },
      author,
    );
  }

  const patch: GroupPatchBody = {
    simplifyDebts: source.simplifyDebts,
    reminders: source.reminders,
  };
  if (Object.keys(source.fixedRates ?? {}).length > 0) patch.fixedRates = source.fixedRates;
  if (source.customCategories.length > 0) patch.customCategories = source.customCategories;
  if (source.color !== undefined) patch.color = source.color;
  await c.client.updateGroup(target.id, patch, author);
  target = (await c.client.getGroup(target.id)).group;

  // Same direction rule as an import: the creditor pays so the nets match the source.
  const transfers = await c.recordDebtTransfers({
    group: target,
    debts: plan.map((debt) => ({
      from: memberMap.get(debt.to) ?? debt.to,
      to: memberMap.get(debt.from) ?? debt.from,
      amount: debt.amount,
    })),
    title: 'Saldo importado',
    date: today,
    author,
    note: `Continuado desde «${source.name}»`,
  });

  const skipped: string[] = [];
  for (const template of templates) {
    const payers: Payer[] = [];
    for (const payer of template.payers) {
      const memberId = memberMap.get(payer.memberId);
      if (memberId === undefined) continue;
      payers.push({ memberId, amount: payer.amount });
    }
    const parts: SplitPart[] = [];
    for (const part of template.split.parts) {
      const memberId = memberMap.get(part.memberId);
      if (memberId === undefined) continue;
      parts.push({ memberId, value: part.value });
    }
    if (payers.length === 0 || parts.length !== template.split.parts.length) {
      skipped.push(template.title);
      continue;
    }
    const itemization =
      template.itemization === null
        ? null
        : {
            tax: template.itemization.tax,
            tip: template.itemization.tip,
            items: template.itemization.items
              .map((item) => ({
                title: item.title,
                amount: item.amount,
                memberIds: item.memberIds
                  .map((memberId) => memberMap.get(memberId))
                  .filter((memberId): memberId is string => memberId !== undefined),
              }))
              .filter((item) => item.memberIds.length > 0),
          };
    const txInput = c.validateInput(
      {
        kind: template.kind,
        title: template.title,
        category: template.category,
        amount: template.amount,
        currency: template.currency,
        rate: template.rate,
        date: template.date,
        payers,
        split: { mode: template.split.mode, parts },
        note: template.note,
        receipts: [],
        recurrence: template.recurrence,
        itemization,
      },
      target,
    );
    await c.client.createTransaction(target.id, txInput, author);
  }

  if (input.archive_old === true) {
    await c.client.updateGroup(source.id, { archived: true }, author);
  }

  const names = memberNames(source);
  const lines = [
    `Grupo «${target.name}» creado a partir de «${source.name}» ${target.emoji}:`,
    `· ${target.members.length} ${target.members.length === 1 ? 'miembro' : 'miembros'} con sus pesos y datos de pago`,
    `· ${transfers.length} ${transfers.length === 1 ? 'traspaso' : 'traspasos'} de «Saldo importado»` +
      (transfers.length === 0
        ? ' (no había deudas)'
        : `: ${plan
            .map(
              (debt) =>
                `${nameOf(names, debt.from)} → ${nameOf(names, debt.to)} ${money(debt.amount, source.currency)}`,
            )
            .join(' · ')}`),
    `· ${templates.length - skipped.length} ${templates.length - skipped.length === 1 ? 'movimiento periódico copiado' : 'movimientos periódicos copiados'}`,
  ];
  if (skipped.length > 0) lines.push(`· no pude copiar: ${skipped.join(', ')}`);
  if (input.archive_old === true) lines.push(`«${source.name}» queda archivado.`);
  lines.push(`Id: ${target.id} · Enlace: ${c.linkFor(target.id)}`);
  return {
    text: lines.join('\n'),
    data: {
      sourceGroupId: source.id,
      group: {
        id: target.id,
        name: target.name,
        emoji: target.emoji,
        currency: target.currency,
        members: target.members.map((member) => ({
          id: member.id,
          name: member.name,
          weight: member.weight,
        })),
      },
      importedDebts: transfers.map((tx) => c.transactionPayload(target, tx)),
      copiedTemplates: templates.length - skipped.length,
      skippedTemplates: skipped,
      archivedOld: input.archive_old === true,
      shareUrl: c.linkFor(target.id),
    },
  };
}

// ------------------------------------------------------------------- set_me

export async function setMe(
  c: Cuadra,
  input: { group: string; member: string },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const text = input.member.trim();
  if (text === '') {
    c.registry.setMe(group.id, null);
    return {
      text: `He olvidado quién eres en «${group.name}»: los cambios irán sin autor.`,
      data: { groupId: group.id, me: null },
    };
  }
  const member = resolveMember(group, text);
  c.registry.setMe(group.id, member.id);
  return {
    text: `Ya sé que eres «${member.name}» en «${group.name}»: a partir de ahora los cambios se firmarán a tu nombre.`,
    data: { groupId: group.id, me: { id: member.id, name: member.name } },
  };
}

// ------------------------------------------------------------- delete_group

export async function deleteGroup(
  c: Cuadra,
  input: { group: string; as_member?: string },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const author = c.authorFor(group, input.as_member);
  await c.client.deleteGroup(group.id, author);
  c.registry.remove(group.id);
  return {
    text: `Grupo «${group.name}» borrado con sus ${snapshot.transactions.length} movimientos.`,
    data: { groupId: group.id, name: group.name, transactions: snapshot.transactions.length },
  };
}

// ------------------------------------------------- group context and snapshot

/**
 * The short prose summary of a group used by the MCP prompt «resumen_grupo»:
 * members, total spent, balances and the payments that leave everybody at zero.
 */
export async function groupContext(c: Cuadra, input: { group: string }): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const active = activeTransactions(snapshot.transactions, todayISO());
  const balances = computeBalances(group, active);
  const debts = settlementPlan(group, active);
  const stats = groupStats(group, active);
  return {
    text: [
      `Grupo: ${group.name} (${group.emoji}) · moneda ${group.currency} · ${active.length} movimientos`,
      `Total gastado: ${money(stats.total, group.currency)}`,
      `Miembros: ${group.members.map((member) => member.name).join(', ')}`,
      'Saldos:',
      ...balancesLines(group, balances),
      debts.length === 0
        ? 'No hay deudas pendientes.'
        : `Pagos que lo dejan todo a cero:\n${debtsLines(group, debts).join('\n')}`,
    ].join('\n'),
    data: { groupId: group.id, name: group.name, balances, debts, total: stats.total },
  };
}

/**
 * JSON snapshot of a group (the `cuadra://group/<id>` resource): members, balances,
 * suggested payments and every movement with its people resolved.
 */
export async function groupSnapshot(
  c: Cuadra,
  input: { group: string },
): Promise<{ json: string; data: Record<string, unknown> }> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const active = activeTransactions(snapshot.transactions, todayISO());
  const balances = computeBalances(group, active);
  const debts = settlementPlan(group, active);
  const names = memberNames(group);
  const payload = {
    group: {
      id: group.id,
      name: group.name,
      emoji: group.emoji,
      currency: group.currency,
      version: group.version,
      archived: group.archived,
      simplifyDebts: group.simplifyDebts,
      reminders: group.reminders,
      fixedRates: group.fixedRates ?? {},
      customCategories: group.customCategories,
      members: group.members.map((member) => ({
        id: member.id,
        name: member.name,
        archived: member.archived,
        weight: member.weight,
        paymentInfo: member.paymentInfo,
      })),
    },
    access: snapshot.access,
    balances: balances.map((balance) => ({
      memberId: balance.memberId,
      name: nameOf(names, balance.memberId),
      paid: balance.paid,
      share: balance.share,
      net: balance.net,
    })),
    suggestedPayments: debts.map((debt) => ({
      from: debt.from,
      fromName: nameOf(names, debt.from),
      to: debt.to,
      toName: nameOf(names, debt.to),
      amount: debt.amount,
    })),
    transactions: snapshot.transactions.map((tx) => c.transactionPayload(group, tx)),
  };
  return { json: JSON.stringify(payload, null, 2), data: payload };
}
