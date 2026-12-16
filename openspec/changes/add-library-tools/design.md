# Design

## Context

Motivation is in proposal.md (Why). Behaviour is in `specs/library`, `specs/server-runtime` and `specs/mopidy-connection`. This document covers how, and fixes the shared pieces Wave 2 reuses (section "Shared conventions for later capabilities").

Existing code this builds on (`add-server-bootstrap`, design D4/D5): `MopidyClient.call(fn)` in `src/mopidy/client.ts` (bounded wait, timeout, error mapping), the typed errors and `toErrorResult()` in `src/mopidy/errors.ts`, `defineTool` / `registerTools` in `src/tools/registry.ts`, and the fake Mopidy in `test/helpers/fake-mopidy.ts`.

### Evidence from the dev server (Mopidy 4.0.5, Mopidy-YouTube 4.0.4)

Enabled URI schemes (`core.get_uri_schemes`): `file, http, https, m3u, rtsp, youtube, yt`.

`core.describe` for the library controller:

| Method | Params (name, default) |
|---|---|
| `core.library.browse` | `uri` (required; `null` means roots) |
| `core.library.search` | `query`, `uris` = null, `exact` = false |
| `core.library.lookup` | `uris` |
| `core.library.get_images` | `uris` |
| `core.library.refresh` | `uri` = null |
| `core.library.get_distinct` | `field`, `query` = null |

Observed behaviour (real calls, plus `mopidy/core/_library.py` and `mopidy_youtube/library.py` read in the container):

- **browse**
  - `{"uri": null}` returns the roots: `[{__model__:"Ref", uri:"file:///music", name:"Files", type:"directory"}, {uri:"youtube:browse", name:"YouTube", type:"directory"}]`.
  - `file:///music` returns three `Ref`s of type `track`.
  - An unknown scheme (`bogus:foo`), a missing directory (`file:///nonexistent`) and directories the backend cannot list (`youtube:`, `m3u:`) all return `[]`.
  - `"notauri"` (no scheme) is a JSON-RPC error: `code 0`, message `Application error`, `data: {type: "ValidationError", message: "Expected a valid URI, not 'notauri'", traceback: "..."}`.
  - Omitting `uri` is `-32602 Invalid params`.
- **search**
  - Returns a list with **one `SearchResult` per backend that answered**: `{__model__:"SearchResult", uri:"youtube:search", tracks:[...], albums:[...], artists:[...]}`. Core drops backends whose `search` returns `None` (not implemented, unsupported query, or the backend raised; exceptions are logged and swallowed).
  - The `file` backend does not implement search: `uris: ["file:"]` returns `[]`.
  - Mopidy-YouTube answers only queries containing `any` or `uri`; `{artist: [...]}` returns `[]`. It ignores `exact`. It returns up to `search_results` (default 15) videos as tracks and 15 playlists as albums, never artists. A query with no matches returns a `SearchResult` with empty lists.
  - `uris: ["youtube:"]` and `["yt:"]` route to the same backend; there is no duplicate result.
  - An unknown field is a `ValidationError` ("Expected query field to be one of ..."). A blank value is a `ValidationError`. A string instead of a list is accepted with a warning. An empty query returns `[]`.
  - Size: the raw `any: ["daft punk"]` result is 13.7 KB; the compact rendering of all 30 items is 4.8 KB, and a default page (10 tracks + 10 albums) is 3.3 KB.
- **lookup**
  - Returns `{ "<uri>": Track[] }` for every requested URI; an unknown scheme maps to `[]`; `uris: []` returns `{}`; a URI without scheme is a `ValidationError` ("Expected a list of URIs, not 'notauri'").
  - Backends may return a **placeholder** instead of `[]`: the file backend returns `Track(uri, name=<file name>)` with `length: null` for a missing file; YouTube returns `Track(uri, name=null, artists=[Artist(name=null)], length=0)` for an unknown video id.
  - A playlist (`youtube:playlist:...`) or channel (`yt:channel:...`) URI expands to its tracks (up to `playlist_max_videos`, default 50).
