# state-resources Specification

## Purpose

Exposes Mopidy's current playback, tracklist, mixer and stored-playlist state as read-only MCP resources. Clients that subscribe get `notifications/resources/updated` when Mopidy reports a change, on every transport and protocol era that can carry the notifications.

## Requirements

### Requirement: State resources are listed
The server SHALL list the resources `mopidy://playback`, `mopidy://tracklist`, `mopidy://mixer` and `mopidy://playlists`, each with a name, a title, a description and the MIME type `application/json`. `resources/list` SHALL return the same entries over stdio and Streamable HTTP for the same configuration. The server SHALL offer no resource templates.

#### Scenario: Resources listed with default configuration
- **WHEN** a client lists resources with the default configuration
- **THEN** the result contains exactly `mopidy://playback`, `mopidy://tracklist`, `mopidy://mixer` and `mopidy://playlists`, each with a description and `mimeType: "application/json"`

#### Scenario: Same resource list on both transports
- **WHEN** a client lists resources over stdio and another client lists resources over HTTP with the same configuration
- **THEN** both receive the same resource URIs, names, titles, descriptions and MIME types

### Requirement: Resources follow the toolsets
Each resource SHALL belong to a toolset: `mopidy://playback` to `playback`, `mopidy://tracklist` to `tracklist`, `mopidy://mixer` to `mixer` and `mopidy://playlists` to `playlists`. A resource SHALL be listed and readable only when its toolset is enabled. When no resource is enabled, the server SHALL NOT declare the `resources` capability.

#### Scenario: Restricting toolsets restricts resources
- **WHEN** the server starts with `--toolsets mixer`
- **THEN** `resources/list` contains only `mopidy://mixer`, and reading `mopidy://playback` fails as an unknown resource

#### Scenario: No resources capability without a resource toolset
- **WHEN** the server starts with `--toolsets library`
- **THEN** the capabilities in the initialize result have no `resources` entry

### Requirement: Resources are available in read-only mode
Every resource SHALL be listed and readable in read-only mode, because reading a resource never changes Mopidy state.

#### Scenario: Resources available in read-only mode
- **GIVEN** read-only mode
- **WHEN** a client lists resources
- **THEN** all four resources are listed

### Requirement: Playback resource content
Reading `mopidy://playback` SHALL return one text content with URI `mopidy://playback`, MIME type `application/json` and, as JSON text, the same object `playback_get_status` returns for the same Mopidy state. Its `positionMs` is the position when the resource was read.

#### Scenario: Playback resource matches playback_get_status
- **GIVEN** Mopidy is playing tlid 2, `file:///music/tone-440.wav` named `tone-440.wav` of 30185 ms, at position 1356 ms, with no stream title
- **WHEN** a client reads `mopidy://playback`
- **THEN** the content has `mimeType: "application/json"` and its text parses to exactly `{ state: "playing", track: { tlid: 2, uri: "file:///music/tone-440.wav", name: "tone-440.wav", durationMs: 30185 }, positionMs: 1356 }`

### Requirement: Tracklist resource content
Reading `mopidy://tracklist` SHALL return as JSON text the same object `tracklist_list` returns when called without input, that is the first page of at most 50 entries with `total`, `nextOffset`, `version`, `current`, `nextTlid` and `options`.

#### Scenario: Tracklist resource is the first page of tracklist_list
- **GIVEN** the tracklist has 120 entries
- **WHEN** a client reads `mopidy://tracklist`
- **THEN** its text parses to the object `tracklist_list` returns without input: entries at positions 0 to 49, `total: 120` and `nextOffset: 50`

#### Scenario: Empty tracklist resource
- **GIVEN** the tracklist is empty and nothing is current
- **WHEN** a client reads `mopidy://tracklist`
- **THEN** its text parses to an object with `items: []`, `total: 0`, `nextOffset: null`, `current: null` and `nextTlid: null`, and the read does not fail

### Requirement: Mixer resource content
Reading `mopidy://mixer` SHALL return as JSON text the same object `mixer_get_state` returns, with `null` for a value Mopidy reports as unknown.

#### Scenario: Mixer resource matches mixer_get_state
- **GIVEN** Mopidy reports volume 37 and mute false
- **WHEN** a client reads `mopidy://mixer`
- **THEN** its text parses to exactly `{ volume: 37, mute: false }`

#### Scenario: Mixer resource with unknown state
- **GIVEN** Mopidy reports null for both volume and mute
- **WHEN** a client reads `mopidy://mixer`
- **THEN** its text parses to exactly `{ volume: null, mute: null }` and the read does not fail

