import type { Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectClient } from "../../test/helpers/connect.js";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import type { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import {
  album,
  artist,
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
