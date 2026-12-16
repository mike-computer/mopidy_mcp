# Design

## Context

Motivation is in proposal.md (Why). Behaviour is in `specs/tracklist/spec.md`. This document covers how.

**Depends on `add-library-tools`.** Everything below cites that change's design by its numbers. Its "Shared conventions for later capabilities" are S1-S7, and its decisions are D6 (scheme check) and D8 (server error detail). To keep the two apart, this document writes them as "library S3" or "library D8". This change reuses those pieces at their locations and adds to their files only where D10 says so.

Existing code this builds on:
- From `add-server-bootstrap`:
  - `MopidyClient.call(fn)` in `src/mopidy/client.ts` (bounded wait, timeout, error mapping; never retries)
  - `toErrorResult()` in `src/mopidy/errors.ts`
  - `defineTool` / `registerTools` in `src/tools/registry.ts`, which maps every `MopidyError` subclass to an `isError` result and every other exception to the generic unexpected-error result
- From `add-library-tools`:
  - `TlTrackModel` (library S1)
  - `controller()` and the façade pattern (library S2)
  - `formatTlTrack` / `tlTrackOutput` (library S3)
  - `pageInput` / `pageOutput` (library S4)
  - `urisField` / `assertSchemesEnabled` (library S5)
  - `MopidyUnknownUriError` and the `MopidyServerError` detail `"<type>: <message>"` (library S6 and D8)
  - the strict fake with `respond`, `calls` and `unexpectedCalls` (library S7)

### Evidence from the dev server (Mopidy 4.0.5)

`core.describe` for the tracklist controller, plus the one playback method this change uses:

| Method | Params (name, default) | Returns (observed) |
|---|---|---|
| `core.tracklist.add` | `tracks` = null, `at_position` = null, `uris` = null | `TlTrack[]` (the new entries) |
| `core.tracklist.remove` | `criteria` (required) | `TlTrack[]` (see the remove bug below) |
| `core.tracklist.clear` | none | `null` |
| `core.tracklist.move` | `start`, `end`, `to_position` (all required) | `null` |
| `core.tracklist.shuffle` | `start` = null, `end` = null | `null` |
| `core.tracklist.slice` | `start`, `end` (required) | `TlTrack[]` |
| `core.tracklist.filter` | `criteria` (required) | `TlTrack[]` |
| `core.tracklist.index` | `tl_track` = null, `tlid` = null | `int \| null` |
| `core.tracklist.get_tl_tracks` / `get_tracks` | none | `TlTrack[]` / `Track[]` (whole list) |
| `core.tracklist.get_length` / `get_version` | none | `int` |
| `core.tracklist.get_eot_tlid` / `get_next_tlid` / `get_previous_tlid` | none | `int \| null` |
| `core.tracklist.eot_track` / `next_track` / `previous_track` | `tl_track` | `TlTrack \| null` (all `@deprecated` in the source) |
| `core.tracklist.get_{random,repeat,single,consume}` | none | `bool` |
| `core.tracklist.set_{random,repeat,single,consume}` | `value` | `null` |
| `core.playback.get_current_tlid` | none | `int \| null` |

The behaviour below was observed with real calls on `localhost:6680` and confirmed in `mopidy/core/_tracklist.py`, `_playback.py` and `_validation.py` read in the container. `R1`-`R12` are referenced from the decisions and the failure-mode table.

- **R1 add, unknown scheme**: `add({uris: ["spotify:track:abc"]})` returns `[]` and leaves the version unchanged. Core's library lookup maps an unhandled scheme to `[]`.
- **R2 add, enabled scheme but missing item**: the backend's placeholder track is added like any other track.
  - `file:///music/missing.wav` became `TlTrack(tlid 4, Track(uri, name="missing.wav", length=null))`.
  - `youtube:video:zzzzzzzzzzz` became the YouTube placeholder that library D4 describes (`name=null`, album `YouTube Playlist`, `length=0`).
  - Each placeholder bumps the version. Rendered with `formatTlTrack`, they are `{ tlid, uri, name }` and `{ tlid, uri, album: "YouTube Playlist" }`.
- **R3 add, position**:
  - `at_position: 999` on a 3-entry list appended the track (Python `list.insert` clamps).
  - `at_position` is checked only by `check_integer(at_position or 0)` with no minimum. A negative value would insert counted from the end (Python semantics, from source; not sent live, because zod rejects it, D4).
  - `at_position: "a"` is `ValidationError: Expected an integer, not 'a'`.
- **R4 add, other inputs**:
  - `uris: ["notauri"]` is `ValidationError: Expected a list of URIs, not 'notauri'`.
  - `{}` is `ValueError: Exactly one of "tracks" or "uris" must be set`.
  - `uris: []` returns `[]`.
  - Duplicates in `uris` are each added: core loops over `uris` and extends the list by `track_map[uri]` for each one.
  - Past `core/max_tracklist_length` (default 10000, `mopidy/_app/default.conf`), core raises `TracklistFull("Tracklist may contain at most 10000 tracks.")` from inside its loop. Tracks added before the limit stay in the list, without a version bump. This comes from the source; it was not reproduced live.
