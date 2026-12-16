// Logging for mopidy-mcp. Everything goes to stderr: in stdio mode stdout is
// reserved for MCP JSON-RPC messages.
import { Console } from "node:console";
import { inspect } from "node:util";

type Level = "info" | "warn" | "error";

function write(level: Level, message: string, detail?: unknown): void {
  let line = `[mopidy-mcp] ${level} ${message}\n`;
  if (detail !== undefined) {
    line += `${detail instanceof Error ? (detail.stack ?? String(detail)) : inspect(detail)}\n`;
  }
  process.stderr.write(line);
}

export const log = {
  info: (message: string, detail?: unknown): void => {
    write("info", message, detail);
  },
  warn: (message: string, detail?: unknown): void => {
    write("warn", message, detail);
  },
  error: (message: string, detail?: unknown): void => {
    write("error", message, detail);
  },
  /** A Console whose every method writes to stderr, for libraries (e.g. mopidy.js) that log via console. */
  console: new Console({ stdout: process.stderr, stderr: process.stderr }),
};
