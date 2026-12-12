// Movements: list, read, write (gasto, ingreso, pago), edit, delete, duplicate, settle up,
// remind, activity, statistics and exports.

import type { MovementArgs } from '../../core/cuadra.ts';
import { UsageError } from '../../core/errors.ts';
import {
  addMovement,
  addPayment,
  deleteTransaction,
  duplicateTransaction,
  exportCsv,
  exportXlsx,
  getActivity,
  getTransaction,
  listTransactions,
  remind,
  settleUp,
  statsOp,
  updateTransaction,
} from '../../core/ops/movements.ts';
import type { Args } from '../args.ts';
import type { FlagSpec } from '../args.ts';
import { countLine, join, movementLine } from '../format.ts';
import type { TxPayload } from '../format.ts';
import {
  amountInput,
  parseAmountArg,
  parseDateArg,
  parseKind,
  parsePayers,
  parseRepeatArg,
  parseSplitMode,
  parsePairs,
  splitNames,
} from '../parse.ts';
import type { Command, CommandContext } from './types.ts';
import { asMember, printSimulated, requireSi, respond, respondWrite } from './types.ts';
import { groupArg } from './grupos.ts';

/** Flags every movement command shares (gasto, ingreso, editar, apuntar-ticket). */
export const MOVEMENT_FLAGS: readonly FlagSpec[] = [
  { name: 'pago', kind: 'list', value: 'P[=12,5,Q=7]', help: 'Quién puso el dinero. Con varios, cuánto puso cada uno.' },
  { name: 'para', kind: 'list', value: 'A,B', help: 'Entre quiénes se reparte (por defecto, todo el grupo).' },
  { name: 'reparto', kind: 'string', value: 'MODO', help: 'iguales (por defecto), importes, partes o porcentaje.' },
  { name: 'valores', kind: 'list', value: 'A=1,B=2', help: 'El valor de cada persona con --reparto importes, partes o porcentaje.' },
  { name: 'fecha', kind: 'string', value: 'F', help: 'Fecha: 2026-12-31, 31/12/2026, hoy o ayer.' },
  { name: 'categoria', kind: 'string', value: 'C', help: 'Categoría (comida, supermercado, transporte…).' },
  { name: 'moneda', kind: 'string', value: 'USD', help: 'Moneda del importe (por defecto, la del grupo).' },
  { name: 'cambio', kind: 'string', value: '0,92', help: 'Cambio a la moneda del grupo.' },
  { name: 'repetir', kind: 'string', value: 'mes[:N][:hasta F]', help: 'Se repite cada día, semana, mes o año.' },
  { name: 'nota', kind: 'string', value: 'T', help: 'Nota libre.' },
  { name: 'foto', kind: 'list', value: 'RUTA', help: 'Foto o PDF del ticket que se sube con el movimiento.' },
];

interface MovementOptions {
  /** Currency of the amount: --moneda or the group currency. */
  currency: string;
  /** Cents written on the command line. */
  cents: number;
  title: string;
  args: Args;
  ctx: CommandContext;
  /** --pago is compulsory in gasto/ingreso/apuntar-ticket, optional in editar. */
  requirePayer: boolean;
}

