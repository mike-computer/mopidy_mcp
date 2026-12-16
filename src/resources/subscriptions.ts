// Delivery of resource updates to one stdio connection (add-mopidy-events
// design.md D7). serveStdio passes 2025-era notifications through unfiltered,
// so the subscription filter for that era lives here; on 2026-07-28 the SDK's
// listen router filters by each subscriptions/listen request.
import {
  ResourceNotFoundError,
  type McpServer,
} from "@modelcontextprotocol/server";
import { log } from "../log.js";
import type { ResourceUpdates } from "./updates.js";

export function attachStdioSubscriptions(
  server: McpServer,
  updates: ResourceUpdates,
  uris: readonly string[],
  era: "legacy" | "modern",
): void {
  const known = new Set(uris);
  const subscribed = new Set<string>();
  const checked = (uri: string): string => {
    if (!known.has(uri)) throw new ResourceNotFoundError(uri);
    return uri;
  };

  server.server.setRequestHandler("resources/subscribe", (request) => {
    subscribed.add(checked(request.params.uri));
    return {};
  });
  server.server.setRequestHandler("resources/unsubscribe", (request) => {
    subscribed.delete(checked(request.params.uri));
    return {};
  });

  const stop = updates.subscribe((uri) => {
    if (!server.isConnected()) return;
    if (era === "legacy" && !subscribed.has(uri)) return;
    server.server.sendResourceUpdated({ uri }).catch((error: unknown) => {
      log.error(`Could not send the update notification for ${uri}`, error);
    });
  });
  const previousOnClose = server.server.onclose;
  server.server.onclose = () => {
    stop();
    previousOnClose?.();
  };
}
