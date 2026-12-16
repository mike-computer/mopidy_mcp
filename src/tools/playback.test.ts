import type { Client } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectClient } from "../../test/helpers/connect.js";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import type { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import { ref, tlTrack } from "../../test/helpers/models.js";
import { loadConfig } from "../config.js";
import type { PlaybackStateModel, TlTrackModel } from "../mopidy/models.js";
import type { MopidyClient } from "../mopidy/client.js";
import { createServer } from "../server.js";
import { readPlaybackStatus } from "./playback.js";

const URL = "ws://mopidy.test:6680/mopidy/ws";
const TONE_440 = "file:///music/tone-440.wav";

let fake: FakeMopidy;
let mopidyClient: MopidyClient;

async function setup(
  argv: string[] = [],
  options: { callTimeoutMs?: number } = {},
): Promise<Client> {
  const created = createFakeClient({ url: URL, ...options });
  fake = created.fake;
  mopidyClient = created.client;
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

function callsOf(method: string): { method: string; params: unknown }[] {
  return fake.calls.filter((recorded) => recorded.method === method);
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

describe("playback_play without tlid", () => {
  it("Play starts playback when stopped", async () => {
    const client = await setup();
    let state: PlaybackStateModel = "stopped";
    fake.respond("core.tracklist.get_length", 2);
    fake.respond("core.playback.play", () => {
      state = "playing";
      return null;
    });
    scriptStatus({ state: () => state, tlTrack: tone(2), positionMs: 12 });
    const result = await call(client, "playback_play");
    expect(result.isError).toBeFalsy();
    expect(callsOf("core.playback.play")).toEqual([
      { method: "core.playback.play", params: {} },
    ]);
    expect(result.structuredContent).toMatchObject({
      state: "playing",
      track: { tlid: 2 },
    });
  });

  it("Play resumes when paused", async () => {
    const client = await setup();
    let state: PlaybackStateModel = "paused";
    fake.respond("core.tracklist.get_length", 2);
    fake.respond("core.playback.play", () => {
      state = "playing";
      return null;
    });
    scriptStatus({ state: () => state, tlTrack: tone(2), positionMs: 6636 });
    const result = await call(client, "playback_play");
    expect(callsOf("core.playback.play")).toEqual([
      { method: "core.playback.play", params: {} },
    ]);
    expect(result.structuredContent).toMatchObject({
      state: "playing",
      track: { tlid: 2 },
    });
  });

  it("Play while already playing does not restart", async () => {
    const client = await setup();
    fake.respond("core.tracklist.get_length", 2);
    scriptStatus({ state: "playing", tlTrack: tone(2), positionMs: 3004 });
    const result = await call(client, "playback_play");
    expect(callsOf("core.playback.play")).toEqual([]);
    expect(result.structuredContent).toMatchObject({
      state: "playing",
      track: { tlid: 2 },
      positionMs: 3004,
    });
  });

  it("Play on an empty tracklist", async () => {
    const client = await setup();
    fake.respond("core.tracklist.get_length", 0);
    fake.respond("core.playback.get_state", "paused");
    const result = await call(client, "playback_play");
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "Cannot play: the tracklist is empty. Add tracks with tracklist_add first.",
    );
    expect(callsOf("core.playback.play")).toEqual([]);
  });

  it("Resume that does not start playback", async () => {
    const client = await setup();
    fake.respond("core.tracklist.get_length", 2);
    fake.respond("core.playback.play", null);
    scriptStatus({ state: "paused", tlTrack: null });
    const result = await callAdvancing(client, "playback_play", {}, 3000);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("start playback");
    expect(result.text).toContain("paused with no current track");
    expect(result.text).toContain("playback_stop");
    expect(callsOf("core.playback.play")).toHaveLength(1);
    // One read right after the command and 12 more, 250 ms apart (D4).
    expect(callsOf("core.playback.get_state")).toHaveLength(1 + 13);
  });

  it("Play while Mopidy is offline", async () => {
    const client = await setup();
    fake.goOffline();
    const result = await callAdvancing(client, "playback_play", {}, 5000);
    expect(result.isError).toBe(true);
    expect(result.text).toContain(`Mopidy is not reachable at ${URL}`);
    expect(fake.sent).toEqual([]);
  });

  it("Play that times out is not retried", async () => {
    const client = await setup([], { callTimeoutMs: 1000 });
    fake.respond("core.tracklist.get_length", 2);
    fake.respond("core.playback.play", null);
    scriptStatus({ state: "stopped", tlTrack: tone(2) });
    fake.hangOn("core.playback.play");
    const result = await callAdvancing(client, "playback_play", {}, 45_000);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("may still have been applied");
    expect(callsOf("core.playback.play")).toHaveLength(1);
  });
});

describe("playback command timeout", () => {
  /** Stopped in tlid 2, with tlid 6 in the tracklist; play starts tlid 6. */
  function scriptSlowPlay(): void {
    const server: Server = {
      state: "stopped",
      tlTrack: tone(2),
      positionMs: 0,
    };
    scriptServer(server);
    scriptIndex([2, 6]);
    fake.respond("core.playback.play", () => {
      Object.assign(server, { state: "playing", tlTrack: tone(6) });
      return null;
    });
    fake.hangOn("core.playback.play");
  }

  it("Play command slower than the call timeout", async () => {
    const client = await setup();
    scriptSlowPlay();
    vi.useFakeTimers();
    let settled = false;
    const pending = call(client, "playback_play", { tlid: 6 }).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(settled).toBe(false);
    fake.releaseHung();
    const result = await pending;
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      state: "playing",
      track: { tlid: 6 },
    });
  });

  it("Play command that times out on a slow stream", async () => {
    const client = await setup();
    scriptSlowPlay();
    const result = await callAdvancing(
      client,
      "playback_play",
      { tlid: 6 },
      45_000,
    );
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "Mopidy did not respond to the play command within 45000 ms. It may still have been applied: streams such as YouTube can take long to resolve, so the track may still start. Wait a few seconds, then call playback_get_status. Do not repeat the command: calling playback_play with the same tlid again would restart the track.",
    );
    expect(callsOf("core.playback.play")).toHaveLength(1);
  });

  it("keeps a configured call timeout above 45 s for the play command", async () => {
    const client = await setup(["--call-timeout-ms", "50000"], {
      callTimeoutMs: 50_000,
    });
    scriptSlowPlay();
    vi.useFakeTimers();
    let settled = false;
    const pending = call(client, "playback_play", { tlid: 6 }).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(49_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect(result.text).toContain("within 50000 ms");
  });

  it("maps a next command timeout to the playback timeout message", async () => {
    const client = await setup();
    scriptSkip(
      "next",
      { state: "playing", tlTrack: tone(10), positionMs: 9000 },
      11,
    );
    fake.hangOn("core.playback.next");
    const result = await callAdvancing(client, "playback_next", {}, 45_000);
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      "Mopidy did not respond to the next command within 45000 ms. It may still have been applied",
    );
    expect(callsOf("core.playback.next")).toHaveLength(1);
  });

  it("maps a previous command timeout to the playback timeout message", async () => {
    const client = await setup();
    scriptSkip(
      "previous",
      { state: "playing", tlTrack: tone(11), positionMs: 9000 },
      10,
    );
    fake.hangOn("core.playback.previous");
    const result = await callAdvancing(client, "playback_previous", {}, 45_000);
    expect(result.text).toContain(
      "Mopidy did not respond to the previous command within 45000 ms.",
    );
  });

  it("keeps the generic timeout for status reads", async () => {
    const client = await setup([], { callTimeoutMs: 1000 });
    scriptStatus({ state: "playing", tlTrack: tone(2) });
    fake.hangOn("core.playback.get_state");
    const result = await callAdvancing(client, "playback_get_status", {}, 1000);
    expect(result.text).toBe(
      "Mopidy did not respond within 1000 ms. The operation may still have been applied; check the current state before you retry.",
    );
  });
});

