# Design

## Context

Motivation is in proposal.md (Why). Behaviour is in `specs/tracklist/spec.md` and `specs/server-runtime/spec.md`. This document covers how.

`add-library-tools` is merged and archived. This document cites its design (`openspec/changes/archive/2026-12-16-add-library-tools/design.md`) as "library S1"-"library S7" for its shared conventions and "library D8" for its server-error detail, to keep those apart from this change's own D-numbers. The lead's cross-change decisions for Wave 2 are cited as D-A to D-G. This change owns D-A (precondition errors), D-B (`mopidyType`), D-C (façades and fake) and D-D (stored-playlist expansion). All four are specified in D10.

Existing code this builds on (all on `main`):
- `src/mopidy/client.ts`: `MopidyClient.call(fn)` (bounded 5 s wait for the connection, `callTimeoutMs` timeout, `mapError`; never retries). Its private `serverErrorDetail` builds the library D8 detail `"<type>: <message>"`.
- `src/mopidy/errors.ts`:
  - `MopidyError` and its subclasses `MopidyOfflineError`, `MopidyTimeoutError`, `MopidyConnectionLostError`, `MopidyServerError(mopidyMessage)`, `MopidyUnknownUriError(uris, enabledSchemes?)` and `MopidyUnsupportedError(operation, reason, nextStep)`
  - `toErrorResult()`
  - the private `quoteUris` (five quoted URIs, then `and N more`)
- `src/mopidy/lib.ts`: `controller(mopidy, key)`, which also accepts `"tracklist"`, `"playback"` and `"playlists"`.
- `src/mopidy/library.ts`: `libraryApi`, the façade pattern to follow (library S2).
- `src/mopidy/models.ts`: `TrackModel`, `TlTrackModel`, `RefModel`, ... (library S1).
- `src/tools/registry.ts`: `defineTool` / `registerTools`. Every `MopidyError` subclass becomes `toErrorResult()`; any other exception becomes the generic unexpected-error result.
- `src/tools/format.ts`: `formatTlTrack` / `tlTrackOutput` (library S3).
- `src/tools/pagination.ts`: `pageInput`, `pageOutput`, `paginate` (library S4).
- `src/tools/uri.ts`: `urisField`, `uriScheme`, `findUnhandledUris`, `assertSchemesEnabled` (library S5).
- `test/helpers/fake-mopidy.ts`: `FakeMopidy` with `respond`, `calls`, `sent`, `unexpectedCalls`, `failNext`, `hangNext`, `goOffline`, and the default answers for `core.get_version` and `core.get_uri_schemes` (`uriSchemes = ["file", "youtube"]`) (library S7).
- `test/helpers/fake-client.ts`: `createFakeClient()`, a real `MopidyClient` on a `FakeMopidy`. `test/helpers/connect.ts`: an in-memory MCP client against `createServer`.

### Evidence from the dev server (Mopidy 4.0.5)

`core.describe` for the tracklist controller, plus the playback and playlists methods this change uses:

| Method | Params (name, default) | Returns (observed) |
|---|---|---|
| `core.tracklist.add` | `tracks` = null, `at_position` = null, `uris` = null | `TlTrack[]` (the new entries) |
| `core.tracklist.remove` | `criteria` (required) | `TlTrack[]` (see the remove bug, R6) |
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
| `core.playback.get_current_tl_track` | none | `TlTrack \| null` (`null` observed with nothing current) |
| `core.playlists.get_uri_schemes` | none | `["m3u"]` on the dev server |
| `core.playlists.lookup` | `uri` | `Playlist \| null` |

The behaviour below was observed with real calls on `localhost:6680` and confirmed in `mopidy/core/_tracklist.py`, `_playback.py`, `_validation.py`, `mopidy/exceptions.py`, `mopidy/_exts/http/jsonrpc.py` and `mopidy_spotify/{playlists,lookup}.py`, read in the container. `R1`-`R15` are referenced from the decisions and the failure-mode table.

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
  - Past `core/max_tracklist_length` (default 10000), core raises `exceptions.TracklistFull("Tracklist may contain at most 10000 tracks.")` from inside its loop. Tracks added before the limit stay in the list, and the version is **not** bumped for them (`_increase_version` runs only after the loop). Source only; not reproduced live.
  - The JSON-RPC error carries `data.type = exc.__class__.__name__` (`jsonrpc.py`, the `ApplicationError` branch), so the type is exactly `TracklistFull`. `TracklistFull` subclasses `CoreError`.
- **R5 remove**:
  - `criteria` keys are `tlid`, `uri`, `name`, `genre`, `comment`, `musicbrainz_id` (`TracklistField`). An entry matches when every given key matches one of its values.
  - `tlid` values must be ints: `{tlid: ["2"]}` is `ValidationError: Expected a list of int, not ['2']`.
  - An unknown key is `ValidationError: Expected query field to be one of ('musicbrainz_id', 'genre', 'name', 'comment', 'uri'), not 'artist'`.
  - `{tlid: [9999]}` returns `[]` **and still bumps the version**: `remove` calls `_increase_version()` unconditionally.
  - It returns the removed `TlTrack`s.
  - `{tlid: [1], uri: []}` removes nothing: `filter` keeps only entries whose `uri` is in `[]` (source).
