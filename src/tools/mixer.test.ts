import type { Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectClient } from "../../test/helpers/connect.js";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import type { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import { loadConfig } from "../config.js";
import type { MopidyClient } from "../mopidy/client.js";
import { createServer } from "../server.js";
import { readMixerState } from "./mixer.js";

const URL = "ws://mopidy.test:6680/mopidy/ws";

let fake: FakeMopidy;
let mopidyClient: MopidyClient;

async function setup(
  argv: string[] = [],
  options: { callTimeoutMs?: number } = {},
): Promise<Client> {
  const created = createFakeClient({ url: URL, ...options });
  fake = created.fake;
  mopidyClient = created.client;
  fake.goOnline();
  return connectClient(
    createServer({ client: created.client, config: loadConfig(argv, {}) }),
  );
}

interface ToolResult {
  isError: boolean | undefined;
  structuredContent: Record<string, unknown> | undefined;
  text: string;
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolResult> {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as { type: string; text: string }[];
  return {
    isError: result.isError,
    structuredContent: result.structuredContent as
      Record<string, unknown> | undefined,
    text: content.map((part) => part.text).join("\n"),
  };
}

/**
 * A mixer that stores what it is set to: get_* answer the stored value,
 * set_* store it and answer `accepts`.
 */
function scriptMixer(
  state: { volume: number | null; mute: boolean | null },
  accepts = true,
): void {
  fake.respond("core.mixer.get_volume", () => state.volume);
  fake.respond("core.mixer.get_mute", () => state.mute);
  fake.respond("core.mixer.set_volume", (params) => {
    if (accepts) state.volume = (params as { volume: number }).volume;
    return accepts;
  });
  fake.respond("core.mixer.set_mute", (params) => {
    if (accepts) state.mute = (params as { mute: boolean }).mute;
    return accepts;
  });
}

beforeEach(() => {
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.useRealTimers();
  // Every Mopidy method a test reaches must be scripted (library S7).
  expect(fake.unexpectedCalls).toEqual([]);
});

describe("mixer_get_state", () => {
  it("Read volume and mute", async () => {
    const client = await setup();
    scriptMixer({ volume: 37, mute: false });
    const result = await call(client, "mixer_get_state");
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toStrictEqual({ volume: 37, mute: false });
  });

  it("Mixer state unknown", async () => {
    const client = await setup();
    scriptMixer({ volume: null, mute: null });
    const result = await call(client, "mixer_get_state");
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toStrictEqual({
      volume: null,
      mute: null,
    });
  });

  it("Mixer state while Mopidy is offline", async () => {
    const client = await setup();
    fake.goOffline();
    vi.useFakeTimers();
    const pending = call(client, "mixer_get_state");
    await vi.advanceTimersByTimeAsync(5000);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.text).toContain(`Mopidy is not reachable at ${URL}`);
    expect(fake.sent).toEqual([]);
  });
});

const methods = () => fake.calls.map((c) => c.method);

describe("mixer_set_state", () => {
  it("Set an absolute volume", async () => {
    const client = await setup();
    scriptMixer({ volume: 100, mute: false });
    const result = await call(client, "mixer_set_state", { volume: 40 });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toStrictEqual({ volume: 40, mute: false });
    expect(fake.calls).toEqual([
      { method: "core.mixer.set_volume", params: { volume: 40 } },
      { method: "core.mixer.get_volume", params: undefined },
      { method: "core.mixer.get_mute", params: undefined },
    ]);
  });

  it("Set volume and unmute together", async () => {
    const client = await setup();
    scriptMixer({ volume: 90, mute: true });
    const result = await call(client, "mixer_set_state", {
      volume: 30,
      mute: false,
    });
    expect(result.structuredContent).toStrictEqual({ volume: 30, mute: false });
    expect(fake.calls.slice(0, 2)).toEqual([
      { method: "core.mixer.set_volume", params: { volume: 30 } },
      { method: "core.mixer.set_mute", params: { mute: false } },
    ]);
  });

  it("Mute and set volume together", async () => {
    const client = await setup();
    scriptMixer({ volume: 20, mute: false });
    const result = await call(client, "mixer_set_state", {
      volume: 80,
      mute: true,
    });
    expect(result.structuredContent).toStrictEqual({ volume: 80, mute: true });
    expect(fake.calls.slice(0, 2)).toEqual([
      { method: "core.mixer.set_mute", params: { mute: true } },
      { method: "core.mixer.set_volume", params: { volume: 80 } },
    ]);
  });

  it("Mute only", async () => {
    const client = await setup();
    scriptMixer({ volume: 55, mute: false });
    const result = await call(client, "mixer_set_state", { mute: true });
    expect(result.structuredContent).toStrictEqual({ volume: 55, mute: true });
    expect(methods()).toEqual([
      "core.mixer.set_mute",
      "core.mixer.get_volume",
      "core.mixer.get_mute",
    ]);
  });

  it("Mopidy rejects a volume change", async () => {
    const client = await setup();
    scriptMixer({ volume: 100, mute: true });
    fake.failOn("core.mixer.set_volume", "Application error", {
      type: "ValidationError",
      message: "Expected number smaller or equal to 100, not 101",
    });
    const result = await call(client, "mixer_set_state", {
      volume: 40,
      mute: false,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      "ValidationError: Expected number smaller or equal to 100, not 101",
    );
    expect(methods()).toEqual(["core.mixer.set_volume"]);
  });

  it("Volume input out of range or contradictory", async () => {
    const client = await setup();
    for (const args of [
      { volume: 101 },
      { volume: 50, volumeChange: 10 },
      {},
    ]) {
      const result = await call(client, "mixer_set_state", args);
      expect(result.isError).toBe(true);
    }
    expect(fake.calls).toEqual([]);
  });

  it("Mopidy has no mixer", async () => {
    const client = await setup();
    scriptMixer({ volume: null, mute: null }, false);
    const result = await call(client, "mixer_set_state", { volume: 40 });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Mopidy cannot set the volume");
    expect(result.text).toContain("no working mixer");
    expect(result.text).toContain("mixer setting in the [audio] section");
    expect(methods()).toEqual(["core.mixer.set_volume"]);
  });

  it("Mute rejected by the mixer", async () => {
    const client = await setup();
    scriptMixer({ volume: null, mute: null }, false);
    const result = await call(client, "mixer_set_state", { mute: true });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Mopidy cannot mute");
    expect(result.text).toContain("no working mixer");
  });

  it("Volume change times out", async () => {
    const client = await setup([], { callTimeoutMs: 1000 });
    scriptMixer({ volume: 10, mute: false });
    fake.hangNext();
    vi.useFakeTimers();
    const pending = call(client, "mixer_set_state", { volume: 40 });
    await vi.advanceTimersByTimeAsync(1000);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.text).toContain("may still have been applied");
    expect(methods()).toEqual(["core.mixer.set_volume"]);
  });
});

describe("mixer_set_state volumeChange", () => {
  it("Change the volume relatively", async () => {
    const client = await setup();
    scriptMixer({ volume: 45, mute: false });
    const result = await call(client, "mixer_set_state", { volumeChange: -10 });
    expect(result.structuredContent).toStrictEqual({ volume: 35, mute: false });
    expect(fake.calls.slice(0, 2)).toEqual([
      { method: "core.mixer.get_volume", params: undefined },
      { method: "core.mixer.set_volume", params: { volume: 35 } },
    ]);
  });

  it("Relative change is clamped", async () => {
    const client = await setup();
    scriptMixer({ volume: 95, mute: false });
    const up = await call(client, "mixer_set_state", { volumeChange: 10 });
    expect(up.isError).toBeUndefined();
    expect(up.structuredContent).toStrictEqual({ volume: 100, mute: false });
    scriptMixer({ volume: 5, mute: false });
    const down = await call(client, "mixer_set_state", { volumeChange: -10 });
    expect(down.isError).toBeUndefined();
    expect(down.structuredContent).toStrictEqual({ volume: 0, mute: false });
    expect(
      fake.calls.filter((c) => c.method === "core.mixer.set_volume"),
    ).toEqual([
      { method: "core.mixer.set_volume", params: { volume: 100 } },
      { method: "core.mixer.set_volume", params: { volume: 0 } },
    ]);
  });

  it("Relative change without a known volume", async () => {
    const client = await setup();
    scriptMixer({ volume: null, mute: false });
    const result = await call(client, "mixer_set_state", {
      volumeChange: 10,
      mute: true,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Mopidy cannot change the volume");
    expect(result.text).toContain("current volume as unknown");
    expect(result.text).toContain("[audio]");
    expect(methods()).toEqual(["core.mixer.get_volume"]);
  });
});

describe("mixer tool list", () => {
  it("Mixer tools in read-only mode", async () => {
    const client = await setup(["--read-only"]);
    const { tools } = await client.listTools();
    const mixer = tools.filter((tool) => tool.name.startsWith("mixer_"));
    expect(mixer.map((tool) => tool.name)).toEqual(["mixer_get_state"]);
    expect(mixer[0]?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    });
  });

  it("Mixer set annotations", async () => {
    const client = await setup();
    const { tools } = await client.listTools();
    const set = tools.find((tool) => tool.name === "mixer_set_state");
    expect(set?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    });
  });
});

describe("readMixerState", () => {
  it("readMixerState returns the mixer_get_state result", async () => {
    const client = await setup();
    scriptMixer({ volume: 37, mute: false });
    const result = await call(client, "mixer_get_state");
    expect(await readMixerState(mopidyClient)).toStrictEqual(
      result.structuredContent,
    );
  });
});
