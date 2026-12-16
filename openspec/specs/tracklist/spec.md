# tracklist Specification

## Purpose

Lets agents inspect and edit Mopidy's play queue (the tracklist), which is shared with every other Mopidy client: list it page by page, add tracks by URI (including every track of a stored playlist), remove, move, shuffle and clear entries, and set the random, repeat, single and consume options.

## Requirements

### Requirement: Tracklist tools and their hints
The `tracklist` toolset SHALL contain `tracklist_list`, `tracklist_add`, `tracklist_remove`, `tracklist_clear`, `tracklist_move`, `tracklist_shuffle` and `tracklist_set_options`, with the `readOnlyHint` / `destructiveHint` / `idempotentHint` values given in the scenario below. Only `tracklist_list` is read-only, so it SHALL be the only tracklist tool listed in read-only mode.

#### Scenario: Tracklist tool annotations
- **WHEN** a client lists tools
- **THEN** the hints (read-only, destructive, idempotent) are:

  | Tool | read-only | destructive | idempotent |
  |---|---|---|---|
  | `tracklist_list` | true | false | true |
  | `tracklist_add` | false | false | false |
  | `tracklist_remove` | false | true | true |
  | `tracklist_clear` | false | true | true |
  | `tracklist_move` | false | false | false |
  | `tracklist_shuffle` | false | true | false |
  | `tracklist_set_options` | false | false | true |

#### Scenario: Only tracklist_list in read-only mode
- **GIVEN** read-only mode
- **WHEN** a client lists tools
- **THEN** `tracklist_list` is listed and no other `tracklist_` tool is

### Requirement: List the tracklist
`tracklist_list` SHALL take the pagination inputs (default limit 50, maximum 200) and return the entries of that page as compact tracklist tracks, each with its 0-based `position`. It SHALL also return `total` (the tracklist length), `nextOffset`, the tracklist `version`, and `current` (`{ tlid, position }` of the current entry, or null). It SHALL request only that page from Mopidy, never the whole tracklist.

#### Scenario: List a tracklist page
- **GIVEN** the tracklist holds tlids 1, 2 and 3 (`file:///music/tone-440.wav`, `tone-523.wav`, `tone-659.wav`), tlid 2 is current at position 1, and the version is 7
- **WHEN** `tracklist_list` is called without input
- **THEN** Mopidy is asked for the slice from 0 to 50, and the result lists the three entries with positions 0, 1 and 2 and their tlids, with `total: 3`, `nextOffset: null`, `version: 7` and `current: { tlid: 2, position: 1 }`

#### Scenario: List a later page of a long tracklist
- **GIVEN** the tracklist holds 120 entries
- **WHEN** `tracklist_list` is called with `limit: 50` and `offset: 50`
- **THEN** Mopidy is asked for the slice from 50 to 100 and never for the whole tracklist, and the result has 50 entries with positions 50 to 99, `total: 120` and `nextOffset: 100`

#### Scenario: List an empty tracklist
- **GIVEN** the tracklist is empty and nothing is current
- **WHEN** `tracklist_list` is called
- **THEN** the result has no entries, `total: 0`, `nextOffset: null`, `current: null`, `nextTlid: null`, and no `isError`

#### Scenario: List the tracklist while Mopidy is offline
- **GIVEN** Mopidy is unreachable
- **WHEN** `tracklist_list` is called
- **THEN** the result has `isError: true` with the offline message

### Requirement: Listing shows what plays next and the options
`tracklist_list` SHALL return `nextTlid`, the tlid of the entry Mopidy plays when the current track ends (null when playback will stop), and `options` with the current `random`, `repeat`, `single` and `consume` values.

#### Scenario: List shows the next entry and the options
- **GIVEN** tlid 2 is current, Mopidy reports tlid 3 as the entry played at the end of the current track, and the options are random off, repeat on, single off, consume off
- **WHEN** `tracklist_list` is called
- **THEN** the result has `nextTlid: 3` and `options: { random: false, repeat: true, single: false, consume: false }`

### Requirement: Add tracks by URI
`tracklist_add` SHALL take `uris` (1 to 50 URIs, duplicates kept) and an optional `position` (integer from 0), and SHALL send one Mopidy add for all URIs, with the insert position only when given. It SHALL return `added` (the first 50 new entries, compact), `addedCount`, `position` (where the first new entry landed), `length` (after the add), `version` and `emptyPlaylists`.

