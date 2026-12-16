// Tool definition and registration. Centralises the conventions every tool
// shares (design.md D5): toolset and read-only filtering, structured output,
// and mapping failures to isError results.
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import type { z } from "zod";
import type { Config, Toolset } from "../config.js";
import { log } from "../log.js";
import type { MopidyClient } from "../mopidy/client.js";
import { MopidyError, toErrorResult } from "../mopidy/errors.js";

/** Dependencies injected into every tool handler. */
export interface ToolDeps {
  client: MopidyClient;
  config: Config;
}

interface ToolHints {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
}

export interface ToolSpec<I extends z.ZodObject, O extends z.ZodObject> {
  /** `<controller>_<verb>` in snake_case. Never rename once published. */
  name: string;
  toolset: Toolset;
  title: string;
  /** Written for an LLM: what the tool does, when to use it, what it returns. */
  description: string;
  inputSchema: I;
  outputSchema: O;
  annotations: ToolHints;
  handler: (args: z.output<I>, deps: ToolDeps) => Promise<z.input<O>>;
}

/** A type-erased tool, ready to be registered. */
export interface Tool {
  readonly name: string;
  readonly toolset: Toolset;
  readonly annotations: ToolHints;
  register(server: McpServer, deps: ToolDeps): void;
}

export function defineTool<I extends z.ZodObject, O extends z.ZodObject>(
  spec: ToolSpec<I, O>,
): Tool {
  return {
    name: spec.name,
    toolset: spec.toolset,
    annotations: spec.annotations,
    register(server, deps) {
      // The SDK cannot infer callback types through unresolved generics, so the
      // schemas are registered as plain ZodObjects and the (already validated)
      // arguments are re-parsed to recover their precise type.
      const callback = async (
        args: Record<string, unknown>,
      ): Promise<CallToolResult> => {
        try {
          const input = spec.inputSchema.parse(args);
          const output = spec.outputSchema.parse(
            await spec.handler(input, deps),
          );
          return {
            content: [{ type: "text", text: JSON.stringify(output) }],
            structuredContent: output,
          };
        } catch (error) {
          if (error instanceof MopidyError) return toErrorResult(error);
          log.error(`Tool ${spec.name} failed with an unexpected error`, error);
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `Tool ${spec.name} failed with an unexpected error. The details were logged by the mopidy-mcp server; retry, and report the issue if it persists.`,
              },
            ],
          };
        }
      };
      const inputSchema: z.ZodObject = spec.inputSchema;
      const outputSchema: z.ZodObject = spec.outputSchema;
      server.registerTool(
        spec.name,
        {
          title: spec.title,
          description: spec.description,
          inputSchema,
          outputSchema,
          annotations: spec.annotations,
        },
        callback,
      );
    },
  };
}

/** Tools exposed for a configuration: enabled toolsets only; read-only mode fails closed. */
function selectTools(tools: readonly Tool[], config: Config): Tool[] {
  return tools.filter(
    (tool) =>
      config.toolsets.includes(tool.toolset) &&
      (!config.readOnly ||
        (tool.annotations as Partial<ToolHints>).readOnlyHint === true),
  );
}

export function registerTools(
  server: McpServer,
  tools: readonly Tool[],
  deps: ToolDeps,
): void {
  for (const tool of selectTools(tools, deps.config)) {
    tool.register(server, deps);
  }
}
