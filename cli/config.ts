// Environment and files of the CLI.
//
//   CUADRA_URL    where the API is (default http://localhost:8787)
//   CUADRA_TOKEN  the server key (shared/api.ts "SERVER KEY"): owner of every group.
//                 Sent only as `Authorization: Bearer …`, never printed.
//   CUADRA_REGISTRY  the list of known groups and who "yo" is in each
//                 (default ~/.config/cuadra/grupos.json). The MCP list is read too.

import { Cuadra } from '../core/cuadra.ts';
import { defaultCliRegistryFile, defaultRegistryFile, GroupRegistry } from '../core/registry.ts';

export const DEFAULT_URL = 'http://localhost:8787';

export interface CliConfig {
  url: string;
  /** The server key, when CUADRA_TOKEN is set. Never printed. */
  token: string | undefined;
  registryFile: string;
  /** Other registry read for its groups (the MCP one), if any. */
  readAlso: string[];
}

function clean(value: string | undefined): string | undefined {
  const text = (value ?? '').trim();
  return text === '' ? undefined : text;
}

/** Reads the environment. `env` is a parameter so the tests can fake it. */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): CliConfig {
  const url = clean(env.CUADRA_URL) ?? DEFAULT_URL;
  const registryFile = clean(env.CUADRA_REGISTRY) ?? defaultCliRegistryFile();
  const mcpRegistry = defaultRegistryFile();
  return {
    url,
    token: clean(env.CUADRA_TOKEN),
    registryFile,
    readAlso: mcpRegistry === registryFile ? [] : [mcpRegistry],
  };
}

/** The registry file plus the groups the MCP already knew. */
export function openRegistry(config: CliConfig, options: { readOnly?: boolean } = {}): GroupRegistry {
  return new GroupRegistry(config.registryFile, {
    readAlso: config.readAlso,
    label: 'cuadra',
    ...(options.readOnly === true ? { readOnly: true } : {}),
  });
}

/** One Cuadra for this run: client (with the key and --simular) + registry. */
export function openCuadra(
  config: CliConfig,
  options: { dryRun?: boolean; registry?: GroupRegistry } = {},
): Cuadra {
  return new Cuadra({
    baseUrl: config.url,
    registry: options.registry ?? openRegistry(config, { readOnly: options.dryRun === true }),
    ...(config.token === undefined ? {} : { serverKey: config.token }),
    localFiles: true,
    ...(options.dryRun === true ? { dryRun: true } : {}),
  });
}