### Requirement: Playlists resource content
Reading `mopidy://playlists` SHALL return as JSON text the same object `playlists_list` returns when called without input, that is the first page of at most 50 stored playlists with `total`, `nextOffset` and `uriSchemes`.

#### Scenario: Playlists resource matches playlists_list
- **GIVEN** Mopidy stores the playlists `m3u:Road.m3u8` named `Road` and `m3u:Focus.m3u8` named `Focus`, and reports the playlist URI scheme `m3u`
- **WHEN** a client reads `mopidy://playlists`
- **THEN** its text parses to the object `playlists_list` returns without input, with both playlists, `total: 2`, `nextOffset: null` and `uriSchemes: ["m3u"]`

### Requirement: Resource read failures
A read that fails because Mopidy is offline, does not answer in time, drops the connection or returns a JSON-RPC error SHALL fail with JSON-RPC error code -32603 and the message the matching tool would return in its `isError` result. An unknown resource URI SHALL fail with code -32602.

#### Scenario: Resource read while Mopidy is offline
- **GIVEN** Mopidy is unreachable
- **WHEN** a client reads `mopidy://mixer`
- **THEN** after the bounded wait for the connection the read fails with code -32603, and the message names the Mopidy URL and suggests checking that Mopidy is running

#### Scenario: Resource read when Mopidy rejects a request
- **GIVEN** Mopidy answers `core.mixer.get_volume` with a JSON-RPC error whose message is `Application error` and whose data has type `ValidationError`, message `Mixer failed` and a traceback
- **WHEN** a client reads `mopidy://mixer`
- **THEN** the read fails with code -32603, the message contains `ValidationError` and `Mixer failed`, and it does not contain the traceback

#### Scenario: Unknown resource URI
- **WHEN** a client reads `mopidy://history`
- **THEN** the read fails with code -32602 and nothing is sent to Mopidy

### Requirement: Unexpected read errors do not crash the server
An unexpected exception while reading a resource SHALL fail the read with code -32603 and a generic message that does not contain the exception's message. The details, including the stack, SHALL be logged to stderr, and the server SHALL keep serving.

#### Scenario: Unexpected error during a resource read
- **GIVEN** Mopidy answers `core.mixer.get_mute` with a value that is not a boolean or null
- **WHEN** a client reads `mopidy://mixer`
- **THEN** the read fails with code -32603 and a generic message, the details appear only on stderr, and a following read of `mopidy://playback` succeeds

### Requirement: Playback resource update events
`mopidy://playback` SHALL be notified when Mopidy emits `playback_state_changed`, `track_playback_started`, `track_playback_paused`, `track_playback_resumed`, `track_playback_ended`, `seeked`, `stream_title_changed` or `tracklist_changed`. Mopidy emits no event while the position advances, so it SHALL NOT be notified for that.

#### Scenario: Seek notifies only the playback resource
- **GIVEN** a client is subscribed to all four resources
- **WHEN** Mopidy emits `seeked` with `time_position: 10000`
- **THEN** the client receives one update notification for `mopidy://playback` and none for the other resources

#### Scenario: Stream title change notifies the playback resource
- **GIVEN** a client is subscribed to `mopidy://playback`
- **WHEN** Mopidy emits `stream_title_changed` with `title: "Artist - Live Song"`
- **THEN** the client receives one update notification for `mopidy://playback`

#### Scenario: Playback position advancing sends no notification
- **GIVEN** a client is subscribed to `mopidy://playback` and Mopidy is playing
- **WHEN** 10 seconds pass without a Mopidy event
- **THEN** the client receives no update notification

### Requirement: Tracklist resource update events
`mopidy://tracklist` SHALL be notified when Mopidy emits `tracklist_changed`, `options_changed`, `track_playback_started` or `track_playback_ended`, because the current entry and the next tlid change with the playing track.

#### Scenario: Track change notifies the playback and tracklist resources
- **GIVEN** a client is subscribed to all four resources
- **WHEN** Mopidy emits `track_playback_ended`, `playback_state_changed` and `track_playback_started` within 5 ms
- **THEN** the client receives exactly one update notification for `mopidy://playback`, exactly one for `mopidy://tracklist`, and none for `mopidy://mixer` and `mopidy://playlists`