#### Scenario: Add URIs to the end of the tracklist
- **GIVEN** the tracklist holds 2 entries and adding `file:///music/tone-659.wav` creates tlid 8
- **WHEN** `tracklist_add` is called with `uris: ["file:///music/tone-659.wav"]`
- **THEN** Mopidy is asked to add those URIs without an insert position, and the result lists tlid 8 in `added`, with `addedCount: 1`, `position: 2`, `length: 3` and an empty `emptyPlaylists`

#### Scenario: Add URIs at a position
- **WHEN** `tracklist_add` is called with `uris: ["file:///music/tone-659.wav"]` and `position: 0`
- **THEN** Mopidy is asked to add the URI at position 0, and the result has `position: 0`

#### Scenario: Add at a position past the end appends
- **GIVEN** the tracklist holds 3 entries, and Mopidy appends when asked to insert at position 999
- **WHEN** `tracklist_add` is called with `position: 999`
- **THEN** the result has no `isError` and reports `position: 3`, where the entry actually landed

#### Scenario: Add a URI that expands to many tracks
- **GIVEN** an album URI resolves to 60 tracks
- **WHEN** `tracklist_add` is called with that URI
- **THEN** `added` holds the first 50 new entries and `addedCount` is 60

#### Scenario: Negative add position is rejected
- **WHEN** `tracklist_add` is called with `position: -1`
- **THEN** the result has `isError: true` naming `position`, and nothing is sent to Mopidy

#### Scenario: Too many URIs to add
- **WHEN** `tracklist_add` is called with 51 URIs
- **THEN** the result has `isError: true` and nothing is sent to Mopidy

### Requirement: Add stored playlists
Before adding, `tracklist_add` SHALL look up each given URI whose scheme Mopidy reports as storing playlists. A URI that Mopidy returns a playlist for SHALL be replaced, at its place in `uris`, by the URIs of that playlist's tracks in playlist order. URIs without such a scheme SHALL NOT be looked up.

#### Scenario: Add a stored playlist
- **GIVEN** `m3u` stores playlists, and the playlist `m3u:mix.m3u8` holds `file:///music/tone-440.wav` and `file:///music/tone-659.wav`
- **WHEN** `tracklist_add` is called with `uris: ["file:///music/tone-523.wav", "m3u:mix.m3u8"]`
- **THEN** Mopidy is asked to add `["file:///music/tone-523.wav", "file:///music/tone-440.wav", "file:///music/tone-659.wav"]` in that order, and the result has `addedCount: 3`

#### Scenario: Add without a stored-playlist URI looks up no playlist
- **GIVEN** `m3u` stores playlists
- **WHEN** `tracklist_add` is called with `uris: ["file:///music/tone-440.wav"]`
- **THEN** no playlist lookup is sent to Mopidy

### Requirement: URIs that are not stored playlists are added unchanged
When Mopidy returns no playlist for a URI with a playlist scheme, `tracklist_add` SHALL pass that URI to the add unchanged, so a backend that resolves its own track or playlist URIs still adds them.

#### Scenario: Add a playlist URI that no playlist backend knows
- **GIVEN** `m3u` stores playlists, Mopidy has no playlist `m3u:gone.m3u8`, and Mopidy adds nothing for that URI
- **WHEN** `tracklist_add` is called with `uris: ["m3u:gone.m3u8"]`
- **THEN** Mopidy is asked to add `["m3u:gone.m3u8"]` unchanged, and the result has `isError: true` and names `m3u:gone.m3u8`

#### Scenario: Add a track URI whose scheme also stores playlists
- **GIVEN** `spotify` stores playlists, Mopidy has no playlist `spotify:track:abc`, and adding `spotify:track:abc` creates tlid 5
- **WHEN** `tracklist_add` is called with `uris: ["spotify:track:abc"]`
- **THEN** Mopidy is asked to add `["spotify:track:abc"]` unchanged, and the result lists tlid 5 in `added` with no `isError`

### Requirement: Empty stored playlists
`tracklist_add` SHALL report each given stored playlist without tracks in `emptyPlaylists`. When every given URI is such a playlist, it SHALL fail with a precondition error and add nothing.

#### Scenario: Add an empty stored playlist
- **GIVEN** `m3u` stores playlists, and the playlist `m3u:empty.m3u8` has no tracks
- **WHEN** `tracklist_add` is called with `uris: ["m3u:empty.m3u8"]`
- **THEN** the result has `isError: true`, names `m3u:empty.m3u8` and says it is an empty playlist, and no add is sent to Mopidy

