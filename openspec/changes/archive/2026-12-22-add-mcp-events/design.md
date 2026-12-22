# Design

## Context

See proposal.md for the motivation. This section records the evidence the decisions rest on. It was gathered on 2026-12-16 from the published specification, Claude Code's docs, the MCP TypeScript SDK repository, the installed packages, a throwaway prototype (`/tmp/events-proto/`, outside the repo) and the dev Mopidy (4.0.5, `file:///music` only).

### E1. The Events extension specification

Sources:

- Overview: `https://modelcontextprotocol.io/extensions/events/overview` (`.md` variant fetched). It says "SEP-3415 is Final, and the extension is in Beta" and "It requires protocol revision `2026-07-28` or later".
- Normative specification: `https://github.com/modelcontextprotocol/ext-events/blob/main/specification/beta/events/events.mdx`, read at `main` = `537c03d` (2026-12-11). Its header: **Stage: Beta**, identifier `io.modelcontextprotocol/events`, defined by SEP-3415.
- Wire types: `schema/beta/schema.ts` in the same repository.
- Design record: `https://modelcontextprotocol.io/seps/3415-events-extension` (Status: Final, created 2026-10-05), Appendix A (non-normative SDK guidance).

Wire format, as used by this change:

- **Negotiation.** The server advertises `capabilities.extensions["io.modelcontextprotocol/events"]` in its `server/discover` result. The settings object has one optional member, `listChanged` (default `false`); `{}` means events without list-change notifications. A client MAY declare the same id in `_meta["io.modelcontextprotocol/clientCapabilities"].extensions`. "A server that does not offer it answers any `events/*` request with `-32601`." The extension "is defined for protocol revision `2026-07-28` and later".
- **`events/list`** (params `{ cursor? }`) returns `{ events: EventType[], nextCursor? }`. `EventType` is `{ name, title?, description, delivery: ("poll"|"push"|"webhook")[] (non-empty), inputSchema: { type: "object", … }, payloadSchema, _meta? }`. Schemas SHOULD evolve additively. A breaking change SHOULD use a new event name.
- **Occurrence**: `{ eventId, name, timestamp (ISO 8601), data (object), cursor? (push and webhook only), _meta? }`.
- **`events/poll`** params: `{ name, arguments?, cursor? (null or absent means "now"), maxAgeMs?, maxEvents? }`. Result: `{ events, cursor, truncated, hasMore, nextPollMs }`. A poll with a null cursor "returns no events and a fresh cursor".
- **`events/stream`** params: the same plus `heartbeatMs?`. The server first sends `notifications/events/active { cursor, truncated, heartbeatMs, _meta }`, then `notifications/events/event` (the occurrence plus `_meta`). It also sends `notifications/events/heartbeat { cursor, _meta }`, `notifications/events/error` and `notifications/events/terminated`. Every one of these carries `_meta["io.modelcontextprotocol/subscriptionId"]` = the request's JSON-RPC id. The final result `{ _meta }` is optional. Cancellation is by HTTP abort, or by `notifications/cancelled` on stdio, and "the server MUST stop delivering events". The heartbeat is a MUST, "30 seconds is the recommended default".
- **Webhook** (`events/subscribe`, `events/unsubscribe`): signed POSTs to an `https` callback with a TTL. Not used here (D4).
- **Errors**: `InvalidParams` -32602, `NotFound` -32023, `Forbidden` -32024, `ResourceExhausted` -32025, `Unsupported` -32026 (`data.feature`, for example `"deliveryMode"`), `CallbackEndpointError` -32027.
- **Cursors**: opaque. `truncated: true` is the only gap signal. Emit-only types are "at-most-once across server restarts". SEP Appendix A recommends "an in-memory ring buffer … configurable by time, by count or by both" for emit-only types: "A server restart invalidates all cursors, and clients receive `truncated: true`".
- **Security**: "Payloads are untrusted data", and servers "SHOULD keep event payloads minimal".
- **Streamable HTTP**: clients MUST send `Mcp-Name: <params.name>` on `events/poll|stream|subscribe|unsubscribe`.

### E2. Client support

- **Claude Code** (`https://code.claude.com/docs/en/mcp.md`, section "Subscribe to events from an MCP server"): "MCP events are in public beta and may change." It needs:
  - v2.1.345 or later
  - `CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1`
  - a Pro, Max or Ultra plan
  - an interactive session with Code Mode off, and a model that supports auto mode
  - "an HTTP or stdio server on protocol revision 2026-07-28"

  The user asks Claude which events it can subscribe to, names one, "and approve[s] the permission prompt". Subscribing is not possible in `bypassPermissions` or `dontAsk` mode. A subscription is stopped from `/tasks`, and ends on exit or `/clear`. The docs warn that "An event can contain text that other people wrote to steer Claude". The same page says that the WebSocket transport does not support MCP events and that the v2 runtime is built on MCP TypeScript SDK 2.x.
- **Extension client matrix** (`https://modelcontextprotocol.io/extensions/client-matrix.md`):
  - push: OpenCode, Docker Agent
  - poll and push: fast-agent
  - webhook: ChatGPT, Hermes Agent, OpenClaw, Eve
  - Claude Code is not listed there yet, although its own docs above describe support.
- The SDK client "prefers webhook (when configured), then push, then poll", and "falls back to poll once its first push stream times out" (E3).

### E3. The official SDK implementation (`@modelcontextprotocol/server` 2.6.0, not yet published)

- `npm view @modelcontextprotocol/server version` gives **2.5.0** (published 2026-12-08). `npm view @modelcontextprotocol/ext-events` gives 404.
- typescript-sdk PR **#3209** "feat: Events extension (SEP-3415)" was **merged on 2026-12-15** as `abf757e`, which is `main` HEAD.
- Release PR **#3334** "Version Packages" is open (updated 2026-12-16). It bumps:
  - `@modelcontextprotocol/server`, `client` and `core` to **2.6.0**
  - `@modelcontextprotocol/node` to **2.1.3**
  - `core-internal` to 2.2.0

  Its changelog for these packages contains only #3209.
