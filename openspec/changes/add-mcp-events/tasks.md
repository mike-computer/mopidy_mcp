# Tasks

Rules for every task:

- **Start gate:** task 1.1 starts only when `npm view @modelcontextprotocol/server version` shows 2.6.0 or later, and that version was published at least one day earlier (`npm view @modelcontextprotocol/server time --json`; `minimumReleaseAge`). Until then, report BLOCKED to the lead (design.md D1).
- Write or extend the named test first, run it, and see it fail. Then implement until it passes and `pnpm check` passes. Paste the command output as evidence.
- Test names contain the spec scenario titles they cover, verbatim. `test/spec-coverage.test.ts` enforces this once every box below is ticked.
- No task except 7.1 needs a live Mopidy. Tests use `FakeMopidy` through a real `MopidyClient` (`test/helpers/fake-client.ts`). Mopidy events are injected with `fake.emitEvent(name, data)`. Track payloads are built with `test/helpers/models.ts` (`tlTrack`, `track`, `artist`, `album`), and then `eventPayload(...)`, so they carry `model` keys as real Mopidy events do (design.md E5).
- A 2026-07-28 stdio client is `connectModernClient((context) => createServer(deps, context))`, where `deps = { client, config, events: createMopidyEvents(client, config)?.extension }`. A 2025-era client is the existing `connectClient(createServer(deps))`. HTTP tests use a real `startHttp` server on port 0, as `test/http.test.ts` does.
- Every event test asserts `expect(fake.sent).toEqual([])` at its end, unless the scenario calls a tool: event delivery never calls Mopidy.
- Timing tests use `vi.useFakeTimers()` and `await vi.advanceTimersByTimeAsync(ms)`. If SDK internals do not respond to fake timers, use real timers with a client-suggested `heartbeatMs: 5000`, the shortest interval the SDK grants (design.md E3, `HEARTBEAT_FLOOR_MS`), say so in the test comment, and keep the scenario title.
- File, export and helper names are fixed by design.md D6 and D13. Event names, descriptions, schemas and limits come from design.md D2 and D9.
- `test/__snapshots__/tools.json` and `test/__snapshots__/resources.json` must stay byte-identical. Never run those snapshots with `-u`.

## 1. SDK 2.6.0

- [x] 1.1 Bump `@modelcontextprotocol/server` to `^2.6.0`, `@modelcontextprotocol/node` to `^2.1.3` and `@modelcontextprotocol/client` (dev) to `^2.6.0` with `pnpm add`. This is groundwork, with no spec scenario and no behaviour change. Verify:
  - every API listed in design.md E3 against the installed `node_modules/@modelcontextprotocol/server/dist/ext/events/*.d.mts` and `client/dist/ext/events/*.d.mts`: `EventsExtension` options, `registerEvent` with `emitOnly`, `match`, `EmitOnlyEventHandle.emit`, `EventsClientExtension.subscribe`. If anything differs, stop and update design.md before task 2.1.
  - `pnpm check` passes with no source change, and both snapshot tests pass without `-u`
  - `pnpm test:integration` is not needed here

## 2. Event bridge and `playback.track_started`