/**
 * A mutable Mopidy playback state that the status reads answer from. `play`
 * and the other commands change it in the tests that script them.
 */
interface Server {
  state: PlaybackStateModel;
  tlTrack: TlTrackModel | null;
  positionMs: number;
}

function scriptServer(server: Server): void {
  scriptStatus({
    state: () => server.state,
    tlTrack: () => server.tlTrack,
    positionMs: () => server.positionMs,
  });
}

/** Scripts core.tracklist.index to answer a position for `tlids`, null otherwise. */
function scriptIndex(tlids: number[]): void {
  fake.respond("core.tracklist.index", (params) => {
    const index = tlids.indexOf((params as { tlid: number }).tlid);
    return index === -1 ? null : index;
  });
}

describe("playback_play with tlid", () => {
  it("Play a track by tlid", async () => {
    const client = await setup();
    const server: Server = {
      state: "stopped",
      tlTrack: tone(2),
      positionMs: 0,
    };
    scriptServer(server);
    scriptIndex([2, 6]);
    fake.respond("core.playback.play", () => {
      Object.assign(server, { state: "playing", tlTrack: tone(6) });
      return null;
    });
    const result = await call(client, "playback_play", { tlid: 6 });
    expect(result.isError).toBeFalsy();
    expect(callsOf("core.tracklist.index")).toEqual([
      { method: "core.tracklist.index", params: { tlid: 6 } },
    ]);
    expect(callsOf("core.playback.play")).toEqual([
      { method: "core.playback.play", params: { tlid: 6 } },
    ]);
    expect(result.structuredContent).toMatchObject({
      state: "playing",
      track: { tlid: 6 },
    });
  });

  it("Play the current track by tlid restarts it", async () => {
    const client = await setup();
    const server: Server = {
      state: "playing",
      tlTrack: tone(6),
      positionMs: 12000,
    };
    scriptServer(server);
    scriptIndex([2, 6]);
    fake.respond("core.playback.play", () => {
      server.positionMs = 213;
      return null;
    });
    const result = await call(client, "playback_play", { tlid: 6 });
    expect(result.isError).toBeFalsy();
    expect(callsOf("core.playback.play")).toEqual([
      { method: "core.playback.play", params: { tlid: 6 } },
    ]);
    expect(result.structuredContent).toMatchObject({
      state: "playing",
      track: { tlid: 6 },
      positionMs: 213,
    });
  });

  it("Invalid tlid is rejected before Mopidy is called", async () => {
    const client = await setup();
    const result = await call(client, "playback_play", { tlid: 0 });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("tlid");
    expect(fake.calls).toEqual([]);
  });

  it("Play an unknown tlid", async () => {
    const client = await setup();
    scriptStatus({ state: "playing", tlTrack: tone(6), positionMs: 500 });
    scriptIndex([2, 6]);
    const result = await call(client, "playback_play", { tlid: 999 });
    expect(result.isError).toBe(true);
    expect(callsOf("core.tracklist.index")).toEqual([
      { method: "core.tracklist.index", params: { tlid: 999 } },
    ]);
    expect(result.text).toContain("no tracklist entry matches tlid 999");
    expect(result.text).toContain("tracklist_list");
    expect(callsOf("core.playback.play")).toEqual([]);
  });

  it("Play waits for a slow stream to start", async () => {
    const client = await setup();
    let played = false;
    let readsAfterPlay = 0;
    fake.respond("core.playback.play", () => {
      played = true;
      return null;
    });
    scriptIndex([2, 6]);
    scriptStatus({
      state: () => {
        if (!played) return "stopped";
        readsAfterPlay += 1;
        return readsAfterPlay >= 3 ? "playing" : "stopped";
      },
      tlTrack: () => (readsAfterPlay >= 3 ? tone(6) : tone(2)),
    });
    const result = await callAdvancing(
      client,
      "playback_play",
      { tlid: 6 },
      500,
    );
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      state: "playing",
      track: { tlid: 6 },
    });
    expect(readsAfterPlay).toBe(3);
  });
});

