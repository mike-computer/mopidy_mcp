# Proposal

## Why

Agents can find music (`add-library-tools`) but cannot change the volume or keep a selection of tracks for later. Volume and mute are the most frequent requests after play and pause. Stored playlists are the only way Mopidy keeps a selection across sessions. The raw Mopidy playlist API is also unsafe for an agent: creating a playlist whose name already exists empties it, an unknown `uri_scheme` silently falls back to another backend, and `save` replaces the whole track list. An agent that edits from one page of results would drop the tracks it never saw.

## What Changes

- **New `mixer` toolset**
  - `mixer_get_state` (read-only): volume (0-100) and mute, each `null` when Mopidy cannot report it.
  - `mixer_set_state`: set an absolute `volume`, change it by `volumeChange` (clamped to 0-100), and/or set `mute`, in one call. Muting is applied before the volume and unmuting after it, so a new volume is never heard at the wrong mute state. Returns the state read back from Mopidy. Fails with an unsupported-operation error when Mopidy has no working mixer.
- **New `playlists` toolset**
  - `playlists_list` (read-only): stored playlists, paginated, plus the URI schemes of the backends that store playlists.
  - `playlists_get` (read-only): one playlist's name and tracks, paginated, each track with its 0-based `position`.
  - `playlists_create`: create a playlist, optionally in a chosen backend and with initial tracks, either from `trackUris` or from the current tracklist (`fromTracklist: true`). Refuses a name that already exists and a backend that does not store playlists, instead of letting Mopidy overwrite or fall back.
  - `playlists_add_tracks`: append or insert tracks into an existing playlist, either from `trackUris` or from the current tracklist (`fromTracklist: true`).
  - `trackUris` takes track, album and stored-playlist URIs. Album and other library URIs are expanded with `library.lookup`. Stored-playlist URIs are expanded with `expandPlaylistUris`, which `add-tracklist-tools` defines, because `library.lookup` does not resolve them. Only empty stored playlists fail with the shared empty-playlist error; an empty one next to other sources is skipped. Both tools take at most 100 URIs and at most 500 tracks per call.
  - `playlists_remove_tracks` (destructive): remove tracks by position. Each position must come with the URI the caller expects there, so a playlist that changed since it was read is not edited blindly.
  - `playlists_delete` (destructive): delete a playlist and report what was deleted.
  - Playlist edits read the full playlist and write it back inside the server, with the read and the write back to back, one write at a time per server process. No tool accepts a full replacement track list.
  - `playlists.refresh` and `playlists.get_items` are not exposed. `playlists.get_uri_schemes` is exposed only as a field of `playlists_list` (reasons in design.md).
- **Shared error addition** (in `src/mopidy/errors.ts`): an optional next step on the unknown-URI error, used in both of its messages, so a missing playlist points to `playlists_list` and not to the library tools. Requests that conflict with the current state (duplicate name, stale position, too many tracks, empty tracklist, only empty stored playlists) use `MopidyPreconditionError` and its builders `emptyTracklistError` and `emptyPlaylistsError`, which `add-tracklist-tools` introduces.

## Dependencies

