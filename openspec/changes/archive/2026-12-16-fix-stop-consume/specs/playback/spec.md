## MODIFIED Requirements

### Requirement: Consume mode is stated in the tool descriptions
The descriptions of `playback_play` and `playback_next` SHALL state that, with the tracklist option consume on, Mopidy removes the track that was playing (for `playback_next`, playing or paused) from the tracklist. The description of `playback_stop` SHALL state that, with consume on, Mopidy may remove the stopped track from the tracklist, and SHALL NOT promise that it does.

#### Scenario: Play, stop and next descriptions warn about consume mode
- **WHEN** a client lists tools with default configuration
- **THEN** the descriptions of `playback_play`, `playback_stop` and `playback_next` each contain `consume`, the description of `playback_stop` says Mopidy may remove the stopped track, and the description of `playback_previous` does not say that it removes a track

### Requirement: Stop
`playback_stop` SHALL take no input, SHALL send a stop command in any state, and SHALL return the status read after the stop. When the tracklist option consume is off, the current track stays selected. When consume is on, Mopidy may or may not remove the stopped track from the tracklist; either outcome is a success, and the result has `track` exactly when the stopped track is still current.

#### Scenario: Stop keeps the current track selected
- **GIVEN** Mopidy is playing tlid 6 with consume off
- **WHEN** `playback_stop` is called
- **THEN** Mopidy is asked to stop, and the result has `state: "stopped"`, `positionMs: 0` and the track with tlid 6

#### Scenario: Stop in consume mode removes the stopped track
- **GIVEN** Mopidy is playing tlid 24 with consume on, and after the stop command reports `stopped` with no current track
- **WHEN** `playback_stop` is called
- **THEN** Mopidy is asked to stop, and the result is exactly `{ state: "stopped", positionMs: 0 }`, without `isError`

#### Scenario: Stop in consume mode when Mopidy keeps the stopped track
- **GIVEN** Mopidy is playing tlid 25 with consume on, and after the stop command reports `stopped` with tlid 25 still current
- **WHEN** `playback_stop` is called
- **THEN** Mopidy is asked to stop once, and the result has `state: "stopped"`, `positionMs: 0` and the track with tlid 25, without `isError`
