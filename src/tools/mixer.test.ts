import type { Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectClient } from "../../test/helpers/connect.js";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import type { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import { loadConfig } from "../config.js";
import { createServer } from "../server.js";

const URL = "ws://mopidy.test:6680/mopidy/ws";

let fake: FakeMopidy;

async function setup(
  argv: string[] = [],
  options: { callTimeoutMs?: number } = {},
): Promise<Client> {
  const created = createFakeClient({ url: URL, ...options });
  fake = created.fake;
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
