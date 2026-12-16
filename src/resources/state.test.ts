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
  options: { online?: boolean } = {},
): Promise<Client> {
  const created = createFakeClient({ url: URL });
  fake = created.fake;
  if (options.online ?? true) fake.goOnline();
  return connectClient(
    createServer({ client: created.client, config: loadConfig(argv, {}) }),
  );
}

/** Reads a resource and returns its single content with the parsed JSON text. */
async function read(
  client: Client,
  uri: string,
): Promise<{ uri: string; mimeType: string | undefined; json: unknown }> {
  const { contents } = await client.readResource(
    { uri },
    { cacheMode: "bypass" },
  );
  expect(contents).toHaveLength(1);
  const [content] = contents as [
    { uri: string; mimeType?: string; text: string },
  ];
  return {
    uri: content.uri,
    mimeType: content.mimeType,
    json: JSON.parse(content.text),
  };
}

/** The JSON-RPC error a failed read rejects with. */
async function readError(
  client: Client,
  uri: string,
): Promise<{ code: number; message: string }> {
  const error: unknown = await client
    .readResource({ uri }, { cacheMode: "bypass" })
    .then(
      () => undefined,
      (rejection: unknown) => rejection,
    );
  expect(error).toBeInstanceOf(Error);
  return error as { code: number; message: string };
}

beforeEach(() => {
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  // Every Mopidy method a read reaches must be scripted (library S7).
  expect(fake.unexpectedCalls).toEqual([]);
});

describe("mopidy://mixer", () => {
  it("Mixer resource matches mixer_get_state", async () => {
    const client = await setup();
    fake.respond("core.mixer.get_volume", 37);
    fake.respond("core.mixer.get_mute", false);

    const content = await read(client, "mopidy://mixer");
    const tool = await client.callTool({ name: "mixer_get_state" });

    expect(content).toStrictEqual({
      uri: "mopidy://mixer",
      mimeType: "application/json",
      json: { volume: 37, mute: false },
    });
    expect(content.json).toStrictEqual(tool.structuredContent);
  });

  it("Mixer resource with unknown state", async () => {
    const client = await setup();
    fake.respond("core.mixer.get_volume", null);
    fake.respond("core.mixer.get_mute", null);

    const content = await read(client, "mopidy://mixer");

    expect(content.json).toStrictEqual({ volume: null, mute: null });
  });
});

describe("resource read failures", () => {
  it("Resource read while Mopidy is offline", async () => {
    const client = await setup([], { online: false });
    vi.useFakeTimers();

    const pending = readError(client, "mopidy://mixer");
    await vi.advanceTimersByTimeAsync(5000);
    const error = await pending;

    expect(error.code).toBe(-32603);
    expect(error.message).toContain(URL);
    expect(error.message).toContain("Check that Mopidy is running");
    expect(fake.sent).toEqual([]);
  });

  it("Resource read when Mopidy rejects a request", async () => {
    const client = await setup();
    fake.respond("core.mixer.get_mute", false);
    fake.failOn("core.mixer.get_volume", "Application error", {
      type: "ValidationError",
      message: "Mixer failed",
      traceback: "Traceback (most recent call last): secret frame",
    });

    const error = await readError(client, "mopidy://mixer");

    expect(error.code).toBe(-32603);
    expect(error.message).toContain("ValidationError");
    expect(error.message).toContain("Mixer failed");
    expect(error.message).not.toContain("Traceback");
  });

  it("Unknown resource URI", async () => {
    const client = await setup();

    const error = await readError(client, "mopidy://history");

    expect(error.code).toBe(-32602);
    expect(fake.sent).toEqual([]);
  });
});

describe("resources capability", () => {
  it("Resource list declared static", async () => {
    const client = await setup();

    expect(client.getServerCapabilities()?.resources?.listChanged).toBe(false);
  });
});
