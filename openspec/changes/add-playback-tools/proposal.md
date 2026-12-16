# Proposal

## Why

Once the library tools find music and the tracklist tools queue it, agents still cannot play, pause, skip or seek it, or tell what is playing. Mopidy's raw playback API is also easy to misuse. On Mopidy 4.0.5 several calls fail silently or do something unexpected:

- `play` on an empty tracklist does nothing.
- `play` with an unknown tlid plays a different track.
- `play` while already playing restarts the track.
- `pause` while stopped leaves a "paused" state with no track.
- `seek` while stopped either starts playback or leaves a hidden position that the next play starts from.
- `seek` past the end skips to the next track.
- `next` or `previous` at the ends of the tracklist stops playback and clears the current track.

This change gives agents a small playback toolset that turns these cases into clear results and errors (evidence in design.md, Context).

## Dependencies

**This change depends on `add-library-tools` and `add-tracklist-tools`, and must be merged after both.** The Wave 2 merge order is tracklist first, then playback. Implementation starts only once both are on `main`. This change reuses their shared pieces by name and location and does not change either change's artifacts.

- From `add-library-tools` design.md, "Shared conventions for later capabilities":
  - S1 wire models in `src/mopidy/models.ts`
  - S2 the controller façade pattern and `controller()` in `src/mopidy/lib.ts`
  - S3 `formatTlTrack` / `tlTrackOutput` in `src/tools/format.ts`, and the `positionMs` millisecond convention
  - S4 `pageInput` / `paginate` in `src/tools/pagination.ts`
  - S6 `MopidyUnsupportedError`
  - S7 the strict fake with `respond` and `unexpectedCalls`
- From `add-tracklist-tools` design.md D10:
  - `MopidyNotInTracklistError` in `src/mopidy/errors.ts`, for an unknown tlid
  - `tracklistApi` in `src/mopidy/tracklist.ts`: `getLength` and `index`
  - `playbackApi` in `src/mopidy/playback.ts`, which this change extends
  - the fake's `tracklist` and `playback` objects, which this change extends
  - `pageNextOffset`, used through `paginate`
  - the tool names `tracklist_add`, `tracklist_list` and `tracklist_set_options` in error messages

## What Changes

- **New `playback` toolset** with eight tools:
  - `playback_get_status` (read-only) reports the state, the current track with its tlid, `positionMs` and the stream title in one call. It replaces five Mopidy getters.
  - `playback_play` plays a track by tlid. Without a tlid it resumes when paused, or starts the current or first track when stopped. This folds Mopidy's `resume` into play. It does not restart a track that is already playing. It rejects an empty tracklist and unknown tlids before sending `play`, and it reports a track that does not start.
  - `playback_pause` and `playback_stop`.
  - `playback_next` and `playback_previous`. Each refuses to run off the end of the tracklist, where Mopidy would stop and clear the current track.
  - `playback_seek` takes `positionMs`. It refuses to seek while stopped, past the track's duration, or in a track without a known duration.
  - `playback_get_history` (read-only) is a paginated list of recently played tracks, newest first, with `playedAtMs`.
- Every control tool returns the same status object as `playback_get_status`, so an agent sees the outcome without a second call.
- **Additions to shared code** (flagged for the lead in design.md, "Additions to the shared conventions"):
  - a `MopidyStateError` for playback-state preconditions such as "playback is stopped"
  - `PlaybackStateModel` and `HistoryEntryModel` in `src/mopidy/models.ts`
  - `getNextTlid` and `getPreviousTlid` added to `tracklistApi`
  - the playback methods added to `playbackApi`
  - a new `src/mopidy/history.ts`
  - the matching fake methods, plus a new fake `history` object
- `core.playback.set_state` is not exposed. Mopidy marks it as an internal API that changes core state without touching audio (design.md D1).

## Capabilities

### New Capabilities

- `playback`: the `playback` toolset. It controls and reports Mopidy playback of the tracklist (play, pause, stop, skip, seek, status) and gives read-only access to the playback history. It is backend-agnostic.

### Modified Capabilities

None. The tools follow the existing `server-runtime` conventions, including those `add-library-tools` adds (compact track rendering, milliseconds, pagination, unsupported-operation errors).

## Out of Scope

- Owned by other changes in `openspec/ROADMAP.md`:
  - `add-tracklist-tools`: adding, removing, clearing, moving and shuffling tracks, listing the tracklist, and the playback options random, repeat, single and consume. Error messages here point to `tracklist_add`, `tracklist_list` and `tracklist_set_options`, and do not reimplement them.
  - `add-mixer-and-playlist-tools`: volume and mute, and stored playlists.
  - `add-library-tools`: browsing, searching and looking up URIs.
  - Wave 5: Mopidy events (`playback_state_changed`, `stream_title_changed`, `seeked`, ...) as MCP notifications, and MCP resources for the current state. This change polls briefly instead (design.md D4).
- Playing a URI directly. The agent calls `tracklist_add`, then `playback_play` with the returned tlid.
- `core.playback.set_state` (internal API), Mopidy's separate getters, and `core.history.get_length` (design.md D1).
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
    - `src/mopidy/errors.ts` (`MopidyStateError`)
    - `src/server.ts` (register `playbackTools`)
    - `test/helpers/fake-mopidy.ts`
    - `test/__snapshots__/tools.json`
    - `README.md` tool table and status line
- **Libraries, checked against the installed versions**
  - `mopidy` 1.3.0. It builds the controller methods at runtime from `core.describe` (`_createApi` in `node_modules/mopidy/src/mopidy.js`) and passes the params object through unchanged, so Mopidy 4's snake_case names (`time_position`, `tlid`) are sent as they are. The change uses:
    - `mopidy.playback`: `play`, `pause`, `stop`, `next`, `previous`, `seek`, `getState`, `getCurrentTlTrack`, `getTimePosition`, `getStreamTitle`
    - `mopidy.tracklist`: `getNextTlid`, `getPreviousTlid`, plus `getLength` and `index` through the tracklist façade
    - `mopidy.history.getHistory`

    Its `.d.ts` describes Mopidy 3.0.2 and is wrong for Mopidy 4: `play` takes no `tl_track`, and `getHistory` returns `[timestamp, Ref][]`. The façades hold the casts.
  - Mopidy 4.0.5 core API: method names and params from `core.describe`, behaviour from `mopidy/core/_playback.py` and `_history.py` in the dev container.
  - `zod` 4.6.7 and `@modelcontextprotocol/server` 2.5.0, as `add-library-tools` uses them (input validation failures are already `isError` results).
- **Dependencies**: none added.
