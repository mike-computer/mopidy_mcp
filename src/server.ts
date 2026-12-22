// Server factory: builds one configured McpServer. The SDK calls it per stdio
// connection and per HTTP request, so it must stay cheap; long-lived state
// lives in the MopidyClient passed in (design.md D2).
import { McpServer, type ServerExtension } from "@modelcontextprotocol/server";
import type { Config } from "./config.js";
import type { MopidyClient } from "./mopidy/client.js";
import {
  registerResources,
  selectResources,
  type StateResource,
} from "./resources/registry.js";
import { stateResources } from "./resources/state.js";
import { attachStdioSubscriptions } from "./resources/subscriptions.js";
import type { ResourceUpdates } from "./resources/updates.js";
import { libraryTools } from "./tools/library.js";
import { playbackTools } from "./tools/playback.js";
import { mixerTools } from "./tools/mixer.js";
import { playlistsTools } from "./tools/playlists.js";
import { registerTools, type Tool } from "./tools/registry.js";
import { serverTools } from "./tools/server.js";
import { tracklistTools } from "./tools/tracklist.js";
import { VERSION } from "./version.js";

/** Every tool the server knows about; filtered per configuration at registration. */
export const ALL_TOOLS: readonly Tool[] = [
  ...serverTools,
  ...libraryTools,
  ...tracklistTools,
  ...playbackTools,
  ...mixerTools,
  ...playlistsTools,
];

/** Every state resource; filtered per configuration at registration. */
export const ALL_RESOURCES: readonly StateResource[] = stateResources;

export interface ServerDeps {
  client: MopidyClient;
  config: Config;
  /** Present when at least one resource is enabled (src/index.ts). */
  resourceUpdates?: ResourceUpdates | undefined;
  /**
   * The MCP Events extension, present when at least one event type is
   * enabled (src/events/extension.ts). The SDK serves it to 2026-07-28
   * connections only.
   */
  events?: ServerExtension | undefined;
}

/**
 * Builds one server instance. `context` is the SDK's factory context; an
 * in-memory connection without it is a 2025-era one (add-mopidy-events D7).
 */
export function createServer(
  deps: ServerDeps,
  context?: { era: "legacy" | "modern" },
): McpServer {
  const server = new McpServer(
    { name: "mopidy-mcp", version: VERSION },
    deps.events === undefined ? {} : { extensions: [deps.events] },
  );
  registerTools(server, ALL_TOOLS, deps);
  const resources = selectResources(ALL_RESOURCES, deps.config);
  if (resources.length === 0) return server;
  // Updates can reach stdio clients of both eras and 2026-07-28 HTTP clients;
  // 2025-era HTTP is served statelessly and has no channel for them (D7).
  const updates = deps.resourceUpdates;
  const canPush =
    updates !== undefined &&
    (deps.config.transport === "stdio" || context?.era === "modern");
  // Registered before the first resource, so McpServer keeps it (E1, D8).
  server.server.registerCapabilities({
    resources: { listChanged: false, ...(canPush && { subscribe: true }) },
  });
  registerResources(server, resources, deps);
  if (canPush && deps.config.transport === "stdio") {
    attachStdioSubscriptions(
      server,
      updates,
      resources.map((resource) => resource.uri),
      context?.era ?? "legacy",
    );
  }
  return server;
}
