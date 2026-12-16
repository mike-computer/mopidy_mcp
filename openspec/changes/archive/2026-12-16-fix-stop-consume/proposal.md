## Why

The `playback_stop` description and the playback spec promise that, with the tracklist option consume on, Mopidy removes the stopped track from the tracklist. The integration suite (PR #21) showed this is not reliable on Mopidy 4.0.5: in five play-then-stop runs with consume on, the track was removed once and stayed in the tracklist, still current, in the other four.

The cause is in Mopidy core (`mopidy/core/_playback.py`): `stop()` only sets the state to stopped. The consume removal (`tracklist._mark_played`) runs from `_on_stream_changed`, which fires only when the audio layer reports a stream change after the stop, and that does not always happen. An agent that trusts the description would wrongly assume the track is gone.

## What Changes

- The `playback_stop` description says that with consume on Mopidy **may** remove the stopped track, and tells the agent to check `track` in the result (or `tracklist_list`).
- The playback spec stops promising the removal: the result is the status Mopidy reports after the stop, with or without `track`. A new scenario, "Stop in consume mode when Mopidy keeps the stopped track", covers the other outcome.
- The integration test for stop in consume mode is re-enabled and asserts what is reliable: the stop succeeds, and the result agrees with the tracklist.

No input or output schema changes, so this is not a breaking change. No new dependency. It relies only on the existing mopidy.js 1.3.0 calls (`playback.stop`, `playback.get_state`, `playback.get_current_tl_track`, `playback.get_time_position`).

## Out of scope

- Making stop remove the track ourselves (an extra `tracklist.remove` would race Mopidy's own removal and change Mopidy semantics).
- Waiting or polling after stop for a removal that may never come.
- The consume wording of `playback_play` and `playback_next`: starting another track always produces a stream change, so the removal there is reliable.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `playback`: the "Stop" and "Consume mode is stated in the tool descriptions" requirements no longer promise that stop removes the track under consume.

## Impact

- `src/tools/playback.ts` (the `playback_stop` description), `src/tools/playback.test.ts`, `test/integration/playback.test.ts`, the tools snapshot.
