import { McpServer } from "@modelcontextprotocol/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { connectClient } from "../../test/helpers/connect.js";
import { createFakeClient } from "../../test/helpers/fake-client.js";
import { loadConfig, type Config } from "../config.js";
import { MopidyOfflineError } from "../mopidy/errors.js";
import { defineTool, registerTools, type Tool } from "./registry.js";

const handlers = {
  getVolume: vi.fn(() => Promise.resolve({ volume: 50 })),
  setVolume: vi.fn(() => Promise.resolve({ volume: 10 })),
  play: vi.fn(() => Promise.resolve({ state: "playing" })),
};

const testTools: Tool[] = [
  defineTool({
    name: "mixer_get_volume",
    toolset: "mixer",
    title: "Get volume",
    description: "Test-only read tool.",
    inputSchema: z.object({}),
    outputSchema: z.object({ volume: z.number() }),
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
    handler: () => handlers.getVolume(),
  }),
  defineTool({
    name: "mixer_set_volume",
    toolset: "mixer",
    title: "Set volume",
    description: "Test-only write tool.",
    inputSchema: z.object({
      volume: z.number().int().min(0).max(100).describe("Volume 0-100"),
    }),
    outputSchema: z.object({ volume: z.number() }),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    handler: () => handlers.setVolume(),
  }),
  defineTool({
    name: "playback_play",
    toolset: "playback",
    title: "Play",
    description: "Test-only playback tool.",
    inputSchema: z.object({}),
    outputSchema: z.object({ state: z.string() }),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    handler: () => handlers.play(),
  }),
];

async function setup(config: Config, tools: Tool[] = testTools) {
  const server = new McpServer({ name: "test", version: "0.0.0" });
  registerTools(server, tools, { client: createFakeClient().client, config });
  return connectClient(server);
}

const names = async (config: Config) =>
  (await (await setup(config)).listTools()).tools
    .map((tool) => tool.name)
    .sort();

describe("registerTools", () => {
  beforeEach(() => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const handler of Object.values(handlers)) handler.mockClear();
  });

  it("registers every tool by default", async () => {
    expect(await names(loadConfig([], {}))).toEqual([
      "mixer_get_volume",
      "mixer_set_volume",
      "playback_play",
    ]);
  });

  it("Restricting toolsets", async () => {
    expect(await names(loadConfig(["--toolsets", "mixer"], {}))).toEqual([
      "mixer_get_volume",
      "mixer_set_volume",
    ]);
  });

  it("Mutating tool hidden", async () => {
    expect(await names(loadConfig(["--read-only"], {}))).toEqual([
      "mixer_get_volume",
    ]);
  });

  it("Mutating tool hidden: a tool without readOnlyHint fails closed", async () => {
    const [first] = testTools;
    if (first === undefined) throw new Error("missing test tool");
    const unannotated = {
      ...first,
      name: "mixer_get_mute",
      annotations: {},
    } as unknown as Tool;
    const client = await setup(loadConfig(["--read-only"], {}), [unannotated]);
    expect((await client.listTools()).tools).toEqual([]);
  });

  it("Calling a hidden tool", async () => {
    const client = await setup(loadConfig(["--read-only"], {}));
    const outcome = await client
      .callTool({ name: "mixer_set_volume", arguments: { volume: 10 } })
      .then(
        (result) => ({ result }),
        (error: unknown) => ({ error }),
      );
    if ("result" in outcome) {
      expect(outcome.result.isError).toBe(true);
      expect(JSON.stringify(outcome.result.content)).toMatch(
        /not found|unknown/i,
      );
    } else {
      expect(String(outcome.error)).toMatch(/not found|unknown/i);
    }
    expect(handlers.setVolume).not.toHaveBeenCalled();
  });

  it("returns the handler output as structured content and text", async () => {
    const client = await setup(loadConfig([], {}));
    const result = await client.callTool({
      name: "mixer_get_volume",
      arguments: {},
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ volume: 50 });
    expect(result.content).toEqual([
      { type: "text", text: JSON.stringify({ volume: 50 }) },
    ]);
  });

  it("maps Mopidy errors to isError results (Failure while Mopidy is offline)", async () => {
    handlers.getVolume.mockRejectedValueOnce(
      new MopidyOfflineError("ws://pi/mopidy/ws"),
    );
    const client = await setup(loadConfig([], {}));
    const result = await client.callTool({
      name: "mixer_get_volume",
      arguments: {},
    });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      {
        type: "text",
        text: new MopidyOfflineError("ws://pi/mopidy/ws").message,
      },
    ]);
  });

  it("Handler throws", async () => {
    const stderr = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    handlers.getVolume.mockRejectedValueOnce(
      new Error("secret internal detail"),
    );
    const client = await setup(loadConfig([], {}));

    const failed = await client.callTool({
      name: "mixer_get_volume",
      arguments: {},
    });
    expect(failed.isError).toBe(true);
    const text = JSON.stringify(failed.content);
    expect(text).toMatch(/unexpected error/i);
    expect(text).not.toContain("secret internal detail");
    const logged = stderr.mock.calls.map(([chunk]) => String(chunk)).join("");
    expect(logged).toContain("secret internal detail");
    expect(logged).toMatch(/at .*registry\.test\.ts/);

    const next = await client.callTool({
      name: "mixer_get_volume",
      arguments: {},
    });
    expect(next.isError).toBeFalsy();
  });
});