- **get_images**: `{ "<uri>": Image[] }` with an entry (possibly empty) for every requested URI; unknown URIs map to `[]`. YouTube returns one `{uri: "https://i.ytimg.com/...", width: 720, height: 404}`; `file` returns none.
- **get_distinct** `artist` returns `[]` on this server (neither `file` nor YouTube implements it). `refresh` returns `null` immediately; the `file` backend has no refresh.
- **Model fields** are nullable in practice, unlike the mopidy.js `.d.ts`:
  - Track: `uri, name, artists[], album|null, composers[], performers[], genre, track_no, disc_no, date, length, bitrate, comment, musicbrainz_id, last_modified`.
  - Album: `uri|null, name, artists[], num_tracks, num_discs, date, musicbrainz_id`.
  - Artist: `uri|null, name|null, sortname, musicbrainz_id`. Ref: `uri, name, type`. Image: `uri, width|null, height|null`. TlTrack: `{tlid, track}`.

### Library constraints (installed versions)

- **`mopidy` 1.3.0**
  - `mopidy.library` is typed `LibraryController | undefined` (undefined before the API description loads).
  - `browse({ uri }: { uri: string })` does not allow `null`, though Mopidy 4 needs it for roots. `getDistinct` is missing from the `.d.ts`.
  - Model classes declare non-null fields that Mopidy 4 sends as `null`.
  - On a JSON-RPC error `_handleResponse` rejects with `new Mopidy.ServerError(error.message)` and sets `error.code` and `error.data` on it, so the useful detail is in `data.type` / `data.message`.
- **`@modelcontextprotocol/server` 2.5.0**: the `tools/call` handler validates arguments against the input schema and turns a failure into `{ isError: true, content: [{ text: "Input validation error: ..." }] }` without calling the handler (`McpServer` in `dist/mcp-CmoAeoeF.mjs`).
- **`zod` 4.6.7**: `ZodObject.refine()` returns `this`, so a refined input schema is still the `ZodObject` that `defineTool` requires.

## Goals / Non-Goals

**Goals:**
- Four library tools that let an agent go from "nothing" to playable URIs in one or two calls, with compact output.
- One place for each shared convention, so Wave 2 changes cite it instead of inventing their own.

**Non-Goals:**
- Caching browse, search or URI-scheme results (the bootstrap design rules out caching Mopidy state).
- Server-side pagination: Mopidy has none; each call fetches the full list and slices it.
- Detecting placeholder tracks: no backend-agnostic signal distinguishes them from real tracks.
- Changing the registry: it already maps every `MopidyError` subclass through `toErrorResult()`.

## Decisions

### D1. Tool surface

| Mopidy method | Status |
|---|---|
| `library.browse` | exposed via `library_browse` |
| `library.search` | exposed via `library_search` |
| `library.lookup` | exposed via `library_lookup` |
| `library.get_images` | exposed via `library_get_images` |
| `library.refresh` | not exposed: see D7 |
| `library.get_distinct` | not exposed: see D7 |
| `core.get_uri_schemes` | used internally for the scheme check (D6); already exposed via `server_get_status` |

All four tools: toolset `library`, `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`. They read only, so repeated calls have no additional effect (YouTube results may differ between calls, which does not change Mopidy state).

`library_get_images` stays separate from `library_lookup` rather than an `includeImages` flag: images are wanted for search results and browse entries too, not only for looked-up URIs, and a flag would make lookup output larger for the common case.

### D2. `library_browse`

- **Input**
  - `uri` (optional, URI field, S5): "Directory URI from a previous library_browse result. Omit to list the root directory of each backend."
  - `limit` (default 50, max 200), `offset` (S4).
- **Call**: `library.browse({ uri: uri ?? null })`, one request.
- **Output**: `{ items: Ref[] (S3), total, nextOffset }`.
- **Empty result**: if `uri` was given, run the scheme check (D6) on it; an unhandled scheme becomes `MopidyUnknownUriError`, otherwise return the empty page. Mopidy cannot tell an empty directory from a missing one.
- **Description** (draft): "Browse the Mopidy library like a file tree. Without uri, lists one root directory per backend (for example local files or YouTube). With a directory uri from a previous result, lists its entries. Each entry has a type: browse a directory further; pass a track, album, artist or playlist uri to library_lookup. Paginated: pass nextOffset as offset to get the next page."

### D3. `library_search`

- **Input**
  - `query` (optional string, 1-500 chars after trim): free text, sent as Mopidy field `any`.
  - Optional field filters, each a string of 1-500 chars after trim: `artist` -> `artist`, `album` -> `album`, `trackName` -> `track_name`, `genre` -> `genre`, `date` -> `date`.
  - A `refine` on the object requires at least one of the six; message: "Provide query or at least one of artist, album, trackName, genre, date." The schema description says so too, because JSON Schema in `tools/list` does not express the refinement.
  - `uris` (optional, 1-20 URI fields, S5): "URI roots to limit the search to, for example ["file:"] or ["youtube:"]. Omit to search every backend."
  - `exact` (boolean, default false): "Match whole field values instead of substrings. Some backends ignore it."
  - `limit` (default 10, max 50), `offset` (S4); one page window applies to each of the three lists.
