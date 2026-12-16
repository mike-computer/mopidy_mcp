import { afterEach, describe, expect, it } from "vitest";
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
});
