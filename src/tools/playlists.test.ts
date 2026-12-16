import type { Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectClient } from "../../test/helpers/connect.js";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import type { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import { ref } from "../../test/helpers/models.js";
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
  fake.uriSchemes = ["file", "m3u", "youtube"];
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

const methods = () => fake.calls.map((c) => c.method);

beforeEach(() => {
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.useRealTimers();
  // Every Mopidy method a test reaches must be scripted (library S7).
  expect(fake.unexpectedCalls).toEqual([]);
});

describe("playlists_list", () => {
  it("List playlists of all backends", async () => {
    const client = await setup();
    fake.respond("core.playlists.as_list", [
      ref("m3u:Road%20trip.m3u8", "Road trip", "playlist"),
      ref("m3u:Focus.m3u8", "Focus", "playlist"),
    ]);
    const result = await call(client, "playlists_list");
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toStrictEqual({
      items: [
        { uri: "m3u:Road%20trip.m3u8", name: "Road trip", type: "playlist" },
        { uri: "m3u:Focus.m3u8", name: "Focus", type: "playlist" },
      ],
      total: 2,
      nextOffset: null,
      uriSchemes: ["m3u"],
    });
  });

  it("No playlists", async () => {
    const client = await setup();
    fake.respond("core.playlists.as_list", []);
    const result = await call(client, "playlists_list");
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ items: [], total: 0 });
  });

  it("Playlist list is paginated", async () => {
    const client = await setup();
    fake.respond(
      "core.playlists.as_list",
      Array.from({ length: 60 }, (_, i) =>
        ref(`m3u:p${String(i)}.m3u8`, `p${String(i)}`, "playlist"),
      ),
    );
    const result = await call(client, "playlists_list");
    const items = result.structuredContent?.items as { uri: string }[];
    expect(items).toHaveLength(50);
    expect(items[0]?.uri).toBe("m3u:p0.m3u8");
    expect(result.structuredContent).toMatchObject({
      total: 60,
      nextOffset: 50,
    });
  });

  it("List playlists while Mopidy is offline", async () => {
    const client = await setup();
    fake.goOffline();
    vi.useFakeTimers();
    const pending = call(client, "playlists_list");
    await vi.advanceTimersByTimeAsync(5000);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.text).toContain(`Mopidy is not reachable at ${URL}`);
    expect(methods()).toEqual([]);
  });
});