describe("playback_play with tlid after the wait", () => {
  /**
   * Scripts a play of `tlid`: `before` answers until the play command, and
   * `after` on every status read after it.
   */
  function scriptPlayOutcome(
    tlids: number[],
    before: Server,
    after: Server,
  ): void {
    const server = { ...before };
    scriptServer(server);
    scriptIndex(tlids);
    fake.respond("core.playback.play", () => {
      Object.assign(server, after);
      return null;
    });
  }

  it("Play that does not start playback", async () => {
    const client = await setup();
    const stopped8: Server = {
      state: "stopped",
      tlTrack: tone(8),
      positionMs: 0,
    };
    scriptPlayOutcome([8, 9], stopped8, stopped8);
    const result = await callAdvancing(
      client,
      "playback_play",
      { tlid: 9 },
      3000,
    );
    expect(result.isError).toBe(true);
    expect(result.text).toContain("tlid 9");
    expect(result.text).toContain("did not start");
    expect(result.text).toContain("stopped with tlid 8 selected");
    expect(result.text).toContain("unplayable");
    expect(result.text).toContain("still buffering");
    expect(result.text).toContain("playback_get_status");
    expect(result.text).toContain("playback_stop");
    expect(result.text).toContain("playback_play");
  });

  it("Play of an unplayable track while another track plays", async () => {
    const client = await setup();
    scriptPlayOutcome(
      [7, 24, 25],
      { state: "playing", tlTrack: tone(24), positionMs: 4000 },
      { state: "playing", tlTrack: tone(24), positionMs: 0 },
    );
    const result = await callAdvancing(
      client,
      "playback_play",
      { tlid: 25 },
      3000,
    );
    expect(result.isError).toBe(true);
    expect(result.text).toContain("tlid 25");
    expect(result.text).toContain("did not start");
    expect(result.text).toContain("playing tlid 24");
    expect(result.text).toContain("playback_stop");
    expect(callsOf("core.playback.play")).toEqual([
      { method: "core.playback.play", params: { tlid: 25 } },
    ]);
  });

  it("Play skips an unplayable track", async () => {
    const client = await setup();
    scriptPlayOutcome(
      [8, 9, 10],
      { state: "stopped", tlTrack: tone(8), positionMs: 0 },
      { state: "playing", tlTrack: tone(10), positionMs: 120 },
    );
    const result = await callAdvancing(
      client,
      "playback_play",
      { tlid: 9 },
      3000,
    );
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      state: "playing",
      track: { tlid: 10 },
    });
  });

  it("reports a failed play when Mopidy ends paused in another track", async () => {
    const client = await setup();
    scriptPlayOutcome(
      [8, 9, 10],
      { state: "stopped", tlTrack: tone(8), positionMs: 0 },
      { state: "paused", tlTrack: tone(10), positionMs: 0 },
    );
    const result = await callAdvancing(
      client,
      "playback_play",
      { tlid: 9 },
      3000,
    );
    expect(result.isError).toBe(true);
    expect(result.text).toContain("paused in tlid 10");
  });

  it("reports a failed play when Mopidy ends playing with no current track", async () => {
    const client = await setup();
    scriptPlayOutcome(
      [8, 9],
      { state: "stopped", tlTrack: null, positionMs: 0 },
      { state: "playing", tlTrack: null, positionMs: 0 },
    );
    const result = await callAdvancing(
      client,
      "playback_play",
      { tlid: 9 },
      3000,
    );
    expect(result.isError).toBe(true);
    expect(result.text).toContain("playing with no current track");
  });
});

