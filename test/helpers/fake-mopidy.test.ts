import { ConnectionError, ServerError } from "../../src/mopidy/lib.js";
import { describe, expect, it, vi } from "vitest";
import { FakeMopidy } from "./fake-mopidy.js";

describe("FakeMopidy", () => {
  it("emits state events like mopidy.js", () => {
    const fake = new FakeMopidy();
    const online = vi.fn();
    const offline = vi.fn();
    const state = vi.fn();
    fake.on("state:online", online);
    fake.on("state:offline", offline);
    fake.on("state", state);

    fake.goOnline();
    fake.goOffline();

    expect(online).toHaveBeenCalledOnce();
    expect(offline).toHaveBeenCalledOnce();
    expect(state.mock.calls).toEqual([["state:online"], ["state:offline"]]);
  });

  it("rejects calls with ConnectionError while offline and does not send them", async () => {
    const fake = new FakeMopidy();
    await expect(fake.getVersion()).rejects.toBeInstanceOf(ConnectionError);
    expect(fake.sent).toEqual([]);
  });

  it("answers scripted results while online", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.version = "4.1.0";
    fake.uriSchemes = ["file"];
    await expect(fake.getVersion()).resolves.toBe("4.1.0");
    await expect(fake.getUriSchemes()).resolves.toEqual(["file"]);
    expect(fake.sent).toEqual(["core.get_version", "core.get_uri_schemes"]);
  });

  it("failNext rejects the next call with ServerError", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.failNext("Unknown URI");
    await expect(fake.getVersion()).rejects.toThrow(ServerError);
    await expect(fake.getVersion()).resolves.toBe("4.0.0");
  });

  it("hangNext keeps the call pending until released", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.hangNext();
    const call = fake.getVersion();
    expect(fake.pendingCount).toBe(1);
    fake.releaseHung();
    await expect(call).resolves.toBe("4.0.0");
    expect(fake.pendingCount).toBe(0);
  });

  it("going offline rejects hung calls with ConnectionError('WebSocket closed')", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.hangNext();
    const call = fake.getVersion();
    fake.goOffline();
    await expect(call).rejects.toThrow("WebSocket closed");
  });

  it("close goes offline and records closure", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    await fake.close();
    expect(fake.closed).toBe(true);
    expect(fake.online).toBe(false);
  });

  it("failNext sets the error data like mopidy.js", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.failNext("Application error", { type: "ValidationError" });
    const error: unknown = await fake.getVersion().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServerError);
    expect((error as InstanceType<typeof ServerError>).data).toEqual({
      type: "ValidationError",
    });
  });

  describe("controller scripting", () => {
    it("returns a scripted answer and records the call with its params", async () => {
      const fake = new FakeMopidy();
      fake.goOnline();
      fake.respond("core.library.browse", [{ uri: "file:///music" }]);
      await expect(fake.library.browse({ uri: null })).resolves.toEqual([
        { uri: "file:///music" },
      ]);
      expect(fake.calls).toEqual([
        { method: "core.library.browse", params: { uri: null } },
      ]);
      expect(fake.sent).toEqual(["core.library.browse"]);
    });

    it("passes the params to a scripted answer function", async () => {
      const fake = new FakeMopidy();
      fake.goOnline();
      fake.respond("core.library.lookup", (params) => {
        const { uris } = params as { uris: string[] };
        return Object.fromEntries(uris.map((uri) => [uri, []]));
      });
      fake.respond("core.library.search", []);
      fake.respond("core.library.get_images", {});
      await expect(
        fake.library.lookup({ uris: ["file:///a", "file:///b"] }),
      ).resolves.toEqual({ "file:///a": [], "file:///b": [] });
      await expect(
        fake.library.search({ query: { any: ["x"] } }),
      ).resolves.toEqual([]);
      await expect(
        fake.library.getImages({ uris: ["file:///a"] }),
      ).resolves.toEqual({});
      expect(fake.calls.map((call) => call.method)).toEqual([
        "core.library.lookup",
        "core.library.search",
        "core.library.get_images",
      ]);
    });

    it("hangNext applies to library calls", async () => {
      const fake = new FakeMopidy();
      fake.goOnline();
      fake.respond("core.library.browse", []);
      fake.hangNext();
      const call = fake.library.browse({ uri: null });
      expect(fake.pendingCount).toBe(1);
      fake.releaseHung();
      await expect(call).resolves.toEqual([]);
    });

    it("goOffline applies to library calls", async () => {
      const fake = new FakeMopidy();
      fake.respond("core.library.browse", []);
      await expect(fake.library.browse({ uri: null })).rejects.toBeInstanceOf(
        ConnectionError,
      );
      fake.goOnline();
      fake.hangNext();
      const call = fake.library.browse({ uri: null });
      fake.goOffline();
      await expect(call).rejects.toThrow("WebSocket closed");
    });

    it("rejects an unscripted method and records it in unexpectedCalls", async () => {
      const fake = new FakeMopidy();
      fake.goOnline();
      const error: unknown = await fake.library
        .lookup({ uris: ["file:///a"] })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(ServerError);
      expect((error as Error).message).toContain("core.library.lookup");
      expect(fake.unexpectedCalls).toEqual([
        { method: "core.library.lookup", params: { uris: ["file:///a"] } },
      ]);
    });

    it("does not record core.get_version or core.get_uri_schemes as unexpected", async () => {
      const fake = new FakeMopidy();
      fake.goOnline();
      await fake.getVersion();
      await fake.getUriSchemes();
      expect(fake.unexpectedCalls).toEqual([]);
      expect(fake.calls.map((call) => call.method)).toEqual([
        "core.get_version",
        "core.get_uri_schemes",
      ]);
    });
  });
});