- [x] 2.1 In `src/tools/format.ts`, add `TrackFields` and `TlTrackFields`, and widen `formatTrack`, `formatTlTrack` and the private `artistNames` to them (design.md D3). This is groundwork, with no spec scenario. Verify with a new case in `src/tools/format.test.ts`, "formatTlTrack accepts a track with only the fields it reads", that passes an object without `__model__`, `composers` or `bitrate` (it fails to compile before the change). Also verify that every existing format and tool test, and `test/tools-snapshot.test.ts`, pass unchanged.
- [x] 2.2 Move the `MopidyEventName` union of the 14 core event names, unchanged, from the unexported type in `src/resources/registry.ts:23` to an export of `src/mopidy/client.ts`, next to `MopidyEvent` (design.md D6, D13). `src/resources/registry.ts` imports it from there; `MopidyEvent.name` stays `string`. This is a behaviour-neutral refactor, with no spec scenario and no new test. Verify that `pnpm check` passes, that every `src/resources/*.test.ts` and `test/resources-snapshot.test.ts` pass unchanged, and that `grep -rn "type MopidyEventName" src` finds only `src/mopidy/client.ts`.
- [x] 2.3 Add the test helpers of design.md D13 and the event-type registry, ahead of any extension wiring:
  - `connectModernClient` in `test/helpers/connect.ts`
  - `eventPayload` in `test/helpers/models.ts`
  - `collectEventNotifications`, `pollEvents` and `openEventStream` in new `test/helpers/events.ts`
  - `src/events/registry.ts`: `EventType` (with `source: MopidyEventName`), `defineEventType` and `selectEventTypes` (design.md D6)

  This is groundwork, with no spec scenario. Verify with new tests written first:
  - `test/helpers/events.test.ts`: "eventPayload renames __model__ to model at every depth" (a `tlTrack(...)` with a track, artists and an album), and "connectModernClient negotiates protocol revision 2026-07-28" (against `createServer(deps)` with no `events`; tools still list)
  - new `src/events/registry.test.ts`: "selectEventTypes keeps only the event types of enabled toolsets" (two dummy types from `defineEventType` in `playback` and `mixer`; `--toolsets mixer` keeps only the second, the default keeps both)

  `collectEventNotifications`, `pollEvents` and `openEventStream` need a server with events; task 2.4 exercises them.
- [x] 2.4 Add `src/events/playback.ts` with only `playback.track_started` and its D2 description and schemas, `src/events/extension.ts` (`ALL_EVENT_TYPES`, `EVENT_LIMITS`, `MopidyEvents`, `createMopidyEvents`, D6 steps 1-5) and `ServerDeps.events` in `src/server.ts` (D7). Add the three dependency-cruiser changes of design.md D10. Verify with new `src/events/extension.test.ts` and `src/events/playback.test.ts`. Scenarios:
  - extension.test.ts: "Events capability advertised over stdio", "Legacy stdio client is not offered events"
  - playback.test.ts: "Track start delivered with a compact track", polled with the cursor from a first poll
  - new `src/events/delivery.test.ts`: "First poll starts from now", "Poll returns the events since its cursor in order"

  `pnpm depcruise` must pass. Check that the new `events-extension-only-in-events` rule fires by temporarily importing `@modelcontextprotocol/server/ext/events` from `src/server.ts` (then revert).
- [x] 2.5 Finish the `track_started` payload handling: the nullish parsing of design.md D3, the malformed-payload log of D6 step 4, and the order-preserving emit chain. Verify in `src/events/playback.test.ts`:
  - "Track start with artists and album": `artist({ name: "Artist A" })`, `artist({ name: null })`, `album({ name: "Album B" })`
  - "Every track start is a separate event": two emits of the same `tl_track`; distinct `eventId`s, in order
  - "Malformed track start is dropped": spy on `process.stderr.write`; the logged line contains `track_playback_started`

  And in `src/events/extension.test.ts`:
  - "Subscribing while Mopidy is offline succeeds": the fake never goes online; `events/list` and a poll resolve without advancing timers past the 5 s connection wait; `fake.sent` is empty

## 3. `playback.state_changed`, listing and errors

