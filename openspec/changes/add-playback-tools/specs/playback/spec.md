# Spec Delta

## Purpose

Lets agents control and inspect playback of the Mopidy tracklist (play, pause, stop, skip, seek, current status) and read the playback history, with results that report the playback state that follows each action.

## ADDED Requirements

### Requirement: Playback toolset and annotations
The `playback` toolset SHALL contain:
- `playback_get_status` and `playback_get_history`, each with `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`
- `playback_pause`, `playback_stop` and `playback_seek`, each with `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`
- `playback_play`, `playback_next` and `playback_previous`, each with `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`

#### Scenario: Playback read tools available in read-only mode
- **GIVEN** read-only mode
- **WHEN** a client lists tools
- **THEN** `playback_get_status` and `playback_get_history` are listed, and none of `playback_play`, `playback_pause`, `playback_stop`, `playback_next`, `playback_previous` and `playback_seek` is listed

#### Scenario: Playback tool annotations
- **WHEN** a client lists tools with default configuration
- **THEN** the eight playback tools carry exactly the `readOnlyHint`, `destructiveHint` and `idempotentHint` values this requirement lists

### Requirement: Playback status shape
`playback_get_status` SHALL take no input. It SHALL return `state` (`playing`, `paused` or `stopped`), `positionMs`, `track` when a track is playing, paused or selected, and `streamTitle` when Mopidy reports one. `track` is the current tracklist track, rendered compactly with its `tlid`. The other playback tools SHALL return this same status object on success, read after their action.

#### Scenario: Status while a track is playing
- **GIVEN** Mopidy is playing tlid 2, `file:///music/tone-440.wav` named `tone-440.wav` of 30185 ms, at position 1356 ms, with no stream title
- **WHEN** `playback_get_status` is called
- **THEN** the result is exactly `{ state: "playing", track: { tlid: 2, uri: "file:///music/tone-440.wav", name: "tone-440.wav", durationMs: 30185 }, positionMs: 1356 }`

#### Scenario: Status with nothing selected
- **GIVEN** Mopidy is stopped with no current track and position 0
- **WHEN** `playback_get_status` is called
- **THEN** the result is exactly `{ state: "stopped", positionMs: 0 }`

#### Scenario: Status includes the stream title
- **GIVEN** Mopidy is playing a stream whose current stream title is `Artist - Live Song`
- **WHEN** `playback_get_status` is called
- **THEN** the result has `streamTitle: "Artist - Live Song"`

#### Scenario: Status while Mopidy is offline
- **GIVEN** Mopidy is unreachable
- **WHEN** `playback_get_status` is called
- **THEN** after the bounded wait the result has `isError: true` with the offline message

### Requirement: Play or resume
`playback_play` SHALL take an optional `tlid` (an integer of at least 1). Without `tlid`, it SHALL resume when paused, SHALL start the current track or the first track when stopped, and SHALL NOT send a play command when already playing. With `tlid`, it SHALL play that tracklist track from its start.

#### Scenario: Play starts playback when stopped
- **GIVEN** Mopidy is stopped and the tracklist has two tracks
- **WHEN** `playback_play` is called without `tlid`
- **THEN** Mopidy is asked to play without a tlid, and the result has `state: "playing"` and the track Mopidy reports as current

#### Scenario: Play resumes when paused
- **GIVEN** Mopidy is paused at 6636 ms in tlid 2
- **WHEN** `playback_play` is called without `tlid`
- **THEN** Mopidy is asked to play without a tlid, and the result has `state: "playing"` and the track with tlid 2

#### Scenario: Play while already playing does not restart
- **GIVEN** Mopidy is playing tlid 2 at 3004 ms
- **WHEN** `playback_play` is called without `tlid`
- **THEN** no play command is sent, and the result has `state: "playing"`, tlid 2 and `positionMs: 3004`

#### Scenario: Play a track by tlid
- **GIVEN** the tracklist contains tlid 6
- **WHEN** `playback_play` is called with `tlid: 6`
- **THEN** Mopidy is asked to play `{ tlid: 6 }`, and the result has `state: "playing"` and the track with tlid 6

#### Scenario: Invalid tlid is rejected before Mopidy is called
- **WHEN** `playback_play` is called with `tlid: 0`
- **THEN** the result has `isError: true` naming `tlid`, and nothing is sent to Mopidy

### Requirement: Play fails when there is nothing to play
`playback_play` SHALL fail with `isError: true`, without sending a play command, when the tracklist is empty, or when the given `tlid` is not in the tracklist. The message SHALL say which case applies and how to continue.

#### Scenario: Play on an empty tracklist
- **GIVEN** the tracklist is empty
- **WHEN** `playback_play` is called without `tlid`
- **THEN** the result has `isError: true`, says the tracklist is empty, suggests `tracklist_add`, and no play command is sent

#### Scenario: Play an unknown tlid
- **GIVEN** the tracklist has no track with tlid 999
- **WHEN** `playback_play` is called with `tlid: 999`
- **THEN** the result has `isError: true`, names tlid 999, says no tracklist entry matches it, suggests `tracklist_list`, and no play command is sent

