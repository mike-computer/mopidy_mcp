// Server factory: builds one configured McpServer. The SDK calls it per stdio
// connection and per HTTP request, so it must stay cheap; long-lived state
// lives in the MopidyClient passed in (design.md D2).
import { McpServer } from "@modelcontextprotocol/server";
import type { Config } from "./config.js";
import type { MopidyClient } from "./mopidy/client.js";
import {
  registerResources,
  selectResources,
  type StateResource,
} from "./resources/registry.js";
import { stateResources } from "./resources/state.js";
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
}

export function createServer(deps: ServerDeps): McpServer {
  const server = new McpServer({ name: "mopidy-mcp", version: VERSION });
  registerTools(server, ALL_TOOLS, deps);
  const resources = selectResources(ALL_RESOURCES, deps.config);
  if (resources.length > 0) {
    // Registered before the first resource, so McpServer keeps it (design.md E1, D8).
    server.server.registerCapabilities({ resources: { listChanged: false } });
    registerResources(server, resources, deps);
  }
  return server;
}
