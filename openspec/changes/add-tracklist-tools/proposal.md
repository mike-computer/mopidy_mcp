# Proposal

## Why

Agents can find music with the `library` tools but cannot queue it. Mopidy plays only what is in its tracklist, so adding, ordering and inspecting the queue is the step between "found a URI" and "it plays". That includes "play my playlist", because Mopidy's `tracklist.add` silently adds nothing for a stored (m3u) playlist URI. The tracklist is also shared with every other Mopidy client, and it changes by itself in consume mode. The tools must therefore expose enough state (the current entry, the version) for an agent to act on positions safely, and must say when another client changed the tracklist during a call.

## What Changes

- **New `tracklist` toolset** with seven tools:
  - `tracklist_list` (read-only): one page of the queue with each entry's position and tlid, the current entry, the entry that plays next, the tracklist version and the four playback options. Pages are fetched with Mopidy's own `slice`, so a long tracklist is never transferred whole.
  - `tracklist_add`: add the tracks of up to 50 URIs (tracks, albums, stored playlists, ...) at the end or at a position. Stored-playlist URIs are expanded into their track URIs first.
  - `tracklist_remove` (destructive): remove entries by tlids or by URIs; reports what was removed and what was not found.
  - `tracklist_clear` (destructive): empty the tracklist, which also stops playback.
  - `tracklist_move`: move one entry or a block of entries to a new position; a target past the end means the end.
  - `tracklist_shuffle` (destructive): shuffle the whole tracklist or a range, for example only the upcoming entries.
  - `tracklist_set_options`: set any of `random`, `repeat`, `single` and `consume` in one call; only options that differ from the current value are sent.
- **Concurrent-change guard**: `tracklist_add`, `tracklist_move` and `tracklist_shuffle` accept an optional `expectedVersion`. When it no longer matches Mopidy's tracklist version, the tool changes nothing and asks the agent to list the tracklist again.
- **Concurrent-change report**: every mutating tool reads the version before and after its change. Mopidy adds exactly 1 per change, so any other difference produces a `warning` telling the agent that another client changed the tracklist and that it should list again.
- **Safe removal**: the tool never sends Mopidy a remove request with empty criteria. Mopidy 4.0.5 then removes every other entry and returns the wrong list (design.md, R6).
- **New precondition-error category** (`server-runtime`): requests that conflict with the current state fail as `Cannot <operation>: <reason>. <next step>`. One class, `MopidyPreconditionError`, plus builders for the tracklist cases: empty tracklist, position out of range, tlids not in the tracklist, version changed, tracklist full, and empty stored playlists.
- **Shared code added for this capability**, named in design.md D10 so that `add-playback-tools` and `add-mixer-and-playlist-tools` extend it instead of duplicating it:
  - in `src/mopidy/`:
    - `MopidyPreconditionError` and its builders, and `MopidyServerError.mopidyType`
    - the `tracklistApi` façade (with `TracklistCriteria`), the `playbackApi` façade (`getCurrentTlTrack` only) and the `playlistsApi` façade (`lookup` and `getUriSchemes` only)
    - `PlaylistModel`
  - `expandPlaylistUris` in `src/tools/uri.ts` and `pageNextOffset` in `src/tools/pagination.ts`
  - the fake Mopidy's `tracklist`, `playback` and `playlists` objects and its per-method `failOn`

## Dependencies

- **`add-library-tools` is merged and archived.** This change reuses its shared conventions by name and location, and does not redefine them (`openspec/changes/archive/2026-12-16-add-library-tools/design.md`, S1-S7):
  - `TlTrackModel` in `src/mopidy/models.ts` (S1)
  - the façade pattern and `controller()` in `src/mopidy/lib.ts` (S2)
  - `formatTlTrack` / `tlTrackOutput` in `src/tools/format.ts` (S3)
  - `pageInput` / `pageOutput` in `src/tools/pagination.ts` (S4)
  - `urisField`, `uriScheme` and `assertSchemesEnabled` in `src/tools/uri.ts` (S5)
  - `MopidyUnknownUriError` and `MopidyServerError` in `src/mopidy/errors.ts` (S6, library D8)
  - `respond`, `calls`, `unexpectedCalls` and `failNext` of `test/helpers/fake-mopidy.ts` (S7)
