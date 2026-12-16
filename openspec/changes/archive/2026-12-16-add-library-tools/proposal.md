# Proposal

## Why

Agents cannot find music yet: the server only exposes `server_get_status`. Browsing, searching and looking up URIs is the prerequisite for every later capability, because playback, tracklist and playlist tools all consume URIs that come from the library. This first capability change also fixes the conventions the Wave 2 changes reuse (compact model output, pagination, unknown-URI and unsupported-operation errors), so they are decided once instead of four times in parallel.

## What Changes

- **New `library` toolset** with four read-only tools:
  - `library_browse`: list the backends' root directories, or the entries of one directory URI, paginated.
  - `library_search`: free-text and field search across all backends or within URI roots, results merged and paginated per type (tracks, albums, artists).
  - `library_lookup`: resolve one or more URIs (track, album, playlist, channel, ...) to their tracks, with partial results. One page window runs over all URIs' tracks together, so the output stays bounded however many URIs are looked up.
  - `library_get_images`: image URLs and sizes for URIs.
  - `library.refresh` and `library.get_distinct` are not exposed (reasons in design.md).
- **Shared output conventions** (new `server-runtime` requirements) that every later tool follows:
  - compact rendering of Mopidy `Track`, `TlTrack`, `Ref`, `Album`, `Artist` and `Image` models: camelCase keys, empty fields omitted, artists as names.
  - every time value in input and output is whole milliseconds in a field ending in `Ms` (`durationMs`, later `positionMs`), like the existing `callTimeoutMs` setting.
  - `limit` / `offset` pagination with `total` (always a number) and `nextOffset`.
  - URI inputs validated for a scheme before anything is sent to Mopidy.
  - unknown-URI errors that name the enabled URI schemes when the scheme has no backend; unsupported-operation errors that name a next step.
- **Better Mopidy error messages** (modified `mopidy-connection` requirement): Mopidy answers every application error with the generic message `Application error`; the real cause is in the error's `data` (`ValidationError: Expected a valid URI, not 'x'`). When `data.message` is a string, the tool result carries it, prefixed with `data.type` when present, in place of the generic message.
- **Shared code for Wave 2**, listed in design.md "Shared conventions for later capabilities": Mopidy 4 wire model types, a typed controller façade pattern, formatters with their zod output schemas, pagination helpers, URI helpers, the two new error classes, and fake-Mopidy scripting for controller methods.

## Capabilities

### New Capabilities

- `library`: the `library` toolset: browsing, searching, looking up URIs and fetching images from the Mopidy library, backend-agnostic.

### Modified Capabilities

- `server-runtime`: adds the shared tool-output conventions (compact model rendering, time values in milliseconds, pagination) and URI input validation, plus the wording of unknown-URI and unsupported-operation errors.
- `mopidy-connection`: "Mopidy errors become tool errors" surfaces the detail message (and its type, when present) that Mopidy reports in the error data, in place of the generic message.

## Out of Scope

- Owned by other changes in `openspec/ROADMAP.md`:
  - `add-playback-tools`: playing, pausing, seeking, current track, history.
  - `add-tracklist-tools`: adding search or lookup results to the tracklist, and listing it. This change only provides the `TlTrack` formatter they reuse.
  - `add-mixer-and-playlist-tools`: volume, mute, stored playlists (`playlists.*`), including `playlists.refresh`.
  - Mopidy events and MCP resources (Wave 5).
- `library.refresh` and `library.get_distinct` tools (see design.md D7). Either can be added later without a breaking change.
- Caching search, browse or URI-scheme results.
- Search fields beyond `any`, `artist`, `album`, `track_name`, `genre` and `date` (for example `albumartist`, `composer`, `musicbrainz_*`). They can be added later as optional inputs without a breaking change.
- Image downloading or proxying; only the URLs Mopidy reports are returned.

## Impact

- **Code**:
  - New: `src/mopidy/models.ts`, `src/mopidy/library.ts`, `src/tools/format.ts`, `src/tools/pagination.ts`, `src/tools/uri.ts`, `src/tools/library.ts`, and their tests.
  - Changed: `src/mopidy/errors.ts` (two new errors), `src/mopidy/client.ts` and `src/mopidy/lib.ts` (server-error detail, `controller()` guard), `src/server.ts` (register `libraryTools`), `test/helpers/fake-mopidy.ts` (controller scripting), `test/__snapshots__/tools.json`, `README.md` tool table.
- **Libraries, checked against the installed versions**:
  - `mopidy` 1.3.0: `mopidy.library.browse({ uri })`, `search({ query, uris, exact })`, `lookup({ uris })`, `getImages({ uris })`, `mopidy.getUriSchemes()`; rejections with `Mopidy.ServerError` carrying `code` and `data` (`node_modules/mopidy/src/mopidy.js`, `_handleResponse`). Its `.d.ts` describes Mopidy 3.0.2, so result shapes come from the dev server instead.
  - Mopidy 4.0.5 core API (from `core.describe` and `mopidy/core/_library.py` on the dev server) and Mopidy-YouTube 4.0.4 for the backend quirks.
  - `zod` 4.6.7 for input and output schemas (`refine` keeps the `ZodObject` type the registry needs).
  - `@modelcontextprotocol/server` 2.5.0: input validation failures already become `isError` results (`McpServer` `tools/call` handler), so URI and limit validation needs no extra code.
- **Dependencies**: none added.
