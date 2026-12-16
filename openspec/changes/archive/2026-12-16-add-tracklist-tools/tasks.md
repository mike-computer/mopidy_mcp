# Tasks

Rules for every task:
- `add-library-tools` is merged and archived. Helpers named "library S<n>" come from `openspec/changes/archive/2026-12-16-add-library-tools/design.md` and already exist in `src/`. D-numbers refer to this change's design.md, and D-A to D-G to the lead's Wave 2 decisions summarised there.
- Write or extend the named test first, run it, and see it fail. Then implement until it passes and `pnpm check` passes. Paste the output as evidence.
- Test names contain the spec scenario titles they cover, verbatim (`test/spec-coverage.test.ts` enforces this once every box is ticked). Scenarios are from `specs/tracklist/spec.md` unless marked "server-runtime".
- No task except 4.2 needs a live Mopidy. Tests use `FakeMopidy` through a real `MopidyClient` (`createFakeClient()` in `test/helpers/fake-client.ts`). Tool tests go through an in-memory MCP client (`test/helpers/connect.ts`) against `createServer`.
- Before using a library API, confirm it in the installed `node_modules/**/*.d.ts` or source. Mopidy params and result shapes come from design.md Context, not from the mopidy.js types.
- File and helper names are fixed by library S1-S7 and by D10. Do not create parallel helpers.

## 1. Shared groundwork

- [x] 1.1 `MopidyServerError.mopidyType` (D-B, D10). In `src/mopidy/errors.ts` add the optional second constructor argument `mopidyType`. In `src/mopidy/client.ts` add `serverErrorType(error)` next to `serverErrorDetail`, and pass its result from `mapError`. No spec scenario of its own; it enables tracklist "Add to a full tracklist" (task 2.4). Verify with new cases in `src/mopidy/client.test.ts`:
  - "sets mopidyType from the Mopidy error data type": `failNext("Application error", { type: "TracklistFull", message: "x" })` gives a `MopidyServerError` with `mopidyType === "TracklistFull"`.
  - "leaves mopidyType undefined when the error data has no type": data `{ message: "Backend failed" }` and data `{ type: "", message: "x" }`.
  - The existing "Mopidy error detail" tests pass unchanged (the message text is unchanged).
- [x] 1.2 `MopidyPreconditionError` and its builders (D-A, D10) in `src/mopidy/errors.ts`, with `quoteUris` generalised to `quoteItems`. Verify with new tests in `src/mopidy/errors.test.ts`, each going through `toErrorResult()`:
  - server-runtime "Precondition failure message names the operation, the reason and a next step": `emptyTracklistError("shuffle the tracklist")` renders exactly `Cannot shuffle the tracklist: the tracklist is empty. Add tracks with tracklist_add first.`
  - server-runtime "Long item lists in precondition messages are truncated": `notInTracklistError("remove from the tracklist", [101, ..., 108])` contains `tlid 101, tlid 102, tlid 103, tlid 104, tlid 105 and 3 more` and not `tlid 106`. A mixed list renders strings as quoted URIs.
  - one case per other builder, asserting the exact text from the D10 table: `positionOutOfRangeError` (length 5 gives `positions 0 to 4`), `tracklistChangedError` (names both versions and `tracklist_list`), `tracklistFullError` (names `tracklist_remove` and `tracklist_clear`), and `emptyPlaylistsError` for one URI (`is an empty playlist`) and for two (`are empty playlists`).
  - every builder returns an `instanceof MopidyPreconditionError` whose `operation`, `reason` and `nextStep` match the table.
  - The existing `MopidyUnknownUriError` tests pass unchanged (byte-identical messages).
- [x] 1.3 `pageNextOffset(total, { limit, offset })` in `src/tools/pagination.ts`, with `paginate` using it (D10). Verify with new cases in `src/tools/pagination.test.ts`: `(120, { limit: 50, offset: 50 })` is 100, `(100, { limit: 50, offset: 50 })` is null, and `(3, { limit: 50, offset: 10 })` is null. The existing `paginate` tests must pass unchanged.
- [x] 1.4 Extend `test/helpers/fake-mopidy.ts` (D-C, D10): the `tracklist`, `playback` and `playlists` objects with exactly the methods D10 lists, the `playlistUriSchemes = ["m3u"]` default answer for `core.playlists.get_uri_schemes`, and `failOn(method, message, data?)`. Verify with new cases in `test/helpers/fake-mopidy.test.ts`:
  - a scripted `core.tracklist.slice` answer is returned and recorded in `calls` with its params
  - an unscripted `core.tracklist.clear` rejects and is recorded in `unexpectedCalls`
  - `fake.playlists.getUriSchemes()` answers `["m3u"]` without scripting
  - `failOn("core.tracklist.move", "Application error", { type: "AssertionError", message: "m" })`: a following `get_length` call is answered normally, the next `move` rejects with a `ServerError` carrying that `data`, the move is recorded in `calls`, and a second `move` is answered normally
  - a method with only a queued `failOn` is not recorded in `unexpectedCalls`
  - `failOn` while offline rejects with `ConnectionError` and keeps the failure queued
