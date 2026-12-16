import { describe, expect, it } from "vitest";
import { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import { controller, type Mopidy } from "./lib.js";
import { libraryApi } from "./library.js";

function setup() {
  const fake = new FakeMopidy();
  fake.goOnline();
  return { fake, api: libraryApi(fake as unknown as Mopidy) };
}

describe("libraryApi", () => {
  it("browse sends core.library.browse with a null uri for the roots", async () => {
    const { fake, api } = setup();
    fake.respond("core.library.browse", []);
    await api.browse(null);
    await api.browse("file:///music");
    expect(fake.calls).toEqual([
      { method: "core.library.browse", params: { uri: null } },
      { method: "core.library.browse", params: { uri: "file:///music" } },
    ]);
  });

  it("search sends core.library.search without uris when none are given", async () => {
    const { fake, api } = setup();
    fake.respond("core.library.search", []);
    await api.search({ query: { any: ["daft punk"] }, exact: false });
    await api.search({
      query: { artist: ["Daft Punk"] },
      uris: ["file:"],
      exact: true,
    });
    expect(fake.calls).toEqual([
      {
        method: "core.library.search",
        params: { query: { any: ["daft punk"] }, exact: false },
      },
      {
        method: "core.library.search",
        params: {
          query: { artist: ["Daft Punk"] },
          uris: ["file:"],
          exact: true,
        },
      },
    ]);
  });

  it("lookup sends core.library.lookup with the uris", async () => {
    const { fake, api } = setup();
    fake.respond("core.library.lookup", { "file:///a": [] });
    await expect(api.lookup(["file:///a"])).resolves.toEqual({
      "file:///a": [],
    });
    expect(fake.calls).toEqual([
      { method: "core.library.lookup", params: { uris: ["file:///a"] } },
    ]);
  });

  it("getImages sends core.library.get_images with the uris", async () => {
    const { fake, api } = setup();
    fake.respond("core.library.get_images", { "file:///a": [] });
    await expect(api.getImages(["file:///a"])).resolves.toEqual({
      "file:///a": [],
    });
    expect(fake.calls).toEqual([
      { method: "core.library.get_images", params: { uris: ["file:///a"] } },
    ]);
  });
});

describe("controller", () => {
  it("returns the controller when the core API is loaded", () => {
    const fake = new FakeMopidy();
    expect(controller(fake as unknown as Mopidy, "library")).toBe(fake.library);
  });

  it("throws when the controller is missing", () => {
    // A mopidy.js instance before core.describe has created its controllers.
    expect(() => controller({} as unknown as Mopidy, "playback")).toThrow(
      "Mopidy core API is not loaded",
    );
  });
});
