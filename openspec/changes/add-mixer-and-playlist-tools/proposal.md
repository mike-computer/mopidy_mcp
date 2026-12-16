# Proposal

## Why

Agents can find music (`add-library-tools`) but cannot change the volume or keep a selection of tracks for later. Volume and mute are the most frequent requests after play and pause. Stored playlists are the only way Mopidy keeps a selection across sessions. The raw Mopidy playlist API is also unsafe for an agent: creating a playlist whose name already exists empties it, an unknown `uri_scheme` silently falls back to another backend, and `save` replaces the whole track list. An agent that edits from one page of results would drop the tracks it never saw.

## What Changes

- **New `mixer` toolset**
  - `mixer_get_state` (read-only): volume (0-100) and mute, each `null` when Mopidy cannot report it.
  - `mixer_set_state`: set an absolute `volume`, change it by `volumeChange` (clamped to 0-100), and/or set `mute`, in one call. Returns the state read back from Mopidy. Fails with an unsupported-operation error when Mopidy has no working mixer.
- **New `playlists` toolset**
  - `playlists_list` (read-only): stored playlists, paginated, plus the URI schemes of the backends that store playlists.
  - `playlists_get` (read-only): one playlist's name and tracks, paginated, each track with its 0-based `position`.
  - `playlists_create`: create a playlist, optionally in a chosen backend and with initial tracks. Refuses a name that already exists and a backend that does not store playlists, instead of letting Mopidy overwrite or fall back.
  - `playlists_add_tracks`: append or insert tracks (resolved from URIs, so an album URI adds its tracks) into an existing playlist.
  - `playlists_remove_tracks` (destructive): remove tracks by position. Each position must come with the URI the caller expects there, so a playlist that changed since it was read is not edited blindly.
  - `playlists_delete` (destructive): delete a playlist and report what was deleted.
  - Playlist edits read the full playlist and write it back inside the server, one write at a time per server process. No tool accepts a full replacement track list.
  - `playlists.refresh` and `playlists.get_items` are not exposed. `playlists.get_uri_schemes` is exposed only as a field of `playlists_list` (reasons in design.md).
- **Shared error additions** (in `src/mopidy/errors.ts`, flagged for the lead in design.md):
  - an optional next step on the unknown-URI error, so a missing playlist points to `playlists_list` and not to the library tools
  - a precondition error for requests that conflict with the current state (duplicate name, stale position, too many tracks).

## Dependencies

This change **depends on `add-library-tools` being merged first**. It reuses that change's shared conventions S1-S7 by name and file (`src/mopidy/models.ts`, the `<controller>Api` façade pattern and `libraryApi().lookup`, `src/tools/format.ts`, `src/tools/pagination.ts`, `src/tools/uri.ts`, `MopidyUnknownUriError` / `MopidyUnsupportedError`, and the fake Mopidy's `respond` / `calls` / `unexpectedCalls`). It does not redefine them. The `server-runtime` delta here modifies the requirement "Unknown URI errors name the enabled schemes", which `add-library-tools` adds.

## Capabilities

### New Capabilities

- `mixer`: the `mixer` toolset: reading and changing Mopidy's volume and mute state.
- `playlists`: the `playlists` toolset: listing, viewing, creating, editing and deleting stored playlists, backend-agnostic, without losing tracks the caller did not see.

The roadmap assigns both toolsets to this one change. They share no code and are specified as two separate capabilities, so each can be archived into its own main spec.

### Modified Capabilities

- `server-runtime`:
  - "Expected failures are tool results" adds requests that conflict with the current state.
  - "Unknown URI errors name the enabled schemes" lets a tool name a source other than the library tools for the URI (from `add-library-tools`).

## Out of Scope

- Owned by other changes in `openspec/ROADMAP.md`:
  - `add-playback-tools`: play, pause, seek, current track, playback state and history. Playing a playlist is done by adding its URI to the tracklist and starting playback.
  - `add-tracklist-tools`: adding a playlist's tracks to the tracklist, and saving the tracklist as a playlist.
  - `add-library-tools`: resolving or searching tracks (used internally here), and playlists of backends that do not store playlists (for example YouTube playlists, which `library_lookup` resolves).
  - Wave 5: forwarding `volume_changed`, `mute_changed`, `playlist_changed`, `playlist_deleted` and `playlists_loaded` events, and MCP resources.
- Renaming a playlist and moving tracks inside a playlist. Both can be added later as new tools without a breaking change (design.md D9).
- `playlists.refresh` (design.md D8).
- Locking playlists against Mopidy clients other than this server (MPD clients, web UIs): Mopidy has no compare-and-swap.
- Configuring Mopidy's mixer or playlist backends.

## Impact

- **Code**:
  - New: `src/mopidy/mixer.ts`, `src/mopidy/playlists.ts`, `src/tools/mixer.ts`, `src/tools/playlists.ts`, and their tests (`src/mopidy/mixer.test.ts`, `src/mopidy/playlists.test.ts`, `src/tools/mixer.test.ts`, `src/tools/playlists.test.ts`).
  - Changed: `src/mopidy/models.ts` (`PlaylistModel`), `src/mopidy/errors.ts` (optional next step on `MopidyUnknownUriError`, new `MopidyPreconditionError`), `src/server.ts` (register `mixerTools`, `playlistsTools`), `test/helpers/fake-mopidy.ts` (`mixer` and `playlists` controllers), `test/__snapshots__/tools.json`, `README.md` tool table.
- **Libraries, checked against the installed versions**:
  - `mopidy` 1.3.0 (`node_modules/mopidy/src/mopidy.d.ts`, `src/mopidy.js` `_createApi`): `mopidy.mixer.getVolume()`, `setVolume({ volume })`, `getMute()`, `setMute({ mute })`; `mopidy.playlists.asList()`, `getUriSchemes()`, `lookup({ uri })`, `create({ name, uri_scheme })`, `save({ playlist })`, `delete({ uri })`. Calls without arguments send no `params`, and a single object is sent as named params. The `.d.ts` describes Mopidy 3.0.2 (non-null `Playlist.name` and `last_modified`), so shapes come from the dev server.
  - Mopidy 4.0.5 core API (`core.describe`, `mopidy/core/_mixer.py`, `_playlists.py`, `mopidy/_exts/m3u/`, `mopidy/_exts/softwaremixer/` read in the dev container).
  - `zod` 4.6.7 (`superRefine` / `refine` keep the `ZodObject` type), `@modelcontextprotocol/server` 2.5.0 (input validation failures become `isError` results without calling the handler).
- **Dependencies**: none added.
