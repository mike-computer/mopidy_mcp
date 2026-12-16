// Integration: library tools against the dev Mopidy's `file:///music` only.
import { describe, expect, it } from "vitest";
import { MUSIC_DIR, discoverTones, useServer } from "./helpers.js";

interface Page {
  items: { uri: string; name: string; type: string }[];
  total: number;
  nextOffset: number | null;
}

interface LookupResult {
  results: {
    uri: string;
    total: number;
    tracks: { uri: string; name: string; durationMs?: number }[];
  }[];
  notFound: string[];
  total: number;
}

describe("library tools", () => {
  const server = useServer();

  it("Browse backend roots", async () => {
    const page = await server.ok<Page>("library_browse");
    expect(page.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ uri: MUSIC_DIR, type: "directory" }),
      ]),
    );
  });

  it("Browse a directory", async () => {
    const page = await server.ok<Page>("library_browse", { uri: MUSIC_DIR });
    expect(page.total).toBe(3);
    expect(page.nextOffset).toBeNull();
    for (const item of page.items) {
      expect(item.type).toBe("track");
      expect(item.uri.startsWith(`${MUSIC_DIR}/`)).toBe(true);
    }
  });

  it("Browse page beyond the first", async () => {
    const first = await server.ok<Page>("library_browse", {
      uri: MUSIC_DIR,
      limit: 1,
    });
    expect(first.items).toHaveLength(1);
    expect(first.nextOffset).toBe(1);
    const second = await server.ok<Page>("library_browse", {
      uri: MUSIC_DIR,
      limit: 1,
      offset: first.nextOffset ?? 0,
    });
    expect(second.items).toHaveLength(1);
    expect(second.items[0]?.uri).not.toBe(first.items[0]?.uri);
    expect(second.total).toBe(3);
  });

  it("Offset past the end", async () => {
    const page = await server.ok<Page>("library_browse", {
      uri: MUSIC_DIR,
      offset: 50,
    });
    expect(page.items).toEqual([]);
    expect(page.total).toBe(3);
    expect(page.nextOffset).toBeNull();
  });

  it("Browse an empty or unknown directory", async () => {
    const page = await server.ok<Page>("library_browse", {
      uri: `${MUSIC_DIR}/no-such-directory`,
    });
    expect(page.items).toEqual([]);
    expect(page.total).toBe(0);
  });

  it("Browse a URI whose scheme has no backend", async () => {
    const text = await server.fail("library_browse", { uri: "nope:dir" });
    expect(text).toContain("No enabled Mopidy backend handles");
    expect(text).toContain("file");
  });

  it("Search without any query field", async () => {
    const text = await server.fail("library_search", {});
    expect(text).toMatch(/query/i);
  });

  it("Backend does not support search", async () => {
    const text = await server.fail("library_search", {
      query: "tone",
      uris: [MUSIC_DIR],
    });
    expect(text).toContain("cannot search");
    expect(text).toContain("library_browse");
  });

  it("Search scoped to a scheme without a backend", async () => {
    const text = await server.fail("library_search", {
      query: "tone",
      uris: ["nope:x"],
    });
    expect(text).toContain("No enabled Mopidy backend handles");
  });

  it("Look up a track URI", async () => {
    const [tone] = await discoverTones(server);
    const lookup = await server.ok<LookupResult>("library_lookup", {
      uris: [tone],
    });
    expect(lookup.notFound).toEqual([]);
    expect(lookup.results).toHaveLength(1);
    expect(lookup.results[0]?.tracks[0]).toMatchObject({ uri: tone });
    expect(lookup.results[0]?.tracks[0]?.durationMs).toBeGreaterThan(25_000);
  });

  it("Backend returns a placeholder track", async () => {
    const missing = `${MUSIC_DIR}/no-such-file.wav`;
    const lookup = await server.ok<LookupResult>("library_lookup", {
      uris: [missing],
    });
    expect(lookup.results[0]?.tracks).toEqual([
      { uri: missing, name: "no-such-file.wav" },
    ]);
  });

  it("Look up a URI whose scheme has no backend", async () => {
    const text = await server.fail("library_lookup", { uris: ["nope:x"] });
    expect(text).toContain("No enabled Mopidy backend handles");
  });

  it("Too many URIs to look up", async () => {
    const uris = Array.from(
      { length: 51 },
      (_, index) => `${MUSIC_DIR}/${String(index)}.wav`,
    );
    const text = await server.fail("library_lookup", { uris });
    expect(text).toMatch(/uris/i);
  });

  it("Images for known URIs", async () => {
    const [tone] = await discoverTones(server);
    const images = await server.ok<{
      results: { uri: string; images: unknown[] }[];
    }>("library_get_images", { uris: [tone] });
    expect(images.results).toHaveLength(1);
    expect(images.results[0]?.uri).toBe(tone);
    expect(Array.isArray(images.results[0]?.images)).toBe(true);
  });

  it("Images for a URI whose scheme has no backend", async () => {
    const text = await server.fail("library_get_images", {
      uris: ["nope:x"],
    });
    expect(text).toContain("No enabled Mopidy backend handles");
  });
});