/** The MovementArgs of a gasto/ingreso/editar from the flags and the title. */
export function movementArgsOf(options: MovementOptions): MovementArgs {
  const { args, currency } = options;
  const moneda = args.str('moneda');
  const fecha = args.str('fecha');
  const categoria = args.str('categoria');
  const nota = args.str('nota');
  const cambio = args.str('cambio');
  const repetir = args.str('repetir');
  const pago = args.list('pago');
  const para = args.list('para');
  const valores = args.list('valores');
  const reparto = args.str('reparto');

  if (options.requirePayer && pago.length === 0) {
    throw new UsageError('Falta --pago: dime quién puso el dinero (--pago Ana, o --pago Ana=12,5,Luis=7).');
  }
  if (valores.length > 0 && reparto === undefined) {
    throw new UsageError('--valores necesita --reparto (importes, partes o porcentaje).');
  }
  const mode = reparto === undefined ? undefined : parseSplitMode(reparto);
  if (mode !== undefined && mode !== 'equal' && valores.length === 0) {
    throw new UsageError(
      `Con --reparto ${reparto} hace falta --valores con lo de cada persona (--valores Ana=1,Luis=2).`,
    );
  }

  return {
    title: options.title,
    amount: amountInput(options.cents, currency),
    ...(options.ctx.as === undefined ? {} : { as_member: options.ctx.as }),
    ...(moneda === undefined ? {} : { currency: moneda.trim().toUpperCase() }),
    ...(cambio === undefined ? {} : { rate: cambio }),
    ...(fecha === undefined ? {} : { date: parseDateArg(fecha) }),
    ...(categoria === undefined ? {} : { category: categoria }),
    ...(nota === undefined ? {} : { note: nota }),
    ...(repetir === undefined ? {} : { repeat: parseRepeatArg(repetir) }),
    ...(pago.length === 0 ? {} : { paid_by: parsePayers(pago, currency) }),
    ...(para.length === 0 ? {} : { split_between: splitNames(para) }),
    ...(mode === undefined ? {} : { split_mode: mode }),
    ...(valores.length === 0 ? {} : { split_values: parsePairs(valores, 'valores') }),
    ...(args.list('foto').length === 0 ? {} : { receipt_paths: args.list('foto') }),
  };
}

// --------------------------------------------------------------- movimientos

const movimientos: Command = {
  name: 'movimientos',
  summary: 'Los movimientos de un grupo, filtrables y con --json.',
  usage: 'movimientos <grupo> [--buscar T] [--persona P] [--categoria C] [--tipo gasto|ingreso|pago] [--desde F] [--hasta F] [--limite 20]',
  flags: [
    { name: 'buscar', kind: 'string', value: 'T', help: 'Texto libre por concepto, nota o categoría.' },
    { name: 'persona', kind: 'string', value: 'P', help: 'Solo donde esta persona pagó o comparte.' },
    { name: 'categoria', kind: 'string', value: 'C', help: 'Solo esta categoría.' },
    { name: 'tipo', kind: 'string', value: 'gasto|ingreso|pago', help: 'Solo gastos, ingresos o pagos.' },
    { name: 'desde', kind: 'string', value: 'F', help: 'Desde esta fecha (incluida).' },
    { name: 'hasta', kind: 'string', value: 'F', help: 'Hasta esta fecha (incluida).' },
    { name: 'limite', kind: 'number', value: '20', help: 'Cuántos enseñar (0 = todos).' },
  ],
  example: 'cuadra movimientos piso --persona Ana --desde 2026-01-01 --limite 5',
  async run(ctx, args) {
    const group = groupArg(args, 'movimientos');
    const tipo = args.str('tipo');
    const desde = args.str('desde');
    const hasta = args.str('hasta');
    const result = await listTransactions(ctx.c, {
      group,
      ...(args.str('buscar') === undefined ? {} : { query: args.str('buscar') }),
      ...(args.str('persona') === undefined ? {} : { member: args.str('persona') }),
      ...(args.str('categoria') === undefined ? {} : { category: args.str('categoria') }),
      ...(tipo === undefined ? {} : { kind: parseKind(tipo) }),
      ...(desde === undefined ? {} : { from_date: parseDateArg(desde) }),
      ...(hasta === undefined ? {} : { to_date: parseDateArg(hasta) }),
      ...(args.str('limite') === undefined ? {} : { limit: args.num('limite') }),
    });
    const data = result.data as {
      total: number;
      returned?: number;
      transactions: MovingTx[];
    };
    if (ctx.json) {
      ctx.out.json(result.data);
      return;
    }
    if (data.transactions.length === 0) {
      ctx.out.line(result.text);
      return;
    }
    for (const tx of data.transactions) ctx.out.line(`· ${movementLine(tx)}`);
    ctx.out.line(
      data.returned !== undefined && data.returned < data.total
        ? `${countLine(data.returned, 'movimiento', 'movimientos')} de ${data.total}`
        : countLine(data.total, 'movimiento', 'movimientos'),
    );
  },
};

type MovingTx = TxPayload;

// ----------------------------------------------------------------- movimiento

