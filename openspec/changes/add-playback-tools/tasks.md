# Tasks

Rules for every task:
- Write or extend the named test first, run it, and see it fail. Then implement until it passes and `pnpm check` passes.
- Test names contain the spec scenario titles they cover, verbatim (`test/spec-coverage.test.ts` enforces this).
- No task except 4.2 needs a live Mopidy.
  - Tests use `FakeMopidy` through a real `MopidyClient` (`createFakeClient` in `test/helpers/fake-client.ts`).
  - Tool tests call the tools through an in-memory MCP client (`connectClient` in `test/helpers/connect.ts`) against `createServer`.
  - Waits and timeouts use `vi.useFakeTimers()` with `vi.advanceTimersByTimeAsync()`.
- Shared files and helper names are fixed by `add-library-tools` design.md S1-S7, by `add-tracklist-tools` design.md D10, and by this change's design.md, sections D10 and "Additions to the shared conventions". Extend the shared files and do not create parallel helpers.
- Mopidy result shapes come from design.md Context, not from the mopidy.js types.

## 1. Groundwork on the shared layer

- [ ] 1.1 Confirm the prerequisites: `add-library-tools` and `add-tracklist-tools` are both merged into `main`, and this branch is rebased onto it. Verify that these exist with the names their designs give; if any differs, stop and update design.md before continuing:
  - from library S1-S7: `src/mopidy/models.ts`, `controller()` in `src/mopidy/lib.ts`, `formatTlTrack` / `tlTrackOutput` in `src/tools/format.ts`, `pageInput` / `paginate` in `src/tools/pagination.ts`, `MopidyUnsupportedError`, and `respond` / `unexpectedCalls` on `test/helpers/fake-mopidy.ts`
  - from tracklist D10: `MopidyNotInTracklistError`, `tracklistApi` with `getLength()` and `index(tlid?)`, `playbackApi` with `getCurrentTlid()`, and the fake's `tracklist` and `playback` objects
  - the tool names `tracklist_add`, `tracklist_list` and `tracklist_set_options`
- [ ] 1.2 Add `MopidyStateError(operation, reason, nextStep)` to `src/mopidy/errors.ts` (design.md D11). Verify with a test in `src/mopidy/errors.test.ts` that `toErrorResult(new MopidyStateError("play", "the tracklist is empty", "Add tracks first."))` gives `isError: true` with the text `Cannot play: the tracklist is empty. Add tracks first.`, and that it is an instance of `MopidyError`.
- [ ] 1.3 Extend `test/helpers/fake-mopidy.ts` per "Additions to the shared conventions" (S7): add 10 methods to the existing `playback` object and `getNextTlid` / `getPreviousTlid` to the existing `tracklist` object, and add a new `history` object (`getHistory`). Each method routes through `invoke` under its Mopidy name and records its params. Verify with new cases in `test/helpers/fake-mopidy.test.ts`:
  - `fake.playback.seek({ time_position: 1000 })` returns the scripted answer and is recorded in `calls` as `{ method: "core.playback.seek", params: { time_position: 1000 } }`
  - an unscripted `core.history.get_history` lands in `unexpectedCalls`
  - `hangNext` applies to `fake.playback.play`
- [ ] 1.4 Add `PlaybackStateModel` and `HistoryEntryModel` to `src/mopidy/models.ts`. Extend `playbackApi` in `src/mopidy/playback.ts` and `tracklistApi` in `src/mopidy/tracklist.ts`, and add `src/mopidy/history.ts` (`historyApi`), as design.md D10 lists. Existing methods stay unchanged. Verify with new cases in the existing `src/mopidy/playback.test.ts` and `src/mopidy/tracklist.test.ts`, and with a new `src/mopidy/history.test.ts`. They check the Mopidy method name and params the fake records for every added façade method:
  - `play()` sends `{}`, and `play(6)` sends `{ tlid: 6 }`
  - `seek(10000)` sends `{ time_position: 10000 }`
  - `getNextTlid()` and `getPreviousTlid()` send `core.tracklist.get_next_tlid` / `get_previous_tlid` without params
  - `getHistory()` passes the `[timestamp, Ref]` tuples through unchanged

  `pnpm depcruise` must pass (only `src/mopidy/**` imports `mopidy`).

## 2. Status, play, pause and stop

All tool tests live in `src/tools/playback.test.ts`. Task 2.1 creates the file with an `afterEach` that asserts `expect(fake.unexpectedCalls).toEqual([])` (S7), and with the `scriptStatus` helper (design.md "Additions to the shared conventions"). Every test scripts each Mopidy method it expects.

- [ ] 2.1 Add `src/tools/playback.ts` with `playbackStatusOutput`, `formatStatus`, `readStatus` and `playback_get_status` (design.md D2). Export `playbackTools` and add it to `ALL_TOOLS` in `src/server.ts`. Verify with tests for playback "Status while a track is playing" (`toStrictEqual` on `structuredContent`), "Status with nothing selected", "Status includes the stream title" and "Status while Mopidy is offline" (fake timers past the 5 s wait).
- [ ] 2.2 Add `waitForStatus` (D4) and `playback_play` without `tlid` (D3). Verify with tests for:
  - "Play starts playback when stopped": `calls` shows `core.playback.play` with `{}`
  - "Play resumes when paused"
  - "Play while already playing does not restart": no `core.playback.play` in `calls`
  - "Play on an empty tracklist": no play command
  - "Play while Mopidy is offline"
  - "Play that times out is not retried": `hangNext` on the play command, `callTimeoutMs` elapsed with fake timers, exactly one `core.playback.play` in `calls`
