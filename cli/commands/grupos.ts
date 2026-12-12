// Groups: list, read, create, join, forget, links, settings, members, delete.

import type { Cuadra } from '../../core/cuadra.ts';
import { deleteGroup, getGroup, listGroups, setMe, similarGroup, createGroup, joinGroup, shareLinks, updateGroupSettings } from '../../core/ops/groups.ts';
import { addMember, updateMember } from '../../core/ops/members.ts';
import { readUploadFile } from '../../core/uploads.ts';
import { resolveMember } from '../../core/resolve.ts';
import { UsageError } from '../../core/errors.ts';
import type { Args } from '../args.ts';
import { countLine, join, money, signedMoney } from '../format.ts';
import type { Command } from './types.ts';
import { asMember, printSimulated, requireSi, respond, respondWrite } from './types.ts';
import { parseYesNo } from '../parse.ts';

/** The group reference: first positional, or a usage error. */
export function groupArg(args: Args, command: string, index = 0): string {
  const value = args.positionals[index];
  if (value === undefined || value.trim() === '') {
    throw new UsageError(`Falta el grupo: cuadra ${command} <grupo> …`);
  }
  return value;
}

interface GroupData {
  id: string;
  name: string;
  emoji: string;
  currency: string;
  archived?: boolean;
  members: { id: string; name: string; archived: boolean; weight: number; paymentInfo: string; photo?: string | null }[];
  links: { owner: string | null; edit: string | null; read: string | null };
}

function groupOf(data: unknown): GroupData {
  return (data as { group: GroupData }).group;
}

// -------------------------------------------------------------------- grupos

const grupos: Command = {
  name: 'grupos',
  summary: 'Los grupos que conozco, con su gente y lo gastado.',
  usage: 'grupos [--todos]',
  flags: [{ name: 'todos', kind: 'boolean', help: 'Incluye los archivados.' }],
  notes: 'Con CUADRA_TOKEN pregunta al servidor; sin él, recorre los grupos de tu lista.',
  example: 'cuadra grupos',
  async run(ctx, args) {
    const result = await listGroups(ctx.c, { all: args.bool('todos') });
    if (ctx.json) {
      ctx.out.json(result.data);
      return;
    }
    const rows = result.data.groups;
    if (rows.length === 0) {
      ctx.out.line('No conozco ningún grupo. Crea uno con «cuadra crear-grupo» o añade uno con «cuadra unirse».');
      return;
    }
    for (const row of rows) {
      ctx.out.line(
        `· ${join([
          `${row.emoji} ${row.name}`,
          countLine(row.members, 'miembro', 'miembros'),
          row.totalText === '' ? null : row.totalText,
          row.archived === true ? 'archivado' : null,
        ])}`,
      );
    }
    ctx.out.line(countLine(rows.length, 'grupo', 'grupos'));
  },
};

// ----------------------------------------------------------------------- ver