- I read the source at `abf757e` in a shallow clone in `/tmp/sdk-src`. Per the sandbox rule for downloaded code it was read only, never installed or built:
  - `packages/server/src/ext/events/{index,types,extension,emitBuffer,eraGate}.ts`
  - `packages/server/src/server/modernOnlyExtensions.ts`
  - `docs/servers/events.md`
  - the two changesets

  For the review revision (same day), `push.ts`, `emitBuffer.ts` and `poll.ts` were re-read at `abf757e` in a fresh read-only clone, and `events.mdx` at `537c03d`.

Relevant API (export path `@modelcontextprotocol/server/ext/events`):

- `class EventsExtension implements ServerExtension`, `id = "io.modelcontextprotocol/events"`. Construct it once, and pass it to every server: `new McpServer(info, { extensions: [events] })`. "One `EventsExtension` serves every server constructed with it, which is what `createMcpHandler`'s per-request factory needs."
- `setup(ctx)` registers the five `events/*` methods. It calls `markModernOnlyExtension(server, id)`, which keeps the id out of a legacy `initialize` result. `assertModernServer` answers a non-2026-07-28 server with `-32601 Method not found`.
- `registerEvent(name, EmitOnlyEventDefinition)` with:
  - `emitOnly: true`
  - `description?`
  - `inputSchema?` and `payloadSchema` (`StandardSchemaWithJSON`; the payload root must be an object)
  - `match?(ctx, event, args)`, `transform?`
  - `onSubscribe?`, `onUnsubscribe?`
  - `delivery?: { poll?: false; push?: false; webhook?: false }`
  - `replay?` (default `true`)

  There is **no `title`** field. It returns `EmitOnlyEventHandle` with `emit({ eventId?, timestamp?, data, _meta? }): Promise<void>`. The SDK generates an `eventId` when it is absent and fills `timestamp` with the emit time.
- `#emit` first `await`s `toOccurrence` (payload validation), then appends to the buffer. Two `emit()` calls that are not awaited in turn are therefore not guaranteed to keep their order (D6).
- `EventsOptions`, with the defaults from `extension.ts`:
  - `emitBuffer { maxAgeMs = 600_000, maxEvents = 10_000 }`
  - `pollSubscriptionTtlMs = 300_000`
  - `defaultNextPollMs = 30_000` (at most half of the TTL)
  - `heartbeatMs = 30_000` ("granted when the client suggests none, and the longest granted"). The shortest grant is `HEARTBEAT_FLOOR_MS = 5000` (`push.ts:30`). The granted interval is `min(max(suggested ?? heartbeatMs, 5000), heartbeatMs)` (`push.ts:333`), so with this design's 30 s a client suggestion is clamped to 5–30 s.
  - `maxSubscriptions = 1024` (poll leases plus push streams, refused with `resourceExhausted`, `data.limit: "subscriptions"`)
  - `onerror` (default `console.warn`)
  - webhook is on only when `webhookTtlMs`, `webhookSender` and `getPrincipal` are all set; otherwise `events/subscribe` fails with `unsupported` `{ feature: "deliveryMode", value: "webhook" }` (`validation.ts`)
