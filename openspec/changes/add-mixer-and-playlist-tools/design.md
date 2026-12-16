# Design

## Context

Motivation is in proposal.md (Why). Behaviour is in `specs/mixer`, `specs/playlists` and `specs/server-runtime`. This document covers how.

This change builds on two others and reuses their shared code by name; see D14 and "Reuse of shared code" below.
- **`add-library-tools`** (merged; design in `openspec/changes/archive/2026-12-16-add-library-tools/design.md`). Its "Shared conventions for later capabilities" are written "library S1"-"library S7" here, and its decisions "library D6", "library D8".
- **`add-tracklist-tools`** (merged; design in `openspec/changes/archive/2026-12-16-add-tracklist-tools/design.md`). It creates `MopidyPreconditionError` and its `server-runtime` requirement, the error builders (`emptyTracklistError`, `emptyPlaylistsError`, ...) and `quoteItems`, the façades `src/mopidy/tracklist.ts` and `src/mopidy/playlists.ts`, `PlaylistModel`, the fake's `tracklist` / `playback` / `playlists` objects with `fake.failOn` and `fake.playlistUriSchemes`, and `expandPlaylistUris` in `src/tools/uri.ts`. This document writes its decisions as "tracklist D10" and so on.
- From `add-server-bootstrap`: `MopidyClient.call(fn)` (bounded wait, per-call timeout, error mapping), `MopidyClient.isOnline()` and `.url`, `defineTool` / `registerTools` in `src/tools/registry.ts` (maps every `MopidyError` subclass through `toErrorResult()`), and `ALL_TOOLS` in `src/server.ts`.

### Evidence from the dev server (Mopidy 4.0.5, Mopidy-YouTube 4.0.4)

Config (`mopidy config` in the container): `[audio] mixer = software`, `[softwaremixer] enabled = true`, `[m3u] enabled = true` with the default `playlists_dir` (`/var/lib/mopidy/.local/share/mopidy/m3u`) and `default_extension = .m3u8`.

`core.describe`:

| Method | Params (name, default) | Documented return |
|---|---|---|
| `core.mixer.get_volume` | none | int 0-100, or `None` if unknown |
| `core.mixer.set_volume` | `volume` (required) | `True` if successful, else `False` |
| `core.mixer.get_mute` | none | `True` / `False`, or `None` if unknown |
| `core.mixer.set_mute` | `mute` (required) | `True` if successful, else `False` |
| `core.playlists.get_uri_schemes` | none | URI schemes of backends with playlists |
| `core.playlists.as_list` | none | `Ref[]` of type `playlist` |
| `core.playlists.get_items` | `uri` | `Ref[]`, or `None` if not found |
| `core.playlists.lookup` | `uri` | `Playlist`, or `None` if not found |
| `core.playlists.create` | `name`, `uri_scheme` = null | `Playlist`, or `None` |
| `core.playlists.save` | `playlist` | `Playlist`, or `None` |
| `core.playlists.delete` | `uri` | `True` if deleted, else `False` |
| `core.playlists.refresh` | `uri_scheme` = null | `None` |
| `core.tracklist.get_length` | none | `int` |
| `core.tracklist.slice` | `start`, `end` (both required) | `TlTrack[]` |

Observed with real calls. Every probe restored the volume to its original 100 and unmuted, and deleted every probe playlist.

- **Mixer** (software mixer, `fakesink`)
  - `get_volume` returned `100`, `get_mute` `false`. `set_volume {volume: 37}` returned `true`, and a following `get_volume` returned `37`. `set_mute {mute: true}` returned `true`; volume stayed 37, so mute and volume are independent. `set_volume {volume: 0}` did not change mute.
  - Revision 1: `set_mute {mute: true}`, then `set_volume {volume: 90}`: both `true`, and `get_mute` still returned `true`. Setting the volume while muted keeps the mute, so mute-first ordering (D3) is safe.
  - Rejected with `code 0`, `Application error`, `data.type: "ValidationError"`:
    - `volume: 101`: "Expected number smaller or equal to 100, not 101"
    - `-1`: "Expected number larger or equal to 0, not -1"
    - `50.5`: "Expected an integer, not 50.5"
    - `null`: "Expected an integer, not None"
    - `mute: "yes"` and `mute: 1`: "Expected a boolean, not ..."
  - Omitting `volume` is `-32602 Invalid params`.
  - Not reproducible here without changing the shared config, so read in source (`mopidy/core/_mixer.py`, `_exts/softwaremixer/mixer.py`):
    - With `mixer = none` the core has no mixer: `get_*` return `None` and `set_*` return `False`.
    - A mixer exception or bad value is logged and also gives `None` / `False`.
    - The software mixer returns `None` / `False` until the audio pipeline is set up, shortly after startup.
    - Its `set_volume` forwards to the audio actor without waiting, and a following `get_volume` is queued behind it on the same actor, so a read-back sees the new value. This matched the observation above.
- **Playlists** (m3u only; `playlists.get_uri_schemes` is `["m3u"]`, while `core.get_uri_schemes` is `file, http, https, m3u, rtsp, youtube, yt`. Mopidy-YouTube has no playlist provider.)
  - `create {name: "mcp-probe-a1", uri_scheme: "m3u"}` returned `{__model__: "Playlist", uri: "m3u:mcp-probe-a1.m3u8", name: "mcp-probe-a1", tracks: [], last_modified: 1797416764388}`. `as_list` then returned `[{__model__: "Ref", uri: "m3u:mcp-probe-a1.m3u8", name: "mcp-probe-a1", type: "playlist"}]`, and `get_items` returned `[]`.
  - `save` with the looked-up playlist and two full `Track` models from `library.lookup` (`file:///music/tone-440.wav`, `youtube:video:gAjR4_CbPpQ`) returned the playlist with tracks reduced to `uri` and `name`; every other field was null or empty, including `length`. The file holds `#EXTM3U`, then `#EXTINF:-1,<name>` and the URI for each track. A track sent with only `{__model__: "Track", uri}` is stored without `#EXTINF` and comes back with `name: null`.
  - `lookup` after a save returned the same shape as `save`. `get_items` returned the same entries as `Ref`s of type `track`.
  - A playlist sent without `__model__` is a `ValidationError` ("Expected a Playlist instance, not {...}"). A playlist whose `tracks` holds `Ref` models made the HTTP endpoint answer `500` with an HTML body, and the file was not changed.
  - **Hazard 1, name collision**: `create` with the name of an existing m3u playlist returned a playlist with `tracks: []`, and `lookup` confirmed the existing playlist had been **emptied**. The m3u provider opens the path for writing without checking whether it exists.
  - **Hazard 2, scheme fallback**: `create` with `uri_scheme: "youtube"`, `"bogus"` or no scheme all created an m3u playlist. Core falls back to the first playlist backend when the scheme does not match.
  - **Hazard 3, save re-creates** (revision 1): `lookup` of `m3u:mcp-probe-rev1.m3u8`, then `delete` (returned `true`; `lookup` then returned `null`), then `save` of the looked-up playlist returned the playlist and `as_list` listed it again. A save after another client's delete silently re-creates the playlist.
  - `create` with `"mcp/probe slash"` created `m3u:mcp%7Cprobe%20slash.m3u8` named `mcp|probe slash`, because m3u replaces the path separator with `|`. `MCP-Probe-A1` and `mcp-probe-a1` were separate playlists on this Linux file system.
  - `lookup`, `get_items` and `delete` of `m3u:does-not-exist.m3u8`, `youtube:playlist:PLzzz...`, `bogus:x` and `m3u:../../etc/passwd` all returned `null` / `null` / `false`.
  - `lookup "notauri"` returned `null`, while `get_items` and `delete` of `"notauri"` gave `ValidationError: Expected a valid URI, not 'notauri'`.
  - `save` of a playlist with URI `youtube:playlist:PLx` or `bogus:x` returned `null`. Deleting an already deleted playlist returned `false`.
  - `refresh` and `refresh {uri_scheme: "bogus"}` returned `null`. The m3u provider's `refresh` is `pass`.
  - Revision 1: `library.lookup {uris: ["file:///music/tone-440.wav", "m3u:mcp-probe-rev1.m3u8"]}` returned the file's track and `[]` for the m3u URI, both when the playlist was empty and when it held a track. `library.lookup` does not resolve stored playlists, so `trackUris` needs `expandPlaylistUris` (D10).
