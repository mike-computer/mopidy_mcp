import type { Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectClient } from "../../test/helpers/connect.js";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import type { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import {
  album,
  artist,
  image,
  ref,
  searchResult,
  track,
} from "../../test/helpers/models.js";
import { loadConfig } from "../config.js";
import { createServer } from "../server.js";

const URL = "ws://mopidy.test:6680/mopidy/ws";

let fake: FakeMopidy;

async function setup(argv: string[] = []): Promise<Client> {
  const created = createFakeClient({ url: URL });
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

const musicDir = [
  ref("file:///music/tone-220.wav", "tone-220.wav", "track"),
  ref("file:///music/tone-440.wav", "tone-440.wav", "track"),
  ref("file:///music/tone-880.wav", "tone-880.wav", "track"),
];

beforeEach(() => {
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.useRealTimers();
  // Every Mopidy method a test reaches must be scripted (design.md S7).
  expect(fake.unexpectedCalls).toEqual([]);
});

describe("library_browse", () => {
  it("Browse backend roots", async () => {
    const client = await setup();
    fake.respond("core.library.browse", [
      ref("file:///music", "Files", "directory"),
      ref("youtube:browse", "YouTube", "directory"),
    ]);
    const result = await call(client, "library_browse");
    expect(result.isError).toBeFalsy();
    expect(fake.calls).toEqual([
      { method: "core.library.browse", params: { uri: null } },
    ]);
    expect(result.structuredContent).toStrictEqual({
      items: [
        { uri: "file:///music", name: "Files", type: "directory" },
        { uri: "youtube:browse", name: "YouTube", type: "directory" },
      ],
      total: 2,
      nextOffset: null,
    });
  });

  it("Browse a directory", async () => {
    const client = await setup();
    fake.respond("core.library.browse", musicDir);
    const result = await call(client, "library_browse", {
      uri: "file:///music",
    });
    expect(fake.calls).toEqual([
      { method: "core.library.browse", params: { uri: "file:///music" } },
    ]);
    expect(result.structuredContent).toStrictEqual({
      items: [
        {
          uri: "file:///music/tone-220.wav",
          name: "tone-220.wav",
          type: "track",
        },
        {
          uri: "file:///music/tone-440.wav",
          name: "tone-440.wav",
          type: "track",
        },
        {
          uri: "file:///music/tone-880.wav",
          name: "tone-880.wav",
          type: "track",
        },
      ],
      total: 3,
      nextOffset: null,
    });
  });

  it("Browse page beyond the first", async () => {
    const client = await setup();
    fake.respond("core.library.browse", musicDir);
    const first = await call(client, "library_browse", {
      uri: "file:///music",
      limit: 2,
    });
    expect(first.structuredContent).toMatchObject({ total: 3, nextOffset: 2 });
    expect(first.structuredContent?.items).toHaveLength(2);
    const second = await call(client, "library_browse", {
      uri: "file:///music",
      limit: 2,
      offset: 2,
    });
    expect(second.structuredContent).toStrictEqual({
      items: [
        {
          uri: "file:///music/tone-880.wav",
          name: "tone-880.wav",
          type: "track",
        },
      ],
      total: 3,
      nextOffset: null,
    });
  });

  it("Browse an empty or unknown directory", async () => {
    const client = await setup();
    fake.respond("core.library.browse", []);
    const result = await call(client, "library_browse", {
      uri: "file:///music/empty",
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toStrictEqual({
      items: [],
      total: 0,
      nextOffset: null,
    });
  });

  it("Browse a URI whose scheme has no backend", async () => {
    const client = await setup();
    fake.respond("core.library.browse", []);
    const result = await call(client, "library_browse", {
      uri: "spotify:user:me",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('"spotify:user:me"');
    expect(result.text).toContain("Enabled URI schemes: file, youtube.");
  });

  it("Browse while Mopidy is offline", async () => {
    const client = await setup();
    fake.goOffline();
    vi.useFakeTimers();
    const pending = call(client, "library_browse");
    await vi.advanceTimersByTimeAsync(5000);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.text).toContain(`Mopidy is not reachable at ${URL}`);
    expect(fake.sent).toEqual([]);
  });

  it("Malformed URI is rejected before Mopidy is called", async () => {
    const client = await setup();
    const result = await call(client, "library_browse", { uri: "notauri" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Expected a Mopidy URI with a scheme");
    expect(result.text).toContain("file:");
    expect(fake.calls).toEqual([]);
  });

  it("Limit above the maximum is rejected", async () => {
    const client = await setup();
    const result = await call(client, "library_browse", { limit: 201 });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("limit");
    expect(fake.calls).toEqual([]);
  });
});

// The shape Mopidy-YouTube returns for `any: ["daft punk"]` (design.md Context):
// one SearchResult with 15 videos as tracks and 15 playlists as albums.
const youtubeResult = searchResult({
  uri: "youtube:search",
  tracks: Array.from({ length: 15 }, (_, i) =>
    track({
      uri: `youtube:video:v${String(i)}`,
      name: `Daft Punk video ${String(i)}`,
      artists: [
        artist({ uri: "yt:channel:UC_k", name: "Daft Punk (Channel)" }),
      ],
      album: album({ name: "YouTube Playlist" }),
      length: 200000 + i,
      comment: `v${String(i)}`,
    }),
  ),
  albums: Array.from({ length: 15 }, (_, i) =>
    album({
      uri: `youtube:playlist:PL${String(i)}`,
      name: `Daft Punk mix ${String(i)}`,
      artists: [artist({ name: "Spoiled Pasta" })],
      num_tracks: 14,
    }),
  ),
});

describe("library_search", () => {
  it("Free-text search across all backends", async () => {
    const client = await setup();
    fake.respond("core.library.search", [youtubeResult]);
    const result = await call(client, "library_search", {
      query: "daft punk",
    });
    expect(result.isError).toBeFalsy();
    expect(fake.calls).toEqual([
      {
        method: "core.library.search",
        params: { query: { any: ["daft punk"] }, exact: false },
      },
    ]);
  });

  it("Field filters and URI roots are passed to Mopidy", async () => {
    const client = await setup();
    fake.respond("core.library.search", [searchResult({ uri: "file:search" })]);
    await call(client, "library_search", {
      artist: "Daft Punk",
      trackName: "Around the World",
      uris: ["file:"],
      exact: true,
    });
    expect(fake.calls).toEqual([
      {
        method: "core.library.search",
        params: {
          query: { artist: ["Daft Punk"], track_name: ["Around the World"] },
          uris: ["file:"],
          exact: true,
        },
      },
    ]);
  });

  it("sends every field filter under its Mopidy field name", async () => {
    const client = await setup();
    fake.respond("core.library.search", [searchResult()]);
    await call(client, "library_search", {
      query: " q ",
      artist: "ar",
      album: "al",
      trackName: "tn",
      genre: "ge",
      date: "1997",
    });
    expect(fake.calls[0]?.params).toEqual({
      query: {
        any: ["q"],
        artist: ["ar"],
        album: ["al"],
        track_name: ["tn"],
        genre: ["ge"],
        date: ["1997"],
      },
      exact: false,
    });
  });

  it("Search description warns about ignored filters", async () => {
    const client = await setup();
    const { tools } = await client.listTools();
    const search = tools.find((tool) => tool.name === "library_search");
    expect(search?.description).toContain(
      "When combined with query, backends without field search may ignore the filters",
    );
  });

  it("Search without any query field", async () => {
    const client = await setup();
    const result = await call(client, "library_search", {
      uris: ["youtube:"],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      "Provide query or at least one of artist, album, trackName, genre, date.",
    );
    expect(fake.calls).toEqual([]);
  });

  it("rejects a whitespace-only query field before Mopidy is called", async () => {
    const client = await setup();
    const result = await call(client, "library_search", { query: "   " });
    expect(result.isError).toBe(true);
    expect(fake.calls).toEqual([]);
  });

  it("Results from several backends are merged", async () => {
    const client = await setup();
    fake.respond("core.library.search", [
      searchResult({
        uri: "file:search",
        tracks: [track({ uri: "file:///a" }), track({ uri: "file:///b" })],
      }),
      searchResult({
        uri: "youtube:search",
        tracks: [track({ uri: "youtube:video:c" })],
        albums: [album({ uri: "youtube:playlist:d", name: "D" })],
      }),
    ]);
    const result = await call(client, "library_search", { query: "x" });
    expect(result.structuredContent).toStrictEqual({
      tracks: [
        { uri: "file:///a" },
        { uri: "file:///b" },
        { uri: "youtube:video:c" },
      ],
      albums: [{ uri: "youtube:playlist:d", name: "D" }],
      artists: [],
      totals: { tracks: 3, albums: 1, artists: 0 },
      nextOffset: null,
    });
  });

  it("returns artists with their URIs", async () => {
    const client = await setup();
    fake.respond("core.library.search", [
      searchResult({
        artists: [artist({ uri: "local:artist:x", name: "Daft Punk" })],
      }),
    ]);
    const result = await call(client, "library_search", { artist: "daft" });
    expect(result.structuredContent?.artists).toStrictEqual([
      { uri: "local:artist:x", name: "Daft Punk" },
    ]);
  });

  it("Search results are paginated per type", async () => {
    const client = await setup();
    fake.respond("core.library.search", [youtubeResult]);
    const result = await call(client, "library_search", {
      query: "daft punk",
      uris: ["youtube:"],
    });
    const content = result.structuredContent;
    expect(content?.tracks).toHaveLength(10);
    expect(content?.albums).toHaveLength(10);
    expect((content?.tracks as unknown[])[0]).toStrictEqual({
      uri: "youtube:video:v0",
      name: "Daft Punk video 0",
      artists: ["Daft Punk (Channel)"],
      album: "YouTube Playlist",
      durationMs: 200000,
    });
    expect((content?.albums as unknown[])[9]).toStrictEqual({
      uri: "youtube:playlist:PL9",
      name: "Daft Punk mix 9",
      artists: ["Spoiled Pasta"],
      trackCount: 14,
    });
    expect(content?.totals).toStrictEqual({
      tracks: 15,
      albums: 15,
      artists: 0,
    });
    expect(content?.nextOffset).toBe(10);

    const second = await call(client, "library_search", {
      query: "daft punk",
      offset: 10,
    });
    expect(second.structuredContent?.tracks).toHaveLength(5);
    expect(second.structuredContent?.nextOffset).toBeNull();
  });

  it("Search finds nothing", async () => {
    const client = await setup();
    fake.respond("core.library.search", [
      searchResult({ uri: "youtube:search" }),
    ]);
    const result = await call(client, "library_search", { query: "zzzqqq" });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toStrictEqual({
      tracks: [],
      albums: [],
      artists: [],
      totals: { tracks: 0, albums: 0, artists: 0 },
      nextOffset: null,
    });
  });

  it("Backend does not support search", async () => {
    const client = await setup();
    fake.respond("core.library.search", []);
    const result = await call(client, "library_search", {
      query: "tone",
      uris: ["file:"],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('Mopidy cannot search within "file:"');
    expect(result.text).toContain("may not support search");
    expect(result.text).toContain("library_browse");
    expect(fake.sent).toEqual(["core.library.search", "core.get_uri_schemes"]);
  });

  it("Backend supports only free-text search", async () => {
    const client = await setup();
    fake.respond("core.library.search", []);
    const result = await call(client, "library_search", {
      artist: "Daft Punk",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      "Mopidy cannot search in any enabled backend",
    );
    expect(result.text).toContain("Retry with only query");
    expect(fake.sent).toEqual(["core.library.search"]);
  });

  it("Search scoped to a scheme without a backend", async () => {
    const client = await setup();
    fake.respond("core.library.search", []);
    const result = await call(client, "library_search", {
      query: "x",
      uris: ["spotify:"],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('"spotify:"');
    expect(result.text).toContain("Enabled URI schemes: file, youtube.");
  });
});

/** Scripts lookup to answer each requested URI from `tracks`, [] otherwise. */
function respondLookup(tracks: Record<string, ReturnType<typeof track>[]>) {
  fake.respond("core.library.lookup", (params) => {
    const { uris } = params as { uris: string[] };
    return Object.fromEntries(uris.map((uri) => [uri, tracks[uri] ?? []]));
  });
}

const numbered = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) =>
    track({ uri: `${prefix}${String(i)}` }),
  );

describe("library_lookup", () => {
  it("Look up a track URI", async () => {
    const client = await setup();
    respondLookup({
      "file:///music/tone-440.wav": [
        track({
          uri: "file:///music/tone-440.wav",
          name: "tone-440.wav",
          length: 30185,
        }),
      ],
    });
    const result = await call(client, "library_lookup", {
      uris: ["file:///music/tone-440.wav"],
    });
    expect(result.isError).toBeFalsy();
    expect(fake.calls).toEqual([
      {
        method: "core.library.lookup",
        params: { uris: ["file:///music/tone-440.wav"] },
      },
    ]);
    expect(result.structuredContent).toStrictEqual({
      results: [
        {
          uri: "file:///music/tone-440.wav",
          total: 1,
          tracks: [
            {
              uri: "file:///music/tone-440.wav",
              name: "tone-440.wav",
              durationMs: 30185,
            },
          ],
        },
      ],
      notFound: [],
      total: 1,
      nextOffset: null,
    });
  });

  it("Look up a URI that expands to many tracks", async () => {
    const client = await setup();
    respondLookup({ "youtube:playlist:PL": numbered("youtube:video:", 60) });
    const result = await call(client, "library_lookup", {
      uris: ["youtube:playlist:PL"],
    });
    const content = result.structuredContent;
    const results = content?.results as {
      uri: string;
      total: number;
      tracks: unknown[];
    }[];
    expect(results).toHaveLength(1);
    expect(results[0]?.uri).toBe("youtube:playlist:PL");
    expect(results[0]?.total).toBe(60);
    expect(results[0]?.tracks).toHaveLength(50);
    expect(results[0]?.tracks[49]).toStrictEqual({ uri: "youtube:video:49" });
    expect(content?.total).toBe(60);
    expect(content?.nextOffset).toBe(50);
  });

  it("Two URIs share a page", async () => {
    const client = await setup();
    respondLookup({ "x:A": numbered("x:a", 3), "x:B": numbered("x:b", 4) });
    fake.uriSchemes = ["x"];
    const first = await call(client, "library_lookup", {
      uris: ["x:A", "x:B"],
      limit: 5,
    });
    expect(first.structuredContent).toStrictEqual({
      results: [
        {
          uri: "x:A",
          total: 3,
          tracks: [{ uri: "x:a0" }, { uri: "x:a1" }, { uri: "x:a2" }],
        },
        { uri: "x:B", total: 4, tracks: [{ uri: "x:b0" }, { uri: "x:b1" }] },
      ],
      notFound: [],
      total: 7,
      nextOffset: 5,
    });
    const second = await call(client, "library_lookup", {
      uris: ["x:A", "x:B"],
      limit: 5,
      offset: 5,
    });
    expect(second.structuredContent).toStrictEqual({
      results: [
        { uri: "x:B", total: 4, tracks: [{ uri: "x:b2" }, { uri: "x:b3" }] },
      ],
      notFound: [],
      total: 7,
      nextOffset: null,
    });
  });

  it("Some URIs not found", async () => {
    const client = await setup();
    respondLookup({ "file:///a": [track({ uri: "file:///a" })] });
    const result = await call(client, "library_lookup", {
      uris: ["file:///missing", "file:///a"],
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toStrictEqual({
      results: [{ uri: "file:///a", total: 1, tracks: [{ uri: "file:///a" }] }],
      notFound: ["file:///missing"],
      total: 1,
      nextOffset: null,
    });
    // Partial results need no scheme check.
    expect(fake.sent).toEqual(["core.library.lookup"]);
  });

  it("removes duplicate URIs before the lookup, keeping their order", async () => {
    const client = await setup();
    respondLookup({ "file:///a": [track({ uri: "file:///a" })] });
    const result = await call(client, "library_lookup", {
      uris: ["file:///b", "file:///a", "file:///b"],
    });
    expect(fake.calls[0]?.params).toEqual({
      uris: ["file:///b", "file:///a"],
    });
    expect(result.structuredContent?.notFound).toEqual(["file:///b"]);
  });

  it("No URI found", async () => {
    const client = await setup();
    respondLookup({});
    const result = await call(client, "library_lookup", {
      uris: ["file:///music/missing.wav", "youtube:video:gone"],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      'Mopidy found nothing for "file:///music/missing.wav", "youtube:video:gone".',
    );
    expect(result.text).toContain("library_search or library_browse");
    expect(fake.sent).toEqual(["core.library.lookup", "core.get_uri_schemes"]);
  });

  it("Look up a URI whose scheme has no backend", async () => {
    const client = await setup();
    respondLookup({});
    const result = await call(client, "library_lookup", {
      uris: ["spotify:track:abc"],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('"spotify:track:abc"');
    expect(result.text).toContain("Enabled URI schemes: file, youtube.");
  });

  it("Backend returns a placeholder track", async () => {
    const client = await setup();
    respondLookup({
      "youtube:video:zzzzzzzzzzz": [
        track({
          uri: "youtube:video:zzzzzzzzzzz",
          name: null,
          artists: [artist()],
          album: album({ uri: null, name: "YouTube Playlist" }),
          length: 0,
          comment: "zzzzzzzzzzz",
        }),
      ],
    });
    const result = await call(client, "library_lookup", {
      uris: ["youtube:video:zzzzzzzzzzz"],
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toStrictEqual({
      results: [
        {
          uri: "youtube:video:zzzzzzzzzzz",
          total: 1,
          tracks: [
            { uri: "youtube:video:zzzzzzzzzzz", album: "YouTube Playlist" },
          ],
        },
      ],
      notFound: [],
      total: 1,
      nextOffset: null,
    });
  });

  it("Lookup description warns about placeholders", async () => {
    const client = await setup();
    const { tools } = await client.listTools();
    const lookup = tools.find((tool) => tool.name === "library_lookup");
    expect(lookup?.description).toContain(
      "A track without a duration may not exist on the backend",
    );
    expect(lookup?.description).toContain("Use library_browse for directories");
  });

  it("Too many URIs to look up", async () => {
    const client = await setup();
    const result = await call(client, "library_lookup", {
      uris: Array.from({ length: 51 }, (_, i) => `file:///t${String(i)}`),
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("uris");
    expect(fake.calls).toEqual([]);
  });

  it("surfaces the detail of a Mopidy ValidationError (L4)", async () => {
    const client = await setup();
    fake.respond("core.library.lookup", {});
    fake.failNext("Application error", {
      type: "ValidationError",
      message: "Expected a list of URIs, not 'x'",
      traceback: "Traceback (most recent call last): ...",
    });
    const result = await call(client, "library_lookup", { uris: ["x:y"] });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      "ValidationError: Expected a list of URIs, not 'x'",
    );
    expect(result.text).not.toContain("Traceback");
  });
});

describe("library_get_images", () => {
  it("Images for known URIs", async () => {
    const client = await setup();
    fake.respond("core.library.get_images", {
      "youtube:video:gAjR4_CbPpQ": [
        image("https://i.ytimg.com/vi/gAjR4_CbPpQ/hq720.jpg", 720, 404),
      ],
      "youtube:playlist:PL9u": [],
    });
    const result = await call(client, "library_get_images", {
      uris: ["youtube:video:gAjR4_CbPpQ", "youtube:playlist:PL9u"],
    });
    expect(result.isError).toBeFalsy();
    expect(fake.calls).toEqual([
      {
        method: "core.library.get_images",
        params: {
          uris: ["youtube:video:gAjR4_CbPpQ", "youtube:playlist:PL9u"],
        },
      },
    ]);
    expect(result.structuredContent).toStrictEqual({
      results: [
        {
          uri: "youtube:video:gAjR4_CbPpQ",
          images: [
            {
              uri: "https://i.ytimg.com/vi/gAjR4_CbPpQ/hq720.jpg",
              width: 720,
              height: 404,
            },
          ],
        },
        { uri: "youtube:playlist:PL9u", images: [] },
      ],
    });
  });

  it("returns an empty list without isError for an enabled scheme without images", async () => {
    const client = await setup();
    fake.respond("core.library.get_images", {
      "file:///music/tone-440.wav": [],
    });
    const result = await call(client, "library_get_images", {
      uris: ["file:///music/tone-440.wav", "file:///music/tone-440.wav"],
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toStrictEqual({
      results: [{ uri: "file:///music/tone-440.wav", images: [] }],
    });
    expect(fake.calls[0]?.params).toEqual({
      uris: ["file:///music/tone-440.wav"],
    });
  });

  it("Images for a URI whose scheme has no backend", async () => {
    const client = await setup();
    fake.respond("core.library.get_images", { "spotify:album:abc": [] });
    const result = await call(client, "library_get_images", {
      uris: ["spotify:album:abc"],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('"spotify:album:abc"');
    expect(result.text).toContain("Enabled URI schemes: file, youtube.");
  });

  it("Images for a mixed batch with an unhandled scheme", async () => {
    const client = await setup();
    fake.respond("core.library.get_images", {
      "spotify:album:abc": [],
      "file:///music/tone-440.wav": [],
    });
    const result = await call(client, "library_get_images", {
      uris: ["spotify:album:abc", "file:///music/tone-440.wav"],
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toStrictEqual({
      results: [
        { uri: "spotify:album:abc", images: [] },
        { uri: "file:///music/tone-440.wav", images: [] },
      ],
    });
  });
});

describe("library toolset", () => {
  it("Library tools available in read-only mode", async () => {
    const client = await setup(["--read-only"]);
    const { tools } = await client.listTools();
    const library = tools.filter((tool) => tool.name.startsWith("library_"));
    expect(library.map((tool) => tool.name)).toEqual([
      "library_browse",
      "library_search",
      "library_lookup",
      "library_get_images",
    ]);
    for (const tool of library) {
      expect(tool.annotations, tool.name).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      });
    }
  });
});
