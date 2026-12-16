# Tasks

Rules for every task:
- Implementation starts only after `add-tracklist-tools` is merged into `main` (D-F). `add-library-tools` is merged and archived.
- Write or extend the named test first, run it, and see it fail. Then implement until it passes and `pnpm check` passes. Paste the output as evidence.
- Test names contain the spec scenario titles they cover, verbatim (`test/spec-coverage.test.ts` enforces this). Scenarios are from `specs/playback/spec.md`.
- No task except 4.2 needs a live Mopidy.
  - Tests use `FakeMopidy` through a real `MopidyClient` (`createFakeClient` in `test/helpers/fake-client.ts`).
  - Tool tests call the tools through an in-memory MCP client (`connectClient` in `test/helpers/connect.ts`) against `createServer`.
  - Waits and timeouts use `vi.useFakeTimers()` with `vi.advanceTimersByTimeAsync()`.
  - Tests that check "exactly one" command use `fake.hangOn(<that method>)` or `fake.failOn(<that method>, ...)`, never `hangNext` / `failNext`, because each command is preceded by a precondition read (design.md, "Additions to the shared conventions").
- Shared files and helper names are fixed by library S1-S7, by `add-tracklist-tools` design.md D10 (D-A, D-C), and by this change's design.md, sections D10, D11 and "Additions to the shared conventions". Extend the shared files and do not create parallel helpers. Do not add anything to `src/mopidy/errors.ts`.
- Before using a library API, confirm it in the installed `node_modules/**/*.d.ts` or source. Mopidy result shapes come from design.md Context, not from the mopidy.js types.

## 1. Groundwork on the shared layer

- [x] 1.1 Confirm the prerequisites: `add-tracklist-tools` is merged into `main`, and this branch is rebased onto it. Verify that these exist with these names; if any differs, stop and update design.md before continuing:
  - from library S1-S7: `src/mopidy/models.ts`, `controller()` in `src/mopidy/lib.ts`, `formatTlTrack` / `tlTrackOutput` in `src/tools/format.ts`, `pageInput` / `paginate` in `src/tools/pagination.ts`, `MopidyUnsupportedError`, and `respond` / `calls` / `unexpectedCalls` / `releaseHung` on `test/helpers/fake-mopidy.ts`
  - from tracklist D10: `MopidyPreconditionError`, `emptyTracklistError(operation)` and `notInTracklistError(operation, items)` in `src/mopidy/errors.ts`; `tracklistApi` with `getLength()` and `index(tlid?)`; `playbackApi` with `getCurrentTlTrack()` only; the fake's `tracklist` and `playback` objects and `failOn`
  - the `server-runtime` main spec contains "Precondition errors name the operation, the reason and a next step"
  - the tool names `tracklist_add`, `tracklist_list`, `tracklist_remove` and `tracklist_set_options`
- [x] 1.2 Extend `test/helpers/fake-mopidy.ts` per design.md "Additions to the shared conventions": add 9 methods to the existing `playback` object, `getNextTlid` / `getPreviousTlid` to the existing `tracklist` object, a new `history` object (`getHistory`), and `hangOn(method)`. Each method routes through `request` under its Mopidy name and records its params. Verify with new cases in `test/helpers/fake-mopidy.test.ts`:
  - `fake.playback.seek({ time_position: 1000 })` returns the scripted answer and is recorded in `calls` as `{ method: "core.playback.seek", params: { time_position: 1000 } }`
  - an unscripted `core.history.get_history` lands in `unexpectedCalls`
  - "hangOn hangs only the named method": with `core.playback.get_state` and `core.playback.play` scripted and `hangOn("core.playback.play")`, a `get_state` call is answered, the next `play` call stays pending (`pendingCount` 1) and is recorded in `calls`, `releaseHung` resolves it with the scripted answer, and a second `play` is answered at once
  - "goOffline rejects a call hung by hangOn" with `ConnectionError`
  - "hangOn while offline keeps the hang queued": the offline call rejects with `ConnectionError`, and after `goOnline` the next call of that method hangs
  - "failOn takes precedence over hangOn" for the same method
