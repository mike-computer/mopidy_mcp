// Runs `src/index.ts` as a child process, the way an MCP host launches it,
// and speaks raw newline-delimited JSON-RPC over its stdio.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** A Mopidy URL nothing listens on, so the server stays offline. */
const UNREACHABLE_MOPIDY = "ws://127.0.0.1:1/mopidy/ws";

export interface SpawnedServer {
  child: ChildProcessWithoutNullStreams;
  stdoutLines: string[];
  stderr: () => string;
  send: (message: object) => void;
  request: (
    id: number,
    method: string,
    params?: object,
  ) => Promise<Record<string, unknown>>;
  initialize: () => Promise<void>;
  exited: Promise<number | null>;
}

export function spawnServer(
  args: string[] = [],
  env: Record<string, string> = {},
): SpawnedServer {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "src/index.ts", ...args],
    {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH ?? "",
        MOPIDY_URL: UNREACHABLE_MOPIDY,
        ...env,
      },
    },
  );
  const stdoutLines: string[] = [];
  let stderr = "";
  let buffer = "";
  const waiters = new Map<number, (message: Record<string, unknown>) => void>();

  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    buffer += chunk;
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      stdoutLines.push(line);
      try {
        const message = JSON.parse(line) as Record<string, unknown>;
        if (typeof message.id === "number") waiters.get(message.id)?.(message);
      } catch {
        // Non-JSON lines are recorded in stdoutLines and asserted on by tests.
      }
      newline = buffer.indexOf("\n");
    }
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });

  const exited = new Promise<number | null>((resolve) => {
    child.on("exit", (code) => {
      resolve(code);
    });
  });

  const send = (message: object): void => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };

  const request = (id: number, method: string, params: object = {}) =>
    new Promise<Record<string, unknown>>((resolve) => {
      waiters.set(id, resolve);
      send({ id, method, params });
    });

  const initialize = async (): Promise<void> => {
    await request(0, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "spawn-test", version: "0.0.0" },
    });
    send({ method: "notifications/initialized" });
  };

  return {
    child,
    stdoutLines,
    stderr: () => stderr,
    send,
    request,
    initialize,
    exited,
  };
}