describe("FakeMopidy tracklist, playback and playlists", () => {
  it("returns a scripted core.tracklist.slice answer and records it with its params", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.respond("core.tracklist.slice", [{ tlid: 1 }]);
    await expect(fake.tracklist.slice({ start: 0, end: 50 })).resolves.toEqual([
      { tlid: 1 },
    ]);
    expect(fake.calls).toEqual([
      { method: "core.tracklist.slice", params: { start: 0, end: 50 } },
    ]);
  });

  it("rejects an unscripted core.tracklist.clear and records it in unexpectedCalls", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    await expect(fake.tracklist.clear()).rejects.toThrow(
      "core.tracklist.clear",
    );
    expect(fake.unexpectedCalls).toEqual([
      { method: "core.tracklist.clear", params: undefined },
    ]);
  });

  it("routes every tracklist, playback and playlists method under its Mopidy name", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    const methods = {
      add: "add",
      remove: "remove",
      clear: "clear",
      move: "move",
      shuffle: "shuffle",
      slice: "slice",
      getLength: "get_length",
      getVersion: "get_version",
      index: "index",
      getEotTlid: "get_eot_tlid",
      getRandom: "get_random",
      getRepeat: "get_repeat",
      getSingle: "get_single",
      getConsume: "get_consume",
      setRandom: "set_random",
      setRepeat: "set_repeat",
      setSingle: "set_single",
      setConsume: "set_consume",
    } as const;
    for (const name of Object.values(methods))
      fake.respond(`core.tracklist.${name}`, null);
    fake.respond("core.playback.get_current_tl_track", null);
    fake.respond("core.playlists.lookup", null);
    for (const key of Object.keys(methods) as (keyof typeof methods)[])
      await fake.tracklist[key]({});
    await fake.playback.getCurrentTlTrack();
    await fake.playlists.lookup({ uri: "m3u:a" });
    await fake.playlists.getUriSchemes();
    expect(fake.sent).toEqual([
      ...Object.values(methods).map((name) => `core.tracklist.${name}`),
      "core.playback.get_current_tl_track",
      "core.playlists.lookup",
      "core.playlists.get_uri_schemes",
    ]);
    expect(fake.unexpectedCalls).toEqual([]);
  });

  it("answers fake.playlists.getUriSchemes() with m3u without scripting", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    await expect(fake.playlists.getUriSchemes()).resolves.toEqual(["m3u"]);
    fake.playlistUriSchemes = ["m3u", "spotify"];
    await expect(fake.playlists.getUriSchemes()).resolves.toEqual([
      "m3u",
      "spotify",
    ]);
  });

  it("failOn fails only the next call of that method", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.respond("core.tracklist.get_length", 5);
    fake.respond("core.tracklist.move", null);
    const data = { type: "AssertionError", message: "m" };
    fake.failOn("core.tracklist.move", "Application error", data);
    await expect(fake.tracklist.getLength()).resolves.toBe(5);
    const error: unknown = await fake.tracklist
      .move({ start: 0, end: 1, to_position: 2 })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServerError);
    expect((error as InstanceType<typeof ServerError>).data).toEqual(data);
    expect(fake.calls.map((call) => call.method)).toEqual([
      "core.tracklist.get_length",
      "core.tracklist.move",
    ]);
    await expect(
      fake.tracklist.move({ start: 0, end: 1, to_position: 2 }),
    ).resolves.toBeNull();
  });

  it("failOn is checked before failNext", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.respond("core.tracklist.move", null);
    fake.failNext("next");
    fake.failOn("core.tracklist.move", "on move");
    await expect(fake.tracklist.move({})).rejects.toThrow("on move");
    await expect(fake.getVersion()).rejects.toThrow("next");
  });

  it("a method with only a queued failOn is not an unexpected call", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.failOn("core.tracklist.add", "Application error");
    await expect(fake.tracklist.add({ uris: ["file:///a"] })).rejects.toThrow(
      ServerError,
    );
    expect(fake.unexpectedCalls).toEqual([]);
    expect(fake.calls).toEqual([
      { method: "core.tracklist.add", params: { uris: ["file:///a"] } },
    ]);
  });

  it("failOn while offline rejects with ConnectionError and keeps the failure queued", async () => {
    const fake = new FakeMopidy();
    fake.respond("core.tracklist.move", null);
    fake.failOn("core.tracklist.move", "Application error");
    await expect(fake.tracklist.move({})).rejects.toBeInstanceOf(
      ConnectionError,
    );
    fake.goOnline();
    await expect(fake.tracklist.move({})).rejects.toBeInstanceOf(ServerError);
  });
});