- **Call**: `library.search({ query, uris, exact })` with each given value as a one-element list; `uris` is sent only when given.
- **Output**: `{ tracks: Track[], albums: Album[], artists: Artist[], total: { tracks, albums, artists }, nextOffset }` (S3). Lists are the concatenation over all returned `SearchResult`s in Mopidy's order, then sliced with `paginate` each. `nextOffset` is `offset + limit` when any list's total exceeds it, else `null`. The `SearchResult.uri` is dropped. No de-duplication: Mopidy groups URI roots by backend, so a backend answers once.
- **No `SearchResult` at all** (empty list): if `uris` was given, run the scheme check (D6) on it; then throw `MopidyUnsupportedError` (S6) with operation `search within <uris>` or `search in any enabled backend`, reason "no backend in scope returned a search result; the backends may not support search or these field filters, or they failed (see the Mopidy log)", next step "Retry with only query (free text), or use library_browse to navigate the library."
- **Alternative considered**: a Mopidy-shaped `query: { field: string[] }` object input. Rejected: nested objects are harder for an LLM to fill and for the invariant test to check field descriptions; the flat fields cover the common cases.
- **Alternative considered**: exposing all 16 Mopidy search fields. Rejected for `tools/list` size; `albumartist`, `composer`, `performer`, `comment`, `track_no`, `disc_no`, `musicbrainz_*` and `uri` (use `library_lookup`) can be added later as optional fields.
- **Description** (draft): "Search the music library of every enabled backend, or only the URI roots in uris (for example ["youtube:"]). Use query for free text; artist, album, trackName, genre and date narrow the search on backends that support field search (some, such as YouTube, support only query). Returns compact tracks, albums and artists; limit and offset apply to each list. Pass a track or album uri to library_lookup for its tracks."

### D4. `library_lookup`

- **Input**
  - `uris` (1-50 URI fields, S5): "Track, album, playlist, artist or channel URIs from library_search or library_browse."
  - `limit` (default 50, max 200), `offset` (S4), applied to each URI's track list.
- **Call**: duplicates are removed first, preserving order; then one `library.lookup({ uris })`.
- **Output**: `{ results: { uri, tracks: Track[], total, nextOffset }[], notFound: string[] }`, both in input order. A URI is "not found" when Mopidy maps it to `[]`.
- **All URIs not found**: run the scheme check (D6) on them; then throw `MopidyUnknownUriError(notFound)` without schemes. With partial results, unknown URIs are simply listed in `notFound` and no scheme check runs.
- **Placeholders** (see Context) are returned as-is; the compact rendering drops their empty fields, so they show as a bare `{ uri }` or `{ uri, name }`. The description warns about this.
- **Description** (draft): "Resolve URIs to their tracks: a track URI gives one track; an album, playlist, artist or channel URI gives all of its tracks. Returns one entry per URI found and lists the others in notFound. limit and offset apply to each URI's track list. A track with no name and no duration may not exist on the backend."

### D5. `library_get_images`

- **Input**: `uris` (1-50 URI fields, S5): "Track, album, artist or playlist URIs to get images for."
- **Call**: duplicates removed, one `library.getImages({ uris })`.
- **Output**: `{ results: { uri, images: Image[] }[] }` in input order, an entry for every requested URI. Not paginated: Mopidy returns a few images per URI and the input is capped at 50.
- **All lists empty**: run the scheme check (D6) on all URIs, then return the empty lists.
- **Description** (draft): "Get cover image URLs, with width and height when known, for track, album, artist or playlist URIs. A URI without images gets an empty list; many backends, such as local files, provide none."

### D6. Scheme check on empty results only

When a URI yields nothing, the tool calls `core.get_uri_schemes` once (through `client.call`) and compares each URI's scheme (the lowercase text before the first `:`, as Python's `urlparse` does) with the result. URIs with an unhandled scheme fail as `MopidyUnknownUriError(uris, enabledSchemes)`.

- **Why on empty results only**: success paths stay one request; the extra request only runs when the agent needs a hint.
- **Alternative: check schemes before every call.** Rejected: doubles the requests and the timeout exposure for the common case.
- **Alternative: cache schemes in `MopidyClient`.** Rejected: caching is a bootstrap non-goal, and backends can change across Mopidy restarts.
- If the scheme request itself fails, its typed error (offline, timeout, connection lost) is returned instead.