- **R6 remove with empty criteria is broken** (observed live by accident during the first round; it removed another client's entry, which was then restored):
  - `filter` pops `tlid`. With `{tlid: []}` or `{}` it is left with no criteria and returns `self._tl_tracks` itself, not a copy.
  - `remove` then deletes from that same list while iterating over it. It removes every other entry (positions 0, 2, 4, ... of the original list) and returns the entries that remain.
  - Concretely, `remove({criteria: {tlid: []}})` on tlids `[2, 3]` removed tlid 2 and returned `[TlTrack(3)]`, which was still queued.
  - The tool must never send empty criteria (D5, D10). This round did not send it again.
- **R7 clear**: returns `null` and bumps the version even when the list is already empty. Because `playback._on_tracklist_change()` runs on every version bump, an empty tracklist makes playback `stop()` and forget the current track.
- **R8 move**:
  - Takes the slice `[start:end]` out of the list and inserts it at `to_position` of the shortened list. Python `insert` clamps, so the first moved entry ends at `min(to_position, length - count)`.
  - `start == end` is silently widened to `end + 1`, which moves one entry.
  - Bad ranges are rejected as `AssertionError` before any change, and the version is unchanged:
    - `start >= end`: `start must be smaller than end`
    - `start < 0`: `start must be at least zero`
    - `end > length`: `end can not be larger than tracklist length`
    - `to_position < 0`: `to_position must be at least zero`
    - `to_position > length`: `to_position can not be larger than tracklist length` (`length` is the length before the move)
- **R9 shuffle**:
  - Shuffles `[start:end]`, where `null` means the list boundary.
  - The range is checked only when given: `start >= end` (both given), `start < 0` and `end > length` are `AssertionError`s with the same texts as R8, again with no change.
  - It bumps the version even for an empty or one-entry range.
- **R10 slice and index**:
  - `slice({start: 50, end: 100})` on a 3-entry list returns `[]`; there is no validation.
  - `index()` without arguments returns the current entry's position, or `null`.
  - `index({tlid: 9999})` returns `null`; `index({tlid: 0})` is `ValidationError: Expected number larger or equal to 1, not 0`.
- **R11 version**:
  - An integer, starting at 0 when Mopidy starts and never reset while it runs.
  - An add that adds nothing and every option setter leave it unchanged: `set_consume(false)` on `false` kept version 17.
  - It is not an etag. Two clients can each read version N and both mutate.
- **R12 options**:
  - The setters take `value` and reject non-booleans: `ValidationError: Expected a boolean, not 'yes'`.
  - `set_random(true)` always re-shuffles Mopidy's internal random order, **even when random is already on**, so the next random track changes.
  - `consume` removes each played track through `remove({"tlid": [...]})`, which bumps the version. Removing the current entry makes playback forget its current track (`_on_tracklist_change`).
- **R13 exactly one version step per applied change** (re-checked live this round):
  - Each of `add`, `remove`, `clear`, `move` and `shuffle` calls `_increase_version()` exactly once when it succeeds, whatever the number of entries involved.
  - Live sequence on the shared server: version 30, then an add of 3 URIs gave 31, a move 32, a shuffle of a 3-entry range 33, and a remove of 3 tlids 34.
  - So, for a successful mutation, `version after - version before == 1` unless something else changed the tracklist in between: another client, consume mode, or a Mopidy restart (which resets the version, R11).
  - The only paths without a step are an add that adds nothing (R1) and the `TracklistFull` error (R4), and both are error results here.
- **R14 stored playlists** (live probe with two m3u playlists created for this purpose and deleted afterwards):
  - `core.playlists.get_uri_schemes` returns `["m3u"]`; `core.get_uri_schemes` returns `file, http, https, m3u, rtsp, youtube, yt`.
  - A playlist `m3u:mcp-tracklist-probe.m3u8` saved with `tone-440`, `tone-659`, `tone-440`:
    - `core.library.lookup {uris: [it]}` returned `{"m3u:mcp-tracklist-probe.m3u8": []}`.
    - `core.tracklist.add {uris: [it]}` returned `[]` and left the version at 30. **Adding a stored-playlist URI alone does nothing.**
    - `core.playlists.lookup {uri: it}` returned `Playlist { uri, name, tracks, last_modified }` whose tracks have `uri` and `name` and `length: null` (m3u keeps only those). The track URIs were in playlist order, duplicates kept.
    - `core.tracklist.add {uris: [those three track URIs]}` added tlids 21, 22, 23 with `length: 30185` each (core looks the tracks up again) and bumped the version once (30 to 31).
  - An empty playlist (`m3u:mcp-tracklist-probe-empty.m3u8`): `lookup` returned the playlist with `tracks: []`.
  - `lookup` of `m3u:does-not-exist.m3u8`, of `youtube:playlist:PLzzzzzzzzzz` and of `notauri` each returned `null` (no validation error).
  - Mopidy-Spotify 5.0.1 (installed, disabled): its backend registers the scheme `spotify` for both library and playlists. Its `library.lookup` resolves `spotify:playlist:` URIs itself (`lookup.py`, `_lookup_playlist`). Its `playlists.lookup` fetches any URI as a playlist through the Web API and returns `None` (logging an error) when that fails, so a `spotify:track:` URI gives `None`. A scheme in `playlists.get_uri_schemes` therefore does **not** mean every URI with it is a playlist.
- **R15 current entry**: `playback.get_current_tlid` is `getattr(get_current_tl_track(), "tlid", None)` in the source. This change reads `get_current_tl_track`, which mopidy.js types, so it needs no cast and `add-playback-tools` reuses the same method.
- **Size**:
  - A raw `TlTrack` is about 360 bytes for a local file and 710 bytes for a YouTube video.
  - A 10,000-entry tracklist is therefore 3.5-7 MB per `get_tl_tracks` call.
  - The compact rendering of a 50-entry page is a few KB.
- **Shared server**: other agents changed this tracklist between my calls (versions 3 to 34 across the two rounds), so the concurrent-change rows in the failure-mode table are the normal case, not an edge case.

### Library constraints (installed versions)

- **`mopidy` 1.3.0** (`node_modules/mopidy/src/mopidy.d.ts`, `src/mopidy.js`):
  - `mopidy.tracklist`, `mopidy.playback` and `mopidy.playlists` are each `... | undefined`; `controller()` handles that.
  - Tracklist: the `.d.ts` declares `add({ tracks?, at_position?, uris? })`, `remove({ criteria: { [key: string]: string[] } })`, `clear()`, `move({ start, end, to_position })`, `shuffle({ start?, end? })`, `slice({ start, end })` and `index({ tl_track?, tlid? })`. It also declares `getLength()`, `getVersion()`, `getEotTlid()`, and `get`/`set` for `Random`, `Repeat`, `Single` and `Consume` (`setX({ value })`).
  - `remove` types the criteria values as `string[]` and its result as `{ [index: string]: Image[] }`. Both are wrong for Mopidy 4 (R5), so the façade casts.
  - `playback.getCurrentTlTrack(): Promise<models.TlTrack | null>` is declared (line 1114).
  - Playlists: `getUriSchemes(): Promise<string[]>` and `lookup({ uri }): Promise<models.Playlist | null>` are declared. The model types are cast to `PlaylistModel` (S1) because the `.d.ts` types `name` and `last_modified` as non-null.
  - Calling a method with no argument sends no `params`; with one object, it sends that object as named params.
- **`@modelcontextprotocol/server` 2.5.0**: input validation failures become `isError` results before the handler runs (library design, constraints). Its typings carry no documentation for the hint fields, so the hint meanings in D2 follow the MCP specification's `ToolAnnotations`.
- **`zod` 4.6.7**: `refine` on the input object keeps the `ZodObject` type `defineTool` needs (library constraints).

## Goals / Non-Goals

**Goals:**
- Seven tools that cover the queue end to end, with outputs that carry the state an agent needs for its next call (positions, tlids, current entry, version).
- "Play my playlist" works: a stored-playlist URI queues its tracks.
- Honest hints, and no request that triggers a known Mopidy misbehaviour (R6, R12).
- An agent always learns when another client changed the tracklist during its call.

**Non-Goals:**
- An atomic compare-and-set. Mopidy cannot do one (R11); D8 narrows the window, and D11 reports what slipped through, but neither closes it.
- Caching any tracklist state (bootstrap non-goal).
- Detecting placeholder entries (library non-goal; no backend-agnostic signal).
- Expanding playlists nested in a stored playlist (D4).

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
| `tracklist.get_length` | used by `tracklist_list` (`total`), `tracklist_add` (`length`), and the pre-reads of `tracklist_move`, `tracklist_shuffle` and `tracklist_clear` |
| `tracklist.get_version` | reported by every tool except `tracklist_set_options`; read before and after every mutation (D8, D11) |
| `tracklist.index` | used by `tracklist_list` (current position) and `tracklist_add` (position of the first new entry) |
| `tracklist.get_eot_tlid` | exposed as `nextTlid` in `tracklist_list` |
| `tracklist.get_next_tlid` | not exposed: it is what `playback_next` would play, which differs from `nextTlid` only in single mode; it belongs with the playback tools (`add-playback-tools` adds it to `tracklistApi`) |
| `tracklist.get_previous_tlid` | not exposed: previous-track navigation is a playback action (`add-playback-tools`), and with repeat, random or consume Mopidy returns the current entry, which is misleading in a listing |
| `tracklist.get_tl_tracks` | not exposed: returns the whole list, up to 10,000 entries and several MB (Context, Size); `slice` serves pages |
| `tracklist.get_tracks` | not exposed: same as `get_tl_tracks` without tlids |
| `tracklist.filter` | not exposed: removal by URI covers its main use ("remove every copy of X"). Finding the position of a URI in a long tracklist would be a later optional `uri` input on `tracklist_list`, not a breaking change |
| `tracklist.eot_track`, `next_track`, `previous_track` | not exposed: deprecated in Mopidy 4 in favour of the `get_*_tlid` methods |
| `tracklist.get_{random,repeat,single,consume}` | exposed via `tracklist_list` (`options`) and in the `tracklist_set_options` result |
| `tracklist.set_{random,repeat,single,consume}` | exposed via `tracklist_set_options` |
| `playback.get_current_tl_track` | used by `tracklist_list` (`current.tlid`, R15); the playback toolset itself belongs to `add-playback-tools` |
| `playback.get_current_tlid` | not used: `get_current_tl_track` carries the same tlid and is the method `add-playback-tools` needs anyway (reviewer finding 5) |
| `playlists.get_uri_schemes` | used by `expandPlaylistUris` (D4, D10) to decide which input URIs to look up as stored playlists |
| `playlists.lookup` | used by `expandPlaylistUris` to expand a stored playlist into its track URIs (D4) |
| other `playlists.*` (`as_list`, `get_items`, `create`, `save`, `delete`, `refresh`) | not used here: owned by `add-mixer-and-playlist-tools` |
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
  - `tracklistApi.slice(offset, offset + limit)`
  - `getLength()`
  - `getVersion()`
  - `index()` (current position, R10)
  - `playbackApi.getCurrentTlTrack()`, of which only `?.tlid` is used (R15)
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
  - `total` and `nextOffset` use `pageOutput`. `nextOffset` is computed by `pageNextOffset(total, { limit, offset })` (D10).
  - `current` is non-null only when Mopidy reports both a current entry and its position.
- **Why server-side `slice` rather than `paginate` over `get_tl_tracks`**: library S4 slices locally because the library has no paging. The tracklist does, and it can hold 10,000 entries of up to 0.7 KB each, so local slicing would move megabytes per page.
- **Alternative considered**: putting `current: true` on the matching item instead of a top-level `current`. Rejected: when the current entry is on another page the agent still needs its position, to page to it or to shuffle "after the current track".
- **Consistency**: the parallel requests are not atomic. A concurrent change can make `total` and `items` disagree by a few entries. The agent sees `version` and can re-list. Accepted (R11 makes this unavoidable).
- **Description** (draft): "List the Mopidy tracklist (the play queue) one page at a time. Each entry has its position (0 = first) and tlid; use tlids with tracklist_remove and positions with tracklist_move and tracklist_shuffle. Also returns the current entry, nextTlid (the entry that plays when the current track ends; null if playback will stop), the random/repeat/single/consume options, and the tracklist version, which changes whenever any client edits the tracklist. Pass nextOffset as offset for the next page."

### D4. `tracklist_add`

- **Input**:
  - `uris`: `urisField(description, 50)` (library S5). Description: "Track, album or playlist URIs, for example from library_search or library_browse, or stored playlist URIs. An album or playlist URI adds all its tracks in order. A URI listed twice is added twice."
  - `position` (optional, `z.number().int().min(0)`): "Position to insert the first track at (0 = top of the tracklist). A position past the end appends. Omit to append."
  - `expectedVersion` (optional, D8).
- **Calls**, in order:
  1. `expandPlaylistUris(client, uris)` (D10): one request for the playlist URI schemes, and a second one only if some URI has such a scheme. It returns `{ uris: expanded, emptyPlaylists }`.
  2. If `expanded` is empty (every input was an empty stored playlist): throw `emptyPlaylistsError("add to the tracklist", emptyPlaylists)` (D10). Nothing has changed.
  3. The pre-read: `getVersion()`, checked against `expectedVersion` when given (D8). It runs after the expansion so that the check is as close as possible to the add.
  4. `add(expanded, position)` in its own `client.call`. `at_position` is sent only when `position` is given, never as `null`.
     - On a `MopidyServerError` with `mopidyType === "TracklistFull"` (D-B, R4): throw `tracklistFullError("add to the tracklist")` (D10). Every other error propagates unchanged.
  5. If the result is `[]`: call `assertSchemesEnabled(client, expanded)` (library S5), then throw `MopidyUnknownUriError(uris without emptyPlaylists)`.
     - The scheme check runs on the expanded URIs so that a stored playlist holding only URIs of a disabled backend gets the "enabled schemes" message.
     - The unknown-URI error then names the URIs the agent gave. For inputs without a playlist scheme, `expanded` equals `uris`, so this is the library S5 usage rule unchanged.
  6. The post-read: one `client.call` with `index(first.tlid)`, `getLength()` and `getVersion()` in parallel.
- **Output**: `{ added: TlTrack[] (formatTlTrack, first 50), addedCount, position: number | null, length, version, emptyPlaylists: string[], warning?: string }`.
  - `position` is null only if the first new entry was removed before the post-read.
  - `added` is capped at 50 because 50 album or playlist URIs can add hundreds of entries. `addedCount` gives the full count, and the description points to `tracklist_list`.
  - `emptyPlaylists`: the input URIs that are stored playlists without tracks, in input order, without duplicates. Usually `[]`.
  - `warning`: D11.
- **Stored-playlist expansion (D-D)**:
  - **Why**: Mopidy's `tracklist.add` resolves URIs with `library.lookup`, and the m3u backend does not resolve its playlist URIs there (R14). Without expansion, "play my playlist" silently adds nothing.
  - **Rule**: a URI is looked up as a stored playlist when its scheme (`uriScheme`, library S5) is in `playlists.get_uri_schemes`. A playlist found by lookup is replaced, at its place, by its track URIs in playlist order (duplicates kept). Each distinct URI is looked up once.
  - **Lookup returns `null`**: the URI is passed to `tracklist.add` unchanged, not rejected at once. The lead's D-D says such a URI "is an unknown-URI error". For a single m3u URI the outcome is the same: `add` returns `[]`, and step 5 gives the unknown-URI error naming it (scenario "Add a playlist URI that no playlist backend knows"). Rejecting it at once would break every backend whose playlist scheme also names tracks. With Mopidy-Spotify enabled, `playlists.lookup("spotify:track:x")` returns `None` (R14), so every Spotify track add would fail. In a mixed batch, an unknown playlist URI is then skipped like any other URI that resolves to nothing (T13). **Lead: please confirm this refinement of D-D.**
  - **One level only**: a playlist entry that is itself a stored-playlist URI is passed to `tracklist.add` as is, which adds nothing for it (R14). Recursion would need cycle detection for a case m3u files rarely contain.
  - **Alternative considered**: look up only URIs listed by `playlists.as_list`. That avoids the failed Spotify lookups (Risks), but costs a full playlist listing on every add that has a playlist-scheme URI, and it misses playlists a backend can look up without listing them. Rejected for now; it can replace the scheme filter inside `expandPlaylistUris` without changing the tool contract.
  - **Alternative considered**: `playlists.get_items` instead of `lookup`. It returns `Ref`s, which would be enough for URIs. Rejected because the lead fixed `lookup` (D-D), and `add-mixer-and-playlist-tools` builds its façade on `lookup`, so one method serves both.
  - **Alternative considered**: try `tracklist.add` first and expand only when it returns `[]`. Rejected: in a mixed batch the add succeeds and the playlist is silently skipped.
- **No `notFound` for partial results**: the result tracks cannot be mapped back to input URIs, because a playlist or album URI yields tracks with other URIs.
  - Alternative considered: run `library.lookup` first to compute `notFound`, then add. Rejected: it doubles the backend lookups (slow for YouTube, and both count against the call timeout), and placeholders (R2) would still count as found.
  - The description tells the agent to compare `addedCount` with what it expected.
- **Not idempotent**: a retry after a timeout adds the tracks again. The shared timeout message already says to check the state first.
- **Description** (draft): "Add tracks to the Mopidy tracklist (the play queue) by URI: at the end, or at position (0 = top). Album and playlist URIs, including stored playlists, add all their tracks in order; emptyPlaylists lists stored playlists that had no tracks. Returns the new entries (up to 50) with their tlids, how many were added, where the first one landed, and the new tracklist version. Adding does not start playback; use the playback tools for that. An added entry without a duration may not exist on the backend (or is a stream) and may fail to play. With position, pass expectedVersion from tracklist_list to fail instead of inserting at a stale position. A warning in the result means another client changed the tracklist at the same time."

### D5. `tracklist_remove`

- **Input**:
  - `tlids` (optional): `z.array(z.number().int().min(1)).min(1).max(200)`. Description: "Tracklist IDs (tlid) of the entries to remove, from tracklist_list."
  - `uris` (optional): `urisField(description, 50)`. Description: "Remove every entry with one of these track URIs."
  - A `refine` requires exactly one of the two, with the message "Provide exactly one of tlids or uris." The tool description says so too.
- **Calls**: the pre-read `getVersion()`; then `remove({ tlid: tlids })` or `remove({ uri: uris })` through the `tracklistApi.remove(criteria: TracklistCriteria)` guard (D10); then the post-read `getVersion()`. Each is its own `client.call` (D11).
- **Empty-criteria guard (R6)**: the zod `min(1)` and the refine rule out empty criteria at the tool. As a second line of defence, the façade's `remove` throws a plain `Error` before sending when the criteria are `{}` or any given list is empty; it never drops a list (D-C). Tests assert that `tlids: []` and `uris: []` send nothing, at the tool and at the façade.
- **Output**: `{ removed: TlTrack[] (first 50), removedCount, notFound: (number | string)[], version, warning?: string }`. `notFound` lists the input tlids or URIs, in input order, with no removed entry carrying that tlid or `track.uri`. Here the result can be mapped back, because Mopidy matches `track.uri` exactly.
- **Nothing removed**: throw `notInTracklistError("remove from the tracklist", [...new Set(tlids ?? uris)])` (D10), so a repeated item is named once. Its message says the entry may already have been removed and suggests `tracklist_list`.
  - Alternative considered: success with `removedCount: 0`. Rejected: an agent removing what is not there usually holds stale tlids, and an error makes it re-list. A retry after a timeout also gets this error, and its wording ("may already have been removed") covers that case.
  - Mopidy has still bumped the version (R5), so the error does not claim that nothing changed.
- **Description** (draft): "Remove entries from the Mopidy tracklist, either by tlid (from tracklist_list) or every entry with one of the given track URIs. Provide exactly one of tlids or uris. Returns the removed entries (up to 50), their count, the tlids or URIs that matched nothing, and the new version. Removing the entry that is playing leaves no current entry; use the playback tools to start another."

### D6. `tracklist_clear`

- **Input**: none (`z.object({})`).
- **Calls**, each its own `client.call`: the pre-read (`getLength()` and `getVersion()` in parallel), then `clear()`, then the post-read `getVersion()`.
- **Output**: `{ removedCount, version, warning?: string }`. `removedCount` is the length read just before clearing, so a concurrent add in between is cleared without being counted. Accepted; the field description says "entries in the tracklist just before clearing", and the `warning` (D11) reveals the concurrent change.
- **Empty tracklist**: succeeds with `removedCount: 0`. Clearing an empty list is not a mistake worth an error, and this keeps the tool idempotent.
- **Description** (draft): "Remove every entry from the Mopidy tracklist. This also stops playback. Returns how many entries were removed and the new version. To remove only some entries, use tracklist_remove."

### D7. `tracklist_move` and `tracklist_shuffle`

Both address entries by position, because Mopidy's `move` and `shuffle` take positions.

- **`tracklist_move` input**: `fromPosition` (int ≥ 0), `count` (int ≥ 1, default 1) and `toPosition` (int ≥ 0), plus `expectedVersion` (D8).
  - Descriptions: "Position of the first entry to move (0 = top)", "Number of consecutive entries to move", and "Position the first moved entry should end up at (0 = top). A value past the end moves the entries to the end."
  - **Alternative considered**: Mopidy's `start` / `end` / `to_position`. Rejected: an exclusive `end` is easy to get wrong, and `start == end` silently moves one entry (R8). `count ≥ 1` makes that case impossible.
  - **Alternative considered**: moving by tlid. Rejected for now: Mopidy moves only contiguous position ranges, so a tlid list would need several moves and could not be atomic. `expectedVersion` addresses the stale-position risk instead.
- **`tracklist_shuffle` input**: `fromPosition` (int ≥ 0, default 0), `count` (optional int ≥ 1) and `expectedVersion` (D8).
  - Descriptions: "Position of the first entry to shuffle (0 = top); to keep the playing track and everything before it, use the current position + 1", and "Number of entries to shuffle; omit to shuffle to the end".
- **Pre-read and range check**: Mopidy's `AssertionError` texts use its own parameter names and do not say what to do next. Both tools therefore read `getLength()` and `getVersion()` in one `client.call` first, check `expectedVersion` (D8), and then validate, all before any request that changes state:
  - `length == 0`: `emptyTracklistError(operation)` (D10). This applies to both tools.
  - move: `fromPosition + count > length` gives `positionOutOfRangeError("move tracklist entries", "fromPosition <f> with count <c> reaches past the last entry", length)`.
  - shuffle: `fromPosition >= length` gives the problem `fromPosition <f> is past the last entry`; `fromPosition + count > length` gives `fromPosition <f> with count <c> reaches past the last entry`. The operation is `shuffle the tracklist`.
  - These checks match Mopidy's own (R8, R9), so a request that passes them fails only if another client shrinks the tracklist in between. That surfaces as `MopidyServerError` with the `AssertionError` detail (library D8), and Mopidy has changed nothing.
- **`toPosition` past the end is clamped, not rejected** (reviewer finding 7): the tool sends `to_position: min(toPosition, length)`. Mopidy rejects `to_position > length` (R8). Inserting at `length` of the shortened list is the end, so the clamp means "move to the end", the same rule as `tracklist_add`'s `position` (R3). An agent asking for "the end" does not need to know the exact length.
  - Alternative considered (the first round): reject `toPosition > length`. Rejected: it made move and add disagree on the same kind of input, and failed a request whose intent is unambiguous.
- **Calls**:
  - move: `move(fromPosition, fromPosition + count, min(toPosition, length))`.
  - shuffle: `shuffle(fromPosition)`, plus `end: fromPosition + count` when `count` is given.
  - Then the post-read `getVersion()` (D11).
- **Output**:
  - move: `{ position: min(toPosition, length - count), count, version, warning?: string }`. Position follows R8; `length` is the pre-read value.
  - shuffle: `{ shuffledCount: (count ?? length - fromPosition), version, warning?: string }`.
- **Descriptions** (draft):
  - move: "Move one entry, or count consecutive entries, of the Mopidy tracklist so that the first of them ends up at toPosition. Positions come from tracklist_list (0 = top); a toPosition past the end moves the entries to the end. For example, to play an entry next, move it to the current position + 1. Pass expectedVersion from tracklist_list to fail instead of moving the wrong entries if another client changed the tracklist."
  - shuffle: "Shuffle the Mopidy tracklist once: all entries, or count entries starting at fromPosition. The previous order is lost. To keep the playing track first, start at the current position + 1. To play in random order without reordering the tracklist, use tracklist_set_options with random instead."

### D8. `expectedVersion`: a best-effort concurrent-change guard

- **Where**: `tracklist_add`, `tracklist_move` and `tracklist_shuffle`, which act on positions an agent read earlier. Positions go stale whenever another client edits the tracklist, and in consume mode every finished track shifts them (R12).
  - Not on `tracklist_remove`: tlids are stable.
  - Not on `tracklist_clear`: it does not depend on positions.
- **Field**: `z.number().int().min(0).optional()`. Description: "Tracklist version from tracklist_list or from the previous tracklist result without a warning. If the tracklist has changed since, nothing is changed and the call fails, so you can list it again."
- **How**: the pre-read version (D11) is compared with `expectedVersion`. On a mismatch, the tool throws `tracklistChangedError(operation, expectedVersion, actualVersion)` (D10) before sending the mutation. The check is the shared function `checkExpectedVersion(operation, expected, actual)` in `src/tools/tracklist.ts`.
- **Limits**:
  - A change between the pre-read and the mutation is not prevented (R11). The window is one round trip, not the agent's thinking time between listing and acting, which is the window that matters. D11 then reports it after the fact.
  - After a Mopidy restart the version starts again from 0, so an old `expectedVersion` can match by chance.
  - Both limits are listed in Risks.
- **Passing a version on** (reviewer finding 6): every mutating result reports `version`. An agent may pass it as the next `expectedVersion` **only when the result has no `warning`**. Only then does the agent know every change behind that version, namely its own. With a warning, it must call `tracklist_list` first. The `version` and `warning` field descriptions say so.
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
- **Output**: `{ random, repeat, single, consume, changed: ("random" | "repeat" | "single" | "consume")[] }`. The values are the ones read, with the changes applied. They are not read again, because a fifth round trip would only matter in a race with another client changing options at the same moment. No `version`: option setters do not change it (R11).
- **Why only differing options are sent**: `set_random(true)` re-shuffles Mopidy's random order even when random is already on (R12). Sending it again would change which track plays next, so the tool would not be idempotent.
- **Alternative considered**: one tool per option (8 tools). Rejected: tool-list size, and agents often set two options together (repeat + single).
- **Description** (draft): "Set the Mopidy tracklist playback options. Give only the options to change: random (play in random order), repeat (start over at the end), single (stop after the current track; repeat + single repeats the current track), consume (remove each track from the tracklist once played). Returns all four options and which ones changed. tracklist_list shows the current options."

### D10. Shared pieces this change adds (D-A, D-B, D-C, D-D)

Additions to the library S-files and new façade files, named so the other Wave 2 changes extend them instead of creating their own. Per D-C, later changes add methods to these files and fake objects; they never rename or duplicate them.

- **D-A. Precondition errors, in `src/mopidy/errors.ts`**:
  - `class MopidyPreconditionError extends MopidyError` with `constructor(readonly operation: string, readonly reason: string, readonly nextStep: string)` and the message `` `Cannot ${operation}: ${reason}. ${nextStep}` ``. The registry maps it like every `MopidyError`.
  - **Why a new class rather than `MopidyUnsupportedError`**: library S6 restricts that class to "no backend in scope supports this". An empty tracklist or a stale version is state the caller can change, and "Mopidy cannot ..." would misdirect it. Using the same three-part shape keeps the messages uniform.
  - **Builders**: functions that return a `MopidyPreconditionError` with fixed wording. They take `operation` so that other tools reuse them; `add-playback-tools` uses `notInTracklistError` for "play tlid N".

    | Builder | `reason` | `nextStep` |
    |---|---|---|
    | `emptyTracklistError(operation)` | `the tracklist is empty` | `Add tracks with tracklist_add first.` |
    | `positionOutOfRangeError(operation, problem, length)` (`length >= 1`; callers check for an empty tracklist first) | `<problem>, but the tracklist has <length> entries (positions 0 to <length - 1>)`; for `length` 1: `<problem>, but the tracklist has 1 entry (position 0)` | `Nothing was changed; call tracklist_list for the current positions, then retry.` |
    | `notInTracklistError(operation, items: readonly (number \| string)[])` | `no tracklist entry matches <items>; it may already have been removed, by you or another client` | `Call tracklist_list for the current entries.` |
    | `tracklistChangedError(operation, expectedVersion, actualVersion)` | `the tracklist changed since version <e> (it is now version <a>), so positions you read may be stale` | `Nothing was changed; call tracklist_list and retry with the new positions and version.` |
    | `tracklistFullError(operation)` | `the tracklist is full (Mopidy's core/max_tracklist_length setting), and some of the tracks may have been added` | `Remove entries with tracklist_remove or tracklist_clear, call tracklist_list, then retry.` |
    | `emptyPlaylistsError(operation, uris)` | `<uris> is an empty playlist` (one) or `<uris> are empty playlists` (several) | `Choose another playlist, or add tracks to it first.` |

    `emptyPlaylistsError` goes beyond the lead's builder list in D-A. It is needed for D-D, and `add-mixer-and-playlist-tools` can reuse it when `resolveTrackUris` expands an empty playlist.
  - **Item lists**: the private `quoteUris` becomes `quoteItems(items: readonly (number | string)[])`. A number renders as `tlid <n>` and a string as a JSON-quoted URI. It shows at most five, then `and N more`. `MopidyUnknownUriError` uses it unchanged for its URI lists, so its messages stay byte-identical, and the builders use it too (D-A: "truncate lists the same way").
  - **Not added**: `MopidyStateError`, `MopidyTracklistRangeError`, `MopidyNotInTracklistError`, `MopidyTracklistChangedError` (D-A). The first round's three classes are replaced by the builders.
- **D-B. `MopidyServerError.mopidyType`**:
  - `MopidyServerError`'s constructor becomes `(readonly mopidyMessage: string, readonly mopidyType?: string)`. The message text is unchanged.
  - In `src/mopidy/client.ts`, `mapError` passes `mopidyType` from `error.data.type` when that is a non-empty string, else `undefined`. A small private `serverErrorType(error)` sits next to `serverErrorDetail`, which is unchanged.
  - Callers detect a Mopidy exception class by `error.mopidyType === "<ClassName>"` (R4: the type is `exc.__class__.__name__`), never by parsing `mopidyMessage`. The first round parsed the `TracklistFull:` prefix; the spec scenario "Another Mopidy error mentioning a full tracklist is not mistaken for it" guards against that.
- **D-C. Façades, in `src/mopidy/`** (library S2, on `controller()`; every method confirmed with `core.describe`, Context):
  - `src/mopidy/tracklist.ts`:
    - `export type TracklistCriteria = { tlid?: number[]; uri?: string[] }`.
    - `export interface TracklistOptions { random: boolean; repeat: boolean; single: boolean; consume: boolean }`. It is not a Mopidy model, so it does not go in `models.ts`.
    - `tracklistApi(mopidy)` with:
      - `add(uris: readonly string[], atPosition?: number): Promise<TlTrackModel[]>`, which sends `{ uris }` and `at_position` only when given
      - `remove(criteria: TracklistCriteria): Promise<TlTrackModel[]>`. **Guard**: it throws a plain `Error("Refusing to send tracklist.remove with empty criteria")` before sending when the criteria are `{}` or any given list is empty, and otherwise sends the lists unchanged. That covers `{}`, `{ tlid: [] }`, `{ uri: [] }`, `{ tlid: [], uri: [] }` and mixed cases such as `{ tlid: [1], uri: [] }` (R6). Mopidy's `filter` combines the keys with AND, so `{ tlid: [1], uri: [] }` matches nothing; dropping the empty list would widen it to removing tlid 1.
      - `clear(): Promise<void>`, `move(start, end, toPosition): Promise<void>`, `shuffle(start, end?): Promise<void>` (`end` sent only when given)
      - `slice(start, end): Promise<TlTrackModel[]>`
      - `getLength(): Promise<number>`, `getVersion(): Promise<number>`
      - `index(tlid?: number): Promise<number | null>`, which sends `{}` without a tlid and `{ tlid }` with one
      - `getEotTlid(): Promise<number | null>`
      - `getOptions(): Promise<TracklistOptions>`, which runs the four getters in parallel, and `setOption(name: keyof TracklistOptions, value: boolean): Promise<void>`
    - `add-playback-tools` adds `getNextTlid` and `getPreviousTlid` here. `add-mixer-and-playlist-tools` may add a reader for `fromTracklist` (D-E).
  - `src/mopidy/playback.ts`: `playbackApi(mopidy)` with only `getCurrentTlTrack(): Promise<TlTrackModel | null>`. There is no `getCurrentTlid` (D-C). `add-playback-tools` adds the rest.
  - `src/mopidy/playlists.ts`: `playlistsApi(mopidy)` with only `lookup(uri: string): Promise<PlaylistModel | null>` and `getUriSchemes(): Promise<string[]>`. `add-mixer-and-playlist-tools` adds `asList`, `create`, `save` and `delete`.
  - `src/mopidy/models.ts` (library S1): `PlaylistModel = { __model__: "Playlist"; uri: string; name: string | null; tracks: TrackModel[]; last_modified: number | null }`. This is the shape seen on the dev server (R14), and the same definition `add-mixer-and-playlist-tools` proposes, which therefore no longer adds it.
  - **Why façades rather than calling `mopidy.tracklist` in tools**: the reasons of library D9 (wrong Mopidy 3 types, optional controllers), plus the R6 guard. Putting the guard in the only code that can send `remove` protects every later caller, including other changes.
- **D-C. Fake, in `test/helpers/fake-mopidy.ts`** (library S7):
  - `fake.tracklist`: `add`, `remove`, `clear`, `move`, `shuffle`, `slice`, `getLength`, `getVersion`, `index`, `getEotTlid`, `getRandom`, `getRepeat`, `getSingle`, `getConsume`, `setRandom`, `setRepeat`, `setSingle`, `setConsume`.
  - `fake.playback`: `getCurrentTlTrack`.
  - `fake.playlists`: `lookup` and `getUriSchemes`. `getUriSchemes` (`core.playlists.get_uri_schemes`) gets a default answer from a new `playlistUriSchemes = ["m3u"]` property, like the existing `uriSchemes`. Every `tracklist_add` test then needs no extra scripting unless it is about playlists.
  - Each method routes through `request` under its Mopidy name (`core.tracklist.add`, `core.playback.get_current_tl_track`, `core.playlists.lookup`, ...), so `respond`, `calls`, `unexpectedCalls`, `hangNext`, `failNext` and `goOffline` all apply.
  - **`failOn(method, message, data?)`**: queues a JSON-RPC failure for the next call of that Mopidy method only. That call is recorded in `calls` and rejects with a `ServerError` whose `data` is set, as `failNext` does. Calls of other methods are answered normally. A method with a queued `failOn` counts as scripted, so it is not an unexpected call. `failOn` is checked before `failNext`. Offline calls still reject with `ConnectionError` without consuming the failure.
  - **Why `failOn`** (reviewer finding 3): `failNext` fails whatever call comes next. In "Mopidy rejects a move after a concurrent change" that call is the pre-read `get_length`, so the test passed without the move ever being sent. `failOn("core.tracklist.move", ...)`, together with asserting that `core.tracklist.move` appears exactly once in `calls`, tests the real path.
- **D-D. `expandPlaylistUris`, in `src/tools/uri.ts`** (next to `assertSchemesEnabled`, library S5):
  - Signature: `expandPlaylistUris(client: MopidyClient, uris: readonly string[]): Promise<{ uris: string[]; emptyPlaylists: string[] }>`.
  - Calls:
    1. `client.call((m) => playlistsApi(m).getUriSchemes())`.
    2. Only if some URI has one of those schemes: one `client.call` running `Promise.all` over `playlistsApi(m).lookup(uri)` for each distinct such URI.
  - Result: each input URI is replaced by the track URIs of its playlist when lookup returned one, and kept as is otherwise (D4). `emptyPlaylists` holds the distinct inputs whose playlist has no tracks, in input order. Request errors propagate (offline, timeout, Mopidy error); nothing has been added at that point.
  - `add-mixer-and-playlist-tools` reuses it in `resolveTrackUris` (D-E). It should not wrap it in another helper.
- **Pagination, in `src/tools/pagination.ts`** (library S4): `pageNextOffset(total, { limit, offset })` returns `offset + limit` when that is below `total`, else `null`. `paginate` is refactored to use it, so the rule exists once. It is needed because `tracklist_list` slices on the server, not with `paginate`.
- **Tool-local helpers, in `src/tools/tracklist.ts`** (not shared; listed so the implementer does not scatter them):
  - `tracklistEntryOutput` (D3)
  - `versionOutput` and `warningOutput`, the shared zod fields with the descriptions from D8 and D11
  - `checkExpectedVersion` (D8)
  - `concurrentChangeWarning(before, after): string | undefined` (D11)

### D11. Request pattern and the post-mutation version window

Each logical step is one `client.call`, and the steps of a tool run in sequence:

| Tool | Pre-read (parallel) | Mutation | Post-read (parallel) |
|---|---|---|---|
| `tracklist_add` | (after the D4 expansion) `getVersion` | `add` | `index(first.tlid)`, `getLength`, `getVersion` |
| `tracklist_remove` | `getVersion` | `remove` | `getVersion` |
| `tracklist_clear` | `getLength`, `getVersion` | `clear` | `getVersion` |
| `tracklist_move` | `getLength`, `getVersion` | `move` | `getVersion` |
| `tracklist_shuffle` | `getLength`, `getVersion` | `shuffle` | `getVersion` |

- The mutation gets the full `callTimeoutMs` to itself, which matters for an add of 50 YouTube URIs or a large stored playlist.
- A failed pre-read means nothing was sent.
- A failed post-read returns that step's error (for example a timeout) even though the mutation succeeded. The shared timeout and connection-lost messages already tell the agent to check the state before retrying.
- **Version window** (reviewer finding 6): every mutating tool knows the version before its change. Mopidy adds exactly 1 per applied change (R13). So when `after !== before + 1`, the result gets `warning` from `concurrentChangeWarning(before, after)`: "The tracklist version went from <before> to <after>, not <before + 1>: another client (or consume mode) also changed the tracklist during this call. Call tracklist_list before you use positions again." Otherwise there is no `warning` key. The check also fires after a Mopidy restart (`after < before`).
- The warning is a successful result, not an error: the agent's own change was applied. Only its picture of the rest of the tracklist is stale.
- `remove` gets a pre-read only for this check, which costs one small request. The alternative, no warning on remove, was rejected because the version an agent passes on from a remove result would otherwise be the one unverified case.
- Alternative considered: one `client.call` around all steps. Rejected: the pre-read and post-read would eat into the mutation's timeout.

### D12. No new dependency

Every piece is a few lines on top of mopidy.js, zod and the library helpers.

## Failure modes

| # | Situation | Outcome |
|---|---|---|
| T1 | Mopidy offline | Every tool waits up to 5 s, then `isError` with the offline message naming the Mopidy URL; nothing is sent. For `tracklist_add` the first request (playlist schemes) already fails, so no lookup or add is sent |
| T2 | Reconnect during a call | Connection returns within the 5 s wait: the call proceeds. Socket closes while a mutation is in flight: "connection lost, outcome unknown", not retried (bootstrap F-rows); the agent checks with `tracklist_list` |
| T3 | Call timeout | `isError` timeout saying the operation may have been applied. The tools never retry; `tracklist_add` is not idempotent, so a blind retry would add twice. A timeout of the expansion or the pre-read means nothing was added |
| T4 | Mopidy JSON-RPC error | `MopidyServerError` with type and detail (library D8), for example a `ValidationError` that slipped past zod, or an `AssertionError` after a concurrent shrink (T11) |
| T5 | Invalid input: negative position, `tlids: []` or `uris: []`, both or neither of `tlids`/`uris`, no option given, URI without a scheme, more than 50 URIs | SDK input-validation `isError`; handler not called; nothing sent. Prevents R3 (negative insert) and R6 (empty-criteria remove); the façade guard is the second line (D10) |
| T6 | Unknown URI, scheme without a backend | `tracklist_add` gets `[]` (R1), then `assertSchemesEnabled` gives `MopidyUnknownUriError` listing the enabled schemes |
| T7 | Unknown URI, enabled scheme | Backends with placeholders add them (R2). They are returned as added entries and the description warns. Backends that add nothing: `MopidyUnknownUriError` suggesting `library_search` / `library_browse` |
| T8 | Backend does not support the operation | The tracklist is core-only: no tracklist method is delegated to a backend except the lookup inside add (T6/T7). A track that cannot play is a playback concern (`add-playback-tools`). A backend with no playlist support simply has no scheme in `playlists.get_uri_schemes`, so its URIs are not looked up as playlists |
| T9 | Empty tracklist | `tracklist_list`: empty page, `current: null`, `nextTlid: null`. `tracklist_clear`: `removedCount: 0`. `tracklist_move` / `tracklist_shuffle`: `emptyTracklistError` suggesting `tracklist_add`. `tracklist_remove`: `notInTracklistError` |
| T10 | Position or range out of bounds | Move or shuffle range: `positionOutOfRangeError` stating the length, before any request that changes state. Move `toPosition` past the end and add `position` past the end: clamped to the end, real position reported (R3, D7). List with offset past the end: empty page, `nextOffset: null` |
| T11 | Concurrent change by another client (or by consume mode) before the call | With `expectedVersion`: `tracklistChangedError`, nothing changed. Without it: the operation applies to whatever is at those positions now. A shrink between the range check and the mutation gives Mopidy's `AssertionError` (T4) with nothing changed (R8, R9) |
| T12 | Concurrent change during the call (between pre-read and post-read) | The mutation succeeds, and the result carries `warning` naming both versions and suggesting `tracklist_list` (D11, R13) |
| T13 | Empty or partial results | Add of several URIs where some resolve to nothing: those are skipped silently; `addedCount` shows the total (D4). A list page can be shorter than `limit` while `total` is larger if entries were removed between the parallel requests |
| T14 | Large results | List: server-side `slice`, at most 200 entries. Add and remove: at most 50 entries echoed, with full counts. Remove input: at most 200 tlids or 50 URIs. Add input: 50 URIs, but stored playlists may expand to many more (Risks) |
| T15 | Concurrent calls from this server | Independent; no shared state in the tools; the client handles concurrency (bootstrap F6). Two concurrent mutations can interleave like any two clients (T11, T12) |
| T16 | Removing the current entry | Mopidy forgets the current track (R12); the next `tracklist_list` shows `current: null`. The `tracklist_remove` description points to the playback tools |
| T17 | Clear | Mopidy stops playback (R7); the description says so |
| T18 | Option set to its current value | Not sent (D9), so the random order is not re-shuffled (R12) |
| T19 | Post-read fails after a successful mutation | That step's typed error; the timeout and connection-lost messages tell the agent to check the state (D11) |
| T20 | Tracklist full | Mopidy's `TracklistFull` (detected by `mopidyType`, D-B) becomes `tracklistFullError`: some tracks may have been added, remove or clear, then list (R4) |
| T21 | Remove of tlids or URIs not in the tracklist | Partial: `notFound` lists them. None matched: `notInTracklistError` (Mopidy has still bumped the version, R5) |
| T22 | Stored playlist URI | Expanded into its track URIs in order (D4). Empty playlist: listed in `emptyPlaylists`; if every input is one, `emptyPlaylistsError` and no add |
| T23 | Playlist-scheme URI that is not a stored playlist (lookup `null`) | Passed to `tracklist.add` unchanged: a Spotify track is added normally; an unknown m3u URI ends in `MopidyUnknownUriError` (alone) or is skipped (in a batch) (D4) |
| T24 | A playlist lookup fails (timeout, Mopidy error) | That error; nothing was added, because the expansion runs before the add (D4) |

## Risks / Trade-offs

- [`expectedVersion` is not atomic] → It catches changes made while the agent was thinking, not changes made within the one round trip between the pre-read and the mutation. The `warning` (D11) reports such a change after the fact, but cannot undo a move or shuffle applied to shifted positions. A true guard would need Mopidy support.
- [Post-mutation version window] → The warning compares two reads around the mutation. A change by another client inside that window is always reported, but the agent cannot tell whether it came before or after its own change. The message therefore asks it to re-list rather than describing what happened. A Mopidy restart in the window also triggers it (`after < before`), which is the right advice.
- [Version resets on a Mopidy restart (R11)] → An old `expectedVersion` can match by chance after a restart. That is rare, and the result is the same as without the guard.
- [Mopidy's remove bug (R6)] → Guarded twice: by the zod schema and by the façade refusing to send `{}` or any empty list. If Mopidy fixes it, nothing changes here.
- [Failed playlist lookups on backends whose playlist scheme also names tracks] → With Mopidy-Spotify enabled, every `spotify:track:` URI in an add costs one failed Spotify Web API playlist request and one error line in the Mopidy log (R14). The result is correct (the URI is passed through), only slower. The `as_list` alternative in D4 can replace the filter inside `expandPlaylistUris` later without changing the tool contract. Flagged for the lead.
- [Large stored playlists] → A playlist of thousands of tracks becomes one `tracklist.add` with thousands of URIs. Mopidy looks each one up again (R14), which can exceed `callTimeoutMs` on slow backends. The timeout says the add may have been applied, and Mopidy's own `max_tracklist_length` still applies (T20). No extra cap: a cap would make "play my 2000-track playlist" impossible.
- [Two requests added to every `tracklist_add`] → The playlist-scheme request is always sent, and the version pre-read too. Both are a few bytes on the open WebSocket.
- [No `notFound` for partial adds] → The agent compares `addedCount` with its expectation. Lookup-first would double backend work (D4).
- [Placeholders get queued (R2)] → The same trade-off as library lookup: no backend-agnostic detection, and the description warns.
- [Extra requests per tool] → `tracklist_list` sends 10 small requests in parallel; mutations send 3-5 in sequence. Each is a few hundred bytes on the existing WebSocket, cheap compared with one `get_tl_tracks` of a long list.
- [`shuffle` marked destructive] → Hosts may ask for confirmation before shuffling. Intended (D2).

## Migration Plan

None for users: the tools are new and additive. Internal changes are behaviour-preserving: `paginate` is refactored onto `pageNextOffset`, `quoteUris` becomes `quoteItems`, and `MopidyServerError` gains an optional field. The existing tests in `src/tools/pagination.test.ts`, `src/mopidy/errors.test.ts` and `src/mopidy/client.test.ts` must pass unchanged.

## Review notes

- PR #15 review: the façade's `remove` guard used to drop empty lists, which widened an AND match (`{ tlid: [1, 2], uri: [] }` matches nothing in Mopidy, but was sent as `{ tlid: [1, 2] }`). It now refuses any empty list (D10). The tool never sends both lists, so its behaviour is unchanged. Also from review: `positionOutOfRangeError` says "1 entry (position 0)" for a one-entry tracklist, and `notInTracklistError` names repeated items once.

## Open Questions

None that block the specs. For the lead to confirm:
- D4: a stored-playlist lookup that returns `null` passes the URI through instead of failing at once. This is a refinement of D-D.
- D10: `emptyPlaylistsError` is a builder beyond the D-A list.
- D10: `PlaylistModel` moves into this change from `add-mixer-and-playlist-tools`.