#### Scenario: Add an empty stored playlist together with a track
- **GIVEN** `m3u` stores playlists, and the playlist `m3u:empty.m3u8` has no tracks
- **WHEN** `tracklist_add` is called with `uris: ["m3u:empty.m3u8", "file:///music/tone-440.wav"]`
- **THEN** Mopidy is asked to add `["file:///music/tone-440.wav"]`, and the result has `addedCount: 1`, `emptyPlaylists: ["m3u:empty.m3u8"]` and no `isError`

### Requirement: Adding unknown URIs fails
When Mopidy adds nothing for the given URIs, `tracklist_add` SHALL fail with the unknown-URI error. That error lists the enabled URI schemes when a URI's scheme has no backend, and otherwise suggests copying URIs from `library_search` or `library_browse`. Entries a backend adds for missing items (placeholder tracks without a duration) SHALL be returned as added, and the tool description SHALL warn that such entries may not play.

#### Scenario: Add a URI whose scheme has no backend
- **GIVEN** the enabled URI schemes are `file` and `youtube`, and Mopidy adds nothing for `spotify:track:abc`
- **WHEN** `tracklist_add` is called with `uris: ["spotify:track:abc"]`
- **THEN** the result has `isError: true`, names `spotify:track:abc`, and lists `file` and `youtube` as the enabled schemes

#### Scenario: Add a URI that resolves to nothing
- **GIVEN** `file` is an enabled scheme and Mopidy adds nothing for `file:///music/gone.wav`
- **WHEN** `tracklist_add` is called with that URI
- **THEN** the result has `isError: true`, names the URI, and suggests copying URIs from `library_search` or `library_browse`

#### Scenario: Add a missing file as a placeholder entry
- **GIVEN** Mopidy adds `file:///music/missing.wav` as tlid 4 with the name `missing.wav` and no length
- **WHEN** `tracklist_add` is called with that URI
- **THEN** `added` holds exactly `{ tlid: 4, uri: "file:///music/missing.wav", name: "missing.wav" }` and there is no `isError`

#### Scenario: Add description warns about entries without a duration
- **WHEN** a client lists tools
- **THEN** the `tracklist_add` description says that an added entry without a duration may not exist on the backend and may fail to play

### Requirement: Adding to a full tracklist fails
When Mopidy reports that the tracklist is full, `tracklist_add` SHALL fail with a precondition error. The message SHALL say that the tracklist is full, that some tracks may have been added, and that entries can be removed with `tracklist_remove` or `tracklist_clear`. Only Mopidy's error type SHALL identify this case, not its message text.

#### Scenario: Add to a full tracklist
- **GIVEN** Mopidy answers the add with the error type `TracklistFull` and the message `Tracklist may contain at most 10000 tracks.`
- **WHEN** `tracklist_add` is called
- **THEN** the result has `isError: true`, starts with `Cannot add to the tracklist:`, says the tracklist is full and that some tracks may have been added, and names `tracklist_remove` and `tracklist_clear`

#### Scenario: Another Mopidy error mentioning a full tracklist is not mistaken for it
- **GIVEN** Mopidy answers the add with the error type `ValidationError` and the message `TracklistFull: not really`
- **WHEN** `tracklist_add` is called
- **THEN** the result has `isError: true`, contains `ValidationError: TracklistFull: not really`, and does not name `tracklist_clear`

### Requirement: Remove entries
`tracklist_remove` SHALL take exactly one of `tlids` (1 to 200 integers from 1) or `uris` (1 to 50 URIs). It SHALL remove every entry with one of those tlids or URIs, and SHALL return `removed` (the first 50 removed entries, compact), `removedCount`, `notFound` (the given tlids or URIs that matched no entry, in input order) and `version`. It SHALL never send Mopidy a remove request with empty criteria or with an empty list of tlids or URIs.

#### Scenario: Remove entries by tlid
- **GIVEN** the tracklist holds tlids 1, 2 and 3
- **WHEN** `tracklist_remove` is called with `tlids: [1, 3]`
- **THEN** Mopidy is asked to remove with the criteria `{ tlid: [1, 3] }`, and the result lists tlids 1 and 3 in `removed` with `removedCount: 2` and an empty `notFound`

