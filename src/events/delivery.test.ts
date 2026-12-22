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
  fake.emitEvent(
    "track_playback_started",
    eventPayload({
      tl_track: tlTrack(tlid, { uri: `file:///music/${String(tlid)}.wav` }),
    }),
  );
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

afterEach(async () => {
  await connection.close();
  mopidyEvents?.close();
  await mopidy.close();
  vi.restoreAllMocks();
});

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
});
