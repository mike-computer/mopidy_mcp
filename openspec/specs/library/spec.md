# library Specification

## Purpose

Lets agents discover music in the Mopidy library, across whatever backends are enabled, by browsing directories, searching, resolving URIs to tracks and fetching cover images, with compact paginated results.

## Requirements

### Requirement: Library tools are read-only
The `library` toolset SHALL contain `library_browse`, `library_search`, `library_lookup` and `library_get_images`. Each SHALL declare `readOnlyHint: true`, `destructiveHint: false` and `idempotentHint: true`, and SHALL therefore be listed in read-only mode.

#### Scenario: Library tools available in read-only mode
- **GIVEN** read-only mode
- **WHEN** a client lists tools
- **THEN** `library_browse`, `library_search`, `library_lookup` and `library_get_images` are listed, each with `readOnlyHint: true`, `destructiveHint: false` and `idempotentHint: true`

### Requirement: Browse the library
`library_browse` SHALL take an optional `uri` and the pagination inputs (default limit 50, maximum 200). Without `uri` it SHALL return the root directory of every backend that supports browsing; with `uri` it SHALL return the entries of that directory, in Mopidy's order, as compact references with `total` and `nextOffset`.

#### Scenario: Browse backend roots
- **GIVEN** Mopidy reports the root directories `Files` (`file:///music`) and `YouTube` (`youtube:browse`)
- **WHEN** `library_browse` is called without `uri`
- **THEN** Mopidy is asked to browse the null URI and the result lists both entries with `type: "directory"`, `total: 2` and `nextOffset: null`

#### Scenario: Browse a directory
- **GIVEN** `file:///music` contains three tracks
- **WHEN** `library_browse` is called with `uri: "file:///music"`
- **THEN** the result lists the three entries with their `uri`, `name` and `type: "track"`

#### Scenario: Browse page beyond the first
- **GIVEN** `file:///music` contains three tracks
- **WHEN** `library_browse` is called with `limit: 2`, and then with `limit: 2` and `offset: 2`
- **THEN** the first result has two entries, `total: 3` and `nextOffset: 2`, and the second has the third entry and `nextOffset: null`

#### Scenario: Browse an empty or unknown directory
- **GIVEN** Mopidy returns no entries for `file:///music/empty` and `file` is an enabled URI scheme
- **WHEN** `library_browse` is called with that URI
- **THEN** the result has no entries, `total: 0` and no `isError`

#### Scenario: Browse a URI whose scheme has no backend
- **GIVEN** the enabled URI schemes are `file` and `youtube`
- **WHEN** `library_browse` is called with `uri: "spotify:user:me"`
- **THEN** the result has `isError: true`, names `spotify:user:me`, and lists `file` and `youtube` as the enabled schemes

#### Scenario: Browse while Mopidy is offline
- **GIVEN** Mopidy is unreachable
- **WHEN** `library_browse` is called
- **THEN** the result has `isError: true` with the offline message

### Requirement: Search the library
`library_search` SHALL take a free-text `query` and the optional field filters `artist`, `album`, `trackName`, `genre` and `date`, at least one of which is required, plus optional `uris` (URI roots, at most 20), `exact` (default false) and the pagination inputs (default limit 10, maximum 50). It SHALL send one Mopidy search with each given value as a one-element list under its Mopidy field name.

#### Scenario: Free-text search across all backends
- **WHEN** `library_search` is called with `query: "daft punk"`
- **THEN** Mopidy is asked to search `{ any: ["daft punk"] }` with `exact: false` and no `uris`

#### Scenario: Field filters and URI roots are passed to Mopidy
- **WHEN** `library_search` is called with `artist: "Daft Punk"`, `trackName: "Around the World"`, `uris: ["file:"]` and `exact: true`
- **THEN** Mopidy is asked to search `{ artist: ["Daft Punk"], track_name: ["Around the World"] }` with `uris: ["file:"]` and `exact: true`

#### Scenario: Search without any query field
- **WHEN** `library_search` is called with only `uris: ["youtube:"]`
- **THEN** the result has `isError: true` saying that `query` or a field filter is required, and nothing is sent to Mopidy

