import { beforeEach, describe, expect, it, vi } from "vitest";
import { connectClient } from "../../test/helpers/connect.js";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import { loadConfig } from "../config.js";
import { createServer } from "../server.js";

const URL = "ws://mopidy.test:6680/mopidy/ws";

async function setup(argv: string[] = []) {
  const { client: mopidy, fake } = createFakeClient({ url: URL });
  const client = await connectClient(
    createServer({ client: mopidy, config: loadConfig(argv, {}) }),
  );
  return { client, fake };
}

const status = async (client: Awaited<ReturnType<typeof setup>>["client"]) =>
  client.callTool({ name: "server_get_status", arguments: {} });

describe("server_get_status", () => {
  beforeEach(() => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  });

  it("Connected", async () => {
    const { client, fake } = await setup();
    fake.uriSchemes = ["file", "youtube"];
    fake.version = "4.0.1";
    fake.goOnline();

    const result = await status(client);
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      connected: true,
      mopidyUrl: URL,
      mopidyVersion: "4.0.1",
      uriSchemes: ["file", "youtube"],
      readOnly: false,
      toolsets: [
        "playback",
        "tracklist",
        "library",
        "mixer",
        "playlists",
        "server",
      ],
    });
  });

  it("Offline", async () => {
    const { client, fake } = await setup();
    const started = performance.now();
    const result = await status(client);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      connected: false,
      mopidyUrl: URL,
      mopidyVersion: null,
      uriSchemes: null,
    });
    expect(fake.sent).toEqual([]);
  });

  it("reports connected:false when the connection drops during the status call", async () => {
    const { client, fake } = await setup();
    fake.goOnline();
    fake.hangNext();
    const pending = status(client);
    await vi.waitFor(() => {
      expect(fake.pendingCount).toBe(1);
    });
    fake.goOffline();
    const result = await pending;
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      connected: false,
      mopidyVersion: null,
      uriSchemes: null,
    });
  });

  it("returns an isError result when Mopidy rejects the request", async () => {
    const { client, fake } = await setup();
    fake.goOnline();
    fake.failNext("internal");
    const result = await status(client);
    expect(result.isError).toBe(true);
  });

  it("reflects read-only mode and enabled toolsets", async () => {
    const { client } = await setup(["--read-only", "--toolsets", "mixer"]);
    const result = await status(client);
    expect(result.structuredContent).toMatchObject({
      readOnly: true,
      toolsets: ["mixer", "server"],
    });
  });

  it("Available in read-only mode", async () => {
    const { client } = await setup(["--read-only"]);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain("server_get_status");
  });

  it("Server toolset always present", async () => {
    const { client } = await setup(["--toolsets", "mixer"]);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain("server_get_status");
  });

  it("declares read-only, non-destructive, idempotent annotations", async () => {
    const { client } = await setup();
    const { tools } = await client.listTools();
    const tool = tools.find(
      (candidate) => candidate.name === "server_get_status",
    );
    expect(tool?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    });
    expect(tool?.outputSchema).toBeDefined();
  });
});