- [x] 1.5 Façades (D-C, D10): `src/mopidy/tracklist.ts` (`tracklistApi`, `TracklistCriteria`, `TracklistOptions`), `src/mopidy/playback.ts` (`playbackApi(...).getCurrentTlTrack()` only), `src/mopidy/playlists.ts` (`playlistsApi(...).lookup`, `.getUriSchemes` only), and `PlaylistModel` in `src/mopidy/models.ts`. Verify with `src/mopidy/tracklist.test.ts`, `src/mopidy/playback.test.ts` and `src/mopidy/playlists.test.ts` that each method sends the Mopidy method name and named params recorded by the fake:
  - `add(uris)` sends `{ uris }` without `at_position`, and `add(uris, 0)` sends `at_position: 0`
  - "remove sends the given criteria lists unchanged": `remove({ tlid: [1] })` sends `{ criteria: { tlid: [1] } }`, and `remove({ tlid: [1, 2], uri: ["file:///a"] })` sends both lists
  - "remove refuses criteria that are empty or contain an empty list": `remove({})`, `remove({ tlid: [] })`, `remove({ uri: [] })`, `remove({ tlid: [], uri: [] })`, `remove({ tlid: [1], uri: [] })` and `remove({ tlid: [], uri: ["file:///a"] })` each reject, and `fake.calls` stays empty (R6; Mopidy ANDs the keys, so dropping an empty list would widen the removal)
  - `index()` sends `{}`, and `index(5)` sends `{ tlid: 5 }`
  - `shuffle(2)` sends `{ start: 2 }` with no `end` key, and `move(0, 1, 5)` sends `{ start: 0, end: 1, to_position: 5 }`
  - `getOptions()` sends the four getters, and `setOption("repeat", true)` sends `core.tracklist.set_repeat` with `{ value: true }`
  - `getCurrentTlTrack()` sends `core.playback.get_current_tl_track`
  - `playlistsApi.lookup("m3u:a.m3u8")` sends `core.playlists.lookup` with `{ uri: "m3u:a.m3u8" }`, and `getUriSchemes()` sends `core.playlists.get_uri_schemes`

  `pnpm depcruise` must pass (only `src/mopidy/**` imports `mopidy`).
- [x] 1.6 `expandPlaylistUris(client, uris)` in `src/tools/uri.ts` (D-D, D4, D10). Its spec scenarios are tool-level and covered in task 2.5; here, verify the helper with new cases in `src/tools/uri.test.ts`:
  - "expandPlaylistUris replaces a stored playlist by its track URIs in order": input `[file A, m3u:mix]`, where `m3u:mix` holds `[B, C, B]`, gives `[A, B, C, B]`
  - "expandPlaylistUris keeps a URI that lookup returns null for": `m3u:gone` stays in place
  - "expandPlaylistUris reports empty playlists once": `[m3u:empty, m3u:empty]` gives `uris: []` and `emptyPlaylists: ["m3u:empty"]`
  - "expandPlaylistUris looks each playlist up once": `core.playlists.lookup` appears once in `calls` for a URI given twice
  - "expandPlaylistUris sends no lookup without a playlist scheme": only `core.playlists.get_uri_schemes` appears in `calls`
  - "expandPlaylistUris propagates a lookup failure": `failOn("core.playlists.lookup", ...)` rejects with `MopidyServerError`

## 2. Read and add tools

All tool tests live in `src/tools/tracklist.test.ts`. Task 2.1 creates the file with an `afterEach` asserting `expect(fake.unexpectedCalls).toEqual([])` (library S7), so every test scripts each Mopidy method it expects. A small test-local helper scripts `slice`, `get_length`, `get_version`, `index`, `get_current_tl_track`, `get_eot_tlid` and the four option getters from one entry list, and another scripts `get_version` to answer a sequence (for example 7, then 8). Both are test code only.

- [x] 2.1 Add `src/tools/tracklist.ts` with `tracklist_list` (D3), `tracklistEntryOutput` and the `tracklistTools` export, and add `tracklistTools` to `ALL_TOOLS` in `src/server.ts`. Verify with tests for:
  - "List a tracklist page"
  - "List a later page of a long tracklist": assert `calls` contains `core.tracklist.slice` with `{ start: 50, end: 100 }` and no `core.tracklist.get_tl_tracks`
  - "List an empty tracklist"
  - "List shows the next entry and the options"
  - "List the tracklist while Mopidy is offline" (fake timers past the 5 s wait)
