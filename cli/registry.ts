// Every command of the CLI, in the order the general help lists them.

import type { Command } from './commands/types.ts';
import { GROUP_COMMANDS } from './commands/grupos.ts';
import { MOVEMENT_COMMANDS } from './commands/movimientos.ts';
import { CHAT_COMMANDS } from './commands/chat.ts';
import { TICKET_COMMANDS } from './commands/tickets.ts';
import { OTHER_COMMANDS } from './commands/varios.ts';
import { IMPORT_COMMANDS } from './commands/imports.ts';

export const ALL_COMMANDS: readonly Command[] = [
  ...GROUP_COMMANDS.slice(0, 2),
  ...MOVEMENT_COMMANDS,
  ...TICKET_COMMANDS,
  ...CHAT_COMMANDS,
  ...IMPORT_COMMANDS,
  ...GROUP_COMMANDS.slice(2),
  ...OTHER_COMMANDS,
];

/** The command called `name`, or undefined. */
export function findCommand(name: string): Command | undefined {
  return ALL_COMMANDS.find((command) => command.name === name);
}

/** Command names, for error messages. */
export function commandNames(): string[] {
  return ALL_COMMANDS.map((command) => command.name);
}