const ver: Command = {
  name: 'ver',
  summary: 'Un grupo: saldos, quién paga, pagos sugeridos y tickets pendientes.',
  usage: 'ver <grupo>',
  flags: [],
  example: 'cuadra ver piso',
  async run(ctx, args) {
    const group = groupArg(args, 'ver');
    const read = await getGroup(ctx.c, { group });
    const data = read.data as {
      group: GroupData & {
        access: string;
        settings: { simplifyDebts: boolean; reminders: boolean };
      };
      total: number;
      totalText: string;
      balances: { memberId: string; name: string; net: number; netText: string }[];
      whoPaysNext: { name: string; owes: string } | null;
      suggestedPayments: { fromName: string; toName: string; amount: number; text: string }[];
      scheduled: { id: string; title: string; date: string; text: string }[];
      recurring: { id: string; title: string; label: string | null; date: string }[];
    };
    const tickets = await listPendingTickets(ctx.c, data.group.id);

    if (ctx.json) {
      ctx.out.json({ ...(read.data as Record<string, unknown>), pendingTickets: tickets });
      return;
    }

    const g = data.group;
    const members = g.members
      .map((member) =>
        member.archived ? `${member.name} (archivado)` : member.weight === 1 ? member.name : `${member.name} (×${member.weight})`,
      )
      .join(', ');
    ctx.out.line(join([`${g.emoji} ${g.name}`, g.currency, g.archived === true ? 'archivado' : null]));
    ctx.out.line(`Miembros · ${members === '' ? 'ninguno' : members}`);
    ctx.out.line(`Total gastado · ${data.totalText}`);
    ctx.out.line(
      join([
        'Ajustes',
        g.settings.simplifyDebts ? 'deudas simplificadas' : 'solo deudas directas',
        g.settings.reminders ? 'recordatorios' : 'sin recordatorios',
      ]),
    );
    if (g.access === 'read') ctx.out.line('Solo lectura: este enlace no deja apuntar cambios.');

    ctx.out.line();
    ctx.out.line('Saldos');
    if (data.balances.length === 0) ctx.out.line('· sin movimientos');
    for (const balance of data.balances) {
      const state = balance.net === 0 ? 'en paz' : balance.net > 0 ? 'le deben' : 'debe';
      ctx.out.line(`· ${join([balance.name, signedMoney(balance.net, g.currency), state])}`);
    }

    if (data.whoPaysNext !== null) {
      ctx.out.line(`Le toca pagar a · ${join([data.whoPaysNext.name, `debe ${data.whoPaysNext.owes}`])}`);
    }

    ctx.out.line();
    if (data.suggestedPayments.length === 0) {
      ctx.out.line('Está todo cuadrado: nadie debe nada.');
    } else {
      ctx.out.line(
        `Pagos sugeridos · ${g.settings.simplifyDebts ? 'simplificados' : 'directos'} · ${countLine(data.suggestedPayments.length, 'pago', 'pagos')}`,
      );
      for (const payment of data.suggestedPayments) {
        ctx.out.line(`· ${payment.fromName} → ${payment.toName} · ${money(payment.amount, g.currency)}`);
      }
    }

    ctx.out.line(`Tickets pendientes · ${tickets}`);
    if (data.scheduled.length > 0) {
      ctx.out.line(`Programados · ${countLine(data.scheduled.length, 'movimiento', 'movimientos')}`);
      for (const tx of data.scheduled) {
        ctx.out.line(`· ${join([tx.date, `«${tx.title}»`, tx.text, `id ${tx.id}`])}`);
      }
    }
    if (data.recurring.length > 0) {
      ctx.out.line(`Se repiten · ${countLine(data.recurring.length, 'movimiento', 'movimientos')}`);
      for (const tx of data.recurring) {
        ctx.out.line(`· ${join([`«${tx.title}»`, tx.label ?? '', `desde ${tx.date}`, `id ${tx.id}`])}`);
      }
    }
  },
};

/** Pending tickets of a group (0 when the inbox cannot be read: `ver` still works). */
async function listPendingTickets(c: Cuadra, groupId: string): Promise<number> {
  try {
    return (await c.client.listTickets(groupId, 'pending')).length;
  } catch {
    return 0;
  }
}

// ------------------------------------------------------------- crear-grupo

const crearGrupo: Command = {
  name: 'crear-grupo',
  summary: 'Crea un grupo con su gente y te da el enlace para compartirlo.',
  usage: 'crear-grupo <nombre> --personas A,B,C [--moneda EUR] [--emoji 🏠]',
  flags: [
    { name: 'personas', kind: 'string', value: 'A,B,C', help: 'Las personas iniciales, separadas por comas (obligatorio).' },
    { name: 'moneda', kind: 'string', value: 'EUR', help: 'Moneda del grupo (por defecto EUR).' },
    { name: 'emoji', kind: 'string', value: '🏠', help: 'El icono del grupo.' },
  ],
  example: 'cuadra crear-grupo "Piso Chamberí" --personas Ana,Luis,Marta --emoji 🏠',
  async run(ctx, args) {
    const name = args.rest(0, 'el nombre del grupo');
    const raw = args.str('personas');
    if (raw === undefined) {
      throw new UsageError('Falta --personas: dime quiénes están en el grupo (--personas Ana,Luis).');
    }
    const members = raw.split(',').map((member) => member.trim()).filter((member) => member !== '');
    if (members.length === 0) {
      throw new UsageError('--personas está vacío: dime al menos a una persona.');
    }
    const result = await createGroup(ctx.c, {
      name,
      members,
      ...(args.str('moneda') === undefined ? {} : { currency: args.str('moneda') }),
      ...(args.str('emoji') === undefined ? {} : { emoji: args.str('emoji') }),
    });
    respondWrite(ctx, result);
  },
};