- Cursors of emit-only types are `e<random epoch>.<sequence>` (`emitBuffer.ts`). `EmitBuffer.read` (`emitBuffer.ts:71-103`) treats two stale cases differently:
  - **A cursor of this epoch whose position was evicted:** `truncated: true`, and the same result already carries the events from the oldest one held, with `hasMore` as usual.
  - **A cursor the buffer never gave** (another process's epoch, or garbage): `events: []`, `cursor` at the oldest held position, `truncated: true`, and `hasMore: true` when events are held (`false` when none are). The held events arrive only on the next poll with that cursor, which then reports `truncated: false`.

  This change specifies and tests both cases for poll only. Push with a foreign cursor is not specified and not tested.
- `notifications/events/error` is written in one place only, the `check` loop of `push.ts:409`, which serves types with a `check` function. An emit-only type has no API to send it. The spec defines it as the recoverable-failure signal ("The subscription stays active, and the server retries and resumes", `events.mdx:358`).
- Flow control (docs):
  - HTTP: a stream whose client leaves more than 1 MiB unread for a whole heartbeat interval is abandoned, and the client reconnects from its cursor.
  - stdio: "an emit-only stream that gets a live event while `emitBuffer.maxEvents` live events already wait for it, and while the transport has been writing its current message for longer than the stream's heartbeat interval, is abandoned".
  - "every other Events timer is unref'd".
- `createMcpHandler` 2.6.0 requires `Mcp-Name` on `events/*` for 2026-07-28 (`400` / `-32020`). The 2.6.0 client sends it for these methods from the shared `MCP_NAME_HEADER_SOURCE` table (`packages/core-internal/src/shared/inboundClassification.ts`), including on a plain `client.request(...)`.
- `@modelcontextprotocol/node` 2.1.3: `toNodeHandler` passes an `events/stream` request body on as a stream, so "an open Events stream keeps none of its body once read".
- Client (`@modelcontextprotocol/client/ext/events`): `new EventsClientExtension()` goes in `new Client(info, { extensions: [...] })`. It offers `list()`, and `subscribe({ name, arguments?, delivery?, cursor?, maxAgeMs?, onGap? })`, which returns an async-iterable `EventSubscription` with `cursor` and `cancel()`.
- Conformance (from the PR description): "131 of 131 checks pass" in the server scenarios of conformance#521.

### E4. Hand-writing it on the installed SDK 2.5.0 (prototype `/tmp/events-proto/proto.mjs`)

What 2.5.0 offers, from `node_modules/@modelcontextprotocol/server/dist/mcp-D9M_zza4.d.mts`:

- `McpServerOptions.extensions?: readonly ServerExtension[]` (experimental). `ServerExtension { id; setup(ctx) }`, where `ServerExtensionContext` has:
  - `capability(settings)`
  - `setRequestHandler(name, { params, result? }, handler)` for custom methods
  - `use(method, middleware)`
- A request handler's `ServerContext.mcpReq` has `id`, `signal` (the abort signal) and `notify(notification)` (a notification tied to the request).

A throwaway `ServerExtension` with `events/list`, `events/poll` and a long-lived `events/stream` handler was run against the installed packages. Observed:

| Case | Result |
|---|---|
| stdio 2026-07-28 (`serveStdio` + `InMemoryTransport`, client pinned) | Capability `{"io.modelcontextprotocol/events":{}}`. `events/list` and `events/poll` answered. `active` and two `event` notifications arrived before the result, each with `_meta.subscriptionId` = request id 2. The client's `AbortSignal` sent `notifications/cancelled`, and the server's `ctx.mcpReq.signal` aborted. |
| stdio 2025 (`initialize`), extension installed | **The extension was advertised anyway.** 2.5.0 has no modern-only gating, so a hand-written version must install it only for `context.era === "modern"`. |
| HTTP 2026-07-28 (`createMcpHandler` + `toNodeHandler`) | The same notifications streamed as SSE before the result. On client abort, the server signal aborted with reason "Connection closed". |
| HTTP 2025 (factory without the extension) | No capability. `events/poll` gives -32601. Over 2025-era stateless HTTP no push is possible at all: GET is 405 and every POST is a fresh instance (add-mopidy-events E1), so only poll could ever work there. The extension is not defined for that era anyway. |
| Raw HTTP `events/poll` with and without `Mcp-Name` | Both 200. 2.5.0 does not validate `Mcp-Name` for `events/*`. The SDK filled `resultType: "complete"`. |

Conclusion: hand-writing is feasible on 2.5.0. It would have to reimplement everything 2.6.0 already ships and has conformance-tested: cursors with epochs, the ring buffer, heartbeats, flow control, `maxAgeMs`, the subscription limit, argument validation, `Mcp-Name` checks and era gating. That is D1.

### E5. Mopidy 4.0.5 event payloads (dev server, `/tmp/mopidy-events-capture/capture.mjs`, raw WebSocket)

The script drove `tracklist.add` (2 tones), then `play`, `next`, `pause`, `resume`, `seek 29500` on the last track, `play`, `stop`, `play`+`pause`+`stop` in quick succession, and `clear`, while recording events. Observed (ms after start):

```text
   327 playback_state_changed {"old_state":"stopped","new_state":"playing"}
   327 track_playback_started {"tl_track":{"model":"TlTrack","tlid":2049,"track":{"model":"Track","uri":"file:///music/tone-440.wav","name":"tone-440.wav","artists":[],"album":null,"composers":[],"performers":[],"genre":null,"track_no":null,"disc_no":null,"date":null,"length":30185,"bitrate":2822400,"comment":null,"musicbrainz_id":null,"last_modified":null}}}
   636 track_playback_ended {...tlid 2049..., "time_position":300}          (next)
   637 playback_state_changed {"old_state":"playing","new_state":"playing"} (next)
   637 track_playback_started {...tlid 2050...}                             (next)
   938 playback_state_changed playing->paused, track_playback_paused
  1242 playback_state_changed paused->playing, track_playback_resumed
  2244 playback_state_changed playing->stopped, then track_playback_ended time_position 30185   (end of tracklist)
  3570 playback_state_changed stopped->playing, track_playback_started tlid 2049 (again)
  3872 playback_state_changed playing->stopped                                 (stop: NO track_playback_ended)
  4184 stopped->paused, track_playback_paused, paused->stopped, track_playback_ended, stopped->playing, track_playback_started  (play+pause+stop raced)
  4489 playback_state_changed playing->stopped, tracklist_changed               (clear)
```

**Track change while paused.** The spec reviewer captured this on Mopidy 4.0.5 with `core.playback.next` while paused:

```text
track_playback_ended tlid=2051 time_position=403
playback_state_changed {"old_state":"paused","new_state":"playing"}
track_playback_started tlid=2052
playback_state_changed {"old_state":"playing","new_state":"paused"}
track_playback_paused tlid=2052 time_position=0
```

It was reproduced on the dev server during the revision (`/tmp/mcp-events-revise-capture/capture2.mjs`, outside the repo; payloads shortened to the tlid; `volume_changed` repeats omitted):

```text
   832 [pause]     playback_state_changed playing->paused, track_playback_paused tlid=2060 time_position=405
  1247 [next]      track_playback_ended tlid=2060 time_position=405
  1247 [next]      playback_state_changed paused->playing
  1247 [next]      track_playback_started tlid=2061
  1248 [next]      playback_state_changed playing->paused
  1249 [next]      track_playback_paused tlid=2061 time_position=0
  1663 [previous]  the same five events, ending on tlid=2060 (also while paused)
  2067 [stop]      playback_state_changed paused->stopped, track_playback_ended tlid=2060 time_position=0
  2892 [play]      track_playback_ended tlid=2060 time_position=0, stopped->playing, track_playback_started tlid=2060
  4470 [loop]      repeat+single on, seek 29000: track_playback_ended time_position=30185, playing->playing, track_playback_started tlid=2060
  5814 [stop]      playback_state_changed playing->stopped, track_playback_ended tlid=2060 time_position=1319
```

The reviewer also saw `stop` after a repeat+single loop emit `playing->stopped`, then `track_playback_ended` at `time_position=1528`. The dev server was restored afterwards: `stopped`, tracklist length 0, repeat/single/random/consume false.

Findings that shape the design:

- Event payloads carry **every field, nulls included, with `"model"` instead of `"__model__"`**. Otherwise the fields are the same as in RPC results, so the existing compact formatter applies once its input type is structural (D3).
- A track change while playing reports `playback_state_changed` with `playing` to `playing`. It is filtered (D2).
- A track change while paused (`next` or `previous`) reports `track_playback_started` for the new track and the transient pair `paused` to `playing`, then `playing` to `paused`, although playback ends paused. The lead decided to deliver these as Mopidy reports them, with no suppression or debouncing in code (D2). Both descriptions say so.
- The end of the tracklist reports `playing` to `stopped`. `track_playback_ended` is **not emitted reliably on stop**: the first capture's `stop` emitted none, while a `stop` from paused and a `stop` after a repeat+single loop did. It is also emitted at `time_position=0` on a `play` after a stop. So "the music stopped" is `playback.state_changed` with `newState: "stopped"`, not "track ended".
- The same tlid can start twice. Event identity therefore cannot be derived from the tlid (D6).
- Quick commands can produce surprising sequences (the last block). Events report what Mopidy reports, and are not interpreted.

The 14 `CoreListener` events are recorded in add-mopidy-events design E4. They are unchanged in 4.0.5. The dev server was restored afterwards and re-checked: `stopped`, tracklist length 0, random/repeat/single/consume false, volume 100, mute false, no playlists.

### E6. Existing code reused

- `MopidyClient.onEvent(listener)` gives `{ name: <snake_case wire name>, data }` for every Mopidy event, with listener exceptions caught and logged. `onConnectionChange` exists too (`src/mopidy/client.ts`). `MopidyEvent.name` is a plain `string`, because future event names pass through too.
- The union of the 14 core event names exists today only as the unexported `MopidyEventName` in `src/resources/registry.ts:23`, typing `StateResource.updatedBy`. This change moves it to `src/mopidy/client.ts` (D6, D13).
- `formatTlTrack` and `tlTrackOutput` (`src/tools/format.ts`) produce the `track` that `playback_get_status` returns.
- `createServer(deps, context)` (`src/server.ts`) is the per-connection and per-request factory on both transports. `src/index.ts` owns the process-wide objects and shutdown order.
- `FakeMopidy.emitEvent(name, data)` (`test/helpers/fake-mopidy.ts`), and the `serveStdio` + `InMemoryTransport` + pinned client pattern in `src/resources/subscriptions.test.ts` and `test/http.test.ts`.

## Goals / Non-Goals

**Goals:**

- A minimal, isolated Events surface: two event types, poll and push, on both transports for 2026-07-28 clients. It can be removed by deleting one directory and three wiring lines.
- Payloads in the same compact form the tools use, with no raw Mopidy models.
- No Mopidy requests caused by events, and no change to tools or resources.

**Non-Goals:**

- Webhook delivery, durable cursors, recovering events lost during a Mopidy disconnect, or event types beyond the two listed (proposal, Out of Scope).
- Telling an agent what to do with an event. Hosts decide that.

## Decisions

### D1. Use the SDK's `EventsExtension` (2.6.0), not a hand-written extension

The ROADMAP item said "hand-written" (until this review revision) because, when add-mopidy-events was designed, SDK 2.5.0 had no Events support (its design D11). That premise no longer holds: #3209 is merged and in release PR #3334 (E3). AGENTS.md says not to "hand-write what a library already does unless the piece is tiny", and this piece is not tiny (E4 conclusion).

- **Chosen:** bump `@modelcontextprotocol/server` to `^2.6.0`, `@modelcontextprotocol/node` to `^2.1.3` and `@modelcontextprotocol/client` (dev) to `^2.6.0`, and use `EventsExtension` with emit-only event types.
- **Alternative: hand-write a `ServerExtension` on 2.5.0.** It is feasible (E4). It would add roughly 500 lines of protocol code that would duplicate the SDK within weeks, and it carries the risk of subtle non-conformance with a beta spec that Claude Code's SDK-based client checks strictly. Rejected by the lead.
- **Gate:** task 1.1 starts only when `npm view @modelcontextprotocol/server version` shows 2.6.0 or later, published at least one day earlier (`minimumReleaseAge` in `pnpm-workspace.yaml`). Task 1.1 then re-verifies every E3 API against the installed `.d.ts`. If an API differs, the implementer stops and updates this design (AGENTS.md "If the specs or design turn out wrong").

**Lead decision (spec review):** D1 is approved. Implementation waits for SDK 2.6.0 on npm; the extension is not hand-written. `openspec/ROADMAP.md` records the status "spec approved; waiting for SDK 2.6.0 on npm".

### D2. Two event types, in the `playback` toolset

Event types are a new published surface, like tool names. Per E1, a breaking change needs a new name, so the set starts small. Names follow the SEP's `domain.verb` style (`email.received`, `build.finished`), with the toolset as the domain.

**`playback.track_started`**

- Source: Mopidy `track_playback_started`.
- Description (exact text):

  > A track started playing in Mopidy: after play, when playback moves on to the next track by itself or through next/previous, or when a track is chosen in the tracklist. It also fires when next or previous moves to another track while paused, although playback stays paused; check playback_get_status. data.track is the started track; its tlid identifies the entry in the tracklist (tracklist_list, playback_play). Takes no arguments. Track names, artists and albums come from the music source and are untrusted text. Events that happen while mopidy-mcp is disconnected from Mopidy are not delivered; call playback_get_status to read the current state.

- `inputSchema`: `z.strictObject({})`.
- `payloadSchema`: `z.object({ track: tlTrackOutput.describe("The started track; tlid identifies its tracklist entry.") })`.
- Payload example: `{ track: { tlid: 2049, uri: "file:///music/tone-440.wav", name: "tone-440.wav", durationMs: 30185 } }`.
- Filter: none. Every Mopidy event becomes one occurrence.

**`playback.state_changed`**

- Source: Mopidy `playback_state_changed`.
- Description (exact text):

  > Mopidy's playback state changed between playing, paused and stopped. data has oldState and newState. newState is stopped both after a stop and when playback reaches the end of the tracklist. Moving to another track while playing is not a state change; subscribe to playback.track_started for that. A track change while paused is reported as paused→playing immediately followed by playing→paused. Pass newState to receive only changes to that state, for example { "newState": "stopped" } to react when the music stops. Events that happen while mopidy-mcp is disconnected from Mopidy are not delivered; call playback_get_status to read the current state.

- `inputSchema`: `z.strictObject({ newState: playbackState.optional().describe("Deliver only changes to this state. Omit to receive every state change.") })`.
- `payloadSchema`: `z.object({ oldState: playbackState.describe("State before the change."), newState: playbackState.describe("State after the change.") })`, where `playbackState = z.enum(["playing", "paused", "stopped"])`.
- Payload example: `{ oldState: "paused", newState: "stopped" }`.
- Filters:
  - Skip when `old_state === new_state` (E5: the track change reports `playing` to `playing`).
  - `match` returns `args.newState === undefined || args.newState === event.data.newState`.
  - Nothing else. There is no suppression or debouncing (lead decision): the transient `paused` to `playing`, `playing` to `paused` pair of a track change while paused is delivered as Mopidy reports it (E5), so a `{ newState: "playing" }` subscription receives the transient `playing` too. Spec scenario "Track change while paused is delivered as Mopidy reports it".

Neither type is a tool, so neither has tool annotations. Subscribing is read-only, non-destructive and idempotent by nature: it never sends a Mopidy request. Both types keep the SDK default `delivery` (all modes on), and webhook falls away because it is not configured (D4). `events/list` therefore shows `["poll", "push"]`.

Alternatives considered:

- **One generic `mopidy.event` type with a `names` argument and raw payloads.** That is a single schema-less type, which defeats `payloadSchema`, exposes raw Mopidy models and invites wake-ups on noise such as `volume_changed`. Rejected.
- **Also `playback.track_ended`.** Mopidy does not emit it reliably on stop (E5), and its useful cases ("the queue ran out") are `state_changed` to `stopped`. Left out, and can be added later.
- **`playback.stream_title_changed`** (radio song changes). Not observable with `file:///music`, and its title is fully third-party text. Left out, and can be added later.
- **`tracklist.changed`, `mixer.*`, `playlists.*`.** No agent use case that the resources' notifications or tools do not already serve. Left out.

### D3. Payloads reuse the tool formatter

`formatTrack` and `formatTlTrack` read only `uri`, `name`, `artists[].name`, `album?.name`, `length`, `date` and `track_no`. Their parameter types are widened to structural types exported from `src/tools/format.ts`:

```ts
export interface TrackFields {
  uri: string;
  name: string | null;
  artists: readonly { name: string | null }[];
  album: { name: string | null } | null;
  length: number | null;
  date: string | null;
  track_no: number | null;
}
export interface TlTrackFields { tlid: number; track: TrackFields }
```

The private helper `artistNames` takes `readonly { name: string | null }[]`. RPC models still satisfy the new types. Behaviour and the tools snapshot are unchanged.

Implementation note (task 2.1): `formatTlTrack` takes `TlTrackFields | TlTrackModel`. Both accept the same values, but naming the model too keeps object literals with `__model__` (as in the existing `format.test.ts` case) free of TypeScript's excess-property error, so existing tests stay unchanged. `formatTrack` takes `TrackFields` as written.

`src/events/playback.ts` parses the event `data` with zod before formatting:

- `tl_track: { tlid: int, track: { uri: string, name, artists, album, length, date, track_no } }`
- every field except `uri` and `tlid` is `.nullish()`, with absent treated as null and `artists` absent treated as `[]`
- the `model` keys and the unused fields are ignored

`old_state` and `new_state` are parsed as `playbackState`.

Alternatives considered:

- **Cast the event payload to `TlTrackModel`.** Unchecked, and its `__model__` literal types would lie. Rejected.
- **A second formatter for event payloads.** Two renderings of a track could drift apart. Rejected.

### D4. Poll and push only; no webhook

Webhook needs `getPrincipal` (an authenticated subject), an `https` callback that the server can reach, endpoint verification and a retry engine (E1, E3). mopidy-mcp runs on a laptop or LAN with an optional static bearer token and has no principal. Leaving the three webhook options unset makes the SDK refuse `events/subscribe` with `Unsupported` (`data.feature: "deliveryMode"`) and leave `webhook` out of `delivery`. Claude Code runs locally and uses push or poll (E2).

### D5. No enable or disable flag

The extension is on whenever an event type is enabled. Considered: an opt-in `--events` / `MOPIDY_MCP_EVENTS`.

- Events already need **explicit opt-in on the client side**:
  - the spec: "Events requires explicit opt-in from both client and server"; the server's opt-in is advertising it
  - Claude Code: an env var, a plan check, and a permission prompt for every subscription, with no subscriptions in `bypassPermissions` mode (E2)

  A second, server-side switch would make users find and set two settings for one beta feature.
- Subscribing exposes nothing that `playback_get_status` does not already expose to the same client, and it sends no Mopidy request.
- A flag becomes published configuration. If the extension changes or is removed, removing `--events` breaks the command lines that pass it (`parseArgs` is strict). Without a flag, removal is internal.
- Operators who want no events at all can restrict `--toolsets`, at the cost of the playback tools. That trade-off is accepted while the extension is beta, and a flag can be added later without breaking anything.

### D6. `src/events/`: one process-wide extension fed by `MopidyClient.onEvent`

```ts
// src/mopidy/client.ts (moved here from src/resources/registry.ts, now exported next to MopidyEvent)
export type MopidyEventName = "mute_changed" | "options_changed" | /* ...the 14 core event names... */ | "volume_changed";

// src/events/registry.ts
export interface EventType {
  readonly name: string;                // "playback.track_started"
  readonly toolset: Toolset;            // "playback"
  readonly source: MopidyEventName;     // Mopidy wire name: "track_playback_started"
  /**
   * Registers the type on the extension. The returned function takes one Mopidy event's data and returns the
   * emit to run (a thunk, so the bridge decides when it runs), or `undefined` to skip the event. It throws a
   * ZodError when the payload is malformed.
   */
  register(extension: EventsExtension): (data: Readonly<Record<string, unknown>>) => (() => Promise<void>) | undefined;
}
export function defineEventType<I extends z.ZodObject, P extends z.ZodObject>(spec: {
  name: string; toolset: Toolset; source: MopidyEventName; description: string;
  inputSchema: I; payloadSchema: P;
  /** The payload for one Mopidy event, `undefined` to skip it; throws ZodError on a malformed payload. */
  toPayload(data: Readonly<Record<string, unknown>>): z.input<P> | undefined;
  match?(payload: z.output<P>, args: z.output<I>): boolean;
}): EventType;
export function selectEventTypes(all: readonly EventType[], config: Config): EventType[]; // toolset filter only

// src/events/playback.ts
export const playbackEventTypes: readonly EventType[]; // [trackStarted, stateChanged], D2

// src/events/extension.ts
export const ALL_EVENT_TYPES: readonly EventType[] = playbackEventTypes;
const EVENT_LIMITS = {
  bufferMaxAgeMs: 600_000, bufferMaxEvents: 1000, nextPollMs: 5000,
  heartbeatMs: 30_000, maxSubscriptions: 1024,
} as const;
export interface MopidyEvents { readonly extension: EventsExtension; close(): void }
export function createMopidyEvents(client: MopidyClient, config: Config): MopidyEvents | undefined;
```

The generic parameters of `defineEventType` follow the installed 2.6.0 `.d.ts` for `registerEvent` (task 1.1). Names and responsibilities are fixed.

`source` is typed with `MopidyEventName`, so a misspelt Mopidy event name fails `typecheck` instead of silently never matching. The union moves, unchanged, from the unexported type in `src/resources/registry.ts:23` to an export of `src/mopidy/client.ts`, next to `MopidyEvent`; `src/resources/registry.ts` imports it from there. This is a behaviour-neutral refactor done as an implementation task (tasks.md 2.2). `MopidyEvent.name` stays `string` (E6), and the bridge compares it with `source` as a string.

- **Alternative: keep `source: string`.** A typo would compile and the type would never fire. Rejected.
- **Alternative: a second copy of the union in `src/events/`.** Two lists of Mopidy events could drift apart. Rejected.

`createMopidyEvents`:

1. `types = selectEventTypes(ALL_EVENT_TYPES, config)`. If it is empty, return `undefined`. Then the extension is never installed, nothing is advertised, and `events/*` gives -32601 because no handler exists.
2. Create `new EventsExtension({ emitBuffer: { maxAgeMs, maxEvents }, defaultNextPollMs, heartbeatMs, maxSubscriptions, onerror })` from `EVENT_LIMITS`. `onerror` is `(error) => log.error("MCP events error", error)`, never `console.warn`.
3. Register each type: `extension.registerEvent(name, { emitOnly: true, description, inputSchema, payloadSchema, match })`.
4. Subscribe once to `client.onEvent`. For every type whose `source` equals `event.name`:
   - compute the payload
   - on a `ZodError`, call `log.error(\`Dropped a Mopidy ${event.name} event with an unexpected payload\`, error)` and skip
   - on `undefined`, skip
   - otherwise append the returned thunk, which calls `handle.emit({ data })`, to a promise chain (`tail = tail.then(() => (closed ? undefined : run())).catch(logError)`), so emits keep Mopidy's order (E3: `#emit` awaits validation before buffering)
5. `close()` sets `closed`, calls the `onEvent` unsubscribe function, and is idempotent. The SDK's own timers are unref'd, and transports close the streams (D9).

`eventId` and `timestamp` are left to the SDK. Mopidy events have no stable id, the same tlid can start twice (E5), and the SDK generates a unique id per emit.

Why a module rather than calling the SDK from `src/index.ts`:

- The toolset filter, the Mopidy-to-payload mapping, the order-preserving emit chain and the shutdown all belong together.
- Tests can drive it with the fake client.
- Keeping all `ext/events` imports in one directory makes the beta feature removable (D10).

Why not reuse `ResourceUpdates` (state-resources): it coalesces events into URIs per 250 ms window and drops payloads and repeats. Events need every occurrence, in order, with its payload. Both features listen to `MopidyClient.onEvent`, the plumbing add-mopidy-events built for exactly this, and share nothing else.

### D7. Wiring

- `src/server.ts`: `ServerDeps` gains `events?: ServerExtension | undefined` (the type from `@modelcontextprotocol/server`, so `server.ts` does not import `ext/events`). `createServer` constructs `new McpServer(info, deps.events === undefined ? {} : { extensions: [deps.events] })`. No era branching: the SDK keeps the extension out of 2025-era connections (E3 `markModernOnlyExtension`, `assertModernServer`).
- `src/index.ts`: `const mopidyEvents = createMopidyEvents(client, config)`. The factory passes `events: mopidyEvents?.extension`. On shutdown, `mopidyEvents?.close()` runs next to `resourceUpdates?.close()`, before the transport closes.
- No change in `src/transports/*`: `serveStdio` and `createMcpHandler` already route custom methods and request-related notifications (E4). `toNodeHandler` 2.1.3 streams the `events/stream` body.

### D8. Mopidy disconnects and missed events

Mopidy does not replay events (add-mopidy-events E3). Open subscriptions stay open across a Mopidy reconnect: no termination, no error, and no fresh `active`. The next Mopidy event is delivered normally. No gap is signalled. An emit-only type in SDK 2.6.0 has no API to mark a gap, and a synthetic event built from fresh reads would claim things Mopidy never reported. Both descriptions tell the agent to call `playback_get_status` to re-read the state (D2).

Alternatives considered:

- **`terminate()` every subscription on disconnect.** The SDK client ends its loop for every error except `notFound`, so subscriptions would silently die on every Mopidy restart. Rejected.
- **On reconnect, read `get_state` and emit a synthetic `state_changed` when it differs.** It sends Mopidy requests and invents an `oldState`. Rejected for now.
- **Send `notifications/events/error` on disconnect or reconnect.** The spec defines it as the signal for a recoverable failure: "The subscription stays active, and the server retries and resumes" (`events.mdx:358`), which fits a Mopidy disconnect. SDK 2.6.0 has no emit-only API for it: it is sent only from the `check` loop (`push.ts:409`, E3), and it would reach push streams only, not polls. Sending it by hand would bypass the SDK's subscription bookkeeping. Rejected for now. It can be revisited when the SDK offers an API for emit-only types.

### D9. Bounds, slow consumers and shutdown

| Bound | Value | Behaviour at the bound (SDK, E3) |
|---|---|---|
| Buffer per event type | 1000 events or 10 min | Oldest evicted. A cursor that falls behind gets `truncated: true` and the oldest held events. A poll with a cursor from another process gets `truncated: true`, no events and a cursor at the oldest held event; the events follow on the next poll (E3). |
| Poll `nextPollMs` | 5000 ms | Poll reads only memory, so 5 s keeps latency low at negligible cost. The SDK default of 30 s would delay a "track started" by up to 30 s. It must be at most half of `pollSubscriptionTtlMs` (300 s), and it is. |
| `maxEvents` per poll | client value, SDK default 100, cap 1000 | `hasMore: true`. |
| Push heartbeat | 30 s when the client suggests none; a suggestion is clamped to 5–30 s (SDK floor 5000 ms, E3) | Spec default. Below the common 60-100 s proxy idle timeouts. The granted value is in `notifications/events/active`. |
| Subscriptions per process | 1024 (poll leases plus push streams) | `ResourceExhausted` (-32025, `data.limit: "subscriptions"`). |
| Slow HTTP push consumer | 1 MiB unread for a heartbeat interval | Stream abandoned. The client reconnects with its cursor and gets a replay from the buffer. |
| Slow stdio push consumer | 1000 live events queued while a write is stuck longer than a heartbeat | Stream abandoned, with the same recovery. |
| Absent poll consumer | 5 min without a poll | Lease dropped. The next poll starts a new lease. |

Event rates are tiny, a few events per track, so in practice these bounds only matter for misbehaving clients.

Shutdown order in `src/index.ts`:

1. `mopidyEvents.close()`: no new emits, and queued emits are skipped.
2. `transport.close()`: stdio `handle.close()` or HTTP `mcpHandler.close()` plus `closeAllConnections()`. This aborts open `events/stream` requests.
3. `client.close()`, then `process.exit(0)`, as today.

### D10. Layering and isolation (`.dependency-cruiser.cjs`)

- `tools-are-transport-agnostic`: `from.path` widens to `^src/(tools|resources|events)/`.
- New rule `events-extension-only-in-events`: only `^src/events/` may import `@modelcontextprotocol/server/dist/ext/events/` (match the resolved path; check with `pnpm depcruise`).
- New rule `events-independent-of-resources`: forbid `^src/events/` to `^src/resources/` and `^src/resources/` to `^src/events/`.
- `src/events/` may import `src/mopidy/client.ts` (types and `MopidyClient`), `src/tools/format.ts`, `src/config.ts`, `src/log.ts`, zod and `@modelcontextprotocol/server/ext/events`. `src/tools/**` must not import `src/events/**` (`no-circular`).

Removing the feature means deleting `src/events/`, the `events` dependency in `server.ts` and two lines in `index.ts`, the README section and the tests. No other module changes.

### D11. Every Mopidy core event

| Mopidy event | Handling |
|---|---|
| `track_playback_started` | exposed via `playback.track_started` |
| `playback_state_changed` | exposed via `playback.state_changed`, except when old equals new; transient pairs (track change while paused) delivered as reported |
| `track_playback_ended` | not exposed: not emitted reliably on stop (E5); "music stopped" is `state_changed` |
| `track_playback_paused`, `track_playback_resumed` | not exposed: covered by `state_changed` (`paused` / `playing`) |
| `seeked` | not exposed: no agent use case; frequent under scrubbing |
| `stream_title_changed` | not exposed: not verifiable on `file:///music`; third-party text; can be added later (D2) |
| `tracklist_changed`, `options_changed` | not exposed: no payload (E5 add-mopidy-events); the `mopidy://tracklist` resource notifies |
| `volume_changed`, `mute_changed` | not exposed: spurious repeats (add-mopidy-events E4); the `mopidy://mixer` resource notifies |
| `playlist_changed`, `playlist_deleted`, `playlists_loaded` | not exposed: the payload carries a full playlist; the `mopidy://playlists` resource notifies |
| any other or future name | ignored silently |

### D12. Dependencies

There is no new package. The bumps, all MIT and published by the same maintainers, are:

- `@modelcontextprotocol/server` from ^2.5.0 to ^2.6.0
- `@modelcontextprotocol/node` from ^2.1.2 to ^2.1.3
- `@modelcontextprotocol/client` (dev) from ^2.5.0 to ^2.6.0

The `ext/events` API is marked experimental: "may change in a minor release". A Renovate minor bump that changes it fails `typecheck` or the tests in its PR, which is the intended guard. All `ext/events` imports are in `src/events/` (D10), so such a fix stays local.

### D13. Shared helpers (names fixed for the implementer)

| Helper | File | Used by |
|---|---|---|
| `MopidyEventName` (the 14 core event names, moved and exported, D6) | `src/mopidy/client.ts` | `src/resources/registry.ts`, `src/events/registry.ts` |
| `TrackFields`, `TlTrackFields`, widened `formatTrack` / `formatTlTrack` | `src/tools/format.ts` | existing tools, `src/events/playback.ts` |
| `EventType`, `defineEventType`, `selectEventTypes` | `src/events/registry.ts` | `playback.ts`, `extension.ts` |
| `playbackEventTypes` | `src/events/playback.ts` | `extension.ts` |
| `ALL_EVENT_TYPES`, `MopidyEvents`, `createMopidyEvents` (`EVENT_LIMITS` stays module-private: nothing outside the file reads it, and knip rejects unused exports) | `src/events/extension.ts` | `src/index.ts`, tests, `test/docs.test.ts` |
| `ServerDeps.events` | `src/server.ts` | `src/index.ts`, tests |
| `connectModernClient(factory)`: an `InMemoryTransport` pair, `serveStdio(factory, { transport })` and a `Client` pinned to 2026-07-28; returns `{ client, close() }` | `test/helpers/connect.ts` | event tests (and available to resource tests) |
| `eventPayload(model)`: deep copy that renames `__model__` to `model`, as Mopidy event payloads do (E5) | `test/helpers/models.ts` | event tests |
| `collectEventNotifications(client)`: registers handlers for the five `notifications/events/*` methods and returns the live array `{ method, params }[]`; `pollEvents(client, params)`; `openEventStream(client, params)`: `client.request({ method: "events/stream", params }, z.looseObject({}), { signal, timeout: 2 ** 31 - 1 })`, returning `{ done, cancel() }` | `test/helpers/events.ts` | event tests |

## Failure modes

| Failure | Expected outcome |
|---|---|
| Mopidy offline at startup or while subscribing | `events/list`, `events/poll` and `events/stream` succeed at once: they send no Mopidy request. No occurrences until Mopidy connects and emits. |
| Mopidy connection lost and back (reconnect during an open stream or between polls) | Subscriptions continue, with no `terminated`, `error` or new `active`. Events Mopidy sent while disconnected are lost and not reported as a gap (D8). Descriptions point to `playback_get_status`. |
| Reconnect during a call / call timeout / Mopidy JSON-RPC error | Not applicable: event delivery makes no Mopidy calls. Tools keep their `mopidy-connection` behaviour. |
| Unknown URI | Not applicable: there are no URI inputs. The equivalent is an unknown event name, which gives `NotFound` -32023. |
| Backend does not support the operation | Events are core-level and backend-agnostic. A source without track metadata gives a `track` with only `tlid` and `uri`. Radio song changes inside one stream produce no `track_started` (stream titles are out of scope, D2). |
| Empty or partial results | A poll with nothing new gives `events: []`, a fresh cursor and `hasMore: false`. Missing track fields are omitted, never null. |
| Malformed Mopidy payload (future Mopidy, bug) | That occurrence is dropped, `log.error` names the Mopidy event on stderr, and later events flow (spec "Malformed track start is dropped"). |
| Payload fails `payloadSchema` inside the SDK | The SDK drops it and calls `onerror`, which logs to stderr. |
| Invalid subscription arguments (bad `newState`, unknown key) | `InvalidParams` -32602, and no subscription is created. |
| Webhook requested | `Unsupported` -32026 with `data.feature: "deliveryMode"`. |
| 2025-era client, stdio or HTTP | No capability, and `events/*` gives -32601 (SDK era gate). Tools and resources are unchanged. |
| `--toolsets` without `playback` | No extension, no capability, and `events/*` gives -32601. |
| Read-only mode | Both event types are offered. Subscribing changes nothing. |
| Concurrent polls and streams | Independent of each other. Emits are serialized in Mopidy order (D6). Each subscription sees events in order. |
| Burst of Mopidy events (track change: 3-5 events in about 3 ms) | While playing: one `track_started` and no `state_changed` (the `playing` to `playing` report is filtered). While paused: one `track_started` and two `state_changed`, `paused` to `playing` then `playing` to `paused`, as Mopidy reports them (E5). No coalescing or debouncing: every reported change is delivered. |
| Same tlid started twice | Two occurrences with distinct `eventId`s. |
| Slow or stuck push consumer | Abandoned at the SDK bound (D9). The client reconnects with its cursor and gets a replay, or `truncated` if the buffer has moved past it. |
| Absent consumer (stopped polling, vanished push client) | The poll lease expires after 5 min. A push stream ends on HTTP abort or stdio cancel or close, and a heartbeat write to a dead connection fails and releases it. |
| Buffer overflow (more than 1000 events or older than 10 min behind) | `truncated: true` and delivery from the oldest held event (spec "Cursor older than the buffer reports a gap"). |
| Many subscribers | Fan-out per emit by the SDK. Above 1024 per process, `ResourceExhausted` -32025. |
| mopidy-mcp restarted | The buffer is lost. A poll with an old cursor gives `truncated: true`, no events and a cursor at the oldest event the new process holds, with `hasMore: true` when it holds any; the next poll returns them (E3). Push clients reconnect with jitter (client behaviour). |
| HTTP request without `Mcp-Name` on `events/*` | `400` / -32020 from the SDK. SDK clients send the header (E3). |
| Shutdown with streams open | The bridge closes first (no further emits), then the transports end the streams. The SDK timers are unref'd, and `process.exit(0)` follows as today. |
| Listener or emit throws (bug) | `MopidyClient.onEvent` catches listener throws. The emit chain catches rejections and logs them. The server keeps serving. |
| Prompt injection through track names | Payloads are minimal compact tracks. Descriptions say the names are untrusted text. The host asks the user before subscribing (E2). |

## Risks / Trade-offs

- [2.6.0 is not published yet (E3)] → The implementation is gated on it (D1, approved by the lead). The hand-written fallback (E4) was rejected.
- [A track change while paused looks like a short burst of playing (E5)] → Delivered as Mopidy reports it (lead decision). Both descriptions explain it and point to `playback_get_status`; a host that wakes on `newState: "playing"` can be woken by `next` while paused.
- [The `ext/events` API is experimental and may change in a minor release] → All `ext/events` imports are in `src/events/` (D10). Task 1.1 re-verifies the APIs, and Renovate PRs run the full suite.
- [The extension is Beta, and its wire may change] → The surface is two event types with additive-only schemas, and there is no config flag to deprecate (D5). Removal is local (D10).
- [Events missed during a Mopidy disconnect are not signalled] → Documented in the descriptions and README (D8). Mopidy restarts are rare on a home server.
- [Track names are third-party text that can steer an unattended agent] → The payloads are minimal, and the descriptions warn about it. The client-side consent per subscription is the main control (E2).
- [Claude Code is not yet in the official client matrix] → Its own docs describe support (E2), and the smoke task includes a manual check when an eligible Claude Code is available.

## Migration Plan

Additive. Existing tools, resources and snapshots are unchanged. A 2025-era client sees no difference. A 2026-07-28 client sees one more capability entry. Rollback is a revert, including the dependency bump. There is no configuration change.
