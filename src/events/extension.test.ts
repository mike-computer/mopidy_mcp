import { ProtocolError } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  connectClient,
  connectModernClient,
} from "../../test/helpers/connect.js";
import { pollEvents } from "../../test/helpers/events.js";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import type { FakeMopidy } from "../../test/helpers/fake-mopidy.js";
import { z } from "zod";
import { loadConfig } from "../config.js";
import type { MopidyClient } from "../mopidy/client.js";
import { createServer, type ServerDeps } from "../server.js";
import { createMopidyEvents, type MopidyEvents } from "./extension.js";

const EVENTS = "io.modelcontextprotocol/events";

let client: MopidyClient;
let fake: FakeMopidy;
let mopidyEvents: MopidyEvents | undefined;

function deps(args: string[] = []): ServerDeps {
  const config = loadConfig(args, {});
  mopidyEvents = createMopidyEvents(client, config);
  return { client, config, events: mopidyEvents?.extension };
}

beforeEach(() => {
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  ({ client, fake } = createFakeClient());
});

afterEach(async () => {
  mopidyEvents?.close();
  mopidyEvents = undefined;
  await client.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("events capability", () => {
  it("Events capability advertised over stdio", async () => {
    const serverDeps = deps();
    const connection = await connectModernClient((context) =>
      createServer(serverDeps, context),
    );
    expect(
      connection.client.getServerCapabilities()?.extensions?.[EVENTS],
    ).toEqual({});
    await connection.close();
    expect(fake.sent).toEqual([]);
  });

  it("Legacy stdio client is not offered events", async () => {
    const legacy = await connectClient(createServer(deps()));
    expect(
      legacy.getServerCapabilities()?.extensions?.[EVENTS],
    ).toBeUndefined();
    const error: unknown = await legacy
      .request({ method: "events/list", params: {} }, z.looseObject({}))
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ProtocolError);
    expect((error as ProtocolError).code).toBe(-32601);
    const { tools } = await legacy.listTools();
    expect(tools.length).toBeGreaterThan(0);
    await legacy.close();
    expect(fake.sent).toEqual([]);
  });

  it("Subscribing while Mopidy is offline succeeds", async () => {
    const serverDeps = deps();
    const connection = await connectModernClient((context) =>
      createServer(serverDeps, context),
    );
    // Mopidy never comes online. A request waiting for the connection would
    // hang here, as fake time never reaches the 5 s connection wait.
    vi.useFakeTimers();
    const { events } = await connection.client.request(
      { method: "events/list", params: {} },
      z.looseObject({ events: z.array(z.looseObject({ name: z.string() })) }),
    );
    expect(events.map((event) => event.name)).toContain(
      "playback.track_started",
    );
    const poll = await pollEvents(connection.client, {
      name: "playback.track_started",
      cursor: null,
    });
    expect(poll.cursor).toEqual(expect.any(String));
    vi.useRealTimers();
    await connection.close();
    expect(fake.sent).toEqual([]);
  });
});