// -------------------------------------------------------------------- unirse

const unirse: Command = {
  name: 'unirse',
  summary: 'Apunta un grupo que ya existe, a partir de su enlace o su código.',
  usage: 'unirse <enlace|código>',
  flags: [],
  example: 'cuadra unirse cuadra://g/AbC123…',
  async run(ctx, args) {
    const reference = args.require(0, 'el enlace o el código del grupo');
    respond(ctx, await joinGroup(ctx.c, { link_or_id: reference }));
  },
};

// ------------------------------------------------------------------ olvidar

const olvidar: Command = {
  name: 'olvidar',
  summary: 'Quita un grupo de la lista local (en el servidor no se toca nada).',
  usage: 'olvidar <grupo>',
  flags: [],
  example: 'cuadra olvidar piso',
  async run(ctx, args) {
    const group = groupArg(args, 'olvidar');
    const id = await ctx.c.resolveGroup(group);
    const removed = ctx.c.registry.remove(id);
    if (ctx.json) {
      ctx.out.json({ groupId: id, forgotten: removed, known: ctx.c.registry.list().length });
      return;
    }
    ctx.out.line(
      removed
        ? `Olvidado «${group}» · ${countLine(ctx.c.registry.list().length, 'grupo sigue', 'grupos siguen')} en la lista.`
        : `«${group}» no estaba en la lista local: no hay nada que olvidar.`,
    );
  },
};

// ------------------------------------------------------------------------ yo

const yo: Command = {
  name: 'yo',
  summary: 'Quién eres en un grupo (firma tus cambios) o lo olvida.',
  usage: 'yo <grupo> [<persona>]',
  flags: [],
  notes: 'Sin persona enseña quién eres; con persona lo guarda. Con «-» lo olvida.',
  example: 'cuadra yo piso Ana',
  async run(ctx, args) {
    const group = groupArg(args, 'yo');
    const who = args.positionals[1];
    const snapshot = await ctx.c.fetchGroup(group);
    const g = snapshot.group;
    const current = ctx.c.registry.me(g.id);
    const currentName =
      current === undefined ? null : g.members.find((member) => member.id === current)?.name ?? null;

    if (who === undefined) {
      if (ctx.json) {
        ctx.out.json({ groupId: g.id, me: current === undefined ? null : { id: current, name: currentName } });
        return;
      }
      ctx.out.line(
        currentName === null
          ? `En «${g.name}» no sé quién eres todavía: «cuadra yo ${group} <persona>».`
          : `En «${g.name}» eres ${currentName}.`,
      );
      return;
    }
    const result = await setMe(ctx.c, { group, member: who === '-' ? '' : who });
    respond(ctx, result);
  },
};

// ------------------------------------------------------------------- enlaces

