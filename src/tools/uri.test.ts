import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import { MopidyTimeoutError, MopidyUnknownUriError } from "../mopidy/errors.js";
import {
  assertSchemesEnabled,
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