### D7. `library.refresh` and `library.get_distinct` are not exposed

- **`refresh`**: an admin operation that rescans backend caches. On the dev server it is a no-op (`file` has no refresh; local libraries are scanned by `mopidy local scan`, not by this call). It is not read-only, its cost depends on the backend, and an agent has no signal for when it is needed. It can be added later as `library_refresh` (`readOnlyHint: false`) without a breaking change.
- **`get_distinct`**: Mopidy's own docstring says it exists for MPD and that "other frontends are not recommended to use this method". Neither `file` nor YouTube implements it (returns `[]`), and `library_search` covers the use case.

### D8. Server error detail

`MopidyClient.mapError` builds `MopidyServerError` from `data.type` and `data.message` when `data.message` is a string (`"ValidationError: Expected a valid URI, not 'x'"`), else from `error.message` as today. The traceback is never included. `src/mopidy/lib.ts` types the runtime `ServerError` with `code?: number` and `data?: unknown`. This is a fix to existing shared code; without it, every Mopidy validation error reads "Application error".

### D9. Typed controller façade in `src/mopidy/`

`src/mopidy/library.ts` exports `libraryApi(mopidy)` with `browse(uri: string | null)`, `search({ query, uris?, exact })`, `lookup(uris)` and `getImages(uris)`, typed with the wire models (S1).

- **Why not call `mopidy.library` in the tool**: the mopidy.js types are wrong for Mopidy 4 (non-null fields, no `null` browse URI, optional controller), so each call site would need casts and an undefined check. The façade keeps those casts in the one layer allowed to know mopidy.js, and gives Wave 2 a pattern.
- `controller(mopidy, key)` in `src/mopidy/lib.ts` returns the controller or throws a plain `Error("Mopidy core API is not loaded")`, which the registry reports as an unexpected error. It cannot happen while `client.call` runs, because mopidy.js emits `state:online` only after loading the API.

### D10. No new dependency

Pagination (a slice), duration formatting (integer division) and URI scheme parsing (a regex) are each a few lines. `Intl.DurationFormat` was considered for durations: its `digital` style still needs the milliseconds split into units by hand and renders `03:05` rather than `3:05`.

## Shared conventions for later capabilities

Wave 2 spec-writers cite this section by its S-numbers. Each item names its file; later changes add to these files instead of creating parallel ones.

### S1. Mopidy 4 wire models: `src/mopidy/models.ts`

Type-only module with the shapes Mopidy 4 actually sends (Context, "Model fields"), every nullable field typed `T | null` and the `__model__` tag included:

- `TrackModel`, `AlbumModel`, `ArtistModel`, `RefModel` (`type: string`), `ImageModel`, `TlTrackModel`, `SearchResultModel`.
- Later changes add their models here (for example `PlaylistModel`) after checking them on the dev server.

### S2. Controller façades: `src/mopidy/<controller>.ts`

- One file per Mopidy controller, following `src/mopidy/library.ts` (D9): `<controller>Api(mopidy)` built on `controller(mopidy, key)` from `src/mopidy/lib.ts`, taking plain arguments and returning S1 models.
- Tools call it inside the client: `client.call((mopidy) => libraryApi(mopidy).lookup(uris))`.
- Only method names and param shapes confirmed with `core.describe` go in a façade.

### S3. Compact model rendering: `src/tools/format.ts`

Pure functions from S1 models to compact objects, plus the zod output schemas tools put in their `outputSchema`. Keys are never set to `undefined`; absent values are omitted.

| Formatter | Output schema | Shape (keys other than `uri`/`tlid`/`type` are optional) |
|---|---|---|
| `formatTrack` | `trackOutput` | `{ uri, name, artists: string[], album: string, duration, date, trackNo }` |
| `formatTlTrack` | `tlTrackOutput` | `{ tlid, ...formatTrack(track) }` |
| `formatRef` | `refOutput` | `{ uri, name, type }` (`type` is a string: `directory`, `track`, `album`, `artist`, `playlist`) |
| `formatAlbum` | `albumOutput` | `{ uri, name, artists: string[], date, trackCount }` (`uri` optional: YouTube albums inside tracks have none) |
| `formatArtist` | `artistOutput` | `{ uri, name }` (both optional) |
| `formatImage` | `imageOutput` | `{ uri, width, height }` |
| `formatDuration` | (string) | `m:ss` / `h:mm:ss`, floor to seconds, `undefined` for null/0/negative |

