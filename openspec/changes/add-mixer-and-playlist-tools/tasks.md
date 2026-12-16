# Tasks

Rules for every task:
- Start only after `add-library-tools` is merged: its S1-S7 files must exist on `main`. Rebase this branch first.
- Write or extend the named test first, run it, and see it fail. Then implement until it passes and `pnpm check` passes.
- Test names contain the spec scenario titles they cover, verbatim (`test/spec-coverage.test.ts` enforces this).
- No task except 6.2 needs a live Mopidy. Tests use `FakeMopidy` through a real `MopidyClient` (`test/helpers/fake-client.ts`), and tool tests call tools through an in-memory MCP client (`test/helpers/connect.ts`) against `createServer`.
- Every tool test file asserts `expect(fake.unexpectedCalls).toEqual([])` in an `afterEach` (S7), so each test scripts every Mopidy method it expects with `fake.respond(...)`.
- Mopidy result shapes come from design.md Context, not from the mopidy.js types. File and helper names are fixed by design.md D13-D14 and the shared conventions S1-S7.

## 1. Shared groundwork

- [ ] 1.1 In `src/mopidy/errors.ts`, add the optional `nextStep` argument to `MopidyUnknownUriError` and the new `MopidyPreconditionError(operation, reason, nextStep)` (design D14). Verify with tests in `src/mopidy/errors.test.ts`:
  - server-runtime "Unknown URI message with a specific source": `MopidyUnknownUriError(["m3u:Gone.m3u8"], undefined, "Copy the URI exactly from playlists_list, then retry.")` contains `playlists_list` and not `library_search`
  - server-runtime "Conflict message names the cause and a next step": the message is `Cannot <operation>: <reason>. <nextStep>`
  - both go through `toErrorResult()`
  - the existing tests for server-runtime "Failure while Mopidy is offline", "Unknown URI message lists enabled schemes", "Unknown URI message for an enabled scheme" and "Long URI lists are truncated in messages" pass unchanged. These scenarios are carried over verbatim in this change's MODIFIED requirements.
- [ ] 1.2 Add `mixer` and `playlists` controller objects to `test/helpers/fake-mopidy.ts`, routed through `invoke` under their Mopidy names (D14, S7). Verify with new cases in `test/helpers/fake-mopidy.test.ts`:
  - `fake.respond("core.mixer.get_volume", 37)` makes `mixer.getVolume()` resolve to 37
  - `playlists.save({ playlist })` is recorded in `calls` with its params
  - `hangNext` and `goOffline` apply to `playlists` calls
  - unscripted `core.playlists.delete` lands in `unexpectedCalls`.
- [ ] 1.3 Add `PlaylistModel` to `src/mopidy/models.ts`, plus `src/mopidy/mixer.ts` (`mixerApi`) and `src/mopidy/playlists.ts` (`playlistsApi`) on `controller()` (D14, S2). Verify with `src/mopidy/mixer.test.ts` and `src/mopidy/playlists.test.ts` that each façade method sends the Mopidy method and named params recorded by the fake:
  - `core.mixer.set_volume` with `{ volume: 40 }`; `core.mixer.get_volume` with no params
  - `core.playlists.create` with `{ name }` only when `uriScheme` is undefined, and with `{ name, uri_scheme: "m3u" }` when given
  - `core.playlists.save` with `{ playlist }`; `core.playlists.delete` with `{ uri }`

  `pnpm depcruise` must pass (only `src/mopidy/**` imports `mopidy`).

## 2. Mixer tools

All tests live in `src/tools/mixer.test.ts`.