const enlaces: Command = {
  name: 'enlaces',
  summary: 'Los enlaces de administrador, edición y solo lectura de un grupo.',
  usage: 'enlaces <grupo> [--rotar-lectura --si]',
  flags: [
    { name: 'rotar-lectura', kind: 'boolean', help: 'Genera un enlace de solo lectura nuevo (el anterior deja de valer). Requiere --si.' },
  ],
  notes: '--rotar-lectura rompe el enlace de solo lectura que ya habías repartido: pide --si.',
  example: 'cuadra enlaces piso',
  async run(ctx, args) {
    const group = groupArg(args, 'enlaces');
    if (args.bool('rotar-lectura')) {
      requireSi(ctx, 'Esto generaría un enlace de solo lectura nuevo y el anterior dejaría de funcionar.');
    }
    const result = await shareLinks(ctx.c, {
      group,
      rotate_read: args.bool('rotar-lectura'),
      ...asMember(ctx),
    });
    const data = result.data as {
      access: string;
      ownerLink: string | null;
      ownerCode: string | null;
      editLink: string | null;
      editCode: string | null;
      readLink: string | null;
      readCode: string | null;
    };
    if (ctx.json || ctx.simulate) {
      respondWrite(ctx, result);
      return;
    }
    ctx.out.line(`Enlaces · acceso ${data.access}`);
    if (data.ownerLink !== null) {
      ctx.out.line(`· Administrador · ${data.ownerLink} · código ${data.ownerCode ?? ''}`);
    }
    if (data.editLink !== null) {
      ctx.out.line(`· Edición · ${data.editLink} · código ${data.editCode ?? ''}`);
    }
    ctx.out.line(
      data.readLink === null
        ? '· Solo lectura · no disponible con este enlace'
        : `· Solo lectura · ${data.readLink} · código ${data.readCode ?? ''}`,
    );
    if (args.bool('rotar-lectura')) ctx.out.line('El enlace de solo lectura anterior ya no funciona.');
  },
};

// ------------------------------------------------------------------- ajustes

const ajustes: Command = {
  name: 'ajustes',
  summary: 'Simplificación de deudas, recordatorios, nombre, emoji, archivar o restaurar.',
  usage: 'ajustes <grupo> [--simplificar si|no] [--recordatorios si|no] [--nombre N] [--emoji 🏠] [--archivar --si | --restaurar --si]',
  flags: [
    { name: 'simplificar', kind: 'string', value: 'si|no', help: 'Deudas simplificadas (pocas transferencias) o solo directas.' },
    { name: 'recordatorios', kind: 'string', value: 'si|no', help: 'Recordatorios automáticos a quien debe.' },
    { name: 'nombre', kind: 'string', value: 'N', help: 'Nombre nuevo del grupo.' },
    { name: 'emoji', kind: 'string', value: '🏠', help: 'Icono nuevo del grupo.' },
    { name: 'archivar', kind: 'boolean', help: 'Archiva el grupo (solo lectura). Requiere --si.' },
    { name: 'restaurar', kind: 'boolean', help: 'Saca el grupo del archivo. Requiere --si.' },
  ],
  example: 'cuadra ajustes piso --simplificar si',
  async run(ctx, args) {
    const group = groupArg(args, 'ajustes');
    const archivar = args.bool('archivar');
    const restaurar = args.bool('restaurar');
    if (archivar && restaurar) {
      throw new UsageError('No puedo archivar y restaurar a la vez: elige --archivar o --restaurar.');
    }
    if (archivar) requireSi(ctx, 'Esto archivaría el grupo: pasaría a solo lectura hasta restaurarlo.');
    if (restaurar) requireSi(ctx, 'Esto restauraría el grupo y volvería a dejar apuntar cosas.');
    const simplificar = args.str('simplificar');
    const recordatorios = args.str('recordatorios');
    const nombre = args.str('nombre');
    const emoji = args.str('emoji');
    const result = await updateGroupSettings(ctx.c, {
      group,
      ...asMember(ctx),
      ...(simplificar === undefined ? {} : { simplify_debts: parseYesNo(simplificar, 'simplificar') }),
      ...(recordatorios === undefined ? {} : { reminders: parseYesNo(recordatorios, 'recordatorios') }),
      ...(nombre === undefined ? {} : { name: nombre }),
      ...(emoji === undefined ? {} : { emoji }),
      ...(archivar ? { archived: true } : {}),
      ...(restaurar ? { archived: false } : {}),
    });
    respondWrite(ctx, result);
  },
};

// -------------------------------------------------------------- grupo-similar