#### Scenario: Tracklist edit notifies the tracklist and playback resources
- **GIVEN** a client is subscribed to all four resources
- **WHEN** Mopidy emits `tracklist_changed`
- **THEN** the client receives one update notification for `mopidy://tracklist`, one for `mopidy://playback`, and none for the others

#### Scenario: Options change notifies only the tracklist resource
- **GIVEN** a client is subscribed to all four resources
- **WHEN** Mopidy emits `options_changed`
- **THEN** the client receives one update notification for `mopidy://tracklist` and none for the others

### Requirement: Mixer resource update events
`mopidy://mixer` SHALL be notified when Mopidy emits `volume_changed` or `mute_changed`, except when the event's value equals the value of the last event of the same name since the connection last came up.

#### Scenario: Volume change notifies the mixer resource
- **GIVEN** a client is subscribed to all four resources
- **WHEN** Mopidy emits `volume_changed` with `volume: 40`
- **THEN** the client receives one update notification for `mopidy://mixer` and none for the others

#### Scenario: Repeated volume event sends no notification
- **GIVEN** a client is subscribed to `mopidy://mixer` and Mopidy emitted `volume_changed` with `volume: 40`, which was notified
- **WHEN** Mopidy emits `volume_changed` with `volume: 40` again 1 second later, and then `volume_changed` with `volume: 41` 1 second after that
- **THEN** the client receives no notification for the repeated value and one for the change to 41

#### Scenario: Mixer value memory is reset by a reconnect
- **GIVEN** Mopidy emitted `mute_changed` with `mute: true`, which was notified, and then the connection was lost and came back
- **WHEN** Mopidy emits `mute_changed` with `mute: true` 1 second after the reconnect
- **THEN** the client receives an update notification for `mopidy://mixer`

### Requirement: Playlists resource update events
`mopidy://playlists` SHALL be notified when Mopidy emits `playlist_changed`, `playlist_deleted` or `playlists_loaded`.

#### Scenario: Playlist change notifies only the playlists resource
- **GIVEN** a client is subscribed to all four resources
- **WHEN** Mopidy emits `playlist_changed`, then 1 second later `playlist_deleted`, then 1 second later `playlists_loaded`
- **THEN** the client receives three update notifications for `mopidy://playlists` and none for the others

### Requirement: Unknown and disabled events are ignored
An event that Mopidy emits but no enabled resource maps to SHALL produce no notification and no error.

#### Scenario: Unknown Mopidy event is ignored
- **GIVEN** a client is subscribed to all four resources
- **WHEN** Mopidy emits an event named `audio_format_changed`
- **THEN** the client receives no update notification and the server keeps serving

#### Scenario: Events of a disabled toolset send no notification
- **GIVEN** the server runs with `--toolsets mixer` and a client is subscribed to `mopidy://mixer`
- **WHEN** Mopidy emits `track_playback_started` and `tracklist_changed`
- **THEN** the client receives no update notification

### Requirement: Update notifications are coalesced
For each resource the server SHALL send at most one update notification per 250 ms window. The first event that maps to a resource opens its window. The notification is sent when the window closes, 250 ms later. Further events for that resource inside the open window add nothing.

#### Scenario: A burst of Mopidy events sends one notification per resource
- **GIVEN** a client is subscribed to `mopidy://playback`
- **WHEN** Mopidy emits `seeked` 10 times within 100 ms
- **THEN** the client receives exactly one update notification for `mopidy://playback`, 250 ms after the first event

#### Scenario: Rapid seeks are rate-limited
- **GIVEN** a client is subscribed to `mopidy://playback`
- **WHEN** Mopidy emits `seeked` every 50 ms from 0 ms to 950 ms
- **THEN** the client receives exactly 4 update notifications for `mopidy://playback`, at 250, 500, 750 and 1000 ms

### Requirement: Notifications do not query Mopidy
Sending an update notification SHALL NOT send any request to Mopidy. A notification carries only the resource URI. The client reads the resource to get the new state.

#### Scenario: Events cause no Mopidy requests
- **GIVEN** a client is subscribed to all four resources
- **WHEN** Mopidy emits one event of each of the 14 core event names and every notification has been sent
- **THEN** no request has been sent to Mopidy

### Requirement: Connection changes notify every resource
When the connection to Mopidy comes online, at startup or after a reconnect, and when an online connection is lost, the server SHALL notify every enabled resource, with the same coalescing. Events Mopidy sent while disconnected are lost, so clients re-read. Failed reconnect attempts SHALL NOT notify again.

