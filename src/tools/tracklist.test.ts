import type { Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectClient } from "../../test/helpers/connect.js";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import type { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import { playlist, tlTrack } from "../../test/helpers/models.js";
import { loadConfig } from "../config.js";
import type { TlTrackModel } from "../mopidy/models.js";
import { createServer } from "../server.js";

const URL = "ws://mopidy.test:6680/mopidy/ws";
const TONE_440 = "file:///music/tone-440.wav";
const TONE_523 = "file:///music/tone-523.wav";
const TONE_659 = "file:///music/tone-659.wav";

let fake: FakeMopidy;

async function setup(
  argv: string[] = [],
  options: { callTimeoutMs?: number } = {},
): Promise<Client> {
  const created = createFakeClient({ url: URL, ...options });
  fake = created.fake;
  fake.uriSchemes = ["file", "youtube"];
  fake.goOnline();
  return connectClient(
    createServer({ client: created.client, config: loadConfig(argv, {}) }),
  );
}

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

/** `n` entries with tlids 1..n, each a distinct file URI. */
function entries(n: number): TlTrackModel[] {
  return Array.from({ length: n }, (_, i) =>
    tlTrack(i + 1, { uri: `file:///music/track-${String(i + 1)}.wav` }),
  );
}

const OPTIONS_OFF = {
  random: false,
  repeat: false,
  single: false,
  consume: false,
};

/**
 * Scripts every read `tracklist_list` makes from one tracklist: slice,
 * get_length, get_version, index, get_current_tl_track, get_eot_tlid and the
 * four option getters.
 */
function scriptTracklist(
  list: TlTrackModel[],
  state: {
    currentTlid?: number | null;
    version?: number;
    eotTlid?: number | null;
    options?: typeof OPTIONS_OFF;
  } = {},
): void {
  const current = list.find((entry) => entry.tlid === state.currentTlid);
  const options = state.options ?? OPTIONS_OFF;
  fake.respond("core.tracklist.slice", (params) => {
    const { start, end } = params as { start: number; end: number };
    return list.slice(start, end);
  });
  fake.respond("core.tracklist.get_length", list.length);
  fake.respond("core.tracklist.get_version", state.version ?? 0);
  fake.respond("core.tracklist.index", (params) => {
    const { tlid } = params as { tlid?: number };
    const target =
      tlid === undefined ? current : list.find((e) => e.tlid === tlid);
    return target === undefined ? null : list.indexOf(target);
  });
  fake.respond("core.playback.get_current_tl_track", current ?? null);
  fake.respond("core.tracklist.get_eot_tlid", state.eotTlid ?? null);
  fake.respond("core.tracklist.get_random", options.random);
  fake.respond("core.tracklist.get_repeat", options.repeat);
  fake.respond("core.tracklist.get_single", options.single);
  fake.respond("core.tracklist.get_consume", options.consume);
}

/** Scripts core.tracklist.get_version to answer `values` in turn, then the last one. */
function scriptVersions(...values: number[]): void {
  const queue = [...values];
  fake.respond("core.tracklist.get_version", () =>
    queue.length > 1 ? queue.shift() : queue[0],
  );
}

/**
 * Scripts what tracklist_add reads and sends: the add answers `added`, and the
 * post-read reports the first new entry at `position` and the new `length`.
 */
function scriptAdd(
  added: TlTrackModel[],
  { position = 0, length = added.length, versions = [7, 8] } = {},
): void {
  fake.respond("core.tracklist.add", added);
  fake.respond("core.tracklist.index", position);
  fake.respond("core.tracklist.get_length", length);
  scriptVersions(...versions);
}

const methods = () => fake.calls.map((c) => c.method);
const callsOf = (method: string) =>
  fake.calls.filter((c) => c.method === method);

beforeEach(() => {
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.useRealTimers();
  // Every Mopidy method a test reaches must be scripted (library S7).
  expect(fake.unexpectedCalls).toEqual([]);
});

describe("tracklist_list", () => {
  it("List a tracklist page", async () => {
    const client = await setup();
    scriptTracklist(
      [
        tlTrack(1, { uri: TONE_440, name: "tone-440.wav" }),
        tlTrack(2, { uri: TONE_523, name: "tone-523.wav", length: 30185 }),
        tlTrack(3, { uri: TONE_659 }),
      ],
      { currentTlid: 2, version: 7 },
    );
    const result = await call(client, "tracklist_list");
    expect(result.isError).toBeFalsy();
    expect(callsOf("core.tracklist.slice")).toEqual([
      { method: "core.tracklist.slice", params: { start: 0, end: 50 } },
    ]);
    expect(result.structuredContent).toStrictEqual({
      items: [
        { position: 0, tlid: 1, uri: TONE_440, name: "tone-440.wav" },
        {
          position: 1,
          tlid: 2,
          uri: TONE_523,
          name: "tone-523.wav",
          durationMs: 30185,
        },
        { position: 2, tlid: 3, uri: TONE_659 },
      ],
      total: 3,
      nextOffset: null,
      version: 7,
      current: { tlid: 2, position: 1 },
      nextTlid: null,
      options: OPTIONS_OFF,
    });
  });

  it("List a later page of a long tracklist", async () => {
    const client = await setup();
    scriptTracklist(entries(120));
    const result = await call(client, "tracklist_list", {
      limit: 50,
      offset: 50,
    });
    expect(callsOf("core.tracklist.slice")).toEqual([
      { method: "core.tracklist.slice", params: { start: 50, end: 100 } },
    ]);
    expect(methods()).not.toContain("core.tracklist.get_tl_tracks");
    const items = result.structuredContent?.items as { position: number }[];
    expect(items).toHaveLength(50);
    expect(items.map((item) => item.position)).toEqual(
      Array.from({ length: 50 }, (_, i) => 50 + i),
    );
    expect(result.structuredContent).toMatchObject({
      total: 120,
      nextOffset: 100,
    });
  });

  it("List an empty tracklist", async () => {
    const client = await setup();
    scriptTracklist([], { version: 3 });
    const result = await call(client, "tracklist_list");
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toStrictEqual({
      items: [],
      total: 0,
      nextOffset: null,
      version: 3,
      current: null,
      nextTlid: null,
      options: OPTIONS_OFF,
    });
  });

  it("List shows the next entry and the options", async () => {
    const client = await setup();
    scriptTracklist(entries(3), {
      currentTlid: 2,
      eotTlid: 3,
      options: { random: false, repeat: true, single: false, consume: false },
    });
    const result = await call(client, "tracklist_list");
    expect(result.structuredContent).toMatchObject({
      nextTlid: 3,
      options: { random: false, repeat: true, single: false, consume: false },
    });
  });

  it("shows no current entry when Mopidy reports no position for it", async () => {
    const client = await setup();
    scriptTracklist(entries(2), { currentTlid: 2 });
    fake.respond("core.tracklist.index", null);
    const result = await call(client, "tracklist_list");
    expect(result.structuredContent).toMatchObject({ current: null });
  });

  it("List the tracklist while Mopidy is offline", async () => {
    const client = await setup();
    fake.goOffline();
    vi.useFakeTimers();
    const pending = call(client, "tracklist_list");
    await vi.advanceTimersByTimeAsync(5000);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.text).toContain(`Mopidy is not reachable at ${URL}`);
    expect(fake.sent).toEqual([]);
  });
});

