// Importing balances: by hand (they must sum 0) or from a Splitwise CSV export.

import { basename } from 'node:path';
import { todayISO } from '../../shared/domain.ts';
import type { Group } from '../../shared/types.ts';
import type { Cuadra, OpResult } from '../cuadra.ts';
import { ToolError } from '../errors.ts';
import { money, nameOf, memberNames, signedMoney } from '../texts.ts';
import { normalize, resolveMember } from '../resolve.ts';
import { parseSplitwiseCsv } from '../splitwise.ts';

// ------------------------------------------------------------ import_balances

export async function importBalances(
  c: Cuadra,
  input: {
    group: string;
    balances: Record<string, string | number>;
    date?: string;
    as_member?: string;
  },
): Promise<OpResult> {
  const snapshot = await c.fetchGroup(input.group);
  const group = snapshot.group;
  const author = c.authorFor(group, input.as_member);
  const parsed = c.parseBalances(group, input.balances, 'balances');
  if (parsed.nets.length === 0) {
    throw new ToolError('balances está vacío: dime cuánto le toca a cada persona.');
  }
  const total = parsed.nets.reduce((sum, entry) => sum + entry.net, 0);
  if (total !== 0) {
    throw new ToolError(
      `Los saldos tienen que sumar 0 y suman ${money(total, group.currency)}: ` +
        'revisa los importes (positivo = le deben, negativo = debe).',
    );
  }
  const date = input.date === undefined ? undefined : c.requireDate(input.date, 'date');
  const created = await c.recordBalanceTransfers({
    group,
    nets: parsed.nets,
    title: 'Saldo importado',
    date: date ?? todayISO(),
    author,
    note: '',
  });
  if (created.length === 0) {
    return {
      text: `Todos los saldos de «${group.name}» son cero: no hay nada que importar.`,
      data: { groupId: group.id, recorded: [], balances: parsed.payload },
    };
  }
  const names = memberNames(group);
  const lines = [
    `Saldos importados en «${group.name}» (${created.length} ${created.length === 1 ? 'traspaso' : 'traspasos'}):`,
    ...parsed.nets.map(
      (entry) =>
        `· ${nameOf(names, entry.memberId)}: ${signedMoney(entry.net, group.currency)} ` +
        (entry.net > 0 ? '(le deben)' : '(debe)'),
    ),
    '',
    'Se han apuntado como «Saldo importado»: no cuentan como gasto, solo como deuda.',
  ];
  return {
    text: lines.join('\n'),
    data: {
      groupId: group.id,
      balances: parsed.payload,
      recorded: created.map((tx) => c.transactionPayload(group, tx)),
    },
  };
}

// ------------------------------------------------------- import_splitwise_csv

export async function importSplitwiseCsv(
  c: Cuadra,
  input: { group?: string; path: string; date?: string; as_member?: string },
): Promise<OpResult> {
  if (!c.localFiles) {
    throw new ToolError(
      'Con el servidor MCP por HTTP no puedo leer archivos de tu equipo: ' +
        'pásame los saldos con import_balances.',
    );
  }
  const target = input.path.trim();
  if (target === '') throw new ToolError('Dime la ruta del CSV de Splitwise.');
  const text = c.readTextFile(target);
  const parsed = parseSplitwiseCsv(text);
  const date = input.date === undefined ? undefined : c.requireDate(input.date, 'date');
  const fileCurrency = parsed.currency ?? 'EUR';

  let group: Group;
  let createdGroup = false;
  if (input.group === undefined) {
    const name = basename(target).replace(/\.csv$/i, '').trim() || 'Grupo importado';
    const snapshot = await c.client.createGroup({
      name,
      currency: fileCurrency,
      members: parsed.members,
    });
    c.registry.upsert({ id: snapshot.group.id, name: snapshot.group.name });
    group = snapshot.group;
    createdGroup = true;
  } else {
    group = (await c.fetchGroup(input.group)).group;
  }

  if (parsed.currency !== null && parsed.currency !== group.currency) {
    throw new ToolError(
      `El CSV está en ${parsed.currency} y el grupo «${group.name}» en ${group.currency}. ` +
        `Crea un grupo nuevo en ${parsed.currency} (omite group) o cambia los importes a mano.`,
    );
  }

  const author = c.authorFor(group, input.as_member);
  const known = new Set(group.members.map((member) => normalize(member.name)));
  const added: string[] = [];
  for (const name of parsed.members) {
    if (known.has(normalize(name))) continue;
    await c.client.addMember(group.id, { name }, author);
    known.add(normalize(name));
    added.push(name);
  }
  if (added.length > 0) group = (await c.client.getGroup(group.id)).group;

  const nets = parsed.members.map((name) => ({
    memberId: resolveMember(group, name).id,
    net: parsed.balances[name] ?? 0,
  }));
  const total = nets.reduce((sum, entry) => sum + entry.net, 0);
  if (total !== 0) {
    throw new ToolError(
      `Los saldos del CSV suman ${money(total, group.currency)} y tienen que sumar 0: ` +
        'revisa el archivo o impórtalo a mano con import_balances.',
    );
  }

  const transfers = await c.recordBalanceTransfers({
    group,
    nets,
    title: 'Saldo importado',
    date: date ?? todayISO(),
    author,
    note: `Importado de ${basename(target)}`,
  });
  const lines = [
    `Importado «${basename(target)}»${createdGroup ? ` en el grupo nuevo «${group.name}»` : ` en «${group.name}»`}:`,
    `· ${parsed.rows} ${parsed.rows === 1 ? 'fila leída' : 'filas leídas'}` +
      (parsed.fromTotalRow ? ' (saldos de la fila «Total balance»)' : ' (saldos sumando columnas)'),
    `· ${parsed.members.length} personas: ${parsed.members.join(', ')}`,
  ];
  if (added.length > 0) lines.push(`· he añadido a ${added.join(', ')}`);
  if (transfers.length === 0) {
    lines.push('· no hacía falta ningún traspaso: los saldos ya cuadran');
  } else {
    lines.push(
      `· ${transfers.length} ${transfers.length === 1 ? 'traspaso' : 'traspasos'} «Saldo importado», saldos resultantes:`,
    );
    for (const name of parsed.members) {
      const net = parsed.balances[name] ?? 0;
      if (net === 0) continue;
      lines.push(`  ${name}: ${signedMoney(net, group.currency)} ${net > 0 ? '(le deben)' : '(debe)'}`);
    }
  }
  if (createdGroup) lines.push(`Enlace: ${c.linkFor(group.id)}`);
  return {
    text: lines.join('\n'),
    data: {
      groupId: group.id,
      groupName: group.name,
      createdGroup,
      currency: group.currency,
      rows: parsed.rows,
      fromTotalRow: parsed.fromTotalRow,
      members: parsed.members,
      addedMembers: added,
      balances: parsed.balances,
      recorded: transfers.map((tx) => c.transactionPayload(group, tx)),
    },
  };
}
