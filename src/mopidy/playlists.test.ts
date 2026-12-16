import { describe, expect, it } from "vitest";
import { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import { playlist } from "../../test/helpers/models.js";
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

describe("playlistsApi writes", () => {
  it("asList sends core.playlists.as_list without params", async () => {
    const { fake, api } = setup();
    fake.respond("core.playlists.as_list", []);
    await expect(api.asList()).resolves.toEqual([]);
    expect(fake.calls).toEqual([
      { method: "core.playlists.as_list", params: undefined },
    ]);
  });

  it("create sends uri_scheme only when given", async () => {
    const { fake, api } = setup();
    fake.respond("core.playlists.create", null);
    await expect(api.create("Mix")).resolves.toBeNull();
    await api.create("Focus", "m3u");
    expect(fake.calls).toEqual([
      { method: "core.playlists.create", params: { name: "Mix" } },
      {
        method: "core.playlists.create",
        params: { name: "Focus", uri_scheme: "m3u" },
      },
    ]);
  });

  it("save sends the playlist and delete sends the uri", async () => {
    const { fake, api } = setup();
    const saved = playlist("m3u:a.m3u8", ["file:///a"]);
    fake.respond(
      "core.playlists.save",
      (params) => (params as { playlist: unknown }).playlist,
    );
    fake.respond("core.playlists.delete", true);
    await expect(api.save(saved)).resolves.toEqual(saved);
    await expect(api.delete("m3u:a.m3u8")).resolves.toBe(true);
    expect(fake.calls).toEqual([
      { method: "core.playlists.save", params: { playlist: saved } },
      { method: "core.playlists.delete", params: { uri: "m3u:a.m3u8" } },
    ]);
  });
});