- [ ] 2.3 Add the `tlid` path of `playback_play` and the outcomes after the wait (D3, D4, errors E2 and E3). Verify with tests for:
  - "Play a track by tlid"
  - "Invalid tlid is rejected before Mopidy is called": `calls` stays empty
  - "Play an unknown tlid": `core.tracklist.index` with `{ tlid: 999 }` answers `null`, the message contains `tlid 999` and `tracklist_list`, and no play command is sent
  - "Play waits for a slow stream to start": the status answers change on the third read, and the timers advance by 500 ms
  - "Play that does not start playback": timers advanced by 3000 ms, then `isError` naming `playback_get_status`
  - "Play skips an unplayable track"
- [ ] 2.4 Add `playback_pause` and `playback_stop` (D5, errors E4 and U3). Verify with tests for "Pause a playing track", "Pause when already paused" (no `core.playback.pause` in `calls`), "Pause when stopped" (no pause command), "Backend does not pause" and "Stop keeps the current track selected".

## 3. Skip, seek, history and tool list

- [ ] 3.1 Add `playback_next` and `playback_previous` (D6, errors E5-E7). Verify with tests for:
  - "Next track"
  - "Next at the end of the tracklist with repeat off": no `core.playback.next` in `calls`
  - "Next at the end of the tracklist with repeat on"
  - "Next with no current track"
  - "Previous at the start of the tracklist with repeat off"
  - "Previous restarts the current track when Mopidy reports it as previous"
  - "Next when the connection drops mid-call": `hangNext` on the next command, then `goOffline`; assert the connection-lost message and exactly one `core.playback.next` in `calls`
- [ ] 3.2 Add `playback_seek` (D7, errors E8, E9, U1 and U2). Verify with tests for:
  - "Seek within the current track": `calls` shows `{ time_position: 10000 }`
  - "Seek while paused"
  - "Negative seek position is rejected before Mopidy is called"
  - "Seek while stopped": no `core.playback.seek` in `calls`
  - "Seek beyond the track length": the message contains `30185` and `playback_next`, and there is no seek command
  - "Seek in a track without a known duration": also add a case with `length: 0`, which must not send a seek command either
  - "Backend rejects the seek"
- [ ] 3.3 Add `playback_get_history` (D8) using `pageInput({ defaultLimit: 50, maxLimit: 200 })` and `paginate` (S4). Verify with tests for "History lists recently played tracks newest first" (`toStrictEqual`), "History is paginated" and "Empty history". Add a case in which a `Ref.name` of `""` gives an entry without a `name` key.
- [ ] 3.4 Verify playback "Playback read tools available in read-only mode" with a protocol test in `src/tools/playback.test.ts` (read-only config), and "Playback tool annotations" by comparing the listed `annotations` of all eight tools with design.md D9. Check that `test/invariants.test.ts` passes unchanged with the new tools, including "every tool name starts with its toolset (controller)". Update `test/__snapshots__/tools.json` with `pnpm vitest run --project unit test/tools-snapshot.test.ts -u` and review the diff: eight new `playback_*` tools, and the existing tools unchanged.

## 4. Documentation and smoke run

- [ ] 4.1 Update `README.md`: the status line, and the Tools table with one row per playback tool (toolset `playback`, read-only `yes` only for `playback_get_status` and `playback_get_history`, one-line description each). Verify that `pnpm check` passes, including `test/docs.test.ts`.
- [ ] 4.2 Smoke run against the dev Mopidy. **Required**: the dev Mopidy is available, so this task is not optional and must not be ticked without recorded results. It is not part of `pnpm check`. Other agents may share the server: note the tracklist and state before starting, keep mutations short, and restore them at the end.
  1. Run `docker compose -f dev/mopidy/compose.yaml up -d --build`, then `pnpm inspect`.
  2. Set up the tracklist with `tracklist_add`, or over JSON-RPC: `curl -s localhost:6680/mopidy/rpc -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"core.tracklist.add","params":{"uris":["file:///music/tone-440.wav","file:///music/tone-523.wav"]}}'`. Record the returned tlids.
  3. Call these tools in order and record each result:
     - `playback_get_status`
     - `playback_play` (expect `playing`, first tlid)
     - `playback_play` again (expect no restart: `positionMs` keeps growing)
     - `playback_pause` twice (the second is a no-op)
     - `playback_play` (resumes)
     - `playback_seek` with `positionMs: 10000`, then with `999999` (expect the duration error)
     - `playback_next` (second tlid), then `playback_next` again (expect the end-of-tracklist error, still playing)
     - `playback_previous` (first tlid), then `playback_previous` again (expect the start error)
     - `playback_play` with `tlid: 999` (expect the unknown-tlid error, still playing the same track)
     - `playback_stop` (expect `stopped`, track still selected), then `playback_seek` with `positionMs: 1000` (expect the stopped error)
     - `playback_pause` (expect the stopped error)
     - `playback_get_history` with `limit: 3`
  4. Add one YouTube video from `library_search` with `tracklist_add`, call `playback_play` with its tlid, and record how long it takes and that the result is `playing` (D4). Then call `playback_stop`.
  5. Restore the state: `core.tracklist.remove` with `{"criteria":{"tlid":[<the tlids you added>]}}`, and check that the state is `stopped`. **Never send an empty `tlid` list**: Mopidy 4.0.5 then deletes every other entry of the whole tracklist (`add-tracklist-tools` design.md R6). Use `tracklist_remove` instead if it is available.

  Record each call and its result in the PR description.
- [ ] 4.3 Run `openspec validate add-playback-tools --strict` and `pnpm check`. Verify that both pass, and paste their output into the PR description.

## Workflow follow-up

- Review the diff against the specs (`/code-review` or the code-reviewer subagent), then `openspec verify` if available.
- Archive with `openspec archive add-playback-tools` after review, and after `add-library-tools` and `add-tracklist-tools` have been archived, so the main specs already hold the conventions and tools this change relies on.
