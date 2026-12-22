// The MCP Events extension, fed by Mopidy events (add-mcp-events design.md D6).
// One process-wide EventsExtension serves every server the factory builds; the
// SDK keeps it away from 2025-era connections.
import { EventsExtension } from "@modelcontextprotocol/server/ext/events";
import type { Config } from "../config.js";
import { log } from "../log.js";
import type { MopidyClient } from "../mopidy/client.js";
import { playbackEventTypes } from "./playback.js";
import { selectEventTypes, type EventType } from "./registry.js";

/** Every event type; filtered per configuration. */
const ALL_EVENT_TYPES: readonly EventType[] = playbackEventTypes;

/** Bounds of the extension (design.md D9). */
const EVENT_LIMITS = {
  bufferMaxAgeMs: 600_000,
  bufferMaxEvents: 1000,
  nextPollMs: 5000,
  heartbeatMs: 30_000,
  maxSubscriptions: 1024,
} as const;

export interface MopidyEvents {
  /** Pass it in every server's `extensions`. */
  readonly extension: EventsExtension;
  /** Stops turning Mopidy events into occurrences. Idempotent. */
  close(): void;
}

/** The extension for the enabled event types, or `undefined` when none is enabled. */
export function createMopidyEvents(
  client: MopidyClient,
  config: Config,
): MopidyEvents | undefined {
  const types = selectEventTypes(ALL_EVENT_TYPES, config);
  if (types.length === 0) return undefined;
  const extension = new EventsExtension({
    emitBuffer: {
      maxAgeMs: EVENT_LIMITS.bufferMaxAgeMs,
      maxEvents: EVENT_LIMITS.bufferMaxEvents,
    },
    defaultNextPollMs: EVENT_LIMITS.nextPollMs,
    heartbeatMs: EVENT_LIMITS.heartbeatMs,
    maxSubscriptions: EVENT_LIMITS.maxSubscriptions,
    onerror: (error) => {
      log.error("MCP events error", error);
    },
  });
  const bridges = types.map((type) => ({
    source: type.source,
    toEmit: type.register(extension),
  }));
  const unsubscribe = client.onEvent((event) => {
    for (const { source, toEmit } of bridges) {
      if (source !== event.name) continue;
      const run = toEmit(event.data);
      if (run !== undefined) void run();
    }
  });
  return {
    extension,
    close() {
      unsubscribe();
    },
  };
}
