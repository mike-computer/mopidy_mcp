# server-runtime Specification

## Purpose

Runs mopidy-mcp as an MCP server process: validated configuration, stdio and Streamable HTTP transports, tool exposure (toolsets, read-only mode) and the result conventions every tool follows.

## Requirements

### Requirement: Validated startup configuration
The server SHALL read its configuration from CLI flags and environment variables, SHALL let flags override env vars, and SHALL validate all values before serving. The token is set by env var only, so it never appears in process listings.

#### Scenario: Supported settings
- **WHEN** the server reads its configuration
- **THEN** it accepts:
  - `--mopidy-url` / `MOPIDY_URL`
  - `--transport` / `MOPIDY_MCP_TRANSPORT` (`stdio` or `http`)
  - `--host` / `MOPIDY_MCP_HOST`
  - `--port` / `MOPIDY_MCP_PORT`
  - `MOPIDY_MCP_TOKEN`
  - `--allowed-hosts` / `MOPIDY_MCP_ALLOWED_HOSTS` (comma-separated)
  - `--read-only` / `MOPIDY_MCP_READ_ONLY`
  - `--toolsets` / `MOPIDY_MCP_TOOLSETS` (comma-separated)
  - `--call-timeout-ms` / `MOPIDY_MCP_CALL_TIMEOUT_MS`

#### Scenario: Defaults
- **WHEN** the server starts with no flags and no related env vars
- **THEN** it uses stdio, connects to `ws://localhost:6680/mopidy/ws`, binds HTTP (if selected) to `127.0.0.1:3000`, uses a 15000 ms call timeout, is not read-only and enables every toolset

#### Scenario: Empty env var
- **WHEN** a setting's env var is set to an empty string, e.g. `MOPIDY_MCP_TOOLSETS=`
- **THEN** the setting takes its default value, as if the variable were unset

#### Scenario: Flag overrides env
- **GIVEN** `MOPIDY_MCP_TRANSPORT=stdio` and `MOPIDY_MCP_READ_ONLY=true`
- **WHEN** the server starts with `--transport http --no-read-only`
- **THEN** it serves over Streamable HTTP and is not read-only

#### Scenario: Invalid value
- **WHEN** a value is invalid: a Mopidy URL that is not `ws:`/`wss:`, a port outside 1-65535, an unknown transport, or an unknown toolset name
- **THEN** the process writes a message naming the setting and the accepted values to stderr and exits with a non-zero code without serving

### Requirement: stdout carries only protocol messages in stdio mode
In stdio mode the server SHALL write nothing to stdout except MCP JSON-RPC messages. All logs, including those from libraries, SHALL go to stderr.

#### Scenario: Logging while serving over stdio
- **WHEN** the server logs a Mopidy connection state change while running over stdio
- **THEN** the log line appears on stderr and every line on stdout parses as a JSON-RPC message

### Requirement: Transport-independent tool behaviour
Tool listing and tool call results SHALL be identical over stdio and Streamable HTTP for the same configuration and Mopidy state.

#### Scenario: Same tool list on both transports
- **WHEN** a client lists tools over stdio and another client lists tools over HTTP with the same configuration
- **THEN** both receive the same tool names, schemas and annotations

### Requirement: Streamable HTTP endpoint
With `http` transport the server SHALL serve MCP at path `/mcp` on the configured host and port, handle concurrent clients independently, and answer other paths with HTTP 404.

#### Scenario: Two clients at once
- **WHEN** two MCP clients initialize and call tools concurrently over HTTP
- **THEN** each receives responses only for its own requests

#### Scenario: Unknown path
- **WHEN** a request is made to `/other`
- **THEN** the server responds with HTTP 404

### Requirement: Optional bearer token on HTTP
When `MOPIDY_MCP_TOKEN` is set, every HTTP request to `/mcp` SHALL carry `Authorization: Bearer <token>`. Otherwise the server SHALL respond HTTP 401 without processing the request. When no token is set, HTTP access is open and the server SHALL log a warning to stderr at startup.

#### Scenario: Missing or wrong token
- **GIVEN** a token is configured
- **WHEN** a request has no `Authorization` header or a different token
- **THEN** the server responds HTTP 401 and no tool runs

