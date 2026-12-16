# Design

## Context

Motivation is in proposal.md (Why). Behaviour is in `specs/playback/spec.md`. This document covers how.

**Prerequisite.** `add-library-tools` must be merged first. This design cites its "Shared conventions for later capabilities" by number (S1-S7, in `openspec/changes/add-library-tools/design.md` until archived) and reuses them unchanged:

- S1: wire models in `src/mopidy/models.ts`: `TrackModel`, `TlTrackModel`, `RefModel`
- S2: one façade per controller built on `controller(mopidy, key)` from `src/mopidy/lib.ts`
- S3: `formatTlTrack` / `tlTrackOutput` in `src/tools/format.ts`; time values in whole milliseconds with an `Ms` suffix
- S4: `pageInput`, `pageOutput`, `paginate` in `src/tools/pagination.ts`
- S6: `MopidyUnsupportedError` in `src/mopidy/errors.ts`, plus the `MopidyServerError` detail from D8 of that change
- S7: `respond`, `calls`, `unexpectedCalls`, `failNext`, `hangNext`, `goOffline` on `test/helpers/fake-mopidy.ts`

From `add-server-bootstrap` it reuses:

- `MopidyClient.call` in `src/mopidy/client.ts`: bounded wait, per-call timeout, error mapping
- `toErrorResult` in `src/mopidy/errors.ts`
- `defineTool` / `registerTools` in `src/tools/registry.ts`
- `createFakeClient` in `test/helpers/fake-client.ts` and `connectClient` in `test/helpers/connect.ts`

S5 (URI helpers) is not needed, because no playback tool takes a URI.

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
| `core.tracklist.filter` | `criteria` (required) | `TlTrack[]`; `{tlid: [999]}` gives `[]` |
| `core.tracklist.get_next_tlid` | none | integer or `null` |
| `core.tracklist.get_previous_tlid` | none | integer or `null` |

Mopidy 4's `play` has no `tl_track` param, unlike Mopidy 3 and the mopidy.js `.d.ts`. Params given as an object become keyword arguments, and `{}` means "all defaults" (`_exts/http/jsonrpc.py`; checked with `core.playback.stop` and `{}`). An unexpected keyword is `-32602 Invalid params`.

**Observed behaviour.** These come from real calls on `file:///music` tones and `youtube:video:RUMRPiddoYM`, and from `mopidy/core/_playback.py`, `_history.py`, `_tracklist.py` and `_actor.py` in the container. Every surprising result was re-checked once.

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
  - Unplayable track (`youtube:video:zzzzzzzzzzz`, the YouTube placeholder) played by tlid as the last track: returns after about 1 s. The state stays `stopped` and the current tlid stays the previous one. With a later track present, `play` marks the bad one unplayable and moves on to the next track (from the source: the loop over `next_track`).
- **`pause`**
  - While playing: `paused`, and the position freezes.
  - While already paused: no change.
  - While stopped with no current track: the state becomes `paused` with no track, and `resume` then does nothing (no backend), so the state stays `paused` until `stop`. This was seen twice.
  - While stopped with a current track: `paused` at 0, and `resume` plays from the start.
- **`resume`** only acts when paused. When playing it is a no-op.
- **`stop`**: sets `stopped`. The current track stays selected (`get_current_tlid` still 6) and the position reads 0.
- **`seek`**
  - Empty tracklist: `false`.
  - Stopped with tracks present: Mopidy calls `play()` first, so playback starts. The call returns `false`, yet the pending position is applied (5329 ms right after).
  - Within the track: `true`. While paused: `true`, the position reads the target (12000), and the state stays `paused`.
  - Beyond the length (999999 on a 30 s track): Mopidy calls `next()` and returns `true`. The next track started at 311 ms.
  - Track with `length: null`: `false` (source: `seek` returns `False` when `track.length is None`).
  - A negative position is clamped to 0, and a float or string is a `ValidationError`.