- **Merge order** (lead decision D-F): this change merges before `add-playback-tools` and `add-mixer-and-playlist-tools`. Those two extend the files listed in design.md D10 and may then be implemented in parallel.

## Capabilities

### New Capabilities

- `tracklist`: the `tracklist` toolset. It covers inspecting, adding to (including stored playlists), removing from, reordering and clearing Mopidy's play queue, and setting its playback options (random, repeat, single, consume).

### Modified Capabilities

- `server-runtime`: "Expected failures are tool results" gains the precondition-failure category, and a new requirement fixes the precondition message format (`Cannot <operation>: <reason>. <next step>`) and its item-list truncation. Only this change modifies that requirement; the other Wave 2 changes cite it.

## Out of Scope

- Owned by other changes in `openspec/ROADMAP.md`:
  - `add-playback-tools`: play (including playing a given tlid), pause, resume, stop, next, previous, seek, the current track's details, stream title and `history`. `tracklist_list` reports only the current entry's tlid and position. `tracklist_add` does not start playback.
  - `add-mixer-and-playlist-tools`: volume and mute; listing, viewing, creating, editing and deleting stored playlists (`playlists_*`); saving the tracklist as a playlist (`fromTracklist`, lead decision D-E). It extends `playlistsApi` and reuses `expandPlaylistUris`.
  - Wave 5: forwarding Mopidy's `tracklist_changed` and `options_changed` events as MCP notifications, and MCP resources for the current tracklist.
  - `add-library-tools` (merged): finding URIs (browse, search, lookup). `tracklist_add` takes URIs; it does not search.
- Mopidy methods not exposed (reasons in design.md D1):
  - `tracklist.filter`, `get_tl_tracks`, `get_tracks`, `get_next_tlid` and `get_previous_tlid`.
  - the deprecated `eot_track`, `next_track` and `previous_track`.
  - the deprecated `tracks` argument of `add`.
  - remove criteria other than `tlid` and `uri`.
- Expanding playlists nested inside a stored playlist. Only one level is expanded (design.md D4).
- A true compare-and-set on the version. Mopidy has none, so `expectedVersion` is checked by a separate request just before the change (design.md D8).

## Impact

- **Code**:
  - New:
    - `src/mopidy/tracklist.ts`, `src/mopidy/playback.ts`, `src/mopidy/playlists.ts`
    - `src/tools/tracklist.ts`
    - their tests
  - Changed:
    - `src/mopidy/errors.ts`: `MopidyPreconditionError` and builders; `MopidyServerError.mopidyType`; the private URI-list renderer generalised to tlids.
    - `src/mopidy/client.ts`: `mapError` sets `mopidyType`.
    - `src/mopidy/models.ts`: `PlaylistModel`.
    - `src/tools/uri.ts`: `expandPlaylistUris`.
    - `src/tools/pagination.ts`: `pageNextOffset`.
    - `src/server.ts`: register `tracklistTools`.
    - `test/helpers/fake-mopidy.ts`: `tracklist`, `playback`, `playlists`, `failOn`.
    - `test/__snapshots__/tools.json` and the `README.md` tool table.
- **Libraries, checked against the installed versions**:
  - `mopidy` 1.3.0 (`node_modules/mopidy/src/mopidy.d.ts`, `src/mopidy.js`):
    - `mopidy.tracklist`: `add({ uris, at_position })`, `remove({ criteria })`, `clear()`, `move({ start, end, to_position })`, `shuffle({ start, end })`, `slice({ start, end })`, `index({ tlid })`.
    - Also on `mopidy.tracklist`: `getLength()`, `getVersion()`, `getEotTlid()`, and `get`/`set` for `Random`, `Repeat`, `Single` and `Consume`.
    - `mopidy.playback.getCurrentTlTrack()`.
    - `mopidy.playlists.lookup({ uri })` and `getUriSchemes()`.
    - The `.d.ts` describes Mopidy 3.0.2, so params and result shapes come from `core.describe` and real calls on the dev server (Mopidy 4.0.5).
  - `zod` 4.6.7: input and output schemas; `refine` for "exactly one of" and "at least one of".
  - `@modelcontextprotocol/server` 2.5.0: input validation failures already become `isError` results without calling the handler.
- **Dependencies**: none added.
