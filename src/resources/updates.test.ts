import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import type { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import { loadConfig } from "../config.js";
import { ALL_RESOURCES } from "../server.js";
import { selectResources } from "./registry.js";
import { ResourceUpdates, UPDATE_WINDOW_MS } from "./updates.js";

const PLAYBACK = "mopidy://playback";
const TRACKLIST = "mopidy://tracklist";
const MIXER = "mopidy://mixer";
const PLAYLISTS = "mopidy://playlists";

let fake: FakeMopidy;
let updates: ResourceUpdates;
/** Notifications a listener received, with the fake time since `start`. */
let received: { uri: string; atMs: number }[];
let start: number;

/**
 * A connected client with ResourceUpdates for the configuration, and one
 * listener standing in for a client subscribed to every enabled resource.
 * The notifications of going online are flushed and cleared.
 */
async function setup(argv: string[] = []): Promise<void> {
  const created = createFakeClient();
  fake = created.fake;
  updates = new ResourceUpdates(
    created.client,
    selectResources(ALL_RESOURCES, loadConfig(argv, {})),
  );
  received = [];
  updates.subscribe((uri) => {
    received.push({ uri, atMs: Date.now() - start });
  });
  fake.goOnline();
  await vi.advanceTimersByTimeAsync(UPDATE_WINDOW_MS);
  received.length = 0;
  start = Date.now();
}

const urisReceived = () => received.map((update) => update.uri).sort();

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  updates.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("coalescing", () => {
  it("A burst of Mopidy events sends one notification per resource", async () => {
    await setup();

    for (let i = 0; i < 10; i += 1) {
      fake.emitEvent("seeked", { time_position: i * 1000 });
      await vi.advanceTimersByTimeAsync(10);
    }
    await vi.advanceTimersByTimeAsync(1000);

    expect(received).toEqual([{ uri: PLAYBACK, atMs: 250 }]);
  });

  it("Rapid seeks are rate-limited", async () => {
    await setup();

    for (let at = 0; at <= 950; at += 50) {
      fake.emitEvent("seeked", { time_position: at });
      await vi.advanceTimersByTimeAsync(50);
    }
    await vi.advanceTimersByTimeAsync(1000);

    expect(received).toEqual([
      { uri: PLAYBACK, atMs: 250 },
      { uri: PLAYBACK, atMs: 500 },
      { uri: PLAYBACK, atMs: 750 },
      { uri: PLAYBACK, atMs: 1000 },
    ]);
  });
});

describe("playback resource events", () => {
  it("Seek notifies only the playback resource", async () => {
    await setup();

    fake.emitEvent("seeked", { time_position: 10000 });
    await vi.advanceTimersByTimeAsync(1000);

    expect(urisReceived()).toEqual([PLAYBACK]);
    expect([TRACKLIST, MIXER, PLAYLISTS]).not.toContain(received[0]?.uri);
  });
});