- **`next` / `previous`**
  - Keep the state: playing stays playing, paused stays paused at 0, stopped stays stopped but the selected track changes.
  - With no current track, `next` and `previous` do nothing.
  - `next` at the last track with repeat off: stops and clears the current track (`get_current_tlid` is `null`).
  - `previous` at the first track with repeat off: the same.
  - With repeat on, `get_next_tlid` at the last track gives the first track, and `next` wraps to it. `get_previous_tlid` gives the current track, and `previous` restarts it (1368 then 325 ms).
  - `get_previous_tlid` returns the current track whenever repeat, random or consume is on (`previous_track` in `_tracklist.py`).
  - With no current track, `get_next_tlid` returns the first tlid although `next()` does nothing.
- **Stream title**
  - `null` for `file:` tracks and for the YouTube video.
  - Core sets it from the audio stream's `title` tag only when that tag differs from the current track's name, and resets it on every stream change (`tags_changed` in `_actor.py`). Internet radio is where it is set. It could not be tested here, because the dev server has no radio URI, so the fake covers it.
- **History**
  - `[timestampMs, Ref(type="track")]`, newest first.
  - One entry each time a track starts: `play`, `next`, `previous`, a restart by `play` or `previous`, and a seek past the end. Pause, resume and seek within the track add none.
  - `Ref.name` is `"<artist names joined by ', '> - <track name>"` (`Music in Space (Channel) - Pure Sine Wave A | 440 Hz`). It is just the track name without artists (`tone-440.wav`), and `""` when the track has neither.
  - In memory without limit; 500 entries are persisted when `restore_state` is on. The dev server held 11 entries after these tests. There is no API to clear the history.

### Library constraints (installed versions)

- **`mopidy` 1.3.0**
  - `_createApi` (`node_modules/mopidy/src/mopidy.js`) builds `mopidy.playback.*`, `mopidy.tracklist.*` and `mopidy.history.*` from `core.describe`, with the method names in camelCase. It sends a single object argument as JSON-RPC `params` unchanged, and no `params` for zero arguments.
  - The `.d.ts` is Mopidy 3.0.2:
    - `play({ track?, tlid? })`
    - `filter({ criteria: { [key]: string[] } })`, though `tlid` values are numbers
    - `getHistory(): Promise<{ [index: string]: Ref[] }>`, though the real value is `[number, Ref][]`
    - `getTimePosition(): Promise<number | null>`
    - no `getCurrentTlid`
  - `playback`, `tracklist` and `history` are optional properties of `Mopidy`, which `controller()` handles (`add-library-tools` D9).
- **`zod` 4.6.7**: `z.number().int()` accepts only safe integers. `.min()` / `.max()` give "Too small/Too big" validation messages naming the field path.
- **`vitest` 5.1.2**: `vi.useFakeTimers()` with `vi.advanceTimersByTimeAsync()` drives `setTimeout`-based waits (the bootstrap offline tests already use it).

## Goals / Non-Goals

**Goals:**
- An agent can answer "what is playing?" and do every common transport action in one call each, and see the resulting state in the same result.
- No playback tool lets Mopidy silently do something other than what was asked (see Context: unknown tlid, restart, phantom pause, seek-starts-play, run-off-the-end).

**Non-Goals:**
- Tracking state between calls, or caching, as in the bootstrap non-goal. Every tool reads fresh state.
- Event-driven updates (Wave 5). Short polling after an action stands in for them (D4).
- Detecting which backend plays a track. The rules are backend-agnostic and keyed on what Mopidy reports (state, duration, seek result).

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
| `playback.get_current_tlid` | not exposed: `track.tlid` in `playback_get_status` |
| `playback.set_state` | not exposed: Mopidy's docstring calls it an internal API for Mopidy and extension tests. It "only maintains core's playback state ... It has no effect on the underlying backend or audio layers". Exposing it would let an agent claim `playing` while nothing plays, and play / pause / stop cover every legitimate transition |
| `history.get_history` | exposed via `playback_get_history` |
| `history.get_length` | not exposed: equals `total` of `playback_get_history` |
| `tracklist.get_length`, `tracklist.filter`, `tracklist.get_next_tlid`, `tracklist.get_previous_tlid` | used internally for preconditions (D3, D6). Exposing them is `add-tracklist-tools`' job |

