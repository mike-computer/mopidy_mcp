import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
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

const ALL_EVENTS = [
  "mute_changed",
  "options_changed",
  "playback_state_changed",
  "playlist_changed",
  "playlist_deleted",
  "playlists_loaded",
  "seeked",
  "stream_title_changed",
  "track_playback_ended",
  "track_playback_paused",
  "track_playback_resumed",
  "track_playback_started",
  "tracklist_changed",
  "volume_changed",
];

/** A TlTrack as Mopidy 4 sends it in event payloads (design.md E4: "model", not "__model__"). */
const TL_TRACK = {
  model: "TlTrack",
  tlid: 1559,
  track: {
    model: "Track",
    uri: "file:///music/tone-440.wav",
    name: "tone-440.wav",
    length: 30185,
  },
};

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

let stderr: MockInstance<typeof process.stderr.write>;

beforeEach(() => {
  vi.useFakeTimers();
  stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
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

describe("playback resource events (continued)", () => {
  it("Stream title change notifies the playback resource", async () => {
    await setup();

    fake.emitEvent("stream_title_changed", { title: "Artist - Live Song" });
    await vi.advanceTimersByTimeAsync(1000);

    expect(urisReceived()).toEqual([PLAYBACK]);
  });

  it("Playback position advancing sends no notification", async () => {
    await setup();
    fake.emitEvent("playback_state_changed", {
      old_state: "stopped",
      new_state: "playing",
    });
    await vi.advanceTimersByTimeAsync(UPDATE_WINDOW_MS);
    received.length = 0;

    await vi.advanceTimersByTimeAsync(10_000);

    expect(received).toEqual([]);
  });
});

describe("tracklist resource events", () => {
  it("Track change notifies the playback and tracklist resources", async () => {
    await setup();

    fake.emitEvent("track_playback_ended", {
      tl_track: TL_TRACK,
      time_position: 30185,
    });
    await vi.advanceTimersByTimeAsync(2);
    fake.emitEvent("playback_state_changed", {
      old_state: "playing",
      new_state: "playing",
    });
    await vi.advanceTimersByTimeAsync(2);
    fake.emitEvent("track_playback_started", {
      tl_track: { ...TL_TRACK, tlid: 1560 },
    });
    await vi.advanceTimersByTimeAsync(1000);

    expect(urisReceived()).toEqual([PLAYBACK, TRACKLIST]);
  });

  it("Tracklist edit notifies the tracklist and playback resources", async () => {
    await setup();

    fake.emitEvent("tracklist_changed");
    await vi.advanceTimersByTimeAsync(1000);

    expect(urisReceived()).toEqual([PLAYBACK, TRACKLIST]);
  });

  it("Options change notifies only the tracklist resource", async () => {
    await setup();

    fake.emitEvent("options_changed");
    await vi.advanceTimersByTimeAsync(1000);

    expect(urisReceived()).toEqual([TRACKLIST]);
  });
});

describe("mixer resource events", () => {
  it("Volume change notifies the mixer resource", async () => {
    await setup();

    fake.emitEvent("volume_changed", { volume: 40 });
    await vi.advanceTimersByTimeAsync(1000);

    expect(urisReceived()).toEqual([MIXER]);
  });
});

describe("playlists resource events", () => {
  it("Playlist change notifies only the playlists resource", async () => {
    await setup();

    fake.emitEvent("playlist_changed", {
      playlist: { model: "Playlist", uri: "m3u:Road.m3u8", name: "Road" },
    });
    await vi.advanceTimersByTimeAsync(1000);
    fake.emitEvent("playlist_deleted", { uri: "m3u:Road.m3u8" });
    await vi.advanceTimersByTimeAsync(1000);
    fake.emitEvent("playlists_loaded");
    await vi.advanceTimersByTimeAsync(1000);

    expect(urisReceived()).toEqual([PLAYLISTS, PLAYLISTS, PLAYLISTS]);
  });
});

describe("ignored events", () => {
  it("Unknown Mopidy event is ignored", async () => {
    await setup();
    stderr.mockClear();

    fake.emitEvent("audio_format_changed", { format: "S16LE" });
    await vi.advanceTimersByTimeAsync(1000);

    expect(received).toEqual([]);
    expect(stderr).not.toHaveBeenCalled();
    fake.emitEvent("seeked", { time_position: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(urisReceived()).toEqual([PLAYBACK]);
  });

  it("Events of a disabled toolset send no notification", async () => {
    await setup(["--toolsets", "mixer"]);

    fake.emitEvent("track_playback_started", { tl_track: TL_TRACK });
    fake.emitEvent("tracklist_changed");
    await vi.advanceTimersByTimeAsync(1000);

    expect(received).toEqual([]);
  });

  it("Events cause no Mopidy requests", async () => {
    await setup();

    for (const name of ALL_EVENTS) fake.emitEvent(name);
    await vi.advanceTimersByTimeAsync(UPDATE_WINDOW_MS);

    expect(urisReceived()).toEqual([MIXER, PLAYBACK, PLAYLISTS, TRACKLIST]);
    expect(fake.sent).toEqual([]);
  });
});
