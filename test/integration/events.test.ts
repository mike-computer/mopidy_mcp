// Integration: MCP events against the dev Mopidy. Tools and the reset go
// through useServer() (a 2025-era client); events go through a second spawned
// server with a client pinned to 2026-07-28. Only `file:///music` is used.
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  collectEventNotifications,
  openEventStream,
  pollEvents,
  type PollResult,
} from "../helpers/events.js";
import { MOPIDY_URL, useServer, type AddResult } from "./helpers.js";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const TONE_440 = "file:///music/tone-440.wav";
const TONE_523 = "file:///music/tone-523.wav";
const TRACK_STARTED = "playback.track_started";
const STATE_CHANGED = "playback.state_changed";

describe("MCP events", () => {
  const server = useServer();
  let events: Client;

  beforeAll(async () => {
    events = new Client(
      { name: "integration-events", version: "0.0.0" },
      { versionNegotiation: { mode: { pin: "2026-07-28" } } },
    );
    await events.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ["--import", "tsx", "src/index.ts"],
        cwd: ROOT,
        env: { PATH: process.env.PATH ?? "", MOPIDY_URL },
        stderr: "ignore",
      }),
    );
    // Events flow only once this second process is connected to Mopidy.
    await vi.waitFor(
      async () => {
        const result = await events.callTool({
          name: "server_get_status",
          arguments: {},
        });
        const status = result.structuredContent as { connected?: boolean };
        if (status.connected !== true) throw new Error("not connected yet");
      },
      { timeout: 20_000, interval: 200 },
    );
  });

  afterAll(async () => {
    await events.close();
  });

  async function startPoll(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<string | null> {
    const first = await pollEvents(events, {
      name,
      arguments: args,
      cursor: null,
    });
    return first.cursor;
  }

  /** Polls from `cursor` until at least `count` events arrived, within 2 s. */
  async function pollUntil(
    name: string,
    cursor: string | null,
    count: number,
    args: Record<string, unknown> = {},
  ): Promise<PollResult["events"]> {
    let collected: PollResult["events"] = [];
    let next = cursor;
    await vi.waitFor(
      async () => {
        const result = await pollEvents(events, {
          name,
          arguments: args,
          cursor: next,
        });
        collected = [...collected, ...result.events];
        next = result.cursor;
        expect(collected.length).toBeGreaterThanOrEqual(count);
      },
      { timeout: 2000, interval: 100 },
    );
    // Anything more that was on its way.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const rest = await pollEvents(events, {
      name,
      arguments: args,
      cursor: next,
    });
    return [...collected, ...rest.events];
  }

  it("Track start delivered with a compact track", async () => {
    const cursor = await startPoll(TRACK_STARTED);
    await server.ok("tracklist_add", { uris: [TONE_440] });
    await server.ok("playback_play");
    const received = await pollUntil(TRACK_STARTED, cursor, 1);
    expect(received).toHaveLength(1);
    const { track } = received[0]?.data as {
      track: { tlid: unknown; uri: string; name: string; durationMs: number };
    };
    expect(track).toMatchObject({
      uri: TONE_440,
      name: "tone-440.wav",
      durationMs: 30185,
    });
    expect(typeof track.tlid).toBe("number");
  });

  it("State changes filtered by new state", async () => {
    await server.ok("tracklist_add", { uris: [TONE_440] });
    await server.ok("playback_play");
    const args = { newState: "stopped" };
    const cursor = await startPoll(STATE_CHANGED, args);
    await server.ok("playback_pause");
    await server.ok("playback_play");
    await server.ok("playback_stop");
    const received = await pollUntil(STATE_CHANGED, cursor, 1, args);
    expect(received.map((event) => event.data)).toEqual([
      { oldState: "playing", newState: "stopped" },
    ]);
  });

  it("Track change while paused is delivered as Mopidy reports it", async () => {
    const added = await server.ok<AddResult>("tracklist_add", {
      uris: [TONE_440, TONE_523],
    });
    await server.ok("playback_play");
    await server.ok("playback_pause");
    const trackCursor = await startPoll(TRACK_STARTED);
    const stateCursor = await startPoll(STATE_CHANGED);
    await server.ok("playback_next");
    const tracks = await pollUntil(TRACK_STARTED, trackCursor, 1);
    const states = await pollUntil(STATE_CHANGED, stateCursor, 2);
    expect(
      tracks.map((event) => (event.data.track as { tlid: number }).tlid),
    ).toEqual([added.added[1]?.tlid]);
    expect(states.map((event) => event.data)).toEqual([
      { oldState: "paused", newState: "playing" },
      { oldState: "playing", newState: "paused" },
    ]);
  });

  it("Push stream is confirmed before events", async () => {
    const added = await server.ok<AddResult>("tracklist_add", {
      uris: [TONE_440, TONE_523],
    });
    await server.ok("playback_play");
    const received = collectEventNotifications(events);
    received.length = 0;
    const stream = openEventStream(events, {
      name: TRACK_STARTED,
      cursor: null,
    });
    try {
      await vi.waitFor(() => {
        expect(received.map((n) => n.method)).toContain(
          "notifications/events/active",
        );
      });
      await server.ok("playback_next");
      await vi.waitFor(
        () => {
          expect(
            received.filter((n) => n.method === "notifications/events/event"),
          ).toHaveLength(1);
        },
        { timeout: 2000 },
      );
      const [active, event] = received;
      expect(active?.method).toBe("notifications/events/active");
      expect(event?.method).toBe("notifications/events/event");
      expect(
        (event?.params.data as { track: { tlid: number } }).track.tlid,
      ).toBe(added.added[1]?.tlid);
      const subscriptionId = (n: typeof active) =>
        (n?.params._meta as Record<string, unknown> | undefined)?.[
          "io.modelcontextprotocol/subscriptionId"
        ];
      expect(subscriptionId(active)).toEqual(expect.anything());
      expect(subscriptionId(event)).toEqual(subscriptionId(active));
    } finally {
      stream.cancel();
      await stream.done;
    }
  });
});
