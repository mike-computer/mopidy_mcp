# Proposal

## Why

Agents can find music with the `library` tools but cannot queue it: Mopidy plays only what is in its tracklist, so adding, ordering and inspecting the queue is the step between "found a URI" and "it plays". The tracklist is also shared with every other Mopidy client (and changes by itself in consume mode), so the tools must expose enough state (the current entry, the version) for an agent to act on positions safely.

## What Changes

- **New `tracklist` toolset** with seven tools:
  - `tracklist_list` (read-only): one page of the queue with each entry's position and tlid, the current entry, the entry that plays next, the tracklist version and the four playback options. Pages are fetched with Mopidy's own `slice`, so a long tracklist is never transferred whole.
  - `tracklist_add`: add the tracks of up to 50 URIs (tracks, albums, playlists, ...) at the end or at a position.
  - `tracklist_remove` (destructive): remove entries by tlids or by URIs; reports what was removed and what was not found.
  - `tracklist_clear` (destructive): empty the tracklist, which also stops playback.
  - `tracklist_move`: move one entry or a block of entries to a new position.
  - `tracklist_shuffle` (destructive): shuffle the whole tracklist or a range, for example only the upcoming entries.
  - `tracklist_set_options`: set any of `random`, `repeat`, `single` and `consume` in one call; only options that differ from the current value are sent.
- **Concurrent-change guard**: `tracklist_add`, `tracklist_move` and `tracklist_shuffle` accept an optional `expectedVersion`. When it no longer matches Mopidy's tracklist version, the tool changes nothing and asks the agent to list the tracklist again. Every tracklist tool result reports the version.
- **Safe removal**: the tool never sends Mopidy a remove request with empty criteria. Mopidy 4.0.5 then removes every other entry and returns the wrong list (see design.md, Context).
- **Shared code added for this capability** (named in design.md D10 so parallel changes do not duplicate it): three tracklist error classes in `src/mopidy/errors.ts`, `tracklistApi` in `src/mopidy/tracklist.ts`, `playbackApi(...).getCurrentTlid()` in `src/mopidy/playback.ts`, a `pageNextOffset` helper in `src/tools/pagination.ts`, and `tracklist` and `playback` controllers on the fake Mopidy.

## Dependencies

- **Requires `add-library-tools` to be merged first.** This change reuses its shared conventions S1-S7 (design.md of `add-library-tools`, "Shared conventions for later capabilities") by name and location, and does not redefine them:
  - `TlTrackModel` (S1)
  - the controller façade pattern and `controller()` (S2)
  - `formatTlTrack` / `tlTrackOutput` (S3)
  - `durationMs` (S3)
  - `pageInput` / `pageOutput` (S4)
  - `urisField` / `assertSchemesEnabled` (S5)
  - `MopidyUnknownUriError` / `MopidyUnsupportedError` and the `MopidyServerError` detail (S6, D8)
  - the strict fake with `respond`, `calls` and `unexpectedCalls` (S7)

## Capabilities

### New Capabilities

- `tracklist`: the `tracklist` toolset. It covers inspecting, adding to, removing from, reordering and clearing Mopidy's play queue, and setting its playback options (random, repeat, single, consume).

### Modified Capabilities

None. The tool conventions (compact rendering, pagination, URI validation, unknown-URI errors) are the `server-runtime` requirements that `add-library-tools` adds; this change follows them without changing them.

## Out of Scope

- Owned by other changes in `openspec/ROADMAP.md`:
  - `add-playback-tools`: play (including playing a given tlid), pause, resume, stop, next, previous, seek, the current track's details, stream title and `history`. `tracklist_list` reports only the current entry's tlid and position.
  - `add-mixer-and-playlist-tools`: volume, mute, and stored playlists (`playlists.*`), including saving the tracklist as a playlist.
  - Wave 5: forwarding Mopidy's `tracklist_changed` and `options_changed` events as MCP notifications, and MCP resources for the current tracklist.
  - `add-library-tools`: finding URIs (browse, search, lookup). `tracklist_add` takes URIs; it does not search.
- Mopidy methods not exposed (reasons in design.md D1):
  - `tracklist.filter`, `get_tl_tracks`, `get_tracks`, `get_next_tlid` and `get_previous_tlid`.
  - the deprecated `eot_track`, `next_track` and `previous_track`.
  - the deprecated `tracks` argument of `add`.
  - remove criteria other than `tlid` and `uri`.
- A true compare-and-set on the version. Mopidy has none, so `expectedVersion` is checked by a separate request just before the change (design.md D8).

## Impact

- **Code**:
  - New: `src/mopidy/tracklist.ts`, `src/mopidy/playback.ts` (only `getCurrentTlid`, unless `add-playback-tools` has already created it), `src/tools/tracklist.ts`, and their tests.
  - Changed:
    - `src/mopidy/errors.ts`: three new errors.
    - `src/tools/pagination.ts`: `pageNextOffset`.
    - `src/server.ts`: register `tracklistTools`.
    - `test/helpers/fake-mopidy.ts`: `tracklist` and `playback` controllers.
    - `test/__snapshots__/tools.json` and the `README.md` tool table.
- **Libraries, checked against the installed versions**:
  - `mopidy` 1.3.0 (`node_modules/mopidy/src/mopidy.d.ts`, `src/mopidy.js`):
    - `mopidy.tracklist.add({ uris, at_position })`, `remove({ criteria })`, `clear()`, `move({ start, end, to_position })`, `shuffle({ start, end })`, `slice({ start, end })`, `index({ tlid })`.
    - `getLength()`, `getVersion()`, `getEotTlid()`, and `get`/`set` for `Random`, `Repeat`, `Single` and `Consume`.
    - `mopidy.playback.getCurrentTlid()`, which mopidy.js generates at runtime from `core.describe` (`snakeToCamel` in `_createApi`) but which is missing from its `.d.ts`.
    - The `.d.ts` describes Mopidy 3.0.2, so params and result shapes come from `core.describe` and real calls on the dev server (Mopidy 4.0.5).
  - `zod` 4.6.7: input and output schemas; `refine` for "exactly one of" and "at least one of".
  - `@modelcontextprotocol/server` 2.5.0: input validation failures already become `isError` results without calling the handler.
- **Dependencies**: none added.
