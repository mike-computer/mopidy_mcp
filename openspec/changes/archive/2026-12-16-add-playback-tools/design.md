# Design

## Context

Motivation is in proposal.md (Why). Behaviour is in `specs/playback/spec.md`. This document covers how.

**Prerequisites and references.** The lead's Wave 2 cross-change decisions in `openspec/ROADMAP.md` are cited as D-A to D-G. This document's own decisions are D1-D12.

- `add-library-tools` is merged and archived. Its shared conventions are cited as "library S1"-"library S7" (`openspec/changes/archive/2026-12-16-add-library-tools/design.md`) and already exist in `src/`:
  - S1: wire models in `src/mopidy/models.ts`: `TrackModel`, `TlTrackModel`, `RefModel`
  - S2: one façade per controller built on `controller(mopidy, key)` from `src/mopidy/lib.ts`. `controller()` already accepts `"playback"`, `"tracklist"` and `"history"`.
  - S3: `formatTlTrack` / `tlTrackOutput` in `src/tools/format.ts`; time values in whole milliseconds with an `Ms` suffix
  - S4: `pageInput`, `pageOutput`, `paginate` in `src/tools/pagination.ts`
  - S6: `MopidyUnsupportedError(operation, reason, nextStep)` in `src/mopidy/errors.ts`, plus the `MopidyServerError` detail from library D8
  - S7: `respond`, `calls`, `unexpectedCalls`, `failNext`, `hangNext`, `releaseHung`, `goOffline` on `test/helpers/fake-mopidy.ts`
- `add-tracklist-tools` merges before this change (D-F). This change reuses, by name and unchanged, what its design.md D10 adds (approved revision on `change/add-tracklist-tools`):
  - **D-A errors** in `src/mopidy/errors.ts`:
    - `MopidyPreconditionError(operation, reason, nextStep)`, message `Cannot <operation>: <reason>. <nextStep>`
    - `emptyTracklistError(operation)`: reason `the tracklist is empty`, next step `Add tracks with tracklist_add first.`
    - `notInTracklistError(operation, items)`: reason `no tracklist entry matches <items>; it may already have been removed, by you or another client`, next step `Call tracklist_list for the current entries.` Items render as `tlid <n>` through `quoteItems`.
  - The `server-runtime` requirements that `add-tracklist-tools` adds or modifies: "Expected failures are tool results" (now listing precondition failures) and "Precondition errors name the operation, the reason and a next step". This change cites them and carries no `server-runtime` delta (D-A).
  - **D-C façades**:
    - `tracklistApi(mopidy)` in `src/mopidy/tracklist.ts`, with `getLength()` and `index(tlid?)` (`number | null`; sends `{ tlid }`)
    - `playbackApi(mopidy)` in `src/mopidy/playback.ts`, with only `getCurrentTlTrack(): Promise<TlTrackModel | null>`. There is no `getCurrentTlid` anywhere.
  - **D-C fake**: `fake.tracklist` (including `getLength`, `index`), `fake.playback` (`getCurrentTlTrack`), and `fake.failOn(method, message, data?)`.
  - `pageNextOffset` in `src/tools/pagination.ts`, used indirectly through `paginate`.
  - The tool names `tracklist_add`, `tracklist_list` and `tracklist_set_options`, which error messages and descriptions here name.
- From `add-server-bootstrap` (archived):
  - `MopidyClient.call` in `src/mopidy/client.ts`: bounded wait, per-call timeout, error mapping, no retries
  - `toErrorResult` in `src/mopidy/errors.ts`
  - `defineTool` / `registerTools` in `src/tools/registry.ts`, which map every `MopidyError` subclass to an `isError` result
  - the `playback` toolset value in `src/config.ts`
  - `createFakeClient` in `test/helpers/fake-client.ts` and `connectClient` in `test/helpers/connect.ts`

Library S5 (URI helpers) is not needed, because no playback tool takes a URI.

### Evidence from the dev server (Mopidy 4.0.5, Mopidy-YouTube 4.0.4)

`core.describe` for the methods this change touches:

| Method | Params (name, default) | Returns (observed) |
|---|---|---|
| `core.playback.play` | `tlid` = null | `null` |
| `core.playback.pause` | none | `null` |
| `core.playback.resume` | none | `null` |
| `core.playback.stop` | none | `null` |
| `core.playback.next` | none | `null` |
| `core.playback.previous` | none | `null` |
| `core.playback.seek` | `time_position` (required) | `true` / `false` |
| `core.playback.get_state` | none | `"playing"` / `"paused"` / `"stopped"` |
| `core.playback.set_state` | `new_state` (required) | `null`. The docstring marks it "Internal API" |
| `core.playback.get_current_tl_track` | none | `TlTrack` or `null` |
| `core.playback.get_current_track` | none | `Track` or `null` |
| `core.playback.get_current_tlid` | none | integer or `null` |
| `core.playback.get_time_position` | none | integer ms; `0` when nothing is current |
| `core.playback.get_stream_title` | none | string or `null` |
| `core.history.get_history` | none | `[[timestampMs, Ref], ...]`, newest first |
| `core.history.get_length` | none | integer |
| `core.tracklist.get_length` | none | integer |
| `core.tracklist.index` | `tl_track` = null, `tlid` = null | integer or `null`; `{tlid: 9999}` gives `null`, `{tlid: 7}` gave `0` |
| `core.tracklist.get_next_tlid` | none | integer or `null` |
| `core.tracklist.get_previous_tlid` | none | integer or `null` |

Mopidy 4's `play` has no `tl_track` param, unlike Mopidy 3 and the mopidy.js `.d.ts`. Params given as an object become keyword arguments, and `{}` means "all defaults" (`_exts/http/jsonrpc.py`; checked with `core.playback.stop` and `{}`). An unexpected keyword is `-32602 Invalid params`.

