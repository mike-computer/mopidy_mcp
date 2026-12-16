import type { Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectClient } from "../../test/helpers/connect.js";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import type { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import {
  album,
  artist,
  playlist,
  ref,
  tlTrack,
  track,
} from "../../test/helpers/models.js";
import type { PlaylistModel, TrackModel } from "../mopidy/models.js";
import { loadConfig } from "../config.js";
import type { MopidyClient } from "../mopidy/client.js";
import { createServer } from "../server.js";
import { PLAYLISTS_PAGE, readPlaylistsPage } from "./playlists.js";

const URL = "ws://mopidy.test:6680/mopidy/ws";

let fake: FakeMopidy;
let mopidyClient: MopidyClient;

async function setup(
  argv: string[] = [],
  options: { callTimeoutMs?: number } = {},
): Promise<Client> {
  const created = createFakeClient({ url: URL, ...options });
  fake = created.fake;
  mopidyClient = created.client;
  fake.uriSchemes = ["file", "m3u", "youtube"];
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

const methods = () => fake.calls.map((c) => c.method);

beforeEach(() => {
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.useRealTimers();
  // Every Mopidy method a test reaches must be scripted (library S7).
  expect(fake.unexpectedCalls).toEqual([]);
});

describe("playlists_list", () => {
  it("List playlists of all backends", async () => {
    const client = await setup();
    fake.respond("core.playlists.as_list", [
      ref("m3u:Road%20trip.m3u8", "Road trip", "playlist"),
      ref("m3u:Focus.m3u8", "Focus", "playlist"),
    ]);
    const result = await call(client, "playlists_list");
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toStrictEqual({
      items: [
        { uri: "m3u:Road%20trip.m3u8", name: "Road trip", type: "playlist" },
        { uri: "m3u:Focus.m3u8", name: "Focus", type: "playlist" },
      ],
      total: 2,
      nextOffset: null,
      uriSchemes: ["m3u"],
    });
  });

  it("No playlists", async () => {
    const client = await setup();
    fake.respond("core.playlists.as_list", []);
    const result = await call(client, "playlists_list");
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ items: [], total: 0 });
  });

  it("Playlist list is paginated", async () => {
    const client = await setup();
    fake.respond(
      "core.playlists.as_list",
      Array.from({ length: 60 }, (_, i) =>
        ref(`m3u:p${String(i)}.m3u8`, `p${String(i)}`, "playlist"),
      ),
    );
    const result = await call(client, "playlists_list");
    const items = result.structuredContent?.items as { uri: string }[];
    expect(items).toHaveLength(50);
    expect(items[0]?.uri).toBe("m3u:p0.m3u8");
    expect(result.structuredContent).toMatchObject({
      total: 60,
      nextOffset: 50,
    });
  });

  it("describes list entries as stored playlists for playlists_get, not library_lookup", async () => {
    const client = await setup();
    const { tools } = await client.listTools();
    const schema = tools.find((tool) => tool.name === "playlists_list")
      ?.outputSchema as {
      properties: {
        items: { items: { properties: { type: { description: string } } } };
      };
    };
    const description =
      schema.properties.items.items.properties.type.description;
    expect(description).toContain("playlists_get");
    expect(description).not.toContain("library_lookup");
  });

  it("List playlists while Mopidy is offline", async () => {
    const client = await setup();
    fake.goOffline();
    vi.useFakeTimers();
    const pending = call(client, "playlists_list");
    await vi.advanceTimersByTimeAsync(5000);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.text).toContain(`Mopidy is not reachable at ${URL}`);
    expect(methods()).toEqual([]);
  });
});

const ROAD_TRIP = "m3u:Road%20trip.m3u8";
const GONE = "m3u:Gone.m3u8";

/** A stored playlist named `name` whose tracks have only a URI and a name. */
function stored(
  uri: string,
  name: string,
  trackNames: string[],
): PlaylistModel {
  return {
    ...playlist(uri, []),
    name,
    tracks: trackNames.map((trackName) =>
      track({ uri: `file:///music/${trackName}`, name: trackName }),
    ),
  };
}

/** Scripts core.playlists.lookup to answer per URI; unknown URIs get null. */
function scriptLookup(playlists: Record<string, PlaylistModel>): void {
  fake.respond("core.playlists.lookup", (params) => {
    const found = playlists[(params as { uri: string }).uri];
    return found === undefined ? null : structuredClone(found);
  });
}

