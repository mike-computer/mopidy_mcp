# Tasks

Rules for every task:

- Write or extend the named test first, run it, and see it fail. Then implement until it passes and `pnpm check` passes. Paste the command output as evidence.
- Test names contain the spec scenario titles they cover, verbatim. `test/spec-coverage.test.ts` enforces this once every box below is ticked.
- No task except 6.1 needs a live Mopidy. Tests use `FakeMopidy` through a real `MopidyClient` (`test/helpers/fake-client.ts`), and build models with `test/helpers/models.ts`. Tests that go through MCP use `test/helpers/connect.ts` (an in-memory 2025-era client), or an `InMemoryTransport` pair with `serveStdio(factory, { transport })`, or a real `startHttp` server on port 0.
- Tool tests keep `expect(fake.unexpectedCalls).toEqual([])` in their `afterEach`. Resource read tests do the same.
- Timing tests use `vi.useFakeTimers()` and `await vi.advanceTimersByTimeAsync(ms)`. `ResourceUpdates` uses the global `setTimeout` (design.md D6). `fake.goOnline()` makes `ResourceUpdates` notify every resource. A test that does not cover connection changes advances 250 ms after going online and clears what it collected before the scenario starts.
- File, export and helper names are fixed by design.md D14. Mopidy event names and payloads come from design.md E4, not from the mopidy.js types.
- No tool name, input, output or description changes. `test/__snapshots__/tools.json` must stay byte-identical; never run the tools snapshot with `-u`.

## 1. Mopidy events in the client layer

- [x] 1.1 In `test/helpers/fake-mopidy.ts`, add `emitEvent(name, data = {})`. It takes Mopidy's snake_case name and emits `("event", "event:<camelCase>", data)` and `("event:<camelCase>", data)`, like mopidy.js `_handleEvent` (design D4). This is groundwork, with no spec scenario. Verify with new cases in `test/helpers/fake-mopidy.test.ts`:
  - `emitEvent("track_playback_started", { tl_track })` reaches an `"event"` listener as `("event:trackPlaybackStarted", { tl_track })` and an `"event:trackPlaybackStarted"` listener as `({ tl_track })`
  - `emitEvent("tracklist_changed")` passes `{}`
- [x] 1.2 In `src/mopidy/client.ts`, add `MopidyEvent`, `onEvent(listener)` and `onConnectionChange(listener)`, each returning an unsubscribe function (design D4). This is groundwork for the `state-resources` update scenarios. Verify with new cases in `src/mopidy/client.test.ts`:
  - `fake.emitEvent("track_playback_started", data)` reaches an `onEvent` listener as `{ name: "track_playback_started", data }`, and the same holds for all 14 names of design E4 (the snake_case round trip)
  - a listener that throws is logged to stderr, and a second listener still gets the event
  - `onConnectionChange` receives `true` on every `goOnline()`, and `false` only on a `goOffline()` that follows an online period; three `goOffline()` calls while offline produce no further `false`
  - after an unsubscribe, and after `client.close()`, listeners get nothing

  `pnpm depcruise` must pass (only `src/mopidy/**` touches mopidy.js).

## 2. Shared readers

- [x] 2.1 Export `readPlaybackStatus` and `playbackStatusOutput` from `src/tools/playback.ts`, and `readMixerState` and `mixerStateOutput` from `src/tools/mixer.ts`. Rename the private `readStatus` / `readState` / `stateOutput`, and keep the tools calling them (design D2). This is groundwork, with no spec scenario. Verify with new cases:
  - `src/tools/playback.test.ts`: "readPlaybackStatus returns the playback_get_status result", where both give the same object for a scripted playing state
  - `src/tools/mixer.test.ts`: "readMixerState returns the mixer_get_state result"
  - every existing playback and mixer test passes unchanged, and `test/tools-snapshot.test.ts` passes without `-u`
