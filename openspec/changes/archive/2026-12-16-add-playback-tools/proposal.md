# Proposal

## Why

Once the library tools find music and the tracklist tools queue it, agents still cannot play, pause, skip or seek it, or tell what is playing. Mopidy's raw playback API is also easy to misuse. On Mopidy 4.0.5 several calls fail silently or do something unexpected:

- `play` on an empty tracklist does nothing.
- `play` with an unknown tlid plays a different track.
- `play` while already playing restarts the track.
- `play` of an unplayable track while another plays leaves the state `playing` with the old tlid and no audio, and Mopidy keeps the failed track as a hidden pending track.
- `pause` while stopped leaves a "paused" state with no track.
- `seek` while stopped either starts playback or leaves a hidden position that the next play starts from.
- `seek` past the end skips to the next track.
- `next` or `previous` at the ends of the tracklist, or onto an unplayable track at the ends, stops playback and clears the current track.
- With the consume option on, `stop` and `next` while playing or paused, and `play` while playing, remove the track that was playing from the tracklist.
- `play`, `next` and `previous` answer only after the backend has resolved the new track, which took 9.5 to 14.1 s for YouTube, close to the 15 s call timeout.

This change gives agents a small playback toolset that turns these cases into clear results and errors (evidence in design.md, Context).

## Dependencies

**This change depends on `add-library-tools` (merged and archived) and `add-tracklist-tools`.** Per the lead's decision D-F in `openspec/ROADMAP.md`, it is implemented and merged after `add-tracklist-tools` is merged, and may be implemented in parallel with `add-mixer-and-playlist-tools`. It reuses their shared pieces by name and location and does not change either change's artifacts.

- From `add-library-tools` (`openspec/changes/archive/2026-12-16-add-library-tools/design.md`, "Shared conventions for later capabilities"):
  - S1 wire models in `src/mopidy/models.ts`
  - S2 the controller façade pattern and `controller()` in `src/mopidy/lib.ts`
  - S3 `formatTlTrack` / `tlTrackOutput` in `src/tools/format.ts`, and the `positionMs` millisecond convention
  - S4 `pageInput` / `paginate` in `src/tools/pagination.ts`
  - S6 `MopidyUnsupportedError`
  - S7 the strict fake with `respond`, `calls` and `unexpectedCalls`
- From `add-tracklist-tools` design.md D10 (lead decisions D-A and D-C):
  - `MopidyPreconditionError(operation, reason, nextStep)` and the builders `emptyTracklistError(operation)` and `notInTracklistError(operation, items)` in `src/mopidy/errors.ts`
  - its `server-runtime` requirements for precondition errors, which this change cites and does not modify
  - `tracklistApi` in `src/mopidy/tracklist.ts` (`getLength`, `index`), which this change extends
  - `playbackApi` in `src/mopidy/playback.ts` (only `getCurrentTlTrack`), which this change extends
  - the fake's `tracklist` and `playback` objects and `fake.failOn(method, message, data?)`
  - the tool names `tracklist_add`, `tracklist_list` and `tracklist_set_options` in error messages

## What Changes

- **New `playback` toolset** with eight tools:
  - `playback_get_status` (read-only) reports the state, the current track with its tlid, `positionMs` and the stream title in one call. It replaces five Mopidy getters.
  - `playback_play` plays a track by tlid. Without a tlid it resumes when paused, or starts the current or first track when stopped. This folds Mopidy's `resume` into play. It does not restart a track that is already playing. It rejects an empty tracklist and unknown tlids before sending `play`. It succeeds only when the requested playback has started, and reports a track that does not start, also when Mopidy keeps claiming the old track plays.
  - `playback_pause` and `playback_stop`.
  - `playback_next` and `playback_previous`. Each refuses to run off the end of the tracklist, where Mopidy would stop and clear the current track, and reports a skip onto an unplayable track that leaves playback stopped, or that leaves the old track current.
  - `playback_seek` takes `positionMs`. It refuses to seek while stopped, past the track's duration, or in a track without a known duration.
  - `playback_get_history` (read-only) is a paginated list of recently played tracks, newest first, with `playedAtMs`.
- Every control tool returns the same status object as `playback_get_status`, so an agent sees the outcome without a second call.
- The descriptions of `playback_play`, `playback_stop` and `playback_next` state that consume mode removes the track that was playing (or paused, for stop and next). No tool is marked destructive (design.md D9).
- The play, next and previous commands wait for the configured call timeout or 45 s, whichever is longer, and a timeout of one of them returns a playback-specific message that warns against restarting the track (design.md P3).
- **Additions to shared code** (design.md, "Additions to the shared conventions"):
  - `PlaybackStateModel` and `HistoryEntryModel` in `src/mopidy/models.ts`
  - the playback methods added to `playbackApi`
  - `getNextTlid` and `getPreviousTlid` added to `tracklistApi`
  - a new `src/mopidy/history.ts`
  - the matching fake methods, a new fake `history` object, and a per-method `fake.hangOn(method)`
  - no new error class in `src/mopidy/errors.ts`: every precondition failure is a `MopidyPreconditionError`
  - an optional per-call timeout override, `call(request, { timeoutMs })`, on `MopidyClient` in `src/mopidy/client.ts`
