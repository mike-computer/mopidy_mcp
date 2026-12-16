# Design

## Context

See proposal.md for the motivation. This section records the evidence the decisions rest on. All of it was gathered on 2026-12-16 from the installed packages, the dev Mopidy (4.0.5, `ws://localhost:6680/mopidy/ws`), and the public docs of the MCP spec and the hosts.

### E1. MCP SDK 2.5.0: resources and notifications (installed `@modelcontextprotocol/server` 2.5.0 = `npm view` latest)

Read in `node_modules/@modelcontextprotocol/server/dist/*.d.mts` and the matching `.mjs` source:

- **Static resources.** `McpServer.registerResource(name, uri: string, config: ResourceMetadata, readCallback)` (`mcp-D9M_zza4.d.mts`). The first registration installs the `resources/list`, `resources/templates/list` and `resources/read` handlers. It also registers the capability `resources: { listChanged: <existing> ?? true }` (`mcp-CmoAeoeF.mjs`, `setResourceRequestHandlers`). An earlier `server.server.registerCapabilities({ resources: { listChanged: false } })` therefore survives.
- **Read lookup** uses `new URL(uri).toString()`. `new URL("mopidy://playback").toString()` is `"mopidy://playback"` (checked in Node 26).
- **Unknown resource**: `resources/read` throws `ResourceNotFoundError`, which arrives at a client as code **-32602** `Resource not found: <uri>` (checked with a throwaway prototype, see E6).
- **Read errors**: a read callback that throws `new ProtocolError(ProtocolErrorCode.InternalError, msg)` reaches the client as code -32603 with `msg`. A plain `Error` also becomes -32603, but **its message leaks to the client**. The read wrapper therefore must replace unexpected errors (D3).
- **Templates**: `ResourceTemplate(uriTemplate, { list, complete })`. Not used (D1).
- **No built-in `resources/subscribe` handler.** `McpServer` never registers `resources/subscribe` / `resources/unsubscribe`. The server registers them itself with `server.server.setRequestHandler("resources/subscribe", handler)`. `assertRequestHandlerCapability` puts no restriction on these methods.
- **Sending**: `Server.sendResourceUpdated({ uri })` and `sendResourceListChanged()`. Both throw a `CapabilityNotSupported` error when the `resources` capability is missing (`assertNotificationCapability`). `McpServer.isConnected()` is true while the instance has a transport.
- **Two protocol eras.** The SDK serves the 2025 era (`initialize`) and revision **2026-07-28** (`server/discover`, a per-request `_meta` envelope). In 2026-07-28, `resources/subscribe` no longer exists: the modern wire registry (`src-DVkcFPAa.mjs`) lists only `resources/list|templates/list|read` and `subscriptions/listen`. The spec page `specification/2026-07-28/basic/patterns/subscriptions.mdx` says `subscriptions/listen` "replaces the former `resources/subscribe` RPC and the HTTP GET endpoint". It also says: "The server MUST NOT send notification types the client has not explicitly requested."
- **`subscriptions/listen` is answered by the serving entries, not by the `McpServer` instance** (`listenRouter-Bd_k7n68.mjs`):
  - **HTTP** (`createMcpHandler`): every listen request gets an SSE stream. The stream is registered on the handler-wide `ServerEventBus`, and `handler.notify.resourceUpdated(uri)` publishes to every stream whose filter lists `uri`. The honored filter keeps `resourceSubscriptions` only when the instance from the factory declares `resources.subscribe` (`honoredSubset`). Default limit: `maxSubscriptions` 1024 per handler; above it the request is rejected with -32603 `Subscription limit reached`. SSE keep-alive defaults to 15 s.
  - **stdio** (`serveStdio`): one `StdioListenRouter` per connection. Outbound `notifications/resources/updated` from the pinned **modern** instance are rewritten into one stamped copy per subscription that lists the URI, or dropped. On a **legacy** connection, change notifications "pass straight through (the 2025 unsolicited delivery model is unchanged)". The legacy filtering by subscription is therefore ours (D7).
- **Legacy HTTP is stateless.** `createMcpHandler` defaults to `legacy: 'stateless'`. Each 2025-era POST gets a fresh instance from the factory over a `WebStandardStreamableHTTPServerTransport` with `sessionIdGenerator: undefined`. GET and DELETE are answered `405 Method not allowed.` (`createLegacyStatelessFallback` in `index.mjs`). The server has no channel to push a 2025-era notification over HTTP.
- **Factory context**: both entries call the factory with `McpRequestContext { era: 'legacy' | 'modern', authInfo?, requestInfo? }`:
  - HTTP calls it once per request, plus once per `subscriptions/listen` to read the capabilities. That instance is closed but never connected, so its `onclose` never fires (seen in the prototype).
  - stdio calls it once per connection, plus once for a discarded `server/discover` probe.
- **Logging notifications**: `sendLoggingMessage` is `@deprecated` as of 2026-07-28 (SEP-2577: "Migrate to stderr logging (STDIO servers) or OpenTelemetry").
- **Client side** (`@modelcontextprotocol/client` 2.5.0, used by tests):
  - `subscribeResource`, `unsubscribeResource` and `readResource`
  - `listen(filter)`, which returns an `McpSubscription` with `honoredFilter`, `close()` and `closed`
  - `setNotificationHandler("notifications/resources/updated", handler)`, which receives notifications on both eras
  - `versionNegotiation` defaults to `'legacy'`; `{ mode: { pin: "2026-07-28" } }` selects the modern era

