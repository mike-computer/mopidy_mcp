// Conventions every exposed tool must satisfy, checked over tools/list exactly
// as an MCP host sees it (spec: server-runtime "Tool definition conventions").
import type { Tool as ListedTool } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { loadConfig, TOOLSETS } from "../src/config.js";
import { ALL_TOOLS, createServer } from "../src/server.js";
import { defineTool, registerTools, type Tool } from "../src/tools/registry.js";
import { connectClient } from "./helpers/connect.js";
import { createFakeClient } from "./helpers/fake-client.js";

const NAME = /^[a-z]+(?:_[a-z]+)+$/;
const HINTS = ["readOnlyHint", "destructiveHint", "idempotentHint"] as const;

function violations(tools: ListedTool[]): string[] {
  const problems: string[] = [];
  for (const tool of tools) {
    if (!NAME.test(tool.name))
      problems.push(`${tool.name}: name is not <controller>_<verb> snake_case`);
    if (!tool.description?.trim())
      problems.push(`${tool.name}: missing description`);
    for (const hint of HINTS) {
      if (typeof tool.annotations?.[hint] !== "boolean")
        problems.push(`${tool.name}: missing ${hint}`);
    }
    const properties = (tool.inputSchema.properties ?? {}) as Record<
      string,
      { description?: string }
    >;
    for (const [field, schema] of Object.entries(properties)) {
      if (!schema.description?.trim())
        problems.push(
          `${tool.name}: input field "${field}" has no description`,
        );
    }
    if (tool.outputSchema === undefined)
      problems.push(`${tool.name}: missing output schema`);
  }
  return problems;
}

async function listTools(argv: string[]): Promise<ListedTool[]> {
  const client = await connectClient(
    createServer({
      client: createFakeClient().client,
      config: loadConfig(argv, {}),
    }),
  );
  return (await client.listTools()).tools;
}

const configurations: [string, string[]][] = [
  ["default", []],
  ["read-only", ["--read-only"]],
  ...TOOLSETS.map((toolset): [string, string[]] => [
    `only ${toolset}`,
    ["--toolsets", toolset],
  ]),
];

describe("Tool list invariants", () => {
  beforeEach(() => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  });

  it.each(configurations)(
    "Tool list invariants: %s configuration",
    async (_name, argv) => {
      const tools = await listTools(argv);
      expect(tools.length).toBeGreaterThan(0);
      expect(violations(tools)).toEqual([]);
    },
  );

  it("every tool name starts with its toolset (controller)", () => {
    for (const tool of ALL_TOOLS) {
      expect(tool.name.startsWith(`${tool.toolset}_`), tool.name).toBe(true);
    }
  });

  it("tool names are unique", () => {
    const names = ALL_TOOLS.map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("detects a tool that violates the conventions", async () => {
    const broken = defineTool({
      name: "BadName",
      toolset: "mixer",
      title: "Broken",
      description: "",
      inputSchema: z.object({ level: z.number() }),
      outputSchema: z.object({}),
      annotations: { readOnlyHint: true } as unknown as Tool["annotations"],
      handler: () => Promise.resolve({}),
    });
    const server = new McpServer({ name: "test", version: "0.0.0" });
    registerTools(server, [broken], {
      client: createFakeClient().client,
      config: loadConfig([], {}),
    });
    const client = await connectClient(server);
    const problems = violations((await client.listTools()).tools);
    expect(problems).toEqual(
      expect.arrayContaining([
        "BadName: name is not <controller>_<verb> snake_case",
        "BadName: missing description",
        "BadName: missing destructiveHint",
        "BadName: missing idempotentHint",
        'BadName: input field "level" has no description',
      ]),
    );
  });
});
