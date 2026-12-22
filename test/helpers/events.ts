// Client-side helpers for MCP Events tests (add-mcp-events design.md D13).
import type { Client } from "@modelcontextprotocol/client";
import { z } from "zod";

const EVENT_NOTIFICATIONS = [
  "notifications/events/active",
  "notifications/events/event",
  "notifications/events/heartbeat",
  "notifications/events/error",
  "notifications/events/terminated",
] as const;

export interface EventNotification {
  method: (typeof EVENT_NOTIFICATIONS)[number];
  params: Record<string, unknown>;
}

/** Records every `notifications/events/*` the client receives, in order, in the returned live array. */
export function collectEventNotifications(client: Client): EventNotification[] {
  const received: EventNotification[] = [];
  for (const method of EVENT_NOTIFICATIONS) {
    client.setNotificationHandler(
      method,
      { params: z.looseObject({}) },
      (params) => {
        received.push({ method, params });
      },
    );
  }
  return received;
}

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

/**
 * Opens an `events/stream` request. `done` settles with the final result, or
 * with the error once the stream is cancelled or fails; it never rejects.
 * `cancel()` aborts the request, which sends `notifications/cancelled`.
 */
export function openEventStream(
  client: Client,
  params: Record<string, unknown>,
): { done: Promise<unknown>; cancel(): void } {
  const controller = new AbortController();
  const done = client
    .request({ method: "events/stream", params }, z.looseObject({}), {
      signal: controller.signal,
      timeout: 2 ** 31 - 1,
    })
    .then(
      (result) => result,
      (error: unknown) => error,
    );
  return {
    done,
    cancel() {
      controller.abort();
    },
  };
}
