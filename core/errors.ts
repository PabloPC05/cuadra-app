// Errors a person can fix: their message is shown as-is (MCP tool result, CLI stderr).
// Everything else (bug, network) gets wrapped before reaching the caller.

/**
 * An operation error with a message written for the user, in Spanish.
 * The CLI turns it into exit code 1; the MCP returns it as the tool result.
 */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolError';
  }
}

/**
 * The command line was written wrong: unknown flag, missing argument, ambiguous name.
 * Exit code 2 in the CLI; the MCP shows it like any other ToolError.
 */
export class UsageError extends ToolError {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}
