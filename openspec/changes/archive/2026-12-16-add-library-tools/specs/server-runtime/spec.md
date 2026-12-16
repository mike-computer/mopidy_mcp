# Spec Delta

## ADDED Requirements

### Requirement: Compact track rendering
Every tool that returns a Mopidy track SHALL render it as an object with `uri` and, only when Mopidy has a value, `name`, `artists` (list of artist names), `album` (album name), `durationMs`, `date` and `trackNo`. Other track fields SHALL be omitted. Output keys SHALL be camelCase.

#### Scenario: Track rendered compactly
- **GIVEN** a Mopidy track with uri `youtube:video:gAjR4_CbPpQ`, name `Daft Punk - Harder, Better, Faster, Stronger (Official Video)`, one artist named `Daft Punk (Channel)` with a URI, album `YouTube Playlist` with a null URI, length 223000, a comment and a null bitrate
- **WHEN** a tool returns it
- **THEN** it is rendered as exactly `{ uri: "youtube:video:gAjR4_CbPpQ", name: "Daft Punk - Harder, Better, Faster, Stronger (Official Video)", artists: ["Daft Punk (Channel)"], album: "YouTube Playlist", durationMs: 223000 }`

#### Scenario: Missing track fields are omitted
- **GIVEN** a Mopidy track with uri `file:///music/tone-440.wav`, name `tone-440.wav`, no artists, a null album, length 30185, and null date and track number
- **WHEN** a tool returns it
- **THEN** it is rendered as exactly `{ uri: "file:///music/tone-440.wav", name: "tone-440.wav", durationMs: 30185 }`

#### Scenario: Artists without names are dropped
- **GIVEN** a Mopidy track whose only artist has a null name
- **WHEN** a tool returns it
- **THEN** the rendered track has no `artists` key

### Requirement: Time values in milliseconds
Every time value in tool input and output SHALL be a whole number of milliseconds in a field whose name ends in `Ms` (for example `durationMs`, and `positionMs` for playback positions and seek input). A track's `durationMs` SHALL be Mopidy's track length unchanged, and SHALL be omitted when that length is null, missing, zero or negative.

#### Scenario: Duration omitted when unknown or not positive
- **WHEN** tracks with a length of null, 0 and -1 are rendered
- **THEN** none of them has a `durationMs` key

### Requirement: Compact reference, album, artist and image rendering
Tools SHALL render a Mopidy `Ref` as `{ uri, name, type }`, an `Album` as `{ uri, name, artists, date, trackCount }`, an `Artist` as `{ uri, name }` and an `Image` as `{ uri, width, height }`, omitting every key except a reference's or image's `uri` when Mopidy has no value for it. `artists` is a list of names.

#### Scenario: Reference rendered compactly
- **GIVEN** a Mopidy `Ref` with uri `file:///music`, name `Files` and type `directory`
- **WHEN** a tool returns it
- **THEN** it is rendered as exactly `{ uri: "file:///music", name: "Files", type: "directory" }`

#### Scenario: Album rendered compactly
- **GIVEN** a Mopidy album with uri `youtube:playlist:PL9u`, name `Daft Punk Chill/Relaxing Mix`, one artist named `Spoiled Pasta`, 14 tracks and null date
- **WHEN** a tool returns it
- **THEN** it is rendered as exactly `{ uri: "youtube:playlist:PL9u", name: "Daft Punk Chill/Relaxing Mix", artists: ["Spoiled Pasta"], trackCount: 14 }`

#### Scenario: Artist and image rendered compactly
- **GIVEN** a Mopidy artist with uri `yt:channel:UC_k` and name `Daft Punk (Channel)`, and an image with uri `https://i.ytimg.com/vi/gAjR4_CbPpQ/hq720.jpg`, null width and null height
- **WHEN** a tool returns them
- **THEN** they are rendered as exactly `{ uri: "yt:channel:UC_k", name: "Daft Punk (Channel)" }` and `{ uri: "https://i.ytimg.com/vi/gAjR4_CbPpQ/hq720.jpg" }`

### Requirement: Tracklist track rendering
Tools that return tracklist entries SHALL render a Mopidy `TlTrack` as its compact track with an added `tlid` key holding the tracklist ID.

#### Scenario: Tracklist track rendered compactly
- **GIVEN** a Mopidy `TlTrack` with tlid 1 wrapping the track `file:///music/tone-440.wav` named `tone-440.wav` of 30185 ms
- **WHEN** a tool returns it
- **THEN** it is rendered as exactly `{ tlid: 1, uri: "file:///music/tone-440.wav", name: "tone-440.wav", durationMs: 30185 }`

### Requirement: Paginated list results
A tool that returns a list that can grow without bound SHALL accept `limit` (an integer from 1 to the tool's maximum, with a tool-specific default) and `offset` (an integer from 0, default 0), and SHALL return the page with the full list's `total` and `nextOffset`, the offset of the next page or null when there is none. An output field named `total` SHALL always be a number.

#### Scenario: Default page size applies
- **GIVEN** a tool with default limit 50 and a list of 120 items
- **WHEN** the tool is called without `limit` or `offset`
- **THEN** it returns items 1 to 50, `total: 120` and `nextOffset: 50`

#### Scenario: Offset past the end
- **GIVEN** a list of 3 items
- **WHEN** a tool is called with `offset: 10`
- **THEN** it returns no items, `total: 3` and `nextOffset: null`, without `isError`

#### Scenario: Limit above the maximum is rejected
- **WHEN** a tool with maximum limit 200 is called with `limit: 201`
- **THEN** the result has `isError: true` naming `limit`, and nothing is sent to Mopidy

### Requirement: URI inputs require a scheme
Every tool input that takes a Mopidy URI SHALL accept only a string of at most 2048 characters that starts with a URI scheme followed by `:` (for example `file:`, `youtube:video:<id>`). Any other value SHALL fail input validation with `isError: true` before anything is sent to Mopidy.

#### Scenario: Malformed URI is rejected before Mopidy is called
- **WHEN** `library_browse` is called with `uri: "notauri"`
- **THEN** the result has `isError: true`, says a URI with a scheme such as `file:` is expected, and nothing is sent to Mopidy

### Requirement: Unknown URI errors name the enabled schemes
When a tool fails because Mopidy found nothing for one or more URIs, the message SHALL quote the URIs (at most five, then how many more). If a URI's scheme has no enabled backend, it SHALL list the enabled URI schemes as reported by Mopidy; otherwise it SHALL suggest copying the URI from `library_search` or `library_browse` results.

#### Scenario: Unknown URI message lists enabled schemes
- **GIVEN** the enabled URI schemes are `file`, `youtube` and `yt`
- **WHEN** a tool fails for `spotify:track:abc`
- **THEN** the message names `spotify:track:abc` and the schemes `file`, `youtube` and `yt`

#### Scenario: Unknown URI message for an enabled scheme
- **WHEN** a tool fails for `file:///music/missing.wav` and `file` is an enabled scheme
- **THEN** the message names the URI and suggests copying URIs from `library_search` or `library_browse`

#### Scenario: Long URI lists are truncated in messages
- **WHEN** a tool fails for 8 unknown URIs
- **THEN** the message quotes the first 5 and says that 3 more were not found

### Requirement: Unsupported operation errors name a next step
When Mopidy cannot perform an operation because no enabled backend in scope supports it, the tool SHALL fail with `isError: true` and a message that names the operation, the reason, and a different tool or input the caller can try.

#### Scenario: Unsupported operation message names a next step
- **WHEN** a tool fails because no backend in scope supports search
- **THEN** the message names the search operation, says the backends in scope do not support it, and names `library_browse` as an alternative