- **R5 remove**:
  - `criteria` keys are `tlid`, `uri`, `name`, `genre`, `comment`, `musicbrainz_id` (`TracklistField`). An entry matches when every given key matches one of its values.
  - `tlid` values must be ints: `{tlid: ["2"]}` is `ValidationError: Expected a list of int, not ['2']`.
  - An unknown key is `ValidationError: Expected query field to be one of ('musicbrainz_id', 'genre', 'name', 'comment', 'uri'), not 'artist'`.
  - `{tlid: [9999]}` returns `[]` **and still bumps the version**: `remove` calls `_increase_version()` unconditionally.
  - It returns the removed `TlTrack`s.
- **R6 remove with empty criteria is broken** (observed live by accident; it removed another client's entry, which was then restored):
  - `filter({tlid: []})` pops `tlid` and is left with no criteria, so it returns `self._tl_tracks` itself, not a copy.
  - `remove` then deletes from that same list while iterating over it. It removes every other entry (positions 0, 2, 4, ... of the original list) and returns the entries that remain.
  - Concretely, `remove({criteria: {tlid: []}})` on tlids `[2, 3]` removed tlid 2 and returned `[TlTrack(3)]`, which was still queued.
  - `remove({criteria: {}})` takes the same path. The tool must never send empty criteria (D5).
- **R7 clear**: returns `null` and bumps the version even when the list is already empty. Because `playback._on_tracklist_change()` runs on every version bump, an empty tracklist makes playback `stop()` and forget the current track.
- **R8 move**:
  - Takes the slice `[start:end]` out of the list and inserts it at `to_position` of the shortened list. Python `insert` clamps, so the first moved entry ends at `min(to_position, length - count)`.
  - `start == end` is silently widened to `end + 1`, which moves one entry.
  - Bad ranges are rejected as `AssertionError` before any change, and the version is unchanged (13 before and after):
    - `start >= end`: `start must be smaller than end`
    - `start < 0`: `start must be at least zero`
    - `end > length`: `end can not be larger than tracklist length`
    - `to_position < 0`: `to_position must be at least zero`
    - `to_position > length`: `to_position can not be larger than tracklist length`
- **R9 shuffle**:
  - Shuffles `[start:end]`, where `null` means the list boundary.
  - The range is checked only when given: `start >= end` (both given), `start < 0` and `end > length` are `AssertionError`s with the same texts as R8, again with no change.
  - It bumps the version even for an empty or one-entry range.
- **R10 slice and index**:
  - `slice({start: 50, end: 100})` on a 3-entry list returns `[]`; there is no validation.
  - `index()` without arguments returns the current entry's position, or `null`.
  - `index({tlid: 9999})` returns `null`; `index({tlid: 0})` is `ValidationError: Expected number larger or equal to 1, not 0`.
- **R11 version**:
  - An integer, starting at 0 when Mopidy starts and never reset while it runs. Every add that adds something, every remove, clear, move and shuffle increments it.
  - An add that adds nothing and every option setter leave it unchanged: `set_consume(false)` on `false` kept version 17.
  - It is not an etag. Two clients can each read version N and both mutate.
- **R12 options**:
  - The setters take `value` and reject non-booleans: `ValidationError: Expected a boolean, not 'yes'`.
  - `set_random(true)` always re-shuffles Mopidy's internal random order, **even when random is already on**, so the next random track changes.
  - `consume` removes each played track. Removing the current entry makes playback forget its current track (`_on_tracklist_change`).
- **Current and next**:
  - `get_eot_tlid` is the entry played when the current track ends; it honours `single` (null when single and not repeat).
  - `get_next_tlid` is what `playback.next` would play.
  - `get_previous_tlid` returns the current entry when repeat, random or consume is on.
  - With nothing current, eot and next are the first entry (or a random one).
- **Size**:
  - A raw `TlTrack` is about 360 bytes for a local file and 710 bytes for a YouTube video.
  - A 10,000-entry tracklist is therefore 3.5-7 MB per `get_tl_tracks` call.
  - The compact rendering of a 50-entry page is a few KB.
- **Shared server**: other agents changed this tracklist between my calls (versions 3 to 17 in a few minutes), so the concurrent-change rows in the failure-mode table are the normal case, not an edge case.

### Library constraints (installed versions)

- **`mopidy` 1.3.0** (`node_modules/mopidy/src/mopidy.d.ts`, `src/mopidy.js`):
  - `mopidy.tracklist` is `TracklistController | undefined`, and so is `mopidy.playback`.
  - The `.d.ts` declares `add({ tracks?, at_position?, uris? })`, `remove({ criteria: { [key: string]: string[] } })`, `clear()`, `move({ start, end, to_position })`, `shuffle({ start?, end? })`, `slice({ start, end })`, `index({ tl_track?, tlid? })`, `getLength()`, `getVersion()`, `getEotTlid()`, and `get`/`set` for `Random`, `Repeat`, `Single` and `Consume` (`setX({ value })`).
  - `remove` types the criteria values as `string[]`, but Mopidy requires ints for `tlid` (R5); the façade casts.
  - `playback.getCurrentTlid` is missing from the `.d.ts`. mopidy.js builds its API from `core.describe` at runtime (`_createApi`, `snakeToCamel`), so `core.playback.get_current_tlid` is callable as `mopidy.playback.getCurrentTlid()`; the façade casts.
  - Calling a method with no argument sends no `params`; with one object, it sends that object as named params.
- **`@modelcontextprotocol/server` 2.5.0**: input validation failures become `isError` results before the handler runs (library design, constraints). Its typings carry no documentation for the hint fields, so the hint meanings in D2 follow the MCP specification's `ToolAnnotations`.
- **`zod` 4.6.7**: `refine` on the input object keeps the `ZodObject` type `defineTool` needs (library constraints).

## Goals / Non-Goals

**Goals:**
- Seven tools that cover the queue end to end, with outputs that carry the state an agent needs for its next call (positions, tlids, current entry, version).
- Honest hints, and no request that triggers a known Mopidy misbehaviour (R6, R12).

**Non-Goals:**
- An atomic compare-and-set. Mopidy cannot do one (R11); D8 narrows the window but cannot close it.
- Caching any tracklist state (bootstrap non-goal).
- Detecting placeholder entries (library non-goal; no backend-agnostic signal).

## Decisions

### D1. Tool surface

| Mopidy method | Status |
|---|---|
| `tracklist.add` (`uris`, `at_position`) | exposed via `tracklist_add` |
| `tracklist.add` (`tracks`) | not exposed: deprecated in Mopidy 4 (source emits a `DeprecationWarning`); `uris` covers it |
| `tracklist.remove` (`tlid`, `uri` criteria) | exposed via `tracklist_remove` |
| `tracklist.remove` (`name`, `genre`, `comment`, `musicbrainz_id` criteria) | not exposed: exact-string matches on fields the compact output does not show (`comment` holds the YouTube video id) or that are often null; tlids and URIs cover removal. Can be added later as optional fields |
| `tracklist.clear` | exposed via `tracklist_clear` |
| `tracklist.move` | exposed via `tracklist_move` |
| `tracklist.shuffle` | exposed via `tracklist_shuffle` |
| `tracklist.slice` | used by `tracklist_list` for each page (D3) |
| `tracklist.get_length` | used by `tracklist_list` (`total`), `tracklist_add` (`length`), and the range checks of `tracklist_move`, `tracklist_shuffle` and `tracklist_clear` |
| `tracklist.get_version` | reported by every tool; checked for `expectedVersion` (D8) |
| `tracklist.index` | used by `tracklist_list` (current position) and `tracklist_add` (position of the first new entry) |
| `tracklist.get_eot_tlid` | exposed as `nextTlid` in `tracklist_list` |
| `tracklist.get_next_tlid` | not exposed: it is what `playback_next` would play, which differs from `nextTlid` only in single mode; it belongs with the playback tools and can be added there later |
| `tracklist.get_previous_tlid` | not exposed: previous-track navigation is a playback action (`add-playback-tools`), and with repeat, random or consume Mopidy returns the current entry, which is misleading in a listing |
| `tracklist.get_tl_tracks` | not exposed: returns the whole list, up to 10,000 entries and several MB (Context, Size); `slice` serves pages |
| `tracklist.get_tracks` | not exposed: same as `get_tl_tracks` without tlids |
| `tracklist.filter` | not exposed: removal by URI covers its main use ("remove every copy of X"). Finding the position of a URI in a long tracklist would be a later optional `uri` input on `tracklist_list`, not a breaking change |
| `tracklist.eot_track`, `next_track`, `previous_track` | not exposed: deprecated in Mopidy 4 in favour of the `get_*_tlid` methods |
| `tracklist.get_{random,repeat,single,consume}` | exposed via `tracklist_list` (`options`) and in the `tracklist_set_options` result |
| `tracklist.set_{random,repeat,single,consume}` | exposed via `tracklist_set_options` |
| `playback.get_current_tlid` | used by `tracklist_list` (`current.tlid`); the playback toolset itself belongs to `add-playback-tools` |
| `core.get_uri_schemes` | used by `assertSchemesEnabled` (library S5) when an add adds nothing |

**Why the options live in `tracklist_list` rather than a getter tool**: an agent reading the queue wants to know whether it repeats or shuffles, and `nextTlid` depends on those options. A separate `tracklist_get_options` would be called alongside `tracklist_list` almost every time. Read-only mode still sees the options, because `tracklist_list` is read-only. The alternative, a single `tracklist_options` tool that reads when called without input, was rejected because it could not be read-only and so would be hidden in read-only mode.

### D2. Hints

The MCP specification defines the hints as follows:
- `destructiveHint` true: the tool may perform destructive updates; false means only additive ones.
- `idempotentHint` true: repeated calls with the same arguments have no additional effect.

The version counter (R11) is bookkeeping, not tracklist content, so it is ignored for idempotence.

| Tool | read-only | destructive | idempotent | Reason |
|---|---|---|---|---|
| `tracklist_list` | true | false | true | reads only |
| `tracklist_add` | false | false | false | additive; every call adds new entries with new tlids |
| `tracklist_remove` | false | true | true | deletes entries. A second call with the same tlids finds nothing: tlids are never reused while Mopidy runs, and the second call fails as not-in-tracklist without changing anything. By URI, a second call removes only entries added in between, which is new state, not an effect of the repeat |
| `tracklist_clear` | false | true | true | deletes everything; clearing an empty list changes nothing (playback is already stopped) |
| `tracklist_move` | false | false | false | reorders without losing anything (an inverse move restores the order), but a second identical call moves different entries |
| `tracklist_shuffle` | false | true | false | the previous order is lost and cannot be restored; every call gives a new order |
| `tracklist_set_options` | false | false | true | a flag that can be set back. Only differing options are sent (D9), so a repeat call sends nothing. `consume: true` later removes played tracks; the description says so, but the call itself destroys nothing |

Alternative considered: `tracklist_shuffle` with `destructiveHint: false`, since no entry is deleted. Rejected: hosts use the hint to ask for confirmation, and a carefully ordered queue that is shuffled cannot be rebuilt by the agent.

### D3. `tracklist_list`

- **Input**: `limit` (default 50, max 200) and `offset` from `pageInput` (library S4).
- **Calls**: one `client.call` that sends these in parallel (`Promise.all`):
  - `slice({ start: offset, end: offset + limit })`
  - `getLength()`
  - `getVersion()`
  - `index({})` (current position, R10)
  - `playbackApi.getCurrentTlid()`
  - `getEotTlid()`
  - `getOptions()` (four getters)
- **Output**:
  ```
  {
    items: { position, tlid, uri, name?, artists?, album?, durationMs?, date?, trackNo? }[],
    total, nextOffset,
    version,
    current: { tlid, position } | null,
    nextTlid: number | null,
    options: { random, repeat, single, consume }
  }
  ```
  - Each item is `{ position: offset + i, ...formatTlTrack(tlTrack) }`. The output schema is `tlTrackOutput.extend({ position })`, defined in `src/tools/tracklist.ts` as `tracklistEntryOutput`.
  - `total` and `nextOffset` come from `pageOutput`. `nextOffset` is computed by `pageNextOffset(total, { limit, offset })` (D10).
  - `current` is non-null only when Mopidy reports both a current tlid and its position.
- **Why server-side `slice` rather than `paginate` over `get_tl_tracks`**: library S4 slices locally because the library has no paging. The tracklist does, and it can hold 10,000 entries of up to 0.7 KB each, so local slicing would move megabytes per page.
- **Alternative considered**: putting `current: true` on the matching item instead of a top-level `current`. Rejected: when the current entry is on another page the agent still needs its position, to page to it or to shuffle "after the current track".
- **Consistency**: the parallel requests are not atomic. A concurrent change can make `total` and `items` disagree by a few entries. The agent sees `version` and can re-list. Accepted (R11 makes this unavoidable).
- **Description** (draft): "List the Mopidy tracklist (the play queue) one page at a time. Each entry has its position (0 = first) and tlid; use tlids with tracklist_remove and positions with tracklist_move and tracklist_shuffle. Also returns the current entry, nextTlid (the entry that plays when the current track ends; null if playback will stop), the random/repeat/single/consume options, and the tracklist version, which changes whenever any client edits the tracklist. Pass nextOffset as offset for the next page."

### D4. `tracklist_add`

- **Input**:
  - `uris`: `urisField(description, 50)` (library S5). Description: "Track, album, playlist or other URIs from library_search, library_browse or library_lookup. An album or playlist URI adds all its tracks in order. A URI listed twice is added twice."
  - `position` (optional, `z.number().int().min(0)`): "Position to insert the first track at (0 = top of the tracklist). A position past the end appends. Omit to append."
  - `expectedVersion` (optional, D8).
- **Calls**:
  1. The version check, only if `expectedVersion` is given (D8).
  2. `add({ uris, at_position })` in its own `client.call`. `at_position` is included only when `position` is given, never as `null`.
  3. If the result is `[]`: call `assertSchemesEnabled(client, uris)`, then throw `MopidyUnknownUriError(uris)` (the library S5 usage rule).
  4. Otherwise, one `client.call` with `index({ tlid: first.tlid })`, `getLength()` and `getVersion()` in parallel.
- **Output**: `{ added: TlTrack[] (formatTlTrack, first 50), addedCount, position: number | null, length, version }`.
  - `position` is null only if the first new entry was removed before the follow-up request.
  - `added` is capped at 50 because 50 album URIs can add hundreds of entries. `addedCount` gives the full count, and the description points to `tracklist_list`.
- **No `notFound` for partial results**: the result tracks cannot be mapped back to input URIs, because a playlist URI yields tracks with other URIs.
  - Alternative considered: run `library.lookup` first to compute `notFound`, then add. Rejected: it doubles the backend lookups (slow for YouTube, and both count against the call timeout), and placeholders (R2) would still count as found.
  - The description tells the agent to compare `addedCount` with what it expected.
- **TracklistFull (R4)**: catch a `MopidyServerError` whose `mopidyMessage` starts with `TracklistFull:` (library D8 builds the detail as `<type>: <message>`). Rethrow it as `MopidyUnsupportedError` (library S6):
  - operation: `add <n> URIs to the tracklist`
  - reason: `the tracklist is full (Mopidy's core/max_tracklist_length); some of the tracks may have been added`
  - next step: `Remove entries with tracklist_remove or tracklist_clear, then call tracklist_list and retry.`
- **Not idempotent**: a retry after a timeout adds the tracks again. The shared timeout message already says to check the state first.
- **Description** (draft): "Add tracks to the Mopidy tracklist (the play queue) by URI: at the end, or at position (0 = top). Album and playlist URIs add all their tracks. Returns the new entries (up to 50) with their tlids, how many were added, where the first one landed, and the new tracklist version. Adding does not start playback; use the playback tools for that. An added entry without a duration may not exist on the backend (or is a stream) and may fail to play. With position, pass expectedVersion from tracklist_list to fail instead of inserting at a stale position."

### D5. `tracklist_remove`

- **Input**:
  - `tlids` (optional): `z.array(z.number().int().min(1)).min(1).max(200)`. Description: "Tracklist IDs (tlid) of the entries to remove, from tracklist_list."
  - `uris` (optional): `urisField(description, 50)`. Description: "Remove every entry with one of these track URIs."
  - A `refine` requires exactly one of the two, with the message "Provide exactly one of tlids or uris." The tool description says so too.
- **Calls**: one `client.call` for `remove({ criteria: { tlid: tlids } })` or `remove({ criteria: { uri: uris } })`, then one `client.call` for `getVersion()`.
- **Empty-criteria guard (R6)**: the zod `min(1)` and the refine rule out empty criteria. As a second line of defence, the façade's `remove` throws a plain `Error` before sending when the criteria has no non-empty list. A test asserts that `tlids: []` sends nothing.
- **Output**: `{ removed: TlTrack[] (first 50), removedCount, notFound: (number | string)[], version }`. `notFound` lists the input tlids or URIs, in input order, with no removed entry carrying that tlid or `track.uri`. In this case, the result can be mapped back: Mopidy matches `track.uri` exactly.
- **Nothing removed**: throw `MopidyNotInTracklistError` (D10), whose message says the entry may already have been removed and suggests `tracklist_list`.
  - Alternative considered: success with `removedCount: 0`. Rejected: an agent removing what is not there usually holds stale tlids, and an error makes it re-list. A retry after a timeout also gets this error, and its wording ("may already have been removed") covers that case.
  - Mopidy has still bumped the version (R5). That is harmless.
- **Description** (draft): "Remove entries from the Mopidy tracklist, either by tlid (from tracklist_list) or every entry with one of the given track URIs. Provide exactly one of tlids or uris. Returns the removed entries (up to 50), their count, the tlids or URIs that matched nothing, and the new version. Removing the entry that is playing leaves no current entry; use the playback tools to start another."

### D6. `tracklist_clear`

- **Input**: none (`z.object({})`).
- **Calls**, each in its own `client.call`: `getLength()`, then `clear()`, then `getVersion()`.
- **Output**: `{ removedCount, version }`. `removedCount` is the length read just before clearing, so a concurrent add in between is cleared without being counted. Accepted; the field description says "entries in the tracklist just before clearing".
- **Empty tracklist**: succeeds with `removedCount: 0`. Clearing an empty list is not a mistake worth an error, and this keeps the tool idempotent.
- **Description** (draft): "Remove every entry from the Mopidy tracklist. This also stops playback. Returns how many entries were removed and the new version. To remove only some entries, use tracklist_remove."

### D7. `tracklist_move` and `tracklist_shuffle`

Both address entries by position, because Mopidy's `move` and `shuffle` take positions.

- **`tracklist_move` input**: `fromPosition` (int ≥ 0), `count` (int ≥ 1, default 1) and `toPosition` (int ≥ 0), plus `expectedVersion` (D8).
  - Descriptions: "Position of the first entry to move (0 = top)", "Number of consecutive entries to move", and "Position the first moved entry should end up at; a value past the end moves the entries to the end".
  - **Alternative considered**: Mopidy's `start` / `end` / `to_position`. Rejected: an exclusive `end` is easy to get wrong, and `start == end` silently moves one entry (R8). `count ≥ 1` makes that case impossible.
  - **Alternative considered**: moving by tlid. Rejected for now: Mopidy moves only contiguous position ranges, so a tlid list would need several moves and could not be atomic. `expectedVersion` addresses the stale-position risk instead.
- **`tracklist_shuffle` input**: `fromPosition` (int ≥ 0, default 0), `count` (optional int ≥ 1) and `expectedVersion` (D8).
  - Descriptions: "Position of the first entry to shuffle (0 = top); to keep the playing track and everything before it, use the current position + 1", and "Number of entries to shuffle; omit to shuffle to the end".
- **Range check**: Mopidy's `AssertionError` texts use its own parameter names and do not say what to do next. Both tools therefore read `getLength()` (and the version, for D8) in one `client.call` first, and validate:
  - `length == 0`: `MopidyTracklistRangeError` (D10) with the problem `the tracklist is empty`. This applies to both tools.
  - move: `fromPosition + count > length` (problem: `fromPosition <f> with count <c> reaches past the last entry`) or `toPosition > length` (problem: `toPosition <t> is past the end`).
  - shuffle: `fromPosition >= length` or `fromPosition + count > length`.
  - These checks match Mopidy's own (R8, R9), so a request that passes them fails only if another client shrinks the tracklist in between. That surfaces as `MopidyServerError` with the `AssertionError` detail (library D8), and Mopidy has changed nothing.
- **Calls**:
  - move: `move({ start: fromPosition, end: fromPosition + count, to_position: toPosition })`.
  - shuffle: `shuffle({ start: fromPosition })`, plus `end: fromPosition + count` when `count` is given.
  - Then `getVersion()`.
- **Output**:
  - move: `{ position: min(toPosition, length - count), count, version }`. Position follows R8; `length` is the value from the range check.
  - shuffle: `{ shuffledCount: (count ?? length - fromPosition), version }`.
- **Descriptions** (draft):
  - move: "Move one entry, or count consecutive entries, of the Mopidy tracklist so that the first of them ends up at toPosition. Positions come from tracklist_list (0 = top). For example, to play an entry next, move it to the current position + 1. Pass expectedVersion from tracklist_list to fail instead of moving the wrong entries if another client changed the tracklist."
  - shuffle: "Shuffle the Mopidy tracklist once: all entries, or count entries starting at fromPosition. The previous order is lost. To keep the playing track first, start at the current position + 1. To play in random order without reordering the tracklist, use tracklist_set_options with random instead."

### D8. `expectedVersion`: a best-effort concurrent-change guard

- **Where**: `tracklist_add`, `tracklist_move` and `tracklist_shuffle`, which act on positions an agent read earlier. Positions go stale whenever another client edits the tracklist, and in consume mode every finished track shifts them (R12).
  - Not on `tracklist_remove`: tlids are stable.
  - Not on `tracklist_clear`: it does not depend on positions.
- **Field**: `z.number().int().min(0).optional()`. Description: "Tracklist version from tracklist_list. If the tracklist has changed since, nothing is changed and the call fails, so you can list it again."
- **How**: the tool reads `getVersion()` in the same `client.call` as the range check (D7), or alone for add. On a mismatch it throws `MopidyTracklistChangedError(expected, actual)` (D10) before sending the mutation.
- **Limits**: a change between the check and the mutation is not caught (R11). The window is one round trip, not the agent's thinking time between listing and acting, which is the window that matters. After a Mopidy restart the version starts again from 0, so an old `expectedVersion` can match by chance. Both limits are listed in Risks.
- **Every tool reports `version`**, so an agent can pass it on without another `tracklist_list` call.
- **Alternative considered**: no guard, only reporting `version`. Rejected: the agent would learn about the conflict only after the wrong entries were moved.
- **Alternative considered**: making the guard mandatory. Rejected: it would force a `tracklist_list` call before every "add to the end", which needs no positions.

### D9. `tracklist_set_options`

- **Input**: optional booleans, each with a description:
  - `random`: "Play the tracklist in random order (without reordering it)"
  - `repeat`: "Start over after the last track; with single, repeat the current track"
  - `single`: "Stop after the current track; with repeat, repeat the current track"
  - `consume`: "Remove each track from the tracklist once it has played"
  - A `refine` requires at least one: "Provide at least one of random, repeat, single, consume."
- **Calls**:
  1. One `client.call` with `getOptions()` (four getters in parallel).
  2. One `client.call` with `setOption(name, value)` in parallel for each option whose value differs, skipped when none does.
- **Output**: `{ random, repeat, single, consume, changed: ("random" | "repeat" | "single" | "consume")[] }`. The values are the ones read, with the changes applied. They are not read again, because a fifth round trip would only matter in a race with another client changing options at the same moment.
- **Why only differing options are sent**: `set_random(true)` re-shuffles Mopidy's random order even when random is already on (R12). Sending it again would change which track plays next, so the tool would not be idempotent.
- **Alternative considered**: one tool per option (8 tools). Rejected: tool-list size, and agents often set two options together (repeat + single).
- **Description** (draft): "Set the Mopidy tracklist playback options. Give only the options to change: random (play in random order), repeat (start over at the end), single (stop after the current track; repeat + single repeats the current track), consume (remove each track from the tracklist once played). Returns all four options and which ones changed. tracklist_list shows the current options."

### D10. Shared pieces this change adds

These are additions to the library S-files, named so that parallel changes reuse them instead of inventing their own. **Lead: please check these against `add-playback-tools`.**

- **Errors, in `src/mopidy/errors.ts`** (all extend `MopidyError`, so the registry maps them unchanged):
  - `MopidyTracklistChangedError(expectedVersion: number, actualVersion: number)`: "The tracklist changed since version <e> (it is now version <a>), so positions you read may be stale. Nothing was changed. Call tracklist_list and retry with the new positions and version."
  - `MopidyTracklistRangeError(problem: string, length: number)`:
    - With entries: "<Problem>: the tracklist has <length> entries (positions 0 to <length - 1>). Nothing was changed. Call tracklist_list for the current positions, then retry."
    - When `length` is 0: "<Problem>: the tracklist is empty. Add tracks with tracklist_add first."
  - `MopidyNotInTracklistError(items: readonly (number | string)[])`: numbers render as `tlid <n>` and strings as quoted URIs, at most five, then "and N more" (as in `MopidyUnknownUriError`). Message: "No tracklist entry matches <list>. It may already have been removed, by you or another client. Call tracklist_list for the current entries."
  - `add-playback-tools` will likely need `MopidyNotInTracklistError` for "play tlid N" when N is gone.
  - Alternative considered: reusing `MopidyUnknownUriError` / `MopidyUnsupportedError`. Rejected: their messages send the agent to `library_search`, or claim a backend lacks support, both wrong for a stale position or tlid.
- **Façade, in `src/mopidy/tracklist.ts`**: `tracklistApi(mopidy)` following library S2. Every method is confirmed with `core.describe` (Context):
  - `add(uris, atPosition?)`, `remove(criteria: { tlid: number[] } | { uri: string[] })` (throws before sending if its list is empty, D5), `clear()`, `move(start, end, toPosition)`, `shuffle(start, end?)`, `slice(start, end)`
  - `getLength()`, `getVersion()`, `index(tlid?)` (sends `{}` when no tlid is given), `getEotTlid()`
  - `getOptions()`, which reads the four getters in parallel and returns `TracklistOptions`, and `setOption(name, value)`
  - `TracklistOptions = { random, repeat, single, consume }` is exported from this file. It is not a Mopidy model, so it does not go in `models.ts`.
- **Façade, in `src/mopidy/playback.ts`**: `playbackApi(mopidy).getCurrentTlid()` calls `core.playback.get_current_tlid`, cast because the `.d.ts` lacks it.
  - If `add-playback-tools` has already created this file, add only the method if it is missing.
  - If this change lands first, `add-playback-tools` extends the file.
  - Either way there is one playback façade (library S2: one file per controller).
- **Pagination, in `src/tools/pagination.ts`**: `pageNextOffset(total, { limit, offset })` returns `offset + limit` when that is below `total`, else `null`. `paginate` is refactored to use it, so the rule exists once. It is needed because `tracklist_list` slices on the server, not with `paginate`.
- **Fake, in `test/helpers/fake-mopidy.ts`** (library S7): `tracklist` and `playback` controller objects. Their methods route through `invoke` under their Mopidy names (`core.tracklist.add`, `core.playback.get_current_tlid`, ...), are scripted with `respond`, and are recorded in `calls`.
  - Only the methods the façades use are added.
  - `add-playback-tools` adds its own `playback` methods to the same object.

### D11. Request pattern

Each logical step is one `client.call`, and the steps of a tool run in sequence:
1. Pre-read: version and/or length, in parallel.
2. The mutation.
3. Post-read: version, plus length and index for add, in parallel.

The mutation thus gets the full `callTimeoutMs` to itself, which matters for an add of 50 YouTube URIs.
- A failed pre-read means nothing was sent.
- A failed post-read returns that step's error (for example a timeout) even though the mutation succeeded. The shared timeout and connection-lost messages already tell the agent to check the state before retrying.

Alternative considered: one `client.call` around all steps. Rejected: the pre-read and post-read would eat into the mutation's timeout.

### D12. No new dependency

Every piece is a few lines on top of mopidy.js, zod and the library helpers.

## Failure modes

| # | Situation | Outcome |
|---|---|---|
| T1 | Mopidy offline | Every tool waits up to 5 s, then `isError` with the offline message naming the Mopidy URL; nothing is sent |
| T2 | Reconnect during a call | Connection returns within the 5 s wait: the call proceeds. Socket closes while a mutation is in flight: "connection lost, outcome unknown", not retried (bootstrap F-rows); the agent checks with `tracklist_list` |
| T3 | Call timeout | `isError` timeout saying the operation may have been applied. The tools never retry; `tracklist_add` is not idempotent, so a blind retry would add twice |
| T4 | Mopidy JSON-RPC error | `MopidyServerError` with type and detail (library D8), for example a `ValidationError` that slipped past zod or an `AssertionError` after a concurrent shrink (T11) |
| T5 | Invalid input: negative position, `tlids: []`, both or neither of `tlids`/`uris`, no option given, URI without a scheme, more than 50 URIs | SDK input-validation `isError`; handler not called; nothing sent. Prevents R3 (negative insert) and R6 (empty-criteria remove) |
| T6 | Unknown URI, scheme without a backend | `tracklist_add` returns `[]` (R1), then `assertSchemesEnabled` gives `MopidyUnknownUriError` listing the enabled schemes |
| T7 | Unknown URI, enabled scheme | Backends with placeholders add them (R2). They are returned as added entries and the description warns. Backends that add nothing: `MopidyUnknownUriError` suggesting `library_search` / `library_browse` |
| T8 | Backend does not support the operation | The tracklist is core-only: no tracklist method is delegated to a backend except the lookup inside add (T6/T7). A track that cannot play is a playback concern (`add-playback-tools`). The tracklist-full error (R4) maps to `MopidyUnsupportedError` with a remove/clear next step |
| T9 | Empty tracklist | `tracklist_list`: empty page, `current: null`, `nextTlid: null`. `tracklist_clear`: `removedCount: 0`. `tracklist_move` / `tracklist_shuffle`: `MopidyTracklistRangeError` "the tracklist is empty", suggesting `tracklist_add`. `tracklist_remove`: `MopidyNotInTracklistError` |
| T10 | Position or range out of bounds | Move or shuffle: `MopidyTracklistRangeError` stating the length, before any request that changes state. Add past the end: appended, real position reported (R3). List with offset past the end: empty page, `nextOffset: null` |
| T11 | Concurrent change by another client (or by consume mode) | With `expectedVersion`: `MopidyTracklistChangedError`, nothing changed. Without it: the operation applies to whatever is at those positions now, and the result's `version` shows the change. A shrink between the range check and the mutation gives Mopidy's `AssertionError` (T4) with nothing changed (R8, R9) |
| T12 | Remove of tlids or URIs not in the tracklist | Partial: `notFound` lists them. None matched: `MopidyNotInTracklistError` |
| T13 | Empty or partial results | Add of several URIs where some resolve to nothing: those are skipped silently; `addedCount` shows the total (D4). A list page can be shorter than `limit` while `total` is larger if entries were removed between the parallel requests |
| T14 | Large results | List: server-side `slice`, at most 200 entries. Add and remove: at most 50 entries echoed, with full counts. Remove input: at most 200 tlids or 50 URIs |
| T15 | Concurrent calls from this server | Independent; no shared state in the tools; the client handles concurrency (bootstrap F6). Two concurrent mutations can interleave like any two clients (T11) |
| T16 | Removing the current entry | Mopidy forgets the current track (R12); the next `tracklist_list` shows `current: null`. The `tracklist_remove` description points to the playback tools |
| T17 | Clear | Mopidy stops playback (R7); the description says so |
| T18 | Option set to its current value | Not sent (D9), so the random order is not re-shuffled (R12) |
| T19 | Post-read fails after a successful mutation | That step's typed error; the timeout and connection-lost messages tell the agent to check the state (D11) |

## Risks / Trade-offs

- [`expectedVersion` is not atomic] → It catches changes made while the agent was thinking, not changes made within one round trip before the mutation. The field description says "fails if the tracklist has changed", not "guarantees". A true guard would need Mopidy support.
- [Version resets on a Mopidy restart (R11)] → An old `expectedVersion` can match by chance after a restart. That is rare, and the result is the same as without the guard.
- [Mopidy's remove bug (R6)] → Guarded twice: by the zod schema and by the façade throwing before it sends. If Mopidy fixes it, nothing changes here.
- [No `notFound` for partial adds] → The agent compares `addedCount` with its expectation. Lookup-first would double backend work (D4).
- [Placeholders get queued (R2)] → The same trade-off as library lookup: no backend-agnostic detection, and the description warns.
- [Extra requests per tool] → `tracklist_list` sends 10 small requests in parallel; mutations send 2-4 in sequence. Each is a few hundred bytes on the existing WebSocket, cheap compared with one `get_tl_tracks` of a long list.
- [`playback.ts` is created by two parallel changes] → Possible merge conflict on a new file; the resolution is to keep both sets of methods (D10). Flagged for the lead.
- [`shuffle` marked destructive] → Hosts may ask for confirmation before shuffling. Intended (D2).

## Migration Plan

None. The tools are new and additive. `paginate` is refactored onto `pageNextOffset` without changing its behaviour; its existing tests cover that.

## Open Questions

None that change the specs. D10 lists the coordination points for the lead: the shared errors, `playback.ts` and the fake's `playback` object.
