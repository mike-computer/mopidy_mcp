import { describe, expect, it } from "vitest";
import { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import type { Mopidy } from "./lib.js";
import { playbackApi } from "./playback.js";

describe("playbackApi", () => {
  it("getCurrentTlTrack sends core.playback.get_current_tl_track", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.respond("core.playback.get_current_tl_track", null);
    await expect(
      playbackApi(fake as unknown as Mopidy).getCurrentTlTrack(),
    ).resolves.toBeNull();
    expect(fake.calls).toEqual([
      { method: "core.playback.get_current_tl_track", params: undefined },
    ]);
  });

  it("play sends {} without a tlid and { tlid } with one", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.respond("core.playback.play", null);
    const api = playbackApi(fake as unknown as Mopidy);
    await api.play();
    await api.play(6);
    expect(fake.calls).toEqual([
      { method: "core.playback.play", params: {} },
      { method: "core.playback.play", params: { tlid: 6 } },
    ]);
  });

  it("seek sends time_position and returns Mopidy's answer", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.respond("core.playback.seek", false);
    await expect(
      playbackApi(fake as unknown as Mopidy).seek(10000),
    ).resolves.toBe(false);
    expect(fake.calls).toEqual([
      { method: "core.playback.seek", params: { time_position: 10000 } },
    ]);
  });

  it("the commands and getters send their core.playback method without params", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.respond("core.playback.pause", null);
    fake.respond("core.playback.stop", null);
    fake.respond("core.playback.next", null);
    fake.respond("core.playback.previous", null);
    fake.respond("core.playback.get_state", "paused");
    fake.respond("core.playback.get_time_position", 1356);
    fake.respond("core.playback.get_stream_title", "Artist - Live Song");
    const api = playbackApi(fake as unknown as Mopidy);
    await api.pause();
    await api.stop();
    await api.next();
    await api.previous();
    await expect(api.getState()).resolves.toBe("paused");
    await expect(api.getTimePosition()).resolves.toBe(1356);
    await expect(api.getStreamTitle()).resolves.toBe("Artist - Live Song");
    expect(fake.calls).toEqual(
      [
        "pause",
        "stop",
        "next",
        "previous",
        "get_state",
        "get_time_position",
        "get_stream_title",
      ].map((name) => ({ method: `core.playback.${name}`, params: undefined })),
    );
  });
});
