# playlists Specification

## Purpose

Lets agents list, view, create, edit and delete the stored playlists of whatever Mopidy backends store playlists, and save the tracklist as a playlist, without silently overwriting a playlist or dropping tracks the agent did not see.

## Requirements

### Requirement: Playlist tool annotations
The `playlists` toolset SHALL contain these tools with these `readOnlyHint` / `destructiveHint` / `idempotentHint` values:
- `playlists_list` and `playlists_get`: true / false / true
- `playlists_create` and `playlists_add_tracks`: false / false / false
- `playlists_remove_tracks`: false / true / false
- `playlists_delete`: false / true / true

#### Scenario: Playlist tools in read-only mode
- **GIVEN** read-only mode
- **WHEN** a client lists tools
- **THEN** `playlists_list` and `playlists_get` are listed, and `playlists_create`, `playlists_add_tracks`, `playlists_remove_tracks` and `playlists_delete` are not

#### Scenario: Playlist write tool annotations
- **WHEN** a client lists tools with the default configuration
- **THEN** `playlists_create` and `playlists_add_tracks` have hints false / false / false, `playlists_remove_tracks` has false / true / false, and `playlists_delete` has false / true / true

### Requirement: List playlists
`playlists_list` SHALL take the pagination inputs (default limit 50, maximum 200) and SHALL return the stored playlists of every backend, in Mopidy's order, as compact references with `total` and `nextOffset`, plus `uriSchemes`: the URI schemes of the backends that store playlists. No playlists SHALL be an empty page, not an error.

#### Scenario: List playlists of all backends
- **GIVEN** Mopidy has the playlists `m3u:Road%20trip.m3u8` named `Road trip` and `m3u:Focus.m3u8` named `Focus`, and the playlist URI schemes are `m3u`
- **WHEN** `playlists_list` is called
- **THEN** the result lists both with their `uri`, `name` and `type: "playlist"`, `total: 2`, `nextOffset: null` and `uriSchemes: ["m3u"]`

#### Scenario: No playlists
- **GIVEN** Mopidy has no stored playlists
- **WHEN** `playlists_list` is called
- **THEN** the result has no items, `total: 0`, and no `isError`

#### Scenario: Playlist list is paginated
- **GIVEN** Mopidy has 60 stored playlists
- **WHEN** `playlists_list` is called without `limit` or `offset`
- **THEN** the result has the first 50, `total: 60` and `nextOffset: 50`

#### Scenario: List playlists while Mopidy is offline
- **GIVEN** Mopidy is unreachable
- **WHEN** `playlists_list` is called
- **THEN** the result has `isError: true` with the offline message

### Requirement: View a playlist
`playlists_get` SHALL take a playlist `uri` and the pagination inputs (default limit 50, maximum 200), and SHALL return the playlist's `uri`, `name` and a page of its tracks in playlist order, each as a compact track with its 0-based `position` in the playlist, with `total` and `nextOffset`.

#### Scenario: View a playlist's tracks
- **GIVEN** the playlist `m3u:Road%20trip.m3u8` named `Road trip` holds three tracks that have only a URI and a name
- **WHEN** `playlists_get` is called with that URI
- **THEN** the result has `name: "Road trip"`, the three tracks with `position` 0, 1 and 2 and their `uri` and `name`, `total: 3` and `nextOffset: null`

#### Scenario: Playlist tracks are paginated
- **GIVEN** a playlist holds 120 tracks
- **WHEN** `playlists_get` is called with `offset: 50`
- **THEN** the result holds the tracks at positions 50 to 99, `total: 120` and `nextOffset: 100`

### Requirement: Missing or foreign playlist URIs
When Mopidy finds no playlist for a given playlist URI, every playlist tool that takes one SHALL fail before changing anything:
- scheme without an enabled backend: the unknown-URI error listing the enabled schemes and suggesting `playlists_list`
- enabled scheme whose backend stores no playlists: the unsupported-operation error naming the playlist schemes and suggesting `library_lookup`
- otherwise: the unknown-URI error suggesting `playlists_list`.

#### Scenario: Playlist not found
- **GIVEN** the playlist URI schemes are `m3u` and Mopidy finds no playlist for `m3u:Gone.m3u8`
- **WHEN** `playlists_get` is called with that URI
- **THEN** the result has `isError: true`, names `m3u:Gone.m3u8`, and suggests copying the URI from `playlists_list`

