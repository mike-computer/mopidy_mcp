# Tasks

Rules for every task:
- Start only after `add-tracklist-tools` is merged (`add-library-tools` already is). Rebase this branch onto `main` first, then check the names design.md D14 takes from `add-tracklist-tools` (`expandPlaylistUris` in `src/tools/uri.ts` returning `{ uris, emptyPlaylists }`, `emptyTracklistError`, `emptyPlaylistsError`, `quoteItems`, `PlaylistModel`, `playlistsApi`, `tracklistApi`, `fake.playlistUriSchemes`, `fake.failOn`) against the merged code. If a name or contract differs, update design.md D10/D14/D16 before writing code.
- Write or extend the named test first, run it, and see it fail. Then implement until it passes and `pnpm check` passes.
- Test names contain the spec scenario titles they cover, verbatim (`test/spec-coverage.test.ts` enforces this).
- No task except 6.1 needs a live Mopidy. Tests use `FakeMopidy` through a real `MopidyClient` (`test/helpers/fake-client.ts`), and tool tests call tools through an in-memory MCP client (`test/helpers/connect.ts`) against `createServer`. Build models with `test/helpers/models.ts`.
- Every tool test file asserts `expect(fake.unexpectedCalls).toEqual([])` in an `afterEach` (library S7), so each test scripts every Mopidy method it expects with `fake.respond(...)`. `core.playlists.get_uri_schemes` needs no scripting: the fake answers it from `fake.playlistUriSchemes` (default `["m3u"]`), which `expandPlaylistUris` reads on every `trackUris` call. Set `fake.playlistUriSchemes` only where a test needs other schemes.
- Mopidy result shapes come from design.md Context, not from the mopidy.js types. File and helper names are fixed by design.md D14.

## 1. Shared groundwork

- [x] 1.1 In `src/mopidy/errors.ts`, add the optional `nextStep` argument to `MopidyUnknownUriError`, replacing the closing sentence of both messages (design D14). Do not touch `MopidyPreconditionError`. Verify with tests in `src/mopidy/errors.test.ts`:
  - server-runtime "Unknown URI message with a specific source": `new MopidyUnknownUriError(["m3u:Gone.m3u8"], undefined, "Copy the URI exactly from playlists_list, then retry.")` contains `playlists_list` and not `library_search`
  - server-runtime "Unknown URI message with a specific source and a disabled scheme": `new MopidyUnknownUriError(["spotify:playlist:abc"], ["file", "m3u"], "Copy the URI exactly from playlists_list, then retry.")` contains `file, m3u` and `playlists_list`, and not `library_search`
  - both go through `toErrorResult()`
  - the existing tests for server-runtime "Unknown URI message lists enabled schemes", "Unknown URI message for an enabled scheme" and "Long URI lists are truncated in messages" pass unchanged. These scenarios are carried over verbatim in this change's MODIFIED requirement.
- [x] 1.2 In `test/helpers/fake-mopidy.ts`, add a `mixer` object and the methods `asList`, `create`, `save`, `delete` to the existing `playlists` object, routed through `invoke` under their Mopidy names (design D14, library S7). Verify with new cases in `test/helpers/fake-mopidy.test.ts`:
  - `fake.respond("core.mixer.get_volume", 37)` makes `mixer.getVolume()` resolve to 37
  - `playlists.save({ playlist })` is recorded in `calls` with its params
  - `hangNext`, `goOffline` and `failOn` apply to the new methods
  - unscripted `core.playlists.delete` lands in `unexpectedCalls`
  - a `respond` function that returns a promise makes the call settle only when that promise does (the gate in task 4.3 relies on it)
- [x] 1.3 Add `src/mopidy/mixer.ts` (`mixerApi`) and extend `playlistsApi` in `src/mopidy/playlists.ts` with `asList`, `create`, `save` and `delete`, typed with the existing `PlaylistModel` and `RefModel` (design D14, library S2). Do not add or redefine `PlaylistModel`. Verify with `src/mopidy/mixer.test.ts` and `src/mopidy/playlists.test.ts` that each new façade method sends the Mopidy method and named params recorded by the fake:
  - `core.mixer.set_volume` with `{ volume: 40 }`; `core.mixer.get_volume` with no params; `core.mixer.set_mute` with `{ mute: true }`
  - `core.playlists.create` with `{ name }` only when `uriScheme` is undefined, and with `{ name, uri_scheme: "m3u" }` when given
  - `core.playlists.save` with `{ playlist }`; `core.playlists.delete` with `{ uri }`; `core.playlists.as_list` with no params

  `pnpm depcruise` must pass (only `src/mopidy/**` imports `mopidy`).