### Requirement: Play waits for playback to start
After the play command, `playback_play` SHALL re-read the status until playback has started (with `tlid`: that track is current), for at most 3 seconds. If the state is then still not `playing`, it SHALL fail with `isError: true`. If another track plays instead, it SHALL return that status without error.

#### Scenario: Play waits for a slow stream to start
- **GIVEN** after the play command Mopidy reports `stopped` twice and then `playing` tlid 6
- **WHEN** `playback_play` is called with `tlid: 6`
- **THEN** the result has `state: "playing"` and the track with tlid 6, and no `isError`

#### Scenario: Play that does not start playback
- **GIVEN** Mopidy stays `stopped` for more than 3 seconds after the play command
- **WHEN** `playback_play` is called with `tlid: 9`
- **THEN** the result has `isError: true`, says playback did not start and that the track may be unplayable, and suggests checking again with `playback_get_status`

#### Scenario: Play skips an unplayable track
- **GIVEN** after the play command for tlid 9 Mopidy keeps reporting `playing` tlid 10 for more than 3 seconds
- **WHEN** `playback_play` is called with `tlid: 9`
- **THEN** the result has `state: "playing"` and the track with tlid 10, and no `isError`

### Requirement: Play outcome is unknown after a timeout or a dropped connection
When the play command times out or the connection drops while it is pending, `playback_play` SHALL return the timeout or connection-lost error and SHALL NOT resend the command.

#### Scenario: Play that times out is not retried
- **GIVEN** Mopidy does not answer the play command
- **WHEN** `playback_play` is called and the call timeout elapses
- **THEN** the result has `isError: true`, says the operation may still have been applied, and exactly one play command was sent

#### Scenario: Play while Mopidy is offline
- **GIVEN** Mopidy is unreachable
- **WHEN** `playback_play` is called
- **THEN** after the bounded wait the result has `isError: true` with the offline message, and nothing is sent to Mopidy

### Requirement: Pause
`playback_pause` SHALL take no input. It SHALL pause when playing, SHALL return the status without sending a pause command when already paused, and SHALL fail with `isError: true` without sending a pause command when stopped. If playback is not paused after the command, it SHALL fail with an unsupported-operation error that suggests `playback_stop`.

#### Scenario: Pause a playing track
- **GIVEN** Mopidy is playing tlid 2
- **WHEN** `playback_pause` is called
- **THEN** Mopidy is asked to pause, and the result has `state: "paused"` and the track with tlid 2

#### Scenario: Pause when already paused
- **GIVEN** Mopidy is paused
- **WHEN** `playback_pause` is called
- **THEN** no pause command is sent, and the result has `state: "paused"`

#### Scenario: Pause when stopped
- **GIVEN** Mopidy is stopped
- **WHEN** `playback_pause` is called
- **THEN** the result has `isError: true`, says playback is stopped, suggests `playback_play`, and no pause command is sent

#### Scenario: Backend does not pause
- **GIVEN** Mopidy is playing and still reports `playing` after the pause command
- **WHEN** `playback_pause` is called
- **THEN** the result has `isError: true`, says the track could not be paused, and suggests `playback_stop`

### Requirement: Stop
`playback_stop` SHALL take no input, SHALL send a stop command in any state, and SHALL return the status, in which the current track stays selected.

#### Scenario: Stop keeps the current track selected
- **GIVEN** Mopidy is playing tlid 6
- **WHEN** `playback_stop` is called
- **THEN** Mopidy is asked to stop, and the result has `state: "stopped"`, `positionMs: 0` and the track with tlid 6

### Requirement: Skip to the next or previous track
`playback_next` and `playback_previous` SHALL take no input and SHALL keep the playing, paused or stopped state. Each SHALL fail with `isError: true`, without sending its command, when no track is current or when Mopidy reports no next (or previous) track. After the command, each SHALL re-read the status until that track is current, for at most 3 seconds, and return it.

#### Scenario: Next track
- **GIVEN** Mopidy is playing tlid 10 and reports tlid 11 as the next track
- **WHEN** `playback_next` is called
- **THEN** Mopidy is asked to go to the next track, and the result has `state: "playing"` and the track with tlid 11

#### Scenario: Next at the end of the tracklist with repeat off
- **GIVEN** Mopidy is playing the last track and reports no next track
- **WHEN** `playback_next` is called
- **THEN** the result has `isError: true`, says there is no next track because repeat is off, suggests `tracklist_set_options`, `playback_play` with a tlid or `playback_stop`, and no next command is sent

#### Scenario: Next at the end of the tracklist with repeat on
- **GIVEN** Mopidy is playing the last track, tlid 11, and reports the first track, tlid 7, as the next track
- **WHEN** `playback_next` is called
- **THEN** Mopidy is asked to go to the next track, and the result has the track with tlid 7

#### Scenario: Next with no current track
- **GIVEN** Mopidy is stopped with no current track
- **WHEN** `playback_next` is called
- **THEN** the result has `isError: true`, says no track is playing, paused or selected, suggests `playback_play`, and no next command is sent