#### Scenario: Playlist URI whose scheme has no backend
- **GIVEN** the enabled URI schemes are `file`, `m3u` and `youtube`
- **WHEN** `playlists_get` is called with `spotify:playlist:abc`
- **THEN** the result has `isError: true`, names `spotify:playlist:abc`, lists `file`, `m3u` and `youtube` as the enabled schemes, and suggests `playlists_list`

#### Scenario: URI of a backend without stored playlists
- **GIVEN** `youtube` is an enabled URI scheme, the playlist URI schemes are only `m3u`, and Mopidy finds no playlist for `youtube:playlist:PL123`
- **WHEN** `playlists_get` is called with that URI
- **THEN** the result has `isError: true`, says the `youtube` backend does not store playlists, names `m3u` as the playlist scheme, and suggests `library_lookup`

### Requirement: Track sources for playlist edits
`playlists_create` and `playlists_add_tracks` SHALL take their tracks either from `trackUris` (1-100 URIs) or from the current tracklist (`fromTracklist: true`), never both. `trackUris` SHALL accept track, album and other library URIs, each expanded to its tracks, and stored-playlist URIs (whose scheme is a playlist URI scheme), each expanded to the playlist's tracks in order. Duplicate URIs SHALL be kept.

#### Scenario: Album URI adds all its tracks
- **GIVEN** an album URI resolves to three tracks
- **WHEN** `playlists_add_tracks` is called with that album URI
- **THEN** the three tracks are added in the album's order and the result has `added: 3`

#### Scenario: Stored playlist URI adds its tracks
- **GIVEN** the playlist URI schemes are `m3u`, and the stored playlist `m3u:Focus.m3u8` holds tracks X and Y
- **WHEN** `playlists_add_tracks` is called with `trackUris: ["m3u:Focus.m3u8"]`
- **THEN** the playlist is saved with X and Y appended in that order, and the result has `added: 2`

#### Scenario: Both or neither track source is rejected
- **WHEN** `playlists_create` is called with `trackUris` and `fromTracklist: true`, or `playlists_add_tracks` is called with neither
- **THEN** each result has `isError: true` and nothing is sent to Mopidy

### Requirement: Track source limits
A `playlists_create` or `playlists_add_tracks` call SHALL fail without creating or saving anything when its tracks number more than 500, when every `trackUris` entry is a stored playlist without tracks, or when any URI resolves to nothing. A stored playlist without tracks next to sources that have tracks SHALL add nothing and SHALL NOT be an error. Each tool's description SHALL state both limits: 100 URIs and 500 tracks.

#### Scenario: Unknown stored playlist in trackUris adds nothing
- **GIVEN** the playlist URI schemes are `m3u`, and Mopidy finds no playlist for `m3u:Gone.m3u8`
- **WHEN** `playlists_add_tracks` is called with `trackUris: ["m3u:Gone.m3u8"]`
- **THEN** the result has `isError: true`, names `m3u:Gone.m3u8`, and Mopidy is not asked to save a playlist

#### Scenario: Empty stored playlist adds nothing
- **GIVEN** the stored playlist `m3u:Empty.m3u8` holds no tracks
- **WHEN** `playlists_add_tracks` is called with `trackUris: ["m3u:Empty.m3u8"]`
- **THEN** the result has `isError: true`, its text contains `"m3u:Empty.m3u8" is an empty playlist`, and Mopidy is not asked to save a playlist

#### Scenario: Empty stored playlist next to other tracks is skipped
- **GIVEN** the stored playlist `m3u:Empty.m3u8` holds no tracks, and the track URI A resolves to track A
- **WHEN** `playlists_add_tracks` is called with `trackUris: ["m3u:Empty.m3u8", A]`
- **THEN** the playlist is saved with A appended, and the result has `added: 1` and no `isError`

#### Scenario: Unknown track URI adds nothing
- **GIVEN** one of two track URIs resolves to nothing and its scheme is enabled
- **WHEN** `playlists_add_tracks` is called with both
- **THEN** the result has `isError: true`, names the URI that resolved to nothing, and Mopidy is not asked to save the playlist

#### Scenario: Too many tracks in one addition
- **GIVEN** an album URI resolves to 501 tracks
- **WHEN** `playlists_add_tracks` is called with it
- **THEN** the result has `isError: true`, states the maximum of 500 tracks per call, and Mopidy is not asked to save the playlist

