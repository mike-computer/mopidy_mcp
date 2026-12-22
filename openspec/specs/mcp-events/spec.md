# mcp-events Specification

## Purpose

Lets MCP clients on protocol revision 2026-07-28 subscribe to Mopidy playback events through the MCP Events extension (`io.modelcontextprotocol/events`), by poll or push, so that an agent can react when a track starts or playback stops without polling tools.

## Requirements

### Requirement: Events extension advertised to 2026-07-28 clients
On stdio and Streamable HTTP connections that negotiate protocol revision 2026-07-28, the server SHALL advertise `io.modelcontextprotocol/events` in its capabilities under `extensions`, with an empty settings object. It SHALL do so whenever at least one event type is enabled.

#### Scenario: Events capability advertised over stdio
- **GIVEN** the default configuration
- **WHEN** a stdio client on protocol revision 2026-07-28 connects
- **THEN** the server capabilities contain `extensions["io.modelcontextprotocol/events"]` equal to `{}`

#### Scenario: Events capability advertised over HTTP
- **GIVEN** the default configuration with the HTTP transport
- **WHEN** a Streamable HTTP client on protocol revision 2026-07-28 connects
- **THEN** the server capabilities contain `extensions["io.modelcontextprotocol/events"]` equal to `{}`

### Requirement: No events for 2025-era clients
A connection opened with `initialize` (protocol revisions before 2026-07-28) SHALL NOT see the Events extension in its capabilities on either transport. Every `events/*` request on such a connection SHALL fail with -32601. Tools and resources SHALL be unaffected.

#### Scenario: Legacy stdio client is not offered events
- **WHEN** a stdio client connects with `initialize`
- **THEN** its server capabilities have no `io.modelcontextprotocol/events` entry, `events/list` fails with code -32601, and `tools/list` succeeds

#### Scenario: Legacy HTTP client is not offered events
- **WHEN** a Streamable HTTP client connects with `initialize`
- **THEN** its server capabilities have no `io.modelcontextprotocol/events` entry and `events/poll` for `playback.track_started` fails with code -32601

### Requirement: Event types are listed
`events/list` SHALL return, in one page without `nextCursor`, the event types `playback.track_started` and `playback.state_changed`. Each SHALL have a description, `delivery: ["poll", "push"]`, an `inputSchema` and a `payloadSchema`. The list SHALL be the same over stdio and Streamable HTTP for the same configuration.

#### Scenario: Event types listed with default configuration
- **WHEN** a 2026-07-28 client calls `events/list` with the default configuration
- **THEN** the result lists exactly `playback.track_started` and `playback.state_changed`, each with a non-empty description, `delivery: ["poll", "push"]`, an object `inputSchema` and an object `payloadSchema`, and has no `nextCursor`

#### Scenario: Same event types on both transports
- **WHEN** a 2026-07-28 client calls `events/list` over stdio and another calls it over HTTP with the same configuration
- **THEN** both receive the same event types with the same descriptions, delivery modes and schemas

### Requirement: Event types follow the playback toolset
Both event types SHALL belong to the `playback` toolset and SHALL be offered only when it is enabled. When no event type is enabled, the server SHALL NOT advertise the extension, and `events/*` requests SHALL fail with -32601. Subscribing never changes Mopidy, so event types SHALL stay available in read-only mode.

#### Scenario: No events capability without the playback toolset
- **WHEN** the server starts with `--toolsets mixer` and a 2026-07-28 client connects
- **THEN** its server capabilities have no `io.modelcontextprotocol/events` entry and `events/list` fails with code -32601

#### Scenario: Events available in read-only mode
- **GIVEN** read-only mode
- **WHEN** a 2026-07-28 client calls `events/list`
- **THEN** both event types are listed

### Requirement: Track started event
The server SHALL deliver a `playback.track_started` occurrence for every Mopidy `track_playback_started` event, including the one Mopidy reports when next or previous moves to another track while playback is paused. Its `data` SHALL be `{ track }`, where `track` is the started tracklist entry in the compact form `playback_get_status` uses for its `track`. `playback.track_started` SHALL take no arguments: any argument key SHALL fail with -32602.

#### Scenario: Track start delivered with a compact track
- **GIVEN** a client subscribed to `playback.track_started`
- **WHEN** Mopidy emits `track_playback_started` with a `tl_track` of tlid 2049 whose track has URI `file:///music/tone-440.wav`, name `tone-440.wav`, length 30185, no artists, a null album and the `model` keys Mopidy puts in event payloads
- **THEN** the client receives one occurrence with name `playback.track_started`, a non-empty `eventId`, an ISO 8601 `timestamp`, and `data` exactly `{ track: { tlid: 2049, uri: "file:///music/tone-440.wav", name: "tone-440.wav", durationMs: 30185 } }`