- [x] 3.1 Add `playback.state_changed` to `playbackEventTypes`, with its D2 description, strict `inputSchema`, `payloadSchema`, the old-equals-new skip and `match`. Verify in `src/events/playback.test.ts`:
  - "State change delivered"
  - "Track change without a state change is not delivered"
  - "State changes filtered by new state": poll with `arguments: { newState: "stopped" }`, using the cursor from a first poll with the same arguments
  - "Track change while paused is delivered as Mopidy reports it": first poll `playback.track_started`, `playback.state_changed` without arguments and `playback.state_changed` with `{ newState: "playing" }`, each with `cursor: null`. Then emit the five events of design.md E5 in order with `eventPayload(...)` payloads: `track_playback_ended` (tlid 2051, `time_position: 403`), `playback_state_changed` `paused` to `playing`, `track_playback_started` (tlid 2052), `playback_state_changed` `playing` to `paused`, `track_playback_paused` (tlid 2052, `time_position: 0`). Poll each with its cursor and assert: exactly one `track_started` for tlid 2052; exactly `[{ oldState: "paused", newState: "playing" }, { oldState: "playing", newState: "paused" }]` in that order; exactly `[{ oldState: "paused", newState: "playing" }]` for the filtered subscription. No suppression or debouncing may be added to make this pass differently (lead decision, design.md D2).
  - "Invalid subscription arguments are rejected": code -32602; also `{ unknownKey: 1 }` for `playback.track_started` gives -32602