#### Scenario: Too many tracks in a new playlist
- **GIVEN** an album URI resolves to 501 tracks
- **WHEN** `playlists_create` is called with `name: "Big"` and that URI in `trackUris`
- **THEN** the result has `isError: true`, states the maximum of 500 tracks per call, and Mopidy is not asked to create a playlist

### Requirement: Save the tracklist as a playlist
With `fromTracklist: true`, `playlists_create` and `playlists_add_tracks` SHALL read the current tracklist and use its tracks, in tracklist order and without their tracklist IDs, exactly as `trackUris` tracks would be used. An empty tracklist SHALL fail with an error that says so and suggests `tracklist_add`. A tracklist of more than 500 entries SHALL fail with the 500-track limit and the tracklist length. Neither failure SHALL create or save anything.

#### Scenario: Save the tracklist as a new playlist
- **GIVEN** the playlist URI schemes are `m3u`, no playlist is named `Tonight`, and the tracklist holds tracks A and B
- **WHEN** `playlists_create` is called with `name: "Tonight"` and `fromTracklist: true`
- **THEN** the created playlist is saved with A and B in that order, `core.library.lookup` is not called, and the result has `trackCount: 2`

#### Scenario: Append the tracklist to a playlist
- **GIVEN** a playlist holds track X, and the tracklist holds tracks A and B
- **WHEN** `playlists_add_tracks` is called with that playlist and `fromTracklist: true`
- **THEN** the playlist is saved with X, A and B in that order, and the result has `added: 2`, `position: 1` and `trackCount: 3`

#### Scenario: Save an empty tracklist
- **GIVEN** the tracklist is empty
- **WHEN** `playlists_create` is called with `name: "Tonight"` and `fromTracklist: true`
- **THEN** the result has `isError: true`, says the tracklist is empty, suggests `tracklist_add`, and Mopidy is not asked to create a playlist

#### Scenario: Tracklist too long to save
- **GIVEN** the tracklist holds 501 entries
- **WHEN** `playlists_add_tracks` is called with a playlist and `fromTracklist: true`
- **THEN** the result has `isError: true`, states the maximum of 500 tracks per call and the tracklist length of 501, and Mopidy is not asked to save the playlist

### Requirement: Create a playlist
`playlists_create` SHALL take a `name` (1-100 characters after trimming), an optional `uriScheme` and an optional track source (`trackUris` or `fromTracklist`), and SHALL create the playlist in the backend for `uriScheme`, or Mopidy's choice when omitted. It SHALL resolve the tracks before asking Mopidy to create anything. It SHALL return the created playlist's `uri`, `name` and `trackCount`.

#### Scenario: Create an empty playlist
- **GIVEN** the playlist URI schemes are `m3u` and no playlist is named `Road trip`
- **WHEN** `playlists_create` is called with `name: "Road trip"`
- **THEN** Mopidy is asked to create `Road trip` without a URI scheme, and the result is `{ uri: "m3u:Road%20trip.m3u8", name: "Road trip", trackCount: 0 }`

#### Scenario: Create a playlist in a chosen backend
- **GIVEN** the playlist URI schemes are `m3u`
- **WHEN** `playlists_create` is called with `name: "Focus"` and `uriScheme: "m3u"`
- **THEN** Mopidy is asked to create `Focus` with URI scheme `m3u`

#### Scenario: Create a playlist with tracks
- **GIVEN** `file:///music/tone-440.wav` and `youtube:video:gAjR4_CbPpQ` each resolve to one track
- **WHEN** `playlists_create` is called with `name: "Mix"` and those two `trackUris`
- **THEN** the tracks are resolved before Mopidy is asked to create the playlist, the created playlist is saved with the two tracks in that order, and the result has `trackCount: 2`

#### Scenario: Create with an unknown track URI creates nothing
- **GIVEN** `file:///music/missing.wav` resolves to nothing and `file` is an enabled scheme
- **WHEN** `playlists_create` is called with that URI in `trackUris`
- **THEN** the result has `isError: true`, names `file:///music/missing.wav`, and Mopidy is not asked to create a playlist

### Requirement: Create refuses unsafe targets
`playlists_create` SHALL NOT ask Mopidy to create a playlist when a playlist with the same name, compared case-insensitively after trimming and Unicode NFC normalization, already exists in the target backend (any backend when `uriScheme` is omitted), when `uriScheme` is not a playlist URI scheme, or when no backend stores playlists. Each case SHALL be an `isError` result naming the next step.