### E2. Our transports today

- `src/transports/stdio.ts`: `serveStdio(createServer, { onerror })`, with one pinned `McpServer` per process.
- `src/transports/http.ts`: `createMcpHandler(createServer, { onerror })` wrapped with `toNodeHandler`, behind the Host, Origin and bearer guards. It is stateless for the 2025 era and per-request for 2026-07-28. The returned handler already has `notify` and `bus`; nothing uses them yet. So:
  - **HTTP, 2026-07-28**: notifications work through `subscriptions/listen` and `mcpHandler.notify`. Nothing else is needed.
  - **HTTP, 2025 era**: no push is possible without replacing the SDK's stateless fallback with a sessionful transport (rejected in D7).
  - **stdio, both eras**: notifications work through the pinned instance's `sendResourceUpdated`.
- `src/server.ts`: `createServer(deps)` is the factory, and it ignores the context today.

### E3. mopidy.js 1.3.0 events (`node_modules/mopidy/src/mopidy.js`, `mopidy.d.ts`)

- `_handleEvent(eventMessage)` copies the message, deletes `event`, and emits **both** `emit("event", "event:<camelCase name>", data)` and `emit("event:<camelCase name>", data)`. The wire name is converted with `snakeToCamel`, so `track_playback_started` becomes `event:trackPlaybackStarted`. The `.d.ts` types the aggregate listener as `(args?: unknown) => void`, but at runtime it receives two arguments. `src/mopidy/client.ts` must type the listener itself.
- Connection events: `"state:online"` is emitted after `core.describe` has built the API, so a resync read right after it succeeds. `"state:offline"` is emitted on **every** `websocket:close`, including every failed reconnect attempt (`_cleanup`, then `_reconnect`). `MopidyClient` already tracks `online` and logs only the online-to-offline transition (`onOffline`, `wasOnline`).
- `MopidyClient` does not expose events today: it subscribes only to `state:online`, `state:offline` and `reconnectionPending`. The dependency-cruiser rule `mopidy-only-in-client-layer` keeps any other module from listening on the mopidy.js instance.
- Mopidy does not replay events after a reconnect. Anything that happened while disconnected is lost. The only way to resync is to read again.

### E4. Real Mopidy 4.0.5 events (dev server, `file:///music` only)

`CoreListener` in the container (`/usr/lib/python3/dist-packages/mopidy/core/_listener.py`) defines exactly these 14 events:

`mute_changed(mute)`, `options_changed()`, `playback_state_changed(old_state, new_state)`, `playlist_changed(playlist)`, `playlist_deleted(uri)`, `playlists_loaded()`, `seeked(time_position)`, `stream_title_changed(title)`, `track_playback_ended(tl_track, time_position)`, `track_playback_paused(tl_track, time_position)`, `track_playback_resumed(tl_track, time_position)`, `track_playback_started(tl_track)`, `tracklist_changed()`, `volume_changed(volume)`.

A throwaway Node script (`/tmp/mopidy-events/capture.mjs`, outside the repo) used the raw WebSocket. It recorded events while driving Mopidy over JSON-RPC, then restored the previous tracklist, options, volume and mute. Observed:

| Action | Events (ms after the command) |
|---|---|
| `tracklist.clear`, `tracklist.add` (3 URIs) | `tracklist_changed` (no payload), once per call |
| `playback.play` from stopped | `volume_changed {volume:100}` (unchanged value), `playback_state_changed {old_state:"stopped",new_state:"playing"}`, `track_playback_started {tl_track}`, all within 3 ms |
| `pause` / `resume` | `playback_state_changed` + `track_playback_paused {tl_track,time_position:1508}` / `track_playback_resumed {…,time_position:1510}` |
| `seek` 10000, `seek` 12000 | `seeked {time_position:10000}`, `seeked {time_position:12000}` |
| `next` / `previous` | `volume_changed` (unchanged), `track_playback_ended {tl_track,time_position}`, `playback_state_changed {playing→playing}`, `track_playback_started`, all within 3 ms |
| track reaches its end (seek to 29500) | `seeked`, `volume_changed` (unchanged), then about 700 ms later `track_playback_ended {time_position:30185}`, `playback_state_changed {playing→playing}`, `track_playback_started` |
| `set_volume 40`, then 40 again | `volume_changed {volume:40}` **twice** (same value) |
| `set_mute true` / `false` | `mute_changed {mute:true}` / `{mute:false}` |
| `set_repeat true`, then true again | `options_changed` once (no event when unchanged) |
| `set_random true` / `false` | `options_changed` each |
| `tracklist.move` | `tracklist_changed`; the version goes from 3234 to 3235 |
| `stop` | `playback_state_changed {playing→stopped}` |
| `playlists.create` / `save` | `playlist_changed {playlist}` with the full playlist including tracks |
| `playlists.delete` | `playlist_deleted {uri:"m3u:events-probe.m3u8"}` |
| `playlists.refresh` | `playlists_loaded` |
| `tracklist.remove` | `tracklist_changed` |

Findings that shape the design:

