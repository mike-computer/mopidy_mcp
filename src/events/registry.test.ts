import { describe, expect, it } from "vitest";
import { z } from "zod";
import { loadConfig } from "../config.js";
import { defineEventType, selectEventTypes } from "./registry.js";

function dummy(name: string, toolset: "playback" | "mixer") {
  return defineEventType({
    name,
    toolset,
    source: "volume_changed",
    description: `Dummy ${name}.`,
    inputSchema: z.strictObject({}),
    payloadSchema: z.object({ value: z.number() }),
    toPayload: () => ({ value: 1 }),
  });
}

describe("event type registry", () => {
  it("selectEventTypes keeps only the event types of enabled toolsets", () => {
    const playback = dummy("playback.dummy", "playback");
    const mixer = dummy("mixer.dummy", "mixer");
    const all = [playback, mixer];
    expect(
      selectEventTypes(all, loadConfig(["--toolsets", "mixer"], {})),
    ).toEqual([mixer]);
    expect(selectEventTypes(all, loadConfig([], {}))).toEqual([
      playback,
      mixer,
    ]);
  });
});
