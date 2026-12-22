import type { Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectModernClient } from "../../test/helpers/connect.js";
import { pollEvents } from "../../test/helpers/events.js";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import type { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import { eventPayload, tlTrack } from "../../test/helpers/models.js";
import { loadConfig } from "../config.js";
import type { MopidyClient } from "../mopidy/client.js";
import { createServer } from "../server.js";
import { createMopidyEvents, type MopidyEvents } from "./extension.js";

const TRACK_STARTED = "playback.track_started";

let mopidy: MopidyClient;
let fake: FakeMopidy;
let mopidyEvents: MopidyEvents | undefined;
let connection: { client: Client; close(): Promise<void> };

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function emitTrackStarted(tlid: number): void {
  fake.emitEvent("track_playback_started", trackStartedPayload(tlid));
}

function tlids(events: { data: Record<string, unknown> }[]): unknown[] {
  return events.map(
    (event) => (event.data.track as { tlid: number } | undefined)?.tlid,
  );
}

beforeEach(async () => {
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  ({ client: mopidy, fake } = createFakeClient());
  const config = loadConfig([], {});
  mopidyEvents = createMopidyEvents(mopidy, config);
  const deps = { client: mopidy, config, events: mopidyEvents?.extension };
  connection = await connectModernClient((context) =>
    createServer(deps, context),
  );
});

/** Closes what `startProcess` opened, after the test's own connection. */
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  await connection.close();
  mopidyEvents?.close();
  await mopidy.close();
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.restoreAllMocks();
});

/**
 * A second, independent mopidy-mcp process: its own Mopidy client, events
 * extension and connection, as after a server restart.
 */
async function startProcess(): Promise<{
  fake: FakeMopidy;
  client: Client;
}> {
  const created = createFakeClient();
  const config = loadConfig([], {});
  const events = createMopidyEvents(created.client, config);
  const deps = { client: created.client, config, events: events?.extension };
  const other = await connectModernClient((context) =>
    createServer(deps, context),
  );
  cleanups.push(async () => {
    await other.close();
    events?.close();
    await created.client.close();
  });
  return { fake: created.fake, client: other.client };
}

function trackStartedPayload(tlid: number): Record<string, unknown> {
  return eventPayload({
    tl_track: tlTrack(tlid, { uri: `file:///music/${String(tlid)}.wav` }),
  });
}

describe("poll delivery", () => {
  it("First poll starts from now", async () => {
    emitTrackStarted(1);
    await settle();
    const result = await pollEvents(connection.client, {
      name: TRACK_STARTED,
      cursor: null,
    });
    expect(result.events).toEqual([]);
    expect(typeof result.cursor).toBe("string");
    expect(result.truncated).toBe(false);
    expect(result.hasMore).toBe(false);
    expect(result.nextPollMs).toBe(5000);
    expect(fake.sent).toEqual([]);
  });

  it("Poll returns the events since its cursor in order", async () => {
    const first = await pollEvents(connection.client, {
      name: TRACK_STARTED,
      cursor: null,
    });
    emitTrackStarted(1);
    emitTrackStarted(2);
    await settle();
    const result = await pollEvents(connection.client, {
      name: TRACK_STARTED,
      cursor: first.cursor,
    });
    expect(tlids(result.events)).toEqual([1, 2]);
    expect(result.hasMore).toBe(false);
    expect(result.cursor).not.toBe(first.cursor);
    expect(fake.sent).toEqual([]);
  });

  it("Poll returns at most maxEvents events", async () => {
    const first = await pollEvents(connection.client, {
      name: TRACK_STARTED,
      cursor: null,
    });
    emitTrackStarted(1);
    emitTrackStarted(2);
    emitTrackStarted(3);
    await settle();
    const page1 = await pollEvents(connection.client, {
      name: TRACK_STARTED,
      cursor: first.cursor,
      maxEvents: 2,
    });
    expect(tlids(page1.events)).toEqual([1, 2]);
    expect(page1.hasMore).toBe(true);
    const page2 = await pollEvents(connection.client, {
      name: TRACK_STARTED,
      cursor: page1.cursor,
      maxEvents: 2,
    });
    expect(tlids(page2.events)).toEqual([3]);
    expect(page2.hasMore).toBe(false);
    expect(fake.sent).toEqual([]);
  });
});

describe("cursors", () => {
  it("Cursor older than the buffer reports a gap", async () => {
    const first = await pollEvents(connection.client, {
      name: TRACK_STARTED,
      cursor: null,
    });
    for (let tlid = 1; tlid <= 1001; tlid += 1) emitTrackStarted(tlid);
    await settle();
    const result = await pollEvents(connection.client, {
      name: TRACK_STARTED,
      cursor: first.cursor,
      maxEvents: 10,
    });
    expect(result.truncated).toBe(true);
    expect(tlids(result.events)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(result.hasMore).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it("Cursor from a previous server process reports a gap", async () => {
    const old = await pollEvents(connection.client, {
      name: TRACK_STARTED,
      cursor: null,
    });
    const next = await startProcess();
    const result = await pollEvents(next.client, {
      name: TRACK_STARTED,
      cursor: old.cursor,
    });
    expect(result.truncated).toBe(true);
    expect(result.events).toEqual([]);
    expect(result.hasMore).toBe(false);
    expect(typeof result.cursor).toBe("string");
    expect(result.cursor).not.toBe(old.cursor);
    expect(next.fake.sent).toEqual([]);
  });

  it("Cursor from a previous server process delivers held events on the next poll", async () => {
    const old = await pollEvents(connection.client, {
      name: TRACK_STARTED,
      cursor: null,
    });
    const next = await startProcess();
    next.fake.emitEvent("track_playback_started", trackStartedPayload(1));
    next.fake.emitEvent("track_playback_started", trackStartedPayload(2));
    await settle();
    const gap = await pollEvents(next.client, {
      name: TRACK_STARTED,
      cursor: old.cursor,
    });
    expect(gap.truncated).toBe(true);
    expect(gap.events).toEqual([]);
    expect(gap.hasMore).toBe(true);
    const held = await pollEvents(next.client, {
      name: TRACK_STARTED,
      cursor: gap.cursor,
    });
    expect(held.truncated).toBe(false);
    expect(tlids(held.events)).toEqual([1, 2]);
    expect(next.fake.sent).toEqual([]);
  });
});
