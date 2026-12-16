import { createServer } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { spawnServer, type SpawnedServer } from "./helpers/spawn-server.js";

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => {
        resolve(
          typeof address === "object" && address !== null ? address.port : 0,
        );
      });
    });
  });
}

describe("process lifecycle (spawned process)", () => {
  let server: SpawnedServer | undefined;

  afterEach(() => {
    server?.child.kill("SIGKILL");
    server = undefined;
  });

  it("SIGTERM while idle", async () => {
    server = spawnServer();
    await server.initialize();
    server.child.kill("SIGTERM");
    expect(await server.exited).toBe(0);
    expect(server.stderr()).toMatch(/Shutting down/);
  });

  it("SIGINT while idle", async () => {
    server = spawnServer();
    await server.initialize();
    server.child.kill("SIGINT");
    expect(await server.exited).toBe(0);
  });

  it("stdin closed", { timeout: 15000 }, async () => {
    server = spawnServer();
    await server.initialize();
    // Let at least one reconnect cycle start so shutdown happens during backoff (F9).
    await expect
      .poll(() => server?.stderr(), { timeout: 5000 })
      .toMatch(/next attempt/);
    server.child.stdin.end();
    expect(await server.exited).toBe(0);
    const afterShutdown = server.stderr().split("Shutting down")[1] ?? "";
    expect(afterShutdown).not.toMatch(/next attempt|Connected to Mopidy/);
  });

  it("Invalid value", async () => {
    server = spawnServer(["--port", "0"]);
    expect(await server.exited).toBe(1);
    expect(server.stdoutLines).toEqual([]);
    expect(server.stderr()).toMatch(/--port \/ MOPIDY_MCP_PORT/);
  });

  it("stdio ignores the token", async () => {
    server = spawnServer([], { MOPIDY_MCP_TOKEN: "s3cret" });
    await server.initialize();
    const response = await server.request(1, "tools/list");
    expect(
      (response.result as { tools: unknown[] }).tools.length,
    ).toBeGreaterThan(0);
  });

  it("HTTP transport also shuts down on SIGTERM", async () => {
    server = spawnServer([
      "--transport",
      "http",
      "--port",
      String(await freePort()),
    ]);
    await expect
      .poll(() => server?.stderr(), { timeout: 5000 })
      .toMatch(/Serving MCP over HTTP/);
    server.child.kill("SIGTERM");
    expect(await server.exited).toBe(0);
  });
});