- [ ] 2.2 In `src/tools/tracklist.ts`, move the `tracklist_list` handler body into exported `readTracklistPage(client, { limit, offset })` and export `tracklistPageOutput` and `TRACKLIST_PAGE = { defaultLimit: 50, maxLimit: 200 }`, which `pageInput` now uses. In `src/tools/playlists.ts`, do the same for `playlists_list` with `readPlaylistsPage`, `playlistsPageOutput` and `PLAYLISTS_PAGE` (the renamed `PAGE`). See design D2. This is groundwork, with no spec scenario. Verify with:
  - "readTracklistPage returns the tracklist_list result" in `src/tools/tracklist.test.ts`
  - "readPlaylistsPage returns the playlists_list result" in `src/tools/playlists.test.ts`
  - every existing tracklist and playlists test, and the unchanged tools snapshot

## 3. State resources (read side)

- [ ] 3.1 Add `src/resources/registry.ts` (`defineResource`, `selectResources`, `registerResources`, `StateResource`, `MopidyEventName`, `ResourceDeps`) and `src/resources/state.ts` with `stateResources` holding only `mopidy://mixer` (design D1, D3). In `src/server.ts`, add `ALL_RESOURCES` and the resource part of `createServer` steps 2-4 of design D7, without `attachStdioSubscriptions` yet. Widen the dependency-cruiser rule `tools-are-transport-agnostic` to `^src/(tools|resources)/` (design D12). Create `src/resources/state.test.ts` with the `unexpectedCalls` `afterEach`. Its tests read through `connectClient(createServer(...))` and cover these state-resources scenarios:
  - "Mixer resource matches mixer_get_state": assert the content's `uri` and `mimeType` and the parsed text
  - "Mixer resource with unknown state"
  - "Resource read while Mopidy is offline": fake timers past the 5 s wait; assert code -32603 and that `fake.sent` stays empty
  - "Resource read when Mopidy rejects a request": `fake.failOn("core.mixer.get_volume", "Application error", { type: "ValidationError", message: "Mixer failed", traceback: "Traceback …" })`
  - "Unknown resource URI": code -32602 and `fake.sent` empty
  - "Resource list declared static": `client.getServerCapabilities().resources.listChanged === false`
- [ ] 3.2 Add `mopidy://playback`, `mopidy://tracklist` and `mopidy://playlists` to `stateResources`, using the D2 readers with `{ limit: X_PAGE.defaultLimit, offset: 0 }`, and the descriptions of design D1. Verify in `src/resources/state.test.ts`. Each parity test compares the parsed resource text with `callTool(...).structuredContent` for the same scripted state:
  - "Playback resource matches playback_get_status"
  - "Tracklist resource is the first page of tracklist_list": 120 scripted entries; assert the `slice` params `{ start: 0, end: 50 }`
  - "Empty tracklist resource"
  - "Playlists resource matches playlists_list"
  - "Resources listed with default configuration"
  - "Unexpected error during a resource read": `fake.respond("core.mixer.get_mute", "yes")`; assert the message does not contain `yes` or `ZodError`, stderr has the stack, and a following read of `mopidy://playback` succeeds
- [ ] 3.3 Cover toolsets and read-only mode, and document the resources. Verify with:
  - `src/resources/state.test.ts`: "Restricting toolsets restricts resources" (`loadConfig(["--toolsets", "mixer"], {})`), "No resources capability without a resource toolset" (`--toolsets library`), "Resources available in read-only mode"
  - new `test/resources-snapshot.test.ts`, which commits the `resources/list` output to `test/__snapshots__/resources.json` the way `test/tools-snapshot.test.ts` does for tools
  - a new case in `test/docs.test.ts`, "README resources table lists exactly the registered resources with their toolset", that parses a new `## Resources` section in `README.md`. Add that section: a table of URI, toolset and content ("same as `<tool>`"), and one sentence that resources are read-only and follow `--toolsets`.

## 4. Update notifications (`ResourceUpdates`)

All tests live in `src/resources/updates.test.ts`. A listener registered with `updates.subscribe` stands in for "a client subscribed to" the resources. Delivery to real MCP clients is covered in group 5. Build `ResourceUpdates` from `selectResources(ALL_RESOURCES, config)`.

