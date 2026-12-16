import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import { playlist } from "../../test/helpers/models.js";
import {
  MopidyServerError,
  MopidyTimeoutError,
  MopidyUnknownUriError,
} from "../mopidy/errors.js";
import {
  assertSchemesEnabled,
  expandPlaylistUris,
  findUnhandledUris,
  uriField,
  uriScheme,
  urisField,
} from "./uri.js";

describe("uriField", () => {
  const field = uriField("A URI.");

  it.each(["file:", "file:///music", "youtube:video:abc", "yt:channel:x"])(
    "accepts %j",
    (uri) => {
      expect(field.parse(uri)).toBe(uri);
    },
  );

  it.each(["notauri", "", "  ", ":x", `file:${"x".repeat(2048)}`])(
    "rejects %j",
    (uri) => {
      expect(field.safeParse(uri).success).toBe(false);
    },
  );

  it("explains that a URI with a scheme is expected", () => {
    const result = field.safeParse("notauri");
    expect(result.error?.issues[0]?.message).toContain("with a scheme");
    expect(result.error?.issues[0]?.message).toContain("file:");
  });

  it("keeps its description", () => {
    expect(field.description).toBe("A URI.");
  });
});

describe("urisField", () => {
  const field = urisField("URIs.", 3);

  it("accepts 1 to max URIs", () => {
    expect(field.parse(["file:"])).toEqual(["file:"]);
    expect(field.safeParse(["a:", "b:", "c:"]).success).toBe(true);
  });

  it("rejects an empty list, too many URIs and a malformed URI", () => {
    expect(field.safeParse([]).success).toBe(false);
    expect(field.safeParse(["a:", "b:", "c:", "d:"]).success).toBe(false);
    expect(field.safeParse(["file:", "notauri"]).success).toBe(false);
    expect(field.description).toBe("URIs.");
  });
});

describe("uriScheme", () => {
  it("is the lowercase text before the first colon", () => {
    expect(uriScheme("YouTube:video:x")).toBe("youtube");
    expect(uriScheme("file:///music")).toBe("file");
  });
});

describe("scheme check", () => {
  beforeEach(() => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function online() {
    const { client, fake } = createFakeClient();
    fake.uriSchemes = ["file", "youtube"];
    fake.goOnline();
    return { client, fake };
  }

  it("findUnhandledUris returns the unhandled URIs in input order with the enabled schemes", async () => {
    const { client, fake } = online();
    await expect(
      findUnhandledUris(client, [
        "spotify:track:a",
        "file:///music",
        "YouTube:video:x",
        "bogus:x",
      ]),
    ).resolves.toEqual({
      unhandled: ["spotify:track:a", "bogus:x"],
      enabledSchemes: ["file", "youtube"],
    });
    expect(fake.sent).toEqual(["core.get_uri_schemes"]);
  });

  it("assertSchemesEnabled resolves when every scheme is enabled", async () => {
    const { client } = online();
    await expect(
      assertSchemesEnabled(client, ["file:///a", "youtube:video:x"]),
    ).resolves.toBeUndefined();
  });

  it("assertSchemesEnabled throws MopidyUnknownUriError with only the unhandled URIs", async () => {
    const { client } = online();
    const error: unknown = await assertSchemesEnabled(client, [
      "file:///a",
      "spotify:track:abc",
    ]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MopidyUnknownUriError);
    expect((error as MopidyUnknownUriError).uris).toEqual([
      "spotify:track:abc",
    ]);
    expect((error as MopidyUnknownUriError).enabledSchemes).toEqual([
      "file",
      "youtube",
    ]);
  });

  it("both propagate MopidyTimeoutError when the scheme request hangs", async () => {
    vi.useFakeTimers();
    const { client, fake } = createFakeClient({ callTimeoutMs: 1000 });
    fake.goOnline();
    fake.hangNext();
    const find = findUnhandledUris(client, ["spotify:x"]);
    const findAssertion =
      expect(find).rejects.toBeInstanceOf(MopidyTimeoutError);
    await vi.advanceTimersByTimeAsync(1000);
    await findAssertion;

    fake.hangNext();
    const assert = assertSchemesEnabled(client, ["spotify:x"]);
    const assertAssertion =
      expect(assert).rejects.toBeInstanceOf(MopidyTimeoutError);
    await vi.advanceTimersByTimeAsync(1000);
    await assertAssertion;
  });
});

describe("expandPlaylistUris", () => {
  const A = "file:///music/a.wav";
  const B = "file:///music/b.wav";
  const C = "file:///music/c.wav";

  function online() {
    const { client, fake } = createFakeClient();
    fake.goOnline();
    fake.respond("core.playlists.lookup", (params) => {
      const { uri } = params as { uri: string };
      if (uri === "m3u:mix") return playlist(uri, [B, C, B]);
      if (uri === "m3u:empty") return playlist(uri, []);
      return null;
    });
    return { client, fake };
  }

  const lookups = (fake: { calls: { method: string; params: unknown }[] }) =>
    fake.calls.filter((call) => call.method === "core.playlists.lookup");

  it("expandPlaylistUris replaces a stored playlist by its track URIs in order", async () => {
    const { client } = online();
    await expect(expandPlaylistUris(client, [A, "m3u:mix"])).resolves.toEqual({
      uris: [A, B, C, B],
      emptyPlaylists: [],
    });
  });

  it("expandPlaylistUris keeps a URI that lookup returns null for", async () => {
    const { client } = online();
    await expect(
      expandPlaylistUris(client, [A, "m3u:gone", "m3u:mix"]),
    ).resolves.toEqual({
      uris: [A, "m3u:gone", B, C, B],
      emptyPlaylists: [],
    });
  });

  it("expandPlaylistUris reports empty playlists once", async () => {
    const { client } = online();
    await expect(
      expandPlaylistUris(client, ["m3u:empty", "m3u:empty"]),
    ).resolves.toEqual({ uris: [], emptyPlaylists: ["m3u:empty"] });
  });

  it("expandPlaylistUris looks each playlist up once", async () => {
    const { client, fake } = online();
    await expect(
      expandPlaylistUris(client, ["m3u:mix", A, "m3u:mix"]),
    ).resolves.toEqual({ uris: [B, C, B, A, B, C, B], emptyPlaylists: [] });
    expect(lookups(fake)).toEqual([
      { method: "core.playlists.lookup", params: { uri: "m3u:mix" } },
    ]);
  });

  it("expandPlaylistUris sends no lookup without a playlist scheme", async () => {
    const { client, fake } = online();
    await expect(expandPlaylistUris(client, [A, B])).resolves.toEqual({
      uris: [A, B],
      emptyPlaylists: [],
    });
    expect(fake.calls.map((call) => call.method)).toEqual([
      "core.playlists.get_uri_schemes",
    ]);
  });

  it("expandPlaylistUris matches schemes case-insensitively, as Mopidy does", async () => {
    const { client, fake } = online();
    await expandPlaylistUris(client, ["M3U:mix"]);
    expect(lookups(fake)).toEqual([
      { method: "core.playlists.lookup", params: { uri: "M3U:mix" } },
    ]);
  });

  it("expandPlaylistUris propagates a lookup failure", async () => {
    const { client, fake } = online();
    fake.failOn("core.playlists.lookup", "Application error", {
      type: "ValidationError",
      message: "bad",
    });
    await expect(
      expandPlaylistUris(client, ["m3u:mix"]),
    ).rejects.toBeInstanceOf(MopidyServerError);
  });
});
