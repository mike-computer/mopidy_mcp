// Resource definition and registration (add-mopidy-events design.md D3).
// Mirrors src/tools/registry.ts: one toolset rule, one content shape and one
// error mapping for every state resource.
import {
  ProtocolError,
  ProtocolErrorCode,
  type McpServer,
  type ReadResourceResult,
} from "@modelcontextprotocol/server";
import type { z } from "zod";
import type { Config, Toolset } from "../config.js";
import { log } from "../log.js";
import type { MopidyClient } from "../mopidy/client.js";
import { MopidyError } from "../mopidy/errors.js";

/** Dependencies injected into every resource read. */
export interface ResourceDeps {
  client: MopidyClient;
  config: Config;
}

/** The 14 Mopidy 4 core events (design.md E4), by their wire names. */
type MopidyEventName =
  | "mute_changed"
  | "options_changed"
  | "playback_state_changed"
  | "playlist_changed"
  | "playlist_deleted"
  | "playlists_loaded"
  | "seeked"
  | "stream_title_changed"
  | "track_playback_ended"
  | "track_playback_paused"
  | "track_playback_resumed"
  | "track_playback_started"
  | "tracklist_changed"
  | "volume_changed";

/** A type-erased state resource, ready to be registered. */
export interface StateResource {
  readonly name: string;
  readonly uri: string;
  readonly toolset: Toolset;
  /** Mopidy events that change this resource's content (design.md D5). */
  readonly updatedBy: readonly MopidyEventName[];
  register(server: McpServer, deps: ResourceDeps): void;
}

interface ResourceSpec<O extends z.ZodObject> {
  name: string;
  /** Static `mopidy://` URI. Never rename once published. */
  uri: string;
  toolset: Toolset;
  title: string;
  /** Written for an LLM: what it holds, which tool returns the same, how to page further. */
  description: string;
  outputSchema: O;
  updatedBy: readonly MopidyEventName[];
  read: (deps: ResourceDeps) => Promise<z.input<O>>;
}

export function defineResource<O extends z.ZodObject>(
  spec: ResourceSpec<O>,
): StateResource {
  return {
    name: spec.name,
    uri: spec.uri,
    toolset: spec.toolset,
    updatedBy: spec.updatedBy,
    register(server, deps) {
      const read = async (uri: URL): Promise<ReadResourceResult> => {
        try {
          const output = spec.outputSchema.parse(await spec.read(deps));
          return {
            contents: [
              {
                uri: uri.href,
                mimeType: "application/json",
                text: JSON.stringify(output),
              },
            ],
          };
        } catch (error) {
          if (error instanceof MopidyError) {
            throw new ProtocolError(
              ProtocolErrorCode.InternalError,
              error.message,
            );
          }
          // A plain Error would reach the client with its message (design.md E1).
          log.error(
            `Resource ${spec.uri} failed with an unexpected error`,
            error,
          );
          throw new ProtocolError(
            ProtocolErrorCode.InternalError,
            `Reading ${spec.uri} failed with an unexpected error. The details were logged by the mopidy-mcp server; retry, and report the issue if it persists.`,
          );
        }
      };
      server.registerResource(
        spec.name,
        spec.uri,
        {
          title: spec.title,
          description: spec.description,
          mimeType: "application/json",
        },
        read,
      );
    },
  };
}

/** Resources exposed for a configuration: enabled toolsets only (read-only mode keeps all). */
export function selectResources(
  resources: readonly StateResource[],
  config: Config,
): StateResource[] {
  return resources.filter((resource) =>
    config.toolsets.includes(resource.toolset),
  );
}

export function registerResources(
  server: McpServer,
  resources: readonly StateResource[],
  deps: ResourceDeps,
): void {
  for (const resource of resources) {
    resource.register(server, deps);
  }
}