**Shared-server interference.** The dev server is shared with other agents.
- Round 0: the tracklist spec-writer once removed the playing track and re-added it with a new tlid. Every observation made in that window (seek past the end, seek while stopped, `next` and `previous` at the ends) was repeated later, with `core.tracklist.get_version` unchanged around each step (22, then 24). The repeat runs are the ones reported.
- Round 1 (this revision): before the probes the tracklist was `[7]` (another agent's entry, left alone), stopped, all options off, version 34. The probes added tlids 24, 25 and 26, and removed them afterwards with `remove({criteria: {tlid: [26, 25]}})` (tlid 24 was removed by consume mode, below). The version went from 34 to 38, exactly the four mutations made here, so no other client interfered. The final state matched the initial one.
- No probe ever called `tracklist.remove` with empty criteria, which Mopidy 4.0.5 mishandles (`add-tracklist-tools` design.md R6).

**Observed behaviour.** These come from real calls on `file:///music` tones, `youtube:video:RUMRPiddoYM` and the YouTube placeholder `youtube:video:zzzzzzzzzzz` (`length: 0`, unplayable), and from `mopidy/core/_playback.py`, `_tracklist.py`, `_history.py` and `_actor.py` in the container. Every surprising result was re-checked once.

- **`play`**
  - Empty tracklist: returns `null`, state stays `stopped`, nothing happens.
  - `{tlid: 999}` with an empty tracklist: same, `null` and `stopped`.
  - `{tlid: 999}` with tracks present: Mopidy logs "not found" and plays the current track instead (it played tlid 6).
  - `{tlid: 0}` or `-1`: `ValidationError: Expected number larger or equal to 1, not 0`.
  - `{tlid: "a"}`: `ValidationError: Expected an integer, not 'a'`.
  - `play()` while playing restarts the current track: position went from 3004 to 213 ms and a history entry was added.
  - `play()` while paused resumes from the paused position (237 then 461 ms).
  - The state changes to `playing` only when the audio layer reports the new stream.
    - File tracks: `playing` immediately after the call returns.
    - YouTube: the call blocked for 9.5 s (stream URL resolution in `change_track`), then the first `get_state` still said `stopped` and the next, about 1 s later, said `playing`.
  - **Unplayable track while stopped** (round 0): the placeholder played by tlid as the last track returns after about 1 s. The state stays `stopped` and the current tlid stays the previous one.
  - **Unplayable track while another plays** (round 1, reviewer finding 1, re-checked here): with tlid 24 (`tone-523.wav`) playing, `play({tlid: 25})` on the placeholder returned `null` after 1.7 s. Then, at 0, 1 and 3 s: `state=playing`, `get_current_tlid=24`, `get_time_position=0`. The position stays frozen at 0, so nothing plays, yet the status claims tlid 24 is playing. No history entry was added.
  - **The hidden pending track** (source, `_playback.py`): `_change(pending, state)` sets `self._pending_tl_track = pending` *before* asking the backend to `change_track`. When that fails, `play` marks the track unplayable (`_mark_unplayable`) and tries `next_track(pending)`. When nothing after it plays, the loop ends with `_pending_tl_track` still set to the failed track. `play()` without a tlid, `next()` and `previous()` all start from `self._pending_tl_track or self._current_tl_track`, and `stop()` does not clear it. Only a successful track change clears it (`_on_stream_changed`). Live, after the failed play above:
    - `stop` gave `stopped`, tlid 24 still selected.
    - `play()` without a tlid then retried tlid 25 and stayed `stopped` (checked at 1.5 and 2.5 s).
    - `play({tlid: 24})` then played normally (position 1108, then 2245 ms).
  - With a playable track after the unplayable one, `play` marks the bad one unplayable and moves on to the next track (source: the loop over `next_track`).
- **`pause`**
  - While playing: `paused`, and the position freezes.
  - While already paused: no change.
  - While stopped with no current track: the state becomes `paused` with no track, and `resume` then does nothing (no backend), so the state stays `paused` until `stop`. This was seen twice.
  - While stopped with a current track: `paused` at 0, and `resume` plays from the start.
- **`resume`** only acts when paused. When playing it is a no-op.
- **`stop`**
  - Sets `stopped`. With consume off, the current track stays selected (`get_current_tlid` still 6) and the position reads 0.
  - **With consume on** (round 1, reviewer finding 3, re-checked here): playing tlid 24 in `[7, 24, 25]`, `set_consume(true)`, then `stop`. Result: `stopped`, `get_current_tlid=null`, tracklist `[7, 25]`, version 35 to 36. Consume was then set back to `false`.
- **Consume mode** (source, `_playback.py` and `_tracklist.py`): `_trigger_track_playback_ended` calls `tracklist._mark_played(current)`, which removes the entry when consume is on. It fires on every stream change while a track plays (`_on_stream_changed`) and at the end of a stream. It is skipped only when the `_previous` flag is set, which `previous()` sets. So these remove the track that was playing:
  - `play` of another track (or the same tlid) while one plays
  - `next` while playing or paused. A paused skip also changes the current track through `_on_stream_changed` (`_change` with `PAUSED` calls the backend's `pause`, and the new stream prerolls), so the old track is marked played. Only a stopped skip sets the current track directly, without consuming (review of PR #18, finding 3).
  - `stop` while playing or paused
  - `seek` past the end, because Mopidy then calls `next()` (`playback_seek` refuses that, D7)
  - the natural end of a track

  `previous` does not consume. `_mark_unplayable` also removes an unplayable entry when consume is on.
- **`seek`**
  - Empty tracklist: `false`.
  - While stopped, Mopidy calls `play()` first, and the outcome depends on whether a track is selected (re-checked in a clean run, and matching `seek` / `_change` in `_playback.py`):
    - **No current track, tracks present**: playback of the first track starts at the target position. The call returns `false` (5329 ms right after).
    - **A track selected (after `stop`)**: the call returns `true`, but the state stays `stopped` and `get_time_position` reads the target (5000). The next `play` starts from there (5641 ms 0.5 s after `play`).
    - The target stays as a hidden pending position until a track actually starts. In one run, after the tracks were removed, `get_time_position` still read 5000 with no current track. The next `play` of an unrelated track (tlid 7) started at 5634 ms instead of 0. Playing and stopping a track cleared it again.
  - Within the track: `true`. While paused: `true`, the position reads the target (12000), and the state stays `paused`.
  - Beyond the length (999999 on a 30 s track): Mopidy calls `next()` and returns `true`. The next track started (311 ms, and 442 ms in the clean re-run).
  - Track with `length: null`: `false` (source: `seek` returns `False` when `track.length is None`).
  - A negative position is clamped to 0, and a float or string is a `ValidationError`.
- **Slow commands block every call** (review of PR #18, finding 1): Mopidy serves JSON-RPC synchronously, so `play`, `next` and `previous` answer only after the backend's `change_track` returns. For YouTube that took 9.5 to 14.1 s on the dev server, close to the 15 s default call timeout, and every other request waits behind it.
- **`next` / `previous`**
  - During a skip, `get_current_tl_track` keeps returning the old track, in the old state, until the new stream starts (`_on_stream_changed` sets the current track). A slow stream, or repeat wrapping onto the same unplayable track, therefore leaves the old track current and `playing` after the command (review of PR #18, finding 2).
  - Keep the state: playing stays playing, paused stays paused at 0, stopped stays stopped but the selected track changes.
  - With no current track, `next` and `previous` do nothing.
  - `next` at the last track with repeat off: stops and clears the current track (`get_current_tlid` is `null`, position 0). This was re-checked in the clean run (tlid 16, the last of `[7, 15, 16]`).
  - `previous` at the first track with repeat off: the same. Re-checked on tlid 7 at position 0.
  - With repeat on, `get_next_tlid` at the last track gives the first track, and `next` wraps to it. `get_previous_tlid` gives the current track, and `previous` restarts it (1368 then 325 ms).
  - `get_previous_tlid` returns the current track whenever repeat, random or consume is on (`previous_track` in `_tracklist.py`).
  - With no current track, `get_next_tlid` returns the first tlid although `next()` does nothing.
  - **Onto an unplayable last track** (round 1, reviewer finding 5, re-checked here): tracklist `[7, 26, 25]` with tlid 26 (`tone-659.wav`) playing and `get_next_tlid=25` (the placeholder). `next` returned `null` after 0.9 s. Then, at 0 and 1 s: `state=stopped`, `get_current_tlid=null`, position 0. Source: `next` marks 25 unplayable, `next_track(25)` is `None`, and `_change(None)` stops and clears the current track. `previous` runs the same loop over `previous_track`. It was not probed live, because the only entry before a probe track was another agent's tlid 7, which it would have started.
  - With a playable track after the unplayable one, `next` skips to it (same loop).
- **Stream title**
  - `null` for `file:` tracks and for the YouTube video.
  - Core sets it from the audio stream's `title` tag only when that tag differs from the current track's name, and resets it on every stream change (`tags_changed` in `_actor.py`). Internet radio is where it is set. It could not be tested here, because the dev server has no radio URI, so the fake covers it.
- **History**
  - `[timestampMs, Ref(type="track")]`, newest first.
  - One entry each time a track starts: `play`, `next`, `previous`, a restart by `play` or `previous`, and a seek past the end. Pause, resume, seek within the track and a failed play add none.
  - `Ref.name` is `"<artist names joined by ', '> - <track name>"` (`Music in Space (Channel) - Pure Sine Wave A | 440 Hz`). It is just the track name without artists (`tone-440.wav`), and `""` when the track has neither.
  - In memory without limit; 500 entries are persisted when `restore_state` is on. There is no API to clear the history.

### Library constraints (installed versions)

- **`mopidy` 1.3.0**
  - `_createApi` (`node_modules/mopidy/src/mopidy.js`) builds `mopidy.playback.*`, `mopidy.tracklist.*` and `mopidy.history.*` from `core.describe`, with the method names in camelCase. It sends a single object argument as JSON-RPC `params` unchanged, and no `params` for zero arguments.
  - The `.d.ts` (`node_modules/mopidy/src/mopidy.d.ts`) is Mopidy 3.0.2:
    - `play({ track?, tlid? })` (line 1058)
    - `getHistory(): Promise<{ [index: string]: Ref[] }>` (line 1424), though the real value is `[number, Ref][]`
    - `getTimePosition(): Promise<number | null>` (line 1131)
    - `getNextTlid()` / `getPreviousTlid(): Promise<number | null>` (lines 948, 957) and `getStreamTitle(): Promise<string | null>` (line 1126) match Mopidy 4
    - no `getCurrentTlid`
  - `playback`, `tracklist` and `history` are optional properties of `Mopidy`, which `controller()` handles (library D9).
- **`zod` 4.6.7**: `z.number().int()` accepts only safe integers. `.min()` / `.max()` give "Too small/Too big" validation messages naming the field path.
- **`@modelcontextprotocol/server` 2.5.0**: input validation failures become `isError` results before the handler runs (library design, constraints).
- **`vitest` 5.1.2**: `vi.useFakeTimers()` with `vi.advanceTimersByTimeAsync()` drives `setTimeout`-based waits (the bootstrap offline tests already use it).

## Goals / Non-Goals

**Goals:**
- An agent can answer "what is playing?" and do every common transport action in one call each, and see the resulting state in the same result.
- No playback tool reports success when Mopidy did something other than what was asked (see Context: unknown tlid, restart, phantom pause, seek-starts-play, run-off-the-end, a failed play hidden behind the old track).

**Non-Goals:**
- Tracking state between calls, or caching, as in the bootstrap non-goal. Every tool reads fresh state.
- Event-driven updates (Wave 5). Short polling after an action stands in for them (D4).
- Detecting which backend plays a track. The rules are backend-agnostic and keyed on what Mopidy reports (state, current tlid, duration, seek result).
- Detecting or clearing Mopidy's hidden pending track before a command. Mopidy has no getter for it (Context); the play-failed error tells the agent how to get out of it.

## Decisions

### D1. Tool surface

| Mopidy method | Status |
|---|---|
| `playback.play` | exposed via `playback_play` |
| `playback.resume` | not exposed: folded into `playback_play`. Without `tlid`, Mopidy's `play` already resumes when paused, so an agent needs one verb for "start or continue" |
| `playback.pause` | exposed via `playback_pause` |
| `playback.stop` | exposed via `playback_stop` |
| `playback.next` | exposed via `playback_next` |
| `playback.previous` | exposed via `playback_previous` |
| `playback.seek` | exposed via `playback_seek` |
| `playback.get_state` | exposed via `playback_get_status` (and read by the control tools) |
| `playback.get_current_tl_track` | exposed via `playback_get_status` |
| `playback.get_time_position` | exposed via `playback_get_status` |
| `playback.get_stream_title` | exposed via `playback_get_status` |
| `playback.get_current_track` | not exposed: same data as `get_current_tl_track` without the tlid |
| `playback.get_current_tlid` | not exposed and not used: `track.tlid` in `playback_get_status`. The source defines it as the tlid of `get_current_tl_track` (`add-tracklist-tools` R15), which the façade already has (D-C) |
| `playback.set_state` | not exposed: Mopidy's docstring calls it an internal API for Mopidy and extension tests. It "only maintains core's playback state ... It has no effect on the underlying backend or audio layers". Exposing it would let an agent claim `playing` while nothing plays, and play / pause / stop cover every legitimate transition |
| `history.get_history` | exposed via `playback_get_history` |
| `history.get_length` | not exposed: equals `total` of `playback_get_history` |
| `tracklist.get_length`, `tracklist.index` | used internally for the `playback_play` preconditions (D3), through `tracklistApi` |
| `tracklist.get_next_tlid`, `tracklist.get_previous_tlid` | used internally for the `playback_next` / `playback_previous` preconditions (D6). `add-tracklist-tools` D1 leaves both to the playback tools, and this change adds them to `tracklistApi` |

**Eight tools, not fewer.** A single `playback_control({ action })` tool was considered and rejected. Its annotations would have to be the weakest of all actions (`idempotentHint: false` for pause and stop too), its description would mix seven behaviours, and its errors would depend on the action. Separate verbs are what an agent maps "pause the music" to.

**Alternative considered: `playback_resume` as its own tool.** Rejected. It would duplicate `playback_play` without `tlid`, and an agent that calls "resume" while stopped would get a no-op (Mopidy's `resume` only acts when paused), where `playback_play` starts playback.

### D2. Status object and `playback_get_status`

- **Calls**: one `client.call` running `Promise.all` over `getState`, `getCurrentTlTrack`, `getTimePosition` and `getStreamTitle` of `playbackApi` (D10). This is `readStatus(client)` in `src/tools/playback.ts`. It is one bounded call with one timeout, and the four reads go out back to back, so they describe the same moment as closely as the API allows.
- **Output schema**: `playbackStatusOutput` in `src/tools/playback.ts`, the output schema of all eight tools except `playback_get_history`:
  - `state`: `z.enum(["playing", "paused", "stopped"])`, "Playback state."
  - `track`: `tlTrackOutput` (library S3), optional. "The current track: playing, paused, or selected while stopped. tlid identifies it in the tracklist."
  - `positionMs`: `z.number().int().nonnegative()`, "Playback position in the current track, in milliseconds." Mopidy's `null` (allowed by the `.d.ts`, not seen on Mopidy 4) becomes `0`.
  - `streamTitle`: `z.string()`, optional. "Title the stream itself reports, such as the current song on an internet radio station. Absent for ordinary tracks."
- `formatStatus(state, tlTrack, position, streamTitle)` is a pure function in the same file. `track` is omitted when the TlTrack is null, and `streamTitle` when it is null or `""`.
- **Hints**: read-only, non-destructive, idempotent. **Input**: `{}`.
- **Description** (draft): "Report what Mopidy is playing: state (playing, paused or stopped), the current track with its tlid and durationMs, positionMs, and streamTitle for streams such as internet radio. Use it before controlling playback, or to check the outcome of a slow start."
- **Alternative considered: separate `playback_get_current_track` and `playback_get_position`.** Rejected: an agent nearly always needs all of them, and four round trips cost more than one result of about 200 bytes.

### D3. `playback_play`

- **Input**: `tlid`, optional `z.number().int().min(1)`. "Tracklist ID (tlid) of the track to play from its start, as shown by tracklist_add, tracklist_list or playback_get_status. Omit to resume when paused, or to start the current track (or the first one) when stopped."
- **Without `tlid`**:
  1. One `client.call` runs `Promise.all([playback.getState(), tracklist.getLength()])`.
  2. If the length is 0, throw `emptyTracklistError("play")` (E1, D11). This is checked before the state, so a phantom `paused` state on an empty tracklist also gets E1.
  3. If the state is `playing`, return `readStatus` with no play command. This avoids Mopidy's restart (Context) and makes the call idempotent in the common case.
  4. Otherwise `playback.play()` (sent as `{}`) with the command timeout (P3), then `waitForStatus(client, (s) => s.state === "playing")` (D4).
  5. Done: return the status. Not done: throw E3 (`playFailedError(undefined, status)`).
- **With `tlid`**:
  1. One `client.call` runs `Promise.all([tracklist.index(tlid), playback.getCurrentTlTrack()])`. The TlTrack gives `beforeTlid` (its `tlid`, or `null`).
  2. If the index is `null`, throw `notInTracklistError("play", [tlid])` (E2). Without this check Mopidy would play a different track (Context). `index` is used rather than `filter`, because the tracklist façade already has it and it returns one number instead of the entry.
  3. `playback.play(tlid)` (sent as `{ tlid }`) with the command timeout (P3). This restarts the track if it is already current, which is the documented meaning of "play this track".
  4. `waitForStatus(client, (s) => s.state === "playing" && s.track?.tlid === tlid)`.
  5. **After the wait** (reviewer finding 1):
     - Done: return the status.
     - Not done, `status.state === "playing"`, and `status.track` is present with `status.track.tlid !== beforeTlid`: return the status. Mopidy skipped the requested track as unplayable and plays a later one; the description tells the agent to compare `track.tlid`.
     - Otherwise throw E3 (`playFailedError(tlid, status)`). This includes the live case where Mopidy keeps reporting `playing` with the old tlid and a frozen position (Context, "Unplayable track while another plays"). Reporting that as success would tell the agent the requested track is playing, or that the old one still is, while nothing plays.
- **Restart of the current track** (refinement of the lead's rule "succeed only if playing and the current tlid differs from the one before"): when `tlid === beforeTlid`, the tlid cannot differ, so success is the done condition alone (playing, with that tlid). Otherwise every restart would be reported as a failure. The remaining blind spot is a restart that fails on a track that was just playing, which then looks like success. It was not observed: a track that plays is playable.
  - **Alternative considered**: also require the position to move between two reads after a restart. Rejected: a frozen position after a failed restart reads 0, like a successful restart that has just begun, so it would need a second wait without telling the cases apart reliably.
- **Why not detect the failure from the position**: in the live failure the position reads 0, but a slow stream that just started also reads 0 for a moment. The tlid comparison is exact; the position is not.
- **Hints**: `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`. With `tlid`, a second call restarts the track.
- **Description** (draft): "Start or resume playback of the tracklist. With tlid, play that tracklist track from its start (also if it is the current track). Without tlid, resume if paused, start the current or first track if stopped, and do nothing if already playing. Returns the playback status afterwards. Tracks must be in the tracklist first (tracklist_add returns their tlids). If a track cannot be played, Mopidy may skip ahead to a later one, so check track.tlid in the result. Streams can take several seconds to start. With consume on (tracklist_set_options), Mopidy removes the track that was playing from the tracklist when another starts."

### D4. Waiting for a started or changed track

`waitForStatus(client, isDone)` in `src/tools/playback.ts`:

1. Read `readStatus` once right after the command returns.
2. While `isDone(status)` is false, wait 250 ms (`new Promise((resolve) => setTimeout(resolve, 250))`) and read again, at most 12 more times (3 s in total).
3. Return `{ status, done }` with the last status.

Errors from a read propagate.

- **Why**: on YouTube the state still read `stopped` right after a 9.5 s `play` returned, and became `playing` within about 1 s (Context). Returning the first read would tell the agent that playback failed, and it would retry, which restarts the stream. Mopidy has no "pending track" getter to check instead.
- **Why 3 s / 250 ms**: the observed gap was under 1 s. 3 s leaves margin without making a failed start look hung. 250 ms keeps the extra requests (at most 13 status reads of 4 calls each) small.
- Uses global `setTimeout` rather than `node:timers/promises`, so vitest fake timers drive it.
- Callers decide what a not-done status means: `playback_play` in D3, `playback_next` / `playback_previous` in D6.
- **Alternative considered: no polling, and a description that says "call playback_get_status again"**. Rejected: the first result would be wrong in the common YouTube case.
- **Alternative considered: Mopidy events** (`track_playback_started`). Rejected for now: event handling is Wave 5, and mopidy.js events would need a subscription per call.

### D5. `playback_pause` and `playback_stop`

- **`playback_pause`**. Input `{}`. Hints: not read-only, non-destructive, idempotent.
  1. `getState`.
  2. `stopped`: throw E4. The pause command is not sent, so no phantom `paused` state without a track can arise (Context).
  3. `paused`: return `readStatus`.
  4. `playing`: send `pause`, then `readStatus`. If the state is not `paused`, throw U3 (`MopidyUnsupportedError`). Mopidy keeps the state when the backend's pause returns false.
  - **Alternative considered: allow pause while stopped when a track is selected** (Mopidy then pauses at 0). Rejected: the result is barely distinguishable from stopped, and the no-track case would still need the guard. `playback_play` followed by `playback_pause` does the same thing explicitly.
  - Description (draft): "Pause playback, keeping the position. Resume with playback_play. Does nothing if already paused; fails if playback is stopped."
- **`playback_stop`**. Input `{}`. Hints: not read-only, non-destructive, idempotent.
  1. Send `stop` in every state (Mopidy ignores it when already stopped).
  2. Return `readStatus`.
  - With consume off, the current track stays selected. With consume on, Mopidy removes the stopped track (Context), and the status read afterwards has no `track`. The tool does not read the consume option: the status after the stop already shows the outcome, and an extra read would only repeat what `tracklist_list` reports.
  - No post-check: stop is the fallback every other error message suggests, and Mopidy's only failure path is a backend `stop()` returning false, which was not observed.
  - Description (draft): "Stop playback. With consume off, the current track stays selected, so playback_play starts it again from the beginning. With consume on (tracklist_set_options), Mopidy removes the stopped track from the tracklist."

### D6. `playback_next` and `playback_previous`

- **Input** `{}`. **Hints**: not read-only, non-destructive, not idempotent.
- **Steps**:
  1. One `client.call` runs `Promise.all([playback.getState(), playback.getCurrentTlTrack(), tracklist.getNextTlid()])` (`getPreviousTlid` for previous). The state is `beforeState`, the current track's tlid is `beforeTlid`, and the next (previous) tlid is `expectedTlid`.
  2. If the current track is null, throw E5. Mopidy would do nothing, and `get_next_tlid` misleadingly reports the first track (Context).
  3. If `expectedTlid` is null, throw E6 (E7). Mopidy would stop playback and clear the current track. That is rarely what "next" means, and `playback_stop` exists for it.
  4. Send `next` (`previous`) with the command timeout (P3), then `waitForStatus(client, (s) => s.track?.tlid === expectedTlid && s.state === beforeState)`.
  5. **After the wait** (reviewer finding 5):
     - Done: return the status.
     - Not done, and the status has no `track` or `status.state !== beforeState`: throw E10 (`skipFailedError`). This is the live "onto an unplayable last track" case, where Mopidy ends `stopped` with no current track.
     - Not done, `status.track?.tlid === beforeTlid` and `expectedTlid !== beforeTlid` (same state): throw E11 (`skipNotStartedError`). Mopidy keeps the old track current until the new stream starts (Context), so this is a slow stream or a skip that wrapped back onto the same unplayable track, and reporting it as success would tell the agent the skip happened (review of PR #18, finding 2). When `expectedTlid === beforeTlid` (previous with repeat, random or consume on restarts the track), the old tlid is the expected one and the wait already reported it done.
     - Not done otherwise (a track, same state, a tlid other than `beforeTlid` and `expectedTlid`): return the status. Mopidy skipped an unplayable track and moved on to a later playable one, which the result shows.
- `beforeState` is part of the done condition because next and previous keep the state (Context). A paused skip is not done until the new track is current *and* paused again.
- **Repeat, random and consume** need no special code. Mopidy's `get_next_tlid` / `get_previous_tlid` already apply them: with repeat on, next wraps and previous returns the current track, which restarts it. The tool trusts those answers.
- **Alternative considered: let next/previous run off the end as Mopidy does.** Rejected for the silent clearing of the current track. An agent that wants to stop says so with `playback_stop`.
- **Descriptions** (draft):
  - "Skip to the next track in the tracklist, keeping the playing, paused or stopped state. Respects the repeat and random options (tracklist_set_options). Fails instead of stopping when the current track is the last one and repeat is off, and when the next track cannot be played. With consume on, Mopidy removes the track you skip from the tracklist if it was playing or paused."
  - "Go back to the previous track in the tracklist, keeping the playing, paused or stopped state. With repeat, random or consume on, Mopidy restarts the current track instead. Fails at the first track when those options are off (use playback_seek with positionMs 0 to restart the track), and when the previous track cannot be played."

### D7. `playback_seek`

- **Input**: `positionMs`, `z.number().int().min(0).max(86_400_000)`. "Position to seek to, in milliseconds from the start of the current track (0 to 86400000, which is 24 h). Must not exceed the track's durationMs." The 24 h cap only bounds the input. The real bound is the track's duration (step 4).
- **Hints**: not read-only, non-destructive, idempotent.
- **Steps**:
  1. One `client.call` runs `Promise.all([getState(), getCurrentTlTrack()])`.
  2. If the state is `stopped` or the TlTrack is null, throw E8. Mopidy would either start playback, or return `true` while leaving a hidden pending position that the next play of any track starts from (Context).
     - **Alternative considered: allow seek while stopped as "cue the start position"** (the selected-track case). Rejected: the outcome depends on whether a track is selected, the stuck position leaks into unrelated later plays, and `playback_play` followed by `playback_seek` does the same thing reliably.
  3. If `track.length` is null or `<= 0`, throw U1. Mopidy returns false for null. For a length of 0, as YouTube placeholders have, Mopidy would treat any position above 0 as past the end and skip to the next track.
  4. If `positionMs > length`, throw E9. Mopidy would skip to the next track and report success (Context); with consume on it would also remove the track. `positionMs === length` is allowed and ends the track normally.
  5. Send `seek({ time_position: positionMs })`. If it returns false, throw U2.
  6. Return `readStatus`. Right after a seek, Mopidy returns the target as the position (`_pending_position`) until the audio layer confirms it.
- **Alternative considered: clamp positions past the end to the duration.** Rejected: it would end the track silently. An explicit error with the duration lets the agent decide.
- **Description** (draft): "Seek to positionMs in the current track, while playing or paused. Fails while stopped (use playback_play first), beyond the track's durationMs (use playback_next to skip), or for tracks without a known duration such as live streams."

### D8. `playback_get_history`

- **Name**: `playback_get_history`, in the `playback` toolset.
  - `test/invariants.test.ts` requires every tool name to start with its toolset ("every tool name starts with its toolset (controller)"), so `history_list` would need a `history` toolset. That is a new `--toolsets` value and a `server-runtime` change, for one read-only tool that agents use together with playback.
  - `get_history` mirrors Mopidy's method name, and the verb `get` matches `playback_get_status` and `library_get_images`.
- **Input**: `pageInput({ defaultLimit: 50, maxLimit: 200 })` (library S4): `limit`, `offset`.
- **Call**: one `historyApi(mopidy).getHistory()`, then `paginate` (library S4) over the full list. `history.get_length` is not called, because `total` comes from the list.
- **Output**: `{ items: { playedAtMs, uri, name? }[], total, nextOffset }`, newest first, as Mopidy orders it.
  - `playedAtMs`: `z.number().int().positive()`. "When the track started playing, in milliseconds since the Unix epoch (UTC)."
  - `uri`: the track URI.
  - `name`: Mopidy's `Ref.name`, omitted when null or `""`. "Artist names and track title as Mopidy recorded them, for example "Artist - Title"."
  - `formatHistoryEntry([timestamp, ref])` is local to `src/tools/playback.ts`. The `type` of the library S3 `formatRef` is always `track` here, so it is dropped.
- **Time format**: epoch milliseconds with an `Ms` suffix follows the `server-runtime` requirement "Time values in milliseconds".
  - **Alternative considered: an ISO 8601 `playedAt` string**, which is easier for an LLM to read. Rejected only because it would break that requirement. Adding a `playedAt` string later would not be breaking.
- **Hints**: read-only, non-destructive, idempotent. No error for an empty history.
- **Description** (draft): "List tracks Mopidy has started playing, newest first, with playedAtMs (Unix epoch milliseconds), uri and name. The history is kept by the Mopidy server since it started (or restored from its saved state) and covers every client, not only this one. Paginated: pass nextOffset as offset for older entries."

### D9. Annotations and consume mode

- **`destructiveHint: false` for every playback tool**, including `stop`, `next` and `play`. None of them deletes or overwrites user data by itself; they change transient playback state that the next call can restore.
- **Consume mode** (reviewer finding 3, Context): with consume on, Mopidy removes the track that was playing from the tracklist on:
  - `play` while another track plays (`playback_play` with a tlid, and Mopidy's own restart, which `playback_play` without a tlid never sends while playing)
  - `next` while playing or paused (review of PR #18, finding 3)
  - `stop` while playing or paused
  - `seek` past the end, which `playback_seek` refuses (D7)

  `previous` does not consume (Mopidy sets `_previous` for it). The removal is the effect of a mode the user turned on with `tracklist_set_options`, which `add-tracklist-tools` owns and describes ("Remove each track from the tracklist once it has played"). Marking these tools destructive would make hosts ask for confirmation on every "next song" and every stop, for a removal the user asked for by enabling consume.
- **Consume caveat in descriptions**: `playback_play` (D3), `playback_stop` (D5) and `playback_next` (D6) each state the removal, so an agent that reads only the tool list learns about it. `playback_previous` does not, because it does not consume.
- **`idempotentHint`**: true for `pause`, `stop` and `seek` (repeating gives the same state; a second stop under consume finds the track already removed and changes nothing). False for `play` (restart with `tlid`), `next` and `previous`.

| Tool | read-only | destructive | idempotent |
|---|---|---|---|
| `playback_get_status` | true | false | true |
| `playback_get_history` | true | false | true |
| `playback_pause` | false | false | true |
| `playback_stop` | false | false | true |
| `playback_seek` | false | false | true |
| `playback_play` | false | false | false |
| `playback_next` | false | false | false |
| `playback_previous` | false | false | false |

### D10. Façades (library S2): extending the tracklist change's files

`add-tracklist-tools` merges first (D-F) and creates `src/mopidy/playback.ts` (with only `getCurrentTlTrack`), `src/mopidy/tracklist.ts` and the fake's `tracklist` and `playback` objects (D-C). This change **extends** those files. It does not create them, and it does not rename or change the signature of any method they already have.

- **`src/mopidy/playback.ts`**: added to `playbackApi(mopidy)`, which is built on `controller(mopidy, "playback")`:
  - `play(tlid?: number): Promise<void>` sends `{ tlid }` or `{}`.
  - `pause()`, `stop()`, `next()` and `previous()` return `Promise<void>`.
  - `seek(positionMs: number): Promise<boolean>` sends `{ time_position }`.
  - `getState(): Promise<PlaybackStateModel>`.
  - `getTimePosition(): Promise<number | null>`.
  - `getStreamTitle(): Promise<string | null>`.
  - The existing `getCurrentTlTrack()` is reused as it is.
  - `resume`, `set_state`, `get_current_tlid` and the other getters are not added, because no tool uses them (D1).
- **`src/mopidy/tracklist.ts`**: added to `tracklistApi(mopidy)`:
  - `getNextTlid(): Promise<number | null>`
  - `getPreviousTlid(): Promise<number | null>`

  The playback tools also call the existing `getLength()` and `index(tlid)`.
- **`src/mopidy/history.ts`** (new): `historyApi(mopidy).getHistory(): Promise<HistoryEntryModel[]>`, built on `controller(mopidy, "history")`. It is a new file because no other change owns the history controller (library S2: one file per controller).
- **Why façades rather than `mopidy.playback` in the tool**: the reasons are those of library D9. The mopidy.js types are wrong for Mopidy 4 here too (`play`'s `track` param, the history shape), and the casts stay in `src/mopidy/`.

### D11. Errors

All new playback failures use the classes that exist after `add-tracklist-tools`, except the command timeout T1 (P3). This change adds no error class, no builder and nothing else to `src/mopidy/errors.ts` (D-A).

- **Reused builders** (D-A):
  - E1: `emptyTracklistError("play")`, text `Cannot play: the tracklist is empty. Add tracks with tracklist_add first.`
  - E2: `notInTracklistError("play", [tlid])`, text `Cannot play: no tracklist entry matches tlid <n>; it may already have been removed, by you or another client. Call tracklist_list for the current entries.`
- **Playback-only preconditions** (E3-E10): `new MopidyPreconditionError(operation, reason, nextStep)` with the fixed wording below. They are built by small functions that are local to `src/tools/playback.ts` and not exported (`playFailedError`, `skipFailedError`, ...), so the wording exists once.
  - **Alternative considered: playback builders in `src/mopidy/errors.ts`**, like the tracklist ones. Rejected: the lead's D-A reserves builders for tracklist cases, and no other change needs these messages.
- **Unsupported operations** (U1-U3): `MopidyUnsupportedError` (library S6), because no backend in scope can do it ("Mopidy cannot ...").
- **Command timeout** (T1, P3): `PlaybackCommandTimeoutError`, a `MopidyTimeoutError` subclass local to `src/tools/playback.ts`, so the registry maps it like any `MopidyError` and the timeout stays a timeout by type. Only its message differs. It is local because no other tool needs the wording (as for E3-E11).
- **`describeStatus(status)`** (local helper for E3, E10 and E11): `playing tlid <n>` / `paused in tlid <n>` / `stopped with tlid <n> selected`, or `<state> with no current track`.

Tool names come from this change, `add-library-tools` (`library_search`) and `add-tracklist-tools` (`tracklist_add`, `tracklist_list`, `tracklist_set_options`):

| Id | Built by | operation | reason | nextStep |
|---|---|---|---|---|
| E1 | `emptyTracklistError` | `play` | (builder) `the tracklist is empty` | (builder) `Add tracks with tracklist_add first.` |
| E2 | `notInTracklistError` | `play` | (builder) `no tracklist entry matches tlid <n>; ...` | (builder) `Call tracklist_list for the current entries.` |
| E3 | `playFailedError(tlid?, status)` | `play tlid <n>` (with tlid) / `start playback` (without) | `3 s after the play command Mopidy is <describeStatus>, so tlid <n> did not start` (without tlid: `so playback did not start`) `; the track may be unplayable on its backend, or still buffering` | `Check playback_get_status in a few seconds. If it still does not show the track playing, call playback_stop, then playback_play with the tlid of another track from tracklist_list; playback_play without a tlid would retry the same track.` |
| E4 | local | `pause` | `playback is stopped` | `Start playback with playback_play first.` |
| E5 | local | `skip to the next track` / `go back to the previous track` | `no track is playing, paused or selected` | `Start playback with playback_play first.` |
| E6 | local | `skip to the next track` | `there is no next track, because the current track is the last one to play and repeat is off` | `Turn on repeat with tracklist_set_options, play a specific track with playback_play and its tlid, or stop with playback_stop.` |
| E7 | local | `go back to the previous track` | `there is no previous track, because the current track is the first one and repeat, random and consume are off` | `Use playback_seek with positionMs 0 to restart the current track, or playback_play with a tlid.` |
| E8 | local | `seek` | `no track is playing or paused` | `Start playback with playback_play, then seek.` |
| E9 | local | `seek to <positionMs> ms` | `the current track is <length> ms long` | `Pass a positionMs from 0 to <length>, or use playback_next to skip the track.` |
| E10 | `skipFailedError(operation, expectedTlid, status)` | `skip to the next track` / `go back to the previous track` | `Mopidy could not play tlid <expected> and is now <describeStatus>; the track is probably unplayable on its backend` | `Call tracklist_list to see the remaining tracks, then playback_play with the tlid of the one to play.` |
| E11 | `skipNotStartedError(direction, expectedTlid, status)` | `skip to the next track` / `go back to the previous track` | `3 s after the <next\|previous> command Mopidy is <describeStatus>, so tlid <expected> did not start; it may be buffering or unplayable on its backend` | `Check playback_get_status in a few seconds. If it still does not show tlid <expected>, call playback_stop, then playback_play with a tlid from tracklist_list.` |
| U1 | `MopidyUnsupportedError` | `seek in <uri>` | `the track has no known duration, as with live streams` | `Use playback_next or playback_play to change tracks instead.` |
| U2 | `MopidyUnsupportedError` | `seek in <uri>` | `its backend reported that the seek failed` | `Retry once; if it fails again, restart the track with playback_play and its tlid.` |
| U3 | `MopidyUnsupportedError` | `pause <uri>` | `its backend did not pause it (playback is still <state>)` | `Use playback_stop instead.` |

T1 (`PlaybackCommandTimeoutError(command, timeoutMs)`, P3) has the text `Mopidy did not respond to the <play|next|previous> command within <timeoutMs> ms. It may still have been applied: streams such as YouTube can take long to resolve, so the track may still start. Wait a few seconds, then call playback_get_status. Do not repeat the command: calling playback_play with the same tlid again would restart the track.`

- **Why E3 names `playback_stop` first** (reviewer finding 1): after a failed play, Mopidy may still report `playing` with the old tlid, and it keeps the failed track as its hidden pending track (Context). Stopping makes the reported state honest, and `playback_play` with a tlid is the only command that replaces the pending track. `playback_play` without a tlid would retry the failed track, which the message says.
- **Why E3 also names `playback_get_status`**: the same error covers a slow stream that is still buffering after 3 s. Checking first keeps the agent from stopping a stream that is about to start.
- Tests assert exact text for E1 (the server-runtime format scenario) and the phrases the scenarios name for the others ("tlid 999", "tracklist_list", "tlid 25", "playback_stop", ...).

### D12. No new dependency, no registry change

The wait in D4 is a `setTimeout` loop, and pagination and formatting are library S3/S4. `registry.ts` already maps every `MopidyError` subclass. `src/server.ts` adds `playbackTools` to `ALL_TOOLS`.

## Additions to the shared conventions

These extend the files of `add-library-tools` (S-numbers) and `add-tracklist-tools` (D-C) instead of creating parallel ones. Later changes reuse them by these names.

- **Library S1 `src/mopidy/models.ts`**:
  - `PlaybackStateModel = "playing" | "paused" | "stopped"`
  - `HistoryEntryModel = readonly [timestampMs: number, ref: RefModel]`
- **Library S2 / D-C**:
  - playback methods added to `src/mopidy/playback.ts` (D10)
  - `getNextTlid` and `getPreviousTlid` added to `src/mopidy/tracklist.ts`
  - new `src/mopidy/history.ts` (`historyApi`)
- **Errors**: none added to `src/mopidy/errors.ts` (D11).
- **`MopidyClient.call(request, options?)`** in `src/mopidy/client.ts` (review of PR #18, finding 1): an optional `{ timeoutMs }` replaces the client's call timeout for that one request. Without it, nothing changes. Later changes may use it for other commands that block in Mopidy; the bounded wait for the connection is unaffected.
- **Library S7 / D-C `test/helpers/fake-mopidy.ts`**:
  - added to the existing `fake.playback`: `play`, `pause`, `stop`, `next`, `previous`, `seek`, `getState`, `getTimePosition`, `getStreamTitle` (`getCurrentTlTrack` is already there)
  - added to the existing `fake.tracklist`: `getNextTlid`, `getPreviousTlid` (`getLength` and `index` are already there)
  - new `fake.history` with `getHistory`
  - Each method routes through `request` under its Mopidy name (`core.playback.play`, ...) and records its params, so `respond`, `calls`, `unexpectedCalls`, `failOn`, `hangOn`, `failNext`, `hangNext` and `goOffline` all apply.
  - **`hangOn(method)`** (new, reviewer finding 4), the per-method counterpart of `hangNext`, as `failOn` is of `failNext`:
    - The next call of that Mopidy method reaches the server, is recorded in `calls`, and gets no answer until `releaseHung` or `goOffline`. Calls of other methods are answered normally.
    - It does not script an answer. The method must still be scripted with `respond`, and `releaseHung` delivers that answer; an unscripted method lands in `unexpectedCalls` as before.
    - Order in the call path: `failOn`, then `failNext`, then `hangOn`, then `hangNext`.
    - Offline calls still reject with `ConnectionError` without consuming the queued hang.
    - **Why**: every playback command is preceded by a precondition read (D3, D6). `hangNext` would hang that read, so "exactly one `core.playback.play`" would pass without the play ever being sent, the same flaw `add-tracklist-tools` fixed with `failOn` for `move`.
- **Test helper** (local to `src/tools/playback.test.ts`): `scriptStatus(fake, { state, tlTrack, positionMs, streamTitle })` scripts the four status reads. An answer may be a function, so a test can change the status between polls or after a command.

## Failure modes

Rows P1-P4 reuse the bootstrap client behaviour, as library L1-L4 do, and are tested once per behaviour through a playback tool.

| # | Situation | Outcome |
|---|---|---|
| P1 | Mopidy offline | Every playback tool waits up to 5 s, then returns `isError` with the offline message naming the Mopidy URL. Nothing is sent, because the precondition read fails first |
| P2 | Reconnect during a call | Connection back within 5 s: the call proceeds. Socket closes while a command is pending: "connection lost, outcome unknown", with no resend (`play`, `next` and `previous` are not idempotent). The message tells the agent to check the state, which `playback_get_status` does. Tested with `hangOn` on the command itself |
| P3 | Call timeout | Reads use `callTimeoutMs` and return the bootstrap timeout error. The `play`, `next` and `previous` **commands** use `Math.max(config.callTimeoutMs, 45_000)` through the `call` override (`COMMAND_TIMEOUT_MS`), because Mopidy answers them only after `change_track`, which took 9.5 to 14.1 s for YouTube (Context). 45 s + the 3 s wait (D4) + the reads stays under the usual 60 s MCP request timeout. A command that still times out returns T1 (D11) instead of the generic message: it keeps "may still have been applied", says that streams can take long to resolve so the track may still start, tells the agent to wait a few seconds and call `playback_get_status`, and warns that `playback_play` with the same tlid would restart the track. The command is never resent. The generic message's "check the state before you retry" led agents to retry, which restarts the stream (review of PR #18, finding 1) |
| P4 | Mopidy JSON-RPC error | `isError` `MopidyServerError` with type and detail (library D8). Zod rules out the known `ValidationError`s (`tlid` < 1, non-integer `time_position`) |
| P5 | Unknown URI | Not applicable: no playback tool takes a URI. The counterpart is an unknown tlid: E2, with no play command sent |
| P6 | Backend does not support the operation | Seek in a track without a known duration (live stream, `length: 0` placeholder): U1. Backend reports seek failure: U2. Backend does not pause: U3. Track cannot be played: see P11 and P18 |
| P7 | Empty tracklist | `play`: E1. `next` / `previous`: E5 (nothing is current). `seek`: E8. `pause`: E4 (state is `stopped`). `stop` and `get_status`: normal results |
| P8 | Nothing playing (stopped) | `pause`: E4. `seek`: E8, because Mopidy would otherwise start playback. `next` / `previous`: allowed when a track is selected (the state stays `stopped`), E5 when none is |
| P9 | End or start of the tracklist | `next` with no next tlid: E6. `previous` with no previous tlid: E7. Mopidy's stop-and-clear never happens through a precondition. With repeat on, Mopidy reports a wrap or restart and the tool follows it |
| P10 | Seek past the end | E9 with the duration. Mopidy would have skipped to the next track |
| P11 | Slow start (streams) | D4 waits up to 3 s. A track that plays later than that gives E3, which says it may still be buffering and to check `playback_get_status` first |
| P12 | Empty or partial results | Empty history: empty page, `total: 0`. No current track: status without `track`. No stream title: no `streamTitle` key. `positionMs` null: 0 |
| P13 | Phantom `paused` with no track (another client's `pause` while stopped) | `get_status` shows `paused` without `track`. `play` without `tlid` sends `play`, Mopidy's resume does nothing, and E3 after 3 s names `playback_stop`, which clears it |
| P14 | Concurrent calls and other clients | Each tool's precondition read and its command are separate requests. Another client (a web UI, another MCP session) can change the state in between, for example stopping playback just before `seek`, which Mopidy then turns into a play, or starting another track during the D4 wait, which `playback_play` then reports as a skip. This is not preventable: Mopidy has no transactions. Concurrent tool calls share no state in mopidy-mcp, and the client handles concurrency (bootstrap F6) |
| P15 | A status read fails during the D4 wait | Its typed error (offline, timeout, connection lost) is returned. The command itself was already applied, and the message says to check the state |
| P16 | Unexpected Mopidy value (a new state string, a non-integer position) | Output validation fails, giving the registry's unexpected-error result with details on stderr. Not expected on Mopidy 4 (`validation.PLAYBACK_STATES`, `DurationMs` is an int) |
| P17 | Play of an unplayable track while another plays | Mopidy keeps reporting `playing` with the old tlid and a frozen position. `playback_play` with a tlid compares the current tlid with the one before the command and returns E3 after 3 s, naming `playback_stop` then `playback_play` with another tlid (D3) |
| P18 | Next or previous onto an unplayable track | With nothing playable after (before) it, Mopidy ends `stopped` with no current track: E10 (D6). With a playable track after it, Mopidy skips to that one and the result shows it. When the old track is still current after the wait (slow stream, or repeat wrapping onto the same unplayable track): E11 (D6) |
| P19 | Hidden pending track after a failed play (Context) | Not visible in any getter. `play` without a tlid, `next` and `previous` would start from it; `stop` does not clear it. E3 tells the agent to stop and play by tlid, which replaces it. A precondition check would need a Mopidy API that does not exist |
| P20 | Consume mode on | `play` while playing, `next` while playing and `stop` remove the track that was playing (D9). Each tool returns the status read after the action, so a stop shows no `track`. Not an error. `tracklist_*` tools report the removal as a version step (tracklist D11) |

## Risks / Trade-offs

- **[Precondition reads add requests]** Every control tool except stop makes one extra round trip, and the status read after the action is one more `client.call`. This is accepted: each is a local WebSocket request, and the reads prevent Mopidy's silent misbehaviour (Context).
- **[Slow commands block other calls]** Mopidy serves one request at a time, so while a 14 s YouTube `play` runs, other tools' reads wait behind it and can hit the 15 s call timeout. Only the three commands get the longer timeout (P3); raising it for every request would make a hung Mopidy slow to report everywhere.
- **[3 s wait can be too short]** A stream that takes longer to buffer gives E3 although it starts later. The message says it may still be buffering and to check again. Raising the window would make every truly failed start slower.
- **[Restart of the current track is trusted]** `playback_play` with the current tlid succeeds as soon as that tlid is `playing` (D3). A failed restart would look like success. Not observed, and no reliable signal exists without events.
- **[Race between check and command]** See P14. The worst case is Mopidy's own behaviour, which the check was meant to avoid. It cannot be ruled out without server-side support.
- **[Next/previous refuse at the ends]** An agent that relied on "next at the end stops playback" gets an error that names `playback_stop`. This is deliberate (D6).
- **[Consume removes tracks without a destructive hint]** Hosts will not ask for confirmation before a stop or skip that removes a track under consume. Accepted (D9); the descriptions say it.
- **[History is global and unbounded]** It covers every client of the Mopidy server since it started, which the description says. Pagination bounds each result. The full list (500 entries persisted at most, unbounded in memory) is fetched on each call, as library S4 accepts for library lists.
- **[Stream title untested on a real stream]** The dev server has no radio URI. The behaviour comes from `tags_changed` in Mopidy core and is covered with the fake.
- **[Shared files with `add-tracklist-tools`]** This change adds methods to `playback.ts`, `tracklist.ts` and the fake objects that the tracklist change creates. If those files differ from its D10 at implementation time, task 1.1 stops and the design is updated first.
- **[Mopidy's remove bug]** `tracklist.remove` with empty criteria deletes every other entry (`add-tracklist-tools` R6). No playback tool calls `remove`. The smoke run's clean-up (task 4.2) removes only the tlids it added, through `tracklist_remove`, whose façade guard refuses empty criteria.

## Migration Plan

None. The tools are additive, and no existing tool or input changes.