- [x] 1.3 Add `PlaybackStateModel` and `HistoryEntryModel` to `src/mopidy/models.ts`. Extend `playbackApi` in `src/mopidy/playback.ts` and `tracklistApi` in `src/mopidy/tracklist.ts`, and add `src/mopidy/history.ts` (`historyApi`), as design.md D10 lists. Existing methods stay unchanged. Verify with new cases in the existing `src/mopidy/playback.test.ts` and `src/mopidy/tracklist.test.ts`, and with a new `src/mopidy/history.test.ts`. They check the Mopidy method name and params the fake records for every added façade method:
  - `play()` sends `{}`, and `play(6)` sends `{ tlid: 6 }`
  - `seek(10000)` sends `{ time_position: 10000 }`
  - `pause()`, `stop()`, `next()`, `previous()`, `getState()`, `getTimePosition()` and `getStreamTitle()` send their `core.playback.*` method without params
  - `getNextTlid()` and `getPreviousTlid()` send `core.tracklist.get_next_tlid` / `get_previous_tlid` without params
  - `getHistory()` passes the `[timestamp, Ref]` tuples through unchanged

  `pnpm depcruise` must pass (only `src/mopidy/**` imports `mopidy`).

## 2. Status, play, pause and stop

All tool tests live in `src/tools/playback.test.ts`. Task 2.1 creates the file with an `afterEach` that asserts `expect(fake.unexpectedCalls).toEqual([])` (library S7), and with the `scriptStatus` helper (design.md "Additions to the shared conventions"). Every test scripts each Mopidy method it expects.

- [x] 2.1 Add `src/tools/playback.ts` with `playbackStatusOutput`, `formatStatus`, `readStatus` and `playback_get_status` (design.md D2). Export `playbackTools` and add it to `ALL_TOOLS` in `src/server.ts`. Verify with tests for "Status while a track is playing" (`toStrictEqual` on `structuredContent`), "Status with nothing selected", "Status includes the stream title" and "Status while Mopidy is offline" (fake timers past the 5 s wait).
- [x] 2.2 Add `waitForStatus` (D4), `describeStatus` and `playFailedError` (D11, E3), and `playback_play` without `tlid` (D3). Verify with tests for:
  - "Play starts playback when stopped": `calls` shows `core.playback.play` with `{}`
  - "Play resumes when paused"
  - "Play while already playing does not restart": no `core.playback.play` in `calls`
  - "Play on an empty tracklist": the text is exactly `Cannot play: the tracklist is empty. Add tracks with tracklist_add first.`, and no play command
  - "Resume that does not start playback": state answers `paused` with no track throughout, timers advanced by 3000 ms, the text contains `start playback` and `playback_stop`
  - "Play while Mopidy is offline"
  - "Play that times out is not retried": `hangOn("core.playback.play")`, `callTimeoutMs` elapsed with fake timers, exactly one `core.playback.play` in `calls`
- [x] 2.3 Add the `tlid` path of `playback_play` up to the done condition (D3 steps 1-4, error E2). Verify with tests for:
  - "Play a track by tlid": `calls` shows `core.tracklist.index` with `{ tlid: 6 }` and `core.playback.play` with `{ tlid: 6 }`
  - "Play the current track by tlid restarts it": `get_current_tl_track` answers tlid 6 before and after the command, and the result has no `isError`
  - "Invalid tlid is rejected before Mopidy is called": `calls` stays empty
  - "Play an unknown tlid": `core.tracklist.index` with `{ tlid: 999 }` answers `null`, the text contains `no tracklist entry matches tlid 999` and `tracklist_list`, and no play command is sent
  - "Play waits for a slow stream to start": the status answers change on the third read, and the timers advance by 500 ms
- [x] 2.4 Add the outcomes after the wait for the `tlid` path (D3 step 5, E3). Script `get_current_tl_track` with a function that answers the "before" track on the pre-read and the later tracks after the play command. Verify with tests for:
  - "Play that does not start playback": stays `stopped` with tlid 8 selected, timers advanced by 3000 ms; the text contains `tlid 9`, `did not start`, `playback_get_status`, `playback_stop` and `playback_play`
  - "Play of an unplayable track while another track plays": before tlid 24 `playing`; after the command `playing` tlid 24 at 0 throughout; the text contains `tlid 25`, `did not start` and `playback_stop`; exactly one `core.playback.play` in `calls`
  - "Play skips an unplayable track": before tlid 8 `stopped`; after the command `playing` tlid 10; no `isError`
