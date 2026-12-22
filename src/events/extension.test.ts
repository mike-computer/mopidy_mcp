import { ProtocolError } from "@modelcontextprotocol/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
import {
  connectClient,
  connectModernClient,
} from "../../test/helpers/connect.js";
import {
  collectEventNotifications,
  openEventStream,
  pollEvents,
} from "../../test/helpers/events.js";
import { eventPayload, playlist, tlTrack } from "../../test/helpers/models.js";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import type { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import { z } from "zod";
import { loadConfig } from "../config.js";
import type { MopidyClient } from "../mopidy/client.js";
import { createServer, type ServerDeps } from "../server.js";
import { createMopidyEvents, type MopidyEvents } from "./extension.js";

const EVENTS = "io.modelcontextprotocol/events";
const TRACK_STARTED = "playback.track_started";
const STATE_CHANGED = "playback.state_changed";

// The event type descriptions, word for word from design.md D2.
const TRACK_STARTED_DESCRIPTION =
  "A track started playing in Mopidy: after play, when playback moves on to the next track by itself or through next/previous, or when a track is chosen in the tracklist. It also fires when next or previous moves to another track while paused, although playback stays paused; check playback_get_status. data.track is the started track; its tlid identifies the entry in the tracklist (tracklist_list, playback_play). Takes no arguments. Track names, artists and albums come from the music source and are untrusted text. Events that happen while mopidy-mcp is disconnected from Mopidy are not delivered; call playback_get_status to read the current state.";
const STATE_CHANGED_DESCRIPTION =
  'Mopidy\'s playback state changed between playing, paused and stopped. data has oldState and newState. newState is stopped both after a stop and when playback reaches the end of the tracklist. Moving to another track while playing is not a state change; subscribe to playback.track_started for that. A track change while paused is reported as paused→playing immediately followed by playing→paused. Pass newState to receive only changes to that state, for example { "newState": "stopped" } to react when the music stops. Events that happen while mopidy-mcp is disconnected from Mopidy are not delivered; call playback_get_status to read the current state.';

const listResult = z.looseObject({
  events: z.array(
    z.looseObject({
      name: z.string(),
      description: z.string(),
      delivery: z.array(z.string()),
      inputSchema: z.looseObject({ type: z.string() }),
      payloadSchema: z.looseObject({
        type: z.string(),
        properties: z.record(z.string(), z.unknown()),
      }),
    }),
  ),
  nextCursor: z.string().optional(),
});

async function connect(args: string[] = []) {
  const serverDeps = deps(args);
  return connectModernClient((context) => createServer(serverDeps, context));
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** The JSON-RPC error a request rejected with. */
async function rejection(request: Promise<unknown>): Promise<ProtocolError> {
  const error: unknown = await request.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  if (!(error instanceof ProtocolError)) {
    throw new Error(`expected a ProtocolError, got ${String(error)}`);
  }
  return error;
}

let client: MopidyClient;
let fake: FakeMopidy;
let mopidyEvents: MopidyEvents | undefined;
let stderr: MockInstance<typeof process.stderr.write>;

function deps(args: string[] = []): ServerDeps {
  const config = loadConfig(args, {});
  mopidyEvents = createMopidyEvents(client, config);
  return { client, config, events: mopidyEvents?.extension };
}

beforeEach(() => {
  stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  ({ client, fake } = createFakeClient());
});

afterEach(async () => {
  mopidyEvents?.close();
  mopidyEvents = undefined;
  await client.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("events capability", () => {
  it("Events capability advertised over stdio", async () => {
    const serverDeps = deps();
    const connection = await connectModernClient((context) =>
      createServer(serverDeps, context),
    );
    expect(
      connection.client.getServerCapabilities()?.extensions?.[EVENTS],
    ).toEqual({});
    await connection.close();
    expect(fake.sent).toEqual([]);
  });

  it("Legacy stdio client is not offered events", async () => {
    const legacy = await connectClient(createServer(deps()));
    expect(
      legacy.getServerCapabilities()?.extensions?.[EVENTS],
    ).toBeUndefined();
    const error: unknown = await legacy
      .request({ method: "events/list", params: {} }, z.looseObject({}))
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ProtocolError);
    expect((error as ProtocolError).code).toBe(-32601);
    const { tools } = await legacy.listTools();
    expect(tools.length).toBeGreaterThan(0);
    await legacy.close();
    expect(fake.sent).toEqual([]);
  });

  it("Subscribing while Mopidy is offline succeeds", async () => {
    const serverDeps = deps();
    const connection = await connectModernClient((context) =>
      createServer(serverDeps, context),
    );
    // Mopidy never comes online. A request waiting for the connection would
    // hang here, as fake time never reaches the 5 s connection wait.
    vi.useFakeTimers();
    const { events } = await connection.client.request(
      { method: "events/list", params: {} },
      z.looseObject({ events: z.array(z.looseObject({ name: z.string() })) }),
    );
    expect(events.map((event) => event.name)).toContain(
      "playback.track_started",
    );
    const poll = await pollEvents(connection.client, {
      name: "playback.track_started",
      cursor: null,
    });
    expect(poll.cursor).toEqual(expect.any(String));
    vi.useRealTimers();
    await connection.close();
    expect(fake.sent).toEqual([]);
  });

  it("No events capability without the playback toolset", async () => {
    const connection = await connect(["--toolsets", "mixer"]);
    expect(
      connection.client.getServerCapabilities()?.extensions?.[EVENTS],
    ).toBeUndefined();
    const error = await rejection(
      connection.client.request(
        { method: "events/list", params: {} },
        z.looseObject({}),
      ),
    );
    expect(error.code).toBe(-32601);
    await connection.close();
    expect(fake.sent).toEqual([]);
  });
});

describe("event types", () => {
  it("Event types listed with default configuration", async () => {
    const connection = await connect();
    const result = await connection.client.request(
      { method: "events/list", params: {} },
      listResult,
    );
    expect(result.nextCursor).toBeUndefined();
    expect(result.events.map((event) => event.name)).toEqual([
      TRACK_STARTED,
      STATE_CHANGED,
    ]);
    for (const event of result.events) {
      expect(event.delivery).toEqual(["poll", "push"]);
      expect(event.inputSchema.type).toBe("object");
      expect(event.payloadSchema.type).toBe("object");
    }
    const [trackStarted, stateChanged] = result.events;
    expect(trackStarted?.description).toBe(TRACK_STARTED_DESCRIPTION);
    expect(stateChanged?.description).toBe(STATE_CHANGED_DESCRIPTION);
    expect(Object.keys(trackStarted?.payloadSchema.properties ?? {})).toEqual([
      "track",
    ]);
    expect(Object.keys(stateChanged?.payloadSchema.properties ?? {})).toEqual([
      "oldState",
      "newState",
    ]);
    await connection.close();
    expect(fake.sent).toEqual([]);
  });

  it("Events available in read-only mode", async () => {
    const connection = await connect(["--read-only"]);
    const result = await connection.client.request(
      { method: "events/list", params: {} },
      listResult,
    );
    expect(result.events.map((event) => event.name)).toEqual([
      TRACK_STARTED,
      STATE_CHANGED,
    ]);
    await connection.close();
    expect(fake.sent).toEqual([]);
  });
});

describe("subscription errors", () => {
  it("Unknown event name", async () => {
    const connection = await connect();
    const error = await rejection(
      pollEvents(connection.client, {
        name: "playback.volume_changed",
        cursor: null,
      }),
    );
    expect(error.code).toBe(-32023);
    await connection.close();
    expect(fake.sent).toEqual([]);
  });

  it("Webhook delivery is not offered", async () => {
    const connection = await connect();
    const secret = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
    const error = await rejection(
      connection.client.request(
        {
          method: "events/subscribe",
          params: {
            name: TRACK_STARTED,
            delivery: {
              mode: "webhook",
              url: "https://example.com/hook",
              secret,
            },
          },
        },
        z.looseObject({}),
      ),
    );
    expect(error.code).toBe(-32026);
    expect((error.data as { feature?: unknown } | undefined)?.feature).toBe(
      "deliveryMode",
    );
    await connection.close();
    expect(fake.sent).toEqual([]);
  });
});

describe("Mopidy events", () => {
  const tl = eventPayload({
    tl_track: tlTrack(1, { uri: "file:///music/tone-440.wav" }),
  });

  it("Mopidy events without an event type are not delivered", async () => {
    const connection = await connect();
    const cursors = await Promise.all(
      [TRACK_STARTED, STATE_CHANGED].map(async (name) => {
        const first = await pollEvents(connection.client, {
          name,
          cursor: null,
        });
        return { name, cursor: first.cursor };
      }),
    );
    stderr.mockClear();
    fake.emitEvent("track_playback_paused", { ...tl, time_position: 10 });
    fake.emitEvent("track_playback_resumed", { ...tl, time_position: 10 });
    fake.emitEvent("track_playback_ended", { ...tl, time_position: 10 });
    fake.emitEvent("seeked", { time_position: 1000 });
    fake.emitEvent("volume_changed", { volume: 40 });
    fake.emitEvent("tracklist_changed");
    fake.emitEvent("audio_format_changed", { format: "S16LE" });
    await settle();
    for (const { name, cursor } of cursors) {
      const result = await pollEvents(connection.client, { name, cursor });
      expect(result.events).toEqual([]);
    }
    expect(stderr).not.toHaveBeenCalled();
    await connection.close();
    expect(fake.sent).toEqual([]);
  });

  it("Event delivery sends no Mopidy requests", async () => {
    const connection = await connect();
    const [trackCursor, stateCursor] = await Promise.all(
      [TRACK_STARTED, STATE_CHANGED].map(async (name) => {
        const first = await pollEvents(connection.client, {
          name,
          cursor: null,
        });
        return first.cursor;
      }),
    );
    // The 14 Mopidy core events (add-mopidy-events design.md E4).
    fake.emitEvent("mute_changed", { mute: true });
    fake.emitEvent("options_changed");
    fake.emitEvent("playback_state_changed", {
      old_state: "stopped",
      new_state: "playing",
    });
    fake.emitEvent(
      "playlist_changed",
      eventPayload({ playlist: playlist("m3u:a.m3u8", []) }),
    );
    fake.emitEvent("playlist_deleted", { uri: "m3u:a.m3u8" });
    fake.emitEvent("playlists_loaded");
    fake.emitEvent("seeked", { time_position: 1000 });
    fake.emitEvent("stream_title_changed", { title: "Radio song" });
    fake.emitEvent("track_playback_ended", { ...tl, time_position: 10 });
    fake.emitEvent("track_playback_paused", { ...tl, time_position: 10 });
    fake.emitEvent("track_playback_resumed", { ...tl, time_position: 10 });
    fake.emitEvent("track_playback_started", tl);
    fake.emitEvent("tracklist_changed");
    fake.emitEvent("volume_changed", { volume: 40 });
    await settle();
    const tracks = await pollEvents(connection.client, {
      name: TRACK_STARTED,
      cursor: trackCursor,
    });
    const states = await pollEvents(connection.client, {
      name: STATE_CHANGED,
      cursor: stateCursor,
    });
    expect(tracks.events).toHaveLength(1);
    expect(states.events).toHaveLength(1);
    await connection.close();
    expect(fake.sent).toEqual([]);
  });
});

describe("shutdown", () => {
  it("No events after shutdown", async () => {
    const connection = await connect();
    const received = collectEventNotifications(connection.client);
    const stream = openEventStream(connection.client, {
      name: TRACK_STARTED,
      cursor: null,
    });
    const events = () =>
      received.filter(
        (notification) => notification.method === "notifications/events/event",
      );
    const tlidOf = (index: number) =>
      (events()[index]?.params.data as { track: { tlid: number } }).track.tlid;
    await vi.waitFor(() => {
      expect(received.map((n) => n.method)).toContain(
        "notifications/events/active",
      );
    });
    // Control: the stream delivers a track start emitted before shutdown.
    fake.emitEvent(
      "track_playback_started",
      eventPayload({ tl_track: tlTrack(1, { uri: "file:///music/1.wav" }) }),
    );
    await vi.waitFor(() => {
      expect(events()).toHaveLength(1);
    });
    expect(tlidOf(0)).toBe(1);

    mopidyEvents?.close();
    // Emitted while the transport is still open.
    fake.emitEvent(
      "track_playback_started",
      eventPayload({ tl_track: tlTrack(2, { uri: "file:///music/2.wav" }) }),
    );
    // At least as long as the control needed: a round trip on the same
    // connection, then 50 ms.
    await connection.client.request(
      { method: "events/list", params: {} },
      z.looseObject({}),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(events()).toHaveLength(1);

    stream.cancel();
    await stream.done;
    await connection.close();
    expect(fake.sent).toEqual([]);
  });
});
