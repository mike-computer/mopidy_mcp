# Proposal

## Why

An agent can only learn that a song started or that playback stopped by calling `playback_get_status` repeatedly. The state resources from add-mopidy-events notify subscribed clients, but no mainstream host turns `notifications/resources/updated` into an agent turn. The MCP **Events extension** (`io.modelcontextprotocol/events`, SEP-3415 Final, extension in Beta) does exactly that: a client subscribes to a named event, and the host can start an agent turn when the event arrives. Claude Code supports it in public beta. mopidy-mcp already receives every Mopidy event over its WebSocket, so it can offer "track started" and "playback state changed" as subscribable events at almost no cost.

## What Changes

- **The Events extension on protocol revision 2026-07-28.** On stdio and Streamable HTTP connections that negotiate 2026-07-28, the server advertises `io.modelcontextprotocol/events` with an empty settings object. It answers `events/list`, `events/poll` and `events/stream`. 2025-era connections on either transport do not see the extension, and `events/*` requests on them fail with -32601, as the extension specification requires.
- **Two event types**, both in the `playback` toolset:
  - `playback.track_started`: a track started playing. Its payload is the track in the same compact form `playback_get_status` uses: `{ track: { tlid, uri, name?, artists?, album?, durationMs?, date?, trackNo? } }`. It takes no arguments.
  - `playback.state_changed`: the playback state changed between `playing`, `paused` and `stopped`. Its payload is `{ oldState, newState }`. The optional argument `newState` delivers only changes to that state, so an agent can wake only when playback stops. Mopidy's `playing` to `playing` report on a track change is not delivered. Every other change is delivered as Mopidy reports it, without debouncing: a track change while paused arrives as `paused` to `playing` immediately followed by `playing` to `paused`, next to a `track_started` (design.md E5).
- **Delivery by poll and push.** Webhook delivery is not offered, and `events/subscribe` fails with `Unsupported` (-32026). Each event has an `eventId`, a timestamp and a cursor. A client that passes a cursor from this server process gets the events it missed, from an in-memory buffer of at most 1000 events or 10 minutes per type. An older cursor, or one from a previous process, is answered with `truncated: true`. Push streams send heartbeats every 30 s by default; a client may ask for an interval between 5 and 30 s.
- **Event types follow `--toolsets`.** Without the `playback` toolset there are no event types, and the extension is not advertised. Subscribing never changes Mopidy, so events stay available in read-only mode.
- **No new configuration.** The extension is on whenever the `playback` toolset is enabled. The client must still opt in: Claude Code needs `CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1` and a permission prompt per subscription (design.md D5).
- **Dependency bump** to the MCP SDK release that ships the Events extension: `@modelcontextprotocol/server` 2.6.0 (`ext/events`), `@modelcontextprotocol/node` 2.1.3, and `@modelcontextprotocol/client` 2.6.0 for tests. The ROADMAP item said "hand-written" because SDK 2.5.0 had no Events support. The official implementation was merged on 2026-12-15 (typescript-sdk#3209) and is in the open release PR #3334, so this change uses it (design.md D1). **2.6.0 was not on npm when this proposal was written.** The lead approved waiting for it rather than hand-writing the extension (design.md D1).
- No tool, tool input, resource or resource notification changes. `test/__snapshots__/tools.json` and `test/__snapshots__/resources.json` stay byte-identical.

## Dependencies

All merged: `add-server-bootstrap`, `add-playback-tools` (compact track formatter, `playback` toolset) and `add-mopidy-events` (`MopidyClient.onEvent`, `MopidyClient.onConnectionChange`, `FakeMopidy.emitEvent`, the factory context on both transports). This change reuses them and defines none of them again.

## Library APIs relied on

- `@modelcontextprotocol/server` **2.6.0** (`npm view @modelcontextprotocol/server version` = 2.5.0 on 2026-12-16; 2.6.0 is in typescript-sdk release PR #3334). The APIs were read in the source at commit `abf757e` (the merge of #3209, current `main`), not in an installed `.d.ts`. Task 1.1 re-checks them in the installed package.
  - `@modelcontextprotocol/server/ext/events`: `EventsExtension` with options `emitBuffer`, `defaultNextPollMs` and `onerror`; `registerEvent(name, { emitOnly: true, description, inputSchema, payloadSchema, match })`; `EmitOnlyEventHandle.emit({ data })`; `EVENTS_EXTENSION_ID`
  - `McpServerOptions.extensions` and `ServerExtension` (already in the installed 2.5.0: `mcp-D9M_zza4.d.mts`)
- `@modelcontextprotocol/node` **2.1.3**: `toNodeHandler` passes an `events/stream` request body on as a stream.
- `@modelcontextprotocol/client` **2.6.0** (tests only): `Client.request(request, resultSchema, { signal, timeout })`; `Client.setNotificationHandler(method, { params }, handler)` (both already in 2.5.0); `versionNegotiation: { mode: { pin: "2026-07-28" } }`; `@modelcontextprotocol/client/ext/events` `EventsClientExtension.subscribe({ name, delivery })` for one end-to-end test.
- `mopidy` 1.3.0, through the existing `MopidyClient.onEvent` (`src/mopidy/client.ts`).
- zod 4.6.7: schemas implement `~standard.jsonSchema`, which `registerEvent` needs (`StandardSchemaWithJSON`), as `registerTool` already does.
- No new package. Only the three existing MCP SDK packages move to new minor or patch versions, all MIT and published by the same maintainers.

## Capabilities

### New Capabilities

- `mcp-events`: the MCP Events extension served by mopidy-mcp, covering which Mopidy event types are offered, their arguments and payloads, poll and push delivery, cursors and gaps, protocol-era and toolset gating, and behaviour across Mopidy reconnects and shutdown.

### Modified Capabilities

None. `state-resources`, `mopidy-connection`, `server-runtime` and every tool capability are unchanged. No configuration setting is added (design.md D5).

## Out of Scope

- **Owned by merged capabilities and unchanged here:** `state-resources` (MCP resources and `notifications/resources/updated`, add-mopidy-events), every tool in `playback`, `tracklist`, `library`, `mixer`, `playlists` and `server`, and the connection rules in `mopidy-connection`. `openspec/ROADMAP.md` lists no other open item in Wave 5.
- **Webhook delivery** (`events/subscribe`, `events/unsubscribe`). It needs an authenticated principal, a public `https` callback and endpoint verification. mopidy-mcp is a local or LAN server with an optional static token.
- **`notifications/events/list_changed`.** The event types are fixed at startup, and SDK 2.6.0 does not send it either.
- **More event types.** These include track ended, seeked, stream title changed, tracklist changed, options changed, volume and mute changed, and playlist changes. Event types can be added later without breaking subscribers (design.md D2).
- **Recovering events lost while mopidy-mcp is disconnected from Mopidy.** Mopidy does not replay them. Event descriptions tell the agent to re-read the state with `playback_get_status` (design.md D8).
- **Durable cursors across server restarts.** The buffer lives in memory.
- **A CLI flag or env var to enable or disable events** (design.md D5).
- **Events for 2025-era clients.** The extension is defined for 2026-07-28 and later only.