### Requirement: Search warns that filters may be ignored
The `library_search` description SHALL warn that, when field filters are combined with `query`, backends without field search may ignore the filters, so the caller should check the results. The tool SHALL NOT fail in that case, because the backend still answers.

#### Scenario: Search description warns about ignored filters
- **WHEN** a client lists tools
- **THEN** the `library_search` description says that, when combined with query, backends without field search may ignore the filters

### Requirement: Search results are merged and paginated
`library_search` SHALL merge the tracks, albums and artists of every search result Mopidy returns, in Mopidy's order, and return them as compact `tracks`, `albums` and `artists` lists. One `offset` and `limit` SHALL apply to each list; the result SHALL report each list's full length in a `totals` object (`tracks`, `albums`, `artists`) and one `nextOffset` that is null when no list has more items.

#### Scenario: Results from several backends are merged
- **GIVEN** Mopidy returns one search result with two tracks from one backend and one with one track and one album from another
- **WHEN** `library_search` is called
- **THEN** `tracks` holds the three tracks in that order, `albums` holds the album, and `totals` is `{ tracks: 3, albums: 1, artists: 0 }`

#### Scenario: Search results are paginated per type
- **GIVEN** Mopidy returns 15 tracks and 15 albums for a query
- **WHEN** `library_search` is called with the default limit
- **THEN** the result has the first 10 tracks and the first 10 albums, `totals` is `{ tracks: 15, albums: 15, artists: 0 }`, and `nextOffset` is 10

#### Scenario: Search finds nothing
- **GIVEN** a backend answers the search with a result that has no tracks, albums or artists
- **WHEN** `library_search` is called
- **THEN** the lists are empty, every count in `totals` is 0, `nextOffset` is null, and there is no `isError`

### Requirement: Search that no backend answers
When Mopidy returns no search result at all, `library_search` SHALL first check the schemes of the given `uris`. If a scheme has no enabled backend it SHALL fail with the unknown-URI error; otherwise it SHALL fail with an unsupported-operation error saying the backends in scope do not support search or these filters, and suggesting a free-text `query` or `library_browse`.

#### Scenario: Backend does not support search
- **GIVEN** the enabled URI schemes include `file` and Mopidy returns no search result for `uris: ["file:"]`
- **WHEN** `library_search` is called with `query: "tone"` and `uris: ["file:"]`
- **THEN** the result has `isError: true`, says that search is not supported for this scope, and suggests `library_browse`

#### Scenario: Backend supports only free-text search
- **GIVEN** a backend that answers only free-text queries, so Mopidy returns no search result for an `artist`-only query
- **WHEN** `library_search` is called with only `artist: "Daft Punk"`
- **THEN** the result has `isError: true` and suggests retrying with `query`

#### Scenario: Search scoped to a scheme without a backend
- **GIVEN** the enabled URI schemes are `file` and `youtube`
- **WHEN** `library_search` is called with `query: "x"` and `uris: ["spotify:"]`
- **THEN** the result has `isError: true`, names `spotify:`, and lists `file` and `youtube` as the enabled schemes

### Requirement: Look up URIs
`library_lookup` SHALL take `uris` (1 to 50) and the pagination inputs (default limit 50, maximum 200), and SHALL send one Mopidy lookup for all URIs. The result SHALL group its tracks by URI in input order, each group carrying the full track count of its URI as `total`, and SHALL list every URI that resolved to nothing in `notFound`, in input order. When no URI resolves to anything, it SHALL fail with the unknown-URI error.

#### Scenario: Look up a track URI
- **GIVEN** `file:///music/tone-440.wav` resolves to one track of 30185 ms
- **WHEN** `library_lookup` is called with that URI
- **THEN** the result has one group for it with one track whose `durationMs` is 30185 and `total: 1`, the result's `total` is 1 and `nextOffset` is null, and `notFound` is empty

#### Scenario: Some URIs not found
- **GIVEN** one requested URI resolves to a track and another resolves to nothing
- **WHEN** `library_lookup` is called with both
- **THEN** the result has a group for the first, `notFound` lists the second, and there is no `isError`