describe("playback_pause", () => {
  it("Pause a playing track", async () => {
    const client = await setup();
    const server: Server = {
      state: "playing",
      tlTrack: tone(2),
      positionMs: 5000,
    };
    scriptServer(server);
    fake.respond("core.playback.pause", () => {
      server.state = "paused";
      return null;
    });
    const result = await call(client, "playback_pause");
    expect(result.isError).toBeFalsy();
    expect(callsOf("core.playback.pause")).toEqual([
      { method: "core.playback.pause", params: undefined },
    ]);
    expect(result.structuredContent).toMatchObject({
      state: "paused",
      track: { tlid: 2 },
    });
  });

  it("Pause when already paused", async () => {
    const client = await setup();
    scriptStatus({ state: "paused", tlTrack: tone(2), positionMs: 5000 });
    const result = await call(client, "playback_pause");
    expect(result.isError).toBeFalsy();
    expect(callsOf("core.playback.pause")).toEqual([]);
    expect(result.structuredContent).toMatchObject({ state: "paused" });
  });

  it("Pause when stopped", async () => {
    const client = await setup();
    scriptStatus({ state: "stopped", tlTrack: tone(2) });
    const result = await call(client, "playback_pause");
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "Cannot pause: playback is stopped. Start playback with playback_play first.",
    );
    expect(callsOf("core.playback.pause")).toEqual([]);
  });

  it("Backend does not pause", async () => {
    const client = await setup();
    scriptStatus({ state: "playing", tlTrack: tone(2), positionMs: 5000 });
    fake.respond("core.playback.pause", null);
    const result = await call(client, "playback_pause");
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      `Mopidy cannot pause ${TONE_440}: its backend did not pause it (playback is still playing). Use playback_stop instead.`,
    );
  });
});

describe("playback_stop", () => {
  it("Stop keeps the current track selected", async () => {
    const client = await setup();
    const server: Server = {
      state: "playing",
      tlTrack: tone(6),
      positionMs: 5000,
    };
    scriptServer(server);
    fake.respond("core.playback.stop", () => {
      Object.assign(server, { state: "stopped", positionMs: 0 });
      return null;
    });
    const result = await call(client, "playback_stop");
    expect(result.isError).toBeFalsy();
    expect(callsOf("core.playback.stop")).toEqual([
      { method: "core.playback.stop", params: undefined },
    ]);
    expect(result.structuredContent).toMatchObject({
      state: "stopped",
      positionMs: 0,
      track: { tlid: 6 },
    });
  });

  it("Stop in consume mode removes the stopped track", async () => {
    const client = await setup();
    const server: Server = {
      state: "playing",
      tlTrack: tone(24),
      positionMs: 5000,
    };
    scriptServer(server);
    fake.respond("core.playback.stop", () => {
      Object.assign(server, { state: "stopped", tlTrack: null, positionMs: 0 });
      return null;
    });
    const result = await call(client, "playback_stop");
    expect(result.isError).toBeFalsy();
    expect(callsOf("core.playback.stop")).toHaveLength(1);
    expect(result.structuredContent).toStrictEqual({
      state: "stopped",
      positionMs: 0,
    });
  });

  it("Stop in consume mode when Mopidy keeps the stopped track", async () => {
    const client = await setup();
    const server: Server = {
      state: "playing",
      tlTrack: tone(25),
      positionMs: 5000,
    };
    scriptServer(server);
    fake.respond("core.playback.stop", () => {
      Object.assign(server, { state: "stopped", positionMs: 0 });
      return null;
    });
    const result = await call(client, "playback_stop");
    expect(result.isError).toBeFalsy();
    expect(callsOf("core.playback.stop")).toHaveLength(1);
    expect(result.structuredContent).toMatchObject({
      state: "stopped",
      positionMs: 0,
      track: { tlid: 25 },
    });
  });
});

