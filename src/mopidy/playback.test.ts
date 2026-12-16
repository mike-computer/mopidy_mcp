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
});
