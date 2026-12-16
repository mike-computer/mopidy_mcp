import type { Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectClient } from "../../test/helpers/connect.js";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import type { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import { playlist, tlTrack } from "../../test/helpers/models.js";
import { loadConfig } from "../config.js";
import type { TlTrackModel } from "../mopidy/models.js";
import type { MopidyClient } from "../mopidy/client.js";
import { createServer } from "../server.js";
import { readTracklistPage, TRACKLIST_PAGE } from "./tracklist.js";

const URL = "ws://mopidy.test:6680/mopidy/ws";
const TONE_440 = "file:///music/tone-440.wav";
const TONE_523 = "file:///music/tone-523.wav";
const TONE_659 = "file:///music/tone-659.wav";

let fake: FakeMopidy;
let mopidyClient: MopidyClient;

async function setup(
  argv: string[] = [],
  options: { callTimeoutMs?: number } = {},
): Promise<Client> {
  const created = createFakeClient({ url: URL, ...options });
  fake = created.fake;
  mopidyClient = created.client;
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

describe("tracklist_remove", () => {
  /** Scripts core.tracklist.remove to remove the matching entries of `list`. */
  function scriptRemove(list: TlTrackModel[], versions = [7, 8]): void {
    fake.respond("core.tracklist.remove", (params) => {
      const { criteria } = params as {
        criteria: { tlid?: number[]; uri?: string[] };
      };
      return list.filter(
        (entry) =>
          (criteria.tlid?.includes(entry.tlid) ?? true) &&
          (criteria.uri?.includes(entry.track.uri) ?? true),
      );
    });
    scriptVersions(...versions);
  }

  it("Remove entries by tlid", async () => {
    const client = await setup();
    scriptRemove(entries(3));
    const result = await call(client, "tracklist_remove", { tlids: [1, 3] });
    expect(callsOf("core.tracklist.remove")).toEqual([
      {
        method: "core.tracklist.remove",
        params: { criteria: { tlid: [1, 3] } },
      },
    ]);
    expect(result.structuredContent).toStrictEqual({
      removed: [
        { tlid: 1, uri: "file:///music/track-1.wav" },
        { tlid: 3, uri: "file:///music/track-3.wav" },
      ],
      removedCount: 2,
      notFound: [],
      version: 8,
    });
  });

  it("Remove every entry of a URI", async () => {
    const client = await setup();
    scriptRemove([
      tlTrack(1, { uri: TONE_440 }),
      tlTrack(2, { uri: TONE_523 }),
      tlTrack(4, { uri: TONE_440 }),
    ]);
    const result = await call(client, "tracklist_remove", {
      uris: [TONE_440],
    });
    expect(callsOf("core.tracklist.remove")).toEqual([
      {
        method: "core.tracklist.remove",
        params: { criteria: { uri: [TONE_440] } },
      },
    ]);
    expect(result.structuredContent).toMatchObject({
      removedCount: 2,
      notFound: [],
    });
  });

  it("Remove with some tlids not in the tracklist", async () => {
    const client = await setup();
    scriptRemove(entries(1));
    const result = await call(client, "tracklist_remove", {
      tlids: [1, 9999],
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      removed: [{ tlid: 1 }],
      notFound: [9999],
    });
  });

  it("reports URIs that matched no entry in notFound", async () => {
    const client = await setup();
    scriptRemove([tlTrack(1, { uri: TONE_440 })]);
    const result = await call(client, "tracklist_remove", {
      uris: [TONE_523, TONE_440],
    });
    expect(result.structuredContent).toMatchObject({ notFound: [TONE_523] });
  });

  it("Remove entries that are not in the tracklist", async () => {
    const client = await setup();
    scriptRemove(entries(3));
    const result = await call(client, "tracklist_remove", { tlids: [9999] });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^Cannot remove from the tracklist:/);
    expect(result.text).toContain("tlid 9999");
    expect(result.text).toContain("may already have been removed");
    expect(result.text).toContain("tracklist_list");
  });

  it("names each missing tlid once when the input repeats it", async () => {
    const client = await setup();
    scriptRemove(entries(3));
    const result = await call(client, "tracklist_remove", {
      tlids: [9999, 9999],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("matches tlid 9999;");
    expect(result.text).not.toContain("tlid 9999, tlid 9999");
  });

  it("Long item lists in precondition messages are truncated", async () => {
    const client = await setup();
    scriptRemove(entries(3));
    const result = await call(client, "tracklist_remove", {
      tlids: [101, 102, 103, 104, 105, 106, 107, 108],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      "tlid 101, tlid 102, tlid 103, tlid 104, tlid 105 and 3 more",
    );
    expect(result.text).not.toContain("tlid 106");
  });

  it.each([
    ["both", { tlids: [1], uris: [TONE_440] }],
    ["neither", {}],
  ])(
    "Remove requires exactly one of tlids or uris (%s)",
    async (_name, args) => {
      const client = await setup();
      const result = await call(client, "tracklist_remove", args);
      expect(result.isError).toBe(true);
      expect(result.text).toContain("Provide exactly one of tlids or uris.");
      expect(fake.calls).toEqual([]);
    },
  );

  it.each([[{ tlids: [] }], [{ uris: [] }]])(
    "Remove never sends empty criteria: %j",
    async (args) => {
      const client = await setup();
      const result = await call(client, "tracklist_remove", args);
      expect(result.isError).toBe(true);
      expect(fake.calls).toEqual([]);
    },
  );

  it("No warning when only this call changed the tracklist", async () => {
    const client = await setup();
    scriptRemove(entries(3), [7, 8]);
    const result = await call(client, "tracklist_remove", { tlids: [1] });
    expect(result.structuredContent).toMatchObject({ version: 8 });
    expect(result.structuredContent).not.toHaveProperty("warning");
  });

  it("reports a concurrent change during a remove", async () => {
    const client = await setup();
    scriptRemove(entries(3), [7, 10]);
    const result = await call(client, "tracklist_remove", { tlids: [1] });
    expect(result.structuredContent?.warning).toContain("from 7 to 10");
  });

  it("Remove times out", async () => {
    const client = await setup([], { callTimeoutMs: 1000 });
    scriptRemove(entries(3));
    // Hang the request that follows the pre-read: the remove itself.
    let preRead = true;
    fake.respond("core.tracklist.get_version", () => {
      if (preRead) fake.hangNext();
      preRead = false;
      return 7;
    });
    vi.useFakeTimers();
    const pending = call(client, "tracklist_remove", { tlids: [1] });
    await vi.advanceTimersByTimeAsync(1000);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.text).toContain("may still have been applied");
    expect(callsOf("core.tracklist.remove")).toHaveLength(1);
  });
});

/** The description of a listed tool. */
async function descriptionOf(client: Client, name: string): Promise<string> {
  const { tools } = await client.listTools();
  return tools.find((tool) => tool.name === name)?.description ?? "";
}

describe("tracklist_clear", () => {
  it("Clear the tracklist", async () => {
    const client = await setup();
    fake.respond("core.tracklist.get_length", 3);
    fake.respond("core.tracklist.clear", null);
    scriptVersions(7, 8);
    const result = await call(client, "tracklist_clear");
    expect(result.isError).toBeFalsy();
    expect(callsOf("core.tracklist.clear")).toEqual([
      { method: "core.tracklist.clear", params: undefined },
    ]);
    expect(result.structuredContent).toStrictEqual({
      removedCount: 3,
      version: 8,
    });
  });

  it("Clear an empty tracklist", async () => {
    const client = await setup();
    fake.respond("core.tracklist.get_length", 0);
    fake.respond("core.tracklist.clear", null);
    scriptVersions(7, 8);
    const result = await call(client, "tracklist_clear");
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ removedCount: 0 });
  });

  it("reports a concurrent change during a clear", async () => {
    const client = await setup();
    fake.respond("core.tracklist.get_length", 3);
    fake.respond("core.tracklist.clear", null);
    scriptVersions(7, 9);
    const result = await call(client, "tracklist_clear");
    expect(result.structuredContent?.warning).toContain("from 7 to 9");
  });

  it("Clear description warns that playback stops", async () => {
    const client = await setup();
    expect(await descriptionOf(client, "tracklist_clear")).toContain(
      "This also stops playback.",
    );
  });
});

/** Scripts the pre-read length, the version sequence and `method` answering null. */
function scriptReorder(method: string, length: number, versions = [7, 8]) {
  fake.respond("core.tracklist.get_length", length);
  fake.respond(method, null);
  scriptVersions(...versions);
}

describe("tracklist_move", () => {
  const MOVE = "core.tracklist.move";

  it.each([
    [
      "Move one entry to the top",
      { fromPosition: 3, toPosition: 0 },
      { start: 3, end: 4, to_position: 0 },
      { position: 0, count: 1 },
    ],
    [
      "Move a block of entries",
      { fromPosition: 0, count: 2, toPosition: 3 },
      { start: 0, end: 2, to_position: 3 },
      { position: 3, count: 2 },
    ],
    [
      "Move to the end of the tracklist",
      { fromPosition: 0, toPosition: 5 },
      { start: 0, end: 1, to_position: 5 },
      { position: 4, count: 1 },
    ],
    [
      "Move to a position past the end",
      { fromPosition: 0, toPosition: 99 },
      { start: 0, end: 1, to_position: 5 },
      { position: 4, count: 1 },
    ],
  ])("%s", async (_title, args, sent, expected) => {
    const client = await setup();
    scriptReorder(MOVE, 5);
    const result = await call(client, "tracklist_move", args);
    expect(result.isError).toBeFalsy();
    expect(callsOf(MOVE)).toEqual([{ method: MOVE, params: sent }]);
    expect(result.structuredContent).toStrictEqual({
      ...expected,
      version: 8,
    });
  });

  it("Move description explains positions past the end", async () => {
    const client = await setup();
    expect(await descriptionOf(client, "tracklist_move")).toContain(
      "a toPosition past the end moves the entries to the end",
    );
  });

  it("Move a range past the end", async () => {
    const client = await setup();
    scriptReorder(MOVE, 5);
    const result = await call(client, "tracklist_move", {
      fromPosition: 4,
      count: 2,
      toPosition: 0,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("the tracklist has 5 entries");
    expect(result.text).toContain("tracklist_list");
    expect(methods()).not.toContain(MOVE);
  });

  it("Move in an empty tracklist", async () => {
    const client = await setup();
    scriptReorder(MOVE, 0);
    const result = await call(client, "tracklist_move", {
      fromPosition: 0,
      toPosition: 0,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("the tracklist is empty");
    expect(result.text).toContain("tracklist_add");
    expect(methods()).not.toContain(MOVE);
  });

  it("Mopidy rejects a move after a concurrent change", async () => {
    const client = await setup();
    scriptReorder(MOVE, 5);
    fake.failOn(MOVE, "Application error", {
      type: "AssertionError",
      message: "end can not be larger than tracklist length",
    });
    const result = await call(client, "tracklist_move", {
      fromPosition: 4,
      toPosition: 0,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      "end can not be larger than tracklist length",
    );
    expect(callsOf(MOVE)).toHaveLength(1);
  });

  it("Stale expected version stops a move", async () => {
    const client = await setup();
    scriptReorder(MOVE, 5, [8]);
    const result = await call(client, "tracklist_move", {
      fromPosition: 0,
      toPosition: 1,
      expectedVersion: 7,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("version 7");
    expect(result.text).toContain("version 8");
    expect(result.text).toContain("tracklist_list");
    expect(methods()).not.toContain(MOVE);
  });

  it("Concurrent change during a move is reported", async () => {
    const client = await setup();
    scriptReorder(MOVE, 5, [7, 9]);
    const result = await call(client, "tracklist_move", {
      fromPosition: 3,
      toPosition: 0,
    });
    expect(result.isError).toBeFalsy();
    const warning = result.structuredContent?.warning as string;
    expect(warning).toContain("7");
    expect(warning).toContain("9");
  });
});

describe("tracklist_shuffle", () => {
  const SHUFFLE = "core.tracklist.shuffle";

  it.each([
    ["Shuffle the whole tracklist", {}, { start: 0 }, 5],
    ["Shuffle the upcoming entries", { fromPosition: 2 }, { start: 2 }, 3],
    ["Shuffle a range", { fromPosition: 1, count: 3 }, { start: 1, end: 4 }, 3],
  ])("%s", async (_title, args, sent, shuffledCount) => {
    const client = await setup();
    scriptReorder(SHUFFLE, 5);
    const result = await call(client, "tracklist_shuffle", args);
    expect(result.isError).toBeFalsy();
    expect(callsOf(SHUFFLE)).toStrictEqual([{ method: SHUFFLE, params: sent }]);
    expect(result.structuredContent).toStrictEqual({
      shuffledCount,
      version: 8,
    });
  });

  it.each([
    ["Shuffle a range past the end", { fromPosition: 3, count: 5 }],
    ["Shuffle starting past the end", { fromPosition: 5 }],
  ])("%s", async (_title, args) => {
    const client = await setup();
    scriptReorder(SHUFFLE, 5);
    const result = await call(client, "tracklist_shuffle", args);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("the tracklist has 5 entries");
    expect(methods()).not.toContain(SHUFFLE);
  });

  it("Shuffle an empty tracklist", async () => {
    const client = await setup();
    scriptReorder(SHUFFLE, 0);
    const result = await call(client, "tracklist_shuffle");
    expect(result.isError).toBe(true);
    expect(result.text).toContain("the tracklist is empty");
    expect(result.text).toContain("tracklist_add");
    expect(methods()).not.toContain(SHUFFLE);
  });

  it("Precondition failure message names the operation, the reason and a next step", async () => {
    const client = await setup();
    scriptReorder(SHUFFLE, 0);
    const result = await call(client, "tracklist_shuffle");
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "Cannot shuffle the tracklist: the tracklist is empty. Add tracks with tracklist_add first.",
    );
  });

  it("Stale expected version stops a shuffle", async () => {
    const client = await setup();
    scriptReorder(SHUFFLE, 5, [8]);
    const result = await call(client, "tracklist_shuffle", {
      expectedVersion: 7,
    });
    expect(result.isError).toBe(true);
    expect(methods()).not.toContain(SHUFFLE);
  });

  it("reports a concurrent change during a shuffle", async () => {
    const client = await setup();
    scriptReorder(SHUFFLE, 5, [7, 9]);
    const result = await call(client, "tracklist_shuffle");
    expect(result.structuredContent?.warning).toContain("from 7 to 9");
  });

  it("Shuffle description points to random mode", async () => {
    const client = await setup();
    const description = await descriptionOf(client, "tracklist_shuffle");
    expect(description).toContain("Shuffle the Mopidy tracklist once");
    expect(description).toContain(
      "To play in random order without reordering the tracklist, use tracklist_set_options with random instead.",
    );
  });
});

describe("tracklist_set_options", () => {
  function scriptOptions(options: typeof OPTIONS_OFF): void {
    for (const [name, value] of Object.entries(options)) {
      fake.respond(`core.tracklist.get_${name}`, value);
      fake.respond(`core.tracklist.set_${name}`, null);
    }
  }

  const setters = () =>
    fake.calls.filter((c) => c.method.startsWith("core.tracklist.set_"));

  it("Set repeat and single to repeat the current track", async () => {
    const client = await setup();
    scriptOptions(OPTIONS_OFF);
    const result = await call(client, "tracklist_set_options", {
      repeat: true,
      single: true,
    });
    expect(result.isError).toBeFalsy();
    expect(setters()).toEqual([
      { method: "core.tracklist.set_repeat", params: { value: true } },
      { method: "core.tracklist.set_single", params: { value: true } },
    ]);
    expect(result.structuredContent).toStrictEqual({
      random: false,
      repeat: true,
      single: true,
      consume: false,
      changed: ["repeat", "single"],
    });
  });

  it("Setting an option to its current value sends nothing", async () => {
    const client = await setup();
    scriptOptions({ ...OPTIONS_OFF, random: true });
    const result = await call(client, "tracklist_set_options", {
      random: true,
    });
    expect(methods()).not.toContain("core.tracklist.set_random");
    expect(setters()).toEqual([]);
    expect(result.structuredContent).toMatchObject({
      random: true,
      changed: [],
    });
  });

  it("Set options without any option", async () => {
    const client = await setup();
    const result = await call(client, "tracklist_set_options");
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      "Provide at least one of random, repeat, single, consume.",
    );
    expect(fake.calls).toEqual([]);
  });

  it("Options description explains each mode", async () => {
    const client = await setup();
    const description = await descriptionOf(client, "tracklist_set_options");
    expect(description).toContain(
      "consume (remove each track from the tracklist once played)",
    );
    expect(description).toContain("repeat + single repeats the current track");
  });
});

describe("tracklist tool list", () => {
  it("Tracklist tool annotations", async () => {
    const client = await setup();
    const { tools } = await client.listTools();
    const hints = Object.fromEntries(
      tools
        .filter((tool) => tool.name.startsWith("tracklist_"))
        .map((tool) => [
          tool.name,
          [
            tool.annotations?.readOnlyHint,
            tool.annotations?.destructiveHint,
            tool.annotations?.idempotentHint,
          ],
        ]),
    );
    expect(hints).toStrictEqual({
      tracklist_list: [true, false, true],
      tracklist_add: [false, false, false],
      tracklist_remove: [false, true, true],
      tracklist_clear: [false, true, true],
      tracklist_move: [false, false, false],
      tracklist_shuffle: [false, true, false],
      tracklist_set_options: [false, false, true],
    });
  });

  it("Only tracklist_list in read-only mode", async () => {
    const client = await setup(["--read-only"]);
    const { tools } = await client.listTools();
    expect(
      tools
        .map((tool) => tool.name)
        .filter((name) => name.startsWith("tracklist_")),
    ).toEqual(["tracklist_list"]);
  });
});

describe("readTracklistPage", () => {
  it("readTracklistPage returns the tracklist_list result", async () => {
    const client = await setup();
    scriptTracklist(entries(120), { currentTlid: 3, version: 9 });
    const result = await call(client, "tracklist_list");
    expect(
      await readTracklistPage(mopidyClient, {
        limit: TRACKLIST_PAGE.defaultLimit,
        offset: 0,
      }),
    ).toStrictEqual(result.structuredContent);
  });
});