/**
 * Scripts a skip: the status reads answer from `before` until the `command`
 * (`next` or `previous`) and from `after` once it is sent, and Mopidy reports
 * `expectedTlid` as the next or previous track.
 */
function scriptSkip(
  command: "next" | "previous",
  before: Server,
  expectedTlid: number | null,
  after?: Server,
): void {
  const server = { ...before };
  scriptServer(server);
  fake.respond(
    command === "next"
      ? "core.tracklist.get_next_tlid"
      : "core.tracklist.get_previous_tlid",
    expectedTlid,
  );
  fake.respond(`core.playback.${command}`, () => {
    if (after !== undefined) Object.assign(server, after);
    return null;
  });
}

describe("playback_next and playback_previous", () => {
  it("Next track", async () => {
    const client = await setup();
    scriptSkip(
      "next",
      { state: "playing", tlTrack: tone(10), positionMs: 9000 },
      11,
      { state: "playing", tlTrack: tone(11), positionMs: 30 },
    );
    const result = await call(client, "playback_next");
    expect(result.isError).toBeFalsy();
    expect(callsOf("core.playback.next")).toEqual([
      { method: "core.playback.next", params: undefined },
    ]);
    expect(result.structuredContent).toMatchObject({
      state: "playing",
      track: { tlid: 11 },
    });
  });

  it("keeps the paused state when skipping while paused", async () => {
    const client = await setup();
    let reads = 0;
    const server: Server = {
      state: "paused",
      tlTrack: tone(10),
      positionMs: 9000,
    };
    scriptStatus({
      // Mopidy reports the new track a moment before it is paused again.
      state: () => {
        reads += 1;
        return reads === 2 ? "playing" : server.state;
      },
      tlTrack: () => server.tlTrack,
      positionMs: () => server.positionMs,
    });
    fake.respond("core.tracklist.get_next_tlid", 11);
    fake.respond("core.playback.next", () => {
      Object.assign(server, { tlTrack: tone(11), positionMs: 0 });
      return null;
    });
    const result = await callAdvancing(client, "playback_next", {}, 250);
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      state: "paused",
      track: { tlid: 11 },
    });
    expect(reads).toBe(3);
  });

  it("Next at the end of the tracklist with repeat off", async () => {
    const client = await setup();
    scriptSkip(
      "next",
      { state: "playing", tlTrack: tone(11), positionMs: 9000 },
      null,
    );
    const result = await call(client, "playback_next");
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "Cannot skip to the next track: there is no next track, because the current track is the last one to play and repeat is off. Turn on repeat with tracklist_set_options, play a specific track with playback_play and its tlid, or stop with playback_stop.",
    );
    expect(callsOf("core.playback.next")).toEqual([]);
  });

  it("Next at the end of the tracklist with repeat on", async () => {
    const client = await setup();
    scriptSkip(
      "next",
      { state: "playing", tlTrack: tone(11), positionMs: 9000 },
      7,
      { state: "playing", tlTrack: tone(7), positionMs: 10 },
    );
    const result = await call(client, "playback_next");
    expect(callsOf("core.playback.next")).toHaveLength(1);
    expect(result.structuredContent).toMatchObject({ track: { tlid: 7 } });
  });

  it("Next with no current track", async () => {
    const client = await setup();
    scriptSkip("next", { state: "stopped", tlTrack: null, positionMs: 0 }, 7);
    const result = await call(client, "playback_next");
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "Cannot skip to the next track: no track is playing, paused or selected. Start playback with playback_play first.",
    );
    expect(callsOf("core.playback.next")).toEqual([]);
  });

  it("Previous at the start of the tracklist with repeat off", async () => {
    const client = await setup();
    scriptSkip(
      "previous",
      { state: "playing", tlTrack: tone(7), positionMs: 9000 },
      null,
    );
    const result = await call(client, "playback_previous");
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "Cannot go back to the previous track: there is no previous track, because the current track is the first one and repeat, random and consume are off. Use playback_seek with positionMs 0 to restart the current track, or playback_play with a tlid.",
    );
    expect(callsOf("core.playback.previous")).toEqual([]);
  });

  it("Previous restarts the current track when Mopidy reports it as previous", async () => {
    const client = await setup();
    scriptSkip(
      "previous",
      { state: "playing", tlTrack: tone(11), positionMs: 1368 },
      11,
      { state: "playing", tlTrack: tone(11), positionMs: 325 },
    );
    const result = await call(client, "playback_previous");
    expect(callsOf("core.playback.previous")).toEqual([
      { method: "core.playback.previous", params: undefined },
    ]);
    expect(result.structuredContent).toMatchObject({
      track: { tlid: 11 },
      positionMs: 325,
    });
  });

  it("Next when the connection drops mid-call", async () => {
    const client = await setup();
    scriptSkip(
      "next",
      { state: "playing", tlTrack: tone(10), positionMs: 9000 },
      11,
    );
    fake.hangOn("core.playback.next");
    const pending = call(client, "playback_next");
    await vi.waitFor(() => {
      expect(fake.pendingCount).toBe(1);
    });
    fake.goOffline();
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.text).toContain("outcome is unknown");
    expect(callsOf("core.playback.next")).toHaveLength(1);
  });
});