#### Scenario: Remove every entry of a URI
- **GIVEN** `file:///music/tone-440.wav` is in the tracklist twice, as tlids 1 and 4
- **WHEN** `tracklist_remove` is called with `uris: ["file:///music/tone-440.wav"]`
- **THEN** Mopidy is asked to remove with the criteria `{ uri: ["file:///music/tone-440.wav"] }`, and the result has `removedCount: 2`

#### Scenario: Remove with some tlids not in the tracklist
- **GIVEN** the tracklist holds tlid 1 but not tlid 9999
- **WHEN** `tracklist_remove` is called with `tlids: [1, 9999]`
- **THEN** the result lists tlid 1 in `removed`, `notFound` is `[9999]`, and there is no `isError`

#### Scenario: Remove entries that are not in the tracklist
- **GIVEN** no entry has tlid 9999
- **WHEN** `tracklist_remove` is called with `tlids: [9999]`
- **THEN** the result has `isError: true`, starts with `Cannot remove from the tracklist:`, names tlid 9999, says it may already have been removed, and suggests `tracklist_list`

#### Scenario: Remove requires exactly one of tlids or uris
- **WHEN** `tracklist_remove` is called with both `tlids` and `uris`, or with neither
- **THEN** the result has `isError: true` saying exactly one of `tlids` or `uris` is required, and nothing is sent to Mopidy

#### Scenario: Remove never sends empty criteria
- **WHEN** `tracklist_remove` is called with `tlids: []`, or with `uris: []`
- **THEN** the result has `isError: true` and nothing is sent to Mopidy

### Requirement: Clear the tracklist
`tracklist_clear` SHALL take no input, remove every entry, and return `removedCount` (the tracklist length just before clearing) and `version`. Clearing an empty tracklist SHALL succeed. The description SHALL say that clearing also stops playback.

#### Scenario: Clear the tracklist
- **GIVEN** the tracklist holds 3 entries
- **WHEN** `tracklist_clear` is called
- **THEN** Mopidy is asked to clear the tracklist, and the result has `removedCount: 3` and the new version

#### Scenario: Clear an empty tracklist
- **GIVEN** the tracklist is empty
- **WHEN** `tracklist_clear` is called
- **THEN** the result has `removedCount: 0` and no `isError`

#### Scenario: Clear description warns that playback stops
- **WHEN** a client lists tools
- **THEN** the `tracklist_clear` description says that clearing the tracklist stops playback

### Requirement: Move entries
`tracklist_move` SHALL take `fromPosition` (integer from 0), `count` (integer from 1, default 1) and `toPosition` (integer from 0). It SHALL move the `count` entries starting at `fromPosition` so that the first of them ends up at `toPosition`. A `toPosition` past the end SHALL be treated as the end of the tracklist, as `tracklist_add` treats a `position` past the end, and SHALL NOT be an error. It SHALL return `position` (where the first moved entry ended up), `count` and `version`.

#### Scenario: Move one entry to the top
- **GIVEN** the tracklist holds 5 entries
- **WHEN** `tracklist_move` is called with `fromPosition: 3` and `toPosition: 0`
- **THEN** Mopidy is asked to move start 3, end 4, to position 0, and the result has `position: 0` and `count: 1`

#### Scenario: Move a block of entries
- **GIVEN** the tracklist holds 5 entries
- **WHEN** `tracklist_move` is called with `fromPosition: 0`, `count: 2` and `toPosition: 3`
- **THEN** Mopidy is asked to move start 0, end 2, to position 3, and the result has `position: 3` and `count: 2`

#### Scenario: Move to the end of the tracklist
- **GIVEN** the tracklist holds 5 entries
- **WHEN** `tracklist_move` is called with `fromPosition: 0` and `toPosition: 5`
- **THEN** Mopidy is asked to move start 0, end 1, to position 5, and the result has `position: 4`

#### Scenario: Move to a position past the end
- **GIVEN** the tracklist holds 5 entries
- **WHEN** `tracklist_move` is called with `fromPosition: 0` and `toPosition: 99`
- **THEN** Mopidy is asked to move start 0, end 1, to position 5, and the result has `position: 4` and no `isError`

#### Scenario: Move description explains positions past the end
- **WHEN** a client lists tools
- **THEN** the `tracklist_move` description, or its `toPosition` field description, says that a `toPosition` past the end moves the entries to the end