#### Scenario: Previous at the start of the tracklist with repeat off
- **GIVEN** Mopidy is playing the first track and reports no previous track
- **WHEN** `playback_previous` is called
- **THEN** the result has `isError: true`, says there is no previous track, suggests `playback_seek` with `positionMs: 0` to restart the track, and no previous command is sent

#### Scenario: Previous restarts the current track when Mopidy reports it as previous
- **GIVEN** Mopidy is playing tlid 11 at 1368 ms and, with repeat on, reports tlid 11 as the previous track
- **WHEN** `playback_previous` is called
- **THEN** Mopidy is asked to go to the previous track, and the result has the track with tlid 11

#### Scenario: Next when the connection drops mid-call
- **GIVEN** the connection closes while the next command is pending
- **WHEN** `playback_next` is called
- **THEN** the result has `isError: true`, says the outcome is unknown, and the command is not resent

### Requirement: Seek
`playback_seek` SHALL take `positionMs`, an integer from 0 to 86400000, and SHALL seek in the current track only when that track is playing or paused and has a known positive duration of at least `positionMs`. It SHALL return the status read after the seek.

#### Scenario: Seek within the current track
- **GIVEN** Mopidy is playing tlid 2 with a duration of 30185 ms
- **WHEN** `playback_seek` is called with `positionMs: 10000`
- **THEN** Mopidy is asked to seek with `{ time_position: 10000 }`, and the result has `positionMs` as Mopidy reports it after the seek

#### Scenario: Seek while paused
- **GIVEN** Mopidy is paused in tlid 2 with a duration of 30185 ms
- **WHEN** `playback_seek` is called with `positionMs: 12000`
- **THEN** Mopidy is asked to seek, and the result has `state: "paused"`

#### Scenario: Negative seek position is rejected before Mopidy is called
- **WHEN** `playback_seek` is called with `positionMs: -5`
- **THEN** the result has `isError: true` naming `positionMs`, and nothing is sent to Mopidy

### Requirement: Seek preconditions
`playback_seek` SHALL fail with `isError: true`, without sending a seek command, when playback is stopped or no track is current, or when `positionMs` is greater than the current track's duration. When the current track has no known positive duration, it SHALL fail with an unsupported-operation error. When Mopidy reports the seek as failed, it SHALL fail with an unsupported-operation error.

#### Scenario: Seek while stopped
- **GIVEN** Mopidy is stopped with tlid 3 selected
- **WHEN** `playback_seek` is called with `positionMs: 5000`
- **THEN** the result has `isError: true`, says no track is playing or paused, suggests `playback_play`, and no seek command is sent

#### Scenario: Seek beyond the track length
- **GIVEN** Mopidy is playing a track with a duration of 30185 ms
- **WHEN** `playback_seek` is called with `positionMs: 999999`
- **THEN** the result has `isError: true`, names 30185 ms as the duration, suggests `playback_next`, and no seek command is sent

#### Scenario: Seek in a track without a known duration
- **GIVEN** Mopidy is playing a track whose length is null
- **WHEN** `playback_seek` is called with `positionMs: 1000`
- **THEN** the result has `isError: true`, says the track has no known duration, and no seek command is sent

#### Scenario: Backend rejects the seek
- **GIVEN** Mopidy is playing a track with a duration of 30185 ms and answers the seek with `false`
- **WHEN** `playback_seek` is called with `positionMs: 10000`
- **THEN** the result has `isError: true` and says the seek failed

### Requirement: Playback history
`playback_get_history` SHALL take the pagination inputs (default limit 50, maximum 200), SHALL send one history request, and SHALL return the played tracks newest first as `items` of `{ playedAtMs, uri, name }`, with `total` and `nextOffset`. `playedAtMs` is the start time in milliseconds since the Unix epoch. `name` is omitted when empty.

#### Scenario: History lists recently played tracks newest first
- **GIVEN** Mopidy's history holds `youtube:video:RUMRPiddoYM` named `Music in Space (Channel) - Pure Sine Wave A | 440 Hz` at 1797416700555 and, before it, `file:///music/tone-440.wav` named `tone-440.wav` at 1797416612156
- **WHEN** `playback_get_history` is called
- **THEN** the result is exactly `{ items: [{ playedAtMs: 1797416700555, uri: "youtube:video:RUMRPiddoYM", name: "Music in Space (Channel) - Pure Sine Wave A | 440 Hz" }, { playedAtMs: 1797416612156, uri: "file:///music/tone-440.wav", name: "tone-440.wav" }], total: 2, nextOffset: null }`

#### Scenario: History is paginated
- **GIVEN** Mopidy's history holds 120 entries
- **WHEN** `playback_get_history` is called with `limit: 50` and `offset: 100`
- **THEN** the result has the entries 101 to 120, `total: 120` and `nextOffset: null`

#### Scenario: Empty history
- **GIVEN** Mopidy's history is empty
- **WHEN** `playback_get_history` is called
- **THEN** the result is `{ items: [], total: 0, nextOffset: null }` without `isError`
