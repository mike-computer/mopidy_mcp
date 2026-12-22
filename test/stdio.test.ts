import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { spawnServer, type SpawnedServer } from "./helpers/spawn-server.js";

describe("stdio transport (spawned process)", () => {
  let server: SpawnedServer | undefined;

  afterEach(() => {
    server?.child.kill("SIGKILL");
    server = undefined;
  });

  it("Mopidy down at startup: initializes and lists tools over stdio", async () => {
    server = spawnServer();
    await server.initialize();
    const response = await server.request(1, "tools/list");
    const tools = (response.result as { tools: { name: string }[] }).tools;
    expect(tools.map((tool) => tool.name)).toContain("server_get_status");
  });

  it("Logging while serving over stdio", async () => {
    server = spawnServer();
    await server.initialize();
    await server.request(1, "tools/call", {
      name: "server_get_status",
      arguments: {},
    });
    await expect
      .poll(() => server?.stderr(), { timeout: 5000 })
      .toMatch(/Mopidy unreachable/);
    expect(server.stdoutLines.length).toBeGreaterThan(0);
    for (const line of server.stdoutLines) {
      expect(JSON.parse(line)).toMatchObject({ jsonrpc: "2.0" });
    }
  });

  it("spawned stdio server declares resource subscriptions", async () => {
    server = spawnServer();
    const initialized = await server.request(0, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "spawn-test", version: "0.0.0" },
    });
    server.send({ method: "notifications/initialized" });
    const { capabilities } = initialized.result as {
      capabilities: Record<string, unknown>;
    };
    expect(capabilities.resources).toEqual({
      listChanged: false,
      subscribe: true,
    });

    const response = await server.request(1, "resources/list");
    const { resources } = response.result as { resources: { uri: string }[] };
    expect(resources.map((resource) => resource.uri).sort()).toEqual([
      "mopidy://mixer",
      "mopidy://playback",
      "mopidy://playlists",
      "mopidy://tracklist",
    ]);
  });

  it("spawned stdio server offers events to 2026-07-28 clients", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", "src/index.ts"],
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: {
        PATH: process.env.PATH ?? "",
        // Nothing listens there, so Mopidy stays unreachable.
        MOPIDY_URL: "ws://127.0.0.1:1/mopidy/ws",
      },
      stderr: "ignore",
    });
    const client = new Client(
      { name: "spawn-test", version: "0.0.0" },
      { versionNegotiation: { mode: { pin: "2026-07-28" } } },
    );
    await client.connect(transport);
    try {
      expect(
        client.getServerCapabilities()?.extensions?.[
          "io.modelcontextprotocol/events"
        ],
      ).toEqual({});
      const { events } = await client.request(
        { method: "events/list", params: {} },
        z.looseObject({
          events: z.array(z.looseObject({ name: z.string() })),
        }),
      );
      expect(events.map((event) => event.name)).toEqual([
        "playback.track_started",
        "playback.state_changed",
      ]);
    } finally {
      await client.close();
    }
  });
});
