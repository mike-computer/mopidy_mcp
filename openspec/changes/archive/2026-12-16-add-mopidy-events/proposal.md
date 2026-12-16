# Proposal

## Why

Agents and MCP hosts can only learn Mopidy's state by calling read tools. Nothing tells them when another Mopidy client (a phone app, an MPD client, the track simply ending) changes playback, the tracklist, the volume or the stored playlists. MCP resources give hosts a readable "current state" that a user can attach as context, and `notifications/resources/updated` lets a subscribing client re-read only when Mopidy reports a change. Mopidy already pushes an event for every such change over the same WebSocket that mopidy-mcp holds open.

## What Changes

- **Four read-only MCP resources** (`application/json`), each the same object as an existing read tool returns:
  - `mopidy://playback`: the `playback_get_status` result
  - `mopidy://tracklist`: the `tracklist_list` result for its default first page (50 entries)
  - `mopidy://mixer`: the `mixer_get_state` result
  - `mopidy://playlists`: the `playlists_list` result for its default first page (50 playlists)
- Each resource belongs to the toolset of the tool it mirrors and is exposed only when that toolset is enabled. All four stay available in read-only mode.
- A failed read (Mopidy offline, timeout, Mopidy error) is a JSON-RPC error with the same actionable message the matching tool returns. An unexpected error returns a generic message and logs the stack to stderr.
- **Update notifications driven by Mopidy events.** Each of the 14 Mopidy 4 core events is mapped to the resources it changes (for example `track_playback_started` to playback and tracklist, `volume_changed` to mixer). Notifications are coalesced to at most one per resource every 250 ms. A `volume_changed` or `mute_changed` event that repeats the last value is dropped. Notifications only name the URI: mopidy-mcp sends no Mopidy request until a client reads the resource.
- **Resync after connection changes.** When the connection to Mopidy comes up (also after a reconnect), or when an open connection is lost, every resource is notified, because Mopidy events sent during a disconnect are lost.
- **Delivery depends on transport and protocol era.** This follows from the MCP SDK 2.5.0 serving entries:
  - stdio, 2025-era clients: `resources/subscribe` and `resources/unsubscribe`, with notifications only for subscribed URIs
  - stdio and Streamable HTTP, 2026-07-28 clients: `subscriptions/listen` with `resourceSubscriptions`
  - Streamable HTTP, 2025-era clients: the SDK serves these statelessly and has no server-to-client channel, so mopidy-mcp does not advertise `resources.subscribe` to them. They can still list and read every resource.
- `resources.listChanged` is advertised as `false`: the resource list is fixed for the life of the process.
- **How the roadmap item is met.** The Wave 5 goal "forward Mopidy events as MCP notifications" is met through `notifications/resources/updated` on the state resources. Raw Mopidy events and their payloads are not forwarded.
- **Documented transport exception (lead decision).** 2025-era clients over Streamable HTTP get no resource subscriptions; they can still list and read the resources. This is a deliberate exception to the rule that requirements hold for both transports, caused by the SDK's stateless legacy HTTP fallback (design.md D7).
- No tool is added, renamed or changed. Four tool modules export their existing read logic so the resources reuse it (design.md D2).

## Dependencies

All merged: `add-server-bootstrap`, `add-library-tools`, `add-tracklist-tools`, `add-playback-tools`, `add-mixer-and-playlist-tools`. This change reuses their read paths, formatters, pagination helpers, errors and the fake Mopidy. It defines none of them again.

## Library APIs relied on (installed versions)

- `@modelcontextprotocol/server` 2.5.0 (`npm view` latest: 2.5.0):
  - `McpServer.registerResource`, `McpServer.server.registerCapabilities`, `Server.setRequestHandler("resources/subscribe" | "resources/unsubscribe")` and `Server.sendResourceUpdated`
  - `ProtocolError`, `ProtocolErrorCode`
  - `createMcpHandler(...).notify.resourceUpdated(uri)`, which publishes to the handler's `subscriptions/listen` streams
  - `serveStdio`, whose `StdioListenRouter` routes `sendResourceUpdated` onto modern-era subscriptions
  - `McpRequestContext.era`
- `@modelcontextprotocol/client` 2.5.0 (tests only): `Client.subscribeResource`, `Client.listen`, `Client.readResource`, `versionNegotiation: { mode: { pin: "2026-07-28" } }`.
- `mopidy` 1.3.0: the aggregate `"event"` emission (`emit("event", "event:<camelName>", data)`) and `"state:online"` / `"state:offline"`.
- No new dependency.

## Capabilities

### New Capabilities

- `state-resources`: MCP resources that expose Mopidy's current playback, tracklist, mixer and stored-playlist state, and notify subscribed clients, per transport and protocol era, when Mopidy reports a change.

### Modified Capabilities

None. Tool behaviour, the connection rules in `mopidy-connection` and the `server-runtime` rules for tools are unchanged. How resources relate to toolsets, read-only mode and the two transports is specified in `state-resources`.

## Out of Scope

- Owned by merged capabilities, unchanged here: every tool in `playback`, `tracklist`, `mixer`, `playlists`, `library` and `server`. Pagination beyond the first page stays with `tracklist_list` and `playlists_list`. Playback history stays with `playback_get_history`.
- `openspec/ROADMAP.md` lists nothing else in Wave 5. Not in this change:
  - The MCP **Events extension** (`io.modelcontextprotocol/events`: `events/list`, `events/stream`, `events/poll`), which lets an agent subscribe to an event and react to it. Claude Code supports it in public beta, but `@modelcontextprotocol/server` 2.5.0 does not implement it (design.md D11). The lead decided, with user approval, that it is a **follow-up change** after this one (`openspec/ROADMAP.md` Wave 5, "MCP Events extension").
  - Forwarding events as `notifications/message` logging. That is deprecated in protocol revision 2026-07-28 (SEP-2577) and shown to humans, not to the model.
- Sessionful Streamable HTTP for 2025-era clients, which would replace the SDK's stateless legacy fallback (design.md D7).
- Resources for library browsing, playback history, single playlists (resource templates) or the server status.
- Event payloads in notifications. A notification carries only the resource URI, as MCP defines it.
- Configurable coalescing windows or new CLI flags.
