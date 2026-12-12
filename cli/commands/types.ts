// The shape every command has: metadata for the help, and a run that talks to core/.

import type { Cuadra, OpResult } from '../../core/cuadra.ts';
import { UsageError } from '../../core/errors.ts';
import type { FlagSpec } from '../args.ts';
import type { Args } from '../args.ts';
import type { CliConfig } from '../config.ts';
import type { Output } from '../format.ts';

export interface CommandContext {
  /** The client, already configured (server key, --simular, registry). */
  c: Cuadra;
  out: Output;
  /** --json: structured output instead of text. */
  json: boolean;
  /** --simular: show the request, send nothing. */
  simulate: boolean;
  /** --si: the person confirmed a destructive action. */
  yes: boolean;
  /** --como PERSONA: who signs the write. */
  as: string | undefined;
  config: CliConfig;
}

export interface Command {
  name: string;
  /** One line for the general help. */
  summary: string;
  /** "gasto <grupo> <importe> <concepto…> [opciones]" */
  usage: string;
  flags: readonly FlagSpec[];
  example: string;
  /** Extra paragraph of the command's help (e.g. what --si protects). */
  notes?: string;
  run(ctx: CommandContext, args: Args): Promise<void>;
}

/** Prints an operation result as text, or as JSON with --json. */
export function respond(ctx: CommandContext, result: OpResult): void {
  if (ctx.json) {
    ctx.out.json(result.data);
    return;
  }
  ctx.out.line(result.text);
}

/**
 * A write: when --simular is on, the requests the client recorded are shown instead of
 * the operation's answer (the operation itself ran with a client that sent nothing).
 */
export function respondWrite(ctx: CommandContext, result: OpResult): void {
  if (ctx.simulate) {
    printSimulated(ctx);
    return;
  }
  respond(ctx, result);
}

/** --como, ready to spread into any write. */
export function asMember(ctx: CommandContext): { as_member?: string } {
  return ctx.as === undefined ? {} : { as_member: ctx.as };
}

/** Prints what --simular would have sent: one block per request. */
export function printSimulated(ctx: CommandContext): void {
  const captured = ctx.c.client.captured;
  if (captured.length === 0) {
    ctx.out.line('Simulado: esta orden no escribe nada en el servidor.');
    return;
  }
  for (const request of captured) {
    const url = request.path;
    if (request.bytes !== undefined) {
      ctx.out.line(`${request.method} ${url} · ${request.bytes} bytes ${request.contentType ?? ''}`.trim());
      continue;
    }
    ctx.out.line(`${request.method} ${url}`);
    if (request.body !== undefined) {
      ctx.out.line(JSON.stringify(request.body, null, 2));
    }
  }
}

/**
 * Refuses to go on unless --si was given, explaining what would happen.
 * The message ends the run with exit code 2 (a usage error, not a failure of the API).
 */
export function requireSi(ctx: CommandContext, what: string): void {
  if (ctx.yes) return;
  throw new UsageError(
    [
      what,
      'No lo he hecho porque no se puede deshacer: si es lo que quieres, repite la orden con --si.',
    ].join('\n'),
  );
}