- **No position ticks.** Nothing is emitted while a track plays, so the playback resource is never notified for position progress (spec "Playback position advancing sends no notification").
- **Bursts.** One user action yields 3-4 events within about 3 ms, so coalescing is needed (D6).
- **Spurious `volume_changed`.** The software mixer re-announces an unchanged volume on every track start, seek-to-end, next and previous, and on every `set_volume`, even when the value does not change. These are deduplicated by value (D5).
- **Event payload models use `"model"`, not `"__model__"`.** Example: `{"model":"TlTrack","tlid":1559,"track":{"model":"Track",…}}`. RPC results use `__model__`. Payloads are never parsed into models; events are only triggers (D6).
- `stream_title_changed` was not observed: `file:///music` has no stream titles, and this change used only `file:///music`. Its name and parameter come from `CoreListener` above and from the mopidy.js `.d.ts` (`"event:streamTitleChanged": ({ title })`).

The RPC reads behind the resources are unchanged from the merged changes. Re-checked on the dev server: `core.playback.get_state` → `"stopped"`, `get_current_tl_track` → `null`, `get_time_position` → `0`, `get_stream_title` → `null`, `core.mixer.get_volume` → `100`, `get_mute` → `false`, `core.playlists.as_list` → `[]`, `core.tracklist.get_length` → `0`, `get_version` → `3237`, `get_eot_tlid` → `null`, `slice {start:0,end:50}` → `[]`. No Mopidy method is newly called by this change, so no `youtube:` call was needed.

### E5. Host support (fetched 2026-12-16; no web-search tool, direct fetches only)

| Host | Reads resources | Gets `resources/updated` | Source |
|---|---|---|---|
| Claude Code | Yes. `@server:uri` mentions attach a resource. Built-in tools list and read resources. | **Not documented.** On the v2 runtime (SDK 2.0, revision 2026-07-28) it holds a listen stream for `list_changed` only. | `https://code.claude.com/docs/en/mcp.md`, "Reference MCP resources", "MCP client runtimes", "Notification streams on the v2 runtime" |
| Claude Code, MCP Events | n/a | Supports the **Events extension** (`io.modelcontextprotocol/events`). It is in public beta and needs v2.1.345 or later, `CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1`, a Pro/Max/Ultra plan and a server on 2026-07-28. | same page, "Subscribe to events from an MCP server" |
| VS Code (editor client) | Yes, through "MCP: Browse Resources" and "Add Context > MCP Resources" | **Yes**: "The editor client supports resource updates so users can see changes to a resource's contents in the editor." The same guide says that in Copilot sessions native servers' resources are not browsed, and to return content in tool results when the agent needs it. | `https://code.visualstudio.com/api/extension-guides/ai/mcp` |
| Claude Desktop, Cursor | Not verified | Not verified. The Cursor docs URL redirected to an unrelated site, and no Claude Desktop doc was fetched. | none |
| MCP extension matrix | n/a | Events: Claude Code and VS Code are not listed. Postman, MCPJam, OpenCode (push), Docker Agent (push) and others are. | `modelcontextprotocol/modelcontextprotocol` `docs/extensions/client-matrix.mdx` (main) |

Conclusion:

- Tools stay the primary path for agents.
- Resources are useful without subscriptions. A user can attach `mopidy://playback` in Claude Code or VS Code as context for one turn.
- Update notifications today benefit the VS Code editor, developer tools and custom SDK clients. Their benefit is largest for any client on revision 2026-07-28.
- No widely deployed host feeds `resources/updated` to a model as a trigger. The Events extension does that (D11).

### E6. Prototype (throwaway, `/tmp/mopidy-events/proto/`, outside the repo)

It was run against the installed SDK 2.5.0 packages and checked these results:

- stdio, 2025 era: `subscribeResource("mopidy://mixer")`, then `sendResourceUpdated` for `mopidy://mixer` and `mopidy://playback`. With our own subscription filter, only the mixer notification arrived.
- stdio, 2026-07-28 (`serveStdio` with an `InMemoryTransport`, client pinned): `listen({ resourceSubscriptions: ["mopidy://mixer"] })` was honored. Sending both URIs delivered only `mopidy://mixer`, stamped with `_meta["io.modelcontextprotocol/subscriptionId"]`.
- HTTP, 2026-07-28 (`createMcpHandler` + `toNodeHandler`): `listen` was honored, and `handler.notify.resourceUpdated("mopidy://mixer")` was delivered while the playback notification was filtered out.
- HTTP, 2025 era, with a factory declaring `resources: { listChanged: false }` only: the client saw `{"resources":{"listChanged":false}}`, `resources/subscribe` failed with **-32601 Method not found**, and `resources/read` worked. When `subscribe: true` was declared and a handler registered, subscribing succeeded but nothing could ever be delivered. That is the dishonest case avoided in D7.
- stdio instances deregistered from a shared registry through `server.server.onclose` when their connection closed (0 left). One HTTP instance stayed registered (the never-connected listen-capability instance). So HTTP instances must never register for updates (D7).

## Goals / Non-Goals

**Goals:**

- Four always-readable state resources whose content equals the matching read tool's result. The same code produces both.
- Event-driven `resources/updated` that is correct per transport and era, coalesced, never sent unsolicited, and never triggers a Mopidy request by itself.
- Correct state after reconnects without trusting lost events.

**Non-Goals:**

- Consistent snapshots across resources (each read is its own set of Mopidy requests, as with tools).
- Telling a client what changed. MCP notifications carry only the URI.
- Making hosts react to events (D11).