- [ ] 2.1 Add `src/tools/mixer.ts` with `mixer_get_state` (D2) and export `mixerTools`; add it to `ALL_TOOLS` in `src/server.ts`. Create `src/tools/mixer.test.ts` with the `unexpectedCalls` `afterEach`. Verify with tests for mixer "Read volume and mute", "Mixer state unknown" (assert no `isError`) and "Mixer state while Mopidy is offline" (fake timers past the 5 s wait).
- [ ] 2.2 Add `mixer_set_state` with absolute `volume` and `mute` (D3 steps 2-4, refinements). Verify with tests for mixer:
  - "Set an absolute volume" (assert the order of `fake.calls`: `set_volume`, then the two reads)
  - "Set volume and unmute together" (`set_volume` before `set_mute`)
  - "Mute only"
  - "Volume input out of range or contradictory" (three calls; `fake.calls` stays empty)
  - "Mopidy has no mixer" (message names `mixer` and `[audio]`)
  - "Mute rejected by the mixer"
  - "Volume change times out" (`hangNext`, fake timers past `callTimeoutMs`)
- [ ] 2.3 Add `volumeChange` (D3 step 1, clamping). Verify with tests for mixer:
  - "Change the volume relatively"
  - "Relative change is clamped" (also -10 from 5 gives 0)
  - "Relative change without a known volume" (no `core.mixer.set_volume` in `fake.calls`)
  - "Mixer tools in read-only mode" and "Mixer set annotations" as `tools/list` protocol tests.

## 3. Playlist read tools

All tests live in `src/tools/playlists.test.ts`.

- [ ] 3.1 Add `src/tools/playlists.ts` with `playlists_list` (D4) and export `playlistsTools`; add it to `ALL_TOOLS`. Create `src/tools/playlists.test.ts` with the `unexpectedCalls` `afterEach`. Verify with tests for playlists "List playlists of all backends", "No playlists", "Playlist list is paginated" and "List playlists while Mopidy is offline".
- [ ] 3.2 Add `playlists_get` (D5) and the private `explainMissingPlaylist` helper (D6). Verify with tests for playlists:
  - "View a playlist's tracks" (assert the exact compact tracks with `position`)
  - "Playlist tracks are paginated"
  - "Playlist not found" (contains `playlists_list`, not `library_search`)
  - "Playlist URI whose scheme has no backend" (only `core.get_uri_schemes` is consulted after the lookup)
  - "URI of a backend without stored playlists" (`fake.uriSchemes` includes `youtube`, `core.playlists.get_uri_schemes` answers `["m3u"]`)

  Add one more test: when `core.playlists.get_uri_schemes` hangs during the explanation, the result is the timeout error (M21).

## 4. Adding tracks

- [ ] 4.1 Add the private `resolveTrackUris` helper and `playlists_add_tracks` (D10), without the write queue yet. Script `core.playlists.lookup`, `core.library.lookup` and `core.playlists.save`. Verify with tests for playlists:
  - "Append tracks to a playlist" (the saved `tracks` start with the looked-up A and B objects, deep-equal to what `lookup` returned, `__model__` included)
  - "Insert tracks at a position"
  - "Album URI adds all its tracks"
  - a test that duplicate `trackUris` are looked up once and added twice
- [ ] 4.2 Add the failure paths of `playlists_add_tracks`. Verify with tests for playlists:
  - "Unknown track URI adds nothing"
  - "Position beyond the end is rejected"
  - "Too many tracks in one addition"
  - "Add to a playlist that does not exist"
  - "Add to a playlist on a backend that cannot save"
  - "Playlist save times out"

  Each asserts that `core.playlists.save` is absent from `fake.calls`, except the last two.