#### Scenario: No URI found
- **GIVEN** every requested URI has an enabled scheme but resolves to nothing
- **WHEN** `library_lookup` is called
- **THEN** the result has `isError: true`, names the URIs, and suggests copying URIs from `library_search` or `library_browse`

#### Scenario: Look up a URI whose scheme has no backend
- **GIVEN** the enabled URI schemes are `file` and `youtube`
- **WHEN** `library_lookup` is called with only `spotify:track:abc`
- **THEN** the result has `isError: true`, names `spotify:track:abc`, and lists `file` and `youtube` as the enabled schemes

#### Scenario: Too many URIs to look up
- **WHEN** `library_lookup` is called with 51 URIs
- **THEN** the result has `isError: true` and nothing is sent to Mopidy

### Requirement: Lookup pages span all URIs
`library_lookup` SHALL apply one `offset` and `limit` to the concatenation of all found URIs' tracks, in input order, and SHALL report the track count over all found URIs as `total` and one `nextOffset`. A group SHALL appear only on the pages that hold at least one of its tracks.

#### Scenario: Look up a URI that expands to many tracks
- **GIVEN** a playlist URI resolves to 60 tracks
- **WHEN** `library_lookup` is called with that URI and the default limit
- **THEN** the result has one group for that URI with its first 50 tracks and `total: 60`, the result's `total` is 60, and `nextOffset` is 50

#### Scenario: Two URIs share a page
- **GIVEN** URI A resolves to 3 tracks and URI B to 4 tracks
- **WHEN** `library_lookup` is called with A and B and `limit: 5`, and then with `limit: 5` and `offset: 5`
- **THEN** the first result has a group for A with its 3 tracks and `total: 3` followed by a group for B with its first 2 tracks and `total: 4`, a result `total` of 7 and `nextOffset: 5`; the second result has only a group for B with its last 2 tracks and `total: 4`, and `nextOffset: null`

### Requirement: Lookup returns placeholder tracks as they are
`library_lookup` SHALL return tracks that a backend reports for missing items or directories as they are, rendered compactly, and SHALL count their URIs as found. Its description SHALL say that a track without a duration may not exist on the backend (or is a stream), that a directory URI may come back as a single entry, and that `library_browse` is for directories.

#### Scenario: Backend returns a placeholder track
- **GIVEN** a backend resolves the missing video `youtube:video:zzzzzzzzzzz` to a track with that URI, a null name, one artist with a null name, an album named `YouTube Playlist` with a null URI, and a length of 0
- **WHEN** `library_lookup` is called with that URI
- **THEN** the group holds exactly `{ uri: "youtube:video:zzzzzzzzzzz", album: "YouTube Playlist" }`, `notFound` is empty, and there is no `isError`

#### Scenario: Lookup description warns about placeholders
- **WHEN** a client lists tools
- **THEN** the `library_lookup` description says that a track without a duration may not exist on the backend and that `library_browse` is for directories

### Requirement: Get images for URIs
`library_get_images` SHALL take `uris` (1 to 50), send one Mopidy image request, and return one entry per requested URI, in input order, with its compact images (possibly none). A URI without images SHALL NOT be an error. When no URI has images and every requested URI's scheme has no enabled backend, it SHALL fail with the unknown-URI error; when at least one URI has an enabled scheme, it SHALL return the empty lists.

#### Scenario: Images for known URIs
- **GIVEN** a track URI has one 720x404 image and an album URI has none
- **WHEN** `library_get_images` is called with both
- **THEN** the result lists the track URI with one image carrying `uri`, `width: 720` and `height: 404`, and the album URI with an empty list

#### Scenario: Images for a URI whose scheme has no backend
- **GIVEN** the enabled URI schemes are `file` and `youtube`
- **WHEN** `library_get_images` is called with only `spotify:album:abc`
- **THEN** the result has `isError: true`, names `spotify:album:abc`, and lists `file` and `youtube` as the enabled schemes

#### Scenario: Images for a mixed batch with an unhandled scheme
- **GIVEN** the enabled URI schemes are `file` and `youtube`, and Mopidy returns no images for `spotify:album:abc` or `file:///music/tone-440.wav`
- **WHEN** `library_get_images` is called with both
- **THEN** the result lists both URIs with empty image lists, and there is no `isError`