const grupoSimilar: Command = {
  name: 'grupo-similar',
  summary: 'Empieza un grupo nuevo con los mismos miembros, deudas y movimientos periódicos.',
  usage: 'grupo-similar <grupo> [--nombre N] [--archivar-viejo]',
  flags: [
    { name: 'nombre', kind: 'string', value: 'N', help: 'Nombre del grupo nuevo (por defecto «<nombre> (nuevo)»).' },
    { name: 'archivar-viejo', kind: 'boolean', help: 'Archiva el grupo original después de copiarlo. Requiere --si.' },
  ],
  example: 'cuadra grupo-similar piso --nombre "Piso 2027"',
  async run(ctx, args) {
    const group = groupArg(args, 'grupo-similar');
    if (args.bool('archivar-viejo')) {
      requireSi(ctx, 'Esto crearía el grupo nuevo y además archivarías el original.');
    }
    const result = await similarGroup(ctx.c, {
      group,
      ...asMember(ctx),
      ...(args.str('nombre') === undefined ? {} : { name: args.str('nombre') }),
      archive_old: args.bool('archivar-viejo'),
    });
    respondWrite(ctx, result);
  },
};

// --------------------------------------------------------------- borrar-grupo

const borrarGrupo: Command = {
  name: 'borrar-grupo',
  summary: 'Borra un grupo entero con todos sus movimientos. Requiere --si.',
  usage: 'borrar-grupo <grupo> --si',
  flags: [],
  notes: 'Se lleva por delante movimientos, tickets y fotos. No se puede deshacer.',
  example: 'cuadra borrar-grupo "Piso viejo" --si',
  async run(ctx, args) {
    const group = groupArg(args, 'borrar-grupo');
    const snapshot = await ctx.c.fetchGroup(group);
    const count = snapshot.transactions.length;
    const tickets = await snapshotTickets(ctx.c, snapshot.group.id);
    requireSi(
      ctx,
      `Esto borraría «${snapshot.group.name}» con ${countLine(count, 'movimiento', 'movimientos')}` +
        (tickets > 0 ? ` y ${countLine(tickets, 'ticket', 'tickets')}` : '') +
        ' del servidor.',
    );
    respondWrite(ctx, await deleteGroup(ctx.c, { group, ...asMember(ctx) }));
  },
};

async function snapshotTickets(c: Cuadra, groupId: string): Promise<number> {
  try {
    return (await c.client.listTickets(groupId, 'all')).length;
  } catch {
    return 0;
  }
}

// ------------------------------------------------------------------ personas

const personas: Command = {
  name: 'personas',
  summary: 'La gente del grupo, con su «cuenta como» y sus datos de pago.',
  usage: 'personas <grupo>',
  flags: [],
  example: 'cuadra personas piso',
  async run(ctx, args) {
    const group = groupArg(args, 'personas');
    const read = await getGroup(ctx.c, { group });
    const g = groupOf(read.data);
    if (ctx.json) {
      ctx.out.json({ groupId: g.id, members: g.members });
      return;
    }
    for (const member of g.members) {
      ctx.out.line(
        `· ${join([
          member.name,
          member.weight === 1 ? null : `cuenta ×${member.weight}`,
          member.archived ? 'archivado' : null,
          member.paymentInfo.trim() === '' ? null : `pago: ${member.paymentInfo.trim()}`,
          `id ${member.id}`,
        ])}`,
      );
    }
    const active = g.members.filter((member) => !member.archived).length;
    ctx.out.line(countLine(g.members.length, 'persona', 'personas') + ` · ${active} en los repartos nuevos`);
  },
};

// ------------------------------------------------------------------- persona