## Decisions

### D1. Resource surface: four static resources that mirror read tools

| URI | Name / title | Toolset | Content | Notified by (D5) |
|---|---|---|---|---|
| `mopidy://playback` | `playback` / "Playback status" | `playback` | `playback_get_status` result | `playback_state_changed`, `track_playback_started`, `track_playback_paused`, `track_playback_resumed`, `track_playback_ended`, `seeked`, `stream_title_changed`, `tracklist_changed` |
| `mopidy://tracklist` | `tracklist` / "Tracklist (first page)" | `tracklist` | `tracklist_list` result without input (`limit` 50, `offset` 0) | `tracklist_changed`, `options_changed`, `track_playback_started`, `track_playback_ended` |
| `mopidy://mixer` | `mixer` / "Volume and mute" | `mixer` | `mixer_get_state` result | `volume_changed`, `mute_changed` (deduplicated) |
| `mopidy://playlists` | `playlists` / "Stored playlists (first page)" | `playlists` | `playlists_list` result without input (`limit` 50, `offset` 0) | `playlist_changed`, `playlist_deleted`, `playlists_loaded` |

- Each description is written for an LLM. It says what the resource holds, which tool returns the same thing, and which tool pages further: `tracklist_list` / `playlists_list` with `offset: 50`. The playback description says that `positionMs` is the position at read time and keeps advancing without a notification.
- `mimeType: "application/json"`. The text is `JSON.stringify` of the output schema's parse result, the same as a tool's text content.
- Scheme `mopidy://`. In Claude Code a mention reads `@mopidy:mopidy://playback`. Mopidy backends use their own schemes (`file:`, `m3u:`, `youtube:` …), and the tracklist and playlist tools would reject `mopidy://…` as an unknown URI.
- Tracklist pairing: `tracklist_changed` notifies playback too, because removing the current track changes `track`. `track_playback_started/ended` notify the tracklist, because `current` and `nextTlid` change with the playing track. `playback_state_changed` does not notify the tracklist: on stop the current entry stays (E4), and every change of the current entry comes with `track_playback_started` or `track_playback_ended`.

Alternatives considered:

- **One combined `mopidy://state` resource.** One attachment would give the whole picture. But every event would make every subscriber re-read about 12 Mopidy requests, and a toolset restriction could not apply. Rejected.
- **Resource templates for pages** (`mopidy://tracklist{?offset}`) or single playlists (`mopidy://playlists/{uri}`). Subscriptions are per exact URI, so a template would need per-page invalidation. The tools already page. Rejected for now; templates can be added later without breaking anything.
- **A tracklist window around the current entry** instead of the first page. More useful for "what plays next", but it is a new shape that no tool returns, and it breaks the "resource = tool result" rule that makes the content self-explanatory. Rejected.
- **A `mopidy://server` resource** (connection status). `server_get_status` already exists, and every resource is notified on connection changes (D9). Rejected as not needed.

### D2. Shared readers: the resources call the tools' read logic

The four tool modules export what is now module-private, unchanged in behaviour. No tool name, input or output changes, and `test/__snapshots__/tools.json` must stay byte-identical.

| Module | New export | Now |
|---|---|---|
| `src/tools/playback.ts` | `readPlaybackStatus(client)`, `playbackStatusOutput` | private `readStatus`, `playbackStatusOutput` |
| `src/tools/mixer.ts` | `readMixerState(client)`, `mixerStateOutput` | private `readState`, `stateOutput` |
| `src/tools/tracklist.ts` | `readTracklistPage(client, { limit, offset })`, `tracklistPageOutput`, `TRACKLIST_PAGE = { defaultLimit: 50, maxLimit: 200 }` | the `tracklist_list` handler body and its inline output schema |
| `src/tools/playlists.ts` | `readPlaylistsPage(client, { limit, offset })`, `playlistsPageOutput`, `PLAYLISTS_PAGE` (the existing `PAGE`) | the `playlists_list` handler body and its inline output schema |

The tools then call these exports, so tool and resource cannot drift. The resources read with `{ limit: X_PAGE.defaultLimit, offset: 0 }`.

Alternative: expose `handler` on the type-erased `Tool` and call it from the resource. That couples resources to tool registration internals and loses the output type. Rejected.

### D3. `src/resources/registry.ts`: `defineResource`, `selectResources`, `registerResources`

This module mirrors `src/tools/registry.ts`, so every resource shares one error mapping, one toolset rule and one content shape:

```ts
export interface ResourceDeps { client: MopidyClient; config: Config }
export type MopidyEventName = "mute_changed" | "options_changed" | … ; // the 14 names of E4
export interface StateResource {
  readonly name: string; readonly uri: string; readonly toolset: Toolset;
  readonly updatedBy: readonly MopidyEventName[];
  register(server: McpServer, deps: ResourceDeps): void;
}
export function defineResource<O extends z.ZodObject>(spec: {
  name: string; uri: string; toolset: Toolset; title: string; description: string;
  outputSchema: O; updatedBy: readonly MopidyEventName[];
  read: (deps: ResourceDeps) => Promise<z.input<O>>;
}): StateResource;
export function selectResources(all: readonly StateResource[], config: Config): StateResource[]; // toolset filter only
export function registerResources(server: McpServer, resources: readonly StateResource[], deps: ResourceDeps): void;
```