- [ ] 4.3 Write the test for playlists "Concurrent additions to one playlist keep both" first: a stateful `respond` for `core.playlists.lookup` / `save`, and two `callTool`s started together and awaited with `Promise.all`. See it fail (one track lost). Then add the per-client write queue `exclusive(client, fn)` (D13) around `playlists_add_tracks` until it passes. Also verify that a failed write does not block the next one (a test where the first call's save fails and the second succeeds).

## 5. Create, remove, delete

- [ ] 5.1 Add `playlists_create` (D7) inside the write queue, reusing `resolveTrackUris`. Verify with tests for playlists:
  - "Create an empty playlist" (`fake.calls` shows `create` params without `uri_scheme`)
  - "Create a playlist in a chosen backend"
  - "Create a playlist with tracks" (`core.library.lookup` precedes `core.playlists.create` in `fake.calls`)
  - "Create with an unknown track URI creates nothing"
  - "Create refuses an existing name"
  - "Create in a scheme without playlist support"
  - "No backend stores playlists"
  - "Backend declines to create"

  Add one more test for M20: create succeeds, save answers null; the message names the created URI and `playlists_delete`.
- [ ] 5.2 Add `playlists_remove_tracks` (D11) inside the write queue. Verify with tests for playlists "Remove tracks by position", "Duplicate positions are rejected" (nothing sent), "Stale position is rejected" and "Position past the end is rejected". Each rejection asserts that `core.playlists.save` is absent from `fake.calls`.
- [ ] 5.3 Add `playlists_delete` (D12) inside the write queue. Verify with tests for playlists "Delete a playlist", "Delete a playlist that does not exist" (no `core.playlists.delete` in `fake.calls`) and "Backend refuses to delete".
- [ ] 5.4 Verify playlists "Playlist tools in read-only mode" and "Playlist write tool annotations" with `tools/list` protocol tests in `src/tools/playlists.test.ts`. Check that `test/invariants.test.ts` passes unchanged with the new tools, and update `test/__snapshots__/tools.json` with `pnpm vitest run --project unit test/tools-snapshot.test.ts -u`. Review the snapshot diff: eight new tools, existing tools unchanged.

## 6. Documentation and smoke run

- [ ] 6.1 Update `README.md`: the status line, and one Tools table row for each of the eight tools (toolset, read-only yes/no, one-line description). Verify `pnpm check` passes, including `test/docs.test.ts`.
- [ ] 6.2 Smoke run against the dev Mopidy. **Required**: the dev Mopidy is available, so this task is not optional and must not be ticked without the recorded results. It is not part of `pnpm check`. Other agents share this Mopidy, so first note the volume and mute from `mixer_get_state`, restore them at the end, and delete every playlist you create. Run `docker compose -f dev/mopidy/compose.yaml up -d --build`, then `pnpm inspect`, and call:
  - Mixer:
    - `mixer_get_state` (expect integers, not null, with the software mixer)
    - `mixer_set_state` with `volume: 37` (expect 37 read back)
    - with `volumeChange: 70` (expect 100), with `mute: true`, then with `volume: <original>` and `mute: <original>`
  - Playlists:
    - `playlists_list` (expect `uriSchemes: ["m3u"]`)
    - `playlists_create` with `name: "mcp-smoke"` and `trackUris: ["file:///music/tone-440.wav"]` (expect `m3u:mcp-smoke.m3u8`, `trackCount: 1`)
    - `playlists_create` with `name: "MCP-smoke"` (expect the duplicate-name error)
    - `playlists_create` with `name: "x"` and `uriScheme: "youtube"` (expect the error listing `m3u`)
    - `playlists_add_tracks` with `file:///music/tone-523.wav` at `position: 0`, then a YouTube video URI from `library_search`
    - `playlists_get` (expect three tracks, positions 0-2, `tone-523.wav` first)
    - `playlists_remove_tracks` with position 1 and the wrong URI (expect the stale-position error), then with the right URI
    - `playlists_get` on a `youtube:playlist:` URI from `library_search` (expect the not-a-stored-playlist error naming `library_lookup`)
    - `playlists_delete` on `m3u:mcp-smoke.m3u8`, then again (expect not found)
    - `playlists_list` (expect no `mcp-smoke`)

  Record each call and its result in the PR description.
- [ ] 6.3 Run `openspec validate add-mixer-and-playlist-tools --strict` and `pnpm check`. Verify both pass, and paste their output into the PR description.

## Workflow follow-up

- Review the diff against the specs (`/code-review` or the code-reviewer subagent), then `openspec verify` if available.
- Archive with `openspec archive add-mixer-and-playlist-tools` only after `add-library-tools` is archived. The `server-runtime` delta modifies a requirement that change adds.