describe("playback_next and playback_previous after the wait", () => {
  it("Next skips an unplayable track", async () => {
    const client = await setup();
    scriptSkip(
      "next",
      { state: "playing", tlTrack: tone(10), positionMs: 9000 },
      11,
      { state: "playing", tlTrack: tone(12), positionMs: 40 },
    );
    const result = await callAdvancing(client, "playback_next", {}, 3000);
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      state: "playing",
      track: { tlid: 12 },
    });
  });

  it("Next onto an unplayable last track", async () => {
    const client = await setup();
    scriptSkip(
      "next",
      { state: "playing", tlTrack: tone(26), positionMs: 9000 },
      25,
      { state: "stopped", tlTrack: null, positionMs: 0 },
    );
    const result = await callAdvancing(client, "playback_next", {}, 3000);
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "Cannot skip to the next track: Mopidy could not play tlid 25 and is now stopped with no current track; the track is probably unplayable on its backend. Call tracklist_list to see the remaining tracks, then playback_play with the tlid of the one to play.",
    );
    expect(callsOf("core.playback.next")).toHaveLength(1);
  });

  it("Previous onto an unplayable first track", async () => {
    const client = await setup();
    scriptSkip(
      "previous",
      { state: "paused", tlTrack: tone(31), positionMs: 9000 },
      30,
      { state: "stopped", tlTrack: null, positionMs: 0 },
    );
    const result = await callAdvancing(client, "playback_previous", {}, 3000);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Cannot go back to the previous track");
    expect(result.text).toContain("tlid 30");
    expect(result.text).toContain("tracklist_list");
    expect(result.text).toContain("playback_play");
    expect(callsOf("core.playback.previous")).toHaveLength(1);
  });

  it("Next while the old track stays current", async () => {
    const client = await setup();
    scriptSkip(
      "next",
      { state: "playing", tlTrack: tone(10), positionMs: 9000 },
      11,
    );
    const result = await callAdvancing(client, "playback_next", {}, 3000);
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "Cannot skip to the next track: 3 s after the next command Mopidy is playing tlid 10, so tlid 11 did not start; it may be buffering or unplayable on its backend. Check playback_get_status in a few seconds. If it still does not show tlid 11, call playback_stop, then playback_play with a tlid from tracklist_list.",
    );
    expect(callsOf("core.playback.next")).toHaveLength(1);
  });

  it("names the previous command when the old track stays current", async () => {
    const client = await setup();
    scriptSkip(
      "previous",
      { state: "paused", tlTrack: tone(11), positionMs: 9000 },
      10,
    );
    const result = await callAdvancing(client, "playback_previous", {}, 3000);
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      "Cannot go back to the previous track: 3 s after the previous command Mopidy is paused in tlid 11, so tlid 10 did not start",
    );
  });

  it("fails a skip that ends in another state with a track", async () => {
    const client = await setup();
    scriptSkip(
      "next",
      { state: "paused", tlTrack: tone(10), positionMs: 9000 },
      11,
      { state: "stopped", tlTrack: tone(12), positionMs: 0 },
    );
    const result = await callAdvancing(client, "playback_next", {}, 3000);
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      "could not play tlid 11 and is now stopped with tlid 12 selected",
    );
  });
});