const movimiento: Command = {
  name: 'movimiento',
  summary: 'Un movimiento con todo el detalle: quién pagó, reparto, tickets y autor.',
  usage: 'movimiento <grupo> <id>',
  flags: [],
  example: 'cuadra movimiento piso AbC123',
  async run(ctx, args) {
    const group = groupArg(args, 'movimiento');
    const id = args.require(1, 'el id del movimiento');
    respond(ctx, await getTransaction(ctx.c, { group, transaction_id: id }));
  },
};

// --------------------------------------------------------------------- gasto

const gasto: Command = {
  name: 'gasto',
  summary: 'Apunta un gasto: importe, concepto y quién pagó.',
  usage: 'gasto <grupo> <importe> <concepto…> --pago P [opciones]',
  flags: MOVEMENT_FLAGS,
  example: 'cuadra gasto piso 45,20 Cena --pago Ana --para Ana,Luis',
  async run(ctx, args) {
    const group = groupArg(args, 'gasto');
    const amountText = args.require(1, 'el importe (por ejemplo 12,50)');
    const title = args.rest(2, 'el concepto (de qué es el gasto)');
    const snapshot = await ctx.c.fetchGroup(group);
    const currency = (args.str('moneda') ?? snapshot.group.currency).trim().toUpperCase();
    const cents = parseAmountArg(amountText, currency, 'del gasto');
    const movement = movementArgsOf({ ctx, args, currency, cents, title, requirePayer: true });
    writeMovement(ctx, 'Gasto apuntado', await addMovement(ctx.c, { group, kind: 'expense', args: movement }));
  },
};

// ------------------------------------------------------------------- ingreso

const ingreso: Command = {
  name: 'ingreso',
  summary: 'Apunta un ingreso o devolución: quién lo recibió y entre quiénes se reparte.',
  usage: 'ingreso <grupo> <importe> <concepto…> --pago P [opciones]',
  flags: MOVEMENT_FLAGS,
  notes: '--pago es quien recibió el dinero; --para, entre quiénes se reparte.',
  example: 'cuadra ingreso piso 30 Devolución del hotel --pago Luis',
  async run(ctx, args) {
    const group = groupArg(args, 'ingreso');
    const amountText = args.require(1, 'el importe (por ejemplo 12,50)');
    const title = args.rest(2, 'el concepto (de qué es el ingreso)');
    const snapshot = await ctx.c.fetchGroup(group);
    const currency = (args.str('moneda') ?? snapshot.group.currency).trim().toUpperCase();
    const cents = parseAmountArg(amountText, currency, 'del ingreso');
    const movement = movementArgsOf({ ctx, args, currency, cents, title, requirePayer: true });
    writeMovement(ctx, 'Ingreso apuntado', await addMovement(ctx.c, { group, kind: 'income', args: movement }));
  },
};

// ---------------------------------------------------------------------- pago

const pago: Command = {
  name: 'pago',
  summary: 'Apunta un pago de una persona a otra (deuda saldada).',
  usage: 'pago <grupo> <de> <a> <importe> [--fecha F]',
  flags: [{ name: 'fecha', kind: 'string', value: 'F', help: 'Fecha del pago (por defecto, hoy).' }],
  example: 'cuadra pago piso Luis Ana 22,10',
  async run(ctx, args) {
    const group = groupArg(args, 'pago');
    const from = args.require(1, 'quién paga');
    const to = args.require(2, 'quién cobra');
    const amountText = args.require(3, 'el importe');
    const snapshot = await ctx.c.fetchGroup(group);
    const currency = snapshot.group.currency;
    const cents = parseAmountArg(amountText, currency, 'del pago');
    const fecha = args.str('fecha');
    writeMovement(
      ctx,
      'Pago apuntado',
      await addPayment(ctx.c, {
        group,
        from,
        to,
        amount: amountInput(cents, currency),
        ...asMember(ctx),
        ...(fecha === undefined ? {} : { date: parseDateArg(fecha) }),
      }),
    );
  },
};

// -------------------------------------------------------------------- editar

