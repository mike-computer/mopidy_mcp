import type { Client } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectClient } from "../../test/helpers/connect.js";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import type { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import { tlTrack } from "../../test/helpers/models.js";
import { loadConfig } from "../config.js";
import type { PlaybackStateModel, TlTrackModel } from "../mopidy/models.js";
import { createServer } from "../server.js";

const URL = "ws://mopidy.test:6680/mopidy/ws";
const TONE_440 = "file:///music/tone-440.wav";

let fake: FakeMopidy;

async function setup(
  argv: string[] = [],
  options: { callTimeoutMs?: number } = {},
): Promise<Client> {
  const created = createFakeClient({ url: URL, ...options });
  fake = created.fake;
  fake.goOnline();
  return connectClient(
    createServer({ client: created.client, config: loadConfig(argv, {}) }),
  );
}

afterEach(() => {
  vi.useRealTimers();
  // Every Mopidy method a test reaches must be scripted (library S7).
  expect(fake.unexpectedCalls).toEqual([]);
});

interface ToolResult {
  isError: boolean | undefined;
  structuredContent: Record<string, unknown> | undefined;
  text: string;
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolResult> {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as { type: string; text: string }[];
  return {
    isError: result.isError,
    structuredContent: result.structuredContent as
      Record<string, unknown> | undefined,
    text: content.map((part) => part.text).join("\n"),
  };
}

/** Calls a tool with fake timers, advancing them by `ms` before awaiting it. */
async function callAdvancing(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  ms: number,
): Promise<ToolResult> {
  vi.useFakeTimers();
  const pending = call(client, name, args);
  await vi.advanceTimersByTimeAsync(ms);
  return pending;
}

/** A scripted answer, or a function computing it on each call. */
type Value<T> = T | (() => T);

/**
 * Scripts the four status reads (state, current TlTrack, time position,
 * stream title). Pass functions to change the answers between reads.
 */
function scriptStatus(status: {
  state: Value<PlaybackStateModel>;
  tlTrack?: Value<TlTrackModel | null>;
  positionMs?: Value<number | null>;
  streamTitle?: Value<string | null>;
}): void {
  fake.respond("core.playback.get_state", status.state);
  fake.respond("core.playback.get_current_tl_track", status.tlTrack ?? null);
  fake.respond("core.playback.get_time_position", status.positionMs ?? 0);
  fake.respond("core.playback.get_stream_title", status.streamTitle ?? null);
}

/** A tracklist entry `tone-<n>.wav` of 30185 ms (tlid 2 is tone-440.wav). */
function tone(tlid: number): TlTrackModel {
  const name = tlid === 2 ? "tone-440.wav" : `tone-${String(tlid)}.wav`;
  return tlTrack(tlid, {
    uri: `file:///music/${name}`,
    name,
    length: 30185,
  });
}

describe("playback_get_status", () => {
  it("Status while a track is playing", async () => {
    const client = await setup();
    scriptStatus({ state: "playing", tlTrack: tone(2), positionMs: 1356 });
    const result = await call(client, "playback_get_status");
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toStrictEqual({
      state: "playing",
      track: {
        tlid: 2,
        uri: TONE_440,
        name: "tone-440.wav",
        durationMs: 30185,
      },
      positionMs: 1356,
    });
  });

  it("Status with nothing selected", async () => {
    const client = await setup();
    scriptStatus({ state: "stopped", tlTrack: null, positionMs: 0 });
    const result = await call(client, "playback_get_status");
    expect(result.structuredContent).toStrictEqual({
      state: "stopped",
      positionMs: 0,
    });
  });

  it("reports a null position as 0 and omits an empty stream title", async () => {
    const client = await setup();
    scriptStatus({ state: "stopped", positionMs: null, streamTitle: "" });
    const result = await call(client, "playback_get_status");
    expect(result.structuredContent).toStrictEqual({
      state: "stopped",
      positionMs: 0,
    });
  });

  it("Status includes the stream title", async () => {
    const client = await setup();
    scriptStatus({
      state: "playing",
      tlTrack: tlTrack(4, { uri: "http://radio.example/stream", name: "R" }),
      positionMs: 50000,
      streamTitle: "Artist - Live Song",
    });
    const result = await call(client, "playback_get_status");
    expect(result.structuredContent).toMatchObject({
      streamTitle: "Artist - Live Song",
    });
  });

  it("Status while Mopidy is offline", async () => {
    const client = await setup();
    fake.goOffline();
    const result = await callAdvancing(client, "playback_get_status", {}, 5000);
    expect(result.isError).toBe(true);
    expect(result.text).toContain(`Mopidy is not reachable at ${URL}`);
    expect(fake.sent).toEqual([]);
  });
});