#### Scenario: Track start with artists and album
- **GIVEN** a client subscribed to `playback.track_started`
- **WHEN** Mopidy emits `track_playback_started` for tlid 7 whose track has URI `file:///music/song.mp3`, name `Song`, the artists `Artist A` and one artist without a name, and the album `Album B`
- **THEN** the occurrence's `data` is exactly `{ track: { tlid: 7, uri: "file:///music/song.mp3", name: "Song", artists: ["Artist A"], album: "Album B" } }`

#### Scenario: Every track start is a separate event
- **GIVEN** a client subscribed to `playback.track_started`
- **WHEN** Mopidy emits `track_playback_started` for tlid 2049 twice
- **THEN** the client receives two occurrences with different `eventId` values, in the order Mopidy emitted them

### Requirement: Playback state changed event
The server SHALL deliver a `playback.state_changed` occurrence with `data` `{ oldState, newState }` for every Mopidy `playback_state_changed` event whose old and new states differ. The optional argument `newState` (`playing`, `paused` or `stopped`) SHALL restrict delivery to changes to that state. Any other value or argument key SHALL fail with -32602.

#### Scenario: State change delivered
- **GIVEN** a client subscribed to `playback.state_changed` without arguments
- **WHEN** Mopidy emits `playback_state_changed` with `old_state: "playing"` and `new_state: "paused"`
- **THEN** the client receives one occurrence with name `playback.state_changed` and `data` exactly `{ oldState: "playing", newState: "paused" }`

#### Scenario: Track change without a state change is not delivered
- **GIVEN** a client subscribed to `playback.state_changed` without arguments
- **WHEN** Mopidy emits `playback_state_changed` with `old_state: "playing"` and `new_state: "playing"`
- **THEN** the client receives no occurrence

#### Scenario: State changes filtered by new state
- **GIVEN** a client subscribed to `playback.state_changed` with arguments `{ newState: "stopped" }`
- **WHEN** Mopidy emits `playback_state_changed` from `playing` to `paused`, then from `paused` to `stopped`
- **THEN** the client receives exactly one occurrence, with `data` `{ oldState: "paused", newState: "stopped" }`

#### Scenario: Invalid subscription arguments are rejected
- **WHEN** a client polls `playback.state_changed` with arguments `{ newState: "loud" }`
- **THEN** the request fails with code -32602 and nothing is sent to Mopidy

### Requirement: Events are delivered as Mopidy reports them
The server SHALL NOT suppress, reorder or debounce Mopidy events, including transient states. When next or previous moves to another track while paused, Mopidy reports a `track_playback_started` for the new track and a `playing` state between two `paused` ones; the server SHALL deliver the `playback.track_started` occurrence and both state changes, `paused` to `playing` immediately followed by `playing` to `paused`.

#### Scenario: Track change while paused is delivered as Mopidy reports it
- **GIVEN** a client subscribed to `playback.track_started` without arguments, to `playback.state_changed` without arguments, and to `playback.state_changed` with arguments `{ newState: "playing" }`
- **WHEN** Mopidy emits, as it does for next while paused, `track_playback_ended` for tlid 2051 at `time_position` 403, `playback_state_changed` from `paused` to `playing`, `track_playback_started` for tlid 2052, `playback_state_changed` from `playing` to `paused`, and `track_playback_paused` for tlid 2052 at `time_position` 0
- **THEN** the `playback.track_started` subscription receives exactly one occurrence, for tlid 2052; the `playback.state_changed` subscription without arguments receives `{ oldState: "paused", newState: "playing" }` and then `{ oldState: "playing", newState: "paused" }`; and the `{ newState: "playing" }` subscription receives exactly one occurrence, the transient `{ oldState: "paused", newState: "playing" }`

### Requirement: Only offered events are delivered
Mopidy events that no enabled event type derives from SHALL produce no occurrence and no error. Delivering events SHALL NOT send any request to Mopidy.

#### Scenario: Mopidy events without an event type are not delivered
- **GIVEN** a client subscribed to `playback.track_started` and to `playback.state_changed`
- **WHEN** Mopidy emits `track_playback_paused`, `track_playback_resumed`, `track_playback_ended`, `seeked`, `volume_changed`, `tracklist_changed` and an event named `audio_format_changed`
- **THEN** the client receives no occurrence and nothing is written to stderr

#### Scenario: Event delivery sends no Mopidy requests
- **GIVEN** a client subscribed to `playback.track_started` and to `playback.state_changed`
- **WHEN** Mopidy emits one event of each of the 14 core event names and the client has received every occurrence
- **THEN** no request has been sent to Mopidy