The read callback is `async (uri) => ({ contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(outputSchema.parse(await read(deps))) }] })`, with this error mapping:

- `MopidyError` (offline, timeout, connection lost, server error): `throw new ProtocolError(ProtocolErrorCode.InternalError, error.message)`. This is the same text `toErrorResult` puts into a tool's `isError` result.
- Anything else, including a `ZodError` from an unexpected Mopidy value: `log.error(\`Resource ${uri} failed with an unexpected error\`, error)`, then `throw new ProtocolError(ProtocolErrorCode.InternalError, \`Reading ${uri} failed with an unexpected error. The details were logged by the mopidy-mcp server; retry, and report the issue if it persists.\`)`. E1 shows a plain `Error` would leak its message.

Read-only mode needs no filter: a resource has no write path. The definitions of the four resources live in `src/resources/state.ts` (`stateResources`). `src/server.ts` exports `ALL_RESOURCES = stateResources` next to `ALL_TOOLS`.

Why not call `server.registerResource` directly in `server.ts`? The toolset filter, the error mapping, output validation and the `updatedBy` list for D6 would then be spread over four call sites, and tests could not iterate the resources the way `test/invariants.test.ts` iterates tools.

### D4. `MopidyClient` exposes events and connection transitions

New methods in `src/mopidy/client.ts`. This is the only layer allowed to touch mopidy.js.

```ts
export interface MopidyEvent { name: string; data: Readonly<Record<string, unknown>> }
onEvent(listener: (event: MopidyEvent) => void): () => void;          // returns unsubscribe
onConnectionChange(listener: (online: boolean) => void): () => void;  // returns unsubscribe
```

- One `mopidy.on("event", (eventName: string, data: unknown) => …)` registered in the constructor. It strips `event:`, converts the camelCase name back to Mopidy's snake_case wire name (`trackPlaybackStarted` → `track_playback_started`, lossless for all 14 names), and passes `data` through, or `{}` when it is not an object.
- `onConnectionChange(true)` fires from the existing `onOnline` (every time). `onConnectionChange(false)` fires from `onOffline` **only when `wasOnline`**, so failed reconnect attempts do not repeat it (E3).
- Each listener runs in its own `try/catch`, and a throw is logged with `log.error`. mopidy.js emits events from the WebSocket `onmessage` path, so an escaping exception could break message handling for every pending call.
- `close()` removes the `"event"` listener and clears both listener sets.
- Events are not filtered here. The client stays MCP-agnostic (rule `client-layer-is-mcp-agnostic`).

`test/helpers/fake-mopidy.ts` gains `emitEvent(name: string, data: Record<string, unknown> = {})`. Like mopidy.js `_handleEvent`, it emits `("event", "event:<camel>", data)` and `("event:<camel>", data)`.

### D5. Event → resource mapping and value deduplication

The mapping lives on the resource definitions (`updatedBy`, D1 table). Every Mopidy 4 event:

| Mopidy event | Handling |
|---|---|
| `playback_state_changed` | notifies playback |
| `track_playback_started` | notifies playback, tracklist |
| `track_playback_paused` | notifies playback |
| `track_playback_resumed` | notifies playback |
| `track_playback_ended` | notifies playback, tracklist |
| `seeked` | notifies playback |
| `stream_title_changed` | notifies playback |
| `tracklist_changed` | notifies tracklist, playback |
| `options_changed` | notifies tracklist |
| `volume_changed` | notifies mixer, unless `data.volume` equals the last `volume_changed` value |
| `mute_changed` | notifies mixer, unless `data.mute` equals the last `mute_changed` value |
| `playlist_changed` | notifies playlists |
| `playlist_deleted` | notifies playlists |
| `playlists_loaded` | notifies playlists |
| any other name | ignored, without a log line (a future Mopidy event must not spam stderr) |

The value memory for deduplication is cleared on every `onConnectionChange(true)`. While disconnected the value may have changed, and the reconnect notifies everything anyway (D9). The first `volume_changed` after a connect is always notified, at most one extra notification per connection.

Alternative: diff the resource content by reading it on every event. That turns every event into Mopidy requests even when no client listens, against the spec "Notifications do not query Mopidy". Rejected.

### D6. `src/resources/updates.ts`: `ResourceUpdates`, 250 ms coalescing

```ts
export const UPDATE_WINDOW_MS = 250;
export class ResourceUpdates {
  constructor(client: MopidyClient, resources: readonly StateResource[]);
  subscribe(listener: (uri: string) => void): () => void; // returns unsubscribe
  close(): void;
}
```

- The constructor builds `event name → URIs` from the resources passed in, which are only the enabled ones. It then subscribes to `client.onEvent` and `client.onConnectionChange`.
- `schedule(uri)`: if a timer for `uri` is pending, do nothing. Otherwise `setTimeout(flush, 250)` (the global one, so vitest fake timers drive it), and at flush time call every listener with `uri`, each in a `try/catch` with `log.error`. This gives at most one notification per URI per 250 ms and a delay of at most 250 ms.
- `close()` clears all pending timers, unsubscribes from the client and drops the listeners.
- It never calls `client.call`.

Why 250 ms: E4 bursts span about 3 ms, and the end-of-track pair spans about 700 ms (`seeked` then the track change), which correctly gives two notifications. It caps a subscriber at 4 re-reads per second per resource. No CLI option is added (proposal, Out of Scope).

