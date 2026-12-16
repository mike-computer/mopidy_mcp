import type { Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectClient } from "../../test/helpers/connect.js";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import type { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import { playlist, ref, track } from "../../test/helpers/models.js";
import type { PlaylistModel } from "../mopidy/models.js";
import { loadConfig } from "../config.js";
import { createServer } from "../server.js";

const URL = "ws://mopidy.test:6680/mopidy/ws";

let fake: FakeMopidy;

async function setup(
  argv: string[] = [],
  options: { callTimeoutMs?: number } = {},
): Promise<Client> {
  const created = createFakeClient({ url: URL, ...options });
  fake = created.fake;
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
