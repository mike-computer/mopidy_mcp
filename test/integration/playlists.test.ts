// Integration: playlist tools against the dev Mopidy's m3u backend, using only
// `file:///music` tracks. Every playlist is created under a unique name prefix
// and removed again by the suite's reset hooks.
import { beforeAll, describe, expect, it } from "vitest";
import {
  addTones,
  discoverTones,
  playlistName,
  useServer,
  type PlaylistRef,
} from "./helpers.js";

interface PlaylistView extends PlaylistRef {
  tracks: { uri: string; name: string; position: number }[];
  total: number;
  nextOffset: number | null;
}

interface ListPage {
  items: { uri: string; name: string; type: string }[];
  total: number;
  nextOffset: number | null;
  uriSchemes: string[];
}

describe("playlist tools", () => {
  const server = useServer();
  let tones: string[] = [];

  beforeAll(async () => {
    tones = await discoverTones(server);
  });

  const create = (label: string, trackUris?: string[]) =>
    server.ok<PlaylistRef>("playlists_create", {
      name: playlistName(label),
      ...(trackUris ? { trackUris } : {}),
    });
  const view = (uri: string, args: Record<string, unknown> = {}) =>
    server.ok<PlaylistView>("playlists_get", { uri, ...args });
  const trackUris = async (uri: string) =>
    (await view(uri)).tracks.map((track) => track.uri);

  it("Create an empty playlist", async () => {
    const created = await create("empty");
    expect(created.name).toBe(playlistName("empty"));
    expect(created.trackCount).toBe(0);
    expect(created.uri).toMatch(/^m3u:/);
    expect((await view(created.uri)).total).toBe(0);
  });

  it("List playlists of all backends", async () => {
    const created = await create("listed");
    const page = await server.ok<ListPage>("playlists_list", { limit: 200 });
    expect(page.uriSchemes).toContain("m3u");
    expect(page.items).toContainEqual({
      uri: created.uri,
      name: created.name,
      type: "playlist",
    });
  });

  it("Playlist list is paginated", async () => {
    await create("page-a");
    await create("page-b");
    const first = await server.ok<ListPage>("playlists_list", { limit: 1 });
    expect(first.items).toHaveLength(1);
    expect(first.total).toBeGreaterThanOrEqual(2);
    expect(first.nextOffset).toBe(1);
    const second = await server.ok<ListPage>("playlists_list", {
      limit: 1,
      offset: 1,
    });
    expect(second.items[0]?.uri).not.toBe(first.items[0]?.uri);
  });

  it("Create a playlist in a chosen backend", async () => {
    const created = await server.ok<PlaylistRef>("playlists_create", {
      name: playlistName("chosen"),
      uriScheme: "m3u",
    });
    expect(created.uri).toMatch(/^m3u:/);
  });

  it("Create a playlist with tracks", async () => {
    const created = await create("with-tracks", tones.slice(0, 2));
    expect(created.trackCount).toBe(2);
    expect(await trackUris(created.uri)).toEqual(tones.slice(0, 2));
  });

  it("Create refuses an existing name", async () => {
    const created = await create("duplicate", [tones[0] ?? ""]);
    const text = await server.fail("playlists_create", {
      name: playlistName("duplicate"),
    });
    expect(text).toContain("already exists");
    expect(text).toContain(created.uri);
    expect(await trackUris(created.uri)).toEqual([tones[0]]);
  });

  it("Create in a scheme without playlist support", async () => {
    const text = await server.fail("playlists_create", {
      name: playlistName("nowhere"),
      uriScheme: "file",
    });
    expect(text).toContain("does not store playlists");
    expect(text).toContain("m3u");
  });

  it("View a playlist's tracks", async () => {
    const created = await create("view", tones);
    const playlist = await view(created.uri);
    expect(playlist).toMatchObject({
      uri: created.uri,
      name: created.name,
      total: 3,
      nextOffset: null,
    });
    expect(playlist.tracks.map((track) => track.position)).toEqual([0, 1, 2]);
  });

  it("Playlist tracks are paginated", async () => {
    const created = await create("tracks-page", tones);
    const page = await view(created.uri, { limit: 1, offset: 1 });
    expect(page.tracks).toEqual([
      expect.objectContaining({ uri: tones[1], position: 1 }),
    ]);
    expect(page).toMatchObject({ total: 3, nextOffset: 2 });
  });

  it("Playlist not found", async () => {
    const text = await server.fail("playlists_get", {
      uri: "m3u:mcp-it-no-such-playlist.m3u8",
    });
    expect(text).toContain("found nothing");
    expect(text).toContain("playlists_list");
  });

  it("Playlist URI whose scheme has no backend", async () => {
    const text = await server.fail("playlists_get", { uri: "nope:x" });
    expect(text).toContain("No enabled Mopidy backend handles");
  });

  it("URI of a backend without stored playlists", async () => {
    const text = await server.fail("playlists_get", { uri: tones[0] });
    expect(text).toContain("does not store playlists");
    expect(text).toContain("library_lookup");
  });

  it("Append tracks to a playlist", async () => {
    const created = await create("append", [tones[0] ?? ""]);
    const result = await server.ok<{ added: number; position: number }>(
      "playlists_add_tracks",
      { uri: created.uri, trackUris: tones.slice(1) },
    );
    expect(result).toMatchObject({ added: 2, position: 1 });
    expect(await trackUris(created.uri)).toEqual(tones);
  });

  it("Insert tracks at a position", async () => {
    const [a, b, c] = tones as [string, string, string];
    const created = await create("insert", [a, b]);
    const result = await server.ok<{ position: number; trackCount: number }>(
      "playlists_add_tracks",
      { uri: created.uri, trackUris: [c], position: 1 },
    );
    expect(result).toMatchObject({ position: 1, trackCount: 3 });
    expect(await trackUris(created.uri)).toEqual([a, c, b]);
  });

  it("Position beyond the end is rejected", async () => {
    const created = await create("beyond", [tones[0] ?? ""]);
    const text = await server.fail("playlists_add_tracks", {
      uri: created.uri,
      trackUris: [tones[1]],
      position: 50,
    });
    expect(text).toContain("Use a position from 0 to 1");
    expect(await trackUris(created.uri)).toEqual([tones[0]]);
  });

  it("Add to a playlist that does not exist", async () => {
    const text = await server.fail("playlists_add_tracks", {
      uri: "m3u:mcp-it-no-such-playlist.m3u8",
      trackUris: [tones[0]],
    });
    expect(text).toContain("found nothing");
  });

  it("Stored playlist URI adds its tracks", async () => {
    const source = await create("source", tones.slice(0, 2));
    const target = await create("target");
    const result = await server.ok<{ added: number }>("playlists_add_tracks", {
      uri: target.uri,
      trackUris: [source.uri],
    });
    expect(result.added).toBe(2);
    expect(await trackUris(target.uri)).toEqual(tones.slice(0, 2));
  });

  it("Both or neither track source is rejected", async () => {
    const created = await create("sources");
    const both = await server.fail("playlists_add_tracks", {
      uri: created.uri,
      trackUris: [tones[0]],
      fromTracklist: true,
    });
    expect(both).toMatch(/trackUris|fromTracklist/);
    const neither = await server.fail("playlists_add_tracks", {
      uri: created.uri,
    });
    expect(neither).toMatch(/trackUris|fromTracklist/);
    expect((await view(created.uri)).total).toBe(0);
  });

  it("Save the tracklist as a new playlist", async () => {
    await addTones(server, tones);
    const created = await server.ok<PlaylistRef>("playlists_create", {
      name: playlistName("saved"),
      fromTracklist: true,
    });
    expect(created.trackCount).toBe(3);
    expect(await trackUris(created.uri)).toEqual(tones);
  });

  it("Append the tracklist to a playlist", async () => {
    const created = await create("append-tracklist", [tones[2] ?? ""]);
    await addTones(server, tones, 2);
    const result = await server.ok<{ added: number; trackCount: number }>(
      "playlists_add_tracks",
      { uri: created.uri, fromTracklist: true },
    );
    expect(result).toMatchObject({ added: 2, trackCount: 3 });
    expect(await trackUris(created.uri)).toEqual([
      tones[2],
      tones[0],
      tones[1],
    ]);
  });

  it("Save an empty tracklist", async () => {
    const text = await server.fail("playlists_create", {
      name: playlistName("nothing"),
      fromTracklist: true,
    });
    expect(text).toMatch(/empty/i);
    const page = await server.ok<ListPage>("playlists_list", { limit: 200 });
    expect(page.items.map((item) => item.name)).not.toContain(
      playlistName("nothing"),
    );
  });

  it("Concurrent additions to one playlist keep both", async () => {
    const created = await create("concurrent");
    await Promise.all([
      server.ok("playlists_add_tracks", {
        uri: created.uri,
        trackUris: [tones[0]],
      }),
      server.ok("playlists_add_tracks", {
        uri: created.uri,
        trackUris: [tones[1]],
      }),
    ]);
    expect((await trackUris(created.uri)).sort()).toEqual(
      [tones[0], tones[1]].sort(),
    );
  });

  it("Remove tracks by position", async () => {
    const [a, b, c] = tones as [string, string, string];
    const created = await create("remove", [a, b, c]);
    const result = await server.ok<{ removed: number; trackCount: number }>(
      "playlists_remove_tracks",
      {
        uri: created.uri,
        tracks: [
          { position: 0, uri: a },
          { position: 2, uri: c },
        ],
      },
    );
    expect(result).toMatchObject({ removed: 2, trackCount: 1 });
    expect(await trackUris(created.uri)).toEqual([b]);
  });

  it("Duplicate positions are rejected", async () => {
    const created = await create("dup-positions", tones);
    const text = await server.fail("playlists_remove_tracks", {
      uri: created.uri,
      tracks: [
        { position: 0, uri: tones[0] },
        { position: 0, uri: tones[0] },
      ],
    });
    expect(text).toMatch(/position/i);
    expect((await view(created.uri)).total).toBe(3);
  });

  it("Stale position is rejected", async () => {
    const created = await create("stale", tones);
    const text = await server.fail("playlists_remove_tracks", {
      uri: created.uri,
      tracks: [{ position: 0, uri: tones[1] }],
    });
    expect(text).toContain("the playlist may have changed");
    expect((await view(created.uri)).total).toBe(3);
  });

  it("Position past the end is rejected", async () => {
    const created = await create("past-end", [tones[0] ?? ""]);
    const text = await server.fail("playlists_remove_tracks", {
      uri: created.uri,
      tracks: [{ position: 9, uri: tones[0] }],
    });
    expect(text).toMatch(/position 9/);
    expect((await view(created.uri)).total).toBe(1);
  });

  it("Remove tracks from a playlist that does not exist", async () => {
    const text = await server.fail("playlists_remove_tracks", {
      uri: "m3u:mcp-it-no-such-playlist.m3u8",
      tracks: [{ position: 0, uri: tones[0] }],
    });
    expect(text).toContain("found nothing");
  });

  it("Delete a playlist", async () => {
    const created = await create("delete", tones);
    const result = await server.ok<PlaylistRef>("playlists_delete", {
      uri: created.uri,
    });
    expect(result).toMatchObject({ uri: created.uri, trackCount: 3 });
    const page = await server.ok<ListPage>("playlists_list", { limit: 200 });
    expect(page.items.map((item) => item.uri)).not.toContain(created.uri);
    expect(await server.fail("playlists_get", { uri: created.uri })).toContain(
      "found nothing",
    );
  });

  it("Delete a playlist that does not exist", async () => {
    const text = await server.fail("playlists_delete", {
      uri: "m3u:mcp-it-no-such-playlist.m3u8",
    });
    expect(text).toContain("found nothing");
  });
});
