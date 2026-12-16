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

async function setup(argv: string[] = []): Promise<Client> {
  const created = createFakeClient({ url: URL });
  fake = created.fake;
  fake.uriSchemes = ["file", "youtube"];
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

const musicDir = [
  ref("file:///music/tone-220.wav", "tone-220.wav", "track"),
  ref("file:///music/tone-440.wav", "tone-440.wav", "track"),
  ref("file:///music/tone-880.wav", "tone-880.wav", "track"),
];

beforeEach(() => {
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.useRealTimers();
  // Every Mopidy method a test reaches must be scripted (design.md S7).
  expect(fake.unexpectedCalls).toEqual([]);
});

describe("library_browse", () => {
  it("Browse backend roots", async () => {
    const client = await setup();
    fake.respond("core.library.browse", [
      ref("file:///music", "Files", "directory"),
      ref("youtube:browse", "YouTube", "directory"),
    ]);
    const result = await call(client, "library_browse");
    expect(result.isError).toBeFalsy();
    expect(fake.calls).toEqual([
      { method: "core.library.browse", params: { uri: null } },
    ]);
    expect(result.structuredContent).toStrictEqual({
      items: [
        { uri: "file:///music", name: "Files", type: "directory" },
        { uri: "youtube:browse", name: "YouTube", type: "directory" },
      ],
      total: 2,
      nextOffset: null,
    });
  });

  it("Browse a directory", async () => {
    const client = await setup();
    fake.respond("core.library.browse", musicDir);
    const result = await call(client, "library_browse", {
      uri: "file:///music",
    });
    expect(fake.calls).toEqual([
      { method: "core.library.browse", params: { uri: "file:///music" } },
    ]);
    expect(result.structuredContent).toStrictEqual({
      items: [
        {
          uri: "file:///music/tone-220.wav",
          name: "tone-220.wav",
          type: "track",
        },
        {
          uri: "file:///music/tone-440.wav",
          name: "tone-440.wav",
          type: "track",
        },
        {
          uri: "file:///music/tone-880.wav",
          name: "tone-880.wav",
          type: "track",
        },
      ],
      total: 3,
      nextOffset: null,
    });
  });

  it("Browse page beyond the first", async () => {
    const client = await setup();
    fake.respond("core.library.browse", musicDir);
    const first = await call(client, "library_browse", {
      uri: "file:///music",
      limit: 2,
    });
    expect(first.structuredContent).toMatchObject({ total: 3, nextOffset: 2 });
    expect(first.structuredContent?.items).toHaveLength(2);
    const second = await call(client, "library_browse", {
      uri: "file:///music",
      limit: 2,
      offset: 2,
    });
    expect(second.structuredContent).toStrictEqual({
      items: [
        {
          uri: "file:///music/tone-880.wav",
          name: "tone-880.wav",
          type: "track",
        },
      ],
      total: 3,
      nextOffset: null,
    });
  });

  it("Browse an empty or unknown directory", async () => {
    const client = await setup();
    fake.respond("core.library.browse", []);
    const result = await call(client, "library_browse", {
      uri: "file:///music/empty",
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toStrictEqual({
      items: [],
      total: 0,
      nextOffset: null,
    });
  });

  it("Browse a URI whose scheme has no backend", async () => {
    const client = await setup();
    fake.respond("core.library.browse", []);
    const result = await call(client, "library_browse", {
      uri: "spotify:user:me",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('"spotify:user:me"');
    expect(result.text).toContain("Enabled URI schemes: file, youtube.");
  });

  it("Browse while Mopidy is offline", async () => {
    const client = await setup();
    fake.goOffline();
    vi.useFakeTimers();
    const pending = call(client, "library_browse");
    await vi.advanceTimersByTimeAsync(5000);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.text).toContain(`Mopidy is not reachable at ${URL}`);
    expect(fake.sent).toEqual([]);
  });

  it("Malformed URI is rejected before Mopidy is called", async () => {
    const client = await setup();
    const result = await call(client, "library_browse", { uri: "notauri" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Expected a Mopidy URI with a scheme");
    expect(result.text).toContain("file:");
    expect(fake.calls).toEqual([]);
  });

  it("Limit above the maximum is rejected", async () => {
    const client = await setup();
    const result = await call(client, "library_browse", { limit: 201 });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("limit");
    expect(fake.calls).toEqual([]);
  });
});