## 2. Mixer tools

All tests live in `src/tools/mixer.test.ts`.

- [x] 2.1 Add `src/tools/mixer.ts` with `mixer_get_state` (D2) and export `mixerTools`; add it to `ALL_TOOLS` in `src/server.ts`. Create `src/tools/mixer.test.ts` with the `unexpectedCalls` `afterEach`. Verify with tests for mixer "Read volume and mute", "Mixer state unknown" (assert no `isError`) and "Mixer state while Mopidy is offline" (fake timers past the 5 s wait).
- [x] 2.2 Add `mixer_set_state` with absolute `volume` and `mute` (D3 steps 2-3, refinements). Verify with tests for mixer:
  - "Set an absolute volume" (assert the order of `fake.calls`: `set_volume`, then the two reads)
  - "Set volume and unmute together" (`set_volume` before `set_mute`)
  - "Mute and set volume together" (`set_mute` before `set_volume`)
  - "Mute only"
  - "Mopidy rejects a volume change" (`fake.failOn("core.mixer.set_volume", "Application error", { type: "ValidationError", message: "Expected number smaller or equal to 100, not 101" })`; no `core.mixer.set_mute` in `fake.calls`)
  - "Volume input out of range or contradictory" (three calls; `fake.calls` stays empty)
  - "Mopidy has no mixer" (message names `mixer` and `[audio]`)
  - "Mute rejected by the mixer"
  - "Volume change times out" (`hangNext`, fake timers past `callTimeoutMs`)
- [x] 2.3 Add `volumeChange` (D3 step 1, clamping). Verify with tests for mixer:
  - "Change the volume relatively"
  - "Relative change is clamped" (also -10 from 5 gives 0)
  - "Relative change without a known volume" (no `core.mixer.set_volume` in `fake.calls`)
  - "Mixer tools in read-only mode" and "Mixer set annotations" as `tools/list` protocol tests.

## 3. Playlist read tools

All tests live in `src/tools/playlists.test.ts`.

- [x] 3.1 Add `src/tools/playlists.ts` with `playlists_list` (D4) and export `playlistsTools`; add it to `ALL_TOOLS`. Create `src/tools/playlists.test.ts` with the `unexpectedCalls` `afterEach`. Verify with tests for playlists "List playlists of all backends", "No playlists", "Playlist list is paginated" and "List playlists while Mopidy is offline".
- [x] 3.2 Add `playlists_get` (D5) and the private `explainMissingPlaylist` helper (D6). Verify with tests for playlists:
  - "View a playlist's tracks" (assert the exact compact tracks with `position`)
  - "Playlist tracks are paginated"
  - "Playlist not found" (contains `playlists_list`, not `library_search`)
  - "Playlist URI whose scheme has no backend" (contains `file, m3u, youtube` and `playlists_list`, not `library_search`; `core.get_uri_schemes` and `core.playlists.get_uri_schemes` are both sent after the lookup)
  - "URI of a backend without stored playlists" (`fake.uriSchemes` includes `youtube`, `core.playlists.get_uri_schemes` answers `["m3u"]`)

  Add one more test for M21: when `core.playlists.get_uri_schemes` hangs during the explanation, the result is the timeout error.

## 4. Adding tracks

All tests live in `src/tools/playlists.test.ts`.

- [x] 4.1 Add the private helpers `resolveTrackSource` and `resolveTrackUris` (calling `expandPlaylistUris` from `src/tools/uri.ts` directly, D10) and `playlists_add_tracks` with `trackUris` only, without the write queue yet. Script `core.playlists.lookup`, `core.library.lookup` and `core.playlists.save`. Verify with tests for playlists:
  - "Append tracks to a playlist" (the saved `tracks` start with the looked-up A and B objects, deep-equal to what `lookup` returned, `__model__` included)
  - "Insert tracks at a position"
  - "Album URI adds all its tracks"
  - "Stored playlist URI adds its tracks" (`core.playlists.lookup` answers per URI: the target and `m3u:Focus.m3u8`)
  - "Track URIs are resolved before the playlist is read" (order of methods in `fake.calls`)
  - a test that duplicate `trackUris` are looked up once and added twice
  - "Empty stored playlist next to other tracks is skipped" (`core.library.lookup` is sent for A only; the saved tracks end with A)
