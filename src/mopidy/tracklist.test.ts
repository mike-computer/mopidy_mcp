import { describe, expect, it } from "vitest";
import { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import type { Mopidy } from "./lib.js";
import {
  tracklistApi,
  type TracklistCriteria,
  type TracklistOptions,
} from "./tracklist.js";

function setup() {
  const fake = new FakeMopidy();
  fake.goOnline();
  return { fake, api: tracklistApi(fake as unknown as Mopidy) };
}

describe("tracklistApi", () => {
  it("add sends the uris, and at_position only when given", async () => {
    const { fake, api } = setup();
    fake.respond("core.tracklist.add", []);
    await api.add(["file:///a"]);
    await api.add(["file:///a"], 0);
    expect(fake.calls).toEqual([
      { method: "core.tracklist.add", params: { uris: ["file:///a"] } },
      {
        method: "core.tracklist.add",
        params: { uris: ["file:///a"], at_position: 0 },
      },
    ]);
  });

  it("remove sends the given criteria lists unchanged", async () => {
    const { fake, api } = setup();
    fake.respond("core.tracklist.remove", []);
    await api.remove({ tlid: [1] });
    await api.remove({ uri: ["file:///a"] });
    await api.remove({ tlid: [1, 2], uri: ["file:///a"] });
    expect(fake.calls).toEqual([
      { method: "core.tracklist.remove", params: { criteria: { tlid: [1] } } },
      {
        method: "core.tracklist.remove",
        params: { criteria: { uri: ["file:///a"] } },
      },
      {
        method: "core.tracklist.remove",
        params: { criteria: { tlid: [1, 2], uri: ["file:///a"] } },
      },
    ]);
  });

  const emptyCriteria: TracklistCriteria[] = [
    {},
    { tlid: [] },
    { uri: [] },
    { tlid: [], uri: [] },
    { tlid: [1], uri: [] },
    { tlid: [], uri: ["file:///a"] },
  ];

  it.each(emptyCriteria.map((criteria) => [criteria]))(
    "remove refuses criteria that are empty or contain an empty list: %j",
    async (criteria) => {
      const { fake, api } = setup();
      fake.respond("core.tracklist.remove", []);
      await expect(api.remove(criteria)).rejects.toThrow(
        "Refusing to send tracklist.remove with empty criteria",
      );
      expect(fake.calls).toEqual([]);
    },
  );

  it("index sends {} without a tlid and { tlid } with one", async () => {
    const { fake, api } = setup();
    fake.respond("core.tracklist.index", 3);
    await expect(api.index()).resolves.toBe(3);
    await api.index(5);
    expect(fake.calls).toEqual([
      { method: "core.tracklist.index", params: {} },
      { method: "core.tracklist.index", params: { tlid: 5 } },
    ]);
  });

  it("shuffle sends end only when given, and move sends start, end and to_position", async () => {
    const { fake, api } = setup();
    fake.respond("core.tracklist.shuffle", null);
    fake.respond("core.tracklist.move", null);
    await api.shuffle(2);
    await api.shuffle(1, 4);
    await api.move(0, 1, 5);
    expect(fake.calls).toEqual([
      { method: "core.tracklist.shuffle", params: { start: 2 } },
      { method: "core.tracklist.shuffle", params: { start: 1, end: 4 } },
      {
        method: "core.tracklist.move",
        params: { start: 0, end: 1, to_position: 5 },
      },
    ]);
    expect(fake.calls[0]?.params).not.toHaveProperty("end");
  });

  it("clear, slice, getLength, getVersion and getEotTlid send their methods", async () => {
    const { fake, api } = setup();
    fake.respond("core.tracklist.clear", null);
    fake.respond("core.tracklist.slice", []);
    fake.respond("core.tracklist.get_length", 4);
    fake.respond("core.tracklist.get_version", 9);
    fake.respond("core.tracklist.get_eot_tlid", null);
    await api.clear();
    await expect(api.slice(50, 100)).resolves.toEqual([]);
    await expect(api.getLength()).resolves.toBe(4);
    await expect(api.getVersion()).resolves.toBe(9);
    await expect(api.getEotTlid()).resolves.toBeNull();
    expect(fake.calls).toEqual([
      { method: "core.tracklist.clear", params: undefined },
      { method: "core.tracklist.slice", params: { start: 50, end: 100 } },
      { method: "core.tracklist.get_length", params: undefined },
      { method: "core.tracklist.get_version", params: undefined },
      { method: "core.tracklist.get_eot_tlid", params: undefined },
    ]);
  });

  it("getOptions sends the four getters, and setOption sends one setter with value", async () => {
    const { fake, api } = setup();
    fake.respond("core.tracklist.get_random", false);
    fake.respond("core.tracklist.get_repeat", true);
    fake.respond("core.tracklist.get_single", false);
    fake.respond("core.tracklist.get_consume", true);
    fake.respond("core.tracklist.set_repeat", null);
    await expect(api.getOptions()).resolves.toEqual({
      random: false,
      repeat: true,
      single: false,
      consume: true,
    });
    await api.setOption("repeat", true);
    expect(
      fake.calls
        .map((call) => call.method)
        .slice(0, 4)
        .sort(),
    ).toEqual([
      "core.tracklist.get_consume",
      "core.tracklist.get_random",
      "core.tracklist.get_repeat",
      "core.tracklist.get_single",
    ]);
    expect(fake.calls[4]).toEqual({
      method: "core.tracklist.set_repeat",
      params: { value: true },
    });
  });

  const setters: [keyof TracklistOptions, string][] = [
    ["random", "core.tracklist.set_random"],
    ["single", "core.tracklist.set_single"],
    ["consume", "core.tracklist.set_consume"],
  ];

  it.each(setters)("setOption(%s) sends %s", async (name, method) => {
    const { fake, api } = setup();
    fake.respond(method, null);
    await api.setOption(name, false);
    expect(fake.calls).toEqual([{ method, params: { value: false } }]);
  });

  it("getNextTlid and getPreviousTlid send their method without params", async () => {
    const { fake, api } = setup();
    fake.respond("core.tracklist.get_next_tlid", 11);
    fake.respond("core.tracklist.get_previous_tlid", null);
    await expect(api.getNextTlid()).resolves.toBe(11);
    await expect(api.getPreviousTlid()).resolves.toBeNull();
    expect(fake.calls).toEqual([
      { method: "core.tracklist.get_next_tlid", params: undefined },
      { method: "core.tracklist.get_previous_tlid", params: undefined },
    ]);
  });
});
