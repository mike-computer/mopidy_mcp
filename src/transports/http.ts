// Streamable HTTP transport for LAN use (design.md D3). Requests to /mcp pass,
// in order: Host guard -> Origin guard -> optional bearer token -> MCP handler.
import { createHash, timingSafeEqual } from "node:crypto";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import {
  hostHeaderValidation,
  type NodeIncomingMessageLike,
  localhostHostValidation,
  originValidation,
  toNodeHandler,
} from "@modelcontextprotocol/node";
import {
  createMcpHandler,
  localhostAllowedHostnames,
  type McpRequestContext,
  type McpServer,
} from "@modelcontextprotocol/server";
import type { Config } from "../config.js";
import { log } from "../log.js";
import type { RunningTransport } from "./types.js";

export interface RunningHttp extends RunningTransport {
  /** The port actually bound (differs from the configured one when it was 0). */
  port: number;
  /** The underlying Node HTTP server. */
  server: Server;
}

type Guard = (req: IncomingMessage, res: ServerResponse) => boolean;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function isLoopback(host: string): boolean {
  return LOOPBACK_HOSTS.has(host) || host.startsWith("127.");
}

function hostGuard(config: Config): Guard | undefined {
  if (config.allowedHosts.length > 0) {
    return hostHeaderValidation([
      ...config.allowedHosts,
      ...localhostAllowedHostnames(),
    ]);
  }
  if (isLoopback(config.host)) {
    return localhostHostValidation();
  }
  log.warn(
    `HTTP is bound to ${config.host} without --allowed-hosts, so the Host header is not validated (DNS-rebinding protection is off). Set --allowed-hosts / MOPIDY_MCP_ALLOWED_HOSTS to the names clients use.`,
  );
  return undefined;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function bearerGuard(token: string | undefined): Guard {
  if (token === undefined) {
    log.warn(
      "HTTP transport is running without authentication; set MOPIDY_MCP_TOKEN to require a bearer token.",
    );
    return () => true;
  }
  const expected = digest(token);
  return (req, res) => {
    // RFC 7235: the auth scheme is case-insensitive.
    const match = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? "");
    if (
      match?.[1] !== undefined &&
      timingSafeEqual(digest(match[1]), expected)
    ) {
      return true;
    }
    res.writeHead(401, {
      "Content-Type": "application/json",
      "WWW-Authenticate": "Bearer",
    });
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        error: {
          code: -32001,
          message:
            "Unauthorized: send Authorization: Bearer <MOPIDY_MCP_TOKEN>.",
        },
        id: null,
      }),
    );
    return false;
  };
}

/**
 * The source of resource updates (structurally ResourceUpdates), so this
 * transport does not depend on src/resources (add-mopidy-events design.md D7).
 */
interface ResourceUpdateSource {
  subscribe(listener: (uri: string) => void): () => void;
}

/**
 * `createServer` gets the SDK's factory context: only 2026-07-28 instances can
 * declare resource subscriptions, which the SDK serves through
 * subscriptions/listen streams fed by `updates` (D7).
 */
export async function startHttp(
  createServer: (context: McpRequestContext) => McpServer,
  config: Config,
  updates?: ResourceUpdateSource,
): Promise<RunningHttp> {
  const guards: Guard[] = [
    hostGuard(config),
    originValidation([...config.allowedHosts, ...localhostAllowedHostnames()]),
    bearerGuard(config.token),
  ].filter((guard): guard is Guard => guard !== undefined);

  const mcpHandler = createMcpHandler(createServer, {
    onerror: (error) => {
      log.error("HTTP transport error", error);
    },
  });
  const handle = toNodeHandler(mcpHandler);

  const server = createHttpServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    if (path !== "/mcp") {
      res
        .writeHead(404, { "Content-Type": "text/plain" })
        .end("Not found. The MCP endpoint is /mcp.\n");
      return;
    }
    for (const guard of guards) {
      if (!guard(req, res)) return;
    }
    // The SDK's NodeIncomingMessageLike types `method`/`url` as optional without
    // `| undefined`, which clashes with exactOptionalPropertyTypes; a real
    // IncomingMessage is exactly what toNodeHandler expects at runtime.
    handle(req as NodeIncomingMessageLike, res).catch((error: unknown) => {
      log.error("Unhandled error while serving an HTTP request", error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  // Errors after listen (e.g. accept() failing with EMFILE) must not crash the
  // process through an unhandled 'error' event.
  server.on("error", (error) => {
    log.error("HTTP server error", error);
  });
  const { port } = server.address() as AddressInfo;
  // Subscribed only once listening, so a failed bind leaves no listener behind.
  const stopUpdates = updates?.subscribe((uri) => {
    mcpHandler.notify.resourceUpdated(uri);
  });
  log.info(
    `Serving MCP over HTTP at http://${config.host.includes(":") ? `[${config.host}]` : config.host}:${port}/mcp`,
  );

  return {
    port,
    server,
    close: async () => {
      stopUpdates?.();
      await mcpHandler.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}
