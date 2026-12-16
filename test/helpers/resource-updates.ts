// Collects the notifications/resources/updated an MCP client receives
// (add-mopidy-events design.md D14).
import type { Client } from "@modelcontextprotocol/client";

export interface CollectedUpdate {
  uri: string;
  /** Date.now() when the notification arrived (fake time under fake timers). */
  atMs: number;
  /** The notification's `_meta`, which carries the subscription ID on 2026-07-28. */
  meta: Record<string, unknown> | undefined;
}

/** Registers the handler and returns the live array of received updates. */
export function collectUpdates(client: Client): CollectedUpdate[] {
  const updates: CollectedUpdate[] = [];
  client.setNotificationHandler(
    "notifications/resources/updated",
    (notification) => {
      updates.push({
        uri: notification.params.uri,
        atMs: Date.now(),
        meta: notification.params._meta,
      });
    },
  );
  return updates;
}