const editar: Command = {
  name: 'editar',
  summary: 'Cambia un movimiento: importe, concepto, fecha, reparto, nota o tickets.',
  usage: 'editar <grupo> <id> [--importe X] [--concepto T] [opciones de gasto]',
  flags: [
    ...MOVEMENT_FLAGS,
    { name: 'importe', kind: 'string', value: 'X', help: 'Importe nuevo (si no, se queda el que tenía).' },
    { name: 'concepto', kind: 'string', value: 'T', help: 'Concepto nuevo.' },
  ],
  notes: 'Un pago solo deja cambiar importe, fecha, concepto y nota.',
  example: 'cuadra editar piso AbC123 --importe 50 --nota "con propina"',
  async run(ctx, args) {
    const group = groupArg(args, 'editar');
    const id = args.require(1, 'el id del movimiento');
    const snapshot = await ctx.c.fetchGroup(group);
    const target = snapshot.transactions.find((tx) => tx.id === id);
    const currency = (args.str('moneda') ?? target?.currency ?? snapshot.group.currency)
      .trim()
      .toUpperCase();
    const importe = args.str('importe');
    const concepto = args.str('concepto');
    const fecha = args.str('fecha');
    const categoria = args.str('categoria');
    const nota = args.str('nota');
    const cambio = args.str('cambio');
    const repetir = args.str('repetir');
    const pago = args.list('pago');
    const para = args.list('para');
    const valores = args.list('valores');
    const reparto = args.str('reparto');
    const mode = reparto === undefined ? undefined : parseSplitMode(reparto);

    const movement: MovementArgs & { group: string; transaction_id: string } = {
      group,
      transaction_id: id,
      ...asMember(ctx),
      ...(importe === undefined
        ? {}
        : { amount: amountInput(parseAmountArg(importe, currency, 'del movimiento'), currency) }),
      ...(concepto === undefined ? {} : { title: concepto }),
      ...(args.str('moneda') === undefined ? {} : { currency: currency }),
      ...(cambio === undefined ? {} : { rate: cambio }),
      ...(fecha === undefined ? {} : { date: parseDateArg(fecha) }),
      ...(categoria === undefined ? {} : { category: categoria }),
      ...(nota === undefined ? {} : { note: nota }),
      ...(repetir === undefined ? {} : { repeat: parseRepeatArg(repetir) }),
      ...(pago.length === 0 ? {} : { paid_by: parsePayers(pago, currency) }),
      ...(para.length === 0 ? {} : { split_between: splitNames(para) }),
      ...(mode === undefined ? {} : { split_mode: mode }),
      ...(valores.length === 0 ? {} : { split_values: parsePairs(valores, 'valores') }),
      ...(args.list('foto').length === 0 ? {} : { receipt_paths: args.list('foto') }),
    };
    writeMovement(ctx, 'Movimiento actualizado', await updateTransaction(ctx.c, movement));
  },
};

// -------------------------------------------------------------------- borrar

const borrar: Command = {
  name: 'borrar',
  summary: 'Borra un movimiento. Requiere --si.',
  usage: 'borrar <grupo> <id> --si',
  flags: [],
  notes: 'Los saldos se recalculan sin él. No se puede deshacer.',
  example: 'cuadra borrar piso AbC123 --si',
  async run(ctx, args) {
    const group = groupArg(args, 'borrar');
    const id = args.require(1, 'el id del movimiento');
    const snapshot = await ctx.c.fetchGroup(group);
    const target = ctx.c.findTransaction(snapshot.group, snapshot.transactions, id);
    requireSi(
      ctx,
      `Esto borraría ${target.kind === 'transfer' ? 'el pago' : target.kind === 'income' ? 'el ingreso' : 'el gasto'} ` +
        `«${target.title}» de ${target.date} en «${snapshot.group.name}».`,
    );
    respondWrite(
      ctx,
      await deleteTransaction(ctx.c, { group, transaction_id: target.id, ...asMember(ctx) }),
    );
  },
};

// ------------------------------------------------------------------ duplicar