describe("playlists_get", () => {
  it("View a playlist's tracks", async () => {
    const client = await setup();
    scriptLookup({
      [ROAD_TRIP]: stored(ROAD_TRIP, "Road trip", ["a.wav", "b.wav", "c.wav"]),
    });
    const result = await call(client, "playlists_get", { uri: ROAD_TRIP });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toStrictEqual({
      uri: ROAD_TRIP,
      name: "Road trip",
      tracks: [
        { position: 0, uri: "file:///music/a.wav", name: "a.wav" },
        { position: 1, uri: "file:///music/b.wav", name: "b.wav" },
        { position: 2, uri: "file:///music/c.wav", name: "c.wav" },
      ],
      total: 3,
      nextOffset: null,
    });
    expect(fake.calls).toEqual([
      { method: "core.playlists.lookup", params: { uri: ROAD_TRIP } },
    ]);
  });

  it("Playlist tracks are paginated", async () => {
    const client = await setup();
    scriptLookup({
      [ROAD_TRIP]: stored(
        ROAD_TRIP,
        "Road trip",
        Array.from({ length: 120 }, (_, i) => `t${String(i)}.wav`),
      ),
    });
    const result = await call(client, "playlists_get", {
      uri: ROAD_TRIP,
      offset: 50,
    });
    const tracks = result.structuredContent?.tracks as { position: number }[];
    expect(tracks.map((t) => t.position)).toEqual(
      Array.from({ length: 50 }, (_, i) => 50 + i),
    );
    expect(result.structuredContent).toMatchObject({
      total: 120,
      nextOffset: 100,
    });
  });

  it("Playlist not found", async () => {
    const client = await setup();
    scriptLookup({});
    const result = await call(client, "playlists_get", { uri: GONE });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(`"${GONE}"`);
    expect(result.text).toContain("playlists_list");
    expect(result.text).not.toContain("library_search");
  });

  it("Playlist URI whose scheme has no backend", async () => {
    const client = await setup();
    scriptLookup({});
    const result = await call(client, "playlists_get", {
      uri: "spotify:playlist:abc",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('"spotify:playlist:abc"');
    expect(result.text).toContain("file, m3u, youtube");
    expect(result.text).toContain("playlists_list");
    expect(result.text).not.toContain("library_search");
    expect(methods()[0]).toBe("core.playlists.lookup");
    expect([...methods().slice(1)].sort()).toEqual([
      "core.get_uri_schemes",
      "core.playlists.get_uri_schemes",
    ]);
  });

  it("URI of a backend without stored playlists", async () => {
    const client = await setup();
    scriptLookup({});
    const result = await call(client, "playlists_get", {
      uri: "youtube:playlist:PL123",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      'Mopidy cannot use "youtube:playlist:PL123" as a stored playlist: the youtube backend does not store playlists (playlist URI schemes: m3u).',
    );
    expect(result.text).toContain("library_lookup");
  });

  it("returns the timeout error when the scheme check hangs while explaining a missing playlist", async () => {
    const client = await setup([], { callTimeoutMs: 1000 });
    scriptLookup({});
    fake.respond(
      "core.playlists.get_uri_schemes",
      () => new Promise<never>(() => undefined),
    );
    vi.useFakeTimers();
    const pending = call(client, "playlists_get", { uri: GONE });
    await vi.advanceTimersByTimeAsync(1000);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.text).toContain("did not respond within 1000 ms");
  });
});

const TONE_440 = "file:///music/tone-440.wav";
const TONE_523 = "file:///music/tone-523.wav";
const ALBUM = "file:///music/album";
const FOCUS = "m3u:Focus.m3u8";
const EMPTY = "m3u:Empty.m3u8";

/** A full Track model, as library.lookup returns it. */
function full(uri: string): TrackModel {
  return track({
    uri,
    name: uri.slice(uri.lastIndexOf("/") + 1),
    artists: [artist({ name: "Tone" })],
    album: album({ name: "Tones" }),
    length: 30185,
  });
}

/**
 * Mopidy storing playlists: lookup answers a copy of the stored playlist (null
 * when unknown), and save stores what it is sent and answers it.
 */
function scriptStore(playlists: Record<string, PlaylistModel>): {
  saves: () => PlaylistModel[];
} {
  scriptLookup(playlists);
  const saves: PlaylistModel[] = [];
  fake.respond("core.playlists.save", (params) => {
    const sent = (params as { playlist: PlaylistModel }).playlist;
    saves.push(structuredClone(sent));
    playlists[sent.uri] = structuredClone(sent);
    return structuredClone(sent);
  });
  return { saves: () => saves };
}

/** Scripts core.library.lookup: each requested URI maps to its tracks, or []. */
function scriptLibrary(tracks: Record<string, TrackModel[]>): void {
  fake.respond("core.library.lookup", (params) =>
    Object.fromEntries(
      (params as { uris: string[] }).uris.map((uri) => [
        uri,
        tracks[uri] ?? [],
      ]),
    ),
  );
}

const callsOf = (method: string) =>
  fake.calls.filter((c) => c.method === method);

describe("playlists_add_tracks", () => {
  it("Append tracks to a playlist", async () => {
    const client = await setup();
    const a = full("file:///music/a.wav");
    const b = full("file:///music/b.wav");
    const target = {
      ...playlist(ROAD_TRIP, []),
      name: "Road trip",
      tracks: [a, b],
    };
    const { saves } = scriptStore({ [ROAD_TRIP]: target });
    scriptLibrary({ [TONE_523]: [full(TONE_523)] });
    const result = await call(client, "playlists_add_tracks", {
      uri: ROAD_TRIP,
      trackUris: [TONE_523],
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toStrictEqual({
      uri: ROAD_TRIP,
      name: "Road trip",
      added: 1,
      position: 2,
      trackCount: 3,
    });
    expect(saves()).toHaveLength(1);
    expect(saves()[0]).toStrictEqual({
      ...target,
      tracks: [a, b, full(TONE_523)],
    });
  });

  it("Insert tracks at a position", async () => {
    const client = await setup();
    const { saves } = scriptStore({
      [ROAD_TRIP]: stored(ROAD_TRIP, "Road trip", ["a.wav", "b.wav"]),
    });
    scriptLibrary({ [TONE_523]: [full(TONE_523)] });
    const result = await call(client, "playlists_add_tracks", {
      uri: ROAD_TRIP,
      trackUris: [TONE_523],
      position: 0,
    });
    expect(result.structuredContent).toMatchObject({ added: 1, position: 0 });
    expect(saves()[0]?.tracks.map((t) => t.uri)).toEqual([
      TONE_523,
      "file:///music/a.wav",
      "file:///music/b.wav",
    ]);
  });

  it("Album URI adds all its tracks", async () => {
    const client = await setup();
    const { saves } = scriptStore({
      [ROAD_TRIP]: stored(ROAD_TRIP, "Road trip", []),
    });
    const tracks = ["x", "y", "z"].map((n) => full(`file:///music/album/${n}`));
    scriptLibrary({ [ALBUM]: tracks });
    const result = await call(client, "playlists_add_tracks", {
      uri: ROAD_TRIP,
      trackUris: [ALBUM],
    });
    expect(result.structuredContent).toMatchObject({ added: 3, trackCount: 3 });
    expect(saves()[0]?.tracks).toStrictEqual(tracks);
  });

  it("Stored playlist URI adds its tracks", async () => {
    const client = await setup();
    const { saves } = scriptStore({
      [ROAD_TRIP]: stored(ROAD_TRIP, "Road trip", ["a.wav"]),
      [FOCUS]: stored(FOCUS, "Focus", ["x.wav", "y.wav"]),
    });
    scriptLibrary({
      "file:///music/x.wav": [full("file:///music/x.wav")],
      "file:///music/y.wav": [full("file:///music/y.wav")],
    });
    const result = await call(client, "playlists_add_tracks", {
      uri: ROAD_TRIP,
      trackUris: [FOCUS],
    });
    expect(result.structuredContent).toMatchObject({ added: 2, trackCount: 3 });
    expect(saves()[0]?.tracks.map((t) => t.uri)).toEqual([
      "file:///music/a.wav",
      "file:///music/x.wav",
      "file:///music/y.wav",
    ]);
  });

  it("Track URIs are resolved before the playlist is read", async () => {
    const client = await setup();
    scriptStore({ [ROAD_TRIP]: stored(ROAD_TRIP, "Road trip", ["a.wav"]) });
    scriptLibrary({ [TONE_523]: [full(TONE_523)] });
    await call(client, "playlists_add_tracks", {
      uri: ROAD_TRIP,
      trackUris: [TONE_523],
    });
    expect(methods()).toEqual([
      "core.playlists.get_uri_schemes",
      "core.library.lookup",
      "core.playlists.lookup",
      "core.playlists.save",
    ]);
  });

  it("looks up duplicate trackUris once and adds them twice", async () => {
    const client = await setup();
    const { saves } = scriptStore({
      [ROAD_TRIP]: stored(ROAD_TRIP, "Road trip", []),
    });
    scriptLibrary({ [TONE_523]: [full(TONE_523)] });
    const result = await call(client, "playlists_add_tracks", {
      uri: ROAD_TRIP,
      trackUris: [TONE_523, TONE_523],
    });
    expect(result.structuredContent).toMatchObject({ added: 2 });
    expect(callsOf("core.library.lookup")).toEqual([
      { method: "core.library.lookup", params: { uris: [TONE_523] } },
    ]);
    expect(saves()[0]?.tracks.map((t) => t.uri)).toEqual([TONE_523, TONE_523]);
  });

  it("Empty stored playlist next to other tracks is skipped", async () => {
    const client = await setup();
    const { saves } = scriptStore({
      [ROAD_TRIP]: stored(ROAD_TRIP, "Road trip", ["a.wav"]),
      [EMPTY]: stored(EMPTY, "Empty", []),
    });
    scriptLibrary({ [TONE_440]: [full(TONE_440)] });
    const result = await call(client, "playlists_add_tracks", {
      uri: ROAD_TRIP,
      trackUris: [EMPTY, TONE_440],
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ added: 1 });
    expect(callsOf("core.library.lookup")).toEqual([
      { method: "core.library.lookup", params: { uris: [TONE_440] } },
    ]);
    expect(saves()[0]?.tracks.at(-1)?.uri).toBe(TONE_440);
  });
});

describe("playlists_add_tracks failures", () => {
  const MISSING = "file:///music/missing.wav";

  it("Unknown track URI adds nothing", async () => {
    const client = await setup();
    scriptStore({ [ROAD_TRIP]: stored(ROAD_TRIP, "Road trip", []) });
    scriptLibrary({ [TONE_440]: [full(TONE_440)] });
    const result = await call(client, "playlists_add_tracks", {
      uri: ROAD_TRIP,
      trackUris: [TONE_440, MISSING],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(`"${MISSING}"`);
    expect(result.text).not.toContain(`"${TONE_440}"`);
    expect(callsOf("core.playlists.save")).toEqual([]);
  });

  it("Unknown stored playlist in trackUris adds nothing", async () => {
    const client = await setup();
    scriptStore({ [ROAD_TRIP]: stored(ROAD_TRIP, "Road trip", []) });
    scriptLibrary({ [GONE]: [] });
    const result = await call(client, "playlists_add_tracks", {
      uri: ROAD_TRIP,
      trackUris: [GONE],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(`"${GONE}"`);
    expect(callsOf("core.playlists.save")).toEqual([]);
  });

  it("Empty stored playlist adds nothing", async () => {
    const client = await setup();
    scriptStore({
      [ROAD_TRIP]: stored(ROAD_TRIP, "Road trip", []),
      [EMPTY]: stored(EMPTY, "Empty", []),
    });
    const result = await call(client, "playlists_add_tracks", {
      uri: ROAD_TRIP,
      trackUris: [EMPTY],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      'Cannot add tracks: "m3u:Empty.m3u8" is an empty playlist. Choose another playlist, or add tracks to it first.',
    );
    expect(callsOf("core.library.lookup")).toEqual([]);
    expect(callsOf("core.playlists.save")).toEqual([]);
  });

  it("Too many tracks in one addition", async () => {
    const client = await setup();
    scriptStore({ [ROAD_TRIP]: stored(ROAD_TRIP, "Road trip", []) });
    scriptLibrary({
      [ALBUM]: Array.from({ length: 501 }, (_, i) =>
        full(`file:///music/album/${String(i)}`),
      ),
    });
    const result = await call(client, "playlists_add_tracks", {
      uri: ROAD_TRIP,
      trackUris: [ALBUM],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("at most 500 tracks");
    expect(callsOf("core.playlists.save")).toEqual([]);
  });

  it("Position beyond the end is rejected", async () => {
    const client = await setup();
    scriptStore({
      [ROAD_TRIP]: stored(ROAD_TRIP, "Road trip", ["a.wav", "b.wav"]),
    });
    scriptLibrary({ [TONE_440]: [full(TONE_440)] });
    const result = await call(client, "playlists_add_tracks", {
      uri: ROAD_TRIP,
      trackUris: [TONE_440],
      position: 3,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("the playlist has 2 tracks");
    expect(callsOf("core.playlists.save")).toEqual([]);
  });

  it("Add to a playlist that does not exist", async () => {
    const client = await setup();
    scriptStore({});
    scriptLibrary({ [TONE_440]: [full(TONE_440)] });
    const result = await call(client, "playlists_add_tracks", {
      uri: GONE,
      trackUris: [TONE_440],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("playlists_list");
    expect(callsOf("core.playlists.save")).toEqual([]);
  });

  it("Add to a playlist on a backend that cannot save", async () => {
    const client = await setup();
    scriptLookup({ [ROAD_TRIP]: stored(ROAD_TRIP, "Road trip", []) });
    fake.respond("core.playlists.save", null);
    scriptLibrary({ [TONE_440]: [full(TONE_440)] });
    const result = await call(client, "playlists_add_tracks", {
      uri: ROAD_TRIP,
      trackUris: [TONE_440],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      `Mopidy cannot save playlist "${ROAD_TRIP}": the backend did not save it`,
    );
  });

  it("Playlist save times out", async () => {
    const client = await setup([], { callTimeoutMs: 1000 });
    scriptLookup({ [ROAD_TRIP]: stored(ROAD_TRIP, "Road trip", []) });
    fake.respond(
      "core.playlists.save",
      () => new Promise<never>(() => undefined),
    );
    scriptLibrary({ [TONE_440]: [full(TONE_440)] });
    vi.useFakeTimers();
    const pending = call(client, "playlists_add_tracks", {
      uri: ROAD_TRIP,
      trackUris: [TONE_440],
    });
    await vi.advanceTimersByTimeAsync(1000);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.text).toContain("may still have been applied");
  });

  it("Both or neither track source is rejected: playlists_add_tracks with neither", async () => {
    const client = await setup();
    const result = await call(client, "playlists_add_tracks", {
      uri: ROAD_TRIP,
    });
    expect(result.isError).toBe(true);
    expect(fake.calls).toEqual([]);
  });
});

describe("playlist write queue", () => {
  const B = "file:///music/b.wav";
  const C = "file:///music/c.wav";

  it("Concurrent additions to one playlist keep both", async () => {
    const client = await setup();
    const playlists: Record<string, PlaylistModel> = {
      [ROAD_TRIP]: stored(ROAD_TRIP, "Road trip", ["a.wav"]),
    };
    const { saves } = scriptStore(playlists);
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    // Mopidy holds back its answer to the playlist read until the gate opens.
    fake.respond("core.playlists.lookup", (params) =>
      gate.then(() =>
        structuredClone(playlists[(params as { uri: string }).uri] ?? null),
      ),
    );
    scriptLibrary({ [B]: [full(B)], [C]: [full(C)] });
    const first = call(client, "playlists_add_tracks", {
      uri: ROAD_TRIP,
      trackUris: [B],
    });
    const second = call(client, "playlists_add_tracks", {
      uri: ROAD_TRIP,
      trackUris: [C],
    });
    // Both handlers have resolved their tracks and reached the queue.
    await vi.waitFor(() => {
      expect(callsOf("core.library.lookup")).toHaveLength(2);
    });
    // Everything after library.lookup is microtasks: an unqueued handler
    // would have sent its playlist read by now.
    await new Promise((resolve) => setImmediate(resolve));
    expect(callsOf("core.playlists.lookup")).toHaveLength(1);
    open();
    const results = await Promise.all([first, second]);
    expect(results.map((r) => r.isError)).toEqual([undefined, undefined]);
    expect(
      saves()
        .at(-1)
        ?.tracks.map((t) => t.uri)
        .sort(),
    ).toEqual(["file:///music/a.wav", B, C].sort());
    expect(saves().at(-1)?.tracks[0]?.uri).toBe("file:///music/a.wav");
  });

  it("A failed playlist write does not block the next one", async () => {
    const client = await setup();
    const { saves } = scriptStore({
      [ROAD_TRIP]: stored(ROAD_TRIP, "Road trip", ["a.wav"]),
    });
    fake.failOn("core.playlists.save", "Application error", {
      type: "OSError",
      message: "disk full",
    });
    scriptLibrary({ [B]: [full(B)], [C]: [full(C)] });
    const results = await Promise.all([
      call(client, "playlists_add_tracks", { uri: ROAD_TRIP, trackUris: [B] }),
      call(client, "playlists_add_tracks", { uri: ROAD_TRIP, trackUris: [C] }),
    ]);
    const failed = results.filter((r) => r.isError === true);
    expect(failed).toHaveLength(1);
    expect(failed[0]?.text).toContain("OSError: disk full");
    expect(results.filter((r) => r.isError === undefined)).toHaveLength(1);
    expect(saves()).toHaveLength(1);
  });
});

/**
 * Mopidy creating m3u playlists: create answers an empty playlist named as
 * asked, with an m3u URI. as_list answers `existing`.
 */
function scriptCreate(existing: ReturnType<typeof ref>[] = []): void {
  fake.respond("core.playlists.as_list", existing);
  fake.respond("core.playlists.create", (params) => {
    const { name } = params as { name: string };
    return {
      ...playlist(`m3u:${encodeURIComponent(name)}.m3u8`, []),
      name,
    };
  });
}

describe("playlists_create", () => {
  const YT = "youtube:video:gAjR4_CbPpQ";

  it("Create an empty playlist", async () => {
    const client = await setup();
    scriptCreate();
    const result = await call(client, "playlists_create", {
      name: "Road trip",
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toStrictEqual({
      uri: ROAD_TRIP,
      name: "Road trip",
      trackCount: 0,
    });
    expect(callsOf("core.playlists.create")).toEqual([
      { method: "core.playlists.create", params: { name: "Road trip" } },
    ]);
    expect(callsOf("core.playlists.save")).toEqual([]);
  });

  it("Create a playlist in a chosen backend", async () => {
    const client = await setup();
    scriptCreate();
    const result = await call(client, "playlists_create", {
      name: "Focus",
      uriScheme: "m3u",
    });
    expect(result.isError).toBeUndefined();
    expect(callsOf("core.playlists.create")).toEqual([
      {
        method: "core.playlists.create",
        params: { name: "Focus", uri_scheme: "m3u" },
      },
    ]);
  });

  it("Create a playlist with tracks", async () => {
    const client = await setup();
    scriptCreate();
    const { saves } = scriptStore({});
    scriptLibrary({ [TONE_440]: [full(TONE_440)], [YT]: [full(YT)] });
    const result = await call(client, "playlists_create", {
      name: "Mix",
      trackUris: [TONE_440, YT],
    });
    expect(result.structuredContent).toStrictEqual({
      uri: "m3u:Mix.m3u8",
      name: "Mix",
      trackCount: 2,
    });
    expect(methods().indexOf("core.library.lookup")).toBeLessThan(
      methods().indexOf("core.playlists.create"),
    );
    expect(saves()).toStrictEqual([
      {
        ...playlist("m3u:Mix.m3u8", []),
        name: "Mix",
        tracks: [full(TONE_440), full(YT)],
      },
    ]);
  });

  it("Create with an unknown track URI creates nothing", async () => {
    const client = await setup();
    scriptCreate();
    scriptLibrary({});
    const result = await call(client, "playlists_create", {
      name: "Mix",
      trackUris: ["file:///music/missing.wav"],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('"file:///music/missing.wav"');
    expect(callsOf("core.playlists.create")).toEqual([]);
  });

  it("Too many tracks in a new playlist", async () => {
    const client = await setup();
    scriptCreate();
    scriptLibrary({
      [ALBUM]: Array.from({ length: 501 }, (_, i) =>
        full(`file:///music/album/${String(i)}`),
      ),
    });
    const result = await call(client, "playlists_create", {
      name: "Big",
      trackUris: [ALBUM],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("at most 500 tracks");
    expect(callsOf("core.playlists.create")).toEqual([]);
  });

  it("Create refuses an existing name", async () => {
    const client = await setup();
    scriptCreate([ref(ROAD_TRIP, "Road trip", "playlist")]);
    const result = await call(client, "playlists_create", {
      name: "road trip ",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(`"${ROAD_TRIP}"`);
    expect(result.text).toContain("playlists_add_tracks");
    expect(result.text).toContain("another name");
    expect(callsOf("core.playlists.create")).toEqual([]);
  });

  it("Create refuses an existing name in another Unicode normalization form", async () => {
    const client = await setup();
    // "Café" stored decomposed (NFD: e + combining acute), asked for composed.
    scriptCreate([ref(ROAD_TRIP, "Cafe\u0301", "playlist")]);
    const result = await call(client, "playlists_create", {
      name: "caf\u00e9",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(`"${ROAD_TRIP}"`);
    expect(callsOf("core.playlists.create")).toEqual([]);
  });

  it("checks names only within the chosen uriScheme", async () => {
    const client = await setup();
    fake.playlistUriSchemes = ["m3u", "spotify"];
    scriptCreate([ref("spotify:playlist:x", "Mix", "playlist")]);
    const result = await call(client, "playlists_create", {
      name: "Mix",
      uriScheme: "m3u",
    });
    expect(result.isError).toBeUndefined();
    expect(callsOf("core.playlists.create")).toHaveLength(1);
  });

  it("Create in a scheme without playlist support", async () => {
    const client = await setup();
    scriptCreate();
    const result = await call(client, "playlists_create", {
      name: "Mix",
      uriScheme: "youtube",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("playlist URI schemes: m3u");
    expect(callsOf("core.playlists.create")).toEqual([]);
  });

  it("No backend stores playlists", async () => {
    const client = await setup();
    fake.playlistUriSchemes = [];
    scriptCreate();
    const result = await call(client, "playlists_create", { name: "Mix" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("no enabled backend stores playlists");
    expect(callsOf("core.playlists.create")).toEqual([]);
  });

  it("Backend declines to create", async () => {
    const client = await setup();
    scriptCreate();
    fake.respond("core.playlists.create", null);
    const result = await call(client, "playlists_create", { name: "Mix" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("the backend did not create it");
  });

  it("names the created playlist and playlists_delete when saving its tracks fails", async () => {
    const client = await setup();
    scriptCreate();
    fake.respond("core.playlists.save", null);
    scriptLibrary({ [TONE_440]: [full(TONE_440)] });
    const result = await call(client, "playlists_create", {
      name: "Mix",
      trackUris: [TONE_440],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('"m3u:Mix.m3u8"');
    expect(result.text).toContain("playlists_add_tracks");
    expect(result.text).toContain("playlists_delete");
  });

  it("names the created playlist when saving its tracks times out", async () => {
    const client = await setup([], { callTimeoutMs: 1000 });
    scriptCreate();
    fake.respond(
      "core.playlists.save",
      () => new Promise<never>(() => undefined),
    );
    scriptLibrary({ [TONE_440]: [full(TONE_440)] });
    vi.useFakeTimers();
    const pending = call(client, "playlists_create", {
      name: "Mix",
      trackUris: [TONE_440],
    });
    await vi.advanceTimersByTimeAsync(1000);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.text).toContain('"m3u:Mix.m3u8" was created');
    expect(result.text).toContain("may still have been applied");
    expect(result.text).toContain("playlists_add_tracks");
    expect(result.text).toContain("playlists_delete");
  });

  it("names the created playlist when Mopidy rejects saving its tracks", async () => {
    const client = await setup();
    scriptCreate();
    fake.failOn("core.playlists.save", "Application error", {
      type: "ValueError",
      message: "bad track",
    });
    scriptLibrary({ [TONE_440]: [full(TONE_440)] });
    const result = await call(client, "playlists_create", {
      name: "Mix",
      trackUris: [TONE_440],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('"m3u:Mix.m3u8" was created');
    expect(result.text).toContain("Mopidy rejected the request");
    expect(result.text).toContain("playlists_add_tracks");
    expect(result.text).toContain("playlists_delete");
  });
});

/** Scripts the tracklist read of fromTracklist: get_length and slice. */
function scriptTracklist(uris: string[]): void {
  const entries = uris.map((uri, i) => ({
    ...tlTrack(i + 1, { uri }),
    track: full(uri),
  }));
  fake.respond("core.tracklist.get_length", entries.length);
  fake.respond("core.tracklist.slice", (params) => {
    const { start, end } = params as { start: number; end: number };
    return entries.slice(start, end);
  });
}

describe("fromTracklist", () => {
  const A = "file:///music/a.wav";
  const B = "file:///music/b.wav";

  it("Save the tracklist as a new playlist", async () => {
    const client = await setup();
    scriptCreate();
    const { saves } = scriptStore({});
    scriptTracklist([A, B]);
    const result = await call(client, "playlists_create", {
      name: "Tonight",
      fromTracklist: true,
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      uri: "m3u:Tonight.m3u8",
      trackCount: 2,
    });
    expect(callsOf("core.tracklist.slice")).toEqual([
      { method: "core.tracklist.slice", params: { start: 0, end: 501 } },
    ]);
    expect(saves()[0]?.tracks).toStrictEqual([full(A), full(B)]);
    expect(callsOf("core.library.lookup")).toEqual([]);
  });

  it("Append the tracklist to a playlist", async () => {
    const client = await setup();
    const { saves } = scriptStore({
      [ROAD_TRIP]: stored(ROAD_TRIP, "Road trip", ["x.wav"]),
    });
    scriptTracklist([A, B]);
    const result = await call(client, "playlists_add_tracks", {
      uri: ROAD_TRIP,
      fromTracklist: true,
    });
    expect(result.structuredContent).toMatchObject({
      added: 2,
      position: 1,
      trackCount: 3,
    });
    expect(saves()[0]?.tracks.map((t) => t.uri)).toEqual([
      "file:///music/x.wav",
      A,
      B,
    ]);
  });

  it("Save an empty tracklist", async () => {
    const client = await setup();
    scriptCreate();
    scriptTracklist([]);
    const result = await call(client, "playlists_create", {
      name: "Tonight",
      fromTracklist: true,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "Cannot save the tracklist as a playlist: the tracklist is empty. Add tracks with tracklist_add first.",
    );
    expect(callsOf("core.playlists.create")).toEqual([]);
  });

  it("Tracklist too long to save", async () => {
    const client = await setup();
    scriptStore({ [ROAD_TRIP]: stored(ROAD_TRIP, "Road trip", []) });
    scriptTracklist(
      Array.from({ length: 501 }, (_, i) => `file:///music/${String(i)}.wav`),
    );
    const result = await call(client, "playlists_add_tracks", {
      uri: ROAD_TRIP,
      fromTracklist: true,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("500");
    expect(result.text).toContain("501");
    expect(callsOf("core.playlists.save")).toEqual([]);
  });

  it("Both or neither track source is rejected: playlists_create with both", async () => {
    const client = await setup();
    const result = await call(client, "playlists_create", {
      name: "Mix",
      trackUris: [A],
      fromTracklist: true,
    });
    expect(result.isError).toBe(true);
    expect(fake.calls).toEqual([]);
  });
});

describe("playlists_remove_tracks", () => {
  const at = (name: string) => `file:///music/${name}`;

  it("Remove tracks by position", async () => {
    const client = await setup();
    const { saves } = scriptStore({
      [ROAD_TRIP]: stored(ROAD_TRIP, "Road trip", ["a", "b", "c", "d"]),
    });
    const result = await call(client, "playlists_remove_tracks", {
      uri: ROAD_TRIP,
      tracks: [
        { position: 1, uri: at("b") },
        { position: 3, uri: at("d") },
      ],
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toStrictEqual({
      uri: ROAD_TRIP,
      name: "Road trip",
      removed: 2,
      trackCount: 2,
    });
    expect(saves()[0]?.tracks.map((t) => t.uri)).toEqual([at("a"), at("c")]);
  });

  it("Duplicate positions are rejected", async () => {
    const client = await setup();
    const result = await call(client, "playlists_remove_tracks", {
      uri: ROAD_TRIP,
      tracks: [
        { position: 1, uri: at("b") },
        { position: 1, uri: at("b") },
      ],
    });
    expect(result.isError).toBe(true);
    expect(fake.calls).toEqual([]);
  });

  it("Remove tracks from a playlist that does not exist", async () => {
    const client = await setup();
    scriptStore({});
    const result = await call(client, "playlists_remove_tracks", {
      uri: GONE,
      tracks: [{ position: 0, uri: at("a") }],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("playlists_list");
    expect(callsOf("core.playlists.save")).toEqual([]);
  });

  it("Stale position is rejected", async () => {
    const client = await setup();
    scriptStore({ [ROAD_TRIP]: stored(ROAD_TRIP, "Road trip", ["a", "b"]) });
    const result = await call(client, "playlists_remove_tracks", {
      uri: ROAD_TRIP,
      tracks: [{ position: 1, uri: at("c") }],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      `position 1 holds "${at("b")}", not "${at("c")}"`,
    );
    expect(result.text).toContain("playlists_get");
    expect(callsOf("core.playlists.save")).toEqual([]);
  });

  it("Position past the end is rejected", async () => {
    const client = await setup();
    scriptStore({ [ROAD_TRIP]: stored(ROAD_TRIP, "Road trip", ["a", "b"]) });
    const result = await call(client, "playlists_remove_tracks", {
      uri: ROAD_TRIP,
      tracks: [{ position: 2, uri: at("c") }],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("the playlist has 2 tracks");
    expect(callsOf("core.playlists.save")).toEqual([]);
  });

  it("Connection lost during a playlist save", async () => {
    const client = await setup();
    scriptStore({});
    // Hang only the first save: the first lookup arms hangNext for the
    // request after it.
    let firstLookup = true;
    fake.respond("core.playlists.lookup", () => {
      if (firstLookup) fake.hangNext();
      firstLookup = false;
      return stored(ROAD_TRIP, "Road trip", ["a", "b", "c"]);
    });
    const pending = call(client, "playlists_remove_tracks", {
      uri: ROAD_TRIP,
      tracks: [{ position: 0, uri: at("a") }],
    });
    await vi.waitFor(() => {
      expect(callsOf("core.playlists.save")).toHaveLength(1);
    });
    fake.goOffline();
    const lost = await pending;
    expect(lost.isError).toBe(true);
    expect(lost.text).toContain("outcome is unknown");
    expect(lost.text).toMatch(/check the current state/i);
    fake.goOnline();
    const retried = await call(client, "playlists_remove_tracks", {
      uri: ROAD_TRIP,
      tracks: [{ position: 0, uri: at("a") }],
    });
    expect(retried.isError).toBeUndefined();
    expect(callsOf("core.playlists.save")).toHaveLength(2);
  });
});

describe("playlists_delete", () => {
  it("Delete a playlist", async () => {
    const client = await setup();
    scriptLookup({ [FOCUS]: stored(FOCUS, "Focus", ["x", "y", "z"]) });
    fake.respond("core.playlists.delete", true);
    const result = await call(client, "playlists_delete", { uri: FOCUS });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toStrictEqual({
      uri: FOCUS,
      name: "Focus",
      trackCount: 3,
    });
    expect(callsOf("core.playlists.delete")).toEqual([
      { method: "core.playlists.delete", params: { uri: FOCUS } },
    ]);
  });

  it("Delete a playlist that does not exist", async () => {
    const client = await setup();
    scriptLookup({});
    const result = await call(client, "playlists_delete", { uri: GONE });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("playlists_list");
    expect(callsOf("core.playlists.delete")).toEqual([]);
  });

  it("Backend refuses to delete", async () => {
    const client = await setup();
    scriptLookup({ [FOCUS]: stored(FOCUS, "Focus", []) });
    fake.respond("core.playlists.delete", false);
    const result = await call(client, "playlists_delete", { uri: FOCUS });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("the backend did not delete it");
  });

  it("Queued playlist writes fail fast while Mopidy is offline", async () => {
    const client = await setup();
    fake.goOffline();
    vi.useFakeTimers();
    const settled = [false, false];
    const results = [0, 1].map((i) =>
      call(client, "playlists_delete", { uri: FOCUS }).finally(() => {
        settled[i] = true;
      }),
    );
    await vi.advanceTimersByTimeAsync(5000);
    expect(settled).toEqual([true, true]);
    for (const result of await Promise.all(results)) {
      expect(result.isError).toBe(true);
      expect(result.text).toContain(`Mopidy is not reachable at ${URL}`);
    }
    expect(fake.sent).toEqual([]);
  });
});

describe("playlists tool list", () => {
  it("Playlist tools in read-only mode", async () => {
    const client = await setup(["--read-only"]);
    const { tools } = await client.listTools();
    expect(
      tools
        .map((tool) => tool.name)
        .filter((name) => name.startsWith("playlists_")),
    ).toEqual(["playlists_list", "playlists_get"]);
  });

  it("Playlist write tool annotations", async () => {
    const client = await setup();
    const { tools } = await client.listTools();
    const hints = Object.fromEntries(
      tools
        .filter((tool) => tool.name.startsWith("playlists_"))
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
      playlists_list: [true, false, true],
      playlists_get: [true, false, true],
      playlists_create: [false, false, false],
      playlists_add_tracks: [false, false, false],
      playlists_remove_tracks: [false, true, false],
      playlists_delete: [false, true, true],
    });
  });

  it("states the 100-URI and 500-track limits in the create and add descriptions", async () => {
    const client = await setup();
    const { tools } = await client.listTools();
    for (const name of ["playlists_create", "playlists_add_tracks"]) {
      const description =
        tools.find((tool) => tool.name === name)?.description ?? "";
      expect(description).toContain("up to 100");
      expect(description).toContain("500 tracks");
    }
  });
});

describe("readPlaylistsPage", () => {
  it("readPlaylistsPage returns the playlists_list result", async () => {
    const client = await setup();
    fake.respond("core.playlists.as_list", [
      ref("m3u:Road.m3u8", "Road", "playlist"),
      ref("m3u:Focus.m3u8", "Focus", "playlist"),
    ]);
    const result = await call(client, "playlists_list");
    expect(
      await readPlaylistsPage(mopidyClient, {
        limit: PLAYLISTS_PAGE.defaultLimit,
        offset: 0,
      }),
    ).toStrictEqual(result.structuredContent);
  });
});