#### Scenario: Correct token
- **GIVEN** a token is configured
- **WHEN** a request carries the correct bearer token
- **THEN** the request is processed normally

#### Scenario: No token configured
- **WHEN** the HTTP server starts without a token
- **THEN** requests without `Authorization` are processed and a warning about open access is written to stderr

#### Scenario: stdio ignores the token
- **WHEN** the server runs over stdio with a token set
- **THEN** no authentication is applied

### Requirement: Host and Origin validation on HTTP
The HTTP transport SHALL reject requests with HTTP 403 when:
- the server is bound to a loopback address and the `Host` header does not name a loopback host, or
- an allowed-hosts list is configured and the `Host` header is neither on it nor a loopback host, or
- an `Origin` header is present and its host is neither on the allowed-hosts list nor a loopback host.

#### Scenario: Loopback is always allowed
- **GIVEN** the server is bound to `0.0.0.0` with allowed hosts `music.lan`
- **WHEN** a request arrives with `Host: localhost:3000`
- **THEN** the request is processed

#### Scenario: DNS-rebinding attempt on loopback
- **GIVEN** the server is bound to `127.0.0.1`
- **WHEN** a request arrives with `Host: evil.example`
- **THEN** the server responds HTTP 403

#### Scenario: LAN access with allowed hosts
- **GIVEN** the server is bound to `0.0.0.0` with allowed hosts `192.168.1.10`
- **WHEN** a request arrives with `Host: 192.168.1.10:3000`
- **THEN** the request is processed

#### Scenario: Allowed hosts are normalized
- **WHEN** allowed hosts are given as `Music.LAN, music.lan:3000, fe80::1`
- **THEN** they match `Host` headers case-insensitively and regardless of port, as `music.lan` and `[fe80::1]`, and an entry that is not a host name (e.g. `http://music.lan`) is rejected at startup as an invalid value

#### Scenario: Non-loopback bind without allowed hosts
- **WHEN** the server is bound to a non-loopback address and no allowed hosts are configured
- **THEN** `Host` is not validated, and the server logs a warning to stderr at startup recommending `--allowed-hosts`

#### Scenario: Browser origin not allowed
- **WHEN** a request carries `Origin: https://evil.example`
- **THEN** the server responds HTTP 403

### Requirement: Toolsets
Tools SHALL be grouped into toolsets: `playback`, `tracklist`, `library`, `mixer`, `playlists` and `server`. When `--toolsets` is given, only tools of the listed toolsets SHALL be exposed, plus the `server` toolset, which is always exposed. Toolsets with no tools yet are valid names.

#### Scenario: Restricting toolsets
- **WHEN** the server starts with `--toolsets mixer`
- **THEN** `tools/list` contains only `mixer` and `server` tools

#### Scenario: Server toolset always present
- **WHEN** the server starts with any toolsets value
- **THEN** `server_get_status` is listed

### Requirement: Read-only mode fails closed
In read-only mode the server SHALL expose only tools whose annotations declare `readOnlyHint: true`. A tool without that annotation SHALL be hidden. Hidden tools SHALL be absent from `tools/list`, and calls to them SHALL fail as unknown tools.

#### Scenario: Mutating tool hidden
- **GIVEN** read-only mode
- **WHEN** a client lists tools
- **THEN** no tool lacking `readOnlyHint: true` is listed

#### Scenario: Calling a hidden tool
- **GIVEN** read-only mode
- **WHEN** a client calls a tool that is hidden
- **THEN** the call fails as an unknown tool and nothing is sent to Mopidy

### Requirement: Tool definition conventions
Every exposed tool SHALL:
- be named `<controller>_<verb>` in snake_case
- have a description and an input schema in which every field has a description
- declare `readOnlyHint`, `destructiveHint` and `idempotentHint`
- declare an output schema and return structured content matching it on success

#### Scenario: Tool list invariants
- **WHEN** a client lists tools under any configuration
- **THEN** every tool satisfies the naming, description, annotation and output-schema conventions

### Requirement: Expected failures are tool results
These failures SHALL be returned as tool results with `isError: true` and a message that states the cause and a next step the caller can take, never as JSON-RPC protocol errors:
- Mopidy offline
- call timed out
- unknown URI
- operation not supported by the backend
- request that conflicts with the current Mopidy state (a precondition failure)
- error reported by Mopidy

