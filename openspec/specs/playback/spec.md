# playback Specification

## Purpose

Lets agents control and inspect playback of the Mopidy tracklist (play, pause, stop, skip, seek, current status) and read the playback history, with results that report the playback state that follows each action.

## Requirements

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

### Requirement: Consume mode is stated in the tool descriptions
The descriptions of `playback_play` and `playback_next` SHALL state that, with the tracklist option consume on, Mopidy removes the track that was playing (for `playback_next`, playing or paused) from the tracklist. The description of `playback_stop` SHALL state that, with consume on, Mopidy may remove the stopped track from the tracklist, and SHALL NOT promise that it does.

#### Scenario: Play, stop and next descriptions warn about consume mode
- **WHEN** a client lists tools with default configuration
- **THEN** the descriptions of `playback_play`, `playback_stop` and `playback_next` each contain `consume`, the description of `playback_stop` says Mopidy may remove the stopped track, and the description of `playback_previous` does not say that it removes a track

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
`playback_play` SHALL take an optional `tlid` (an integer of at least 1). Without `tlid`, it SHALL resume when paused, SHALL start the current track or the first track when stopped, and SHALL NOT send a play command when already playing. With `tlid`, it SHALL play that tracklist track from its start, also when it is the current track.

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
- **GIVEN** Mopidy is stopped with tlid 2 selected, and the tracklist contains tlid 6
- **WHEN** `playback_play` is called with `tlid: 6`
- **THEN** Mopidy is asked to play `{ tlid: 6 }`, and the result has `state: "playing"` and the track with tlid 6

#### Scenario: Play the current track by tlid restarts it
- **GIVEN** Mopidy is playing tlid 6 at 12000 ms
- **WHEN** `playback_play` is called with `tlid: 6`
- **THEN** Mopidy is asked to play `{ tlid: 6 }`, and the result has `state: "playing"`, the track with tlid 6 and the position Mopidy reports after the restart, without `isError`

#### Scenario: Invalid tlid is rejected before Mopidy is called
- **WHEN** `playback_play` is called with `tlid: 0`
- **THEN** the result has `isError: true` naming `tlid`, and nothing is sent to Mopidy

### Requirement: Play fails when there is nothing to play
`playback_play` SHALL fail with `isError: true`, without sending a play command, when the tracklist is empty, or when the given `tlid` is not in the tracklist. These are precondition failures in the `server-runtime` format that `add-tracklist-tools` introduces (`Cannot <operation>: <reason>. <next step>`).

#### Scenario: Play on an empty tracklist
- **GIVEN** the tracklist is empty
- **WHEN** `playback_play` is called without `tlid`
- **THEN** the result has `isError: true`, its text is exactly `Cannot play: the tracklist is empty. Add tracks with tracklist_add first.`, and no play command is sent

#### Scenario: Play an unknown tlid
- **GIVEN** the tracklist has no track with tlid 999
- **WHEN** `playback_play` is called with `tlid: 999`
- **THEN** the result has `isError: true`, its text contains `no tracklist entry matches tlid 999` and `tracklist_list`, and no play command is sent

### Requirement: Play waits for playback to start
After the play command, `playback_play` SHALL re-read the status for at most 3 seconds until playback has started: without `tlid`, until the state is `playing`; with `tlid`, until the state is `playing` and that track is current. It SHALL then return that status.

#### Scenario: Play waits for a slow stream to start
- **GIVEN** after the play command Mopidy reports `stopped` twice and then `playing` tlid 6
- **WHEN** `playback_play` is called with `tlid: 6`
- **THEN** the result has `state: "playing"` and the track with tlid 6, and no `isError`

### Requirement: Play reports a track that did not start
When the 3-second wait ends without playback having started, `playback_play` with `tlid` SHALL succeed only if the state is `playing` and the current track differs from the one that was current before the command (Mopidy skipped to a later playable track). In every other case `playback_play` SHALL fail with `isError: true`, name the track that did not start, and suggest `playback_stop` followed by `playback_play` with the tlid of another track.

#### Scenario: Play that does not start playback
- **GIVEN** Mopidy stays `stopped` with tlid 8 selected for more than 3 seconds after the play command
- **WHEN** `playback_play` is called with `tlid: 9`
- **THEN** the result has `isError: true`, names tlid 9, says it did not start and may be unplayable or still buffering, and names `playback_get_status`, `playback_stop` and `playback_play`

#### Scenario: Play of an unplayable track while another track plays
- **GIVEN** Mopidy is playing tlid 24, and after the play command for tlid 25 it keeps reporting `playing` tlid 24 at position 0 for more than 3 seconds
- **WHEN** `playback_play` is called with `tlid: 25`
- **THEN** the result has `isError: true`, names tlid 25 and says it did not start, suggests `playback_stop` followed by `playback_play` with the tlid of another track, and exactly one play command was sent

#### Scenario: Play skips an unplayable track
- **GIVEN** Mopidy is stopped with tlid 8 selected, and after the play command for tlid 9 it keeps reporting `playing` tlid 10 for more than 3 seconds
- **WHEN** `playback_play` is called with `tlid: 9`
- **THEN** the result has `state: "playing"` and the track with tlid 10, and no `isError`

#### Scenario: Resume that does not start playback
- **GIVEN** Mopidy is paused with no current track and stays `paused` for more than 3 seconds after the play command
- **WHEN** `playback_play` is called without `tlid`
- **THEN** the result has `isError: true`, says playback did not start, and names `playback_stop`

