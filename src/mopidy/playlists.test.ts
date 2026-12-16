import { describe, expect, it } from "vitest";
import { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import type { Mopidy } from "./lib.js";
import { playlistsApi } from "./playlists.js";

function setup() {
  const fake = new FakeMopidy();
  fake.goOnline();
  return { fake, api: playlistsApi(fake as unknown as Mopidy) };
}

describe("playlistsApi", () => {
  it("lookup sends core.playlists.lookup with the uri", async () => {
    const { fake, api } = setup();
    fake.respond("core.playlists.lookup", null);
    await expect(api.lookup("m3u:a.m3u8")).resolves.toBeNull();
    expect(fake.calls).toEqual([
      { method: "core.playlists.lookup", params: { uri: "m3u:a.m3u8" } },
    ]);
  });

  it("getUriSchemes sends core.playlists.get_uri_schemes", async () => {
    const { fake, api } = setup();
    await expect(api.getUriSchemes()).resolves.toEqual(["m3u"]);
    expect(fake.calls).toEqual([
      { method: "core.playlists.get_uri_schemes", params: undefined },
    ]);
  });
});
