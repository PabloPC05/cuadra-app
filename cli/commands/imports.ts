// Importing balances: by hand ("A=12,5 B=-12,5") or from a Splitwise CSV export.
// Both write one «Saldo importado» transfer per debt: they ask for --si.

import { UsageError } from '../../core/errors.ts';
import { importBalances, importSplitwiseCsv } from '../../core/ops/imports.ts';
import { amountInput, parseDateArg, parseSignedAmountArg } from '../parse.ts';
import { countLine, join, money } from '../format.ts';
import type { Command } from './types.ts';
import { asMember, printSimulated, requireSi, respond, respondWrite } from './types.ts';
import { groupArg } from './grupos.ts';

const importarSaldos: Command = {
  name: 'importar-saldos',
  summary: 'Empieza el grupo con saldos que ya existían (tienen que sumar 0). Requiere --si.',
  usage: 'importar-saldos <grupo> A=12,5 B=-12,5 [--fecha F] --si',
  flags: [{ name: 'fecha', kind: 'string', value: 'F', help: 'Fecha de los traspasos (por defecto, hoy).' }],
  notes: 'Positivo = le deben; negativo = debe. Se apuntan como traspasos «Saldo importado».',
  example: 'cuadra importar-saldos piso Ana=12,5 Luis=-12,5 --si',
  async run(ctx, args) {
    const group = groupArg(args, 'importar-saldos');
    const raw = args.positionals.slice(1);
    if (raw.length === 0) {
      throw new UsageError('Falta el saldo de cada persona: «A=12,5 B=-12,5».');
    }
    const snapshot = await ctx.c.fetchGroup(group);
    const currency = snapshot.group.currency;

    const balances: Record<string, string> = {};
    let total = 0;
    for (const entry of raw) {
      const equals = entry.indexOf('=');
      if (equals <= 0) {
        throw new UsageError(`«${entry}» no es un saldo: escríbelo como Ana=12,5.`);
      }
      const who = entry.slice(0, equals).trim();
      const cents = parseSignedAmountArg(entry.slice(equals + 1).trim(), currency, `el saldo de ${who}`);
      balances[who] = amountInput(cents, currency);
      total += cents;
    }
    if (total !== 0) {
      throw new UsageError(
        `Los saldos tienen que sumar 0 y suman ${money(total, currency)}: revisa los importes ` +
          '(positivo = le deben, negativo = debe).',
      );
    }

    const fecha = args.str('fecha');
    requireSi(
      ctx,
      `Esto apuntaría ${countLine(Object.keys(balances).length, 'saldo', 'saldos')} en «${snapshot.group.name}» ` +
        `como traspasos «Saldo importado» · ${join(
          Object.entries(balances).map(([who, value]) => `${who} ${value}`),
        )}.`,
    );

    respondWrite(
      ctx,
      await importBalances(ctx.c, {
        group,
        balances,
        ...asMember(ctx),
        ...(fecha === undefined ? {} : { date: parseDateArg(fecha) }),
      }),
    );
  },
};

const importarSplitwise: Command = {
  name: 'importar-splitwise',
  summary: 'Importa los saldos de un CSV de Splitwise. Requiere --si.',
  usage: 'importar-splitwise <grupo> <csv> [--fecha F] --si',
  flags: [{ name: 'fecha', kind: 'string', value: 'F', help: 'Fecha de los traspasos (por defecto, hoy).' }],
  notes: 'Lee la fila «Total balance» (o suma las columnas) y añade las personas que falten.',
  example: 'cuadra importar-splitwise piso ~/splitwise-piso.csv --si',
  async run(ctx, args) {
    const group = groupArg(args, 'importar-splitwise');
    const path = args.require(1, 'la ruta del CSV de Splitwise');
    const fecha = args.str('fecha');
    requireSi(
      ctx,
      `Esto leería «${path}» y apuntaría sus deudas como traspasos «Saldo importado» en «${group}».`,
    );
    const result = await importSplitwiseCsv(ctx.c, {
      group,
      path,
      ...asMember(ctx),
      ...(fecha === undefined ? {} : { date: parseDateArg(fecha) }),
    });
    if (ctx.simulate) {
      printSimulated(ctx);
      return;
    }
    respond(ctx, result);
  },
};

export const IMPORT_COMMANDS: readonly Command[] = [importarSaldos, importarSplitwise];