- [ ] 4.1 Add `src/resources/updates.ts` with `ResourceUpdates` and `UPDATE_WINDOW_MS`: event → URI routing from each resource's `updatedBy`, and the 250 ms coalescing of design D6. For this task, `updatedBy` is set only for `seeked` on playback. Verify with tests for state-resources:
  - "A burst of Mopidy events sends one notification per resource": assert the notification time with `Date.now()` under fake timers
  - "Rapid seeks are rate-limited": events at 0, 50, …, 950 ms; notifications at exactly 250, 500, 750 and 1000 ms
  - "Seek notifies only the playback resource"
- [ ] 4.2 Fill in `updatedBy` for all four resources per the design D1/D5 table. Verify with tests for state-resources:
  - "Stream title change notifies the playback resource"
  - "Playback position advancing sends no notification": playing state, 10 s of fake time, no events
  - "Track change notifies the playback and tracklist resources": the three events within 5 ms, using payload shapes from E4
  - "Tracklist edit notifies the tracklist and playback resources"
  - "Options change notifies only the tracklist resource"
  - "Volume change notifies the mixer resource"
  - "Playlist change notifies only the playlists resource"
  - "Unknown Mopidy event is ignored": also assert nothing on stderr
  - "Events of a disabled toolset send no notification": `--toolsets mixer`
  - "Events cause no Mopidy requests": all 14 events, then 250 ms; `fake.sent` is empty
- [ ] 4.3 Add value deduplication for `volume_changed` / `mute_changed`, notification on connection changes via `client.onConnectionChange`, and `close()` (design D5, D6, D9). Verify with tests for state-resources:
  - "Repeated volume event sends no notification"
  - "Mixer value memory is reset by a reconnect"
  - "Reconnect notifies every resource"
  - "Connection loss notifies every resource"
  - "Failed reconnect attempts send no further notifications": `fake.goOffline()` three times while offline
  - "No notification after shutdown": `close()` 100 ms after a `seeked`, then `vi.getTimerCount()` is 0 and the listener got nothing after 1 s

  Also verify, without a scenario, that a listener that throws is logged and does not stop the other listeners.

## 5. Delivery per transport and era

- [ ] 5.1 Add `src/resources/subscriptions.ts` (`attachStdioSubscriptions`) and call it from `createServer` (design D7 steps 3-5). Add `test/helpers/resource-updates.ts` with `collectUpdates(client)`. Verify in new `src/resources/subscriptions.test.ts`. It uses `connectClient(createServer({ client, config, resourceUpdates }))`, which is a 2025-era client on the default stdio config. Tests for state-resources:
  - "Subscribed stdio client receives updates": also assert `getServerCapabilities().resources.subscribe === true`
  - "Unsubscribed resource is not notified"
  - "Subscribing to an unknown resource fails"

  Also verify, without a scenario, that after `client.close()` a further event triggers no `sendResourceUpdated` on the closed instance and nothing is logged as an error.
- [ ] 5.2 Change the factory type in `src/transports/stdio.ts` to `(context: McpRequestContext) => McpServer`, and pass the context through to `createServer` (design D7). Verify in `src/resources/subscriptions.test.ts` with state-resources "Listening stdio client receives updates". Use `serveStdio((context) => createServer(deps, context), { transport })` over an `InMemoryTransport` pair, and a `Client` with `versionNegotiation: { mode: { pin: "2026-07-28" } }` that calls `listen({ resourceSubscriptions: ["mopidy://mixer"] })`. Assert that `honoredFilter` lists the URI and that the notification's `_meta["io.modelcontextprotocol/subscriptionId"]` is set.
- [ ] 5.3 Change the factory type of `startHttp` in `src/transports/http.ts` to `(context: McpRequestContext) => McpServer`, the same as stdio, and pass the context through to `createServer` (without it, HTTP instances never get `era: "modern"` and the SDK drops `resourceSubscriptions`). Add the optional `updates` argument to `startHttp`, wired to `mcpHandler.notify.resourceUpdated` and released in `close()`. Make the capability era-aware: `subscribe` only for `context.era === "modern"` (design D7). Verify with new cases in `test/http.test.ts` for state-resources:
  - "Listening HTTP client receives updates": a pinned `Client` over `StreamableHTTPClientTransport`; `fake.emitEvent("volume_changed", { volume: 40 })` and `fake.emitEvent("seeked", { time_position: 1 })`; wait with `vi.waitFor`; only the mixer URI arrives
  - "Legacy HTTP client is not offered subscriptions": the default (2025) client; no `subscribe: true`, `subscribeResource` rejects with -32601, and `readResource("mopidy://mixer")` succeeds
  - "Same resource list on both transports": compare with an in-memory client, as "Same tool list on both transports" does