### Requirement: Malformed Mopidy events are dropped
A Mopidy event whose payload lacks what an event type needs SHALL produce no occurrence for that type. The server SHALL log the event name to stderr and keep delivering later events.

#### Scenario: Malformed track start is dropped
- **GIVEN** a client subscribed to `playback.track_started`
- **WHEN** Mopidy emits `track_playback_started` without a `tl_track`, then a well-formed `track_playback_started` for tlid 5
- **THEN** the client receives exactly one occurrence, for tlid 5, and stderr names `track_playback_started`

### Requirement: Poll delivery
`events/poll` SHALL accept the event name, arguments, a cursor and an optional `maxEvents`. A poll with a null or absent cursor SHALL start from now. A poll with a cursor SHALL return the events after it, oldest first, at most `maxEvents` of them, with `hasMore`. Every result SHALL carry a non-null cursor, `truncated` and `nextPollMs: 5000`.

#### Scenario: First poll starts from now
- **GIVEN** Mopidy emitted `track_playback_started` earlier
- **WHEN** a client polls `playback.track_started` with `cursor: null`
- **THEN** the result has `events: []`, a non-null string `cursor`, `truncated: false`, `hasMore: false` and `nextPollMs: 5000`

#### Scenario: Poll returns the events since its cursor in order
- **GIVEN** a client polled `playback.track_started` and holds the returned cursor
- **WHEN** Mopidy emits `track_playback_started` for tlid 1 and then for tlid 2, and the client polls with that cursor
- **THEN** the result's events are the track starts for tlid 1 and tlid 2 in that order, `hasMore` is false, and its cursor differs from the one sent

#### Scenario: Poll returns at most maxEvents events
- **GIVEN** a client holds a poll cursor for `playback.track_started` and Mopidy then emitted three track starts
- **WHEN** the client polls with that cursor and `maxEvents: 2`, then polls again with the returned cursor
- **THEN** the first result has the first two track starts and `hasMore: true`, and the second has the third and `hasMore: false`

### Requirement: Push delivery
`events/stream` SHALL first send `notifications/events/active` with a cursor, `truncated` and the granted `heartbeatMs`, then one `notifications/events/event` per occurrence. Every notification SHALL carry the request's JSON-RPC ID in `_meta["io.modelcontextprotocol/subscriptionId"]`. The server SHALL stop delivering when the stream is cancelled or closed.

#### Scenario: Push stream is confirmed before events
- **GIVEN** a stdio client on 2026-07-28 opened `events/stream` for `playback.track_started` with `cursor: null`
- **WHEN** Mopidy emits `track_playback_started` for tlid 3
- **THEN** the client first receives `notifications/events/active` with a non-null cursor, `truncated: false` and `heartbeatMs: 30000`, then one `notifications/events/event` for tlid 3 with a cursor, and both carry the same `_meta["io.modelcontextprotocol/subscriptionId"]`

#### Scenario: Cancelled push stream receives no further events
- **GIVEN** a stdio client holds a push stream for `playback.track_started` and cancels it
- **WHEN** Mopidy emits `track_playback_started`
- **THEN** the client receives no further notification for that stream

#### Scenario: Several push subscribers each receive the event
- **GIVEN** two clients on separate connections each hold a push stream for `playback.track_started`
- **WHEN** Mopidy emits `track_playback_started` for tlid 4
- **THEN** each client receives exactly one occurrence for tlid 4

#### Scenario: HTTP push subscriber receives a track start
- **GIVEN** a Streamable HTTP client on 2026-07-28 subscribed to `playback.track_started` by push
- **WHEN** Mopidy emits `track_playback_started` for tlid 8
- **THEN** the client receives one occurrence for tlid 8

### Requirement: Push heartbeats
A push stream SHALL receive `notifications/events/heartbeat` at the granted interval whenever it has no other message to send. The interval SHALL be 30 s by default, when the client suggests none; a client-suggested `heartbeatMs` SHALL be clamped to between 5 s and 30 s. The granted interval SHALL be the `heartbeatMs` of `notifications/events/active`.

#### Scenario: Quiet push stream sends heartbeats
- **GIVEN** a client holds a push stream for `playback.state_changed` with no suggested heartbeat interval
- **WHEN** 30 seconds pass without a Mopidy event
- **THEN** the client receives `notifications/events/heartbeat` with a cursor and the stream's subscription ID

#### Scenario: Suggested heartbeat interval is clamped to 5 to 30 seconds
- **WHEN** a client opens one push stream for `playback.state_changed` with `heartbeatMs: 100` and another with `heartbeatMs: 120000`
- **THEN** the first stream's `notifications/events/active` has `heartbeatMs: 5000` and the second's has `heartbeatMs: 30000`