const duplicar: Command = {
  name: 'duplicar',
  summary: 'Copia un movimiento con su importe, pagadores y reparto.',
  usage: 'duplicar <grupo> <id> [--fecha F] [--concepto T]',
  flags: [
    { name: 'fecha', kind: 'string', value: 'F', help: 'Fecha de la copia (por defecto, hoy).' },
    { name: 'concepto', kind: 'string', value: 'T', help: 'Concepto de la copia.' },
  ],
  example: 'cuadra duplicar piso AbC123',
  async run(ctx, args) {
    const group = groupArg(args, 'duplicar');
    const id = args.require(1, 'el id del movimiento');
    const fecha = args.str('fecha');
    const concepto = args.str('concepto');
    writeMovement(
      ctx,
      'Copia apuntada',
      await duplicateTransaction(ctx.c, {
        group,
        transaction_id: id,
        ...asMember(ctx),
        ...(fecha === undefined ? {} : { date: parseDateArg(fecha) }),
        ...(concepto === undefined ? {} : { title: concepto }),
      }),
    );
  },
};

// -------------------------------------------------------------------- saldar

const saldar: Command = {
  name: 'saldar',
  summary: 'Los pagos que dejan el grupo a cero; con --apuntar los apunta.',
  usage: 'saldar <grupo> [--apuntar] [--de P] [--a Q]',
  flags: [
    { name: 'apuntar', kind: 'boolean', help: 'Apunta los pagos sugeridos en vez de solo enseñarlos.' },
    { name: 'de', kind: 'string', value: 'P', help: 'Solo el pago que hace esta persona.' },
    { name: 'a', kind: 'string', value: 'Q', help: 'Solo el pago que cobra esta persona.' },
  ],
  example: 'cuadra saldar piso --apuntar',
  async run(ctx, args) {
    const group = groupArg(args, 'saldar');
    const de = args.str('de');
    const a = args.str('a');
    const only = de === undefined && a === undefined ? undefined : { ...(de === undefined ? {} : { from: de }), ...(a === undefined ? {} : { to: a }) };
    respondWrite(
      ctx,
      await settleUp(ctx.c, {
        group,
        record: args.bool('apuntar'),
        ...asMember(ctx),
        ...(only === undefined ? {} : { only }),
        hint: 'Repite la orden con «--apuntar» para apuntarlos tal cual.',
      }),
    );
  },
};

// ------------------------------------------------------------------ recordar

const recordar: Command = {
  name: 'recordar',
  summary: 'Manda un aviso a quien debe (o a todos) y te da el texto para WhatsApp.',
  usage: 'recordar <grupo> (<persona> | --todos)',
  flags: [{ name: 'todos', kind: 'boolean', help: 'Recordar todas las deudas pendientes.' }],
  example: 'cuadra recordar piso Luis',
  async run(ctx, args) {
    const group = groupArg(args, 'recordar');
    const persona = args.positionals[1];
    const todos = args.bool('todos');
    if (persona === undefined && !todos) {
      throw new UsageError('Falta a quién recordar: «cuadra recordar <grupo> <persona>» o --todos.');
    }
    if (persona !== undefined && todos) {
      throw new UsageError('O una persona, o --todos: no las dos cosas.');
    }
    respondWrite(
      ctx,
      await remind(ctx.c, {
        group,
        ...asMember(ctx),
        ...(persona === undefined ? {} : { from: persona }),
        ...(todos ? { all: true } : {}),
      }),
    );
  },
};

// ------------------------------------------------------------------ actividad

const actividad: Command = {
  name: 'actividad',
  summary: 'Quién hizo qué y cuándo en el grupo.',
  usage: 'actividad <grupo> [--limite 20]',
  flags: [{ name: 'limite', kind: 'number', value: '20', help: 'Cuántas entradas (1..100).' }],
  example: 'cuadra actividad piso --limite 5',
  async run(ctx, args) {
    const group = groupArg(args, 'actividad');
    const limite = args.num('limite');
    const result = await getActivity(ctx.c, {
      group,
      ...(limite === undefined ? {} : { limit: limite }),
    });
    const data = result.data as { items: { at: string; authorName: string | null; summary: string }[] };
    if (ctx.json) {
      ctx.out.json(result.data);
      return;
    }
    if (data.items.length === 0) {
      ctx.out.line(result.text);
      return;
    }
    for (const item of data.items) {
      const when = item.at.slice(0, 16).replace('T', ' ');
      ctx.out.line(`· ${join([when, item.authorName, item.summary])}`);
    }
    ctx.out.line(countLine(data.items.length, 'entrada', 'entradas'));
  },
};

