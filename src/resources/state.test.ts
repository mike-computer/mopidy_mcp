import type { Client } from "@modelcontextprotocol/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
import { connectClient } from "../../test/helpers/connect.js";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import type { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import { ref, tlTrack } from "../../test/helpers/models.js";
import { loadConfig } from "../config.js";
import type { TlTrackModel } from "../mopidy/models.js";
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

/** `n` entries with tlids 1..n, each a distinct file URI. */
function entries(n: number): TlTrackModel[] {
  return Array.from({ length: n }, (_, i) =>
    tlTrack(i + 1, { uri: `file:///music/track-${String(i + 1)}.wav` }),
  );
}

/** Scripts every read of tracklist_list (and so of mopidy://tracklist). */
function scriptTracklist(
  list: TlTrackModel[],
  state: { currentTlid?: number; version?: number } = {},
): void {
  const current = list.find((entry) => entry.tlid === state.currentTlid);
  fake.respond("core.tracklist.slice", (params) => {
    const { start, end } = params as { start: number; end: number };
    return list.slice(start, end);
  });
  fake.respond("core.tracklist.get_length", list.length);
  fake.respond("core.tracklist.get_version", state.version ?? 0);
  fake.respond(
    "core.tracklist.index",
    current === undefined ? null : list.indexOf(current),
  );
  fake.respond("core.playback.get_current_tl_track", current ?? null);
  fake.respond("core.tracklist.get_eot_tlid", null);
  fake.respond("core.tracklist.get_random", false);
  fake.respond("core.tracklist.get_repeat", true);
  fake.respond("core.tracklist.get_single", false);
  fake.respond("core.tracklist.get_consume", false);
}

/** Scripts the four playback status reads. */
function scriptStatus(
  state: string,
  tlTrack: TlTrackModel | null,
  positionMs: number,
): void {
  fake.respond("core.playback.get_state", state);
  fake.respond("core.playback.get_current_tl_track", tlTrack);
  fake.respond("core.playback.get_time_position", positionMs);
  fake.respond("core.playback.get_stream_title", null);
}

const TONE_440 = tlTrack(2, {
  uri: "file:///music/tone-440.wav",
  name: "tone-440.wav",
  length: 30185,
});

let stderr: MockInstance<typeof process.stderr.write>;

beforeEach(() => {
  stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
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

describe("mopidy://playback", () => {
  it("Playback resource matches playback_get_status", async () => {
    const client = await setup();
    scriptStatus("playing", TONE_440, 1356);

    const content = await read(client, "mopidy://playback");
    const tool = await client.callTool({ name: "playback_get_status" });

    expect(content.mimeType).toBe("application/json");
    expect(content.json).toStrictEqual({
      state: "playing",
      track: {
        tlid: 2,
        uri: "file:///music/tone-440.wav",
        name: "tone-440.wav",
        durationMs: 30185,
      },
      positionMs: 1356,
    });
    expect(content.json).toStrictEqual(tool.structuredContent);
  });
});

describe("mopidy://tracklist", () => {
  it("Tracklist resource is the first page of tracklist_list", async () => {
    const client = await setup();
    scriptTracklist(entries(120), { currentTlid: 3, version: 9 });

    const content = await read(client, "mopidy://tracklist");
    const tool = await client.callTool({ name: "tracklist_list" });

    expect(content.json).toStrictEqual(tool.structuredContent);
    expect(content.json).toMatchObject({ total: 120, nextOffset: 50 });
    const { items } = content.json as { items: { position: number }[] };
    expect(items.map((item) => item.position)).toEqual(
      Array.from({ length: 50 }, (_, i) => i),
    );
    expect(
      fake.calls.filter((call) => call.method === "core.tracklist.slice"),
    ).toEqual([
      { method: "core.tracklist.slice", params: { start: 0, end: 50 } },
      { method: "core.tracklist.slice", params: { start: 0, end: 50 } },
    ]);
  });

  it("Empty tracklist resource", async () => {
    const client = await setup();
    scriptTracklist([]);

    const content = await read(client, "mopidy://tracklist");

    expect(content.json).toMatchObject({
      items: [],
      total: 0,
      nextOffset: null,
      current: null,
      nextTlid: null,
    });
  });
});

describe("mopidy://playlists", () => {
  it("Playlists resource matches playlists_list", async () => {
    const client = await setup();
    fake.respond("core.playlists.as_list", [
      ref("m3u:Road.m3u8", "Road", "playlist"),
      ref("m3u:Focus.m3u8", "Focus", "playlist"),
    ]);

    const content = await read(client, "mopidy://playlists");
    const tool = await client.callTool({ name: "playlists_list" });

    expect(content.json).toStrictEqual(tool.structuredContent);
    expect(content.json).toStrictEqual({
      items: [
        { uri: "m3u:Road.m3u8", name: "Road", type: "playlist" },
        { uri: "m3u:Focus.m3u8", name: "Focus", type: "playlist" },
      ],
      total: 2,
      nextOffset: null,
      uriSchemes: ["m3u"],
    });
  });
});

describe("resources/list", () => {
  it("Resources listed with default configuration", async () => {
    const client = await setup();

    const { resources } = await client.listResources(undefined, {
      cacheMode: "bypass",
    });
    const { resourceTemplates } = await client.listResourceTemplates();

    expect(resources.map((resource) => resource.uri).sort()).toEqual([
      "mopidy://mixer",
      "mopidy://playback",
      "mopidy://playlists",
      "mopidy://tracklist",
    ]);
    for (const resource of resources) {
      expect(resource.mimeType).toBe("application/json");
      expect(resource.description).toEqual(expect.any(String));
      expect(resource.title).toEqual(expect.any(String));
    }
    expect(resourceTemplates).toEqual([]);
    expect(fake.sent).toEqual([]);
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

  it("Unexpected error during a resource read", async () => {
    const client = await setup();
    fake.respond("core.mixer.get_volume", 37);
    fake.respond("core.mixer.get_mute", "yes");

    const error = await readError(client, "mopidy://mixer");

    expect(error.code).toBe(-32603);
    expect(error.message).toContain("unexpected error");
    expect(error.message).not.toContain("yes");
    expect(error.message).not.toContain("ZodError");
    const logged = stderr.mock.calls.map(([line]) => String(line)).join("");
    expect(logged).toContain("Resource mopidy://mixer failed");
    expect(logged).toMatch(/\n\s+at /);

    scriptStatus("stopped", null, 0);
    const playback = await read(client, "mopidy://playback");
    expect(playback.json).toStrictEqual({ state: "stopped", positionMs: 0 });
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

describe("toolsets and read-only mode", () => {
  it("Restricting toolsets restricts resources", async () => {
    const client = await setup(["--toolsets", "mixer"]);

    const { resources } = await client.listResources(undefined, {
      cacheMode: "bypass",
    });
    const error = await readError(client, "mopidy://playback");

    expect(resources.map((resource) => resource.uri)).toEqual([
      "mopidy://mixer",
    ]);
    expect(error.code).toBe(-32602);
    expect(fake.sent).toEqual([]);
  });

  it("No resources capability without a resource toolset", async () => {
    const client = await setup(["--toolsets", "library"]);

    expect(client.getServerCapabilities()?.resources).toBeUndefined();
  });

  it("Resources available in read-only mode", async () => {
    const client = await setup(["--read-only"]);

    const { resources } = await client.listResources(undefined, {
      cacheMode: "bypass",
    });

    expect(resources.map((resource) => resource.uri).sort()).toEqual([
      "mopidy://mixer",
      "mopidy://playback",
      "mopidy://playlists",
      "mopidy://tracklist",
    ]);
  });
});
