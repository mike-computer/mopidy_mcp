import type { Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectModernClient } from "../../test/helpers/connect.js";
import {
  collectEventNotifications,
  type EventNotification,
  openEventStream,
  pollEvents,
} from "../../test/helpers/events.js";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import type { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import { eventPayload, tlTrack } from "../../test/helpers/models.js";
import { loadConfig } from "../config.js";
import type { MopidyClient } from "../mopidy/client.js";
import { createServer } from "../server.js";
import { createMopidyEvents, type MopidyEvents } from "./extension.js";

const TRACK_STARTED = "playback.track_started";
const STATE_CHANGED = "playback.state_changed";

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
  vi.useRealTimers();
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

const SUBSCRIPTION_ID = "io.modelcontextprotocol/subscriptionId";

function subscriptionIdOf(
  notification: EventNotification | undefined,
): unknown {
  return (notification?.params._meta as Record<string, unknown> | undefined)?.[
    SUBSCRIPTION_ID
  ];
}

function ofMethod(
  received: EventNotification[],
  suffix: "active" | "event" | "heartbeat" | "error" | "terminated",
): EventNotification[] {
  return received.filter(
    (notification) => notification.method === `notifications/events/${suffix}`,
  );
}

function tlidOf(notification: EventNotification | undefined): unknown {
  return (
    notification?.params.data as { track?: { tlid?: number } } | undefined
  )?.track?.tlid;
}

describe("push delivery", () => {
  it("Push stream is confirmed before events", async () => {
    const received = collectEventNotifications(connection.client);
    const stream = openEventStream(connection.client, {
      name: TRACK_STARTED,
      cursor: null,
    });
    await vi.waitFor(() => {
      expect(ofMethod(received, "active")).toHaveLength(1);
    });
    emitTrackStarted(3);
    await vi.waitFor(() => {
      expect(ofMethod(received, "event")).toHaveLength(1);
    });
    const [active, event] = received;
    expect(active?.method).toBe("notifications/events/active");
    expect(active?.params.cursor).toEqual(expect.any(String));
    expect(active?.params.truncated).toBe(false);
    expect(active?.params.heartbeatMs).toBe(30000);
    expect(event?.method).toBe("notifications/events/event");
    expect(tlidOf(event)).toBe(3);
    expect(event?.params.cursor).toEqual(expect.any(String));
    expect(subscriptionIdOf(active)).toEqual(expect.anything());
    expect(subscriptionIdOf(event)).toEqual(subscriptionIdOf(active));
    stream.cancel();
    await stream.done;
    expect(fake.sent).toEqual([]);
  });

  it("Quiet push stream sends heartbeats", async () => {
    vi.useFakeTimers();
    const received = collectEventNotifications(connection.client);
    const stream = openEventStream(connection.client, {
      name: STATE_CHANGED,
      cursor: null,
    });
    await vi.waitFor(() => {
      expect(ofMethod(received, "active")).toHaveLength(1);
    });
    await vi.advanceTimersByTimeAsync(29_000);
    expect(ofMethod(received, "heartbeat")).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    const heartbeats = ofMethod(received, "heartbeat");
    expect(heartbeats).toHaveLength(1);
    expect(heartbeats[0]?.params.cursor).toEqual(expect.any(String));
    expect(subscriptionIdOf(heartbeats[0])).toEqual(
      subscriptionIdOf(ofMethod(received, "active")[0]),
    );
    stream.cancel();
    await stream.done;
    vi.useRealTimers();
    expect(fake.sent).toEqual([]);
  });

  it("Suggested heartbeat interval is clamped to 5 to 30 seconds", async () => {
    const received = collectEventNotifications(connection.client);
    const short = openEventStream(connection.client, {
      name: STATE_CHANGED,
      cursor: null,
      heartbeatMs: 100,
    });
    await vi.waitFor(() => {
      expect(ofMethod(received, "active")).toHaveLength(1);
    });
    const long = openEventStream(connection.client, {
      name: STATE_CHANGED,
      cursor: null,
      heartbeatMs: 120_000,
    });
    await vi.waitFor(() => {
      expect(ofMethod(received, "active")).toHaveLength(2);
    });
    expect(
      ofMethod(received, "active").map((active) => active.params.heartbeatMs),
    ).toEqual([5000, 30000]);
    short.cancel();
    long.cancel();
    await Promise.all([short.done, long.done]);
    expect(fake.sent).toEqual([]);
  });

  it("Cancelled push stream receives no further events", async () => {
    const received = collectEventNotifications(connection.client);
    const stream = openEventStream(connection.client, {
      name: TRACK_STARTED,
      cursor: null,
    });
    await vi.waitFor(() => {
      expect(ofMethod(received, "active")).toHaveLength(1);
    });
    stream.cancel();
    await stream.done;
    const before = received.length;
    emitTrackStarted(4);
    await settle();
    // A round trip on the same connection: anything sent for the emit before
    // it would have arrived by now.
    await pollEvents(connection.client, { name: TRACK_STARTED, cursor: null });
    expect(received).toHaveLength(before);
    expect(fake.sent).toEqual([]);
  });

  it("Push stream resumed from a cursor replays missed events", async () => {
    const received = collectEventNotifications(connection.client);
    const first = openEventStream(connection.client, {
      name: TRACK_STARTED,
      cursor: null,
    });
    await vi.waitFor(() => {
      expect(ofMethod(received, "active")).toHaveLength(1);
    });
    emitTrackStarted(5);
    await vi.waitFor(() => {
      expect(ofMethod(received, "event")).toHaveLength(1);
    });
    const cursor = ofMethod(received, "event")[0]?.params.cursor;
    first.cancel();
    await first.done;
    emitTrackStarted(6);
    await settle();
    received.length = 0;
    const resumed = openEventStream(connection.client, {
      name: TRACK_STARTED,
      cursor,
    });
    await vi.waitFor(() => {
      expect(ofMethod(received, "event")).toHaveLength(1);
    });
    expect(received[0]?.method).toBe("notifications/events/active");
    expect(received[0]?.params.truncated).toBe(false);
    expect(tlidOf(ofMethod(received, "event")[0])).toBe(6);
    resumed.cancel();
    await resumed.done;
    expect(fake.sent).toEqual([]);
  });
});

describe("subscribers and Mopidy connection", () => {
  it("Several push subscribers each receive the event", async () => {
    const config = loadConfig([], {});
    const deps = { client: mopidy, config, events: mopidyEvents?.extension };
    const second = await connectModernClient((context) =>
      createServer(deps, context),
    );
    cleanups.push(() => second.close());
    const receivedA = collectEventNotifications(connection.client);
    const receivedB = collectEventNotifications(second.client);
    const streamA = openEventStream(connection.client, {
      name: TRACK_STARTED,
      cursor: null,
    });
    const streamB = openEventStream(second.client, {
      name: TRACK_STARTED,
      cursor: null,
    });
    await vi.waitFor(() => {
      expect(ofMethod(receivedA, "active")).toHaveLength(1);
      expect(ofMethod(receivedB, "active")).toHaveLength(1);
    });
    emitTrackStarted(4);
    await vi.waitFor(() => {
      expect(ofMethod(receivedA, "event")).toHaveLength(1);
      expect(ofMethod(receivedB, "event")).toHaveLength(1);
    });
    await settle();
    expect(ofMethod(receivedA, "event").map(tlidOf)).toEqual([4]);
    expect(ofMethod(receivedB, "event").map(tlidOf)).toEqual([4]);
    streamA.cancel();
    streamB.cancel();
    await Promise.all([streamA.done, streamB.done]);
    expect(fake.sent).toEqual([]);
  });

  it("Subscriptions survive a Mopidy reconnect", async () => {
    fake.goOnline();
    const received = collectEventNotifications(connection.client);
    const stream = openEventStream(connection.client, {
      name: TRACK_STARTED,
      cursor: null,
    });
    await vi.waitFor(() => {
      expect(ofMethod(received, "active")).toHaveLength(1);
    });
    fake.goOffline();
    fake.goOnline();
    emitTrackStarted(9);
    await vi.waitFor(() => {
      expect(ofMethod(received, "event")).toHaveLength(1);
    });
    await settle();
    expect(tlidOf(ofMethod(received, "event")[0])).toBe(9);
    expect(subscriptionIdOf(ofMethod(received, "event")[0])).toEqual(
      subscriptionIdOf(ofMethod(received, "active")[0]),
    );
    expect(ofMethod(received, "active")).toHaveLength(1);
    expect(ofMethod(received, "error")).toEqual([]);
    expect(ofMethod(received, "terminated")).toEqual([]);
    stream.cancel();
    await stream.done;
    expect(fake.sent).toEqual([]);
  });
});
