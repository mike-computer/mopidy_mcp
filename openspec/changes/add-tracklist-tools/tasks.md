# Tasks

Rules for every task:
- **Start only after `add-library-tools` is merged into `main`.** Rebase this branch onto it first. Every helper named "library S<n>" below comes from that change.
- Write or extend the named test first, run it, and see it fail. Then implement until it passes and `pnpm check` passes.
- Test names contain the spec scenario titles they cover, verbatim (`test/spec-coverage.test.ts` enforces this).
- No task except 4.2 needs a live Mopidy. Tests use `FakeMopidy` through a real `MopidyClient` (`test/helpers/fake-client.ts`), and tool tests go through an in-memory MCP client (`test/helpers/connect.ts`) against `createServer`.
- Before using a library API, confirm it in the installed `node_modules/**/*.d.ts` or source. Mopidy params and result shapes come from design.md Context, not from the mopidy.js types.
- File and helper names are fixed by the library change's S1-S7 and by this change's design.md D10. Do not create parallel helpers.

## 1. Shared groundwork

- [ ] 1.1 Add `MopidyTracklistChangedError`, `MopidyTracklistRangeError` and `MopidyNotInTracklistError` to `src/mopidy/errors.ts`, with the message templates in D10. Verify with new tests in `src/mopidy/errors.test.ts`, each going through `toErrorResult()`:
  - the changed error names both versions and `tracklist_list`
  - the range error states the length and `tracklist_list`, or, for length 0, says the tracklist is empty and names `tracklist_add`
  - the not-in-tracklist error renders `tlid 9999` and quoted URIs and truncates after five ("and 3 more" for 8 items)
- [ ] 1.2 Add `pageNextOffset(total, { limit, offset })` to `src/tools/pagination.ts` and make `paginate` use it (D10). Verify with new cases in `src/tools/pagination.test.ts`: `pageNextOffset(120, { limit: 50, offset: 50 })` is 100, `(100, { limit: 50, offset: 50 })` is null, and `(3, { limit: 50, offset: 10 })` is null. The existing `paginate` tests must still pass unchanged.
- [ ] 1.3 Extend `test/helpers/fake-mopidy.ts` (library S7) with a `tracklist` object and a `playback` object. Each routes through `invoke` under its Mopidy name.
  - `tracklist`: `add`, `remove`, `clear`, `move`, `shuffle`, `slice`, `getLength`, `getVersion`, `index`, `getEotTlid`, and `get`/`set` for `Random`, `Repeat`, `Single` and `Consume`.
  - `playback`: `getCurrentTlid` only. If `add-playback-tools` already added a `playback` object, add only the missing method.

  Verify with new cases in `test/helpers/fake-mopidy.test.ts`:
  - a scripted `core.tracklist.slice` answer is returned and recorded in `calls` with its params
  - an unscripted `core.tracklist.clear` rejects and is recorded in `unexpectedCalls`
  - `failNext` with data applies to `tracklist.move`
- [ ] 1.4 Add `src/mopidy/tracklist.ts` (`tracklistApi`, `TracklistOptions`) and `src/mopidy/playback.ts` (`playbackApi(...).getCurrentTlid()`; add only the method if the file exists) per D10 and library S2. Verify with `src/mopidy/tracklist.test.ts` that each façade method sends the Mopidy method name and named params recorded by the fake:
  - `add(uris)` sends `{ uris }` without `at_position`, and `add(uris, 0)` sends `at_position: 0`
  - `remove({ tlid: [1] })` sends `{ criteria: { tlid: [1] } }`
  - `remove({ tlid: [] })` and `remove({ uri: [] })` throw without sending anything (R6)
  - `index()` sends `{}`, and `index(5)` sends `{ tlid: 5 }`
  - `shuffle(2)` sends `{ start: 2 }` with no `end`
  - `getOptions()` sends the four getters
  - `setOption("repeat", true)` sends `core.tracklist.set_repeat` with `{ value: true }`
  - `getCurrentTlid()` sends `core.playback.get_current_tlid`

  `pnpm depcruise` must pass (only `src/mopidy/**` imports `mopidy`).

## 2. Read and add tools

All tool tests live in `src/tools/tracklist.test.ts`. Task 2.1 creates the file with an `afterEach` asserting `expect(fake.unexpectedCalls).toEqual([])` (library S7), so every test scripts each Mopidy method it expects. A small test-local helper that scripts `slice`, `get_length`, `get_version`, `index`, `get_current_tlid`, `get_eot_tlid` and the four option getters from one entry list keeps the tests short. It is test code only.

- [ ] 2.1 Add `src/tools/tracklist.ts` with `tracklist_list` (D3), `tracklistEntryOutput`, and the `tracklistTools` export; add `tracklistTools` to `ALL_TOOLS` in `src/server.ts`. Verify with tests for tracklist "List a tracklist page", "List a later page of a long tracklist" (assert `calls` contains `core.tracklist.slice` with `{ start: 50, end: 100 }` and no `core.tracklist.get_tl_tracks`), "List an empty tracklist", "List shows the next entry and the options", and "List the tracklist while Mopidy is offline" (fake timers past the 5 s wait).
- [ ] 2.2 Add `tracklist_add` (D4) with the `expectedVersion` check (D8) as a shared function in `src/tools/tracklist.ts`, plus the `TracklistFull` mapping. Verify with tests for tracklist:
  - "Add URIs to the end of the tracklist", "Add URIs at a position", "Add at a position past the end appends", "Add a URI that expands to many tracks" (script 60 entries)
  - "Negative add position is rejected" and "Too many URIs to add" (assert `calls` is empty)
  - "Add a URI whose scheme has no backend", "Add a URI that resolves to nothing", "Add a missing file as a placeholder entry" (use `toStrictEqual`)
  - "Add description warns about entries without a duration", "Add to a full tracklist" (`failNext` with data `{ type: "TracklistFull", message: "Tracklist may contain at most 10000 tracks." }`)
  - "Matching expected version lets an add through", "Add while Mopidy is offline"