### Requirement: Play outcome is unknown after a timeout or a dropped connection
When the play, next or previous command times out or the connection drops while it is pending, `playback_play`, `playback_next` and `playback_previous` SHALL return the timeout or connection-lost error and SHALL NOT resend the command.

#### Scenario: Play that times out is not retried
- **GIVEN** Mopidy answers the status reads but does not answer the play command
- **WHEN** `playback_play` is called and the command timeout elapses
- **THEN** the result has `isError: true`, says the operation may still have been applied, and exactly one play command was sent

#### Scenario: Play while Mopidy is offline
- **GIVEN** Mopidy is unreachable
- **WHEN** `playback_play` is called
- **THEN** after the bounded wait the result has `isError: true` with the offline message, and nothing is sent to Mopidy

### Requirement: Playback commands wait for slow streams
Mopidy answers the play, next and previous commands only after the backend has resolved the new track, which takes several seconds for streams such as YouTube. `playback_play`, `playback_next` and `playback_previous` SHALL wait for that command for the configured call timeout or 45 seconds, whichever is longer. Their other requests SHALL keep the configured call timeout.

#### Scenario: Play command slower than the call timeout
- **GIVEN** the call timeout is 15000 ms, tlid 6 is in the tracklist, and Mopidy answers the play command after 20 seconds and then reports `playing` tlid 6
- **WHEN** `playback_play` is called with `tlid: 6`
- **THEN** the result has `state: "playing"` and the track with tlid 6, without `isError`

### Requirement: Playback command timeout warns against a restart
When the play, next or previous command times out, the error SHALL say that the operation may still have been applied and that streams such as YouTube can take long to resolve, so the track may still start. It SHALL tell the agent to wait a few seconds, then call `playback_get_status`, and warn that `playback_play` with the same tlid would restart the track.

#### Scenario: Play command that times out on a slow stream
- **GIVEN** the call timeout is 15000 ms, tlid 6 is in the tracklist, and Mopidy does not answer the play command
- **WHEN** `playback_play` is called with `tlid: 6` and 45 seconds elapse
- **THEN** the result has `isError: true`, says the operation may still have been applied and the track may still start, tells the agent to wait and call `playback_get_status`, warns that `playback_play` with the same tlid would restart the track, and exactly one play command was sent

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

### Requirement: Skip to the next or previous track
`playback_next` and `playback_previous` SHALL take no input and SHALL keep the playing, paused or stopped state. Each SHALL fail with `isError: true`, without sending its command, when no track is current or when Mopidy reports no next (or previous) track. After the command, each SHALL re-read the status for at most 3 seconds until the reported next (or previous) track is current in the state from before the command, and return it.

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

#### Scenario: Next skips an unplayable track
- **GIVEN** Mopidy is playing tlid 10 and reports tlid 11 as the next track, and after the next command it keeps reporting `playing` tlid 12 for more than 3 seconds
- **WHEN** `playback_next` is called
- **THEN** the result has `state: "playing"` and the track with tlid 12, and no `isError`

#### Scenario: Next when the connection drops mid-call
- **GIVEN** Mopidy answers the status reads, and the connection closes while the next command is pending
- **WHEN** `playback_next` is called
- **THEN** the result has `isError: true`, says the outcome is unknown, and exactly one next command was sent

### Requirement: Skip onto an unplayable track fails
When, after the next (or previous) command and the 3-second wait, Mopidy reports no current track or a state other than the one before the command, `playback_next` (`playback_previous`) SHALL fail with `isError: true`. The message SHALL name the track that could not be played and suggest `tracklist_list` and `playback_play` with a tlid.

#### Scenario: Next onto an unplayable last track
- **GIVEN** Mopidy is playing tlid 26 and reports tlid 25 as the next track, and after the next command it reports `stopped` with no current track
- **WHEN** `playback_next` is called
- **THEN** the result has `isError: true`, names tlid 25, says playback stopped, suggests `tracklist_list` and `playback_play` with a tlid, and exactly one next command was sent

#### Scenario: Previous onto an unplayable first track
- **GIVEN** Mopidy is paused in tlid 31 and reports tlid 30 as the previous track, and after the previous command it reports `stopped` with no current track
- **WHEN** `playback_previous` is called
- **THEN** the result has `isError: true`, names tlid 30, suggests `tracklist_list` and `playback_play` with a tlid, and exactly one previous command was sent

### Requirement: Skip that leaves the old track current fails
When, after the next (or previous) command and the 3-second wait, Mopidy still reports the track from before the command as current in the same state, and the expected track was a different one, `playback_next` (`playback_previous`) SHALL fail with `isError: true`. The message SHALL name the track that did not start, say it may be buffering or unplayable, and suggest `playback_get_status`, then `playback_stop` and `playback_play` with a tlid.

#### Scenario: Next while the old track stays current
- **GIVEN** Mopidy is playing tlid 10 and reports tlid 11 as the next track, and after the next command it keeps reporting `playing` tlid 10 for more than 3 seconds
- **WHEN** `playback_next` is called
- **THEN** the result has `isError: true`, names tlid 11, says it may be buffering or unplayable, suggests `playback_get_status`, `playback_stop` and `playback_play` with a tlid, and exactly one next command was sent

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
