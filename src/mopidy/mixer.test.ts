import { describe, expect, it } from "vitest";
import { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import type { Mopidy } from "./lib.js";
import { mixerApi } from "./mixer.js";

function setup() {
  const fake = new FakeMopidy();
  fake.goOnline();
  return { fake, api: mixerApi(fake as unknown as Mopidy) };
}

describe("mixerApi", () => {
  it("getVolume and getMute send no params and return Mopidy's answer", async () => {
    const { fake, api } = setup();
    fake.respond("core.mixer.get_volume", null);
    fake.respond("core.mixer.get_mute", true);
    await expect(api.getVolume()).resolves.toBeNull();
    await expect(api.getMute()).resolves.toBe(true);
    expect(fake.calls).toEqual([
      { method: "core.mixer.get_volume", params: undefined },
      { method: "core.mixer.get_mute", params: undefined },
    ]);
  });

  it("setVolume and setMute send named params", async () => {
    const { fake, api } = setup();
    fake.respond("core.mixer.set_volume", true);
    fake.respond("core.mixer.set_mute", false);
    await expect(api.setVolume(40)).resolves.toBe(true);
    await expect(api.setMute(true)).resolves.toBe(false);
    expect(fake.calls).toEqual([
      { method: "core.mixer.set_volume", params: { volume: 40 } },
      { method: "core.mixer.set_mute", params: { mute: true } },
    ]);
  });
});