## 3. Mutating tools

- [ ] 3.1 Add `tracklist_remove` (D5) and `tracklist_clear` (D6). Verify with tests for tracklist:
  - "Remove entries by tlid", "Remove every entry of a URI", "Remove with some tlids not in the tracklist", "Remove entries that are not in the tracklist"
  - "Remove requires exactly one of tlids or uris" (both cases), "Remove never sends empty criteria" (assert `calls` is empty)
  - "Remove times out" (`hangNext`, fake timers past `callTimeoutMs`; assert exactly one `core.tracklist.remove` in `calls`)
  - "Clear the tracklist", "Clear an empty tracklist", "Clear description warns that playback stops"
- [ ] 3.2 Add `tracklist_move` and `tracklist_shuffle` (D7), using the range check and the shared `expectedVersion` check from 2.2. Verify with tests for tracklist:
  - "Move one entry to the top", "Move a block of entries", "Move to the end of the tracklist" (assert the exact `core.tracklist.move` params)
  - "Move a range past the end", "Move to a position past the end", "Move in an empty tracklist" (assert no `core.tracklist.move` in `calls`)
  - "Mopidy rejects a move after a concurrent change" (`failNext` with data `{ type: "AssertionError", message: "end can not be larger than tracklist length" }`)
  - "Stale expected version stops a move"
  - "Shuffle the whole tracklist", "Shuffle the upcoming entries", "Shuffle a range" (assert the exact `core.tracklist.shuffle` params, with no `end` key when `count` is omitted)
  - "Shuffle a range past the end", "Shuffle an empty tracklist", "Stale expected version stops a shuffle", "Shuffle description points to random mode"
- [ ] 3.3 Add `tracklist_set_options` (D9). Verify with tests for tracklist "Set repeat and single to repeat the current track" (assert only `set_repeat` and `set_single` in `calls`), "Setting an option to its current value sends nothing" (assert no `core.tracklist.set_random`), "Set options without any option" (assert `calls` is empty), and "Options description explains each mode".
- [ ] 3.4 Verify the hints and the tool list:
  - Add protocol tests in `src/tools/tracklist.test.ts` for tracklist "Tracklist tool annotations" (compare every tool's three hints with the spec table) and "Only tracklist_list in read-only mode" (read-only config).
  - Check that `test/invariants.test.ts` passes unchanged with the new tools.
  - Update `test/__snapshots__/tools.json` with `pnpm vitest run --project unit test/tools-snapshot.test.ts -u`, and review the diff: seven new `tracklist_` tools, existing tools unchanged.

## 4. Documentation and smoke run

- [ ] 4.1 Update `README.md`: one Tools table row per tracklist tool (toolset `tracklist`; read-only `yes` only for `tracklist_list`; one-line description), and the status line if it lists capabilities. Verify `pnpm check` passes, including `test/docs.test.ts`.
- [ ] 4.2 Smoke run against the dev Mopidy. **Required**: the dev Mopidy is available, so this task is not optional, and it must not be ticked without recorded results. It is not part of `pnpm check`. (Ticking every box switches on `test/spec-coverage.test.ts` for this change, so a skipped smoke run must not hide behind a ticked box.)

  Setup and safety:
  - Run `docker compose -f dev/mopidy/compose.yaml up -d --build`, then `pnpm inspect`.
  - Other agents may share this Mopidy. Before you start, record `tracklist_list` (entries and options). Run `tracklist_clear` and the whole-list `tracklist_shuffle` only if the tracklist is empty or holds only your own entries; otherwise skip them and record why.
  - At the end, remove what you added by tlid, and restore the options.

  Call:
  - `tracklist_list`.
  - `tracklist_add`:
    - with `file:///music/tone-440.wav` and `file:///music/tone-659.wav` (expect `addedCount: 2` and a `version`)
    - with `position: 0` and the `expectedVersion` just returned
    - with `spotify:track:x` (expect the enabled schemes listed)
    - with `file:///music/missing.wav` (expect a placeholder entry without `durationMs`; remove it right away)
  - `tracklist_move`: one of your entries to position 0 with the current `expectedVersion`, then the same call again with the old version (expect the changed-version error).
  - `tracklist_move` with `fromPosition` equal to the length (expect the range error).
  - `tracklist_shuffle` over your own entries only, using `fromPosition` and `count`.
  - `tracklist_set_options` with `repeat: true`, then `repeat: true` again (expect `changed: []`), then restore.
  - `tracklist_remove` by your tlids, then the same tlids again (expect the not-in-tracklist error).

  Record each call and its result in the PR description.
- [ ] 4.3 Run `openspec validate add-tracklist-tools --strict` and `pnpm check`. Verify both pass, and paste their output into the PR description.

## Workflow follow-up

- Review the diff against the specs (`/code-review` or the code-reviewer subagent), then `openspec verify` if available.
- Archive with `openspec archive add-tracklist-tools` after review, and after `add-library-tools` is archived.