Alternatives:

- **Trailing debounce** (reset the timer on each event): a stream of seeks every 100 ms would never notify. Rejected.
- **No coalescing**: 3-4 notifications per track change, each triggering a re-read of 4-7 Mopidy requests per client. Rejected.
- **Separate window per subscriber**: unnecessary, because all subscribers share the same Mopidy. Rejected.

Why a class and not plain functions: it owns timers, the dedup memory and two client subscriptions that must all be released together on shutdown. The SDK's `InMemoryServerEventBus` delivers synchronously and has no coalescing or Mopidy knowledge, so it cannot replace this class. HTTP still uses it downstream (D7).

### D7. Delivery per transport and era

| Transport / era | Declared `resources` capability | How a client subscribes | How mopidy-mcp delivers |
|---|---|---|---|
| stdio, 2025 (`initialize`) | `{ listChanged: false, subscribe: true }` | `resources/subscribe` / `resources/unsubscribe` | `attachStdioSubscriptions` keeps a per-instance `Set<uri>` and calls `server.server.sendResourceUpdated({ uri })` only for subscribed URIs (the entry passes legacy notifications through unfiltered, E1) |
| stdio, 2026-07-28 | `{ listChanged: false, subscribe: true }` | `subscriptions/listen` with `resourceSubscriptions` | `sendResourceUpdated` for every URI; the SDK's `StdioListenRouter` stamps and filters per subscription |
| HTTP, 2026-07-28 | `{ listChanged: false, subscribe: true }` | `subscriptions/listen` (SSE stream) | `startHttp` subscribes `ResourceUpdates` to `mcpHandler.notify.resourceUpdated(uri)`; the SDK listen router filters per stream |
| HTTP, 2025 | `{ listChanged: false }` (no `subscribe`) | not possible: `resources/subscribe` → -32601 | none; the client can poll `resources/read` |

`src/resources/subscriptions.ts` exports `attachStdioSubscriptions(server: McpServer, updates: ResourceUpdates, uris: readonly string[], era: "legacy" | "modern"): void`:

- Registers `resources/subscribe` and `resources/unsubscribe` on `server.server`. Both answer `{}`. A URI not in `uris` throws `new ResourceNotFoundError(uri)` (-32602).
- Calls `updates.subscribe(uri => …)`. The callback skips when `!server.isConnected()`, sends when `era === "modern"` or the URI is subscribed, and logs a `sendResourceUpdated` rejection with `log.error`.
- Chains `server.server.onclose` to unsubscribe from `updates`. The prototype (E6) showed stdio instances deregister this way, including the discarded probe instance.

`src/server.ts`: `createServer(deps: ServerDeps, context?: { era: "legacy" | "modern" })` with `ServerDeps = { client, config, resourceUpdates?: ResourceUpdates }`:

1. `registerTools`, unchanged.
2. `resources = selectResources(ALL_RESOURCES, config)`. If it is empty, stop: no `resources` capability.
3. `canPush = deps.resourceUpdates !== undefined && (config.transport === "stdio" || context?.era === "modern")`.
4. `server.server.registerCapabilities({ resources: { listChanged: false, ...(canPush && { subscribe: true }) } })`, then `registerResources(...)`.
5. If `canPush && config.transport === "stdio"`, call `attachStdioSubscriptions(server, deps.resourceUpdates, uris, context?.era ?? "legacy")`.

An in-memory test that connects with `server.connect` passes no context, so it is served as the 2025 era, which matches what it is.

- `src/transports/stdio.ts`: the factory type becomes `(context: McpRequestContext) => McpServer`. The behaviour is unchanged.
- `src/transports/http.ts`: `startHttp(createServer: (context: McpRequestContext) => McpServer, config, updates?: { subscribe(listener: (uri: string) => void): () => void })`. The factory takes the context, as on stdio. If it dropped the context, HTTP instances would never see `era: "modern"`, would not declare `resources.subscribe`, and the SDK's `honoredSubset` would drop every `resourceSubscriptions` entry. After `createMcpHandler`: `const stop = updates?.subscribe((uri) => { mcpHandler.notify.resourceUpdated(uri); })`, and `close()` calls `stop?.()` first. The type is structural, so transports do not import `src/resources`.
- `src/index.ts`: `resources = selectResources(ALL_RESOURCES, config)`. When it is non-empty, `resourceUpdates = new ResourceUpdates(client, resources)`. The factory is `(context) => createServer({ client, config, resourceUpdates }, context)`, and `startHttp(factory, config, resourceUpdates)`. On shutdown, `resourceUpdates?.close()` runs before the transport closes.

HTTP instances never register in `ResourceUpdates`. HTTP builds an instance per request, and the listen-capability instance is never connected and never fires `onclose` (E1, E6), so per-instance registration would leak.

Alternative: **sessionful Streamable HTTP for 2025-era clients**, using `createMcpHandler(factory, { legacy: 'reject' })` behind `isLegacyRequest` with our own session map of `WebStandardStreamableHTTPServerTransport({ sessionIdGenerator })` and a GET SSE stream. That would give 2025-era HTTP clients notifications. Rejected for this change:

- It replaces the SDK's stateless fallback with session lifecycle, memory and expiry handling of our own.
- 2026-07-28 clients already get notifications over HTTP.
- No verified host (E5) subscribes over 2025-era HTTP.