**Eight tools, not fewer.** A single `playback_control({ action })` tool was considered and rejected. Its annotations would have to be the weakest of all actions (`idempotentHint: false` for pause and stop too), its description would mix seven behaviours, and its errors would depend on the action. Separate verbs are what an agent maps "pause the music" to.

**Alternative considered: `playback_resume` as its own tool.** Rejected. It would duplicate `playback_play` without `tlid`, and an agent that calls "resume" while stopped would get a no-op (Mopidy's `resume` only acts when paused), where `playback_play` starts playback.

### D2. Status object and `playback_get_status`

- **Calls**: one `client.call` running `Promise.all` over `getState`, `getCurrentTlTrack`, `getTimePosition` and `getStreamTitle` of `playbackApi` (D10). This is `readStatus(client)` in `src/tools/playback.ts`. It is one bounded call with one timeout, and the four reads go out back to back, so they describe the same moment as closely as the API allows.
- **Output schema**: `playbackStatusOutput` in `src/tools/playback.ts`, the output schema of all eight tools except `playback_get_history`:
  - `state`: `z.enum(["playing", "paused", "stopped"])`, "Playback state."
  - `track`: `tlTrackOutput` (S3), optional. "The current track: playing, paused, or selected while stopped. tlid identifies it in the tracklist."
  - `positionMs`: `z.number().int().nonnegative()`, "Playback position in the current track, in milliseconds." Mopidy's `null` (allowed by the `.d.ts`, not seen on Mopidy 4) becomes `0`.
  - `streamTitle`: `z.string()`, optional. "Title the stream itself reports, such as the current song on an internet radio station. Absent for ordinary tracks."
- `formatStatus(state, tlTrack, position, streamTitle)` is a pure function in the same file. `track` is omitted when the TlTrack is null, and `streamTitle` when it is null or `""`.
- **Hints**: read-only, non-destructive, idempotent. **Input**: `{}`.
- **Description** (draft): "Report what Mopidy is playing: state (playing, paused or stopped), the current track with its tlid and durationMs, positionMs, and streamTitle for streams such as internet radio. Use it before controlling playback, or to check the outcome of a slow start."
- **Alternative considered: separate `playback_get_current_track` and `playback_get_position`.** Rejected: an agent nearly always needs all of them, and four round trips cost more than one result of about 200 bytes.

### D3. `playback_play`

- **Input**: `tlid`, optional `z.number().int().min(1)`. "Tracklist ID (tlid) of the track to play from its start, as shown by playback_get_status or the tracklist. Omit to resume when paused, or to start the current track (or the first one) when stopped."
- **Without `tlid`**:
  1. One `client.call` runs `Promise.all([playback.getState(), tracklist.getLength()])`.
  2. If the length is 0, throw `MopidyStateError` E1 (D11). This is checked before the state, so a phantom `paused` state on an empty tracklist also gets E1.
  3. If the state is `playing`, return `readStatus` with no play command. This avoids Mopidy's restart (Context) and makes the call idempotent in the common case.
  4. Otherwise `playback.play()` (sent as `{}`), then wait for the start (D4) until `state === "playing"`.
- **With `tlid`**:
  1. `tracklist.filter({ tlid: [tlid] })`. If it is empty, throw E2. Without this check Mopidy would play a different track (Context).
  2. `playback.play(tlid)` (sent as `{ tlid }`). This restarts the track if it is already playing, which is the documented meaning of "play this track".
  3. Wait (D4) until `state === "playing" && track?.tlid === tlid`.
- **After the wait** (D4 returns `{ status, done }`):
  - `done`: return `status`.
  - Not done, but `status.state === "playing"`: return `status`. Mopidy skipped an unplayable track, or a slow stream is still loading while the previous track plays. The description tells the agent to compare `track.tlid`.
  - Not done, and not playing: throw E3.
- **Hints**: `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`. With `tlid`, a second call restarts the track.
- **Description** (draft): "Start or resume playback of the tracklist. With tlid, play that tracklist track from its start. Without tlid, resume if paused, start the current or first track if stopped, and do nothing if already playing. Returns the playback status afterwards. Tracks must be in the tracklist first. If a track cannot be played, Mopidy skips ahead to the next playable one, so check track.tlid in the result. Streams can take several seconds to start."

### D4. Waiting for a started or changed track

`waitForStatus(client, isDone)` in `src/tools/playback.ts`:

1. Read `readStatus` once right after the command returns.
2. While `isDone(status)` is false, wait 250 ms (`new Promise((resolve) => setTimeout(resolve, 250))`) and read again, at most 12 more times (3 s in total).
3. Return `{ status, done }` with the last status.

Errors from a read propagate.

- **Why**: on YouTube the state still read `stopped` right after a 9.5 s `play` returned, and became `playing` within about 1 s (Context). Returning the first read would tell the agent that playback failed, and it would retry, which restarts the stream. Mopidy has no "pending track" getter to check instead.
- **Why 3 s / 250 ms**: the observed gap was under 1 s. 3 s leaves margin without making a failed start look hung. 250 ms keeps the extra requests (at most 13 status reads of 4 calls each) small.
- Uses global `setTimeout` rather than `node:timers/promises`, so vitest fake timers drive it.
- `playback_next` / `playback_previous` use it with `track?.tlid === expectedTlid` and return the last status whether or not it is done (D6). `playback_play` uses it as in D3.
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
  - No post-check: stop is the fallback every other error message suggests, and Mopidy's only failure path is a backend `stop()` returning false, which was not observed.
  - Description (draft): "Stop playback. The current track stays selected, so playback_play starts it again from the beginning."

### D6. `playback_next` and `playback_previous`

- **Input** `{}`. **Hints**: not read-only, non-destructive, not idempotent.
- **Steps**:
  1. One `client.call` runs `Promise.all([playback.getCurrentTlTrack(), tracklist.getNextTlid()])` (`getPreviousTlid` for previous).
  2. If the current track is null, throw E5. Mopidy would do nothing, and `get_next_tlid` misleadingly reports the first track (Context).
  3. If the next (previous) tlid is null, throw E6 (E7). Mopidy would stop playback and clear the current track. That is rarely what "next" means, and `playback_stop` exists for it.
  4. Send `next` (`previous`), then `waitForStatus(client, (s) => s.track?.tlid === expectedTlid)`, and return its status whether or not it is done. If Mopidy skipped an unplayable track, the result shows the track that actually plays.
- **Repeat, random and consume** need no special code. Mopidy's `get_next_tlid` / `get_previous_tlid` already apply them: with repeat on, next wraps and previous returns the current track, which restarts it. The tool trusts those answers.
- **Alternative considered: let next/previous run off the end as Mopidy does.** Rejected for the silent clearing of the current track. An agent that wants to stop says so with `playback_stop`.
- **Descriptions** (draft):
  - "Skip to the next track in the tracklist, keeping the playing, paused or stopped state. Respects the tracklist's repeat and random options. Fails instead of stopping when the current track is the last one and repeat is off."
  - "Go back to the previous track in the tracklist, keeping the playing, paused or stopped state. With repeat, random or consume on, Mopidy restarts the current track instead. Fails at the first track when those options are off; use playback_seek with positionMs 0 to restart the track."

### D7. `playback_seek`

- **Input**: `positionMs`, `z.number().int().min(0).max(86_400_000)`. "Position to seek to, in milliseconds from the start of the current track (0 to 86400000, which is 24 h). Must not exceed the track's durationMs." The 24 h cap only bounds the input. The real bound is the track's duration (step 4).
- **Hints**: not read-only, non-destructive, idempotent.
- **Steps**:
  1. One `client.call` runs `Promise.all([getState(), getCurrentTlTrack()])`.
  2. If the state is `stopped` or the TlTrack is null, throw E8. Mopidy would start playback (Context).
  3. If `track.length` is null or `<= 0`, throw U1. Mopidy returns false for null. For a length of 0, as YouTube placeholders have, Mopidy would treat any position above 0 as past the end and skip to the next track.
  4. If `positionMs > length`, throw E9. Mopidy would skip to the next track and report success (Context). `positionMs === length` is allowed and ends the track normally.
  5. Send `seek({ time_position: positionMs })`. If it returns false, throw U2.
  6. Return `readStatus`. Right after a seek, Mopidy returns the target as the position (`_pending_position`) until the audio layer confirms it.
- **Alternative considered: clamp positions past the end to the duration.** Rejected: it would end the track silently. An explicit error with the duration lets the agent decide.
- **Description** (draft): "Seek to positionMs in the current track, while playing or paused. Fails while stopped (use playback_play first), beyond the track's durationMs (use playback_next to skip), or for tracks without a known duration such as live streams."

### D8. `playback_get_history`

- **Name**: `playback_get_history`, in the `playback` toolset.
  - `test/invariants.test.ts` requires every tool name to start with its toolset ("every tool name starts with its toolset (controller)"), so `history_list` would need a `history` toolset. That is a new `--toolsets` value and a `server-runtime` change, for one read-only tool that agents use together with playback.
  - `get_history` mirrors Mopidy's method name, and the verb `get` matches `playback_get_status` and `library_get_images`.
- **Input**: `pageInput({ defaultLimit: 50, maxLimit: 200 })` (S4): `limit`, `offset`.
- **Call**: one `historyApi(mopidy).getHistory()`, then `paginate` (S4) over the full list. `history.get_length` is not called, because `total` comes from the list.
- **Output**: `{ items: { playedAtMs, uri, name? }[], total, nextOffset }`, newest first, as Mopidy orders it.
  - `playedAtMs`: `z.number().int().positive()`. "When the track started playing, in milliseconds since the Unix epoch (UTC)."
  - `uri`: the track URI.
  - `name`: Mopidy's `Ref.name`, omitted when null or `""`. "Artist names and track title as Mopidy recorded them, for example "Artist - Title"."
  - `formatHistoryEntry([timestamp, ref])` is local to `src/tools/playback.ts`. The `type` of the S3 `formatRef` is always `track` here, so it is dropped.
- **Time format**: epoch milliseconds with an `Ms` suffix follows the `server-runtime` requirement "Time values in milliseconds", which `add-library-tools` adds ("every time value in tool input and output ... whole number of milliseconds in a field whose name ends in `Ms`").
  - **Alternative considered: an ISO 8601 `playedAt` string**, which is easier for an LLM to read. Rejected only because it would break that requirement. It is flagged for the lead, and adding a `playedAt` string later would not be breaking.
- **Hints**: read-only, non-destructive, idempotent. No error for an empty history.
- **Description** (draft): "List tracks Mopidy has started playing, newest first, with playedAtMs (Unix epoch milliseconds), uri and name. The history is kept by the Mopidy server since it started (or restored from its saved state) and covers every client, not only this one. Paginated: pass nextOffset as offset for older entries."

### D9. Annotations

- **`destructiveHint: false` for every playback tool**, including `stop` and `next`. None of them deletes or overwrites user data; they change transient playback state that the next call can restore.
- **Consume mode caveat**: with consume on, Mopidy removes a track from the tracklist once it has been played (`_mark_played`), so `next`, `previous` and `play` can shrink the tracklist. That removal is the effect of a mode the user turned on in the tracklist options, which `add-tracklist-tools` owns and annotates. Marking skip as destructive would make hosts ask for confirmation on every "next song".
- **`idempotentHint`**: true for `pause`, `stop` and `seek` (repeating gives the same state). False for `play` (restart with `tlid`), `next` and `previous`.

### D10. Façades (S2) and the shared tracklist façade

- **`src/mopidy/playback.ts`**: `playbackApi(mopidy)`, built on `controller(mopidy, "playback")`:
  - `play(tlid?: number): Promise<void>` sends `{ tlid }` or `{}`.
  - `pause()`, `stop()`, `next()` and `previous()` return `Promise<void>`.
  - `seek(positionMs: number): Promise<boolean>` sends `{ time_position }`.
  - `getState(): Promise<PlaybackStateModel>`.
  - `getCurrentTlTrack(): Promise<TlTrackModel | null>`.
  - `getTimePosition(): Promise<number | null>`.
  - `getStreamTitle(): Promise<string | null>`.
  - `resume`, `set_state` and the other getters are not in the façade, because no tool uses them (D1).
- **`src/mopidy/history.ts`**: `historyApi(mopidy).getHistory(): Promise<HistoryEntryModel[]>`.
- **`src/mopidy/tracklist.ts`**: `tracklistApi(mopidy)` with only:
  - `getLength(): Promise<number>`
  - `filter(criteria: TracklistCriteria): Promise<TlTrackModel[]>`, sending `{ criteria }`. `TracklistCriteria` is `{ tlid?: number[]; uri?: string[] }`, exported from the same file.
  - `getNextTlid(): Promise<number | null>`
  - `getPreviousTlid(): Promise<number | null>`
- **Shared file rule**: `add-tracklist-tools` (speccing in parallel) owns this controller and will extend the same file. Whichever change is implemented first creates `src/mopidy/tracklist.ts`. The other adds only its missing methods and keeps these four names and signatures, so neither change renames the other's methods. `fake.tracklist` (S7) follows the same rule. Flagged for the lead.
- **Why façades rather than `mopidy.playback` in the tool**: the reasons are those of `add-library-tools` D9. The mopidy.js types are wrong for Mopidy 4 here too (`play`'s `track` param, string criteria, the history shape), and the casts stay in `src/mopidy/`.

### D11. Errors

**New: `MopidyStateError(operation: string, reason: string, nextStep: string)`** in `src/mopidy/errors.ts`, extending `MopidyError`, so `registry.ts` maps it with no change.

- Message: `Cannot <operation>: <reason>. <nextStep>`.
- It is for requests that Mopidy is reachable for, but that the current playback or tracklist state does not allow.
- **Why not `MopidyUnsupportedError`**: S6 restricts that class to "no backend in scope supports this". "The tracklist is empty" is not a backend limitation, and its message begins "Mopidy cannot ...", which would blame Mopidy. Flagged for the lead: `add-tracklist-tools` may reuse it, for example for unknown tlids in remove or move.

Messages. Tool names come from this change or from `library_search`. Tracklist tools are named generically, because their names are not fixed yet:

| Id | Class | operation | reason | nextStep |
|---|---|---|---|---|
| E1 | State | `play` | `the tracklist is empty` | `Add tracks to the tracklist first (for example URIs from library_search), then call playback_play again.` |
| E2 | State | `play tlid <n>` | `no track with this tlid is in the tracklist` | `Tlids change when tracks are removed and added again; get the current tlids from the tracklist or playback_get_status, then retry.` |
| E3 | State | `start playback` | `Mopidy is still <state> 3 s after the play command; the track may be unplayable on its backend, or still buffering` | `Call playback_get_status in a few seconds; if it is still not playing, check the Mopidy log or play another track.` |
| E4 | State | `pause` | `playback is stopped` | `Start playback with playback_play first.` |
| E5 | State | `skip to the next track` / `go back to the previous track` | `no track is playing, paused or selected` | `Start playback with playback_play first.` |
| E6 | State | `skip to the next track` | `there is no next track, because the current track is the last one to play and repeat is off` | `Turn on repeat in the tracklist options, play a specific track with playback_play and its tlid, or stop with playback_stop.` |
| E7 | State | `go back to the previous track` | `there is no previous track, because the current track is the first one and repeat, random and consume are off` | `Use playback_seek with positionMs 0 to restart the current track, or playback_play with a tlid.` |
| E8 | State | `seek` | `no track is playing or paused` | `Start playback with playback_play, then seek.` |
| E9 | State | `seek to <positionMs> ms` | `the current track is <length> ms long` | `Pass a positionMs from 0 to <length>, or use playback_next to skip the track.` |
| U1 | Unsupported | `seek in <uri>` | `the track has no known duration, as with live streams` | `Use playback_next or playback_play to change tracks instead.` |
| U2 | Unsupported | `seek in <uri>` | `its backend reported that the seek failed` | `Retry once; if it fails again, restart the track with playback_play and its tlid.` |
| U3 | Unsupported | `pause <uri>` | `its backend did not pause it (playback is still <state>)` | `Use playback_stop instead.` |

Tests assert the phrases the scenarios name ("tracklist is empty", "999", "not in the tracklist", "playback_stop", ...), not whole strings.

### D12. No new dependency, no registry change

The wait in D4 is a `setTimeout` loop, and pagination and formatting are S3/S4. `registry.ts` already maps every `MopidyError` subclass. `src/server.ts` adds `playbackTools` to `ALL_TOOLS`.

## Additions to the shared conventions (flag for the lead)

These extend the S-files of `add-library-tools` instead of creating parallel ones:

- **S1 `src/mopidy/models.ts`**:
  - `PlaybackStateModel = "playing" | "paused" | "stopped"`
  - `HistoryEntryModel = readonly [timestampMs: number, ref: RefModel]`
- **S2**:
  - `src/mopidy/playback.ts` and `src/mopidy/history.ts`
  - `src/mopidy/tracklist.ts` with `getLength`, `filter`, `getNextTlid` and `getPreviousTlid`, shared with `add-tracklist-tools` (D10)
- **S6 `src/mopidy/errors.ts`**: `MopidyStateError` (D11).
- **S7 `test/helpers/fake-mopidy.ts`**:
  - `fake.playback` with `play`, `pause`, `stop`, `next`, `previous`, `seek`, `getState`, `getCurrentTlTrack`, `getTimePosition`, `getStreamTitle`
  - `fake.tracklist` with `getLength`, `filter`, `getNextTlid`, `getPreviousTlid`
  - `fake.history` with `getHistory`

  Each method routes through `invoke` under its Mopidy name (`core.playback.play`, ...) and records its params, so scripting and `unexpectedCalls` work as S7 describes.
- **Test helper** (local to `src/tools/playback.test.ts`): `scriptStatus(fake, { state, tlTrack, positionMs, streamTitle })` scripts the four status reads. An answer may be a function, so a test can change the status between polls.

## Failure modes

Rows P1-P4 reuse the bootstrap client behaviour, as `add-library-tools` L1-L4 do, and are tested once per behaviour through a playback tool.

| # | Situation | Outcome |
|---|---|---|
| P1 | Mopidy offline | Every playback tool waits up to 5 s, then returns `isError` with the offline message naming the Mopidy URL. Nothing is sent, because the precondition read fails first |
| P2 | Reconnect during a call | Connection back within 5 s: the call proceeds. Socket closes while a command is pending: "connection lost, outcome unknown", with no resend (`play`, `next` and `previous` are not idempotent). The message tells the agent to check the state, which `playback_get_status` does |
| P3 | Call timeout | `isError` timeout after `callTimeoutMs` with "may still have been applied". YouTube `play` blocked for 9.5 s on the dev server, under the 15 s default. With a lower `--call-timeout-ms`, slow starts time out but still start |
| P4 | Mopidy JSON-RPC error | `isError` `MopidyServerError` with type and detail (`add-library-tools` D8). Zod rules out the known `ValidationError`s (`tlid` < 1, non-integer `time_position`) |
| P5 | Unknown URI | Not applicable: no playback tool takes a URI. The counterpart is an unknown tlid: E2, with no play command sent |
| P6 | Backend does not support the operation | Seek in a track without a known duration (live stream, `length: 0` placeholder): U1. Backend reports seek failure: U2. Backend does not pause: U3. Track cannot be played: Mopidy skips to the next playable track (the result shows it), or nothing starts (E3 after 3 s) |
| P7 | Empty tracklist | `play`: E1. `next` / `previous`: E5 (nothing is current). `seek`: E8. `pause`: E4 (state is `stopped`). `stop` and `get_status`: normal results |
| P8 | Nothing playing (stopped) | `pause`: E4. `seek`: E8, because Mopidy would otherwise start playback. `next` / `previous`: allowed when a track is selected (the state stays `stopped`), E5 when none is |
| P9 | End or start of the tracklist | `next` with no next tlid: E6. `previous` with no previous tlid: E7. Mopidy's stop-and-clear never happens. With repeat on, Mopidy reports a wrap or restart and the tool follows it |
| P10 | Seek past the end | E9 with the duration. Mopidy would have skipped to the next track |
| P11 | Slow start (streams) | D4 waits up to 3 s for `playing`. A track that plays later than that gives E3, telling the agent to check again |
| P12 | Empty or partial results | Empty history: empty page, `total: 0`. No current track: status without `track`. No stream title: no `streamTitle` key. `positionMs` null: 0 |
| P13 | Phantom `paused` with no track (caused by another client's `pause` while stopped) | `get_status` shows `paused` without `track`. `play` without `tlid` sends `play`, Mopidy's resume does nothing, and E3 suggests checking again. `playback_stop` clears it |
| P14 | Concurrent calls and other clients | Each tool's precondition read and its command are separate requests. Another client (a web UI, another MCP session) can change the state in between, for example stopping playback just before `seek`, which Mopidy then turns into a play. This is not preventable: Mopidy has no transactions. Concurrent tool calls share no state in mopidy-mcp, and the client handles concurrency (bootstrap F6) |
| P15 | A status read fails during the D4 wait | Its typed error (offline, timeout, connection lost) is returned. The command itself was already applied, and the message says to check the state |
| P16 | Unexpected Mopidy value (a new state string, a non-integer position) | Output validation fails, giving the registry's unexpected-error result with details on stderr. Not expected on Mopidy 4 (`validation.PLAYBACK_STATES`, `DurationMs` is an int) |

## Risks / Trade-offs

- **[Precondition reads add requests]** Every control tool except stop makes one extra round trip, and the status read after the action is one more `client.call`. This is accepted: each is a local WebSocket request, and the reads prevent Mopidy's silent misbehaviour (Context).
- **[3 s wait can be too short]** A stream that takes longer to buffer gives E3 although it starts later. The message says it may still be buffering and to check again. Raising the window would make every truly failed start slower.
- **[Race between check and command]** See P14. The worst case is Mopidy's own behaviour, which the check was meant to avoid. It cannot be ruled out without server-side support.
- **[Next/previous refuse at the ends]** An agent that relied on "next at the end stops playback" gets an error that names `playback_stop`. This is deliberate (D6).
- **[History is global and unbounded]** It covers every client of the Mopidy server since it started, which the description says. Pagination bounds each result. The full list (500 entries persisted at most, unbounded in memory) is fetched on each call, as S4 accepts for library lists.
- **[Stream title untested on a real stream]** The dev server has no radio URI. The behaviour comes from `tags_changed` in Mopidy core and is covered with the fake.
- **[Shared tracklist façade]** If `add-tracklist-tools` chooses different method names, one change has to adapt. D10 fixes the four names used here so the lead can align both changes before implementation.

## Migration Plan

None. The tools are additive, and no existing tool or input changes.