describe("tracklist_add", () => {
  it("Add URIs to the end of the tracklist", async () => {
    const client = await setup();
    scriptAdd([tlTrack(8, { uri: TONE_659 })], { position: 2, length: 3 });
    const result = await call(client, "tracklist_add", { uris: [TONE_659] });
    expect(result.isError).toBeFalsy();
    expect(callsOf("core.tracklist.add")).toEqual([
      { method: "core.tracklist.add", params: { uris: [TONE_659] } },
    ]);
    expect(callsOf("core.tracklist.index")).toEqual([
      { method: "core.tracklist.index", params: { tlid: 8 } },
    ]);
    expect(result.structuredContent).toStrictEqual({
      added: [{ tlid: 8, uri: TONE_659 }],
      addedCount: 1,
      position: 2,
      length: 3,
      version: 8,
      emptyPlaylists: [],
    });
  });

  it("Add URIs at a position", async () => {
    const client = await setup();
    scriptAdd([tlTrack(8, { uri: TONE_659 })], { position: 0, length: 3 });
    const result = await call(client, "tracklist_add", {
      uris: [TONE_659],
      position: 0,
    });
    expect(callsOf("core.tracklist.add")).toEqual([
      {
        method: "core.tracklist.add",
        params: { uris: [TONE_659], at_position: 0 },
      },
    ]);
    expect(result.structuredContent).toMatchObject({ position: 0 });
  });

  it("Add at a position past the end appends", async () => {
    const client = await setup();
    scriptAdd([tlTrack(4, { uri: TONE_659 })], { position: 3, length: 4 });
    const result = await call(client, "tracklist_add", {
      uris: [TONE_659],
      position: 999,
    });
    expect(result.isError).toBeFalsy();
    expect(callsOf("core.tracklist.add")[0]?.params).toEqual({
      uris: [TONE_659],
      at_position: 999,
    });
    expect(result.structuredContent).toMatchObject({ position: 3 });
  });

  it("Add a URI that expands to many tracks", async () => {
    const client = await setup();
    scriptAdd(entries(60), { length: 60 });
    const result = await call(client, "tracklist_add", {
      uris: ["file:///music/album"],
    });
    const added = result.structuredContent?.added as { tlid: number }[];
    expect(added).toHaveLength(50);
    expect(added.map((entry) => entry.tlid)).toEqual(
      Array.from({ length: 50 }, (_, i) => i + 1),
    );
    expect(result.structuredContent).toMatchObject({ addedCount: 60 });
  });

  it("Negative add position is rejected", async () => {
    const client = await setup();
    const result = await call(client, "tracklist_add", {
      uris: [TONE_659],
      position: -1,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("position");
    expect(fake.calls).toEqual([]);
  });

  it("Too many URIs to add", async () => {
    const client = await setup();
    const result = await call(client, "tracklist_add", {
      uris: Array.from({ length: 51 }, () => TONE_440),
    });
    expect(result.isError).toBe(true);
    expect(fake.calls).toEqual([]);
  });

  it("Add a URI whose scheme has no backend", async () => {
    const client = await setup();
    scriptAdd([]);
    const result = await call(client, "tracklist_add", {
      uris: ["spotify:track:abc"],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('"spotify:track:abc"');
    expect(result.text).toContain("Enabled URI schemes: file, youtube.");
  });

  it("Add a URI that resolves to nothing", async () => {
    const client = await setup();
    scriptAdd([]);
    const result = await call(client, "tracklist_add", {
      uris: ["file:///music/gone.wav"],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('"file:///music/gone.wav"');
    expect(result.text).toContain("library_search or library_browse");
  });

  it("Add a missing file as a placeholder entry", async () => {
    const client = await setup();
    const missing = "file:///music/missing.wav";
    scriptAdd([tlTrack(4, { uri: missing, name: "missing.wav" })]);
    const result = await call(client, "tracklist_add", { uris: [missing] });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent?.added).toStrictEqual([
      { tlid: 4, uri: missing, name: "missing.wav" },
    ]);
  });

  it("Add description warns about entries without a duration", async () => {
    const client = await setup();
    const { tools } = await client.listTools();
    const description =
      tools.find((tool) => tool.name === "tracklist_add")?.description ?? "";
    expect(description).toContain(
      "An added entry without a duration may not exist on the backend",
    );
    expect(description).toContain("may fail to play");
  });

  it("Add while Mopidy is offline", async () => {
    const client = await setup();
    fake.goOffline();
    vi.useFakeTimers();
    const pending = call(client, "tracklist_add", { uris: [TONE_659] });
    await vi.advanceTimersByTimeAsync(5000);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.text).toContain(`Mopidy is not reachable at ${URL}`);
    expect(fake.calls).toEqual([]);
  });
});

describe("tracklist_add version guard and warning", () => {
  it("Matching expected version lets an add through", async () => {
    const client = await setup();
    scriptAdd([tlTrack(8, { uri: TONE_659 })], { versions: [7, 8] });
    const result = await call(client, "tracklist_add", {
      uris: [TONE_659],
      position: 0,
      expectedVersion: 7,
    });
    expect(result.isError).toBeFalsy();
    expect(callsOf("core.tracklist.add")).toEqual([
      {
        method: "core.tracklist.add",
        params: { uris: [TONE_659], at_position: 0 },
      },
    ]);
  });

  it("Stale expected version stops an add", async () => {
    const client = await setup();
    scriptAdd([tlTrack(8, { uri: TONE_659 })], { versions: [8] });
    const result = await call(client, "tracklist_add", {
      uris: [TONE_659],
      position: 0,
      expectedVersion: 7,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("version 7");
    expect(result.text).toContain("version 8");
    expect(result.text).toContain("tracklist_list");
    expect(methods()).not.toContain("core.tracklist.add");
  });

  it("Concurrent change during an add is reported", async () => {
    const client = await setup();
    scriptAdd([tlTrack(8, { uri: TONE_659 })], { versions: [7, 9] });
    const result = await call(client, "tracklist_add", { uris: [TONE_659] });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ version: 9 });
    const warning = result.structuredContent?.warning as string;
    expect(warning).toContain("7");
    expect(warning).toContain("9");
    expect(warning).toContain("tracklist_list");
    expect(warning).toBe(
      "The tracklist version went from 7 to 9, not 8: another client (or consume mode) also changed the tracklist during this call. Call tracklist_list before you use positions again.",
    );
  });

  it("add without a concurrent change has no warning", async () => {
    const client = await setup();
    scriptAdd([tlTrack(8, { uri: TONE_659 })], { versions: [7, 8] });
    const result = await call(client, "tracklist_add", { uris: [TONE_659] });
    expect(result.structuredContent).toMatchObject({ version: 8 });
    expect(result.structuredContent).not.toHaveProperty("warning");
  });
});

describe("tracklist_add on a full tracklist", () => {
  it("Add to a full tracklist", async () => {
    const client = await setup();
    scriptAdd([tlTrack(8, { uri: TONE_659 })]);
    fake.failOn("core.tracklist.add", "Application error", {
      type: "TracklistFull",
      message: "Tracklist may contain at most 10000 tracks.",
    });
    const result = await call(client, "tracklist_add", { uris: [TONE_659] });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^Cannot add to the tracklist:/);
    expect(result.text).toContain("the tracklist is full");
    expect(result.text).toContain("some of the tracks may have been added");
    expect(result.text).toContain("tracklist_remove");
    expect(result.text).toContain("tracklist_clear");
    expect(callsOf("core.tracklist.add")).toHaveLength(1);
  });

  it("Another Mopidy error mentioning a full tracklist is not mistaken for it", async () => {
    const client = await setup();
    scriptAdd([tlTrack(8, { uri: TONE_659 })]);
    fake.failOn("core.tracklist.add", "Application error", {
      type: "ValidationError",
      message: "TracklistFull: not really",
    });
    const result = await call(client, "tracklist_add", { uris: [TONE_659] });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("ValidationError: TracklistFull: not really");
    expect(result.text).not.toContain("tracklist_clear");
  });
});

describe("tracklist_add with stored playlists", () => {
  /** Scripts core.playlists.lookup from a map of playlist URI to track URIs. */
  function scriptPlaylists(playlists: Record<string, string[]>): void {
    fake.respond("core.playlists.lookup", (params) => {
      const { uri } = params as { uri: string };
      const tracks = playlists[uri];
      return tracks === undefined ? null : playlist(uri, tracks);
    });
  }

  const addedUris = () =>
    callsOf("core.tracklist.add").map(
      (c) => (c.params as { uris: string[] }).uris,
    );

  it("Add a stored playlist", async () => {
    const client = await setup();
    scriptPlaylists({ "m3u:mix.m3u8": [TONE_440, TONE_659] });
    scriptAdd(
      [
        tlTrack(1, { uri: TONE_523 }),
        tlTrack(2, { uri: TONE_440 }),
        tlTrack(3, { uri: TONE_659 }),
      ],
      { length: 3 },
    );
    const result = await call(client, "tracklist_add", {
      uris: [TONE_523, "m3u:mix.m3u8"],
    });
    expect(result.isError).toBeFalsy();
    expect(addedUris()).toEqual([[TONE_523, TONE_440, TONE_659]]);
    expect(result.structuredContent).toMatchObject({
      addedCount: 3,
      emptyPlaylists: [],
    });
  });

  it("Add a playlist URI that no playlist backend knows", async () => {
    const client = await setup();
    fake.uriSchemes = ["file", "m3u", "youtube"];
    scriptPlaylists({});
    scriptAdd([]);
    const result = await call(client, "tracklist_add", {
      uris: ["m3u:gone.m3u8"],
    });
    expect(addedUris()).toEqual([["m3u:gone.m3u8"]]);
    expect(result.isError).toBe(true);
    expect(result.text).toContain('"m3u:gone.m3u8"');
  });

  it("Add a track URI whose scheme also stores playlists", async () => {
    const client = await setup();
    fake.playlistUriSchemes = ["m3u", "spotify"];
    fake.uriSchemes = ["file", "m3u", "spotify"];
    scriptPlaylists({});
    scriptAdd([tlTrack(5, { uri: "spotify:track:abc" })]);
    const result = await call(client, "tracklist_add", {
      uris: ["spotify:track:abc"],
    });
    expect(addedUris()).toEqual([["spotify:track:abc"]]);
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent?.added).toEqual([
      { tlid: 5, uri: "spotify:track:abc" },
    ]);
  });

  it("Add an empty stored playlist", async () => {
    const client = await setup();
    scriptPlaylists({ "m3u:empty.m3u8": [] });
    scriptAdd([]);
    const result = await call(client, "tracklist_add", {
      uris: ["m3u:empty.m3u8"],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('"m3u:empty.m3u8" is an empty playlist');
    expect(methods()).not.toContain("core.tracklist.add");
    expect(methods()).not.toContain("core.tracklist.get_version");
  });

  it("Add an empty stored playlist together with a track", async () => {
    const client = await setup();
    scriptPlaylists({ "m3u:empty.m3u8": [] });
    scriptAdd([tlTrack(1, { uri: TONE_440 })]);
    const result = await call(client, "tracklist_add", {
      uris: ["m3u:empty.m3u8", TONE_440],
    });
    expect(result.isError).toBeFalsy();
    expect(addedUris()).toEqual([[TONE_440]]);
    expect(result.structuredContent).toMatchObject({
      addedCount: 1,
      emptyPlaylists: ["m3u:empty.m3u8"],
    });
  });

  it("Add without a stored-playlist URI looks up no playlist", async () => {
    const client = await setup();
    scriptPlaylists({});
    scriptAdd([tlTrack(1, { uri: TONE_440 })]);
    await call(client, "tracklist_add", { uris: [TONE_440] });
    expect(methods()).toContain("core.playlists.get_uri_schemes");
    expect(methods()).not.toContain("core.playlists.lookup");
  });

  it("checks the schemes of the expanded URIs when the add adds nothing", async () => {
    const client = await setup();
    scriptPlaylists({ "m3u:spotify.m3u8": ["spotify:track:abc"] });
    scriptAdd([]);
    const result = await call(client, "tracklist_add", {
      uris: ["m3u:spotify.m3u8"],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('"spotify:track:abc"');
    expect(result.text).toContain("Enabled URI schemes: file, youtube.");
  });
});
