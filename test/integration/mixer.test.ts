// Integration: mixer tools against the dev Mopidy's software mixer.
import { describe, expect, it } from "vitest";
import { useServer, type MixerState } from "./helpers.js";

describe("mixer tools", () => {
  const server = useServer();
  const state = () => server.ok<MixerState>("mixer_get_state");

  it("Read volume and mute", async () => {
    const result = await state();
    expect(result.volume).toBeGreaterThanOrEqual(0);
    expect(result.volume).toBeLessThanOrEqual(100);
    expect(typeof result.mute).toBe("boolean");
  });

  it("Set an absolute volume", async () => {
    const result = await server.ok<MixerState>("mixer_set_state", {
      volume: 35,
    });
    expect(result.volume).toBe(35);
    expect(await state()).toMatchObject({ volume: 35 });
  });

  it("Mute only", async () => {
    await server.ok("mixer_set_state", { volume: 40 });
    const result = await server.ok<MixerState>("mixer_set_state", {
      mute: true,
    });
    expect(result).toEqual({ volume: 40, mute: true });
  });

  it("Set volume and unmute together", async () => {
    await server.ok("mixer_set_state", { mute: true });
    const result = await server.ok<MixerState>("mixer_set_state", {
      volume: 25,
      mute: false,
    });
    expect(result).toEqual({ volume: 25, mute: false });
  });

  it("Mute and set volume together", async () => {
    const result = await server.ok<MixerState>("mixer_set_state", {
      volume: 20,
      mute: true,
    });
    expect(result).toEqual({ volume: 20, mute: true });
    expect(await state()).toEqual({ volume: 20, mute: true });
  });

  it("Change the volume relatively", async () => {
    await server.ok("mixer_set_state", { volume: 50 });
    const louder = await server.ok<MixerState>("mixer_set_state", {
      volumeChange: 10,
    });
    expect(louder.volume).toBe(60);
    const quieter = await server.ok<MixerState>("mixer_set_state", {
      volumeChange: -25,
    });
    expect(quieter.volume).toBe(35);
  });

  it("Relative change is clamped", async () => {
    await server.ok("mixer_set_state", { volume: 90 });
    const top = await server.ok<MixerState>("mixer_set_state", {
      volumeChange: 100,
    });
    expect(top.volume).toBe(100);
    await server.ok("mixer_set_state", { volume: 10 });
    const bottom = await server.ok<MixerState>("mixer_set_state", {
      volumeChange: -100,
    });
    expect(bottom.volume).toBe(0);
  });

  it("Volume input out of range or contradictory", async () => {
    await server.ok("mixer_set_state", { volume: 45 });
    expect(await server.fail("mixer_set_state", { volume: 101 })).toMatch(
      /volume/,
    );
    expect(await server.fail("mixer_set_state", { volume: -1 })).toMatch(
      /volume/,
    );
    expect(
      await server.fail("mixer_set_state", { volume: 10, volumeChange: 5 }),
    ).toMatch(/either volume or volumeChange/);
    expect(await server.fail("mixer_set_state", {})).toMatch(
      /Provide volume, volumeChange or mute/,
    );
    expect(await state()).toMatchObject({ volume: 45 });
  });
});