describe("FakeMopidy playback, history and hangOn", () => {
  it("returns a scripted core.playback.seek answer and records it with its params", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.respond("core.playback.seek", true);
    await expect(fake.playback.seek({ time_position: 1000 })).resolves.toBe(
      true,
    );
    expect(fake.calls).toEqual([
      { method: "core.playback.seek", params: { time_position: 1000 } },
    ]);
  });

  it("routes every added playback and tracklist method under its Mopidy name", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    const playback = {
      play: "play",
      pause: "pause",
      stop: "stop",
      next: "next",
      previous: "previous",
      seek: "seek",
      getState: "get_state",
      getTimePosition: "get_time_position",
      getStreamTitle: "get_stream_title",
    } as const;
    const tracklist = {
      getNextTlid: "get_next_tlid",
      getPreviousTlid: "get_previous_tlid",
    } as const;
    for (const name of Object.values(playback))
      fake.respond(`core.playback.${name}`, null);
    for (const name of Object.values(tracklist))
      fake.respond(`core.tracklist.${name}`, null);
    fake.respond("core.history.get_history", []);
    for (const key of Object.keys(playback) as (keyof typeof playback)[])
      await fake.playback[key]();
    for (const key of Object.keys(tracklist) as (keyof typeof tracklist)[])
      await fake.tracklist[key]();
    await fake.history.getHistory();
    expect(fake.sent).toEqual([
      ...Object.values(playback).map((name) => `core.playback.${name}`),
      ...Object.values(tracklist).map((name) => `core.tracklist.${name}`),
      "core.history.get_history",
    ]);
    expect(fake.unexpectedCalls).toEqual([]);
  });

  it("records an unscripted core.history.get_history in unexpectedCalls", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    await expect(fake.history.getHistory()).rejects.toThrow(
      "core.history.get_history",
    );
    expect(fake.unexpectedCalls).toEqual([
      { method: "core.history.get_history", params: undefined },
    ]);
  });

  it("hangOn hangs only the named method", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.respond("core.playback.get_state", "stopped");
    fake.respond("core.playback.play", null);
    fake.hangOn("core.playback.play");
    await expect(fake.playback.getState()).resolves.toBe("stopped");
    const hung = fake.playback.play({});
    expect(fake.pendingCount).toBe(1);
    expect(fake.calls).toEqual([
      { method: "core.playback.get_state", params: undefined },
      { method: "core.playback.play", params: {} },
    ]);
    fake.releaseHung();
    await expect(hung).resolves.toBeNull();
    await expect(fake.playback.play({})).resolves.toBeNull();
    expect(fake.pendingCount).toBe(0);
  });

  it("goOffline rejects a call hung by hangOn", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.respond("core.playback.next", null);
    fake.hangOn("core.playback.next");
    const hung = fake.playback.next();
    fake.goOffline();
    await expect(hung).rejects.toBeInstanceOf(ConnectionError);
  });

  it("hangOn while offline keeps the hang queued", async () => {
    const fake = new FakeMopidy();
    fake.respond("core.playback.play", null);
    fake.hangOn("core.playback.play");
    await expect(fake.playback.play({})).rejects.toBeInstanceOf(
      ConnectionError,
    );
    fake.goOnline();
    void fake.playback.play({});
    expect(fake.pendingCount).toBe(1);
  });

  it("failOn takes precedence over hangOn", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.respond("core.playback.play", null);
    fake.hangOn("core.playback.play");
    fake.failOn("core.playback.play", "boom");
    await expect(fake.playback.play({})).rejects.toThrow("boom");
    expect(fake.pendingCount).toBe(0);
    void fake.playback.play({});
    expect(fake.pendingCount).toBe(1);
  });
});

