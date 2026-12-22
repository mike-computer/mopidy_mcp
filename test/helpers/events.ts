// Client-side helpers for MCP Events tests (add-mcp-events design.md D13).
import type { Client } from "@modelcontextprotocol/client";
import { z } from "zod";

const occurrence = z.looseObject({
  eventId: z.string(),
  name: z.string(),
  timestamp: z.string(),
  data: z.record(z.string(), z.unknown()),
});

const pollResult = z.looseObject({
  events: z.array(occurrence),
  cursor: z.string().nullable(),
  truncated: z.boolean(),
  hasMore: z.boolean(),
  nextPollMs: z.number(),
});

export type PollResult = z.output<typeof pollResult>;

/** One `events/poll` request. */
export async function pollEvents(
  client: Client,
  params: Record<string, unknown>,
): Promise<PollResult> {
  return client.request({ method: "events/poll", params }, pollResult);
}
