import { type Client, ProtocolError } from "@modelcontextprotocol/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
import { connectModernClient } from "../../test/helpers/connect.js";
import { pollEvents } from "../../test/helpers/events.js";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import type { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import {
  album,
  artist,
  eventPayload,
  tlTrack,
} from "../../test/helpers/models.js";
import { loadConfig } from "../config.js";
import type { MopidyClient } from "../mopidy/client.js";
import { createServer } from "../server.js";
import { createMopidyEvents, type MopidyEvents } from "./extension.js";

const TRACK_STARTED = "playback.track_started";
const STATE_CHANGED = "playback.state_changed";

function emitStateChange(oldState: string, newState: string): void {
  fake.emitEvent("playback_state_changed", {
    old_state: oldState,
    new_state: newState,
  });
}

/** Polls `name` with `cursor` and returns the occurrences' data. */
async function pollData(
  name: string,
  cursor: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, unknown>[]> {
  const result = await pollEvents(connection.client, {
    name,
    arguments: args,
    cursor,
  });
  return result.events.map((event) => event.data);
}

/** The JSON-RPC error code a request rejected with. */
async function errorCode(request: Promise<unknown>): Promise<unknown> {
  const error: unknown = await request.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  return error instanceof ProtocolError ? error.code : error;
}

let mopidy: MopidyClient;
let fake: FakeMopidy;
let mopidyEvents: MopidyEvents | undefined;
let connection: { client: Client; close(): Promise<void> };
let stderr: MockInstance<typeof process.stderr.write>;

/** Lets queued emits reach the event buffer: they settle in microtasks. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Polls `name` from now and returns the cursor to read later events with. */
async function startPoll(
  name: string,
  args: Record<string, unknown> = {},
): Promise<string> {
  const first = await pollEvents(connection.client, {
    name,
    arguments: args,
    cursor: null,
  });
  if (first.cursor === null) throw new Error("expected a cursor");
  return first.cursor;
}

beforeEach(async () => {
  stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  ({ client: mopidy, fake } = createFakeClient());
  const config = loadConfig([], {});
  mopidyEvents = createMopidyEvents(mopidy, config);
  const deps = { client: mopidy, config, events: mopidyEvents?.extension };
  connection = await connectModernClient((context) =>
    createServer(deps, context),
  );
});

afterEach(async () => {
  await connection.close();
  mopidyEvents?.close();
  await mopidy.close();
  vi.restoreAllMocks();
});

describe("playback.track_started", () => {
  it("Track start delivered with a compact track", async () => {
    const cursor = await startPoll(TRACK_STARTED);
    fake.emitEvent(
      "track_playback_started",
      eventPayload({
        tl_track: tlTrack(2049, {
          uri: "file:///music/tone-440.wav",
          name: "tone-440.wav",
          length: 30185,
          bitrate: 2822400,
        }),
      }),
    );
    await settle();
    const result = await pollEvents(connection.client, {
      name: TRACK_STARTED,
      cursor,
    });
    expect(result.events).toHaveLength(1);
    const [event] = result.events;
    expect(event?.name).toBe(TRACK_STARTED);
    expect(event?.eventId).not.toBe("");
    expect(new Date(event?.timestamp ?? "").toISOString()).toBe(
      event?.timestamp,
    );
    expect(event?.data).toStrictEqual({
      track: {
        tlid: 2049,
        uri: "file:///music/tone-440.wav",
        name: "tone-440.wav",
        durationMs: 30185,
      },
    });
    expect(stderr).not.toHaveBeenCalled();
    expect(fake.sent).toEqual([]);
  });

  it("Track start with artists and album", async () => {
    const cursor = await startPoll(TRACK_STARTED);
    fake.emitEvent(
      "track_playback_started",
      eventPayload({
        tl_track: tlTrack(7, {
          uri: "file:///music/song.mp3",
          name: "Song",
          artists: [artist({ name: "Artist A" }), artist({ name: null })],
          album: album({ name: "Album B" }),
        }),
      }),
    );
    await settle();
    const result = await pollEvents(connection.client, {
      name: TRACK_STARTED,
      cursor,
    });
    expect(result.events.map((event) => event.data)).toStrictEqual([
      {
        track: {
          tlid: 7,
          uri: "file:///music/song.mp3",
          name: "Song",
          artists: ["Artist A"],
          album: "Album B",
        },
      },
    ]);
    expect(fake.sent).toEqual([]);
  });

  it("renders a track start whose track has only a URI as tlid and uri", async () => {
    const cursor = await startPoll(TRACK_STARTED);
    fake.emitEvent("track_playback_started", {
      tl_track: {
        model: "TlTrack",
        tlid: 3,
        track: { model: "Track", uri: "stream:radio" },
      },
    });
    await settle();
    const result = await pollEvents(connection.client, {
      name: TRACK_STARTED,
      cursor,
    });
    expect(result.events.map((event) => event.data)).toStrictEqual([
      { track: { tlid: 3, uri: "stream:radio" } },
    ]);
    expect(stderr).not.toHaveBeenCalled();
    expect(fake.sent).toEqual([]);
  });

  it("Every track start is a separate event", async () => {
    const cursor = await startPoll(TRACK_STARTED);
    const payload = eventPayload({
      tl_track: tlTrack(2049, { uri: "file:///music/tone-440.wav" }),
    });
    fake.emitEvent("track_playback_started", payload);
    fake.emitEvent("track_playback_started", payload);
    await settle();
    const result = await pollEvents(connection.client, {
      name: TRACK_STARTED,
      cursor,
    });
    expect(result.events).toHaveLength(2);
    const [first, second] = result.events;
    expect(first?.eventId).not.toBe(second?.eventId);
    expect(first?.data).toStrictEqual(second?.data);
    expect(fake.sent).toEqual([]);
  });

  it("Malformed track start is dropped", async () => {
    const cursor = await startPoll(TRACK_STARTED);
    fake.emitEvent("track_playback_started", {});
    fake.emitEvent(
      "track_playback_started",
      eventPayload({
        tl_track: tlTrack(5, { uri: "file:///music/tone-523.wav" }),
      }),
    );
    await settle();
    const result = await pollEvents(connection.client, {
      name: TRACK_STARTED,
      cursor,
    });
    expect(
      result.events.map((event) => (event.data.track as { tlid: number }).tlid),
    ).toEqual([5]);
    const logged = stderr.mock.calls.map(([text]) => String(text)).join("");
    expect(logged).toContain(
      "Dropped a Mopidy track_playback_started event with an unexpected payload",
    );
    expect(fake.sent).toEqual([]);
  });

  it("Malformed track start is dropped when the SDK rejects the payload", async () => {
    const cursor = await startPoll(TRACK_STARTED);
    // Parses as a Mopidy track, but trackNo must be an integer in payloadSchema.
    fake.emitEvent(
      "track_playback_started",
      eventPayload({
        tl_track: tlTrack(4, {
          uri: "file:///music/tone-440.wav",
          track_no: 1.5,
        }),
      }),
    );
    fake.emitEvent(
      "track_playback_started",
      eventPayload({
        tl_track: tlTrack(5, { uri: "file:///music/tone-523.wav" }),
      }),
    );
    await settle();
    const result = await pollEvents(connection.client, {
      name: TRACK_STARTED,
      cursor,
    });
    expect(
      result.events.map((event) => (event.data.track as { tlid: number }).tlid),
    ).toEqual([5]);
    const logged = stderr.mock.calls.map(([text]) => String(text)).join("");
    expect(logged).toContain("MCP events error");
    expect(fake.sent).toEqual([]);
  });
});

describe("playback.state_changed", () => {
  it("State change delivered", async () => {
    const cursor = await startPoll(STATE_CHANGED);
    emitStateChange("playing", "paused");
    await settle();
    const result = await pollEvents(connection.client, {
      name: STATE_CHANGED,
      cursor,
    });
    expect(result.events).toHaveLength(1);
    expect(result.events[0]?.name).toBe(STATE_CHANGED);
    expect(result.events[0]?.data).toStrictEqual({
      oldState: "playing",
      newState: "paused",
    });
    expect(fake.sent).toEqual([]);
  });

  it("Track change without a state change is not delivered", async () => {
    const cursor = await startPoll(STATE_CHANGED);
    emitStateChange("playing", "playing");
    await settle();
    expect(await pollData(STATE_CHANGED, cursor)).toEqual([]);
    expect(fake.sent).toEqual([]);
  });

  it("State changes filtered by new state", async () => {
    const args = { newState: "stopped" };
    const cursor = await startPoll(STATE_CHANGED, args);
    emitStateChange("playing", "paused");
    emitStateChange("paused", "stopped");
    await settle();
    expect(await pollData(STATE_CHANGED, cursor, args)).toStrictEqual([
      { oldState: "paused", newState: "stopped" },
    ]);
    expect(fake.sent).toEqual([]);
  });

  it("Track change while paused is delivered as Mopidy reports it", async () => {
    const trackCursor = await startPoll(TRACK_STARTED);
    const stateCursor = await startPoll(STATE_CHANGED);
    const playingCursor = await startPoll(STATE_CHANGED, {
      newState: "playing",
    });
    // The five events Mopidy 4.0.5 emits for next while paused (design.md E5).
    fake.emitEvent(
      "track_playback_ended",
      eventPayload({
        tl_track: tlTrack(2051, { uri: "file:///music/tone-440.wav" }),
        time_position: 403,
      }),
    );
    emitStateChange("paused", "playing");
    fake.emitEvent(
      "track_playback_started",
      eventPayload({
        tl_track: tlTrack(2052, { uri: "file:///music/tone-523.wav" }),
      }),
    );
    emitStateChange("playing", "paused");
    fake.emitEvent(
      "track_playback_paused",
      eventPayload({
        tl_track: tlTrack(2052, { uri: "file:///music/tone-523.wav" }),
        time_position: 0,
      }),
    );
    await settle();
    expect(await pollData(TRACK_STARTED, trackCursor)).toStrictEqual([
      { track: { tlid: 2052, uri: "file:///music/tone-523.wav" } },
    ]);
    expect(await pollData(STATE_CHANGED, stateCursor)).toStrictEqual([
      { oldState: "paused", newState: "playing" },
      { oldState: "playing", newState: "paused" },
    ]);
    expect(
      await pollData(STATE_CHANGED, playingCursor, { newState: "playing" }),
    ).toStrictEqual([{ oldState: "paused", newState: "playing" }]);
    expect(fake.sent).toEqual([]);
  });

  it("Invalid subscription arguments are rejected", async () => {
    expect(
      await errorCode(
        pollEvents(connection.client, {
          name: STATE_CHANGED,
          arguments: { newState: "loud" },
          cursor: null,
        }),
      ),
    ).toBe(-32602);
    expect(
      await errorCode(
        pollEvents(connection.client, {
          name: TRACK_STARTED,
          arguments: { unknownKey: 1 },
          cursor: null,
        }),
      ),
    ).toBe(-32602);
    expect(fake.sent).toEqual([]);
  });
});