- [x] 2.2 Add `tracklist_add` (D4) without `expectedVersion`, the full-tracklist mapping and the playlist expansion. It already calls `expandPlaylistUris`; the fake's default playlist schemes keep these tests free of extra scripting. It reads the version before and after (D11), but adds no `warning` yet. Verify with tests for:
  - "Add URIs to the end of the tracklist"
  - "Add URIs at a position"
  - "Add at a position past the end appends"
  - "Add a URI that expands to many tracks" (script 60 entries)
  - "Negative add position is rejected" and "Too many URIs to add" (assert `calls` is empty)
  - "Add a URI whose scheme has no backend"
  - "Add a URI that resolves to nothing"
  - "Add a missing file as a placeholder entry" (use `toStrictEqual`)
  - "Add description warns about entries without a duration"
  - "Add while Mopidy is offline" (assert `calls` is empty)
- [x] 2.3 The version guard and the version window (D8, D11): `checkExpectedVersion`, `concurrentChangeWarning`, `versionOutput` and `warningOutput` in `src/tools/tracklist.ts`, applied to `tracklist_add`. Verify with tests for:
  - "Matching expected version lets an add through"
  - "Stale expected version stops an add" (assert no `core.tracklist.add` in `calls`)
  - "Concurrent change during an add is reported" (`get_version` answers 7, then 9)
  - one more `tracklist_add` case named "add without a concurrent change has no warning" (7, then 8; assert there is no `warning` key)
- [x] 2.4 The full-tracklist mapping (D4, D-B). Verify with tests for:
  - "Add to a full tracklist": `fake.failOn("core.tracklist.add", "Application error", { type: "TracklistFull", message: "Tracklist may contain at most 10000 tracks." })`
  - "Another Mopidy error mentioning a full tracklist is not mistaken for it": `failOn` with `{ type: "ValidationError", message: "TracklistFull: not really" }`
- [x] 2.5 The stored-playlist expansion in `tracklist_add` (D4, D-D), including `emptyPlaylistsError` and the scheme check on the expanded URIs. Verify with tests for:
  - "Add a stored playlist": assert the exact `uris` param of `core.tracklist.add`
  - "Add a playlist URI that no playlist backend knows": set `fake.uriSchemes` to include `m3u`, and assert `core.tracklist.add` got `["m3u:gone.m3u8"]`
  - "Add a track URI whose scheme also stores playlists": set `fake.playlistUriSchemes = ["m3u", "spotify"]` and `fake.uriSchemes` to include `spotify`
  - "Add an empty stored playlist": assert no `core.tracklist.add` and no `core.tracklist.get_version` in `calls`
  - "Add an empty stored playlist together with a track"
  - "Add without a stored-playlist URI looks up no playlist": assert no `core.playlists.lookup` in `calls`

## 3. Mutating tools

- [x] 3.1 Add `tracklist_remove` (D5) with its pre-read and post-read (D11). Verify with tests for:
  - "Remove entries by tlid", "Remove every entry of a URI", "Remove with some tlids not in the tracklist"
  - "Remove entries that are not in the tracklist"
  - server-runtime "Long item lists in precondition messages are truncated" (eight unknown tlids through the tool)
  - "Remove requires exactly one of tlids or uris" (both cases)
  - "Remove never sends empty criteria" (`tlids: []` and `uris: []`; assert `calls` is empty)
  - "No warning when only this call changed the tracklist"
  - "Remove times out" (`hangNext` before the remove, fake timers past `callTimeoutMs`; assert exactly one `core.tracklist.remove` in `calls`)
- [x] 3.2 Add `tracklist_clear` (D6). Verify with tests for "Clear the tracklist", "Clear an empty tracklist" and "Clear description warns that playback stops".
- [x] 3.3 Add `tracklist_move` (D7) with the range check, the `toPosition` clamp, `checkExpectedVersion` and the warning from 2.3. Verify with tests for:
  - "Move one entry to the top", "Move a block of entries", "Move to the end of the tracklist", "Move to a position past the end" (assert the exact `core.tracklist.move` params)
  - "Move description explains positions past the end"
  - "Move a range past the end", "Move in an empty tracklist" (assert no `core.tracklist.move` in `calls`)
  - "Mopidy rejects a move after a concurrent change": `fake.failOn("core.tracklist.move", "Application error", { type: "AssertionError", message: "end can not be larger than tracklist length" })` with `get_length` scripted to 5; assert `core.tracklist.move` appears exactly once in `calls`
  - "Stale expected version stops a move"
  - "Concurrent change during a move is reported"
