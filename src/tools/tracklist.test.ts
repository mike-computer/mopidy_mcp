import type { Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectClient } from "../../test/helpers/connect.js";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import type { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import { tlTrack } from "../../test/helpers/models.js";
import { loadConfig } from "../config.js";
import type { TlTrackModel } from "../mopidy/models.js";
import { createServer } from "../server.js";

const URL = "ws://mopidy.test:6680/mopidy/ws";
const TONE_440 = "file:///music/tone-440.wav";
const TONE_523 = "file:///music/tone-523.wav";
const TONE_659 = "file:///music/tone-659.wav";

let fake: FakeMopidy;

async function setup(
  argv: string[] = [],
  options: { callTimeoutMs?: number } = {},
): Promise<Client> {
  const created = createFakeClient({ url: URL, ...options });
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

/** `n` entries with tlids 1..n, each a distinct file URI. */
function entries(n: number): TlTrackModel[] {
  return Array.from({ length: n }, (_, i) =>
    tlTrack(i + 1, { uri: `file:///music/track-${String(i + 1)}.wav` }),
  );
}

const OPTIONS_OFF = {
  random: false,
  repeat: false,
  single: false,
  consume: false,
};

/**
 * Scripts every read `tracklist_list` makes from one tracklist: slice,
 * get_length, get_version, index, get_current_tl_track, get_eot_tlid and the
 * four option getters.
 */
function scriptTracklist(
  list: TlTrackModel[],
  state: {
    currentTlid?: number | null;
    version?: number;
    eotTlid?: number | null;
    options?: typeof OPTIONS_OFF;
  } = {},
): void {
  const current = list.find((entry) => entry.tlid === state.currentTlid);
  const options = state.options ?? OPTIONS_OFF;
  fake.respond("core.tracklist.slice", (params) => {
    const { start, end } = params as { start: number; end: number };
    return list.slice(start, end);
  });
  fake.respond("core.tracklist.get_length", list.length);
  fake.respond("core.tracklist.get_version", state.version ?? 0);
  fake.respond("core.tracklist.index", (params) => {
    const { tlid } = params as { tlid?: number };
    const target =
      tlid === undefined ? current : list.find((e) => e.tlid === tlid);
    return target === undefined ? null : list.indexOf(target);
  });
  fake.respond("core.playback.get_current_tl_track", current ?? null);
  fake.respond("core.tracklist.get_eot_tlid", state.eotTlid ?? null);
  fake.respond("core.tracklist.get_random", options.random);
  fake.respond("core.tracklist.get_repeat", options.repeat);
  fake.respond("core.tracklist.get_single", options.single);
  fake.respond("core.tracklist.get_consume", options.consume);
}

const methods = () => fake.calls.map((c) => c.method);
const callsOf = (method: string) =>
  fake.calls.filter((c) => c.method === method);

beforeEach(() => {
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.useRealTimers();
  // Every Mopidy method a test reaches must be scripted (library S7).
  expect(fake.unexpectedCalls).toEqual([]);
});

describe("tracklist_list", () => {
  it("List a tracklist page", async () => {
    const client = await setup();
    scriptTracklist(
      [
        tlTrack(1, { uri: TONE_440, name: "tone-440.wav" }),
        tlTrack(2, { uri: TONE_523, name: "tone-523.wav", length: 30185 }),
        tlTrack(3, { uri: TONE_659 }),
      ],
      { currentTlid: 2, version: 7 },
    );
    const result = await call(client, "tracklist_list");
    expect(result.isError).toBeFalsy();
    expect(callsOf("core.tracklist.slice")).toEqual([
      { method: "core.tracklist.slice", params: { start: 0, end: 50 } },
    ]);
    expect(result.structuredContent).toStrictEqual({
      items: [
        { position: 0, tlid: 1, uri: TONE_440, name: "tone-440.wav" },
        {
          position: 1,
          tlid: 2,
          uri: TONE_523,
          name: "tone-523.wav",
          durationMs: 30185,
        },
        { position: 2, tlid: 3, uri: TONE_659 },
      ],
      total: 3,
      nextOffset: null,
      version: 7,
      current: { tlid: 2, position: 1 },
      nextTlid: null,
      options: OPTIONS_OFF,
    });
  });

  it("List a later page of a long tracklist", async () => {
    const client = await setup();
    scriptTracklist(entries(120));
    const result = await call(client, "tracklist_list", {
      limit: 50,
      offset: 50,
    });
    expect(callsOf("core.tracklist.slice")).toEqual([
      { method: "core.tracklist.slice", params: { start: 50, end: 100 } },
    ]);
    expect(methods()).not.toContain("core.tracklist.get_tl_tracks");
    const items = result.structuredContent?.items as { position: number }[];
    expect(items).toHaveLength(50);
    expect(items.map((item) => item.position)).toEqual(
      Array.from({ length: 50 }, (_, i) => 50 + i),
    );
    expect(result.structuredContent).toMatchObject({
      total: 120,
      nextOffset: 100,
    });
  });

  it("List an empty tracklist", async () => {
    const client = await setup();
    scriptTracklist([], { version: 3 });
    const result = await call(client, "tracklist_list");
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toStrictEqual({
      items: [],
      total: 0,
      nextOffset: null,
      version: 3,
      current: null,
      nextTlid: null,
      options: OPTIONS_OFF,
    });
  });

  it("List shows the next entry and the options", async () => {
    const client = await setup();
    scriptTracklist(entries(3), {
      currentTlid: 2,
      eotTlid: 3,
      options: { random: false, repeat: true, single: false, consume: false },
    });
    const result = await call(client, "tracklist_list");
    expect(result.structuredContent).toMatchObject({
      nextTlid: 3,
      options: { random: false, repeat: true, single: false, consume: false },
    });
  });

  it("shows no current entry when Mopidy reports no position for it", async () => {
    const client = await setup();
    scriptTracklist(entries(2), { currentTlid: 2 });
    fake.respond("core.tracklist.index", null);
    const result = await call(client, "tracklist_list");
    expect(result.structuredContent).toMatchObject({ current: null });
  });

  it("List the tracklist while Mopidy is offline", async () => {
    const client = await setup();
    fake.goOffline();
    vi.useFakeTimers();
    const pending = call(client, "tracklist_list");
    await vi.advanceTimersByTimeAsync(5000);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.text).toContain(`Mopidy is not reachable at ${URL}`);
    expect(fake.sent).toEqual([]);
  });
});
