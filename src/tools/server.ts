// The `server` toolset: diagnostics about mopidy-mcp itself and its Mopidy connection.
import { z } from "zod";
import { TOOLSETS } from "../config.js";
import {
  MopidyConnectionLostError,
  MopidyOfflineError,
} from "../mopidy/errors.js";
import { defineTool, type Tool } from "./registry.js";

const getStatus = defineTool({
  name: "server_get_status",
  toolset: "server",
  title: "Get server status",
  description:
    "Report whether mopidy-mcp is connected to Mopidy, the Mopidy version, and the URI schemes of the enabled Mopidy backends (e.g. file, youtube, spotify). Use it first to learn which music sources are available, or to diagnose failing calls. Never waits for a connection: when Mopidy is offline it returns connected=false immediately.",
  inputSchema: z.object({}),
  outputSchema: z.object({
    connected: z
      .boolean()
      .describe(
        "Whether the server currently has a live connection to Mopidy.",
      ),
    mopidyUrl: z
      .string()
      .describe("The Mopidy WebSocket URL this server connects to."),
    mopidyVersion: z
      .string()
      .nullable()
      .describe("Mopidy version, or null when not connected."),
    uriSchemes: z
      .array(z.string())
      .nullable()
      .describe(
        "URI schemes of the enabled backends as reported by Mopidy, or null when not connected.",
      ),
    readOnly: z
      .boolean()
      .describe("Whether tools that change Mopidy state are hidden."),
    toolsets: z
      .array(z.enum(TOOLSETS))
      .describe("Toolsets enabled on this server."),
  }),
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
  },
  handler: async (_args, { client, config }) => {
    const base = {
      mopidyUrl: client.url,
      readOnly: config.readOnly,
      toolsets: config.toolsets,
    };
    const offline = {
      ...base,
      connected: false,
      mopidyVersion: null,
      uriSchemes: null,
    };
    if (!client.isOnline()) return offline;
    try {
      const [mopidyVersion, uriSchemes] = await Promise.all([
        client.call((mopidy) => mopidy.getVersion()),
        client.call((mopidy) => mopidy.getUriSchemes()),
      ]);
      return { ...base, connected: true, mopidyVersion, uriSchemes };
    } catch (error) {
      if (
        error instanceof MopidyOfflineError ||
        error instanceof MopidyConnectionLostError
      )
        return offline;
      throw error;
    }
  },
});

export const serverTools: readonly Tool[] = [getStatus];
