import { request as httpRequest } from "node:http";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { loadConfig } from "../src/config.js";
import {
  createMopidyEvents,
  type MopidyEvents,
} from "../src/events/extension.js";
import { selectResources } from "../src/resources/registry.js";
import { ResourceUpdates } from "../src/resources/updates.js";
import { ALL_RESOURCES, createServer } from "../src/server.js";
import { startHttp, type RunningHttp } from "../src/transports/http.js";
import { connectClient, connectModernClient } from "./helpers/connect.js";
import { eventPayload, tlTrack } from "./helpers/models.js";
import { createFakeClient } from "./helpers/fake-client.js";
import type { FakeMopidy } from "./helpers/fake-mopidy.js";
import { collectUpdates } from "./helpers/resource-updates.js";

const INITIALIZE = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "raw", version: "0" },
  },
});

function raw(
  port: number,
  {
    path = "/mcp",
    headers = {},
  }: { path?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...headers,
        },
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8").on("data", (chunk: string) => (body += chunk));
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, body });
        });
      },
    );
    req.on("error", reject);
    req.end(INITIALIZE);
  });
}

describe("Streamable HTTP transport", () => {
  let running: RunningHttp | undefined;
  let stderr: string;
  let resourceUpdates: ResourceUpdates | undefined;
  let mopidyEvents: MopidyEvents | undefined;
  let fake: FakeMopidy;

  beforeEach(() => {
    stderr = "";
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr += String(chunk);
      return true;
    });
  });

  afterEach(async () => {
    await running?.close();
    running = undefined;
    resourceUpdates?.close();
    resourceUpdates = undefined;
    mopidyEvents?.close();
    mopidyEvents = undefined;
    vi.restoreAllMocks();
  });

  async function start(
    argv: string[],
    env: Record<string, string> = {},
  ): Promise<RunningHttp> {
    const config = loadConfig(
      ["--transport", "http", "--port", "1", ...argv],
      env,
    );
    const created = createFakeClient();
    const { client } = created;
    fake = created.fake;
    running = await startHttp(() => createServer({ client, config }), {
      ...config,
      port: 0,
    });
    return running;
  }

  /**
   * An HTTP server with resource updates, wired as src/index.ts does. Mopidy
   * is online before ResourceUpdates exists, so going online notifies nothing.
   */
  async function startWithUpdates(): Promise<RunningHttp> {
    const config = loadConfig(["--transport", "http", "--port", "1"], {});
    const created = createFakeClient();
    const { client } = created;
    fake = created.fake;
    fake.goOnline();
    resourceUpdates = new ResourceUpdates(
      client,
      selectResources(ALL_RESOURCES, config),
    );
    const deps = { client, config, resourceUpdates };
    running = await startHttp(
      (context) => createServer(deps, context),
      { ...config, port: 0 },
      resourceUpdates,
    );
    return running;
  }

  /** An HTTP server with MCP events, wired as src/index.ts does. */
  async function startWithEvents(): Promise<RunningHttp> {
    const config = loadConfig(["--transport", "http", "--port", "1"], {});
    const created = createFakeClient();
    const { client } = created;
    fake = created.fake;
    mopidyEvents = createMopidyEvents(client, config);
    const deps = { client, config, events: mopidyEvents?.extension };
    running = await startHttp((context) => createServer(deps, context), {
      ...config,
      port: 0,
    });
    return running;
  }

  function modernClient(
    options: { extensions?: EventsClientExtension[] } = {},
  ): Client {
    return new Client(
      { name: "http-test", version: "0" },
      { versionNegotiation: { mode: { pin: "2026-07-28" } }, ...options },
    );
  }

  function httpTransport(port: number): StreamableHTTPClientTransport {
    return new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${String(port)}/mcp`),
    );
  }

  it("Unknown path", async () => {
    const { port } = await start([]);
    expect((await raw(port, { path: "/other" })).status).toBe(404);
  });

  it("DNS-rebinding attempt on loopback", async () => {
    const { port } = await start([]);
    expect(
      (await raw(port, { headers: { host: "evil.example" } })).status,
    ).toBe(403);
  });

  it("accepts loopback Host headers on a loopback bind", async () => {
    const { port } = await start([]);
    expect(
      (await raw(port, { headers: { host: `localhost:${port}` } })).status,
    ).toBe(200);
  });

  it("LAN access with allowed hosts", async () => {
    const { port } = await start([
      "--host",
      "0.0.0.0",
      "--allowed-hosts",
      "192.168.1.10",
    ]);
    expect(
      (await raw(port, { headers: { host: "192.168.1.10:3000" } })).status,
    ).toBe(200);
    expect(
      (await raw(port, { headers: { host: "evil.example" } })).status,
    ).toBe(403);
  });

  it("Loopback is always allowed", async () => {
    const { port } = await start([
      "--host",
      "0.0.0.0",
      "--allowed-hosts",
      "music.lan",
    ]);
    expect(
      (await raw(port, { headers: { host: "localhost:3000" } })).status,
    ).toBe(200);
  });

  it("Non-loopback bind without allowed hosts", async () => {
    const { port } = await start(["--host", "0.0.0.0"]);
    expect(stderr).toMatch(/--allowed-hosts/);
    expect(
      (await raw(port, { headers: { host: "anything.example" } })).status,
    ).toBe(200);
  });

  it("Browser origin not allowed", async () => {
    const { port } = await start([]);
    expect(
      (await raw(port, { headers: { origin: "https://evil.example" } })).status,
    ).toBe(403);
    expect(
      (await raw(port, { headers: { origin: `http://localhost:${port}` } }))
        .status,
    ).toBe(200);
  });

  it("Missing or wrong token", async () => {
    const { port } = await start([], { MOPIDY_MCP_TOKEN: "s3cret" });
    const missing = await raw(port);
    expect(missing.status).toBe(401);
    expect(
      (await raw(port, { headers: { authorization: "Bearer nope" } })).status,
    ).toBe(401);
    expect(
      (await raw(port, { headers: { authorization: "Basic s3cret" } })).status,
    ).toBe(401);
  });

  it("Correct token: the Bearer scheme is case-insensitive", async () => {
    const { port } = await start([], { MOPIDY_MCP_TOKEN: "s3cret" });
    expect(
      (await raw(port, { headers: { authorization: "bearer s3cret" } })).status,
    ).toBe(200);
    expect(
      (await raw(port, { headers: { authorization: "BEARER   s3cret " } }))
        .status,
    ).toBe(200);
  });

  it("LAN access with allowed hosts: entries match regardless of case and port", async () => {
    const { port } = await start([
      "--host",
      "0.0.0.0",
      "--allowed-hosts",
      "Music.LAN:3000",
    ]);
    expect(
      (await raw(port, { headers: { host: "music.lan:3000" } })).status,
    ).toBe(200);
    expect((await raw(port, { headers: { host: "MUSIC.lan" } })).status).toBe(
      200,
    );
  });

  it("survives a runtime error event on the HTTP server", async () => {
    const running = await start([]);
    expect(() =>
      running.server.emit("error", new Error("EMFILE")),
    ).not.toThrow();
    expect(stderr).toMatch(/HTTP server error/);
    expect((await raw(running.port)).status).toBe(200);
  });

  it("Correct token", async () => {
    const { port } = await start([], { MOPIDY_MCP_TOKEN: "s3cret" });
    expect(
      (await raw(port, { headers: { authorization: "Bearer s3cret" } })).status,
    ).toBe(200);
  });

  it("No token configured", async () => {
    const { port } = await start([]);
    expect(stderr).toMatch(/without authentication/i);
    expect((await raw(port)).status).toBe(200);
  });

  it("Two clients at once", async () => {
    const { port } = await start([], { MOPIDY_MCP_TOKEN: "s3cret" });
    const connect = async () => {
      const client = new Client({ name: "http-test", version: "0" });
      await client.connect(
        new StreamableHTTPClientTransport(
          new URL(`http://127.0.0.1:${port}/mcp`),
          {
            requestInit: { headers: { authorization: "Bearer s3cret" } },
          },
        ),
      );
      return client;
    };
    const [a, b] = await Promise.all([connect(), connect()]);
    const [resultA, resultB] = await Promise.all([
      a.callTool({ name: "server_get_status", arguments: {} }),
      b.callTool({ name: "server_get_status", arguments: {} }),
    ]);
    expect(resultA.structuredContent).toMatchObject({ connected: false });
    expect(resultB.structuredContent).toMatchObject({ connected: false });
    await Promise.all([a.close(), b.close()]);
  });

  it("Same tool list on both transports", async () => {
    const { port } = await start([]);
    const httpClient = new Client({ name: "http-test", version: "0" });
    await httpClient.connect(
      new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${port}/mcp`),
      ),
    );
    const overHttp = await httpClient.listTools();
    await httpClient.close();

    const inMemory = await connectClient(
      createServer({
        client: createFakeClient().client,
        config: loadConfig([], {}),
      }),
    );
    expect(overHttp.tools).toEqual((await inMemory.listTools()).tools);
  });

  it("Listening HTTP client receives updates", async () => {
    const { port } = await startWithUpdates();
    const client = new Client(
      { name: "http-test", version: "0" },
      { versionNegotiation: { mode: { pin: "2026-07-28" } } },
    );
    await client.connect(httpTransport(port));
    const updates = collectUpdates(client);

    const subscription = await client.listen({
      resourceSubscriptions: ["mopidy://mixer"],
    });
    fake.emitEvent("volume_changed", { volume: 40 });
    fake.emitEvent("seeked", { time_position: 1 });

    expect(subscription.honoredFilter.resourceSubscriptions).toEqual([
      "mopidy://mixer",
    ]);
    await vi.waitFor(() => {
      expect(updates.length).toBeGreaterThan(0);
    });
    // The playback window closes at the same time; give a stray one time to arrive.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(updates.map((update) => update.uri)).toEqual(["mopidy://mixer"]);
    await subscription.close();
    await client.close();
  });

  it("Legacy HTTP client is not offered subscriptions", async () => {
    const { port } = await startWithUpdates();
    fake.respond("core.mixer.get_volume", 40);
    fake.respond("core.mixer.get_mute", false);
    const client = new Client({ name: "http-test", version: "0" });
    await client.connect(httpTransport(port));

    expect(client.getServerCapabilities()?.resources).toEqual({
      listChanged: false,
    });
    const error: unknown = await client
      .subscribeResource({ uri: "mopidy://mixer" })
      .then(
        () => undefined,
        (rejection: unknown) => rejection,
      );
    expect(error).toMatchObject({ code: -32601 });
    const { contents } = await client.readResource({ uri: "mopidy://mixer" });
    expect(contents).toEqual([
      {
        uri: "mopidy://mixer",
        mimeType: "application/json",
        text: JSON.stringify({ volume: 40, mute: false }),
      },
    ]);
    await client.close();
  });

  it("Same resource list on both transports", async () => {
    const { port } = await start([]);
    const httpClient = new Client({ name: "http-test", version: "0" });
    await httpClient.connect(httpTransport(port));
    const overHttp = await httpClient.listResources();
    await httpClient.close();

    const inMemory = await connectClient(
      createServer({
        client: createFakeClient().client,
        config: loadConfig([], {}),
      }),
    );
    expect(overHttp.resources).toEqual(
      (await inMemory.listResources()).resources,
    );
    expect(overHttp.resources).toHaveLength(4);
  });

  it("Events capability advertised over HTTP", async () => {
    const { port } = await startWithEvents();
    const client = modernClient();
    await client.connect(httpTransport(port));
    expect(
      client.getServerCapabilities()?.extensions?.[
        "io.modelcontextprotocol/events"
      ],
    ).toEqual({});
    await client.close();
    expect(fake.sent).toEqual([]);
  });

  it("Legacy HTTP client is not offered events", async () => {
    const { port } = await startWithEvents();
    const client = new Client({ name: "http-test", version: "0" });
    await client.connect(httpTransport(port));
    expect(
      client.getServerCapabilities()?.extensions?.[
        "io.modelcontextprotocol/events"
      ],
    ).toBeUndefined();
    const error: unknown = await client
      .request(
        {
          method: "events/poll",
          params: { name: "playback.track_started", cursor: null },
        },
        z.looseObject({}),
      )
      .then(
        () => undefined,
        (rejection: unknown) => rejection,
      );
    expect(error).toMatchObject({ code: -32601 });
    await client.close();
    expect(fake.sent).toEqual([]);
  });

  it("Same event types on both transports", async () => {
    const { port } = await startWithEvents();
    const listResult = z.looseObject({ events: z.array(z.unknown()) });
    const httpClient = modernClient();
    await httpClient.connect(httpTransport(port));
    const overHttp = await httpClient.request(
      { method: "events/list", params: {} },
      listResult,
    );
    await httpClient.close();

    const { client } = createFakeClient();
    const config = loadConfig([], {});
    const stdioEvents = createMopidyEvents(client, config);
    const deps = { client, config, events: stdioEvents?.extension };
    const stdio = await connectModernClient((context) =>
      createServer(deps, context),
    );
    const overStdio = await stdio.client.request(
      { method: "events/list", params: {} },
      listResult,
    );
    await stdio.close();
    stdioEvents?.close();
    await client.close();
    expect(overHttp.events).toHaveLength(2);
    expect(overHttp.events).toEqual(overStdio.events);
  });

  it("HTTP push subscriber receives a track start", async () => {
    const { port } = await startWithEvents();
    const events = new EventsClientExtension();
    const client = modernClient({ extensions: [events] });
    await client.connect(httpTransport(port));
    const subscription = await events.subscribe({
      name: "playback.track_started",
      delivery: "push",
    });
    expect(subscription.deliveryMode).toBe("push");
    // subscribe() resolves once notifications/events/active arrived, so the
    // stream is open before Mopidy emits.
    const iterator = subscription[Symbol.asyncIterator]();
    const next = iterator.next();
    fake.emitEvent(
      "track_playback_started",
      eventPayload({
        tl_track: tlTrack(8, { uri: "file:///music/tone-440.wav" }),
      }),
    );
    let settled = false;
    void next.then(() => {
      settled = true;
    });
    await vi.waitFor(() => {
      expect(settled).toBe(true);
    });
    const occurrence: { data: unknown } | undefined = (await next).value as
      { data: unknown } | undefined;
    expect(occurrence?.data).toEqual({
      track: { tlid: 8, uri: "file:///music/tone-440.wav" },
    });
    await subscription.cancel();
    await client.close();
    expect(fake.sent).toEqual([]);
  });
});
