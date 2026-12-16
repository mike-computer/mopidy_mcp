# Proposal

## Why

Once the library tools find music, agents still cannot play, pause, skip or seek it, or tell what is playing. Mopidy's raw playback API is also easy to misuse. On Mopidy 4.0.5 several calls fail silently or do something unexpected:

- `play` on an empty tracklist does nothing.
- `play` with an unknown tlid plays a different track.
- `play` while already playing restarts the track.
- `pause` while stopped leaves a "paused" state with no track.
- `seek` while stopped starts playback.
- `seek` past the end skips to the next track.
- `next` or `previous` at the ends of the tracklist stops playback and clears the current track.

This change gives agents a small playback toolset that turns these cases into clear results and errors (evidence in design.md, Context).

## Dependency

**This change depends on `add-library-tools` and must be merged after it.** Implementation starts only once `add-library-tools` is on `main`. The change reuses that change's shared conventions S1-S7 (design.md of `add-library-tools`, "Shared conventions for later capabilities") by name and location:

- the wire models in `src/mopidy/models.ts`
- the controller façade pattern and `controller()` in `src/mopidy/lib.ts`
- `formatTlTrack` / `tlTrackOutput` in `src/tools/format.ts`
- the `positionMs` millisecond convention
- `pageInput` / `paginate` in `src/tools/pagination.ts`
- `MopidyUnsupportedError` in `src/mopidy/errors.ts`
- the strict fake with `respond` and `unexpectedCalls` in `test/helpers/fake-mopidy.ts`

It does not change any `add-library-tools` artifact.

## What Changes

- **New `playback` toolset** with eight tools:
  - `playback_get_status` (read-only) reports the state, the current track with its tlid, `positionMs` and the stream title in one call. It replaces five Mopidy getters.
  - `playback_play` plays a track by tlid. Without a tlid it resumes when paused, or starts the current or first track when stopped. This folds Mopidy's `resume` into play. It does not restart a track that is already playing. It rejects an empty tracklist and unknown tlids before sending `play`, and it reports a track that does not start.
  - `playback_pause` and `playback_stop`.
  - `playback_next` and `playback_previous`. Each refuses to run off the end of the tracklist, where Mopidy would stop and clear the current track.
  - `playback_seek` takes `positionMs`. It refuses to seek while stopped, past the track's duration, or in a track without a known duration.
  - `playback_get_history` (read-only) is a paginated list of recently played tracks, newest first, with `playedAtMs`.
- Every control tool returns the same status object as `playback_get_status`, so an agent sees the outcome without a second call.
- **Additions to the shared code** (flagged for the lead in design.md, "Additions to the shared conventions"):
  - a `MopidyStateError` for state preconditions such as "the tracklist is empty"
  - `PlaybackStateModel` and `HistoryEntryModel` in `src/mopidy/models.ts`
  - a minimal `src/mopidy/tracklist.ts` façade (`getLength`, `filter`, `getNextTlid`, `getPreviousTlid`) whose method names `add-tracklist-tools` must share
  - `playback`, `tracklist` and `history` controllers on the fake Mopidy
- `core.playback.set_state` is not exposed. Mopidy marks it as an internal API that changes core state without touching audio (design.md D1).

## Capabilities

### New Capabilities

- `playback`: the `playback` toolset. It controls and reports Mopidy playback of the tracklist (play, pause, stop, skip, seek, status) and gives read-only access to the playback history. It is backend-agnostic.

### Modified Capabilities

None. The tools follow the existing `server-runtime` conventions, including those `add-library-tools` adds (compact track rendering, milliseconds, pagination, unsupported-operation errors).

## Out of Scope

- Owned by other changes in `openspec/ROADMAP.md`:
  - `add-tracklist-tools`: adding, removing, clearing, moving and shuffling tracks, listing the tracklist, and the playback options random, repeat, single and consume. Error messages here point to "the tracklist" generically, not to its tool names (design.md D11).
  - `add-mixer-and-playlist-tools`: volume and mute, and stored playlists.
  - `add-library-tools`: browsing, searching and looking up URIs. This change only consumes its shared helpers.
  - Wave 5: Mopidy events (`playback_state_changed`, `stream_title_changed`, `seeked`, ...) as MCP notifications, and MCP resources for the current state. This change polls instead (design.md D4).
- Playing a URI directly, which would mean adding it to the tracklist and then playing it. That is a tracklist operation, and the agent combines the two toolsets.
- `core.playback.set_state` (internal API) and Mopidy's separate getters (design.md D1).
- Clearing or editing the history. Mopidy has no API for either.

## Impact

- **Code**
  - New:
    - `src/mopidy/playback.ts`, `src/mopidy/history.ts`
    - `src/mopidy/tracklist.ts`, unless `add-tracklist-tools` merged first; then add methods to it (design.md D10)
    - `src/tools/playback.ts`
    - tests: `src/mopidy/playback.test.ts`, `src/mopidy/history.test.ts`, `src/mopidy/tracklist.test.ts`, `src/tools/playback.test.ts`
  - Changed:
    - `src/mopidy/models.ts` (two types)
    - `src/mopidy/errors.ts` (`MopidyStateError`)
    - `src/server.ts` (register `playbackTools`)
    - `test/helpers/fake-mopidy.ts` (three controllers)
    - `test/__snapshots__/tools.json`
    - `README.md` tool table and status line
- **Libraries, checked against the installed versions**
  - `mopidy` 1.3.0. It builds the controller methods at runtime from `core.describe` (`_createApi` in `node_modules/mopidy/src/mopidy.js`) and passes the params object through unchanged, so Mopidy 4's snake_case names (`time_position`, `tlid`, `criteria`) are sent as they are. The change uses:
    - `mopidy.playback`: `play`, `pause`, `stop`, `next`, `previous`, `seek`, `getState`, `getCurrentTlTrack`, `getTimePosition`, `getStreamTitle`
    - `mopidy.tracklist`: `getLength`, `filter`, `getNextTlid`, `getPreviousTlid`
    - `mopidy.history.getHistory`

    Its `.d.ts` describes Mopidy 3.0.2 and is wrong for Mopidy 4 in three places: `play` takes no `tl_track`, `filter` criteria are numbers for `tlid`, and `getHistory` returns `[timestamp, Ref][]`. The façades hold the casts.
  - Mopidy 4.0.5 core API: method names and params from `core.describe`, behaviour from `mopidy/core/_playback.py` and `_history.py` in the dev container.
  - `zod` 4.6.7 and `@modelcontextprotocol/server` 2.5.0, as `add-library-tools` uses them (input validation failures are already `isError` results).
- **Dependencies**: none added.