- [x] 3.4 Add `tracklist_shuffle` (D7). Verify with tests for:
  - "Shuffle the whole tracklist", "Shuffle the upcoming entries", "Shuffle a range" (assert the exact `core.tracklist.shuffle` params, with no `end` key when `count` is omitted)
  - "Shuffle a range past the end", "Shuffle starting past the end", "Shuffle an empty tracklist" (assert no `core.tracklist.shuffle` in `calls`)
  - server-runtime "Precondition failure message names the operation, the reason and a next step" (the empty-tracklist case through the tool, exact text)
  - "Stale expected version stops a shuffle"
  - "Shuffle description points to random mode"
- [x] 3.5 Add `tracklist_set_options` (D9). Verify with tests for:
  - "Set repeat and single to repeat the current track" (assert only `set_repeat` and `set_single` among the setters in `calls`)
  - "Setting an option to its current value sends nothing" (assert no `core.tracklist.set_random`)
  - "Set options without any option" (assert `calls` is empty)
  - "Options description explains each mode"
- [x] 3.6 Verify the hints and the tool list:
  - Add protocol tests in `src/tools/tracklist.test.ts` for "Tracklist tool annotations" (compare every tool's three hints with the spec table) and "Only tracklist_list in read-only mode" (read-only config).
  - Check that `test/invariants.test.ts` passes unchanged with the new tools.
  - Update `test/__snapshots__/tools.json` with `pnpm vitest run --project unit test/tools-snapshot.test.ts -u`, and review the diff: seven new `tracklist_` tools, existing tools unchanged.

## 4. Gate, documentation and smoke run

- [x] 4.1 Run `openspec validate add-tracklist-tools --strict` and `pnpm check`. Verify both pass, and paste their output into the PR description.
- [x] 4.2 README tool table and smoke run against the dev Mopidy. **Required**: the dev Mopidy is available, so this task is not optional, and it must not be ticked without recorded results. It is not part of `pnpm check`. Ticking every box switches on `test/spec-coverage.test.ts` for this change, so a skipped smoke run must not hide behind a ticked box.

  README:
  - Add one Tools table row per tracklist tool: toolset `tracklist`, read-only `yes` only for `tracklist_list`, and a one-line description. Update the status line, which lists the capabilities.
  - Verify that `pnpm check` passes, including `test/docs.test.ts`.

  Setup (lead decision D-G):
  - Check Mopidy first: `curl -s localhost:6680/mopidy/rpc -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"core.get_version"}'`.
  - Only if that fails, start it with `docker compose -f dev/mopidy/compose.yaml up -d --build`. Never run `up --build` while Mopidy is already running.
  - Then run `pnpm inspect`.

  Safety on the shared server:
  - Before you start, record `tracklist_list` (entries, version and options).
  - Run `tracklist_clear` and the whole-list `tracklist_shuffle` only if the tracklist is empty or holds only your own entries. Otherwise skip them and record why.
  - Remove only by your own tlids. At the end, restore the options and delete your probe playlist.

  Calls:
  - `tracklist_list`.
  - `tracklist_add`:
    - with `file:///music/tone-440.wav` and `file:///music/tone-659.wav` (expect `addedCount: 2`, a `version`, `emptyPlaylists: []`)
    - with `position: 0` and the `expectedVersion` just returned
    - with `spotify:track:x` (expect the enabled schemes listed)
    - with `file:///music/missing.wav` (expect a placeholder entry without `durationMs`; remove it right away)
  - Stored playlist (the playlist tools do not exist yet, so use curl):
    - Create `m3u:mcp-smoke-<your id>.m3u8` with `core.playlists.create`, then fill it with `core.playlists.save` using two tracks from `core.library.lookup`.
    - Call `tracklist_add` with its URI (expect `addedCount: 2`).
    - Call `tracklist_add` with `m3u:does-not-exist-<your id>.m3u8` (expect the unknown-URI error).
    - Remove the added entries by tlid, then delete the playlist with `core.playlists.delete` (expect `true`).
  - `tracklist_move`:
    - one of your entries to position 0 with the current `expectedVersion`, then the same call again with the old version (expect the changed-version error)
    - one of your entries with `toPosition: 9999` (expect it at the end, no error)
    - with `fromPosition` equal to the length (expect the range error)
  - `tracklist_shuffle` over your own entries only, using `fromPosition` and `count`.
  - `tracklist_set_options` with `repeat: true`, then `repeat: true` again (expect `changed: []`), then restore.
  - `tracklist_remove` by your tlids, then the same tlids again (expect the not-in-tracklist error).
  - Note every `warning` you saw and the version jump it named (other agents share this server).

  Record each call and its result in the PR description.

## Workflow follow-up

- Review the diff against the specs (`/code-review` or the code-reviewer subagent), then `openspec verify` if available.
- Archive with `openspec archive add-tracklist-tools` after review. `add-library-tools` is already archived.