It can be added later without changing any spec requirement except "No subscriptions for 2025-era HTTP clients".

**Lead decision (2026-12-16): 2025-era clients over Streamable HTTP get no resource subscriptions.**

- Resources are still listed and readable there.
- This is a deliberate, documented exception to the `openspec/config.yaml` rule that requirements hold for both transports. The cause is the SDK's stateless legacy fallback, which answers GET with 405 and has no server-to-client channel (E1). The spec requirement "No subscriptions for 2025-era HTTP clients" records it.
- Sessionful legacy HTTP is a possible later change, not part of this one.

### D8. `listChanged: false`

The resource set depends only on `--toolsets` (fixed at startup). Mopidy going offline does not remove resources: a read fails instead (D10). Declaring `true` would make 2026-07-28 clients open listen streams for a notification that never comes.

### D9. Connection changes notify every resource

On `onConnectionChange(online)`, `ResourceUpdates` schedules every enabled URI. `online` also clears the dedup memory (D5).

- Up (startup and every reconnect): events during the outage are lost (E3), so subscribers must re-read. `state:online` fires only after `core.describe`, so the re-read succeeds.
- Down (only after an online period): subscribers see that their state is stale. Their re-read waits up to 5 s for the connection (D10). It then succeeds if Mopidy came back, or fails with the offline message.
- A drop and reconnect within 250 ms coalesce into one notification per resource.

### D10. Reads use the tools' connection rules

Resource reads go through `client.call`, so they get the same 5 s bounded wait, call timeout, connection-lost and Mopidy-error handling as the tools (`mopidy-connection`). Their messages are the same as well.

Alternative: fail immediately when offline, as `server_get_status` does. That would make a read during the first milliseconds after startup fail while the same tool call succeeds, and it would add a second connection rule. Rejected.

### D11. What this change deliberately does not use

- **`notifications/message` (logging)**: deprecated in 2026-07-28 (SEP-2577, E1). Hosts show it to people, not to the model. It would also put every Mopidy event, including payloads with full playlists, on the wire unrequested. Rejected.
- **MCP Events extension** (`io.modelcontextprotocol/events`, SEP-3415 Final, extension in Beta): `events/list` with input and payload schemas, delivered through `events/poll`, `events/stream` or `events/subscribe` (webhook), with cursors. This is the mechanism that lets an agent wake on "track ended", and Claude Code supports it in public beta (E5). It is not in this change:
  - `@modelcontextprotocol/server` 2.5.0 does not implement it: `dist/ext/` has only `skills`, and no `events/*` method exists in the source. `npm view @modelcontextprotocol/ext-events` returns 404.
  - Hand-writing the methods, cursors and delivery modes is a separate capability with its own spec.
  - **Lead decision (2026-12-16, user approved):** it is a follow-up change after this one, on `openspec/ROADMAP.md` Wave 5 as "MCP Events extension".

### D12. Layering

The new directory `src/resources/` imports `src/mopidy/client.ts` (types and `MopidyClient`), `src/mopidy/errors.ts`, `src/tools/*` (the D2 readers), `src/config.ts`, `src/log.ts` and `@modelcontextprotocol/server`. `src/tools/**` must not import `src/resources/**`, to avoid cycles; `no-circular` enforces this.

`.dependency-cruiser.cjs` rule `tools-are-transport-agnostic` widens its `from.path` to `^src/(tools|resources)/`. Resources are thereby as transport-agnostic as tools, and only `src/transports/**` keeps `@modelcontextprotocol/node`.

### D13. No new dependency

Everything needed is in `@modelcontextprotocol/server` 2.5.0 (E1), `mopidy` 1.3.0 (E3), zod and Node timers.

### D14. Shared helpers (names are fixed for the implementer)

| Helper | File | Used by |
|---|---|---|
| `readPlaybackStatus`, `playbackStatusOutput` | `src/tools/playback.ts` | playback tools, `mopidy://playback` |
| `readTracklistPage`, `tracklistPageOutput`, `TRACKLIST_PAGE` | `src/tools/tracklist.ts` | `tracklist_list`, `mopidy://tracklist` |
| `readMixerState`, `mixerStateOutput` | `src/tools/mixer.ts` | mixer tools, `mopidy://mixer` |
| `readPlaylistsPage`, `playlistsPageOutput`, `PLAYLISTS_PAGE` | `src/tools/playlists.ts` | `playlists_list`, `mopidy://playlists` |
| `MopidyEvent`, `MopidyClient.onEvent`, `MopidyClient.onConnectionChange` | `src/mopidy/client.ts` | `ResourceUpdates` |
| `defineResource`, `selectResources`, `registerResources`, `StateResource`, `MopidyEventName` | `src/resources/registry.ts` | `state.ts`, `server.ts`, `index.ts` |
| `stateResources` | `src/resources/state.ts` | `ALL_RESOURCES` in `src/server.ts` |
| `ResourceUpdates`, `UPDATE_WINDOW_MS` | `src/resources/updates.ts` | `index.ts`, `subscriptions.ts`, `http.ts` (structurally) |
| `attachStdioSubscriptions` | `src/resources/subscriptions.ts` | `server.ts` |
| `FakeMopidy.emitEvent` | `test/helpers/fake-mopidy.ts` | all event tests |
| `collectUpdates(client)` | `test/helpers/resource-updates.ts` | MCP-level notification tests: registers a `notifications/resources/updated` handler and returns the live array of `{ uri, atMs }` |

