// stdio transport: one MCP connection over this process's stdin/stdout.
import type {
  McpRequestContext,
  McpServer,
} from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { log } from "../log.js";
import type { RunningTransport } from "./types.js";

/**
 * `createServer` gets the SDK's factory context, so an instance knows which
 * protocol era it serves (add-mopidy-events design.md D7).
 */
export function startStdio(
  createServer: (context: McpRequestContext) => McpServer,
): RunningTransport {
  const handle = serveStdio(createServer, {
    onerror: (error) => {
      log.error("stdio transport error", error);
    },
  });
  log.info("Serving MCP over stdio");
  return { close: () => handle.close() };
}