#### Scenario: Create refuses an existing name
- **GIVEN** the playlist `m3u:Road%20trip.m3u8` named `Road trip` exists
- **WHEN** `playlists_create` is called with `name: "road trip "`
- **THEN** the result has `isError: true`, names `m3u:Road%20trip.m3u8`, suggests `playlists_add_tracks` or another name, and Mopidy is not asked to create a playlist

#### Scenario: Create in a scheme without playlist support
- **GIVEN** the playlist URI schemes are `m3u`
- **WHEN** `playlists_create` is called with `name: "Mix"` and `uriScheme: "youtube"`
- **THEN** the result has `isError: true`, lists `m3u` as the playlist scheme, and Mopidy is not asked to create a playlist

#### Scenario: No backend stores playlists
- **GIVEN** the playlist URI schemes are empty
- **WHEN** `playlists_create` is called with `name: "Mix"`
- **THEN** the result has `isError: true`, says no enabled backend stores playlists, and Mopidy is not asked to create a playlist

#### Scenario: Backend declines to create
- **GIVEN** the playlist URI schemes are `m3u` and Mopidy answers the create request with null
- **WHEN** `playlists_create` is called with `name: "Mix"`
- **THEN** the result has `isError: true` and says the backend did not create the playlist

### Requirement: Add tracks to a playlist
`playlists_add_tracks` SHALL take a playlist `uri`, a track source (`trackUris` or `fromTracklist`) and an optional 0-based `position` (default: the end). It SHALL resolve the tracks first, then read the whole playlist and save it back to back, with the tracks inserted before `position` and every existing track kept unchanged and in order. It SHALL return `uri`, `name`, `added`, `position` and `trackCount`.

#### Scenario: Append tracks to a playlist
- **GIVEN** a playlist holds tracks A and B, and `file:///music/tone-523.wav` resolves to one track
- **WHEN** `playlists_add_tracks` is called with that playlist and `trackUris: ["file:///music/tone-523.wav"]`
- **THEN** Mopidy is asked to save the playlist with A, B and the new track in that order, A and B unchanged, and the result has `added: 1`, `position: 2` and `trackCount: 3`

#### Scenario: Insert tracks at a position
- **GIVEN** a playlist holds tracks A and B
- **WHEN** `playlists_add_tracks` is called with one track URI and `position: 0`
- **THEN** the playlist is saved with the new track, A and B in that order

#### Scenario: Track URIs are resolved before the playlist is read
- **GIVEN** a playlist holds track A
- **WHEN** `playlists_add_tracks` is called with one track URI
- **THEN** `core.library.lookup` is sent before `core.playlists.lookup` of the playlist, and `core.playlists.save` is the next request after that `core.playlists.lookup`

### Requirement: Failed additions save nothing
`playlists_add_tracks` SHALL fail without saving when the playlist is missing or when `position` is greater than the track count, in addition to the track-source failures. When Mopidy does not save the playlist, it SHALL fail with the unsupported-operation error.

#### Scenario: Position beyond the end is rejected
- **GIVEN** a playlist holds two tracks
- **WHEN** `playlists_add_tracks` is called with `position: 3`
- **THEN** the result has `isError: true`, states that the playlist has 2 tracks, and Mopidy is not asked to save the playlist

#### Scenario: Add to a playlist that does not exist
- **GIVEN** the playlist URI schemes are `m3u` and Mopidy finds no playlist for `m3u:Gone.m3u8`
- **WHEN** `playlists_add_tracks` is called with that URI
- **THEN** the result has `isError: true`, suggests `playlists_list`, and Mopidy is not asked to save a playlist

#### Scenario: Add to a playlist on a backend that cannot save
- **GIVEN** Mopidy answers the save request with null
- **WHEN** `playlists_add_tracks` is called
- **THEN** the result has `isError: true` and says the backend did not save the playlist

#### Scenario: Playlist save times out
- **GIVEN** Mopidy does not answer the save request
- **WHEN** the call timeout elapses
- **THEN** the result has `isError: true` and says the operation may still have been applied

### Requirement: Playlist edits do not lose concurrent changes
The read-and-write part of the playlist write tools SHALL run one at a time within one server process, so that two edits of the same playlist made through this server, over any transport, both take effect. A write that fails SHALL NOT block the writes after it. While Mopidy is offline, a write that waited behind another write SHALL fail with the offline error as soon as its turn comes, without waiting for the connection again.