const persona: Command = {
  name: 'persona',
  summary: 'Cambia el nombre, el «cuenta como», los datos de pago o la foto de una persona.',
  usage: 'persona <grupo> <nombre> [--nombre NUEVO] [--cuenta-como N] [--datos-pago T] [--incluir si|no] [--foto RUTA]',
  flags: [
    { name: 'nombre', kind: 'string', value: 'NUEVO', help: 'Nombre nuevo.' },
    { name: 'cuenta-como', kind: 'number', value: 'N', help: 'Peso en los repartos (2 = cuenta doble).' },
    { name: 'datos-pago', kind: 'string', value: 'T', help: 'IBAN, Bizum, PayPal.me, Revolut o Lightning.' },
    { name: 'incluir', kind: 'string', value: 'si|no', help: 'Si entra en los repartos nuevos (no = archivar).' },
    { name: 'foto', kind: 'string', value: 'RUTA', help: 'Foto de perfil (JPEG, PNG, WEBP o HEIC).' },
  ],
  example: 'cuadra persona piso Marta --cuenta-como 2',
  async run(ctx, args) {
    const group = groupArg(args, 'persona');
    const member = args.require(1, 'la persona (nombre o id)');
    const hasChange =
      args.str('nombre') !== undefined ||
      args.str('cuenta-como') !== undefined ||
      args.str('datos-pago') !== undefined ||
      args.str('incluir') !== undefined ||
      args.str('foto') !== undefined;
    if (!hasChange) {
      throw new UsageError(
        'No me has dicho qué cambiar: --nombre, --cuenta-como, --datos-pago, --incluir o --foto.',
      );
    }

    const photoPath = args.str('foto');
    let photoNote = '';
    if (photoPath !== undefined) {
      const snapshot = await ctx.c.fetchGroup(group);
      const found = resolveMember(snapshot.group, member);
      const author = ctx.c.authorFor(snapshot.group, ctx.as);
      const file = readUploadFile(photoPath);
      const attachment = await ctx.c.client.uploadAttachment(
        snapshot.group.id,
        file.bytes,
        file.contentType,
        author,
      );
      await ctx.c.client.updateMember(
        snapshot.group.id,
        found.id,
        { photo: attachment.id },
        author,
      );
      photoNote = ` Foto actualizada (${attachment.id}).`;
    }

    const fieldsChanged =
      args.str('nombre') !== undefined ||
      args.str('cuenta-como') !== undefined ||
      args.str('datos-pago') !== undefined ||
      args.str('incluir') !== undefined;
    const newName = args.str('nombre');
    const datospago = args.str('datos-pago');
    const incluir = args.str('incluir');
    const updated = fieldsChanged
      ? await updateMember(ctx.c, {
          group,
          member,
          ...asMember(ctx),
          ...(newName === undefined ? {} : { name: newName }),
          ...(args.str('cuenta-como') === undefined ? {} : { weight: args.num('cuenta-como') }),
          ...(datospago === undefined ? {} : { payment_info: datospago }),
          ...(incluir === undefined ? {} : { include_in_new: parseYesNo(incluir, 'incluir') }),
        })
      : null;

    if (ctx.simulate) {
      printSimulated(ctx);
      return;
    }
    if (ctx.json) {
      ctx.out.json({ updated: updated === null ? null : updated.data, photo: photoPath !== undefined });
      return;
    }
    const text = [updated === null ? '' : updated.text, photoNote.trim()].filter(Boolean).join('\n');
    ctx.out.line(text === '' ? 'Sin cambios.' : text);
  },
};

// ------------------------------------------------------------ anadir-persona

const anadirPersona: Command = {
  name: 'anadir-persona',
  summary: 'Añade una persona al grupo.',
  usage: 'anadir-persona <grupo> <nombre>',
  flags: [],
  example: 'cuadra anadir-persona piso Lucía',
  async run(ctx, args) {
    const group = groupArg(args, 'anadir-persona');
    const name = args.rest(1, 'el nombre de la persona');
    respondWrite(ctx, await addMember(ctx.c, { group, name, ...asMember(ctx) }));
  },
};

export const GROUP_COMMANDS: readonly Command[] = [
  grupos,
  ver,
  crearGrupo,
  unirse,
  olvidar,
  yo,
  enlaces,
  ajustes,
  grupoSimilar,
  borrarGrupo,
  personas,
  persona,
  anadirPersona,
];