- **Tracklist reads** (revision 1, for `fromTracklist`, D16)
  - `tracklist.get_length` returned `1`. `tracklist.slice {start: 0, end: 501}` on that 1-entry list returned one `{__model__: "TlTrack", tlid: 7, track: {__model__: "Track", uri: "file:///music/tone-440.wav", name: "tone-440.wav", ..., length: 30185, bitrate: 2822400}}`. An `end` past the length is not an error (it matches the tracklist change's R10).
  - `save` of a playlist whose `tracks` were the `track` fields of those `TlTrack`s returned the playlist with the track reduced to `uri` and `name`, as for library tracks.
- **Source** (`mopidy/core/_playlists.py`, `_exts/m3u/playlists.py`, `translator.py`):
  - Core swallows and logs backend exceptions, so a failing backend looks like `None` / `False`.
  - m3u `save` renames the file when `playlist.name` differs from the file name. The returned URI then changes, and an existing file with the new name is replaced.
  - m3u `save` writes to a temporary file and renames it, so a failed save leaves the old file intact.
  - `delete` returns `True` when a backend returns `None` (legacy).

### Library constraints (installed versions)

- **`mopidy` 1.3.0**
  - `mopidy.mixer`, `mopidy.playlists` and `mopidy.tracklist` are typed optional (undefined before the API loads).
  - Methods are generated from `core.describe` with camelCase names (`src/mopidy.js` `_createApi`): `getVolume()`, `setVolume({ volume })`, `getMute()`, `setMute({ mute })`, `asList()`, `getUriSchemes()`, `lookup({ uri })`, `create({ name, uri_scheme })`, `save({ playlist })`, `delete({ uri })`, `getLength()`, `slice({ start, end })` (`.d.ts` lines 890 and 901).
  - A call with no argument sends no `params`. A single object is sent as named params, and its keys stay snake_case (`uri_scheme`).
  - The `.d.ts` types `Playlist.name` and `last_modified` as non-null, and the mixer getters' results correctly as nullable.
- **`zod` 4.6.7**: `ZodObject.superRefine()` and `.refine()` return `this`, so refined input schemas still satisfy `defineTool`'s `ZodObject` constraint (as in `library_search`).
- **`@modelcontextprotocol/server` 2.5.0**: input that fails the schema, including a refinement, becomes an `isError` result without calling the handler.

## Goals / Non-Goals

**Goals:**
- Two mixer tools cover every volume and mute request in one call.
- Playlist edits cannot drop tracks the agent did not see, overwrite another playlist, or land in a backend the agent did not choose.
- An agent can turn the current tracklist, or another stored playlist, into a playlist in one call.
- Each tool fails with a message an agent can act on, using the shared error classes.

**Non-Goals:**
- Atomic edits against other Mopidy clients. Mopidy has no compare-and-swap, so only edits made through this server are serialized (D13).
- Exposing playlist metadata that backends do not keep. m3u keeps only URI and name per track, so durations from `library_lookup` are lost on save. That is Mopidy's behaviour, not this server's.
- Detecting the m3u `/` to `|` name mapping or other backend-specific name rules.

## Decisions

### D1. Tool surface

| Mopidy method | Status |
|---|---|
| `mixer.get_volume` | exposed via `mixer_get_state`; also read by `mixer_set_state` (relative change, read-back) |
| `mixer.get_mute` | exposed via `mixer_get_state`; also read by `mixer_set_state` (read-back) |
| `mixer.set_volume` | exposed via `mixer_set_state` (`volume`, `volumeChange`) |
| `mixer.set_mute` | exposed via `mixer_set_state` (`mute`) |
| `playlists.as_list` | exposed via `playlists_list`; also read by `playlists_create` (duplicate-name check) |
| `playlists.get_uri_schemes` | exposed as the `uriSchemes` field of `playlists_list`; also used by `playlists_create`, the missing-playlist explanation (D6) and `expandPlaylistUris` (D10). Not a separate tool: it is only useful next to the playlist list or for `uriScheme`, and a lone tool would cost a round trip |
| `playlists.lookup` | exposed via `playlists_get`; also the read step of `playlists_add_tracks`, `playlists_remove_tracks`, `playlists_delete`, and the expansion of stored-playlist `trackUris` (D10) |
| `playlists.get_items` | not exposed: `lookup` returns the same entries plus the name, and gives the `Track` models that `save` needs (D5) |
| `playlists.create` | exposed via `playlists_create` |
| `playlists.save` | exposed only through `playlists_create` (initial tracks), `playlists_add_tracks` and `playlists_remove_tracks`; no raw save tool (D9) |
| `playlists.delete` | exposed via `playlists_delete` |
| `playlists.refresh` | not exposed: see D8 |
| `library.lookup` | used internally to resolve `trackUris` (via `libraryApi(mopidy).lookup`, library S2); exposed by `add-library-tools` |
| `core.get_uri_schemes` | used internally by `findUnhandledUris` / `assertSchemesEnabled` (library S5) |
| `tracklist.get_length`, `tracklist.slice` | used internally by `fromTracklist` (D16) through `tracklistApi`; exposed to agents via `tracklist_list` (from `add-tracklist-tools`) |

| Tool | Toolset | readOnly / destructive / idempotent |
|---|---|---|
| `mixer_get_state` | `mixer` | true / false / true |
| `mixer_set_state` | `mixer` | false / false / false |
| `playlists_list` | `playlists` | true / false / true |
| `playlists_get` | `playlists` | true / false / true |
| `playlists_create` | `playlists` | false / false / false |
| `playlists_add_tracks` | `playlists` | false / false / false |
| `playlists_remove_tracks` | `playlists` | false / true / false |
| `playlists_delete` | `playlists` | false / true / true |

- `mixer_set_state` is not idempotent because `volumeChange` repeated changes the volume again.
- `playlists_create` is not idempotent: the second identical call fails on the duplicate name (D7) rather than having no effect, and on backends that allow duplicate names it would create a second playlist.
- `playlists_delete` is idempotent in the MCP sense: a repeat deletes nothing more. It fails as not found.
- `playlists_remove_tracks` is destructive and not idempotent: a repeat is refused by the position check (D11), but a different playlist state could make it remove other tracks.

### D2. `mixer_get_state`

- **Input**: none (empty object).
- **Calls**: `getVolume()` and `getMute()` as two concurrent `client.call`s through `mixerApi` (library S2).
- **Output**: `{ volume: number | null, mute: boolean | null }`. Schema: `volume: z.number().int().min(0).max(100).nullable()`, `mute: z.boolean().nullable()`. Both keys are always present, because `null` carries meaning ("unknown").
- **Null is not an error**. Mopidy documents `None` as "unknown", and a status read should not fail when one value is unknown. The description explains it.
- **Alternative considered**: failing with `MopidyUnsupportedError` when both are null. Rejected: the software mixer reports null briefly at startup, and the agent learns the same from `mixer_set_state` failing with the config hint when it tries to change something.
- **Description** (draft): "Get Mopidy's current volume (0-100, linear) and mute state. A value is null when Mopidy cannot report it, usually because no mixer is configured or audio has not started yet."

### D3. `mixer_set_state`

- **Input** (all optional, refined):
  - `volume`: `z.number().int().min(0).max(100)`, "Absolute volume to set, 0-100 (linear)."
  - `volumeChange`: `z.number().int().min(-100).max(100)`, "Relative volume change, for example 10 for louder or -10 for quieter. The result is clamped to 0-100."
  - `mute`: `z.boolean()`, "true to mute, false to unmute. Mute is independent of the volume."
  - `superRefine`: at least one field ("Provide volume, volumeChange or mute."), and not both `volume` and `volumeChange` ("Use either volume or volumeChange, not both."). The description repeats both rules, because JSON Schema in `tools/list` cannot express them.
- **Steps**, each a separate `client.call`:
  1. If `volumeChange` is given: `getVolume()`. A null volume throws `MopidyUnsupportedError` (message below) before any write. Otherwise the target is `clamp(current + volumeChange, 0, 100)`.
  2. Writes, each checked before the next is sent. `false` from either throws `MopidyUnsupportedError`; a rejected request (timeout, JSON-RPC error, connection lost) stops the sequence with its own error.
     - `mute: true`: `setMute(true)`, then `setVolume(target)` if there is a target.
     - `mute: false`: `setVolume(target)` if there is a target, then `setMute(false)`.
     - no `mute`: `setVolume(target)`.
  3. Read-back: `getVolume()` and `getMute()` concurrently. Output as in D2.
- **Order depends on the mute direction** (review finding 3): "mute and set the volume to 80" must not play at 80 before the mute lands, and "unmute at 30" must not play at the old, possibly loud, volume before the new one lands. Setting the volume while muted keeps the mute (Context, revision 1), so mute-first is safe.
- **Why read back** instead of echoing the input: the caller learns the untouched value (mute after a volume change) and what the mixer actually applied, for two cheap requests.
- **Unsupported messages** (library S6 template `Mopidy cannot <operation>: <reason>. <nextStep>`):
  - operation `set the volume` / `change the volume` / `mute` / `unmute`
  - reason: `Mopidy has no working mixer (it reported the change as failed)`, or `Mopidy reports the current volume as unknown, so it has no working mixer` for step 1
  - next step: `Check the mixer setting in the [audio] section of Mopidy's config (for example mixer = software); mixer_get_state returns null values while no mixer works.`
- **Relative changes worth it?** Yes. "Louder" and "a bit quieter" are the most common volume requests. Without `volumeChange` the agent needs two calls, and must still clamp. The cost is `idempotentHint: false` and a read/write race (row M13).
- **Alternative considered**: separate `mixer_set_volume` and `mixer_set_mute` tools. Rejected: an agent often wants both ("unmute at 30"), and one tool keeps the order right.
- **Alternative considered**: a separate `mixer_change_volume` tool to keep `mixer_set_state` idempotent. Rejected: one more tool for a hint difference; MCP clients may treat a non-idempotent hint more cautiously, which costs little for volume.
- **Description** (draft): "Change Mopidy's volume and/or mute state. Give volume for an absolute level (0-100), or volumeChange for a relative step (for example -10), clamped to 0-100; not both. mute true/false mutes or unmutes independently of the volume. When both are given, muting happens before the volume change and unmuting after it, so nothing plays at the wrong level. Returns the volume and mute state read back from Mopidy."

### D4. `playlists_list`

- **Input**: `limit` (default 50, max 200), `offset` via `pageInput` (library S4).
- **Calls**: `asList()` and `getUriSchemes()` (playlists façade) as two concurrent `client.call`s.
- **Output**: `{ items: Ref[] (formatRef, library S3), total, nextOffset, uriSchemes: string[] }`, in Mopidy's order (m3u sorts by name). `formatRef` keeps `type: "playlist"` for consistency with `library_browse`.
  - The output schema overrides `type`'s description with `Always "playlist"; pass uri to playlists_get.` The shared `refOutput` text says playlist refs go to `library_lookup`. That holds for `library_browse` results, but `library.lookup` returns `[]` for m3u playlist URIs. (Review fix: the first draft reused `refOutput` unchanged.)
- **Description** (draft): "List the stored playlists of every backend that stores them, with uri and name, paginated. uriSchemes lists the URI schemes of those backends; pass one as uriScheme to playlists_create. Use playlists_get for a playlist's tracks. Playlists of backends that do not store playlists (for example YouTube playlists found by library_search) are not listed; use library_lookup for those."

### D5. `playlists_get`

- **Input**: `uri` (`uriField`, library S5): "Playlist URI from playlists_list." `limit` (default 50, max 200), `offset` (library S4).
- **Call**: `lookup(uri)` on the playlists façade. `null` goes to D6.
- **Output**: `{ uri, name?, tracks: ({ position } & Track)[], total, nextOffset }`.
  - `tracks` is built as `paginate(playlist.tracks.map((track, index) => ({ position: index, ...formatTrack(track) })), page)`.
  - `name` is omitted when null.
  - The output schema for a track is `trackOutput.extend({ position: z.number().int().min(0) })`, defined in `src/tools/playlists.ts` because only playlist tools use it.
- **Why `lookup`, not `get_items`**: one request gives the name too, and the edit tools need `lookup` anyway (they must save the `Track` models). Both read the same file on m3u.
- **Why positions**: `playlists_remove_tracks` and `playlists_add_tracks` address tracks by 0-based position. Positions are exact with duplicates, while URIs are not.
- **`lastModified` is not returned**: nothing in this change uses it, and library S3's milliseconds rule would need a field named `lastModifiedMs` holding an epoch value. It can be added later without a breaking change.
- **Description** (draft): "Get a stored playlist's name and tracks, paginated, each with its 0-based position in the playlist. Positions are what playlists_add_tracks and playlists_remove_tracks take. Many backends store only a URI and name per track, so durations and artists may be missing; use library_lookup on a track URI for details."

### D6. Missing or foreign playlist URIs: `explainMissingPlaylist`

A private helper in `src/tools/playlists.ts`, `explainMissingPlaylist(client, uri): Promise<never>`. It runs whenever the playlist `lookup` returns `null` in any playlist tool. It requests both scheme lists concurrently (review finding 5): `findUnhandledUris(client, [uri])` (library S5, one `core.get_uri_schemes`) and `client.call((m) => playlistsApi(m).getUriSchemes())`. Then every branch throws, all with `PLAYLIST_SOURCE = "Copy the URI exactly from playlists_list, then retry."` as the unknown-URI next step:

1. The scheme has no enabled backend: `MopidyUnknownUriError([uri], enabledSchemes, PLAYLIST_SOURCE)`.
2. The scheme is enabled but not a playlist scheme: `MopidyUnsupportedError`:
   - operation `` `use "${uri}" as a stored playlist` ``
   - reason `` `the ${scheme} backend does not store playlists (playlist URI schemes: ${list or "none"})` ``
   - next step `Use library_lookup to get its tracks, or playlists_create to make a stored playlist with them.`
3. Otherwise: `MopidyUnknownUriError([uri], undefined, PLAYLIST_SOURCE)`.

- It does not call `assertSchemesEnabled`, because that helper throws without a next step and would serialize the two requests. It follows the library S5 usage rule otherwise: the scheme check comes before the not-found error.
- A YouTube playlist URI is the usual cause of branch 2: the scheme is enabled but has no playlist provider.
- The two requests run only on this failure path. If either fails, its typed error (offline, timeout, connection lost) is returned instead (library L16, row M21).
- **Alternative considered**: adding an optional `nextStep` to `assertSchemesEnabled`. Rejected: D6 needs both scheme lists in parallel, so it uses `findUnhandledUris` directly; no other caller needs the parameter yet.

### D7. `playlists_create`

- **Input**
  - `name`: `z.string().trim().min(1).max(100)`, "Name of the new playlist (1-100 characters). Some backends adjust it, for example m3u replaces / with |; the result has the final name."
  - `uriScheme` (optional): `z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9+.-]*$/).max(32)`, "URI scheme of the backend to store the playlist in, from uriSchemes of playlists_list (for example m3u). Omit to let Mopidy choose."
  - `trackUris` (optional): `urisField(..., 100)` (library S5), "Up to 100 track, album, stored-playlist or other library URIs whose tracks become the playlist's initial tracks, in order; at most 500 tracks in total. Duplicates are kept. Not together with fromTracklist."
  - `fromTracklist` (optional): `z.boolean()`, "true to use the tracks of the current tracklist, in order, as the initial tracks (at most 500). Not together with trackUris. false is the same as omitting it."
  - `refine`: not both sources ("Use either trackUris or fromTracklist, not both."). Neither is allowed: that creates an empty playlist.
- **Steps**
  1. Outside the write queue: if a source is given, `resolveTrackSource(client, input)` (D10, D16). Unknown URIs, too many tracks, no tracks and an empty tracklist fail here, before anything is created.
  2. Inside the write queue (D13), each step after the previous:
     1. Concurrently: `playlists.getUriSchemes()` and `playlists.asList()`.
     2. No playlist schemes: throw `MopidyUnsupportedError`:
        - operation `` `create playlist "${name}"` ``
        - reason `no enabled backend stores playlists`
        - next step `Enable a Mopidy extension that stores playlists (Mopidy's bundled m3u extension does), then retry.`
     3. `uriScheme` given and not in the playlist schemes: throw `MopidyUnsupportedError`:
        - operation `` `create playlist "${name}" in ${uriScheme}` ``
        - reason `` `the ${uriScheme} backend does not store playlists (playlist URI schemes: ${list})` ``
        - next step `Use one of these schemes as uriScheme, or omit it.`
        - This prevents Mopidy's silent fallback (Hazard 2).
     4. Duplicate name: when an `asList` entry has the same name, compared after `trim()`, `normalize("NFC")` and `toLowerCase()` on both sides, throw `MopidyPreconditionError` (from `add-tracklist-tools`, D14). Only entries whose `uriScheme(ref.uri)` equals `uriScheme` count when it is given; every entry counts when it is omitted, since Mopidy's choice of backend is not known in advance.
        - operation `` `create playlist "${name}"` ``
        - reason `` `a playlist with this name already exists: "${existing.uri}"; creating it again would empty it on some backends` ``
        - next step `Use playlists_add_tracks with that URI, or choose another name.`
        - Case-insensitive, because m3u on a case-insensitive file system (macOS, Windows) maps `Mix` and `mix` to one file.
        - NFC, because the same visible name can arrive composed (`é`) or decomposed (`e` + combining accent), and macOS file systems treat both as one file. (Review fix: the first draft compared without normalizing.)
     5. `create(name, uriScheme)`. The façade omits `uri_scheme` when it is undefined. `null` throws `MopidyUnsupportedError`:
        - operation `` `create playlist "${name}"` ``
        - reason `the backend did not create it; it may not support creating playlists, or it failed (see the Mopidy log)`
        - next step `Check playlists_list, or retry with another uriScheme.`
     6. If tracks were resolved: `save({ ...created, tracks })`. `null` throws `MopidyUnsupportedError`:
        - operation `` `save the tracks of the new playlist "${created.uri}"` ``
        - reason `the playlist was created empty, but the backend did not save its tracks (see the Mopidy log)`
        - next step `Add them with playlists_add_tracks, or remove the empty playlist with playlists_delete.`
        - Any `MopidyError` from that save (timeout, JSON-RPC rejection, lost connection, offline) is rethrown as a `MopidyError` whose message is `The playlist "<created.uri>" was created, but saving its tracks failed: <original message> The new playlist may be empty; add the tracks with playlists_add_tracks, or remove it with playlists_delete.` The original message is kept whole, so a timeout still says the save "may still have been applied". (Review fix: the first draft named the created playlist only for a `null` answer.)
- **Output**: `{ uri, name?, trackCount }` from the saved playlist, or from the created one when there were no tracks.
- **Why initial tracks here**: "make a playlist of these songs" and "save what's queued" are the main uses. Folding them in saves a call, and resolving first means a typo creates nothing.
- **Why resolve outside the queue**: resolving can take seconds (YouTube lookups) and only reads. Holding the queue for it would delay every other write (D13).
- **Description** (draft): "Create a stored playlist, optionally with initial tracks: from trackUris (up to 100 track, album or stored-playlist URIs, each expanded to its tracks) or from the current tracklist (fromTracklist: true), at most 500 tracks either way. Nothing is created if any URI resolves to nothing. Fails if a playlist with the same name already exists, because some backends would empty it; add to the existing one with playlists_add_tracks instead. uriScheme picks the backend; see uriSchemes from playlists_list."

### D8. `playlists.refresh` is not exposed

It is an admin operation that reloads playlists from backend storage. On the dev server it is a no-op: the m3u `refresh` is `pass`, and m3u reads the directory on every call. It returns nothing, so an agent cannot tell when it is needed or whether it worked. This matches `library.refresh` (library D7). It can be added later as `playlists_refresh` (`readOnlyHint: false`) without a breaking change.

### D9. Edit tools instead of a raw save

`playlists.save` replaces the whole track list. A `playlists_save(uri, trackUris)` tool would make the agent send every track. With pagination (50 per page) or a long playlist, an agent that sends what it saw silently drops the rest, which is the failure the proposal must prevent. So the server does read-modify-write itself, and the agent only states the change:

- `playlists_add_tracks` (D10) inserts tracks.
- `playlists_remove_tracks` (D11) removes positions, each checked against the expected URI.
- Every edit reads the whole playlist with `lookup` (never a page) and saves the tracks exactly as `lookup` returned them, with the `__model__` tags and fields unchanged, plus or minus the edit. The playlist's `uri` and `name` are sent unchanged, so m3u never renames the file.
- The `lookup` and the `save` are sent back to back, with nothing awaited in between but the edit itself (review finding 4).
- Edits run one at a time per server process (D13).

**Alternatives considered:**
- A raw `playlists_save` with an `expectedTrackCount` guard. Rejected: it still asks the agent to page through and resend everything, and the guard does not catch reordering.
- One `playlists_update` tool with nested `add` / `remove` / `rename` objects. Rejected: nested inputs are harder for an LLM to fill (the reason library D3 gives for flat fields), and the annotations differ (remove is destructive, add is not).
- Rename and move: not in this change (proposal Out of Scope). Rename needs its own collision check, because m3u `save` replaces an existing file with the new name. Both can be added later as `playlists_rename` / `playlists_move_tracks`.

### D10. `playlists_add_tracks`, `resolveTrackUris` and the 500-track limit

- **Input**
  - `uri` (`uriField`): "Playlist URI from playlists_list."
  - `trackUris` (optional): `urisField(..., 100)`, "Up to 100 track, album, stored-playlist or other library URIs to add; each is expanded to its tracks, in order, at most 500 tracks in total. Duplicates are kept. Not together with fromTracklist."
  - `fromTracklist` (optional): `z.boolean()`, "true to add the tracks of the current tracklist, in order (at most 500). Not together with trackUris. false is the same as omitting it."
  - `position` (optional): `z.number().int().min(0)`, "0-based position to insert the tracks at (0 = start); the track there and later ones move down. Omit to append."
  - `superRefine`: exactly one source ("Provide either trackUris or fromTracklist: true."). Repeated in the description.
- **`MAX_TRACKS_PER_EDIT = 500`**, a module constant in `src/tools/playlists.ts`, applies to every track source of both tools. A channel or a large remote playlist can expand to thousands of tracks, and the whole list is resent on every save. 500 is ten times the default page. It is a constant, not an option.
- **`resolveTrackSource(client, { trackUris, fromTracklist })`** (private, `src/tools/playlists.ts`, shared by D7 and D10) calls `resolveTrackUris` or `readTracklistTracks` (D16) and returns `TrackModel[]`.
- **`resolveTrackUris(client, uris)`** (private):
  1. `{ uris: expanded, emptyPlaylists } = await expandPlaylistUris(client, uris)` (tracklist D10, D14): each URI whose scheme is a playlist URI scheme and whose `playlists.lookup` returns a playlist is replaced by that playlist's track URIs, in order. Every other URI passes through unchanged, including a playlist-scheme URI whose `lookup` returns `null` (tracklist D4: Spotify track URIs share the playlist scheme). `emptyPlaylists` lists the distinct inputs whose playlist has no tracks, in input order. Request errors propagate. Nothing is written.
  2. `expanded` is empty (every input was an empty stored playlist): throw `emptyPlaylistsError("add tracks", emptyPlaylists)` (tracklist D10). Its message is `Cannot add tracks: "m3u:Empty.m3u8" is an empty playlist. Choose another playlist, or add tracks to it first.` (`are empty playlists` for several, listed with `quoteItems`).
     - Otherwise `emptyPlaylists` is ignored: an empty stored playlist next to sources that have tracks adds nothing and is not an error, as with `tracklist_add`. It is not reported in the output (decision below).
  3. `expanded.length > 500`: throw the too-many error (below) before any library request.
  4. Look up the de-duplicated `expanded` URIs in one `client.call((mopidy) => libraryApi(mopidy).lookup(unique))` (library S2).
  5. Map each expanded URI, duplicates included and in order, to its tracks.
  6. If any maps to `[]`: `await assertSchemesEnabled(client, notFound)`, then throw `MopidyUnknownUriError(notFound)` with the default library next step (library S5 usage rule). Nothing is written.
     - A stored-playlist URI that no playlist backend knows (`m3u:Gone.m3u8`) reaches this step unchanged from step 1. `library.lookup` returns `[]` for it (Context, revision 1), so it is named here, as `tracklist_add` names it (tracklist D4 step 5). This costs one `library.lookup` entry on a failure path.
  7. If the total exceeds 500, throw the too-many error.
  8. Return the `TrackModel`s exactly as `lookup` returned them, so `save` receives valid `Track` models.
- **Too-many error**: `MopidyPreconditionError`:
  - operation `` `add ${count} tracks` ``
  - reason `at most 500 tracks can be added in one call`
  - next step `Add fewer URIs per call; a single URI with more than 500 tracks cannot be added.`
- **Steps**
  1. Outside the write queue: `tracks = await resolveTrackSource(client, input)`.
  2. Inside the write queue, back to back: `lookup(uri)` (`null` goes to D6), the position check, then `save`.
     - A `position` greater than the track count throws `MopidyPreconditionError`:
       - operation `` `add tracks at position ${position} of "${uri}"` ``
       - reason `` `the playlist has ${count} tracks` ``
       - next step `` `Use a position from 0 to ${count}, or omit position to append.` ``
     - `save({ ...playlist, tracks: [...before, ...tracks, ...after] })`. `null` throws `MopidyUnsupportedError`:
       - operation `` `save playlist "${uri}"` ``
       - reason `the backend did not save it; it may be read-only, or it failed (see the Mopidy log)`
       - next step `Check the playlist with playlists_get before retrying.`
- **Output**: `{ uri, name?, added, position, trackCount }`. `uri` and `name` come from the saved playlist. `position` is where the first added track now is.
- **Why resolve first** (review finding 4): the previous order (lookup, resolve, save) left the resolution time, seconds for YouTube, between reading and writing the playlist, so another Mopidy client's edit in that window was lost. Now only one round trip separates them. A missing playlist is now reported after the tracks are resolved; that costs a lookup on a failure path only.
- **Why expand URIs**: an album URI stored as one playlist entry is not a track, and Mopidy's tracklist `add` expands URIs the same way. Expanding also gives each entry a name that m3u stores in `#EXTINF`.
- **Why expand stored playlists through the shared helper**: `library.lookup` returns `[]` for an m3u URI (Context, revision 1), so without it "add my Focus playlist to Road trip" would fail as unknown. The helper is owned by `add-tracklist-tools` (decision D-D) so `tracklist_add` and these tools expand the same way. It is called directly, not wrapped (tracklist D10).
- **Decision: `emptyPlaylists`**. Error only when every source is an empty stored playlist (step 2), with the builder `tracklist_add` uses, so both tools word it the same. Empty playlists among other sources are skipped silently, which is what the earlier `string[]` contract did too.
  - The operation is the fixed `add tracks`, because `resolveTrackUris` is shared by `playlists_create` and `playlists_add_tracks` and does not know the target. It matches the too-many error's `add ${count} tracks`.
  - **Alternative considered**: an `emptyPlaylists: string[]` output field on both tools, as `tracklist_add` has. Not taken in this reconciliation pass, because it changes both output schemas and their specs. The agent can compare `added` with what it expected. The field can be added later without a breaking change.
- **Why all-or-nothing on unknown URIs**: a partial write would leave the agent unsure which tracks landed. `library_lookup` reports partial results instead because it is read-only.
- **Description** (draft): "Add tracks to a stored playlist without touching its existing tracks, either from trackUris (up to 100 track, album or stored-playlist URIs, each expanded to its tracks) or from the current tracklist (fromTracklist: true), at most 500 tracks per call. Appends by default; position inserts at that 0-based index. Nothing is saved if any URI resolves to nothing. Works only for playlists from playlists_list."

### D11. `playlists_remove_tracks`

- **Input**
  - `uri` (`uriField`): "Playlist URI from playlists_list."
  - `tracks`: `z.array(z.object({ position: z.number().int().min(0).describe(...), uri: uriField(...) })).min(1).max(200)`, refined so positions are unique ("Each position may appear only once.").
    - Field descriptions: `tracks`: "Tracks to remove, each as its 0-based position and the track URI at that position, both from playlists_get." `position`: "0-based position of the track in the playlist." `uri`: "URI of the track expected at that position."
- **Steps** (inside the write queue, back to back): `lookup(uri)` (`null` goes to D6). Every entry is checked before anything is saved:
  - a position at or past the track count, or a track at that position whose `uri` differs from the expected one, throws `MopidyPreconditionError`:
    - operation `` `remove tracks from "${uri}"` ``
    - reason: `` `position ${p} holds "${actual}", not "${expected}"; the playlist may have changed since it was read` `` or `` `position ${p} is past the end; the playlist has ${count} tracks` ``
    - next step `Call playlists_get again and retry with the current positions.`
  - Then save the tracks whose index is not in the set, in order. `null` gives the D10 save error.
- **Output**: `{ uri, name?, removed, trackCount }`.
- **Why position plus URI**: positions are exact with duplicate tracks, and the URI check turns a stale position into a refusal instead of removing the wrong track. That matters across pages and against other Mopidy clients, which D13 does not cover.
- **Alternative considered**: remove by URI (every occurrence). Rejected: it cannot remove one of two copies, and it hides how many were removed.
- **Alternative considered**: an `expectedLastModified` token. Rejected: `last_modified` is optional per backend, and the per-entry URI check works everywhere.
- **Description** (draft): "Remove tracks from a stored playlist by their 0-based positions from playlists_get. Each entry also names the track URI expected at that position; if any does not match (the playlist changed), nothing is removed. Other tracks keep their order."

### D12. `playlists_delete`

- **Input**: `uri` (`uriField`): "Playlist URI from playlists_list."
- **Steps** (inside the write queue, D13, back to back):
  1. `lookup(uri)`. `null` goes to D6, so a missing playlist is "not found" and a YouTube playlist is "not a stored playlist". Nothing is deleted.
  2. `delete(uri)`. `false` throws `MopidyUnsupportedError`:
     - operation `` `delete playlist "${uri}"` ``
     - reason `the backend did not delete it; it may be read-only, or it failed (see the Mopidy log)`
     - next step `Check playlists_list to see whether it still exists.`
- **Output**: `{ uri, name?, trackCount }` of the deleted playlist, from step 1, so the agent can confirm to the user what was deleted.
- **Why look up first**: Mopidy's `delete` returns `false` both for a missing playlist and for a refusal, and returns `false` without a check for any URI whose scheme has no playlist backend. The lookup separates "not found" from "refused" and supplies the name and track count. It costs one request on a rare operation.
- **No confirmation input** (such as repeating the name): `destructiveHint: true` lets MCP clients ask the user, and an LLM would fill a confirmation field automatically anyway.
- **Description** (draft): "Delete a stored playlist permanently. Returns the deleted playlist's uri, name and track count. Its tracks stay in the library; only the playlist is removed."

### D13. One playlist write at a time per server process

`src/tools/playlists.ts` keeps a `WeakMap<MopidyClient, { tail: Promise<void>; size: number }>` as a write queue. `exclusive(client, fn)`:
1. Notes `waited = size > 0` and increments `size`.
2. Chains after `tail`, whether the previous write succeeded or failed, and stores the settled-and-caught promise as the new `tail`.
3. When its turn comes: if `waited` and `!client.isOnline()`, throws `MopidyOfflineError(client.url)` at once without sending anything (review finding 8). Otherwise runs `fn`.
4. Decrements `size` when `fn` settles.

What runs inside it:
- `playlists_create`: steps 2.1-2.6 of D7.
- `playlists_add_tracks`: `lookup`, position check, `save`.
- `playlists_remove_tracks`: `lookup`, checks, `save`.
- `playlists_delete`: `lookup`, `delete`.
- Not inside: track resolution and the tracklist read (D10 step 1, D16). They only read, can be slow, and run concurrently. Read tools do not use the queue.

Reasons:
- **Why**: over Streamable HTTP, several agents share one `MopidyClient` (bootstrap D2). Two concurrent `playlists_add_tracks` calls on one playlist would both read the old tracks, and the second save would drop the first call's tracks. That is the silent loss D9 exists to prevent.
- **Why per client, in a `WeakMap`**: there is one client per process in production. Tests create a client per test, so the queue never leaks between tests.
- **Why all writes, not per URI**: writes are rare and short. One queue also serializes `playlists_create` duplicate-name checks, and avoids keying on URIs that a save may change.
- **Why fail fast when offline**: without it, N queued writes each wait the full 5 s connection wait in turn, so the last one fails after N×5 s. With it, the first write in line waits 5 s as every tool does, and those behind it fail as soon as it does. A write that never ran was never sent, so the offline message ("retry") is accurate.
  - **Alternative considered**: one shared deadline for the whole queue. Rejected: more state for the same outcome in practice.
  - **Alternative considered**: a "known offline" fast path in `MopidyClient` for every tool. Rejected here: it changes the bootstrap client's wait semantics for all capabilities; a separate change could propose it.
- **A failed write does not block**: the tail is the settled-and-caught promise, so a rejection (Mopidy error, timeout, connection lost) lets the next write run.
- **Why no library**: the queue is a few lines over a promise chain; `p-limit` or `async-mutex` would add a dependency for that.
- **Cost**: a write waits for earlier writes. Each Mopidy request inside keeps its own `callTimeoutMs`, so a stuck write delays the queue by at most its request timeouts.
- **Deterministic concurrency test** (review finding 7). `core.playlists.lookup` is scripted with a function that returns `gate.then(() => structuredClone(stored))`; the fake adopts a returned promise because `invoke` resolves with `Promise.resolve(answer())`. The test:
  1. starts both `callTool`s without awaiting them,
  2. waits until `fake.calls` holds two `core.library.lookup` calls, so both handlers have resolved their tracks and reached the queue,
  3. waits one `setImmediate` turn, so that a handler not held back by a queue would have sent its `core.playlists.lookup` (everything after `library.lookup` is microtasks),
  4. asserts that exactly one `core.playlists.lookup` has been sent, then opens the gate,
  5. awaits both results and asserts the saved playlist holds A, B and C.
  Without the queue, step 4 sees two lookups and both saves start from `[A]`, so the test fails for both reasons.

### D14. Shared code: reused and added

**Reused from `add-tracklist-tools`, not redefined** (lead decisions D-A, D-C, D-D):
- `MopidyPreconditionError(operation, reason, nextStep)` in `src/mopidy/errors.ts`, message `Cannot <operation>: <reason>. <nextStep>`, and the `server-runtime` requirement that introduces the precondition category. This change does not modify that requirement. The duplicate-name, position, stale-position and too-many errors (D7, D10, D11, D16) construct it directly, because their wording is about playlists.
- Two builders from `src/mopidy/errors.ts` (tracklist D10):
  - `emptyTracklistError(operation)`: reason `the tracklist is empty`, next step `Add tracks with tracklist_add first.` Used by D16 with operation `save the tracklist as a playlist`.
  - `emptyPlaylistsError(operation, uris)`: reason `<uris> is an empty playlist` or `<uris> are empty playlists`, next step `Choose another playlist, or add tracks to it first.` Used by D10 step 2 with operation `add tracks`.
  - Not used: `positionOutOfRangeError`, `notInTracklistError`, `tracklistChangedError` and `tracklistFullError`. Their reasons and next steps name the tracklist and tracklist tools, so they would misdirect an agent editing a playlist.
- `quoteItems(items)` in `src/mopidy/errors.ts`, which renders URI lists (at most five, then `and N more`) for `MopidyUnknownUriError` and the builders. The `nextStep` addition below keeps `MopidyUnknownUriError` rendering its lists with it.
- `tracklistApi` in `src/mopidy/tracklist.ts`: `getLength(): Promise<number>` and `slice(start, end): Promise<TlTrackModel[]>`, both already there.
- `playlistsApi` in `src/mopidy/playlists.ts`, which `add-tracklist-tools` creates with only `lookup(uri): Promise<PlaylistModel | null>` and `getUriSchemes(): Promise<string[]>`. This change extends it (below).
- `expandPlaylistUris(client: MopidyClient, uris: readonly string[]): Promise<{ uris: string[]; emptyPlaylists: string[] }>` in `src/tools/uri.ts`, with the contract in D10 step 1. `resolveTrackUris` calls it directly.
- `PlaylistModel` in `src/mopidy/models.ts`: `{ __model__: "Playlist"; uri: string; name: string | null; tracks: TrackModel[]; last_modified: number | null }`. This change does not add or redefine it.
- In `test/helpers/fake-mopidy.ts`: the `tracklist` object, the `playlists` object with `lookup` and `getUriSchemes`, `fake.playlistUriSchemes` (default `["m3u"]`, the default answer to `core.playlists.get_uri_schemes`, like `fake.uriSchemes`), and `fake.failOn(method, message, data?)`.

**Added by this change** (additive; no existing behaviour changes):
- `src/mopidy/errors.ts`: `MopidyUnknownUriError(uris, enabledSchemes?, nextStep?)`. The optional `nextStep` replaces the closing sentence in both messages (review finding 5):
  - without schemes: `Mopidy found nothing for <list>. <nextStep>` (default `Copy the URI exactly from library_search or library_browse results, then retry.`)
  - with schemes: `No enabled Mopidy backend handles <list>. Enabled URI schemes: <a, b>. <nextStep>` (default `Use a URI with one of these schemes, for example from library_search or library_browse.`)
  - Existing callers pass no `nextStep` and keep their messages. The `server-runtime` delta modifies "Unknown URI errors name the enabled schemes" accordingly.
- `src/mopidy/mixer.ts` (new, library S2): `mixerApi(mopidy)` with `getVolume(): Promise<number | null>`, `setVolume(volume: number): Promise<boolean>`, `getMute(): Promise<boolean | null>`, `setMute(mute: boolean): Promise<boolean>`.
- `src/mopidy/playlists.ts` (extended, library S2): `asList(): Promise<RefModel[]>`, `create(name, uriScheme?): Promise<PlaylistModel | null>`, `save(playlist: PlaylistModel): Promise<PlaylistModel | null>`, `delete(uri): Promise<boolean>`. `save` takes `PlaylistModel` with `TrackModel[]`, so `Ref`s cannot be sent (the dev server answered HTTP 500 to that).
- `test/helpers/fake-mopidy.ts`: a `mixer` object (`getVolume`, `setVolume`, `getMute`, `setMute`) and the methods `asList`, `create`, `save`, `delete` on the existing `playlists` object, next to `lookup` and `getUriSchemes`, routed through `invoke` under their Mopidy names (`core.mixer.get_volume`, ..., `core.playlists.delete`).
- Private to `src/tools/playlists.ts`: `explainMissingPlaylist` (D6), `resolveTrackSource`, `resolveTrackUris` (D10), `readTracklistTracks` (D16), `exclusive` (D13), `MAX_TRACKS_PER_EDIT`. Each is used by at least two tools; none is exported, because no other capability needs them.

### D15. No new dependency

Clamping, the write queue, and position bookkeeping are each a few lines. Everything else is the shared code above, mopidy.js and zod.

### D16. `fromTracklist`: saving the tracklist as a playlist

Owned by this change (lead decision D-E).

- **Input**: `fromTracklist` on `playlists_create` (D7) and `playlists_add_tracks` (D10), mutually exclusive with `trackUris`.
- **`readTracklistTracks(client)`** (private), outside the write queue: one `client.call` running `tracklistApi(mopidy).getLength()` and `tracklistApi(mopidy).slice(0, MAX_TRACKS_PER_EDIT + 1)` in parallel.
  - The slice has no entries: throw `emptyTracklistError("save the tracklist as a playlist")` (D14). Its message is `Cannot save the tracklist as a playlist: the tracklist is empty. Add tracks with tracklist_add first.`
  - The slice has 501 entries: throw `MopidyPreconditionError`:
    - operation `save the tracklist as a playlist`
    - reason `` `the tracklist has ${length} entries, and at most 500 tracks can be added in one call` ``
    - next step `Add its tracks with trackUris in parts of at most 500 (tracklist_list gives their URIs).`
  - Otherwise return `slice.map((entry) => entry.track)`: the `Track` models in tracklist order, without tlids. `save` accepts them (Context, revision 1).
- Then the tool continues exactly as with `trackUris`: the same queue, name checks, position check and save.
- **Why `slice(0, 501)` and not `get_tracks`**: the tracklist can hold 10,000 entries, several MB (tracklist design, Context "Size"). Slicing one past the limit detects "too long" while transferring at most 501 entries. `getLength()` only supplies the exact length for the message; a concurrent tracklist change between the two reads can make that number slightly off, which is harmless.
- **Why not through `library.lookup`**: the tracklist already holds `Track` models. Looking them up again would cost a request and could fail for streams or placeholders that are already queued.
- **Snapshot semantics**: the tracklist is read once. Changes after the read are not in the playlist. The tracklist itself is never changed.
- **Alternative considered**: a separate `playlists_save_tracklist` tool. Rejected: it would duplicate the create/append choice, the name checks and the position input. One flag on the two existing tools reuses all of them.

## Reuse of shared code

| Shared piece | Used here for |
|---|---|
| library S1 `src/mopidy/models.ts` | `TrackModel`, `RefModel`, `TlTrackModel`; `PlaylistModel` (added by `add-tracklist-tools`, D14) |
| library S2 `controller()` and `libraryApi(mopidy).lookup` | the `mixerApi` façade and the `playlistsApi` extensions; resolving `trackUris` (D10) |
| library S3 `formatTrack` / `trackOutput`, `formatRef` / `refOutput` | playlist tracks (with `position`), playlist list entries (with their own `type` description, D4) |
| library S4 `pageInput` / `pageOutput` / `paginate` (50 / 200) | `playlists_list`, `playlists_get` |
| library S5 `uriField`, `urisField`, `uriScheme`, `findUnhandledUris`, `assertSchemesEnabled` | every URI input; D6; D10 unknown track URIs; D7 duplicate check by scheme |
| library S6 `MopidyUnknownUriError`, `MopidyUnsupportedError` | not found / no backend; mixer unavailable, foreign backend, backend declined (D14 adds the next step) |
| library S7 `respond`, `calls`, `unexpectedCalls`, `hangNext`, `failNext`, `goOffline` | every tool test; `afterEach` asserts `unexpectedCalls` is empty in `src/tools/mixer.test.ts` and `src/tools/playlists.test.ts` |
| tracklist `MopidyPreconditionError`, `emptyTracklistError`, `emptyPlaylistsError`, `quoteItems` | duplicate name, stale or out-of-range position, too many tracks (direct); empty tracklist (D16); only empty stored playlists (D10); URI lists in messages |
| tracklist `tracklistApi` (`getLength`, `slice`) | `fromTracklist` (D16) |
| tracklist `playlistsApi` (`lookup`, `getUriSchemes`), `PlaylistModel`, `expandPlaylistUris` (`src/tools/uri.ts`) | every playlist read; stored-playlist `trackUris` (D10) |
| tracklist fake `tracklist`, `playlists`, `playlistUriSchemes`, `failOn` | scripting the tracklist read; the default playlist schemes for every `trackUris` test; Mopidy errors on one method (M4 tests) |

## Failure modes

Each row names the tests that cover it.

| # | Situation | Outcome |
|---|---|---|
| M1 | Mopidy offline | Every request waits up to 5 s, then `isError` with the offline message; nothing is sent. Track resolution and the tracklist read happen before the queue and wait concurrently. In the queue, the first write waits 5 s; writes that waited behind it fail at once (D13). Tests: "Mixer state while Mopidy is offline", "List playlists while Mopidy is offline", "Queued playlist writes fail fast while Mopidy is offline" |
| M2 | Reconnect during a call | Connection back within 5 s: the call proceeds (bootstrap client tests). Socket closes mid-request: `MopidyConnectionLostError`, "outcome is unknown; check the current state". For a save, the playlist may or may not have changed. The queue moves on. Test: "Connection lost during a playlist save" |
| M3 | Call timeout | `isError` timeout after `callTimeoutMs` for the stuck request; "may still have been applied". Multi-request tools (mixer set with read-back, playlist edits) fail at the step that timed out; earlier writes in the same call stay applied (M20). Tests: "Volume change times out", "Playlist save times out", and the D6 timeout test (M21) |
| M4 | Mopidy JSON-RPC error | `MopidyServerError` with `<type>: <message>` (library D8), for example `ValidationError: Expected number smaller or equal to 100, not 101` if a value slipped past zod. Later steps of the same call are not sent. Tests: "Mopidy rejects a volume change", "A failed playlist write does not block the next one" |
| M5 | Invalid input: volume outside 0-100 or not an integer, `volume` with `volumeChange`, empty set call, blank or 101-character name, malformed URI, more than 100 `trackUris`, both or neither track source, duplicate remove positions, `limit` out of range | SDK input validation `isError`; handler not called; nothing sent. Tests: "Volume input out of range or contradictory", "Both or neither track source is rejected", "Duplicate positions are rejected" |
| M6 | Unknown URI: scheme without a backend | Playlist URI: `MopidyUnknownUriError` listing the enabled schemes and naming `playlists_list` (D6). Track URI that resolves to nothing: the same error, with the library next step, from `assertSchemesEnabled` (D10); nothing written. Tests: "Playlist URI whose scheme has no backend", server-runtime scenarios |
| M7 | Unknown URI: enabled scheme, missing item | Playlist URI: `MopidyUnknownUriError` pointing to `playlists_list` (D6). Track URI: `MopidyUnknownUriError` pointing to the library tools; nothing written. Stored-playlist URI in `trackUris` that does not exist: `expandPlaylistUris` passes it through, `library.lookup` finds nothing for it, and the D10 step 6 unknown-URI error names it; nothing written. Deleting an already deleted playlist gives the same as a missing one. Tests: "Playlist not found", "Unknown track URI adds nothing", "Unknown stored playlist in trackUris adds nothing", "Add to a playlist that does not exist", "Remove tracks from a playlist that does not exist", "Delete a playlist that does not exist" |
| M8 | Playlist URI of a backend without stored playlists (YouTube) | `MopidyUnsupportedError` naming the playlist schemes and suggesting `library_lookup` (D6). Test: "URI of a backend without stored playlists" |
| M9 | Backend does not support the operation | Mixer: `set_*` false or volume null for a relative change: `MopidyUnsupportedError` naming the `[audio] mixer` setting. Playlists: no playlist backend, `uriScheme` without playlists, `create` null, `save` null, `delete` false: `MopidyUnsupportedError` with the specific next step (D7, D10, D12). Tests: "Mopidy has no mixer", "Mute rejected by the mixer", "No backend stores playlists", "Create in a scheme without playlist support", "Backend declines to create", "Add to a playlist on a backend that cannot save", "Backend refuses to delete" |
| M10 | Backend raises inside Mopidy | Core logs and swallows it, so it shows as M7 or M9; those messages mention the Mopidy log |
| M11 | Empty results | No playlists: empty page and `uriSchemes` (possibly `[]`), no error. Empty playlist: `tracks: []`, `total: 0`. Mixer nulls in `mixer_get_state`: returned as null, no error. Empty tracklist with `fromTracklist`: the empty-tracklist precondition error; nothing created or saved. Only empty stored playlists in `trackUris`: `emptyPlaylistsError` naming them; nothing written. Empty stored playlists next to other sources: skipped, no error (D10). Tests: "No playlists", "Mixer state unknown", "Save an empty tracklist", "Empty stored playlist adds nothing", "Empty stored playlist next to other tracks is skipped" |
| M12 | Partial results | `trackUris` partly unknown: all-or-nothing, nothing saved. A stored playlist in `trackUris` holding one URI that no longer resolves (for example a disabled backend's URI): the unknown-URI error names that inner URI; nothing saved. `as_list` with one failing backend: Mopidy drops that backend's playlists silently (logged); not detectable |
| M13 | Concurrent calls | Playlist writes through this server run one at a time (D13), so concurrent edits all apply. Reads, track resolution and tracklist reads run concurrently. Concurrent `volumeChange` calls can race (both read 40, both set 50); accepted, the result shows the final volume. Other Mopidy clients: an edit between our `lookup` and `save` (one round trip, D9) is lost; the remove URI check catches stale positions; **a save re-creates a playlist that another client deleted** in that window (Hazard 3). A tracklist change after the `fromTracklist` read is not in the playlist (snapshot). Tests: "Concurrent additions to one playlist keep both", "Track URIs are resolved before the playlist is read" |
| M14 | Name collision on create | `MopidyPreconditionError` naming the existing URI; nothing created (Hazard 1). Test: "Create refuses an existing name" |
| M15 | `uriScheme` that stores no playlists | `MopidyUnsupportedError` listing the playlist schemes; Mopidy's silent fallback never happens (Hazard 2) |
| M16 | Large playlists and sources | `playlists_get` pages over the full list (Mopidy sends it each time). Edits resend the full list on save. More than 500 tracks from any source, including a tracklist of more than 500 entries: `MopidyPreconditionError` before creating or saving. Tests: "Too many tracks in one addition", "Too many tracks in a new playlist", "Tracklist too long to save" |
| M17 | Offset past the end, `position` past the end | `playlists_list` / `playlists_get`: empty page, `nextOffset: null`. `playlists_add_tracks`: `MopidyPreconditionError` stating the track count. `playlists_remove_tracks`: the same, nothing saved. Tests: "Position beyond the end is rejected", "Position past the end is rejected" |
| M18 | Stale positions in remove | `MopidyPreconditionError` naming the position and both URIs, suggesting `playlists_get`; nothing saved. Test: "Stale position is rejected" |
| M19 | Mixer not ready (software mixer before audio starts) | `mixer_get_state` returns nulls; `mixer_set_state` gives the M9 error. A retry after startup works |
| M20 | A later step fails after an earlier write | Mixer: with `mute: true`, mute set then the volume fails: the error is returned and Mopidy stays muted; with `mute: false`, volume set then unmute fails: the volume stays changed. Create with tracks: created, then save answers null, times out, is rejected or loses the connection: the error names the created URI, keeps the original error's wording ("may still have been applied" for a timeout) and offers `playlists_add_tracks` or `playlists_delete` (tests in task 5.1) |
| M21 | The scheme-check request fails (D6, D10) | Its own typed error (offline, timeout, connection lost) is returned instead (library L16). Test in task 3.2 |
| M22 | Malformed model sent to `save` | Prevented by the façade types (`PlaylistModel`, `TrackModel[]` from `lookup` or the tracklist). The dev server answered `Ref` tracks with HTTP 500, which over WebSocket would surface as a timeout (M3) |

## Risks / Trade-offs

- [The duplicate-name check races with other Mopidy clients] → The check and the create are two requests. A playlist created in between by an MPD client is still emptied by m3u. The window is milliseconds. Writes through this server are serialized (D13).
- [m3u name mapping] → A name with `/` is stored with `|`, so `a/b` does not match an existing `a|b` and would replace it. This is rare and backend-specific; the description says the result carries the final name.
- [Lost updates from other clients] → Between `lookup` and `save`, another Mopidy client's edit can be overwritten. The window is one round trip (D9, D10). Mopidy has no compare-and-swap; documented as a non-goal.
- [A save re-creates a playlist that another client deleted] → If another client deletes the playlist between our `lookup` and `save`, m3u's `save` writes the file again (Hazard 3), so the delete is undone without notice. Same one-round-trip window and same root cause as above; not detectable without compare-and-swap.
- [Fail-fast during a brief reconnect] → A write queued behind one that lost the connection fails as offline even if Mopidy is back a second later (mopidy.js retries after 1 s). It was never sent, the message says to retry, and the alternative is N×5 s waits.
- [Track metadata lost on save] → m3u keeps only URI and name, so `playlists_get` shows no durations for m3u. The description points to `library_lookup`.
- [Read-back may differ from the request] → A hardware mixer may round the volume; the read-back shows the real value. That is intended.
- [Queue delays] → A slow write (large playlist on a slow backend) delays other writes in the same process. Writes are rare, slow resolution happens outside the queue, and each request is bounded by `callTimeoutMs`.
- [Shared names come from `add-tracklist-tools`] → D14 uses the names of its final design D10. If the merged code differs from them, the implementer stops and updates D10/D14/D16 before writing code.
- [Merge and archive order] → `add-tracklist-tools` merges and archives first (lead decision D-F). Its `server-runtime` delta modifies only "Expected failures are tool results" and adds the two precondition requirements. This change's delta modifies only "Unknown URI errors name the enabled schemes", which is in the main spec now and which tracklist leaves unchanged, so the two deltas do not overlap and `openspec validate --strict` passes on its own. The default messages stay byte-identical, as tracklist D10 requires of `MopidyUnknownUriError`.

## Migration Plan

None. Only new tools are added. The shared error change is additive: an optional constructor argument.