### Requirement: Moves outside the tracklist fail
`tracklist_move` SHALL check the moved range against the current tracklist length before moving. It SHALL fail with a precondition error, and send no move, when the range reaches past the last entry or when the tracklist is empty. The message SHALL state the length and suggest `tracklist_list`, or `tracklist_add` when the tracklist is empty.

#### Scenario: Move a range past the end
- **GIVEN** the tracklist holds 5 entries
- **WHEN** `tracklist_move` is called with `fromPosition: 4`, `count: 2` and `toPosition: 0`
- **THEN** the result has `isError: true`, says the tracklist has 5 entries, suggests `tracklist_list`, and no move is sent to Mopidy

#### Scenario: Move in an empty tracklist
- **GIVEN** the tracklist is empty
- **WHEN** `tracklist_move` is called with `fromPosition: 0` and `toPosition: 0`
- **THEN** the result has `isError: true`, says the tracklist is empty, suggests `tracklist_add`, and no move is sent to Mopidy

#### Scenario: Mopidy rejects a move after a concurrent change
- **GIVEN** the tracklist held 5 entries when checked, but Mopidy answers the move with the error type `AssertionError` and the message `end can not be larger than tracklist length`
- **WHEN** `tracklist_move` is called with `fromPosition: 4` and `toPosition: 0`
- **THEN** the result has `isError: true` and contains `end can not be larger than tracklist length`, and the move was sent exactly once

### Requirement: Shuffle entries
`tracklist_shuffle` SHALL take `fromPosition` (integer from 0, default 0) and an optional `count` (integer from 1). It SHALL shuffle the `count` entries starting at `fromPosition`, or all entries from `fromPosition` to the end when `count` is omitted. It SHALL return `shuffledCount` and `version`. It SHALL fail with a precondition error, and send no shuffle, when the tracklist is empty or the range reaches past the last entry.

#### Scenario: Shuffle the whole tracklist
- **GIVEN** the tracklist holds 5 entries
- **WHEN** `tracklist_shuffle` is called without input
- **THEN** Mopidy is asked to shuffle from start 0 with no end, and the result has `shuffledCount: 5`

#### Scenario: Shuffle the upcoming entries
- **GIVEN** the tracklist holds 5 entries and the current entry is at position 1
- **WHEN** `tracklist_shuffle` is called with `fromPosition: 2`
- **THEN** Mopidy is asked to shuffle from start 2 with no end, and the result has `shuffledCount: 3`

#### Scenario: Shuffle a range
- **GIVEN** the tracklist holds 5 entries
- **WHEN** `tracklist_shuffle` is called with `fromPosition: 1` and `count: 3`
- **THEN** Mopidy is asked to shuffle start 1, end 4, and the result has `shuffledCount: 3`

#### Scenario: Shuffle a range past the end
- **GIVEN** the tracklist holds 5 entries
- **WHEN** `tracklist_shuffle` is called with `fromPosition: 3` and `count: 5`
- **THEN** the result has `isError: true`, says the tracklist has 5 entries, and no shuffle is sent to Mopidy

#### Scenario: Shuffle starting past the end
- **GIVEN** the tracklist holds 5 entries
- **WHEN** `tracklist_shuffle` is called with `fromPosition: 5`
- **THEN** the result has `isError: true`, says the tracklist has 5 entries, and no shuffle is sent to Mopidy

#### Scenario: Shuffle an empty tracklist
- **GIVEN** the tracklist is empty
- **WHEN** `tracklist_shuffle` is called
- **THEN** the result has `isError: true`, says the tracklist is empty, suggests `tracklist_add`, and no shuffle is sent to Mopidy

#### Scenario: Shuffle description points to random mode
- **WHEN** a client lists tools
- **THEN** the `tracklist_shuffle` description says it reorders the tracklist once, and that `tracklist_set_options` with `random` plays in random order without reordering

### Requirement: Guard against concurrent tracklist changes
`tracklist_add`, `tracklist_move` and `tracklist_shuffle` SHALL accept an optional `expectedVersion` (integer from 0). When given, the tool SHALL read the tracklist version immediately before the change. If the version differs, the tool SHALL fail with a precondition error, change nothing, name both versions, and suggest calling `tracklist_list` again.

#### Scenario: Stale expected version stops a move
- **GIVEN** the tracklist version is 8
- **WHEN** `tracklist_move` is called with `fromPosition: 0`, `toPosition: 1` and `expectedVersion: 7`
- **THEN** the result has `isError: true`, names versions 7 and 8, suggests `tracklist_list`, and no move is sent to Mopidy

