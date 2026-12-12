// cuadra — la CLI de Cuadra: grupos, gastos, pagos y tickets desde la terminal.
//
//   node --experimental-strip-types --disable-warning=ExperimentalWarning cli/cuadra.ts ver piso
//
// Sin dependencias: solo node: y shared/core. La salida es texto llano en español (con
// --json, JSON para jq). Códigos de salida: 0 bien, 1 error de la operación o de la API,
// 2 error de uso, 3 fallo de red o de protocolo.

import { readFileSync } from 'node:fs';
import { CuadraApiError } from '../core/client.ts';
import { ToolError, UsageError } from '../core/errors.ts';
import { Args, commandHelp, parseArgs } from './args.ts';
import type { Command } from './commands/types.ts';
import { ALL_COMMANDS, findCommand } from './registry.ts';
import { configFromEnv, openCuadra } from './config.ts';
import { Output } from './format.ts';

/** Version of package.json, read at run time (0.1.0 when it cannot be read). */
function version(): string {
  try {
    const raw = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
    const parsed = JSON.parse(raw) as { version?: string };
    return parsed.version ?? '0.1.0';
  } catch {
    return '0.1.0';
  }
}

const GENERAL_HELP = `cuadra — repartir gastos desde la terminal

Uso:
  cuadra <orden> [argumentos] [opciones]

Órdenes:
${ALL_COMMANDS.map((command) => `  ${command.name.padEnd(17)} ${command.summary}`).join('\n')}

Entorno:
  CUADRA_URL      la API (por defecto http://localhost:8787)
  CUADRA_TOKEN    la clave del servidor: manda en todos los grupos (solo en la cabecera)
  CUADRA_REGISTRY la lista de grupos (por defecto ~/.config/cuadra/grupos.json)

Opciones globales:
  --json          JSON en vez de texto, para jq
  --simular       enseña la petición y no la manda (solo escrituras)
  --si            confirma lo que no se puede deshacer
  --como PERSONA  quién firma el cambio
  --help          ayuda de una orden (cuadra <orden> --help)

Siempre: --help, --version. Códigos de salida: 0 bien, 1 error, 2 uso, 3 red.`;

const EXAMPLES = `Ejemplos:
  cuadra grupos
  cuadra ver piso
  cuadra tickets
  cuadra gasto piso 45,20 Cena --pago Ana --para Ana,Luis
  cuadra pago piso Luis Ana 22,10
  cuadra apuntar-ticket piso AbC123 --pago Ana --para Ana,Luis
  cuadra movimientos piso --desde 2026-01-01 --limite 5
  cuadra saldar piso --apuntar
  cuadra ticket-nuevo piso --qr "https://www2.agenciatributaria.gob.es/wlpl/TIKE-CONT/ValidarQR?nif=B12345678&numserie=A-321&fecha=05-01-2025&importe=44.70"`;

/** Exit code of an error: 1 the operation, 2 the command line, 3 the network. */
export function exitCodeOf(error: unknown): number {
  if (error instanceof UsageError) return 2;
  if (error instanceof ToolError) return 1;
  if (error instanceof CuadraApiError) {
    return error.kind === 'network' || error.kind === 'protocol' ? 3 : 1;
  }
  return 1;
}

/** The message a person reads for an error, without stack traces. */
export function messageOf(error: unknown): string {
  if (error instanceof CuadraApiError) {
    const head =
      error.kind === 'network'
        ? `No se pudo hablar con el servidor de Cuadra`
        : error.kind === 'protocol'
          ? `El servidor de Cuadra contestó algo que no entiendo`
          : `El servidor de Cuadra rechazó la operación (${error.status})`;
    return [head, error.message, ...error.details.map((detail) => `· ${detail}`)].join('\n');
  }
  if (error instanceof Error) return error.message;
  return String(error);
}

export interface RunOptions {
  argv: string[];
  env?: NodeJS.ProcessEnv;
  out?: Output;
}

/**
 * Runs one command line and returns its exit code, without touching process.exit:
 * the entry point assigns it, and the tests can call this directly.
 */
export async function run(options: RunOptions): Promise<number> {
  const argv = options.argv;
  const out = options.out ?? new Output();
  const env = options.env ?? process.env;

  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'ayuda') {
    out.line(GENERAL_HELP);
    out.line('');
    out.line(EXAMPLES);
    return 0;
  }
  if (argv[0] === '--version' || argv[0] === '-v' || argv[0] === 'version') {
    out.line(version());
    return 0;
  }

  const command = findCommand(argv[0]);
  if (command === undefined) {
    out.error(
      [
        `No conozco la orden «${argv[0]}».`,
        `Las que hay: ${ALL_COMMANDS.map((item) => item.name).join(', ')}.`,
        'Mira «cuadra --help».',
      ].join('\n'),
    );
    return 2;
  }

  try {
    const parsed = parseArgs(command.flags, argv.slice(1));
    if (parsed.values.get('help') === true) {
      out.line(commandHelp(command));
      return 0;
    }
    const config = configFromEnv(env);
    const simulate = parsed.values.get('simular') === true;
    const como = parsed.values.get('como');
    await command.run(
      {
        c: openCuadra(config, { dryRun: simulate }),
        out,
        json: parsed.values.get('json') === true,
        simulate,
        yes: parsed.values.get('si') === true,
        as: typeof como === 'string' ? como : undefined,
        config,
      },
      new Args(parsed),
    );
    return 0;
  } catch (error) {
    out.error(`cuadra ${command.name}: ${messageOf(error)}`);
    return exitCodeOf(error);
  }
}

/**
 * A closed pipe is not an error: `cuadra movimientos piso | head -3` must end quietly
 * instead of crashing with EPIPE when the reader goes away.
 */
function ignoreClosedPipe(): void {
  for (const stream of [process.stdout, process.stderr]) {
    stream.on('error', (error: NodeJS.ErrnoException) => {
      process.exit(error.code === 'EPIPE' ? 0 : 1);
    });
  }
}

/** Entry point: `node cli/cuadra.ts …`. */
async function main(): Promise<void> {
  ignoreClosedPipe();
  const argv = process.argv.slice(2);
  const out = new Output();
  try {
    process.exitCode = await run({ argv, out });
  } catch (error) {
    // run() already catches the expected errors; this is the last net.
    out.error(`cuadra: ${messageOf(error)}`);
    process.exitCode = 1;
  }
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  return entry.endsWith('cli/cuadra.ts') || entry.endsWith('cuadra.ts');
}

if (isDirectRun()) {
  await main();
}

export type { Command };
