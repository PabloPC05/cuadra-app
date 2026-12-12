// Commands that are not about one group: converting an amount between currencies.

import { UsageError } from '../../core/errors.ts';
import { convert } from '../../core/ops/meta.ts';
import { amountInput, parseAmountArg, parseDateArg } from '../parse.ts';
import type { Command } from './types.ts';
import { respond } from './types.ts';

const cambio: Command = {
  name: 'cambio',
  summary: 'Convierte un importe entre dos monedas con el cambio del servidor.',
  usage: 'cambio <de> <a> [importe] [--fecha F]',
  flags: [{ name: 'fecha', kind: 'string', value: 'F', help: 'Cambio histórico de esa fecha.' }],
  notes: 'Sin importe convierte 1 unidad. Las monedas van con tres letras (EUR, USD, JPY).',
  example: 'cuadra cambio EUR USD 100',
  async run(ctx, args) {
    const from = args.require(0, 'la moneda de origen (EUR, USD…)').trim().toUpperCase();
    const to = args.require(1, 'la moneda de destino (EUR, USD…)').trim().toUpperCase();
    const raw = args.positionals[2];
    const fecha = args.str('fecha');
    const date = fecha === undefined ? undefined : parseDateArg(fecha);
    let amount = '1';
    if (raw !== undefined) {
      if (!/^[A-Z]{3}$/.test(from)) {
        throw new UsageError(`«${from}» no es una moneda: usa tres letras, por ejemplo EUR.`);
      }
      amount = amountInput(parseAmountArg(raw, from, 'a convertir'), from);
    }
    const result = await convert(ctx.c, {
      from,
      to,
      amount,
      ...(date === undefined ? {} : { date }),
    });
    if (ctx.json) {
      ctx.out.json(result.data);
      return;
    }
    respond(ctx, result);
  },
};

export const OTHER_COMMANDS: readonly Command[] = [cambio];