- `core.playback.set_state` is not exposed. Mopidy marks it as an internal API that changes core state without touching audio (design.md D1).

## Capabilities

### New Capabilities

- `playback`: the `playback` toolset. It controls and reports Mopidy playback of the tracklist (play, pause, stop, skip, seek, status) and gives read-only access to the playback history. It is backend-agnostic.

### Modified Capabilities

- `mopidy-connection`: the "Per-call timeout" requirement allows a tool requirement to give a named command a longer timeout, which the playback commands use (design.md P3).

The tools follow the existing `server-runtime` conventions, including those `add-library-tools` added (compact track rendering, milliseconds, pagination, unsupported-operation errors) and the precondition-error requirements that `add-tracklist-tools` adds. That change alone carries the `server-runtime` delta for them (D-A).

## Out of Scope

- Owned by other changes in `openspec/ROADMAP.md`:
  - `add-tracklist-tools`: adding, removing, clearing, moving and shuffling tracks, listing the tracklist, playing stored playlists by adding them (D-D), and the playback options random, repeat, single and consume. Error messages here point to `tracklist_add`, `tracklist_list` and `tracklist_set_options`, and do not reimplement them. The precondition error class and its builders are also its own.
  - `add-mixer-and-playlist-tools`: volume and mute, stored playlists, and saving the tracklist as a playlist (D-E).
  - `add-library-tools`: browsing, searching and looking up URIs.
  - Wave 5: Mopidy events (`playback_state_changed`, `stream_title_changed`, `seeked`, ...) as MCP notifications, and MCP resources for the current state. This change polls briefly instead (design.md D4).
- Playing a URI directly. The agent calls `tracklist_add`, then `playback_play` with the returned tlid.
- `core.playback.set_state` (internal API), Mopidy's separate getters, and `core.history.get_length` (design.md D1).
- Detecting or clearing Mopidy's hidden pending track before a command. Mopidy has no API for it (design.md P19).
- Clearing or editing the history. Mopidy has no API for either.

## Impact

- **Code**
  - New:
    - `src/mopidy/history.ts`, `src/tools/playback.ts`
    - tests: `src/mopidy/history.test.ts`, `src/tools/playback.test.ts`
  - Changed:
    - `src/mopidy/playback.ts` and its test (playback methods)
    - `src/mopidy/tracklist.ts` and its test (`getNextTlid`, `getPreviousTlid`)
    - `src/mopidy/models.ts` (two types)
    - `src/server.ts` (register `playbackTools`)
    - `src/mopidy/client.ts` and its test (per-call timeout override)
    - `test/helpers/fake-mopidy.ts` and `test/helpers/fake-mopidy.test.ts` (fake methods, `history`, `hangOn`)
    - `test/__snapshots__/tools.json`
    - `README.md` tool table and status line
  - Not changed: `src/mopidy/errors.ts`, `src/tools/registry.ts`, the `server-runtime` spec.
- **Libraries, checked against the installed versions**
  - `mopidy` 1.3.0. It builds the controller methods at runtime from `core.describe` (`_createApi` in `node_modules/mopidy/src/mopidy.js`) and passes the params object through unchanged, so Mopidy 4's snake_case names (`time_position`, `tlid`) are sent as they are. The change uses:
    - `mopidy.playback`: `play`, `pause`, `stop`, `next`, `previous`, `seek`, `getState`, `getCurrentTlTrack`, `getTimePosition`, `getStreamTitle`
    - `mopidy.tracklist`: `getNextTlid`, `getPreviousTlid`, plus `getLength` and `index` through the tracklist façade
    - `mopidy.history.getHistory`

    Its `.d.ts` describes Mopidy 3.0.2 and is wrong for Mopidy 4: `play` takes no `tl_track`, and `getHistory` returns `[timestamp, Ref][]`. The façades hold the casts.
  - Mopidy 4.0.5 core API: method names and params from `core.describe`, behaviour from `mopidy/core/_playback.py`, `_tracklist.py` and `_history.py` in the dev container.
  - `zod` 4.6.7 and `@modelcontextprotocol/server` 2.5.0, as `add-library-tools` uses them (input validation failures are already `isError` results).
  - `vitest` 5.1.2 fake timers for the D4 wait.
- **Dependencies**: none added.