describe("playback_seek", () => {
  /** Scripts the status reads from `server` and a seek that moves it. */
  function scriptSeek(server: Server, answer = true): void {
    scriptServer(server);
    fake.respond("core.playback.seek", (params) => {
      if (answer)
        server.positionMs = (params as { time_position: number }).time_position;
      return answer;
    });
  }

  it("Seek within the current track", async () => {
    const client = await setup();
    scriptSeek({ state: "playing", tlTrack: tone(2), positionMs: 3000 });
    const result = await call(client, "playback_seek", { positionMs: 10000 });
    expect(result.isError).toBeFalsy();
    expect(callsOf("core.playback.seek")).toEqual([
      { method: "core.playback.seek", params: { time_position: 10000 } },
    ]);
    expect(result.structuredContent).toMatchObject({
      state: "playing",
      positionMs: 10000,
    });
  });

  it("Seek while paused", async () => {
    const client = await setup();
    scriptSeek({ state: "paused", tlTrack: tone(2), positionMs: 3000 });
    const result = await call(client, "playback_seek", { positionMs: 12000 });
    expect(callsOf("core.playback.seek")).toHaveLength(1);
    expect(result.structuredContent).toMatchObject({
      state: "paused",
      positionMs: 12000,
    });
  });

  it("allows seeking to exactly the track's duration", async () => {
    const client = await setup();
    scriptSeek({ state: "playing", tlTrack: tone(2), positionMs: 3000 });
    const result = await call(client, "playback_seek", { positionMs: 30185 });
    expect(result.isError).toBeFalsy();
    expect(callsOf("core.playback.seek")).toHaveLength(1);
  });

  it("Negative seek position is rejected before Mopidy is called", async () => {
    const client = await setup();
    const result = await call(client, "playback_seek", { positionMs: -5 });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("positionMs");
    expect(fake.calls).toEqual([]);
  });

  it("Seek while stopped", async () => {
    const client = await setup();
    scriptSeek({ state: "stopped", tlTrack: tone(3), positionMs: 0 });
    const result = await call(client, "playback_seek", { positionMs: 5000 });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "Cannot seek: no track is playing or paused. Start playback with playback_play, then seek.",
    );
    expect(callsOf("core.playback.seek")).toEqual([]);
  });

  it("fails a seek while paused with no current track", async () => {
    const client = await setup();
    scriptSeek({ state: "paused", tlTrack: null, positionMs: 0 });
    const result = await call(client, "playback_seek", { positionMs: 5000 });
    expect(result.text).toContain("no track is playing or paused");
    expect(callsOf("core.playback.seek")).toEqual([]);
  });

  it("Seek beyond the track length", async () => {
    const client = await setup();
    scriptSeek({ state: "playing", tlTrack: tone(2), positionMs: 3000 });
    const result = await call(client, "playback_seek", { positionMs: 999999 });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "Cannot seek to 999999 ms: the current track is 30185 ms long. Pass a positionMs from 0 to 30185, or use playback_next to skip the track.",
    );
    expect(callsOf("core.playback.seek")).toEqual([]);
  });

  it.each([
    ["null", null],
    ["0", 0],
  ])(
    "Seek in a track without a known duration (length %s)",
    async (_label, length) => {
      const client = await setup();
      const uri = "youtube:video:zzzzzzzzzzz";
      scriptSeek({
        state: "playing",
        tlTrack: tlTrack(5, { uri, length }),
        positionMs: 0,
      });
      const result = await call(client, "playback_seek", { positionMs: 1000 });
      expect(result.isError).toBe(true);
      expect(result.text).toBe(
        `Mopidy cannot seek in ${uri}: the track has no known duration, as with live streams. Use playback_next or playback_play to change tracks instead.`,
      );
      expect(callsOf("core.playback.seek")).toEqual([]);
    },
  );

  it("Backend rejects the seek", async () => {
    const client = await setup();
    scriptSeek({ state: "playing", tlTrack: tone(2), positionMs: 3000 }, false);
    const result = await call(client, "playback_seek", { positionMs: 10000 });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      `Mopidy cannot seek in ${TONE_440}: its backend reported that the seek failed. Retry once; if it fails again, restart the track with playback_play and its tlid.`,
    );
  });
});

