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
let stderr: MockInstance<typeof process.stderr.write>;

/** Lets queued emits reach the event buffer: they settle in microtasks. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Polls `name` from now and returns the cursor to read later events with. */
async function startPoll(
  name: string,
  args: Record<string, unknown> = {},
): Promise<string> {
  const first = await pollEvents(connection.client, {
    name,
    arguments: args,
    cursor: null,
  });
  if (first.cursor === null) throw new Error("expected a cursor");
  return first.cursor;
}

beforeEach(async () => {
  stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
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

describe("playback.track_started", () => {
  it("Track start delivered with a compact track", async () => {
    const cursor = await startPoll(TRACK_STARTED);
    fake.emitEvent(
      "track_playback_started",
      eventPayload({
        tl_track: tlTrack(2049, {
          uri: "file:///music/tone-440.wav",
          name: "tone-440.wav",
          length: 30185,
          bitrate: 2822400,
        }),
      }),
    );
    await settle();
    const result = await pollEvents(connection.client, {
      name: TRACK_STARTED,
      cursor,
    });
    expect(result.events).toHaveLength(1);
    const [event] = result.events;
    expect(event?.name).toBe(TRACK_STARTED);
    expect(event?.eventId).not.toBe("");
    expect(new Date(event?.timestamp ?? "").toISOString()).toBe(
      event?.timestamp,
    );
    expect(event?.data).toStrictEqual({
      track: {
        tlid: 2049,
        uri: "file:///music/tone-440.wav",
        name: "tone-440.wav",
        durationMs: 30185,
      },
    });
    expect(stderr).not.toHaveBeenCalled();
    expect(fake.sent).toEqual([]);
  });
});