- **`add-library-tools`** (merged and archived). This change reuses its shared conventions S1-S7 by name and file (`src/mopidy/models.ts`, the `<controller>Api` façade pattern and `libraryApi().lookup`, `src/tools/format.ts`, `src/tools/pagination.ts`, `src/tools/uri.ts`, `MopidyUnknownUriError` / `MopidyUnsupportedError`, and the fake Mopidy's `respond` / `calls` / `unexpectedCalls`). It does not redefine them.
- **`add-tracklist-tools`** (must be merged first). This change reuses, without redefining:
  - `MopidyPreconditionError` and its `server-runtime` requirement, the builders `emptyTracklistError(operation)` and `emptyPlaylistsError(operation, uris)`, and `quoteItems`, all in `src/mopidy/errors.ts`
  - `PlaylistModel` in `src/mopidy/models.ts`
  - the façades `src/mopidy/tracklist.ts` (`tracklistApi`: `getLength`, `slice`) and `src/mopidy/playlists.ts` (`playlistsApi`: `lookup`, `getUriSchemes`); this change adds `asList`, `create`, `save` and `delete` to `playlistsApi`
  - the fake's `tracklist` and `playlists` objects, `fake.playlistUriSchemes` and `fake.failOn`; this change extends the `playlists` object
  - `expandPlaylistUris(client, uris)` in `src/tools/uri.ts`, which returns `{ uris, emptyPlaylists }` (design.md D10, D14).

`add-playback-tools` and this change can be implemented in parallel once `add-tracklist-tools` is merged.

## Capabilities

### New Capabilities

- `mixer`: the `mixer` toolset: reading and changing Mopidy's volume and mute state.
- `playlists`: the `playlists` toolset: listing, viewing, creating, editing and deleting stored playlists, including saving the tracklist as a playlist, backend-agnostic, without losing tracks the caller did not see.

The roadmap assigns both toolsets to this one change. They share no code and are specified as two separate capabilities, so each can be archived into its own main spec.

### Modified Capabilities

- `server-runtime`: "Unknown URI errors name the enabled schemes" lets a tool name another source for the URI than the library tools, in both forms of the message.

## Out of Scope

- Owned by other changes in `openspec/ROADMAP.md`:
  - `add-playback-tools`: play, pause, seek, current track, playback state and history. Playing a stored playlist means adding its URI with `tracklist_add` and starting playback.
  - `add-tracklist-tools`: adding a stored playlist's tracks to the tracklist (`tracklist_add` expands stored-playlist URIs, and this change reuses that helper), every other tracklist edit, and the precondition-error category in `server-runtime`.
  - `add-library-tools`: resolving or searching tracks (used internally here), and playlists of backends that do not store playlists (for example YouTube playlists, which `library_lookup` resolves).
  - Wave 5: forwarding `volume_changed`, `mute_changed`, `playlist_changed`, `playlist_deleted` and `playlists_loaded` events, and MCP resources.
- Renaming a playlist and moving tracks inside a playlist. Both can be added later as new tools without a breaking change (design.md D9).
- `playlists.refresh` (design.md D8).
- Locking playlists against Mopidy clients other than this server (MPD clients, web UIs): Mopidy has no compare-and-swap.
- Configuring Mopidy's mixer or playlist backends.

## Impact

- **Code**:
  - New: `src/mopidy/mixer.ts`, `src/tools/mixer.ts`, `src/tools/playlists.ts`, and their tests (`src/mopidy/mixer.test.ts`, `src/tools/mixer.test.ts`, `src/tools/playlists.test.ts`).
  - Changed:
    - `src/mopidy/playlists.ts` (adds `asList`, `create`, `save`, `delete`) and `src/mopidy/playlists.test.ts`
    - `src/mopidy/errors.ts` (optional next step on `MopidyUnknownUriError`) and `src/mopidy/errors.test.ts`
    - `src/server.ts` (register `mixerTools`, `playlistsTools`)
    - `test/helpers/fake-mopidy.ts` (`mixer` object; more `playlists` methods)
    - `test/__snapshots__/tools.json`, `README.md` tool table
- **Libraries, checked against the installed versions**:
  - `mopidy` 1.3.0 (`node_modules/mopidy/src/mopidy.d.ts`, `src/mopidy.js` `_createApi`): `mopidy.mixer.getVolume()`, `setVolume({ volume })`, `getMute()`, `setMute({ mute })`; `mopidy.playlists.asList()`, `getUriSchemes()`, `lookup({ uri })`, `create({ name, uri_scheme })`, `save({ playlist })`, `delete({ uri })`; `mopidy.tracklist.getLength()`, `slice({ start, end })` (through `tracklistApi`). Calls without arguments send no `params`, and a single object is sent as named params. The `.d.ts` describes Mopidy 3.0.2 (non-null `Playlist.name` and `last_modified`), so shapes come from the dev server.
  - Mopidy 4.0.5 core API (`core.describe`, `mopidy/core/_mixer.py`, `_playlists.py`, `mopidy/_exts/m3u/`, `mopidy/_exts/softwaremixer/` read in the dev container).
  - `zod` 4.6.7 (`superRefine` / `refine` keep the `ZodObject` type), `@modelcontextprotocol/server` 2.5.0 (input validation failures become `isError` results without calling the handler).
- **Dependencies**: none added.