#### Scenario: Failure while Mopidy is offline
- **GIVEN** Mopidy is unreachable
- **WHEN** a client calls a tool that needs Mopidy
- **THEN** the result has `isError: true` and its text names the Mopidy URL and suggests checking that Mopidy is running

### Requirement: Unexpected errors do not crash the server
An unexpected exception inside a tool handler SHALL produce an `isError: true` result with a generic message. Details, including the stack, SHALL be logged to stderr, and the server SHALL keep serving.

#### Scenario: Handler throws
- **WHEN** a tool handler throws an unexpected error
- **THEN** the caller receives an `isError: true` result, the stack appears only on stderr, and a following call succeeds

### Requirement: Graceful shutdown
On SIGINT or SIGTERM, or when stdin closes in stdio mode, the server SHALL stop accepting requests, close the transport and the Mopidy connection, and exit with code 0 within 5 seconds.

#### Scenario: SIGTERM while idle
- **WHEN** the process receives SIGTERM
- **THEN** it closes the Mopidy connection and exits with code 0

#### Scenario: stdin closed
- **WHEN** the stdio client closes stdin
- **THEN** the process exits with code 0 and does not keep reconnecting to Mopidy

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
When a tool fails because Mopidy found nothing for one or more URIs, the message SHALL quote the URIs (at most five, then how many more). If a URI's scheme has no enabled backend, it SHALL list the enabled URI schemes as reported by Mopidy. In both cases it SHALL end with where to copy the URI from: `library_search` or `library_browse` results by default, or the tool that lists the kind of item the caller asked for, such as `playlists_list` for playlists.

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

#### Scenario: Unknown URI message with a specific source
- **WHEN** a tool fails for the playlist URI `m3u:Gone.m3u8`, `m3u` is an enabled scheme, and the tool names `playlists_list` as the source
- **THEN** the message names the URI, suggests copying it from `playlists_list`, and does not mention `library_search`

#### Scenario: Unknown URI message with a specific source and a disabled scheme
- **GIVEN** the enabled URI schemes are `file` and `m3u`
- **WHEN** a tool fails for the playlist URI `spotify:playlist:abc` and names `playlists_list` as the source
- **THEN** the message names the URI and the schemes `file` and `m3u`, suggests copying the URI from `playlists_list`, and does not mention `library_search`

### Requirement: Unsupported operation errors name a next step
When Mopidy cannot perform an operation because no enabled backend in scope supports it, the tool SHALL fail with `isError: true` and a message that names the operation, the reason, and a different tool or input the caller can try.

#### Scenario: Unsupported operation message names a next step
- **WHEN** a tool fails because no backend in scope supports search
- **THEN** the message names the search operation, says the backends in scope do not support it, and names `library_browse` as an alternative

### Requirement: Precondition errors name the operation, the reason and a next step
When a tool cannot perform a request because of the current Mopidy state, and the caller can change that state or its request (for example an empty tracklist or a stale tracklist version), the tool SHALL fail with `isError: true` and the message `Cannot <operation>: <reason>. <next step>`, where the next step names a tool or input the caller can use.

#### Scenario: Precondition failure message names the operation, the reason and a next step
- **GIVEN** the tracklist is empty
- **WHEN** `tracklist_shuffle` is called
- **THEN** the result has `isError: true` and its text is exactly `Cannot shuffle the tracklist: the tracklist is empty. Add tracks with tracklist_add first.`

### Requirement: Precondition item lists are truncated
When a precondition message lists items, it SHALL show at most five, rendering a tracklist ID as `tlid <n>` and a URI in quotes, followed by how many more there are.

#### Scenario: Long item lists in precondition messages are truncated
- **GIVEN** none of the tlids 101 to 108 is in the tracklist
- **WHEN** `tracklist_remove` is called with `tlids: [101, 102, 103, 104, 105, 106, 107, 108]`
- **THEN** the result has `isError: true`, its text contains `tlid 101, tlid 102, tlid 103, tlid 104, tlid 105 and 3 more`, and it does not contain `tlid 106`