describe("playback_get_history", () => {
  it("History lists recently played tracks newest first", async () => {
    const client = await setup();
    fake.respond("core.history.get_history", [
      [
        1797416700555,
        ref(
          "youtube:video:RUMRPiddoYM",
          "Music in Space (Channel) - Pure Sine Wave A | 440 Hz",
          "track",
        ),
      ],
      [1797416612156, ref(TONE_440, "tone-440.wav", "track")],
    ]);
    const result = await call(client, "playback_get_history");
    expect(callsOf("core.history.get_history")).toEqual([
      { method: "core.history.get_history", params: undefined },
    ]);
    expect(result.structuredContent).toStrictEqual({
      items: [
        {
          playedAtMs: 1797416700555,
          uri: "youtube:video:RUMRPiddoYM",
          name: "Music in Space (Channel) - Pure Sine Wave A | 440 Hz",
        },
        {
          playedAtMs: 1797416612156,
          uri: TONE_440,
          name: "tone-440.wav",
        },
      ],
      total: 2,
      nextOffset: null,
    });
  });

  it("History is paginated", async () => {
    const client = await setup();
    fake.respond(
      "core.history.get_history",
      Array.from({ length: 120 }, (_, i) => [
        1797416700000 - i * 1000,
        ref(
          `file:///music/track-${String(i + 1)}.wav`,
          `#${String(i + 1)}`,
          "track",
        ),
      ]),
    );
    const result = await call(client, "playback_get_history", {
      limit: 50,
      offset: 100,
    });
    const content = result.structuredContent as {
      items: { name: string }[];
      total: number;
      nextOffset: number | null;
    };
    expect(content.items.map((item) => item.name)).toEqual(
      Array.from({ length: 20 }, (_, i) => `#${String(101 + i)}`),
    );
    expect(content.total).toBe(120);
    expect(content.nextOffset).toBeNull();
  });

  it("Empty history", async () => {
    const client = await setup();
    fake.respond("core.history.get_history", []);
    const result = await call(client, "playback_get_history");
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toStrictEqual({
      items: [],
      total: 0,
      nextOffset: null,
    });
  });

  it("omits the name of an entry whose Ref name is empty", async () => {
    const client = await setup();
    fake.respond("core.history.get_history", [
      [1797416612156, ref(TONE_440, "", "track")],
    ]);
    const result = await call(client, "playback_get_history");
    expect(result.structuredContent).toStrictEqual({
      items: [{ playedAtMs: 1797416612156, uri: TONE_440 }],
      total: 1,
      nextOffset: null,
    });
  });
});

describe("playback tool list", () => {
  const CONTROL_TOOLS = [
    "playback_play",
    "playback_pause",
    "playback_stop",
    "playback_next",
    "playback_previous",
    "playback_seek",
  ];

  async function playbackTools(client: Client) {
    const { tools } = await client.listTools();
    return tools.filter((tool) => tool.name.startsWith("playback_"));
  }

  it("Playback read tools available in read-only mode", async () => {
    const client = await setup(["--read-only"]);
    const names = (await playbackTools(client)).map((tool) => tool.name);
    expect(names.sort()).toEqual([
      "playback_get_history",
      "playback_get_status",
    ]);
    for (const name of CONTROL_TOOLS) expect(names).not.toContain(name);
  });

  it("Playback tool annotations", async () => {
    const client = await setup();
    const hints = (readOnlyHint: boolean, idempotentHint: boolean) => ({
      readOnlyHint,
      destructiveHint: false,
      idempotentHint,
    });
    const annotations = Object.fromEntries(
      (await playbackTools(client)).map((tool) => [
        tool.name,
        {
          readOnlyHint: tool.annotations?.readOnlyHint,
          destructiveHint: tool.annotations?.destructiveHint,
          idempotentHint: tool.annotations?.idempotentHint,
        },
      ]),
    );
    expect(annotations).toStrictEqual({
      playback_get_status: hints(true, true),
      playback_get_history: hints(true, true),
      playback_pause: hints(false, true),
      playback_stop: hints(false, true),
      playback_seek: hints(false, true),
      playback_play: hints(false, false),
      playback_next: hints(false, false),
      playback_previous: hints(false, false),
    });
  });

  it("Play, stop and next descriptions warn about consume mode", async () => {
    const client = await setup();
    const descriptions = Object.fromEntries(
      (await playbackTools(client)).map((tool) => [
        tool.name,
        tool.description ?? "",
      ]),
    );
    for (const name of ["playback_play", "playback_stop", "playback_next"])
      expect(descriptions[name]).toContain("consume");
    expect(descriptions.playback_next).toContain(
      "removes the track you skip from the tracklist if it was playing or paused",
    );
    expect(descriptions.playback_stop).toContain(
      "Mopidy may remove the stopped track from the tracklist",
    );
    expect(descriptions.playback_stop).not.toContain(
      "Mopidy removes the stopped track",
    );
    expect(descriptions.playback_previous).not.toMatch(/remov/i);
  });
});

describe("readPlaybackStatus", () => {
  it("readPlaybackStatus returns the playback_get_status result", async () => {
    const client = await setup();
    scriptStatus({ state: "playing", tlTrack: tone(2), positionMs: 1356 });
    const result = await call(client, "playback_get_status");
    expect(await readPlaybackStatus(mopidyClient)).toStrictEqual(
      result.structuredContent,
    );
  });
});