Rules and their reasons:
- **Artists as names**: `["Daft Punk"]`. Artist URIs are dropped from tracks and albums to keep each item small; search returns artists with URIs, and channel URIs are reachable via browse and lookup. A list is kept instead of a joined string because names can contain commas.
- **Album as a name** inside a track; its URI is dropped for the same reason (albums with URIs come from search).
- **Durations as strings**, not milliseconds: an LLM reads and repeats `3:43` correctly, and positions shown to users use the same format. Playback position and seek inputs should use `formatDuration` for output; a parser for duration input, if needed, belongs next to it in this file.
- **Dropped Track fields**: `composers`, `performers`, `genre`, `disc_no`, `bitrate`, `comment` (YouTube stores the video id there), `musicbrainz_id`, `last_modified`. Adding one later is not breaking.
- **No truncation of names**: YouTube titles can be about 100 characters, but cutting them would make similar results indistinguishable.

### S4. Pagination: `src/tools/pagination.ts`

- `pageInput({ defaultLimit, maxLimit })` returns the `limit` and `offset` zod fields with descriptions ("Maximum number of items to return (1-<max>, default <default>)." / "Number of items to skip; pass nextOffset from the previous result.").
- `pageOutput` holds the `total` and `nextOffset` output fields.
- `paginate(items, { limit, offset })` returns `{ items, total, nextOffset }`, where `nextOffset` is `offset + limit` if that is below `total`, else `null`. An offset past the end is an empty page, not an error.
- **limit/offset rather than cursors**: Mopidy has no cursors and returns whole lists, so an opaque cursor would only encode an offset; offsets are also what an LLM can reason about ("skip 50").
- Page sizes: 50 default / 200 max for lists of refs or tracks (browse, lookup, and later the tracklist and playlist items); 10 / 50 per type for search. Later lists pick from these unless their spec gives a reason.

### S5. URI inputs and the scheme check: `src/tools/uri.ts`

- `uriField(description)`: `z.string().trim().min(1).max(2048).regex(/^[A-Za-z][A-Za-z0-9+.-]*:/, "Expected a Mopidy URI with a scheme, such as file:///music or youtube:video:<id>")` with the given description.
- `urisField(description, max)`: an array of `uriField` with `min(1)` and `max(max)`.
- `uriScheme(uri)`: the lowercase scheme.
- `assertSchemesEnabled(client, uris)`: D6; throws `MopidyUnknownUriError(unhandled, enabledSchemes)` when any URI's scheme is not enabled, else resolves.
- Usage rule for later tools: when Mopidy returns nothing for a URI the caller provided (for example `tracklist.add` returning `[]`, `playlists.lookup` returning `null`), call `assertSchemesEnabled` and then throw `MopidyUnknownUriError(uris)`.

### S6. Errors: `src/mopidy/errors.ts`

Both extend `MopidyError`, so `registry.ts` maps them through `toErrorResult()` with no change.

- `MopidyUnknownUriError(uris: readonly string[], enabledSchemes?: readonly string[])`
  - URI list: up to five quoted URIs, then `and N more`.
  - With `enabledSchemes`: `No enabled Mopidy backend handles <list>. Enabled URI schemes: <a, b, c>. Use a URI with one of these schemes, for example from library_search or library_browse.`
  - Without: `Mopidy found nothing for <list>. Copy the URI exactly from library_search or library_browse results, then retry.`
- `MopidyUnsupportedError(operation: string, reason: string, nextStep: string)`
  - Message: `Mopidy cannot <operation>: <reason>. <nextStep>`
  - For later use: a mixer that is not available, playlist backends that cannot create or save, a backend that cannot seek. Use it only when the cause is "no backend in scope supports this", not for a validation error Mopidy reports (that is `MopidyServerError`).
- `MopidyServerError` now carries Mopidy's error type and detail (D8).

### S7. Fake Mopidy scripting: `test/helpers/fake-mopidy.ts`

- `respond(method, answer)` scripts a JSON-RPC method by its Mopidy name (`"core.library.browse"`); `answer` is a value or a function of the params. Calling an unscripted method rejects with a plain `Error` naming it, so the test fails loudly.
- `calls` records `{ method, params }` for every call that reached the fake server (alongside the existing `sent`).
- `failNext(message, data?)`: the rejection is a `ServerError` with `data` set, as mopidy.js does.
- Controllers are plain objects on the fake (`fake.library.browse(params)`), each method routed through the existing `invoke` path, so `hangNext`, `goOffline` and `failNext` apply. Later changes add `playback`, `tracklist`, `mixer`, `playlists` and `history` the same way.

