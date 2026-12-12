// Flag parsing for the CLI: strict, Spanish and small.
//
// Every command declares its flags; anything else is a usage error (exit code 2) that says
// what was expected. `--json`, `--simular`, `--si`, `--como` and `--help` are global.

import { UsageError } from '../core/errors.ts';

export type FlagKind = 'string' | 'number' | 'boolean' | 'list';

export interface FlagSpec {
  /** Without the leading dashes. */
  name: string;
  kind: FlagKind;
  /** Placeholder shown in the help, e.g. "T", "P=12,5". */
  value?: string;
  help: string;
}

/** Flags every command accepts. */
export const GLOBAL_FLAGS: readonly FlagSpec[] = [
  { name: 'json', kind: 'boolean', help: 'JSON en vez de texto, para jq.' },
  { name: 'simular', kind: 'boolean', help: 'Enseña la petición que se haría y no la manda.' },
  { name: 'si', kind: 'boolean', help: 'Confirma una acción destructiva o difícil de deshacer.' },
  { name: 'como', kind: 'string', value: 'PERSONA', help: 'Quién firma el cambio (por defecto, «yo»).' },
  { name: 'help', kind: 'boolean', help: 'Ayuda de esta orden.' },
];

export interface ParsedArgs {
  /** Everything that is not a flag, in order. */
  positionals: string[];
  /** Flag name -> value (true for booleans, list for repeated ones). */
  values: Map<string, string | boolean | string[]>;
  /** Flags the command knows, for the error messages. */
  specs: readonly FlagSpec[];
}

function specOf(specs: readonly FlagSpec[], name: string): FlagSpec | undefined {
  return specs.find((spec) => spec.name === name);
}

/** Flags in the order they were written, so a repeated list keeps its order. */
function pushValue(parsed: ParsedArgs, spec: FlagSpec, raw: string | boolean): void {
  if (spec.kind === 'list') {
    const current = parsed.values.get(spec.name);
    const list = Array.isArray(current) ? current : [];
    list.push(String(raw));
    parsed.values.set(spec.name, list);
    return;
  }
  parsed.values.set(spec.name, raw);
}

/**
 * Parses argv for a command. Accepts `--x value`, `--x=value`, `--flag` and `--` to stop.
 * A value that starts with `--` is never taken as the value of a flag: it is a missing one.
 */
export function parseArgs(specs: readonly FlagSpec[], argv: string[]): ParsedArgs {
  const all = [...specs, ...GLOBAL_FLAGS];
  const parsed: ParsedArgs = { positionals: [], values: new Map(), specs: all };
  let onlyPositionals = false;

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (onlyPositionals) {
      parsed.positionals.push(token);
      continue;
    }
    if (token === '--') {
      onlyPositionals = true;
      continue;
    }
    if (!token.startsWith('-') || token === '-') {
      parsed.positionals.push(token);
      continue;
    }
    if (!token.startsWith('--')) {
      throw new UsageError(`No entiendo «${token}»: las opciones van con dos guiones (--json).`);
    }
    const body = token.slice(2);
    const equals = body.indexOf('=');
    const name = equals < 0 ? body : body.slice(0, equals);
    const inline = equals < 0 ? undefined : body.slice(equals + 1);
    const spec = specOf(all, name);
    if (spec === undefined) {
      throw new UsageError(
        `No conozco la opción --${name}. Mira «--help» para ver las que hay.`,
      );
    }
    if (spec.kind === 'boolean') {
      if (inline !== undefined) {
        pushValue(parsed, spec, inline === 'true' || inline === 'si' || inline === '1');
      } else {
        pushValue(parsed, spec, true);
      }
      continue;
    }
    if (inline !== undefined) {
      pushValue(parsed, spec, inline);
      continue;
    }
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      throw new UsageError(
        `La opción --${name} necesita un valor${spec.value === undefined ? '' : ` (${spec.value})`}.`,
      );
    }
    index += 1;
    pushValue(parsed, spec, next);
  }
  return parsed;
}

export class Args {
  readonly positionals: string[];
  private readonly parsed: ParsedArgs;

  constructor(parsed: ParsedArgs) {
    this.parsed = parsed;
    this.positionals = parsed.positionals;
  }

  has(name: string): boolean {
    return this.parsed.values.has(name);
  }

  bool(name: string): boolean {
    const value = this.parsed.values.get(name);
    return value === true || value === 'true' || value === 'si' || value === '1';
  }

  str(name: string): string | undefined {
    const value = this.parsed.values.get(name);
    if (value === undefined) return undefined;
    if (Array.isArray(value)) return value[value.length - 1];
    if (typeof value === 'boolean') return value ? 'si' : undefined;
    return value;
  }

  list(name: string): string[] {
    const value = this.parsed.values.get(name);
    if (value === undefined) return [];
    if (Array.isArray(value)) return value;
    return [typeof value === 'boolean' ? String(value) : value];
  }

  num(name: string): number | undefined {
    const raw = this.str(name);
    if (raw === undefined) return undefined;
    const value = Number(raw.replace(',', '.'));
    if (!Number.isFinite(value)) {
      throw new UsageError(`--${name} tiene que ser un número (he leído «${raw}»).`);
    }
    return value;
  }

  /** Positional `index`, or a usage error naming what was expected. */
  require(index: number, what: string): string {
    const value = this.positionals[index];
    if (value === undefined || value.trim() === '') {
      throw new UsageError(`Falta ${what}.`);
    }
    return value;
  }

  /** Everything from `index` on, joined with single spaces (a free-form title). */
  rest(index: number, what: string): string {
    const value = this.positionals.slice(index).join(' ').trim();
    if (value === '') throw new UsageError(`Falta ${what}.`);
    return value;
  }
}

/** --help text of one command: usage, example and every flag. */
export function commandHelp(command: {
  usage: string;
  summary: string;
  example: string;
  flags: readonly FlagSpec[];
  notes?: string;
}): string {
  const lines = [`cuadra ${command.usage}`, '', command.summary, ''];
  if (command.flags.length > 0) {
    lines.push('Opciones:');
    const width = Math.max(...command.flags.map((flag) => labelOf(flag).length), 8);
    for (const flag of command.flags) {
      lines.push(`  ${labelOf(flag).padEnd(width)}  ${flag.help}`);
    }
    lines.push('');
  }
  lines.push('Globales: --json · --simular · --si · --como PERSONA');
  if (command.notes !== undefined) lines.push('', command.notes);
  lines.push('', 'Ejemplo:', `  ${command.example}`);
  return lines.join('\n');
}

function labelOf(flag: FlagSpec): string {
  const name = `--${flag.name}`;
  return flag.value === undefined ? name : `${name} ${flag.value}`;
}