### Requirement: Resuming from a cursor
A poll or push request with a cursor from this server process SHALL resume after it, while the in-memory buffer still holds the following events. The buffer SHALL hold at most 1000 events and at most 10 minutes of events per event type. A cursor of this process whose following events were evicted SHALL be answered with `truncated: true` and, in the same result, the events from the oldest held one.

#### Scenario: Push stream resumed from a cursor replays missed events
- **GIVEN** a client received a track start on a push stream, kept that occurrence's cursor and closed the stream
- **WHEN** Mopidy emits `track_playback_started` for tlid 6 and the client opens a new push stream with that cursor
- **THEN** the new stream's `notifications/events/active` has `truncated: false`, and the client then receives the occurrence for tlid 6

#### Scenario: Cursor older than the buffer reports a gap
- **GIVEN** a client holds a poll cursor for `playback.track_started`
- **WHEN** Mopidy emits 1001 track starts and the client polls with that cursor and `maxEvents: 10`
- **THEN** the result has `truncated: true`, 10 events beginning with the second of the 1001 track starts, and `hasMore: true`

### Requirement: Cursor from another server process
A poll with a cursor that this server process did not issue, such as one from a previous process, SHALL be answered with `events: []`, a cursor at the oldest held event, `truncated: true`, and `hasMore: true` when events are held (`false` when none are). The held events SHALL arrive on the next poll with that cursor.

#### Scenario: Cursor from a previous server process reports a gap
- **GIVEN** a client holds a poll cursor for `playback.track_started` from a server process that has since been replaced
- **WHEN** the client polls the new process with that cursor and nothing has been emitted since it started
- **THEN** the result has `truncated: true`, `events: []`, `hasMore: false` and a new non-null cursor

#### Scenario: Cursor from a previous server process delivers held events on the next poll
- **GIVEN** a client holds a poll cursor for `playback.track_started` from a server process that has since been replaced, and the new process has emitted track starts for tlid 1 and tlid 2
- **WHEN** the client polls the new process with that cursor, then polls again with the returned cursor
- **THEN** the first result has `truncated: true`, `events: []` and `hasMore: true`, and the second has `truncated: false` and the track starts for tlid 1 and tlid 2 in that order

### Requirement: Subscription errors
A request naming an event type that is not offered SHALL fail with `NotFound` (-32023). Webhook delivery is not offered: `events/subscribe` SHALL fail with `Unsupported` (-32026) and `data.feature` `deliveryMode`. Neither SHALL send anything to Mopidy.

#### Scenario: Unknown event name
- **WHEN** a client polls an event named `playback.volume_changed`
- **THEN** the request fails with code -32023 and nothing is sent to Mopidy

#### Scenario: Webhook delivery is not offered
- **WHEN** a client calls `events/subscribe` for `playback.track_started` with an `https` webhook URL and a valid `whsec_` secret
- **THEN** the request fails with code -32026, its `data.feature` is `deliveryMode`, and nothing is sent to Mopidy

### Requirement: Subscriptions do not depend on the Mopidy connection
Listing, polling and opening a push stream SHALL succeed while Mopidy is unreachable, because none of them sends a request to Mopidy. When the connection to Mopidy drops and comes back, open subscriptions SHALL continue, and later events SHALL be delivered on them. Events Mopidy sent while disconnected are lost and SHALL NOT be reported as a gap.

#### Scenario: Subscribing while Mopidy is offline succeeds
- **GIVEN** Mopidy is unreachable
- **WHEN** a client calls `events/list` and polls `playback.track_started` with `cursor: null`
- **THEN** both succeed without waiting for the Mopidy connection

#### Scenario: Subscriptions survive a Mopidy reconnect
- **GIVEN** a client holds a push stream for `playback.track_started` and the connection to Mopidy is lost and comes back
- **WHEN** Mopidy emits `track_playback_started` for tlid 9
- **THEN** the client receives the occurrence for tlid 9 on the same stream, and received no `notifications/events/terminated`, `notifications/events/error` or second `notifications/events/active` because of the reconnect

### Requirement: No events after shutdown
When the server shuts down, it SHALL stop turning Mopidy events into occurrences before it closes its transports, so that no occurrence is buffered or sent afterwards.

#### Scenario: No events after shutdown
- **GIVEN** a client holds a push stream for `playback.track_started` and has received the occurrence for a track start emitted before shutdown
- **WHEN** the server stops turning Mopidy events into occurrences, Mopidy then emits `track_playback_started` while the transport is still open, and only then the transport closes
- **THEN** the client receives no `notifications/events/event` for the track start emitted after the server stopped
