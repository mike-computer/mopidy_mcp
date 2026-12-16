// stdio transport: one MCP connection over this process's stdin/stdout.
import type { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { log } from "../log.js";

export interface RunningTransport {
  close(): Promise<void>;
}

export function startStdio(createServer: () => McpServer): RunningTransport {
  const handle = serveStdio(createServer, {
    onerror: (error) => {
      log.error("stdio transport error", error);
    },
  });
  log.info("Serving MCP over stdio");
  return { close: () => handle.close() };
}