- [ ] 5.4 Wire `src/index.ts`: `selectResources`, then `new ResourceUpdates(...)` only when non-empty, the context-aware factory, `startHttp(factory, config, resourceUpdates)`, and `resourceUpdates?.close()` first on shutdown (design D7). Add a README paragraph under `## Resources` saying which transports and protocol eras get update notifications, using the design D7 table in plain words. Verify with:
  - a new case in `test/stdio.test.ts`, "spawned stdio server declares resource subscriptions": a raw `initialize` over the spawned process reports `resources: { listChanged: false, subscribe: true }`, and `resources/list` returns the four URIs while Mopidy is unreachable
  - `test/lifecycle.test.ts` passing unchanged ("SIGTERM while idle", "stdin closed", "HTTP transport also shuts down on SIGTERM")

## 6. Smoke run against the dev Mopidy

- [ ] 6.1 Add `test/integration/resources.test.ts` (run with `pnpm test:integration`, which is not part of `pnpm check`). It uses only `file:///music`, and its test names repeat these scenario titles:
  - "Playback resource matches playback_get_status": while a tone plays, read `mopidy://playback` and call `playback_get_status`. Compare every field except `positionMs` exactly, and allow `positionMs` to differ by at most 1500 ms (the two reads happen at different times)
  - "Subscribed stdio client receives updates": use `useServer()` from `helpers.ts` (the spawned server over `StdioClientTransport`, which resets Mopidy before and after each test) and its `client`; subscribe to all four resources. The `beforeEach` reset changes Mopidy state, and its notifications can arrive after subscribing, so wait about 400 ms after subscribing and clear what was collected. Then call `tracklist_add`, `playback_play`, `playback_seek`, `mixer_set_state` (a volume different from the current one), `tracklist_set_options` with a value that actually changes (for example `repeat: true`; setting an option to its current value emits no event) and `playlists_create` (name from `playlistName("events")`, which the reset deletes). Expect at least one notification for each resource within 2 s of the matching call, and at most 2 notifications per resource per action (a count bound, not a spacing check on arrival times)

  Before running, check Mopidy with `curl -s localhost:6680/mopidy/rpc -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"core.get_version"}'`. Start it with `docker compose -f dev/mopidy/compose.yaml up -d` only when that fails, and never with `--build` while it is running (ROADMAP D-G).

  Then do a manual HTTP check. Start `pnpm exec tsx src/index.ts --transport http --port 3999`, open `subscriptions/listen` from a pinned 2026-07-28 SDK client script kept outside the repo, change the volume with `mixer_set_state`, and confirm the `notifications/resources/updated` for `mopidy://mixer`.

  Paste the integration output and the manual transcript into the PR. After the manual check, restore the tracklist, options and volume; `useServer()` already does this for the integration run. Finally, re-read the README `## Resources` section against the behaviour observed and fix any mismatch.

## Workflow follow-up

- Run `/code-review` (or the code-reviewer and verifier agents) against `state-resources`, then archive with `openspec archive add-mopidy-events` once `pnpm check` and `openspec validate --strict` pass.
- The MCP Events extension follows as its own change (`openspec/ROADMAP.md` Wave 5).
