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
  /**
   * A Console for libraries (e.g. mopidy.js) that log via console. Every
   * message goes to stderr as one compact line: mopidy.js passes whole
   * WebSocket error events, which would otherwise dump the socket object on
   * every reconnect attempt.
   */
  console: libraryConsole(),
};

/** The most specific text an error carries: its message, its first nested error, or its code. */
function errorText(error: Error): string {
  if (error.message !== "") return error.message;
  if (error instanceof AggregateError && error.errors[0] instanceof Error) {
    return errorText(error.errors[0]);
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : error.name;
}

/**
 * Renders a library log argument compactly: errors by their text, and
 * error events (`{ message, error }`) by their message or underlying error.
 */
function compact(arg: unknown): string {
  if (typeof arg === "string") return arg;
  if (arg instanceof Error) return errorText(arg);
  if (typeof arg === "object" && arg !== null) {
    if (
      "message" in arg &&
      typeof arg.message === "string" &&
      arg.message !== ""
    ) {
      return arg.message;
    }
    if ("error" in arg && arg.error instanceof Error)
      return errorText(arg.error);
  }
  return inspect(arg, { depth: 1, breakLength: Infinity });
}

function libraryConsole(): Console {
  const base = new Console({ stdout: process.stderr, stderr: process.stderr });
  const at =
    (level: Level) =>
    (...args: unknown[]): void => {
      write(level, `mopidy.js: ${args.map(compact).join(" ")}`);
    };
  return Object.assign(Object.create(base) as Console, {
    log: at("info"),
    info: at("info"),
    debug: at("info"),
    warn: at("warn"),
    error: at("error"),
  });
}
