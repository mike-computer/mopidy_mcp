// Event type definition and selection (add-mcp-events design.md D6). Mirrors
// src/tools/registry.ts and src/resources/registry.ts: one toolset rule and one
// way to turn a Mopidy event into an emit for every event type.
import type { EventsExtension } from "@modelcontextprotocol/server/ext/events";
import type { z } from "zod";
import type { Config, Toolset } from "../config.js";
import type { MopidyEventName } from "../mopidy/client.js";

/** The data of one Mopidy event, never parsed by the client layer. */
type MopidyEventData = Readonly<Record<string, unknown>>;

/** A type-erased event type, ready to be registered. */
export interface EventType {
  /** Published event name, for example `playback.track_started`. Never rename once published. */
  readonly name: string;
  readonly toolset: Toolset;
  /** Mopidy wire name of the event this type derives from. */
  readonly source: MopidyEventName;
  /**
   * Registers the type on the extension. The returned function takes one Mopidy event's data and returns the
   * emit to run (a thunk, so the bridge decides when it runs), or `undefined` to skip the event. It throws a
   * ZodError when the payload is malformed.
   */
  register(
    extension: EventsExtension,
  ): (data: MopidyEventData) => (() => Promise<void>) | undefined;
}

interface EventTypeSpec<I extends z.ZodObject, P extends z.ZodObject> {
  name: string;
  toolset: Toolset;
  source: MopidyEventName;
  /** Written for an LLM: when it fires, what `data` holds, which arguments it takes. */
  description: string;
  inputSchema: I;
  payloadSchema: P;
  /** The payload for one Mopidy event, `undefined` to skip it; throws ZodError on a malformed payload. */
  toPayload(data: MopidyEventData): z.input<P> | undefined;
  /** Whether an occurrence goes to a subscription with these arguments; absent means every subscription. */
  match?: (payload: z.output<P>, args: z.output<I>) => boolean;
}

export function defineEventType<I extends z.ZodObject, P extends z.ZodObject>(
  spec: EventTypeSpec<I, P>,
): EventType {
  return {
    name: spec.name,
    toolset: spec.toolset,
    source: spec.source,
    register(extension) {
      const { match } = spec;
      const handle = extension.registerEvent<I, P>(spec.name, {
        emitOnly: true,
        description: spec.description,
        inputSchema: spec.inputSchema,
        payloadSchema: spec.payloadSchema,
        ...(match !== undefined && {
          // The SDK types data and args as the Standard Schema outputs of P and
          // I, which are z.output<P> and z.output<I> for zod schemas; TS cannot
          // prove that for generic parameters.
          match: (_ctx, event, args) =>
            match(event.data as z.output<P>, args as z.output<I>),
        }),
      });
      return (data) => {
        const payload = spec.toPayload(data);
        if (payload === undefined) return undefined;
        return () => handle.emit({ data: payload });
      };
    },
  };
}

/** The event types of the enabled toolsets. Subscribing never changes Mopidy, so read-only mode keeps them all. */
export function selectEventTypes(
  all: readonly EventType[],
  config: Config,
): EventType[] {
  return all.filter((type) => config.toolsets.includes(type.toolset));
}