- [x] 2.5 Add `playback_pause` and `playback_stop` (D5, errors E4 and U3), with the consume caveat in the stop description (D5 draft). Verify with tests for:
  - "Pause a playing track"
  - "Pause when already paused": no `core.playback.pause` in `calls`
  - "Pause when stopped": no pause command
  - "Backend does not pause"
  - "Stop keeps the current track selected"
  - "Stop in consume mode removes the stopped track": `get_current_tl_track` answers tlid 24 before the stop and `null` after it; `toStrictEqual` on `{ state: "stopped", positionMs: 0 }`

## 3. Skip, seek, history and tool list

- [x] 3.1 Add `playback_next` and `playback_previous` up to the done condition (D6 steps 1-4, errors E5-E7), with the consume caveat in the next description (D6 draft). Verify with tests for:
  - "Next track"
  - "Next at the end of the tracklist with repeat off": no `core.playback.next` in `calls`
  - "Next at the end of the tracklist with repeat on"
  - "Next with no current track"
  - "Previous at the start of the tracklist with repeat off"
  - "Previous restarts the current track when Mopidy reports it as previous"
  - "Next when the connection drops mid-call": `hangOn("core.playback.next")`, then `goOffline` once the next command is pending; assert the connection-lost message and exactly one `core.playback.next` in `calls`
- [x] 3.2 Add the outcomes after the wait for next and previous (D6 step 5, `skipFailedError`, E10). Verify with tests for:
  - "Next skips an unplayable track": no `isError`, track tlid 12
  - "Next onto an unplayable last track": `stopped` with no track after the command, timers advanced by 3000 ms; the text contains `tlid 25`, `stopped`, `tracklist_list` and `playback_play`; exactly one `core.playback.next` in `calls`
  - "Previous onto an unplayable first track": the text contains `tlid 30`, `tracklist_list` and `playback_play`; exactly one `core.playback.previous` in `calls`
- [x] 3.3 Add `playback_seek` (D7, errors E8, E9, U1 and U2). Verify with tests for:
  - "Seek within the current track": `calls` shows `{ time_position: 10000 }`
  - "Seek while paused"
  - "Negative seek position is rejected before Mopidy is called"
  - "Seek while stopped": no `core.playback.seek` in `calls`
  - "Seek beyond the track length": the text contains `30185` and `playback_next`, and there is no seek command
  - "Seek in a track without a known duration": also add a case with `length: 0`, which must not send a seek command either
  - "Backend rejects the seek"
- [x] 3.4 Add `playback_get_history` (D8) using `pageInput({ defaultLimit: 50, maxLimit: 200 })` and `paginate` (library S4). Verify with tests for "History lists recently played tracks newest first" (`toStrictEqual`), "History is paginated" and "Empty history". Add a case in which a `Ref.name` of `""` gives an entry without a `name` key.
- [x] 3.5 Verify the tool list with protocol tests in `src/tools/playback.test.ts`:
  - "Playback read tools available in read-only mode" (read-only config)
  - "Playback tool annotations": compare the listed `annotations` of all eight tools with the design.md D9 table
  - "Play, stop and next descriptions warn about consume mode"

  Check that `test/invariants.test.ts` passes unchanged with the new tools, including "every tool name starts with its toolset (controller)". Update `test/__snapshots__/tools.json` with `pnpm vitest run --project unit test/tools-snapshot.test.ts -u` and review the diff: eight new `playback_*` tools, and the existing tools unchanged.

## 4. Documentation and smoke run

