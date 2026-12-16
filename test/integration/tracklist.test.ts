// Integration: tracklist tools against the dev Mopidy's `file:///music` only.
import { beforeAll, describe, expect, it } from "vitest";
import {
  MUSIC_DIR,
  addTones,
  discoverTones,
  playlistName,
  useServer,
  type AddResult,
  type Entry,
  type Options,
  type TracklistPage,
} from "./helpers.js";

describe("tracklist tools", () => {
  const server = useServer();
  let tones: string[] = [];

  beforeAll(async () => {
    tones = await discoverTones(server);
  });

  const list = (args: Record<string, unknown> = {}) =>
    server.ok<TracklistPage>("tracklist_list", args);
  const uris = async () => (await list()).items.map((item) => item.uri);

  it("List an empty tracklist", async () => {
    const page = await list();
    expect(page).toMatchObject({ items: [], total: 0, nextOffset: null });
  });

  it("Add URIs to the end of the tracklist", async () => {
    const [a, b, c] = tones as [string, string, string];
    const first = await server.ok<AddResult>("tracklist_add", { uris: [a] });
    const result = await server.ok<AddResult>("tracklist_add", {
      uris: [b, c],
    });
    expect(result).toMatchObject({ addedCount: 2, position: 1, length: 3 });
    expect(result.version).toBeGreaterThan(first.version);
    expect(await uris()).toEqual([a, b, c]);
  });

  it("Add URIs at a position", async () => {
    const [a, b, c] = tones as [string, string, string];
    await server.ok("tracklist_add", { uris: [a, b] });
    const result = await server.ok<AddResult>("tracklist_add", {
      uris: [c],
      position: 1,
    });
    expect(result.position).toBe(1);
    expect(await uris()).toEqual([a, c, b]);
  });

  it("Add at a position past the end appends", async () => {
    const [a, b] = tones as [string, string];
    await server.ok("tracklist_add", { uris: [a] });
    const result = await server.ok<AddResult>("tracklist_add", {
      uris: [b],
      position: 99,
    });
    expect(result.position).toBe(1);
    expect(await uris()).toEqual([a, b]);
  });

  it("Negative add position is rejected", async () => {
    const text = await server.fail("tracklist_add", {
      uris: [tones[0]],
      position: -1,
    });
    expect(text).toMatch(/position/i);
  });

  it("Too many URIs to add", async () => {
    const many = Array.from({ length: 51 }, () => tones[0]);
    const text = await server.fail("tracklist_add", { uris: many });
    expect(text).toMatch(/uris/i);
    expect((await list()).total).toBe(0);
  });

  it("Add a URI whose scheme has no backend", async () => {
    const text = await server.fail("tracklist_add", { uris: ["nope:x"] });
    expect(text).toContain("No enabled Mopidy backend handles");
    expect((await list()).total).toBe(0);
  });

  it("Add a missing file as a placeholder entry", async () => {
    const missing = `${MUSIC_DIR}/no-such-file.wav`;
    const result = await server.ok<AddResult>("tracklist_add", {
      uris: [missing],
    });
    expect(result.added).toHaveLength(1);
    expect(result.added[0]).toMatchObject({ uri: missing });
    expect(result.added[0]?.durationMs).toBeUndefined();
  });

  it("Add a stored playlist", async () => {
    const [a, b, c] = tones as [string, string, string];
    const playlist = await server.ok<{ uri: string }>("playlists_create", {
      name: playlistName("add-stored"),
      trackUris: [a, c],
    });
    const result = await server.ok<AddResult>("tracklist_add", {
      uris: [b, playlist.uri],
    });
    expect(result.addedCount).toBe(3);
    expect(await uris()).toEqual([b, a, c]);
  });

  it("Add an empty stored playlist", async () => {
    const playlist = await server.ok<{ uri: string }>("playlists_create", {
      name: playlistName("add-empty"),
    });
    const text = await server.fail("tracklist_add", { uris: [playlist.uri] });
    expect(text).toContain(playlist.uri);
    expect(text).toMatch(/empty/i);
    expect((await list()).total).toBe(0);
  });

  it("List a tracklist page", async () => {
    await addTones(server, tones);
    const page = await list({ limit: 2 });
    expect(page.items.map((item) => item.position)).toEqual([0, 1]);
    expect(page).toMatchObject({ total: 3, nextOffset: 2 });
  });

  it("List a later page of a long tracklist", async () => {
    await addTones(server, tones);
    const page = await list({ limit: 2, offset: 2 });
    expect(page.items.map((item) => item.position)).toEqual([2]);
    expect(page.nextOffset).toBeNull();
  });

  it("List shows the next entry and the options", async () => {
    const added = await addTones(server, tones);
    await server.ok("playback_play");
    const page = await list();
    expect(page.current).toEqual({ tlid: added.added[0]?.tlid, position: 0 });
    expect(page.nextTlid).toBe(added.added[1]?.tlid);
    expect(page.options).toEqual({
      random: false,
      repeat: false,
      single: false,
      consume: false,
    });
  });

  it("Remove entries by tlid", async () => {
    const added = await addTones(server, tones);
    const [first, second, third] = added.added as [Entry, Entry, Entry];
    const result = await server.ok<{
      removed: Entry[];
      removedCount: number;
      notFound: number[];
    }>("tracklist_remove", { tlids: [first.tlid, third.tlid] });
    expect(result.removedCount).toBe(2);
    expect(result.notFound).toEqual([]);
    expect((await list()).items.map((item) => item.tlid)).toEqual([
      second.tlid,
    ]);
  });

  it("Remove every entry of a URI", async () => {
    const [a, b] = tones as [string, string];
    await server.ok("tracklist_add", { uris: [a, b, a] });
    const result = await server.ok<{ removedCount: number }>(
      "tracklist_remove",
      { uris: [a] },
    );
    expect(result.removedCount).toBe(2);
    expect(await uris()).toEqual([b]);
  });

  it("Remove with some tlids not in the tracklist", async () => {
    const added = await addTones(server, tones, 1);
    const tlid = added.added[0]?.tlid ?? 0;
    const result = await server.ok<{
      removedCount: number;
      notFound: number[];
    }>("tracklist_remove", { tlids: [tlid, 999_999] });
    expect(result).toMatchObject({ removedCount: 1, notFound: [999_999] });
  });

  it("Remove entries that are not in the tracklist", async () => {
    await addTones(server, tones, 1);
    const text = await server.fail("tracklist_remove", { tlids: [999_999] });
    expect(text).toContain("999999");
    expect((await list()).total).toBe(1);
  });

  it("Remove requires exactly one of tlids or uris", async () => {
    const text = await server.fail("tracklist_remove", {
      tlids: [1],
      uris: [tones[0]],
    });
    expect(text).toMatch(/tlids|uris/);
    const none = await server.fail("tracklist_remove", {});
    expect(none).toMatch(/tlids|uris/);
  });

  it("Clear the tracklist", async () => {
    await addTones(server, tones);
    const result = await server.ok<{ removedCount: number }>("tracklist_clear");
    expect(result.removedCount).toBe(3);
    expect((await list()).total).toBe(0);
  });

  it("Clear an empty tracklist", async () => {
    const result = await server.ok<{ removedCount: number }>("tracklist_clear");
    expect(result.removedCount).toBe(0);
  });

  it("Move one entry to the top", async () => {
    const [a, b, c] = tones as [string, string, string];
    await addTones(server, tones);
    const result = await server.ok<{ position: number }>("tracklist_move", {
      fromPosition: 2,
      toPosition: 0,
    });
    expect(result.position).toBe(0);
    expect(await uris()).toEqual([c, a, b]);
  });

  it("Move a block of entries", async () => {
    const [a, b, c] = tones as [string, string, string];
    await addTones(server, tones);
    const result = await server.ok<{ position: number; count: number }>(
      "tracklist_move",
      { fromPosition: 0, count: 2, toPosition: 1 },
    );
    expect(result).toMatchObject({ position: 1, count: 2 });
    expect(await uris()).toEqual([c, a, b]);
  });

  it("Move to the end of the tracklist", async () => {
    const [a, b, c] = tones as [string, string, string];
    await addTones(server, tones);
    await server.ok("tracklist_move", { fromPosition: 0, toPosition: 2 });
    expect(await uris()).toEqual([b, c, a]);
  });

  it("Move to a position past the end", async () => {
    const [a, b, c] = tones as [string, string, string];
    await addTones(server, tones);
    const result = await server.ok<{ position: number }>("tracklist_move", {
      fromPosition: 0,
      toPosition: 99,
    });
    expect(result.position).toBe(2);
    expect(await uris()).toEqual([b, c, a]);
  });

  it("Move a range past the end", async () => {
    await addTones(server, tones, 2);
    const text = await server.fail("tracklist_move", {
      fromPosition: 1,
      count: 5,
      toPosition: 0,
    });
    expect(text).toMatch(/past the last entry/);
    expect((await list()).total).toBe(2);
  });

  it("Move in an empty tracklist", async () => {
    const text = await server.fail("tracklist_move", {
      fromPosition: 0,
      toPosition: 1,
    });
    expect(text).toMatch(/empty/i);
  });

  it("Shuffle the whole tracklist", async () => {
    await addTones(server, tones);
    const before = await uris();
    const result = await server.ok<{ shuffledCount: number }>(
      "tracklist_shuffle",
      {},
    );
    expect(result.shuffledCount).toBe(3);
    expect([...(await uris())].sort()).toEqual([...before].sort());
  });

  it("Shuffle the upcoming entries", async () => {
    const [a] = tones as [string];
    await addTones(server, tones);
    const result = await server.ok<{ shuffledCount: number }>(
      "tracklist_shuffle",
      { fromPosition: 1 },
    );
    expect(result.shuffledCount).toBe(2);
    expect((await uris())[0]).toBe(a);
  });

  it("Shuffle a range", async () => {
    const [a, , c] = tones as [string, string, string];
    await addTones(server, tones);
    const result = await server.ok<{ shuffledCount: number }>(
      "tracklist_shuffle",
      { fromPosition: 0, count: 2 },
    );
    expect(result.shuffledCount).toBe(2);
    expect((await uris())[2]).toBe(c);
    expect(await uris()).toContain(a);
  });

  it("Shuffle a range past the end", async () => {
    await addTones(server, tones);
    const text = await server.fail("tracklist_shuffle", {
      fromPosition: 1,
      count: 10,
    });
    expect(text).toMatch(/past the last entry|reaches past/);
  });

  it("Shuffle starting past the end", async () => {
    await addTones(server, tones);
    const text = await server.fail("tracklist_shuffle", { fromPosition: 50 });
    expect(text).toContain("past the last entry");
  });

  it("Shuffle an empty tracklist", async () => {
    const text = await server.fail("tracklist_shuffle", {});
    expect(text).toMatch(/empty/i);
  });

  it("Stale expected version stops a move", async () => {
    const added = await addTones(server, tones);
    const text = await server.fail("tracklist_move", {
      fromPosition: 1,
      toPosition: 0,
      expectedVersion: added.version - 1,
    });
    expect(text).toMatch(/changed since version/);
    expect(await uris()).toEqual(tones.slice(0, 3));
  });

  it("Matching expected version lets an add through", async () => {
    const page = await list();
    const result = await server.ok<AddResult>("tracklist_add", {
      uris: [tones[0]],
      expectedVersion: page.version,
    });
    expect(result.addedCount).toBe(1);
  });

  it("Stale expected version stops an add", async () => {
    const text = await server.fail("tracklist_add", {
      uris: [tones[0]],
      expectedVersion: 1,
    });
    expect(text).toMatch(/changed since version 1/);
    expect((await list()).total).toBe(0);
  });

  it("Stale expected version stops a shuffle", async () => {
    await addTones(server, tones);
    const text = await server.fail("tracklist_shuffle", { expectedVersion: 1 });
    expect(text).toMatch(/changed since version 1/);
  });

  it("Set repeat and single to repeat the current track", async () => {
    const result = await server.ok<Options & { changed: string[] }>(
      "tracklist_set_options",
      { repeat: true, single: true },
    );
    expect(result).toMatchObject({ repeat: true, single: true });
    expect(result.changed.sort()).toEqual(["repeat", "single"]);
    expect((await list()).options).toMatchObject({
      repeat: true,
      single: true,
    });
  });

  it("Setting an option to its current value sends nothing", async () => {
    const result = await server.ok<{ changed: string[] }>(
      "tracklist_set_options",
      { repeat: false },
    );
    expect(result.changed).toEqual([]);
  });

  it("Set options without any option", async () => {
    const text = await server.fail("tracklist_set_options", {});
    expect(text).toMatch(/at least one/i);
  });
});