- [x] 4.2 Add the failure paths of `playlists_add_tracks` and its source refinement. Verify with tests for playlists:
  - "Unknown track URI adds nothing"
  - "Unknown stored playlist in trackUris adds nothing" (`core.playlists.lookup` answers null, so the URI passes through; script `core.library.lookup` with `{ "m3u:Gone.m3u8": [] }`; the text names the URI)
  - "Empty stored playlist adds nothing" (the text is exactly `Cannot add tracks: "m3u:Empty.m3u8" is an empty playlist. Choose another playlist, or add tracks to it first.`; no `core.library.lookup` in `fake.calls`)
  - "Too many tracks in one addition"
  - "Position beyond the end is rejected"
  - "Add to a playlist that does not exist"
  - "Add to a playlist on a backend that cannot save"
  - "Playlist save times out"
  - the `playlists_add_tracks` half of "Both or neither track source is rejected" (neither given; `fake.calls` stays empty)

  Each asserts that `core.playlists.save` is absent from `fake.calls`, except the save-null and timeout tests.
- [x] 4.3 Add the per-client write queue `exclusive(client, fn)` (D13) around the read-and-write part of `playlists_add_tracks`, test-first:
  - Write the test for playlists "Concurrent additions to one playlist keep both" exactly as design D13 describes (gate on `core.playlists.lookup`, two `core.library.lookup` calls, one `setImmediate` turn, then assert one lookup sent before opening the gate). Run it without the queue and see it fail. Then add the queue until it passes.
  - "A failed playlist write does not block the next one" (`fake.failOn("core.playlists.save", ...)` on the first save; one `isError` naming Mopidy's error, one success)
  - "Queued playlist writes fail fast while Mopidy is offline": this needs `playlists_delete`, so write it in task 5.4.

## 5. Create, tracklist source, remove, delete

All tests live in `src/tools/playlists.test.ts`.

- [x] 5.1 Add `playlists_create` (D7): resolution outside the queue, the rest inside. Verify with tests for playlists:
  - "Create an empty playlist" (`fake.calls` shows `create` params without `uri_scheme`)
  - "Create a playlist in a chosen backend"
  - "Create a playlist with tracks" (`core.library.lookup` precedes `core.playlists.create` in `fake.calls`)
  - "Create with an unknown track URI creates nothing"
  - "Too many tracks in a new playlist"
  - "Create refuses an existing name"
  - "Create in a scheme without playlist support"
  - "No backend stores playlists"
  - "Backend declines to create"

  Add tests for M20: create succeeds, then the save answers null, times out, or is rejected; the message names the created URI and `playlists_delete` (and keeps "may still have been applied" for the timeout). Add a test that the duplicate-name check matches a name in another Unicode normalization form, and one that `playlists_list`'s `type` description points to `playlists_get`, not `library_lookup` (review fixes).
- [x] 5.2 Add `fromTracklist` to `playlists_create` and `playlists_add_tracks` through the private `readTracklistTracks` (D16), using `tracklistApi` `getLength` and `slice`. Script `core.tracklist.get_length` and `core.tracklist.slice`. Verify with tests for playlists:
  - "Save the tracklist as a new playlist" (`core.tracklist.slice` sent with `{ start: 0, end: 501 }`; saved tracks are the `track` fields of the slice; no `core.library.lookup`)
  - "Append the tracklist to a playlist"
  - "Save an empty tracklist" (the text is exactly `Cannot save the tracklist as a playlist: the tracklist is empty. Add tracks with tracklist_add first.`, from `emptyTracklistError`; no `core.playlists.create`)
  - "Tracklist too long to save" (contains `500` and `501`; no `core.playlists.save`)
  - "Both or neither track source is rejected" (the `playlists_create` half; `fake.calls` stays empty)
- [x] 5.3 Add `playlists_remove_tracks` (D11) inside the write queue. Verify with tests for playlists:
  - "Remove tracks by position"
  - "Duplicate positions are rejected" (nothing sent)
  - "Remove tracks from a playlist that does not exist"
  - "Stale position is rejected"
  - "Position past the end is rejected"
  - "Connection lost during a playlist save" (`hangNext` on the save, then `fake.goOffline()`; the result contains "outcome is unknown"; then `fake.goOnline()` and a second call saves)

  Each rejection asserts that `core.playlists.save` is absent from `fake.calls`.
- [x] 5.4 Add `playlists_delete` (D12) inside the write queue. Verify with tests for playlists:
  - "Delete a playlist"
  - "Delete a playlist that does not exist" (no `core.playlists.delete` in `fake.calls`)
  - "Backend refuses to delete"
  - "Queued playlist writes fail fast while Mopidy is offline": fake offline, fake timers, two `playlists_delete` calls started together, `vi.advanceTimersByTimeAsync(5000)` once; both promises have settled at that point (track with flags), both results carry the offline message, and `fake.sent` is empty. Run it once without the fail-fast check in `exclusive` and see the second call still pending.
- [x] 5.5 Verify playlists "Playlist tools in read-only mode" and "Playlist write tool annotations" with `tools/list` protocol tests. Check that `test/invariants.test.ts` passes unchanged with the new tools, and update `test/__snapshots__/tools.json` with `pnpm vitest run --project unit test/tools-snapshot.test.ts -u`. Review the snapshot diff: eight new tools, existing tools unchanged. Check that the `playlists_create` and `playlists_add_tracks` descriptions state both limits (100 URIs, 500 tracks).

## 6. Smoke run and documentation

- [x] 6.1 Smoke run against the dev Mopidy, README, and final checks. **Required**: this task must not be ticked without the recorded results. It is not part of `pnpm check`.
  - Start Mopidy only if needed: run `curl -s localhost:6680/mopidy/rpc -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"core.get_version"}'`. Only if that fails, run `docker compose -f dev/mopidy/compose.yaml up -d`. Never rebuild a Mopidy that is already running; other agents share it.
  - Note the volume and mute from `mixer_get_state` first, restore them at the end, and delete every playlist you create. Do not change the tracklist.
  - Run `pnpm inspect` and call:
    - Mixer:
      - `mixer_get_state` (expect integers, not null, with the software mixer)
      - `mixer_set_state` with `volume: 37` (expect 37 read back)
      - with `volumeChange: 70` (expect 100), with `volume: 20` and `mute: true` (expect `{ volume: 20, mute: true }`), then with `volume: <original>` and `mute: <original>`
    - Playlists:
      - `playlists_list` (expect `uriSchemes: ["m3u"]`)
      - `playlists_create` with `name: "mcp-smoke"` and `trackUris: ["file:///music/tone-440.wav"]` (expect `m3u:mcp-smoke.m3u8`, `trackCount: 1`)
      - `playlists_create` with `name: "MCP-smoke"` (expect the duplicate-name error)
      - `playlists_create` with `name: "x"` and `uriScheme: "youtube"` (expect the error listing `m3u`)
      - `playlists_add_tracks` with `file:///music/tone-523.wav` at `position: 0`, then a YouTube video URI from `library_search`
      - `playlists_get` (expect three tracks, positions 0-2, `tone-523.wav` first)
      - `playlists_create` with `name: "mcp-smoke-copy"` and `trackUris: ["m3u:mcp-smoke.m3u8"]` (expect `trackCount: 3`)
      - `playlists_create` with `name: "mcp-smoke-queue"` and `fromTracklist: true` (expect `trackCount` equal to the tracklist length from `tracklist_list`, or the empty-tracklist error if it is empty)
      - `playlists_remove_tracks` with position 1 and the wrong URI (expect the stale-position error), then with the right URI
      - `playlists_get` on a `youtube:playlist:` URI from `library_search` (expect the not-a-stored-playlist error naming `library_lookup`)
      - `playlists_delete` on `m3u:mcp-smoke.m3u8`, then again (expect not found); delete `mcp-smoke-copy` and `mcp-smoke-queue`
      - `playlists_list` (expect no `mcp-smoke` playlists)
  - Update `README.md`: the status line, and one Tools table row for each of the eight tools (toolset, read-only yes/no, one-line description). `test/docs.test.ts` must pass.
  - Run `openspec validate add-mixer-and-playlist-tools --strict` and `pnpm check`.

  Record each smoke call and its result, and paste the output of both commands, in the PR description.

## Workflow follow-up

- Review the diff against the specs (`/code-review` or the code-reviewer subagent), then `openspec verify` if available.
- Archive with `openspec archive add-mixer-and-playlist-tools` after `add-tracklist-tools` is archived (lead decision D-F).
