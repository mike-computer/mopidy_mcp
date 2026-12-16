import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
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
import {
  collectUpdates,
  type CollectedUpdate,
} from "../../test/helpers/resource-updates.js";
import { loadConfig } from "../config.js";
import { ALL_RESOURCES, createServer } from "../server.js";
import { selectResources } from "./registry.js";
import { ResourceUpdates, UPDATE_WINDOW_MS } from "./updates.js";

const MIXER = "mopidy://mixer";
const PLAYBACK = "mopidy://playback";

let fake: FakeMopidy;
let resourceUpdates: ResourceUpdates;
let stderr: MockInstance<typeof process.stderr.write>;

/**
 * A 2025-era in-memory client of a stdio-configured server with resource
 * updates. The notifications of going online are flushed and cleared.
 */
async function setup(): Promise<{
  client: Client;
  server: McpServer;
  updates: CollectedUpdate[];
}> {
  const created = createFakeClient();
  fake = created.fake;
  const config = loadConfig([], {});
  resourceUpdates = new ResourceUpdates(
    created.client,
    selectResources(ALL_RESOURCES, config),
  );
  const server = createServer({
    client: created.client,
    config,
    resourceUpdates,
  });
  const client = await connectClient(server);
  const updates = collectUpdates(client);
  vi.useFakeTimers();
  fake.goOnline();
  await vi.advanceTimersByTimeAsync(UPDATE_WINDOW_MS);
  updates.length = 0;
  return { client, server, updates };
}

beforeEach(() => {
  stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  resourceUpdates.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("2025-era stdio subscriptions", () => {
  it("Subscribed stdio client receives updates", async () => {
    const { client, updates } = await setup();
    expect(client.getServerCapabilities()?.resources).toEqual({
      listChanged: false,
      subscribe: true,
    });
    await client.subscribeResource({ uri: MIXER });

    fake.emitEvent("volume_changed", { volume: 40 });
    await vi.advanceTimersByTimeAsync(1000);

    expect(updates.map((update) => update.uri)).toEqual([MIXER]);
  });

  it("Unsubscribed resource is not notified", async () => {
    const { client, updates } = await setup();
    await client.subscribeResource({ uri: MIXER });
    await client.unsubscribeResource({ uri: MIXER });
    await client.subscribeResource({ uri: PLAYBACK });

    fake.emitEvent("volume_changed", { volume: 40 });
    await vi.advanceTimersByTimeAsync(1000);

    expect(updates).toEqual([]);
  });

  it("Subscribing to an unknown resource fails", async () => {
    const { client } = await setup();

    const error: unknown = await client
      .subscribeResource({ uri: "mopidy://history" })
      .then(
        () => undefined,
        (rejection: unknown) => rejection,
      );

    expect(error).toMatchObject({ code: -32602 });
  });

  it("sends nothing to a closed instance and logs no error", async () => {
    const { client, server } = await setup();
    await client.subscribeResource({ uri: MIXER });
    const send = vi.spyOn(server.server, "sendResourceUpdated");
    await client.close();
    const connected = vi.spyOn(server, "isConnected");
    stderr.mockClear();

    fake.emitEvent("volume_changed", { volume: 40 });
    await vi.advanceTimersByTimeAsync(1000);

    expect(send).not.toHaveBeenCalled();
    // The listener was detached on close, so it is not even consulted.
    expect(connected).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
  });

  it("subscribes by the normalised URI, like a resource read", async () => {
    const { client, updates } = await setup();
    await client.subscribeResource({ uri: "MOPIDY://mixer" });

    fake.emitEvent("volume_changed", { volume: 40 });
    await vi.advanceTimersByTimeAsync(1000);

    expect(updates.map((update) => update.uri)).toEqual([MIXER]);
  });
});

describe("2026-07-28 stdio subscriptions", () => {
  it("Listening stdio client receives updates", async () => {
    const created = createFakeClient();
    fake = created.fake;
    const config = loadConfig([], {});
    resourceUpdates = new ResourceUpdates(
      created.client,
      selectResources(ALL_RESOURCES, config),
    );
    const deps = { client: created.client, config, resourceUpdates };
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const handle = serveStdio((context) => createServer(deps, context), {
      transport: serverTransport,
    });
    const client = new Client(
      { name: "test-client", version: "0.0.0" },
      { versionNegotiation: { mode: { pin: "2026-07-28" } } },
    );
    await client.connect(clientTransport);
    const updates = collectUpdates(client);
    expect(client.getServerCapabilities()?.resources).toEqual({
      listChanged: false,
      subscribe: true,
    });

    const subscription = await client.listen({
      resourceSubscriptions: [MIXER],
    });
    vi.useFakeTimers();
    fake.goOnline();
    await vi.advanceTimersByTimeAsync(UPDATE_WINDOW_MS);
    updates.length = 0;

    fake.emitEvent("volume_changed", { volume: 40 });
    fake.emitEvent("seeked", { time_position: 1 });
    await vi.advanceTimersByTimeAsync(1000);

    expect(subscription.honoredFilter.resourceSubscriptions).toEqual([MIXER]);
    expect(updates.map((update) => update.uri)).toEqual([MIXER]);
    expect(
      updates[0]?.meta?.["io.modelcontextprotocol/subscriptionId"],
    ).toEqual(expect.anything());
    vi.useRealTimers();
    await subscription.close();
    await client.close();
    await handle.close();
  });
});