describe("FakeMopidy mixer and playlist writes", () => {
  it("answers a scripted core.mixer.get_volume", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.respond("core.mixer.get_volume", 37);
    await expect(fake.mixer.getVolume()).resolves.toBe(37);
  });

  it("routes every mixer method and the playlist writes under their Mopidy names", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    const mixer = {
      getVolume: "get_volume",
      setVolume: "set_volume",
      getMute: "get_mute",
      setMute: "set_mute",
    } as const;
    const playlists = {
      asList: "as_list",
      create: "create",
      save: "save",
      delete: "delete",
    } as const;
    for (const name of Object.values(mixer))
      fake.respond(`core.mixer.${name}`, null);
    for (const name of Object.values(playlists))
      fake.respond(`core.playlists.${name}`, null);
    for (const key of Object.keys(mixer) as (keyof typeof mixer)[])
      await fake.mixer[key]({});
    for (const key of Object.keys(playlists) as (keyof typeof playlists)[])
      await fake.playlists[key]({});
    expect(fake.sent).toEqual([
      ...Object.values(mixer).map((name) => `core.mixer.${name}`),
      ...Object.values(playlists).map((name) => `core.playlists.${name}`),
    ]);
    expect(fake.unexpectedCalls).toEqual([]);
  });

  it("records playlists.save with its params", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    const playlist = { __model__: "Playlist", uri: "m3u:a.m3u8", tracks: [] };
    fake.respond("core.playlists.save", (params) => params);
    await fake.playlists.save({ playlist });
    expect(fake.calls).toEqual([
      { method: "core.playlists.save", params: { playlist } },
    ]);
  });

  it("hangNext, goOffline and failOn apply to the new methods", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.respond("core.mixer.set_volume", true);
    fake.respond("core.playlists.delete", true);
    fake.hangNext();
    const hung = fake.mixer.setVolume({ volume: 40 });
    expect(fake.pendingCount).toBe(1);
    fake.goOffline();
    await expect(hung).rejects.toThrow("WebSocket closed");
    await expect(
      fake.playlists.delete({ uri: "m3u:a" }),
    ).rejects.toBeInstanceOf(ConnectionError);
    fake.goOnline();
    fake.failOn("core.playlists.delete", "Application error");
    await expect(
      fake.playlists.delete({ uri: "m3u:a" }),
    ).rejects.toBeInstanceOf(ServerError);
    await expect(fake.playlists.delete({ uri: "m3u:a" })).resolves.toBe(true);
  });

  it("records an unscripted core.playlists.delete in unexpectedCalls", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    await expect(fake.playlists.delete({ uri: "m3u:a" })).rejects.toThrow(
      "core.playlists.delete",
    );
    expect(fake.unexpectedCalls).toEqual([
      { method: "core.playlists.delete", params: { uri: "m3u:a" } },
    ]);
  });

  it("settles a call only when the promise a respond function returns settles", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    fake.respond("core.playlists.as_list", () => gate.then(() => ["late"]));
    let settled = false;
    const call = fake.playlists.asList().then((value) => {
      settled = true;
      return value;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    open();
    await expect(call).resolves.toEqual(["late"]);
  });

  it("emitEvent emits the aggregate and the named event like mopidy.js", () => {
    const fake = new FakeMopidy();
    const aggregate = vi.fn();
    const named = vi.fn();
    fake.on("event", aggregate);
    fake.on("event:trackPlaybackStarted", named);
    const tl_track = { tlid: 1 };

    fake.emitEvent("track_playback_started", { tl_track });

    expect(aggregate.mock.calls).toEqual([
      ["event:trackPlaybackStarted", { tl_track }],
    ]);
    expect(named.mock.calls).toEqual([[{ tl_track }]]);
  });

  it("emitEvent passes an empty object when no data is given", () => {
    const fake = new FakeMopidy();
    const aggregate = vi.fn();
    fake.on("event", aggregate);

    fake.emitEvent("tracklist_changed");

    expect(aggregate.mock.calls).toEqual([["event:tracklistChanged", {}]]);
  });
});
