// Server factory: builds one configured McpServer. The SDK calls it per stdio
// connection and per HTTP request, so it must stay cheap; long-lived state
// lives in the MopidyClient passed in (design.md D2).
import { McpServer } from "@modelcontextprotocol/server";
import type { Config } from "./config.js";
import type { MopidyClient } from "./mopidy/client.js";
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

export interface ServerDeps {
  client: MopidyClient;
  config: Config;
}

export function createServer(deps: ServerDeps): McpServer {
  const server = new McpServer({ name: "mopidy-mcp", version: VERSION });
  registerTools(server, ALL_TOOLS, deps);
  return server;
}