**Implementation notes (2026-12-16).** Small differences from the D14 table, none user-visible:

- `MopidyEventName` stays module-private in `src/resources/registry.ts`. No other module names the type, and `knip` rejects unused exports.
- The four output schemas (`playbackStatusOutput`, `mixerStateOutput`, `tracklistPageOutput`, `playlistsPageOutput`) became exports in tasks 3.1 and 3.2, where the resources first use them, not in tasks 2.1 and 2.2. The reason is the same `knip` rule.
- `collectUpdates` also records each notification's `_meta`, so the 2026-07-28 tests can assert the subscription ID.

## Failure modes

| Failure | Expected outcome |
|---|---|
| Mopidy offline when a resource is read | After the 5 s bounded wait, -32603 with the offline message (names the Mopidy URL, suggests checking Mopidy). Nothing is sent to Mopidy later. |
| Mopidy offline at startup | The server starts and lists resources (no Mopidy request). When the connection comes up, every resource is notified once. |
| Connection drops while a read is in flight | -32603 with the connection-lost message (outcome unknown). The drop also notifies every resource, and the reconnect notifies them again (coalesced if within 250 ms). |
| Reconnect after an outage; events missed meanwhile | Every enabled resource is notified on reconnect. Dedup memory is cleared. Subscribers re-read fresh state. |
| Repeated failed reconnect attempts | No notification: only the online-to-offline transition notifies. |
| Read times out | -32603 with the timeout message. The late response is ignored (`mopidy-connection`). |
| Mopidy JSON-RPC error during a read | -32603 with `type: message` from the error data, no traceback. |
| Unexpected value or bug during a read | -32603 with a generic message. Stack on stderr. Later reads work. |
| Unknown resource URI (read or legacy subscribe) | -32602 `Resource not found`. Nothing sent to Mopidy. A 2026-07-28 listen filter naming an unknown URI is acknowledged by the SDK, and nothing is ever published for it. |
| Resource of a disabled toolset | Not listed. Read → -32602. Its events are not mapped. |
| Backend does not support the operation | Not applicable to these reads. A missing mixer reads as `{ volume: null, mute: null }`, and stream title or current track are simply absent. |
| Empty or partial results | Empty tracklist → `items: []`, `total: 0`, `current: null`, `nextTlid: null`. No playlists → `items: []`. Stopped with no track → `{ state: "stopped", positionMs: 0 }`. None of these is an error. |
| Concurrent reads | Each read sends its own requests, concurrently, like concurrent tool calls. No snapshot consistency across resources. |
| Event burst (track change, rapid seeks by another client) | At most one notification per resource per 250 ms, sent at most 250 ms after the first event. |
| Spurious `volume_changed` with an unchanged value | Dropped (D5). Only the first one after a connect gets through. |
| Event listener throws (bug) | Caught and logged in `MopidyClient` or `ResourceUpdates`. The WebSocket message handling and other listeners continue. |
| Unknown or future Mopidy event | Ignored, no log line. |
| Slow subscriber | HTTP: notifications are enqueued on its SSE stream (about 150 bytes each, at most 4 per second per resource) until the client reads or disconnects. The SDK applies no backpressure. stdio: written to stdout like every other message. |
| Many subscribers | HTTP: up to the SDK default of 1024 listen streams per handler, then -32603 `Subscription limit reached`. stdio: up to 1024 per connection. Each notification is published once and fanned out by the SDK. Each subscriber's re-read costs its own Mopidy requests. |
| 2025-era HTTP client wants updates | `resources.subscribe` is not declared, and `resources/subscribe` gives -32601. It can poll `resources/read`. |
| stdio client disconnects | The instance's `onclose` unsubscribes it from `ResourceUpdates`. Nothing is sent to a closed instance (`isConnected()` check). |
| `sendResourceUpdated` rejects (transport closing) | Logged with `log.error`. Other subscribers are unaffected. |
| Shutdown with notifications pending | `ResourceUpdates.close()` clears the timers. Nothing is sent afterwards. The SDK entries close listen streams as they close the transport. |

## Risks / Trade-offs

- [No mainstream host feeds `resources/updated` to the model today (E5)] → The resources are still readable as context, the notifications follow the spec for clients that do subscribe, and the Events extension follows as its own change (D11, ROADMAP Wave 5).
- [`positionMs` in `mopidy://playback` is stale as soon as it is read] → The description says so. Agents that need the live position call `playback_get_status`.
- [Re-read cost grows with subscribers] → It is bounded by the 250 ms window, and Mopidy reads are cheap. A shared single-flight read cache was considered and left out until a real deployment needs it.
- [The first `volume_changed` after each connect is notified even if unchanged] → At most one extra notification per connection. Seeding the value would need a Mopidy request, which the spec forbids.
- [A future Mopidy version adds an event that changes resource state] → It is ignored until it is added to `updatedBy`. Reconnects and the other events still keep the resources mostly fresh.
- [The SDK's 2026-07-28 support is new (2.5.0)] → The prototype (E6) and the tasks exercise both eras on both transports with the real SDK. No SDK internals are imported.

## Migration Plan

Additive. Existing tools, inputs, outputs and the tools snapshot are unchanged. A client that ignores resources sees only a new `resources` capability. Rollback is a revert. No configuration changes.