## Failure modes

Rows L1-L4 reuse the bootstrap client behaviour (F1-F6); they are tested again here through one library tool each, because they are the spec's offline and error paths for this toolset.

| # | Situation | Outcome |
|---|---|---|
| L1 | Mopidy offline | Every library tool waits up to 5 s, then `isError` with the offline message naming the Mopidy URL; nothing sent |
| L2 | Reconnect during a call: connection returns within 5 s | The call proceeds and succeeds. The socket closing mid-call gives "connection lost, outcome unknown"; the tools are read-only, so retrying is safe |
| L3 | Call timeout (for example a slow YouTube lookup of 50 URIs) | `isError` timeout after `callTimeoutMs`; late reply ignored |
| L4 | Mopidy JSON-RPC error (for example a `ValidationError` that slipped past zod) | `isError` with `MopidyServerError` carrying type and detail (D8), no traceback |
| L5 | Malformed URI (no scheme), blank query field, `limit` out of range, too many URIs, search without any query field | SDK input validation `isError`; handler not called; nothing sent |
| L6 | Unknown URI: scheme without a backend | Browse, lookup (all URIs), images (all empty) and scoped search: `MopidyUnknownUriError` listing the enabled schemes |
| L7 | Unknown URI: enabled scheme, missing item | Browse: empty page. Lookup: `notFound`; all missing gives `MopidyUnknownUriError` without schemes. Images: empty list. Backends that return a placeholder track: returned as a bare compact track (Risks) |
| L8 | Backend does not support the operation | Search with no `SearchResult` (file backend, YouTube with field filters only): `MopidyUnsupportedError` suggesting `query` or `library_browse`. Browse of a non-browsable scheme looks like L7 (Mopidy returns `[]`) |
| L9 | Backend raises inside Mopidy | Mopidy logs and swallows it, so it shows as L7/L8; the unsupported message mentions "or they failed (see the Mopidy log)" |
| L10 | Empty results | Search with empty `SearchResult`s: empty lists, totals 0, `nextOffset: null`, no error. Browse of an empty directory: empty page |
| L11 | Partial results | Lookup: found entries plus `notFound`. Search: whichever backends answered are merged; silent backends are not reported |
| L12 | Offset past the end | Empty page, `nextOffset: null`, no error |
| L13 | Large results (big directories, 50-track playlists, 15+15 YouTube results) | Sliced by `limit`; compact rendering (D3 sizes). Mopidy still sends the full list each call |
| L14 | Concurrent calls | Independent: no shared state in the tools; each scheme check is its own request; the client handles concurrency (F6) |
| L15 | The scheme-check request fails | Its own typed error (offline, timeout, connection lost) is returned instead of the unknown-URI error |
| L16 | Null or missing model fields, unexpected `Ref.type` | Omitted keys; `type` is an unconstrained string, so output validation does not fail on a new type |
| L17 | Search input with whitespace-only values | Trimmed to empty, fails `min(1)`: input validation `isError` (Mopidy would answer `ValidationError`) |

## Risks / Trade-offs

- [Placeholder tracks look real] → Lookup returns them as bare `{ uri }` / `{ uri, name }`; the tool description says a track with no name and no duration may not exist. No backend-specific detection (backend-agnostic rule).
- [Pagination re-fetches whole lists] → Every page of a large directory or search transfers the full Mopidy result. Accepted: Mopidy has no paging, and caching is a non-goal. YouTube search pages may shift between calls because each page re-runs the search; the description says to follow `nextOffset` from the same query.
- [Unsupported vs. failed backend are indistinguishable] → The unsupported-search message names both causes and points to the Mopidy log.
- [Each tool result carries the JSON twice] → `registry.ts` puts the JSON text in `content` next to `structuredContent`, as the bootstrap chose for clients that ignore structured content. The compact rendering keeps both small (3.3 KB for a default YouTube search page); revisiting that choice is outside this change.
- [Search fields not exposed] → Field filters beyond the six inputs are unavailable until added; free-text `query` covers most needs, and YouTube supports nothing else.
- [Dropped artist and album URIs inside tracks] → An agent wanting "all tracks of this album" needs an album URI from search results or browse. Adding `albumUri` later is not breaking.

## Migration Plan

None. New tools are additive; the only changed behaviour is a more specific error message text for Mopidy JSON-RPC errors.