#### Scenario: Matching expected version lets an add through
- **GIVEN** the tracklist version is 7
- **WHEN** `tracklist_add` is called with `uris: ["file:///music/tone-659.wav"]`, `position: 0` and `expectedVersion: 7`
- **THEN** Mopidy is asked to add the URI at position 0, and the result has no `isError`

#### Scenario: Stale expected version stops an add
- **GIVEN** the tracklist version is 8
- **WHEN** `tracklist_add` is called with `uris: ["file:///music/tone-659.wav"]`, `position: 0` and `expectedVersion: 7`
- **THEN** the result has `isError: true`, names versions 7 and 8, and no add is sent to Mopidy

#### Scenario: Stale expected version stops a shuffle
- **GIVEN** the tracklist version is 8
- **WHEN** `tracklist_shuffle` is called with `expectedVersion: 7`
- **THEN** the result has `isError: true` and no shuffle is sent to Mopidy

### Requirement: Mutations report concurrent changes
`tracklist_add`, `tracklist_remove`, `tracklist_clear`, `tracklist_move` and `tracklist_shuffle` SHALL read the tracklist version just before and just after their change. Mopidy adds exactly one per applied change, so when the version after is not the version before plus one, the result SHALL include a `warning` that names both versions, says another client also changed the tracklist, and suggests `tracklist_list`. Otherwise it SHALL have no `warning`.

#### Scenario: Concurrent change during an add is reported
- **GIVEN** the tracklist version is 7 before the add and 9 after it
- **WHEN** `tracklist_add` is called with `uris: ["file:///music/tone-659.wav"]`
- **THEN** the result has no `isError`, has `version: 9`, and has a `warning` that names versions 7 and 9 and suggests `tracklist_list`

#### Scenario: Concurrent change during a move is reported
- **GIVEN** the tracklist holds 5 entries, and the version is 7 before the move and 9 after it
- **WHEN** `tracklist_move` is called with `fromPosition: 3` and `toPosition: 0`
- **THEN** the result has no `isError` and has a `warning` that names versions 7 and 9

#### Scenario: No warning when only this call changed the tracklist
- **GIVEN** the tracklist version is 7 before the remove and 8 after it
- **WHEN** `tracklist_remove` is called with `tlids: [1]` and tlid 1 is removed
- **THEN** the result has `version: 8` and no `warning` key

### Requirement: Set playback options
`tracklist_set_options` SHALL take optional booleans `random`, `repeat`, `single` and `consume`, at least one of which is required. It SHALL read the current options and send a Mopidy setter only for each option whose value differs. It SHALL return all four options as they are after the call and `changed`, the names of the options it changed.

#### Scenario: Set repeat and single to repeat the current track
- **GIVEN** all four options are off
- **WHEN** `tracklist_set_options` is called with `repeat: true` and `single: true`
- **THEN** Mopidy is asked to set repeat and single to true and nothing else, and the result is `{ random: false, repeat: true, single: true, consume: false, changed: ["repeat", "single"] }`

#### Scenario: Setting an option to its current value sends nothing
- **GIVEN** random is already on
- **WHEN** `tracklist_set_options` is called with `random: true`
- **THEN** no setter is sent to Mopidy, and the result has `random: true` and an empty `changed`

#### Scenario: Set options without any option
- **WHEN** `tracklist_set_options` is called with no option
- **THEN** the result has `isError: true` saying at least one of `random`, `repeat`, `single` or `consume` is required, and nothing is sent to Mopidy

#### Scenario: Options description explains each mode
- **WHEN** a client lists tools
- **THEN** the `tracklist_set_options` description says that `consume` removes tracks from the tracklist once played, and that `repeat` with `single` repeats the current track

### Requirement: Tracklist call failures
A tracklist tool whose Mopidy request fails SHALL return the shared error result for that failure: offline, timeout (the change may still have been applied), connection lost, or Mopidy's error detail. The tool SHALL NOT retry a mutating request.

#### Scenario: Remove times out
- **GIVEN** Mopidy does not answer the remove request
- **WHEN** `tracklist_remove` is called and the call timeout elapses
- **THEN** the result has `isError: true`, says the operation may still have been applied, and the remove was sent exactly once

#### Scenario: Add while Mopidy is offline
- **GIVEN** Mopidy is unreachable
- **WHEN** `tracklist_add` is called
- **THEN** the result has `isError: true` with the offline message and nothing is sent to Mopidy