- [x] 4.1 Update `README.md`: the status line, and the Tools table with one row per playback tool (toolset `playback`, read-only `yes` only for `playback_get_status` and `playback_get_history`, one-line description each). Verify that `pnpm check` passes, including `test/docs.test.ts`.
- [x] 4.2 Smoke run against the dev Mopidy. **Required**: the dev Mopidy is available, so this task is not optional and must not be ticked without recorded results. It is not part of `pnpm check`. Other agents share the server: keep mutations few and short, leave every entry you did not add in place, and restore the state at the end.
  1. **Start (D-G)**: `curl -s localhost:6680/mopidy/rpc -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"core.get_version"}'`. Only if that fails (Mopidy is down), start it with `docker compose -f dev/mopidy/compose.yaml up -d --build`. Never run `up --build` while Mopidy answers. Then `pnpm inspect`.
  2. **Record the initial state** with `tracklist_list` and `playback_get_status`: the tlids in order, the length, the version, the four options, the playback state and the current tlid. Do not assume the tracklist is empty. If consume, repeat, random or single is on, or another client is playing, stop and record that instead of continuing: the expectations below assume all options off and no other playback.
  3. **Add two tones** with `tracklist_add` (`file:///music/tone-440.wav`, `file:///music/tone-523.wav`). They are appended, so A (tone-440) and B (tone-523) are the last two entries. Record their tlids. Each tone lasts about 30 s and Mopidy advances on its own when one ends, so run the next steps quickly; if A ends early, call `playback_play` with A's tlid again and continue.
  4. Call these tools in order and record each result:
     - `playback_play` with `tlid: A` (expect `playing`, tlid A). Always play by tlid, never without one, so no other agent's entry starts.
     - `playback_play` without `tlid` (expect no restart: `positionMs` keeps growing)
     - `playback_pause` twice (the second is a no-op), then `playback_play` (resumes)
     - `playback_seek` with `positionMs: 10000`, then with `999999` (expect the duration error)
     - `playback_next` (expect tlid B), then `playback_next` again (expect the end-of-tracklist error, still playing B). If another client appended entries after B in the meantime, record that and skip the second call.
     - `playback_previous` (expect tlid A). Call `playback_previous` again only if A is at position 0 (the tracklist was empty in step 2), and expect the start error. Otherwise skip it: it would start another agent's entry.
     - `playback_play` with `tlid: 999` (expect the unknown-tlid error, still playing A)
     - `playback_stop` (expect `stopped`, tlid A still selected, because consume is off), then `playback_seek` with `positionMs: 1000` (expect the stopped error), then `playback_pause` (expect the stopped error)
  5. **Unplayable track** (design.md P17, P18): add `youtube:video:zzzzzzzzzzz` with `tracklist_add` as entry C (appended after B). Check with `tracklist_list` that C is the last entry; if another client appended entries after it, record that and skip this step, because Mopidy would move on to their entry.
     - `playback_play` with `tlid: A`, then `playback_play` with `tlid: C` (expect the play-failed error naming tlid C and `playback_stop`, after about 3 s). `playback_get_status` should show `playing` tlid A with a frozen `positionMs`.
     - `playback_stop`, then `playback_play` with `tlid: B` (expect `playing` tlid B), then `playback_next` (expect the error naming tlid C, and status `stopped` with no track).
  6. **YouTube**: find one video with `library_search`, add it with `tracklist_add` as D, call `playback_play` with `tlid: D`, and record how long it takes and that the result is `playing` (D4). Then call `playback_stop`.
  7. `playback_get_history` with `limit: 3`.
  8. **Restore**: `tracklist_remove` with exactly the tlids A, B, C and D (never empty criteria; the façade guard refuses them, `add-tracklist-tools` R6). Check with `tracklist_list` and `playback_get_status` that the entries and options equal those recorded in step 2 and that playback is stopped. The version is higher; that is expected.

  Record each call and its result in the PR description.
- [x] 4.3 Run `openspec validate add-playback-tools --strict` and `pnpm check`. Verify that both pass, and paste their output into the PR description.

## 5. Review fixes (PR #18)

- [x] 5.1 Add an optional `{ timeoutMs }` override to `MopidyClient.call` (design.md "Additions to the shared conventions"). Without it the behaviour is unchanged. Verify in `src/mopidy/client.test.ts` that the override replaces the call timeout for that request only.
- [x] 5.2 Send the play, next and previous commands with `Math.max(config.callTimeoutMs, 45_000)`, and map a command `MopidyTimeoutError` to T1 (design.md P3, D11). Verify with tests for "Play command slower than the call timeout", "Play command that times out on a slow stream" and "Play that times out is not retried" (now after the command timeout), plus a next command timeout.
- [ ] 5.3 Fail a skip that leaves the old track current with E11 (design.md D6 step 5). Verify with a test for "Next while the old track stays current".
- [ ] 5.4 Say "if it was playing or paused" in the `playback_next` consume caveat (design.md D6, D9), and update `test/__snapshots__/tools.json` through its update path.
- [ ] 5.5 Run `openspec validate add-playback-tools --strict` and `pnpm check`.

## Workflow follow-up

- Review the diff against the specs (`/code-review` or the code-reviewer subagent), then `openspec verify` if available.
- Archive with `openspec archive add-playback-tools` after review, and after `add-tracklist-tools` has been archived, so the main specs already hold the conventions and tools this change relies on.