#### Scenario: Reconnect notifies every resource
- **GIVEN** a client is subscribed to all four resources and the connection to Mopidy is lost
- **WHEN** the connection comes online again
- **THEN** the client receives one update notification for each of the four resources

#### Scenario: Connection loss notifies every resource
- **GIVEN** a client is subscribed to all four resources and Mopidy is connected
- **WHEN** the connection to Mopidy is lost
- **THEN** the client receives one update notification for each of the four resources

#### Scenario: Failed reconnect attempts send no further notifications
- **GIVEN** the connection to Mopidy was lost and the resulting notifications were sent
- **WHEN** three reconnect attempts fail
- **THEN** the client receives no further update notification

### Requirement: Subscriptions for 2025-era stdio clients
Over stdio, a client that opened the connection with `initialize` SHALL be able to subscribe and unsubscribe to each listed resource with `resources/subscribe` and `resources/unsubscribe`, and SHALL receive `notifications/resources/updated` only for URIs it is subscribed to. The server SHALL declare `resources.subscribe: true` to it.

#### Scenario: Subscribed stdio client receives updates
- **GIVEN** a 2025-era stdio client subscribed to `mopidy://mixer`
- **WHEN** Mopidy emits `volume_changed` with `volume: 40`
- **THEN** the client receives `notifications/resources/updated` with `uri: "mopidy://mixer"`

#### Scenario: Unsubscribed resource is not notified
- **GIVEN** a 2025-era stdio client subscribed to `mopidy://mixer` and then unsubscribed from it, and subscribed to `mopidy://playback`
- **WHEN** Mopidy emits `volume_changed` with `volume: 40`
- **THEN** the client receives no update notification

#### Scenario: Subscribing to an unknown resource fails
- **WHEN** a 2025-era stdio client calls `resources/subscribe` with `uri: "mopidy://history"`
- **THEN** the request fails with code -32602

### Requirement: Subscriptions for 2026-07-28 clients
Over stdio and Streamable HTTP, a client on protocol revision 2026-07-28 SHALL be able to open `subscriptions/listen` with `resourceSubscriptions` naming listed resources. The server SHALL acknowledge those URIs and SHALL deliver `notifications/resources/updated` for them on that subscription. The server SHALL declare `resources.subscribe: true` to it.

#### Scenario: Listening stdio client receives updates
- **GIVEN** a stdio client on protocol revision 2026-07-28 opened `subscriptions/listen` with `resourceSubscriptions: ["mopidy://mixer"]`
- **WHEN** Mopidy emits `volume_changed` with `volume: 40`
- **THEN** the acknowledgement lists `mopidy://mixer`, and the client receives `notifications/resources/updated` with `uri: "mopidy://mixer"` carrying the subscription's ID

#### Scenario: Listening HTTP client receives updates
- **GIVEN** an HTTP client on protocol revision 2026-07-28 opened `subscriptions/listen` with `resourceSubscriptions: ["mopidy://mixer"]`
- **WHEN** Mopidy emits `volume_changed` with `volume: 40`
- **THEN** the acknowledgement lists `mopidy://mixer`, the client receives `notifications/resources/updated` with `uri: "mopidy://mixer"`, and no notification for a resource it did not list

### Requirement: No subscriptions for 2025-era HTTP clients
Over Streamable HTTP, the server serves 2025-era clients one request at a time and cannot push a notification to them. To such a client the server SHALL NOT declare `resources.subscribe`, SHALL answer `resources/subscribe` as an unknown method, and SHALL still list and read every enabled resource.

#### Scenario: Legacy HTTP client is not offered subscriptions
- **WHEN** a client initializes over HTTP with protocol version `2025-11-25`
- **THEN** the declared `resources` capability does not have `subscribe: true`, `resources/subscribe` fails with code -32601, and reading `mopidy://mixer` succeeds

### Requirement: The resource list does not change
The server SHALL declare `resources.listChanged: false` and SHALL NOT send `notifications/resources/list_changed`, because the listed resources depend only on the startup configuration.

#### Scenario: Resource list declared static
- **WHEN** a client initializes with the default configuration
- **THEN** the declared `resources` capability has `listChanged: false`

### Requirement: No notification after shutdown
When the server shuts down, it SHALL discard pending update notifications and stop processing Mopidy events, so that nothing is sent and no timer is left running.

#### Scenario: No notification after shutdown
- **GIVEN** Mopidy emitted `seeked` 100 ms ago and its notification is still pending
- **WHEN** the server shuts down
- **THEN** no update notification is sent afterwards and no notification timer is left running