// --------------------------------------------------------------- estadisticas

const estadisticas: Command = {
  name: 'estadisticas',
  summary: 'Totales por categoría, persona y mes, filtrables por fechas y persona.',
  usage: 'estadisticas <grupo> [--desde F] [--hasta F] [--persona P]',
  flags: [
    { name: 'desde', kind: 'string', value: 'F', help: 'Desde esta fecha (incluida).' },
    { name: 'hasta', kind: 'string', value: 'F', help: 'Hasta esta fecha (incluida).' },
    { name: 'persona', kind: 'string', value: 'P', help: 'Solo lo que pagó o comparte esta persona.' },
  ],
  example: 'cuadra estadisticas piso --desde 2026-01-01',
  async run(ctx, args) {
    const group = groupArg(args, 'estadisticas');
    const desde = args.str('desde');
    const hasta = args.str('hasta');
    const result = await statsOp(ctx.c, {
      group,
      ...(desde === undefined ? {} : { from: parseDateArg(desde) }),
      ...(hasta === undefined ? {} : { to: parseDateArg(hasta) }),
      ...(args.str('persona') === undefined ? {} : { member: args.str('persona') }),
    });
    if (ctx.json) {
      ctx.out.json(result.data);
      return;
    }
    ctx.out.line(result.text);
  },
};

// -------------------------------------------------------------------- exportar

const exportar: Command = {
  name: 'exportar',
  summary: 'El grupo en CSV o en Excel.',
  usage: 'exportar <grupo> --csv|--xlsx [--a RUTA]',
  flags: [
    { name: 'csv', kind: 'boolean', help: 'CSV de todos los movimientos.' },
    { name: 'xlsx', kind: 'boolean', help: 'Libro de Excel con hojas de todo.' },
    { name: 'a', kind: 'string', value: 'RUTA', help: 'Archivo donde guardarlo.' },
  ],
  notes: 'Sin --a, el CSV sale por la salida (para pipear) y el Excel se guarda en ./<grupo>.xlsx.',
  example: 'cuadra exportar piso --csv --a piso.csv',
  async run(ctx, args) {
    const group = groupArg(args, 'exportar');
    const csv = args.bool('csv');
    const xlsx = args.bool('xlsx');
    if (csv === xlsx) {
      throw new UsageError('Elige uno: --csv o --xlsx.');
    }
    const target = args.str('a');
    if (xlsx) {
      respondWrite(
        ctx,
        await exportXlsx(ctx.c, { group, ...(target === undefined ? {} : { path: target }) }),
      );
      return;
    }
    const result = await exportCsv(ctx.c, { group });
    if (ctx.json) {
      ctx.out.json(result.data);
      return;
    }
    if (target === undefined) {
      ctx.out.line(result.text);
      return;
    }
    const data = result.data as { csv: string; rows: number; groupName?: string };
    ctx.c.writeFile(target, new TextEncoder().encode(data.csv));
    ctx.out.line(
      `CSV de «${data.groupName ?? group}» guardado en ${target} · ${countLine(data.rows, 'movimiento', 'movimientos')}`,
    );
  },
};

/**
 * A movement written: the sentence and one line with its data. `--json` prints the whole
 * payload; `--simular` prints the request that was not sent.
 */
function writeMovement(
  ctx: CommandContext,
  headline: string,
  result: { text: string; data: unknown },
): void {
  if (ctx.simulate) {
    printSimulated(ctx);
    return;
  }
  if (ctx.json) {
    ctx.out.json(result.data);
    return;
  }
  const tx = (result.data as { transaction?: TxPayload }).transaction;
  if (tx === undefined) {
    ctx.out.line(result.text);
    return;
  }
  ctx.out.line(headline);
  ctx.out.line(`· ${movementLine(tx)}`);
}

export const MOVEMENT_COMMANDS: readonly Command[] = [
  movimientos,
  movimiento,
  gasto,
  ingreso,
  pago,
  editar,
  borrar,
  duplicar,
  saldar,
  recordar,
  actividad,
  estadisticas,
  exportar,
];