#### Scenario: Concurrent additions to one playlist keep both
- **GIVEN** a playlist holds track A, Mopidy stores whatever is saved, and Mopidy holds back its answer to the first playlist read until both calls have been made
- **WHEN** `playlists_add_tracks` is called twice at the same time on that playlist, once with track B and once with track C
- **THEN** only one playlist read is sent before that answer, both calls succeed, and the last saved playlist holds A, B and C

#### Scenario: A failed playlist write does not block the next one
- **GIVEN** Mopidy answers the first playlist save with a JSON-RPC error and accepts the next one
- **WHEN** `playlists_add_tracks` is called twice at the same time on one playlist
- **THEN** one result has `isError: true` with Mopidy's error, and the other succeeds

#### Scenario: Connection lost during a playlist save
- **GIVEN** the connection to Mopidy closes while `playlists_remove_tracks` waits for the answer to its save
- **WHEN** Mopidy is back online and `playlists_remove_tracks` is called again
- **THEN** the first result has `isError: true` and says the outcome is unknown and to check the current state, and the second call saves the playlist normally

#### Scenario: Queued playlist writes fail fast while Mopidy is offline
- **GIVEN** Mopidy is unreachable
- **WHEN** `playlists_delete` is called twice at the same time
- **THEN** both results have `isError: true` with the offline message once a single 5-second connection wait has elapsed, and nothing is sent to Mopidy

### Requirement: Remove tracks from a playlist
`playlists_remove_tracks` SHALL take a playlist `uri` and `tracks` (1-200 objects of a unique 0-based `position` and the track `uri` expected there). It SHALL save the playlist without those positions, keeping the other tracks in order, and return `uri`, `name`, `removed` and `trackCount`.

#### Scenario: Remove tracks by position
- **GIVEN** a playlist holds tracks A, B, C and D
- **WHEN** `playlists_remove_tracks` is called with positions 1 (B's URI) and 3 (D's URI)
- **THEN** the playlist is saved with A and C in that order, and the result has `removed: 2` and `trackCount: 2`

#### Scenario: Duplicate positions are rejected
- **WHEN** `playlists_remove_tracks` is called with position 1 twice
- **THEN** the result has `isError: true` and nothing is sent to Mopidy

#### Scenario: Remove tracks from a playlist that does not exist
- **GIVEN** the playlist URI schemes are `m3u` and Mopidy finds no playlist for `m3u:Gone.m3u8`
- **WHEN** `playlists_remove_tracks` is called with that URI
- **THEN** the result has `isError: true`, suggests `playlists_list`, and Mopidy is not asked to save a playlist

### Requirement: Removal checks what it removes
`playlists_remove_tracks` SHALL fail without saving when any position is not less than the track count or holds a track whose URI differs from the expected one, and the message SHALL tell the caller to read the playlist again with `playlists_get`.

#### Scenario: Stale position is rejected
- **GIVEN** a playlist holds tracks A and B
- **WHEN** `playlists_remove_tracks` is called with position 1 and the URI of track C
- **THEN** the result has `isError: true`, says position 1 holds B's URI, suggests `playlists_get`, and Mopidy is not asked to save the playlist

#### Scenario: Position past the end is rejected
- **GIVEN** a playlist holds tracks A and B
- **WHEN** `playlists_remove_tracks` is called with position 2
- **THEN** the result has `isError: true`, states that the playlist has 2 tracks, and Mopidy is not asked to save the playlist

### Requirement: Delete a playlist
`playlists_delete` SHALL take a playlist `uri`, confirm the playlist exists, delete it, and return the deleted playlist's `uri`, `name` and `trackCount`. When Mopidy reports that it did not delete the playlist, it SHALL fail with the unsupported-operation error.

#### Scenario: Delete a playlist
- **GIVEN** the playlist `m3u:Focus.m3u8` named `Focus` holds three tracks, and Mopidy reports the delete succeeded
- **WHEN** `playlists_delete` is called with that URI
- **THEN** the result is `{ uri: "m3u:Focus.m3u8", name: "Focus", trackCount: 3 }`

#### Scenario: Delete a playlist that does not exist
- **GIVEN** the playlist URI schemes are `m3u` and Mopidy finds no playlist for `m3u:Gone.m3u8`
- **WHEN** `playlists_delete` is called with that URI
- **THEN** the result has `isError: true`, suggests `playlists_list`, and Mopidy is not asked to delete anything

#### Scenario: Backend refuses to delete
- **GIVEN** the playlist exists and Mopidy answers the delete request with false
- **WHEN** `playlists_delete` is called
- **THEN** the result has `isError: true` and says the backend did not delete the playlist