- [x] 3.2 Cover listing, toolsets, read-only mode and subscription errors, and document events. Verify in `src/events/extension.test.ts`:
  - "Event types listed with default configuration": assert names, `delivery`, `inputSchema.type === "object"`, the payload schema shape, no `nextCursor`, and that each description equals the D2 text word for word, including the revised sentences on a track change while paused (`track_started`: "It also fires when next or previous moves to another track while paused, although playback stays paused; check playback_get_status."; `state_changed`: "A track change while paused is reported as paused→playing immediately followed by playing→paused.")
  - "No events capability without the playback toolset": with `config = loadConfig(["--toolsets", "mixer"], {})`, build `deps = { client, config, events: createMopidyEvents(client, config)?.extension }` and connect a client pinned to 2026-07-28 with `connectModernClient`. Assert both that `getServerCapabilities()?.extensions?.["io.modelcontextprotocol/events"]` is `undefined` and that `events/list` rejects with code -32601. Checking only that `createMopidyEvents` returns `undefined` is not enough.
  - "Events available in read-only mode": `--read-only`
  - "Unknown event name": code -32023
  - "Webhook delivery is not offered": `events/subscribe` with `delivery: { mode: "webhook", url: "https://example.com/hook", secret: "whsec_" + base64 of 32 bytes }`; code -32026 and `data.feature === "deliveryMode"`
  - "Mopidy events without an event type are not delivered": open polls for both types first; stderr spy stays empty
  - "Event delivery sends no Mopidy requests": all 14 core event names from add-mopidy-events design E4 with valid payloads; `fake.sent` is empty

  Add a `## Events` section to `README.md` after `## Resources`, containing:
  - a table with the columns Event, Toolset, Arguments and Data, one row per event type
  - which clients get events: stdio and Streamable HTTP on protocol 2026-07-28 only
  - the delivery modes (poll and push), the 1000-event / 10-minute buffer, and that events during a Mopidy disconnect are lost
  - how to try it in Claude Code (`CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1`, link `https://code.claude.com/docs/en/mcp.md`)
  - that track names are untrusted text

  Verify it with a new case in `test/docs.test.ts`, "README events table lists exactly the registered event types with their toolset", which parses rows starting with ``| `playback.`` against `ALL_EVENT_TYPES`.

## 4. Poll limits and cursors

- [x] 4.1 Verify the poll bounds of design.md D9 with tests in `src/events/delivery.test.ts`:
  - "Poll returns at most maxEvents events"
  - "Cursor older than the buffer reports a gap": 1001 emits of `track_playback_started` with tlids 1 to 1001; the first event has tlid 2
  - "Cursor from a previous server process reports a gap": a cursor from one `createMopidyEvents` instance, polled on a second instance built from a fresh fake client; `events: []`, `truncated: true`, `hasMore: false`
  - "Cursor from a previous server process delivers held events on the next poll": the same, but the second instance's fake first emits track starts for tlid 1 and 2. The first poll gives `events: []`, `truncated: true`, `hasMore: true`; a second poll with the returned cursor gives tlid 1 and 2 with `truncated: false` (design.md E3, `emitBuffer.ts`)

  If a scenario fails because SDK 2.6.0 behaves differently from design.md E3, stop and update the spec and design. Do not weaken the test.

## 5. Push delivery

- [x] 5.1 Verify push over stdio in `src/events/delivery.test.ts`, using `openEventStream` and `collectEventNotifications`:
  - "Push stream is confirmed before events": `active` precedes `event`, with `heartbeatMs: 30000` and equal `_meta["io.modelcontextprotocol/subscriptionId"]`
  - "Quiet push stream sends heartbeats"
  - "Suggested heartbeat interval is clamped to 5 to 30 seconds": two streams with `heartbeatMs: 100` and `heartbeatMs: 120000`; their `active` notifications carry 5000 and 30000
  - "Cancelled push stream receives no further events": `cancel()` aborts the request, which sends `notifications/cancelled`
  - "Push stream resumed from a cursor replays missed events": take the `cursor` of the received `notifications/events/event`

  Implementation changes are expected to be none. If a test fails, fix the bridge, not the SDK behaviour.
- [x] 5.2 Verify fan-out and Mopidy reconnects in `src/events/delivery.test.ts`:
  - "Several push subscribers each receive the event": two `connectModernClient` connections sharing one `createMopidyEvents` result
  - "Subscriptions survive a Mopidy reconnect": `fake.goOnline()`, open the stream, `fake.goOffline()`, `fake.goOnline()`, then emit; assert exactly one `active` in total and no `error` or `terminated`

## 6. Streamable HTTP and process wiring

- [x] 6.1 Verify the HTTP transport in `test/http.test.ts`, using a `startHttp` server whose factory passes `events: createMopidyEvents(client, config)?.extension`:
  - "Events capability advertised over HTTP": a pinned client
  - "Legacy HTTP client is not offered events": the default client; `events/poll` via `client.request(...)` rejects with -32601
  - "Same event types on both transports": compare `events/list` over HTTP with `connectModernClient`
  - "HTTP push subscriber receives a track start": a pinned `Client` with `extensions: [new EventsClientExtension()]`, `subscribe({ name: "playback.track_started", delivery: "push" })`, then `fake.emitEvent(...)` and read one item from the async iterator with `vi.waitFor`; `cancel()` afterwards

  `src/transports/http.ts` is expected to stay unchanged (design.md D7).
- [x] 6.2 Wire `src/index.ts`: create `createMopidyEvents(client, config)`, pass `events` in the factory, and call `mopidyEvents?.close()` before the transport closes (design.md D7, D9). Verify with:
  - new case in `src/events/extension.test.ts`, "No events after shutdown": open a push stream over `connectModernClient`, emit `track_playback_started` for tlid 1 and wait with `vi.waitFor` until its `notifications/events/event` arrives (the control that shows the stream delivers). Then call `mopidyEvents.close()`, emit `track_playback_started` for tlid 2 **while the transport is still open**, and give it at least as long as the control needed to arrive: with real timers, an `events/list` round trip on the same connection after the emit, then a 50 ms wait. Assert that no `notifications/events/event` for tlid 2 arrived, and only then call the connection's `close()`. Emitting after the transport closed would pass even with a broken `close()`, so that order is not allowed
  - new case in `test/stdio.test.ts`, "spawned stdio server offers events to 2026-07-28 clients": a pinned client over the spawned process sees `extensions["io.modelcontextprotocol/events"]`, and `events/list` lists both types while Mopidy is unreachable
  - `test/lifecycle.test.ts` passing unchanged ("SIGTERM while idle", "stdin closed", "HTTP transport also shuts down on SIGTERM")

## 7. Smoke run against the dev Mopidy

- [ ] 7.1 Add `test/integration/events.test.ts` (run with `pnpm test:integration`, which is not part of `pnpm check`). Use only `file:///music`. Reuse the reset of `useServer()` from `test/integration/helpers.ts` before each test. For the events client, spawn `src/index.ts` over `StdioClientTransport` the way `helpers.ts` does, but with a `Client` pinned to `2026-07-28`. Keep in mind that `playback_pause` fails while stopped, and that `playback_next` while stopped emits nothing. Test names repeat these scenario titles, with this setup per step:
  - "Track start delivered with a compact track":
    1. poll `playback.track_started` with `cursor: null` (Mopidy is stopped with an empty tracklist after the reset)
    2. `tracklist_add` `file:///music/tone-440.wav`, then `playback_play`
    3. poll with the cursor from step 1 until an event arrives, within 2 s
    4. expect exactly one event whose `data.track` has `uri: "file:///music/tone-440.wav"`, `name: "tone-440.wav"`, a numeric `tlid` and `durationMs` 30185
  - "State changes filtered by new state":
    1. `tracklist_add` `file:///music/tone-440.wav`, then `playback_play` (playback must be playing before `playback_pause`)
    2. poll `playback.state_changed` with `arguments: { newState: "stopped" }` and `cursor: null`
    3. `playback_pause`, then `playback_play` (resumes), then `playback_stop`
    4. poll with the cursor from step 2, within 2 s; expect exactly one event, `{ oldState: "playing", newState: "stopped" }`
  - "Track change while paused is delivered as Mopidy reports it":
    1. `tracklist_add` `file:///music/tone-440.wav` and `file:///music/tone-523.wav`, then `playback_play`, then `playback_pause`
    2. poll `playback.track_started` and `playback.state_changed` (no arguments), each with `cursor: null`
    3. `playback_next` (allowed while paused; the first tone is not the last)
    4. poll both with their cursors, within 2 s; expect one `track_started` for the second tone's tlid, and exactly `paused` to `playing` then `playing` to `paused`
  - "Push stream is confirmed before events":
    1. `tracklist_add` `file:///music/tone-440.wav` and `file:///music/tone-523.wav`, then `playback_play` (`playback_next` needs a current track that is not the last)
    2. open `events/stream` for `playback.track_started` with `cursor: null`, and wait for `notifications/events/active`
    3. `playback_next`
    4. expect `active` first, then one `notifications/events/event` for the second tone's tlid with the same subscription ID; cancel the stream

  Before running, check Mopidy with `curl -s localhost:6680/mopidy/rpc -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"core.get_version"}'`. Start it with `docker compose -f dev/mopidy/compose.yaml up -d` only when that fails, and never with `--build` while it is running (ROADMAP D-G).

  Then do a manual HTTP check. Start `pnpm exec tsx src/index.ts --transport http --port 3999`. From a script kept outside the repo, use a pinned 2026-07-28 client with `EventsClientExtension` to subscribe to `playback.track_started` by push and to `playback.state_changed` by poll. Then, with the tools, `tracklist_add` `file:///music/tone-440.wav`, `playback_play` and `playback_stop`, and confirm a `track_started` for that tone on the push stream and `stopped->playing`, then `playing->stopped` on the poll. If a Claude Code that meets the design.md E2 requirements is available, also ask it to subscribe to `playback.track_started` and play a tone. Otherwise note in the PR that this check was skipped.

  Paste the integration output and the manual transcript into the PR. Afterwards, restore Mopidy: stopped, empty tracklist, options off, volume 100, unmuted, no playlists (`useServer()` already does this for the integration run). Finally:
  - re-read the README `## Events` section against the behaviour observed and fix any mismatch
  - confirm that the README tools and resources tables are unchanged, and that `test/docs.test.ts` passes

## Workflow follow-up

- Run `/code-review` (or the code-reviewer and verifier agents) against `mcp-events`, then archive with `openspec archive add-mcp-events` once `pnpm check` and `openspec validate --strict` pass.
- The lead updates the Wave 5 "MCP Events extension" row of `openspec/ROADMAP.md` from "spec approved; waiting for SDK 2.6.0 on npm" to its merged status. The scope text was already updated during the spec review (design.md D1).
