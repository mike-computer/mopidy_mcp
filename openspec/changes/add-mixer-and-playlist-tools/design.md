# Design

## Context

Motivation is in proposal.md (Why). Behaviour is in `specs/mixer`, `specs/playlists` and `specs/server-runtime`. This document covers how.

This change builds on `add-library-tools` (must be merged and archived first) and reuses its "Shared conventions for later capabilities" S1-S7 by name; see "Reuse of the shared conventions" below. From `add-server-bootstrap` it uses `MopidyClient.call(fn)` (bounded wait, per-call timeout, error mapping), `defineTool` / `registerTools` in `src/tools/registry.ts` (maps every `MopidyError` subclass through `toErrorResult()`), and `ALL_TOOLS` in `src/server.ts`.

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

Observed with real calls. The volume was restored to its original 100 and unmuted afterwards, and every probe playlist was deleted.

- **Mixer** (software mixer, `fakesink`)
  - `get_volume` returned `100`, `get_mute` `false`. `set_volume {volume: 37}` returned `true`, and a following `get_volume` returned `37`. `set_mute {mute: true}` returned `true`; volume stayed 37, so mute and volume are independent. `set_volume {volume: 0}` did not change mute.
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
  - `create` with `"mcp/probe slash"` created `m3u:mcp%7Cprobe%20slash.m3u8` named `mcp|probe slash`, because m3u replaces the path separator with `|`. `MCP-Probe-A1` and `mcp-probe-a1` were separate playlists on this Linux file system.
  - `lookup`, `get_items` and `delete` of `m3u:does-not-exist.m3u8`, `youtube:playlist:PLzzz...`, `bogus:x` and `m3u:../../etc/passwd` all returned `null` / `null` / `false`.
  - `lookup "notauri"` returned `null`, while `get_items` and `delete` of `"notauri"` gave `ValidationError: Expected a valid URI, not 'notauri'`.
  - `save` of a playlist with URI `youtube:playlist:PLx` or `bogus:x` returned `null`. Deleting an already deleted playlist returned `false`.
  - `refresh` and `refresh {uri_scheme: "bogus"}` returned `null`. The m3u provider's `refresh` is `pass`.
- **Source** (`mopidy/core/_playlists.py`, `_exts/m3u/playlists.py`, `translator.py`):
  - Core swallows and logs backend exceptions, so a failing backend looks like `None` / `False`.
  - m3u `save` renames the file when `playlist.name` differs from the file name. The returned URI then changes, and an existing file with the new name is replaced.
  - m3u `save` writes to a temporary file and renames it, so a failed save leaves the old file intact.
  - `delete` returns `True` when a backend returns `None` (legacy).

### Library constraints (installed versions)

- **`mopidy` 1.3.0**
  - `mopidy.mixer` and `mopidy.playlists` are typed optional (undefined before the API loads).
  - Methods are generated from `core.describe` with camelCase names (`src/mopidy.js` `_createApi`): `getVolume()`, `setVolume({ volume })`, `getMute()`, `setMute({ mute })`, `asList()`, `getUriSchemes()`, `lookup({ uri })`, `create({ name, uri_scheme })`, `save({ playlist })`, `delete({ uri })`.
  - A call with no argument sends no `params`. A single object is sent as named params, and its keys stay snake_case (`uri_scheme`).
  - The `.d.ts` types `Playlist.name` and `last_modified` as non-null, and the mixer getters' results correctly as nullable.
- **`zod` 4.6.7**: `ZodObject.superRefine()` and `.refine()` return `this`, so refined input schemas still satisfy `defineTool`'s `ZodObject` constraint (as in `library_search`).
- **`@modelcontextprotocol/server` 2.5.0**: input that fails the schema, including a refinement, becomes an `isError` result without calling the handler.

## Goals / Non-Goals

**Goals:**
- Two mixer tools cover every volume and mute request in one call.
- Playlist edits cannot drop tracks the agent did not see, overwrite another playlist, or land in a backend the agent did not choose.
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
| `playlists.get_uri_schemes` | exposed as the `uriSchemes` field of `playlists_list`; also used by `playlists_create` and the missing-playlist explanation (D6). Not a separate tool: it is only useful next to the playlist list or for `uriScheme`, and a lone tool would cost a round trip |
| `playlists.lookup` | exposed via `playlists_get`; also the read step of `playlists_add_tracks`, `playlists_remove_tracks`, `playlists_delete` |
| `playlists.get_items` | not exposed: `lookup` returns the same entries plus the name, and gives the `Track` models that `save` needs (D5) |
| `playlists.create` | exposed via `playlists_create` |
| `playlists.save` | exposed only through `playlists_create` (`trackUris`), `playlists_add_tracks` and `playlists_remove_tracks`; no raw save tool (D9) |
| `playlists.delete` | exposed via `playlists_delete` |
| `playlists.refresh` | not exposed: see D8 |
| `library.lookup` | used internally to resolve `trackUris` (via `libraryApi(mopidy).lookup`, S2); exposed by `add-library-tools` |
| `core.get_uri_schemes` | used internally by `assertSchemesEnabled` (S5) |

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
- **Calls**: `getVolume()` and `getMute()` as two concurrent `client.call`s through `mixerApi` (S2).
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
  2. If a target volume exists: `setVolume(target)`. `false` throws `MopidyUnsupportedError`.
  3. If `mute` is given: `setMute(mute)`. `false` throws `MopidyUnsupportedError`.
  4. Read-back: `getVolume()` and `getMute()` concurrently. Output as in D2.
- **Volume before mute**: an "unmute and set volume to 30" request then never plays briefly at the old, possibly loud, volume.
- **Why read back** instead of echoing the input: the caller learns the untouched value (mute after a volume change) and what the mixer actually applied, for two cheap requests.
- **Unsupported messages** (S6 template `Mopidy cannot <operation>: <reason>. <nextStep>`):
  - operation `set the volume` / `change the volume` / `mute` / `unmute`
  - reason: `Mopidy has no working mixer (it reported the change as failed)`, or `Mopidy reports the current volume as unknown, so it has no working mixer` for step 1
  - next step: `Check the mixer setting in the [audio] section of Mopidy's config (for example mixer = software); mixer_get_state returns null values while no mixer works.`
- **Relative changes worth it?** Yes. "Louder" and "a bit quieter" are the most common volume requests. Without `volumeChange` the agent needs two calls, and must still clamp. The cost is `idempotentHint: false` and a read/write race (row M13).
- **Alternative considered**: separate `mixer_set_volume` and `mixer_set_mute` tools. Rejected: an agent often wants both ("unmute at 30"), and one tool keeps the order right (volume first).
- **Alternative considered**: a separate `mixer_change_volume` tool to keep `mixer_set_state` idempotent. Rejected: one more tool for a hint difference; MCP clients may treat a non-idempotent hint more cautiously, which costs little for volume.
- **Description** (draft): "Change Mopidy's volume and/or mute state. Give volume for an absolute level (0-100), or volumeChange for a relative step (for example -10), clamped to 0-100; not both. mute true/false mutes or unmutes independently of the volume; when both are given, the volume is set first. Returns the volume and mute state read back from Mopidy."

### D4. `playlists_list`

- **Input**: `limit` (default 50, max 200), `offset` via `pageInput` (S4).
- **Calls**: `asList()` and `getUriSchemes()` (playlists controller) as two concurrent `client.call`s.
- **Output**: `{ items: Ref[] (formatRef, S3), total, nextOffset, uriSchemes: string[] }`, in Mopidy's order (m3u sorts by name). `formatRef` keeps `type: "playlist"` for consistency with `library_browse`.
- **Description** (draft): "List the stored playlists of every backend that stores them, with uri and name, paginated. uriSchemes lists the URI schemes of those backends; pass one as uriScheme to playlists_create. Use playlists_get for a playlist's tracks. Playlists of backends that do not store playlists (for example YouTube playlists found by library_search) are not listed; use library_lookup for those."

### D5. `playlists_get`

- **Input**: `uri` (`uriField`, S5): "Playlist URI from playlists_list." `limit` (default 50, max 200), `offset` (S4).
- **Call**: `lookup(uri)` on the playlists façade. `null` goes to D6.
- **Output**: `{ uri, name?, tracks: ({ position } & Track)[], total, nextOffset }`.
  - `tracks` is built as `paginate(playlist.tracks.map((track, index) => ({ position: index, ...formatTrack(track) })), page)`.
  - `name` is omitted when null.
  - The output schema for a track is `trackOutput.extend({ position: z.number().int().min(0) })`, defined in `src/tools/playlists.ts` because only playlist tools use it.
- **Why `lookup`, not `get_items`**: one request gives the name too, and the edit tools need `lookup` anyway (they must save the `Track` models). Both read the same file on m3u.
- **Why positions**: `playlists_remove_tracks` and `playlists_add_tracks` address tracks by 0-based position. Positions are exact with duplicates, while URIs are not.
- **`lastModified` is not returned**: nothing in this change uses it, and S3's milliseconds rule would need a field named `lastModifiedMs` holding an epoch value. It can be added later without a breaking change.
- **Description** (draft): "Get a stored playlist's name and tracks, paginated, each with its 0-based position in the playlist. Positions are what playlists_add_tracks and playlists_remove_tracks take. Many backends store only a URI and name per track, so durations and artists may be missing; use library_lookup on a track URI for details."

### D6. Missing or foreign playlist URIs: `explainMissingPlaylist`

A private helper in `src/tools/playlists.ts`, `explainMissingPlaylist(client, uri): Promise<never>`. It runs whenever `lookup` returns `null` in any playlist tool. Every branch throws:

1. `await assertSchemesEnabled(client, [uri])` (S5). A scheme without a backend throws `MopidyUnknownUriError([uri], enabledSchemes)`.
2. Request `playlists.getUriSchemes()`. If the URI's scheme (`uriScheme`, S5) is not in it, throw `MopidyUnsupportedError`:
   - operation `` `use "${uri}" as a stored playlist` ``
   - reason `` `the ${scheme} backend does not store playlists (playlist URI schemes: ${list or "none"})` ``
   - next step `Use library_lookup to get its tracks, or playlists_create to make a stored playlist with them.`
3. Otherwise throw `MopidyUnknownUriError([uri], undefined, "Copy the URI exactly from playlists_list, then retry.")` (S6 addition, D14).

This follows the S5 usage rule (`assertSchemesEnabled` first, then the unknown-URI error) and adds step 2. A YouTube playlist URI is the usual cause: the scheme is enabled but has no playlist provider. The two extra requests run only on this failure path. If either fails, its typed error is returned (S5, L16).

### D7. `playlists_create`

- **Input**
  - `name`: `z.string().trim().min(1).max(100)`, "Name of the new playlist (1-100 characters). Some backends adjust it, for example m3u replaces / with |; the result has the final name."
  - `uriScheme` (optional): `z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9+.-]*$/).max(32)`, "URI scheme of the backend to store the playlist in, from uriSchemes of playlists_list (for example m3u). Omit to let Mopidy choose."
  - `trackUris` (optional): `urisField(..., 100)` (S5), "Track, album or other library URIs whose tracks become the playlist's initial tracks, in order. Duplicates are kept."
- **Steps** (all inside the write queue, D13):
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
  4. Duplicate name: when an `asList` entry has the same name, compared case-insensitively after trimming, throw `MopidyPreconditionError` (D14). Only entries whose `uriScheme(ref.uri)` equals `uriScheme` count when it is given; every entry counts when it is omitted, since Mopidy's choice of backend is not known in advance.
     - operation `` `create playlist "${name}"` ``
     - reason `` `a playlist with this name already exists: "${existing.uri}"; creating it again would empty it on some backends` ``
     - next step `Use playlists_add_tracks with that URI, or choose another name.`
     - Case-insensitive, because m3u on a case-insensitive file system (macOS, Windows) maps `Mix` and `mix` to one file.
  5. If `trackUris` is given: `resolveTrackUris(client, trackUris)` (D10). Unknown URIs fail here, before anything is created.
  6. `create(name, uriScheme)`. The façade omits `uri_scheme` when it is undefined. `null` throws `MopidyUnsupportedError`:
     - operation `` `create playlist "${name}"` ``
     - reason `the backend did not create it; it may not support creating playlists, or it failed (see the Mopidy log)`
     - next step `Check playlists_list, or retry with another uriScheme.`
  7. If tracks were resolved: `save({ ...created, tracks })`. `null` throws `MopidyUnsupportedError`:
     - operation `` `save the tracks of the new playlist "${created.uri}"` ``
     - reason `the playlist was created empty, but the backend did not save its tracks (see the Mopidy log)`
     - next step `Add them with playlists_add_tracks, or remove the empty playlist with playlists_delete.`
- **Output**: `{ uri, name?, trackCount }` from the saved playlist, or from the created one when there were no tracks.
- **Why `trackUris` here**: "make a playlist of these songs" is the main use. Folding it in saves a call, and resolving first means a typo creates nothing.
- **Description** (draft): "Create a stored playlist, optionally with initial tracks from trackUris (track, album or other library URIs; each is expanded to its tracks). Fails if a playlist with the same name already exists, because some backends would empty it; add to the existing one with playlists_add_tracks instead. uriScheme picks the backend; see uriSchemes from playlists_list."

### D8. `playlists.refresh` is not exposed

It is an admin operation that reloads playlists from backend storage. On the dev server it is a no-op: the m3u `refresh` is `pass`, and m3u reads the directory on every call. It returns nothing, so an agent cannot tell when it is needed or whether it worked. This matches `library.refresh` (library D7). It can be added later as `playlists_refresh` (`readOnlyHint: false`) without a breaking change.

### D9. Edit tools instead of a raw save

`playlists.save` replaces the whole track list. A `playlists_save(uri, trackUris)` tool would make the agent send every track. With pagination (50 per page) or a long playlist, an agent that sends what it saw silently drops the rest, which is the failure the proposal must prevent. So the server does read-modify-write itself, and the agent only states the change:

- `playlists_add_tracks` (D10) inserts tracks.
- `playlists_remove_tracks` (D11) removes positions, each checked against the expected URI.
- Every edit reads the whole playlist with `lookup` (never a page) and saves the tracks exactly as `lookup` returned them, with the `__model__` tags and fields unchanged, plus or minus the edit. The playlist's `uri` and `name` are sent unchanged, so m3u never renames the file.
- Edits run one at a time per server process (D13).

**Alternatives considered:**
- A raw `playlists_save` with an `expectedTrackCount` guard. Rejected: it still asks the agent to page through and resend everything, and the guard does not catch reordering.
- One `playlists_update` tool with nested `add` / `remove` / `rename` objects. Rejected: nested inputs are harder for an LLM to fill (the reason library D3 gives for flat fields), and the annotations differ (remove is destructive, add is not).
- Rename and move: not in this change (proposal Out of Scope). Rename needs its own collision check, because m3u `save` replaces an existing file with the new name. Both can be added later as `playlists_rename` / `playlists_move_tracks`.

### D10. `playlists_add_tracks` and `resolveTrackUris`

- **Input**
  - `uri` (`uriField`): "Playlist URI from playlists_list."
  - `trackUris` (`urisField(..., 100)`): "Track, album or other library URIs to add; each is expanded to its tracks, in order. Duplicates are kept."
  - `position` (optional): `z.number().int().min(0)`, "0-based position to insert the tracks at (0 = start); the track there and later ones move down. Omit to append."
- **`resolveTrackUris(client, uris)`** (private helper in `src/tools/playlists.ts`, shared by D7 and D10):
  1. Look up the de-duplicated URIs in one `client.call((mopidy) => libraryApi(mopidy).lookup(unique))` (S2).
  2. Map each input URI, duplicates included and in order, to its tracks.
  3. If any URI maps to `[]`: `await assertSchemesEnabled(client, notFound)`, then throw `MopidyUnknownUriError(notFound)` with the default library next step (S5 usage rule). Nothing is written.
  4. If the total exceeds `MAX_TRACKS_PER_EDIT = 500`, throw `MopidyPreconditionError`:
     - operation `` `add ${count} tracks` ``
     - reason `at most 500 tracks can be added in one call`
     - next step `Add fewer URIs per call; a single URI with more than 500 tracks cannot be added.`
  5. Return the `TrackModel`s exactly as `lookup` returned them, so `save` receives valid `Track` models.
- **Steps** (inside the write queue): `lookup(uri)` (`null` goes to D6), then `resolveTrackUris`.
  - A `position` greater than the track count throws `MopidyPreconditionError`:
    - operation `` `add tracks at position ${position} of "${uri}"` ``
    - reason `` `the playlist has ${count} tracks` ``
    - next step `` `Use a position from 0 to ${count}, or omit position to append.` ``
  - Then `save({ ...playlist, tracks: [...before, ...added, ...after] })`. `null` throws `MopidyUnsupportedError`:
    - operation `` `save playlist "${uri}"` ``
    - reason `the backend did not save it; it may be read-only, or it failed (see the Mopidy log)`
    - next step `Check the playlist with playlists_get before retrying.`
- **Output**: `{ uri, name?, added, position, trackCount }`. `uri` and `name` come from the saved playlist. `position` is where the first added track now is.
- **Why expand URIs**: an album URI stored as one playlist entry is not a track, and Mopidy's tracklist `add` expands URIs the same way. Expanding also gives each entry a name that m3u stores in `#EXTINF`.
- **Why all-or-nothing on unknown URIs**: a partial write would leave the agent unsure which tracks landed. `library_lookup` reports partial results instead because it is read-only.
- **Why the 500 cap**: a channel or a large remote playlist can expand to thousands of tracks, and the whole list is resent on every save. 500 is ten times the default page. The cap is a constant, not an option.
- **Description** (draft): "Add tracks to a stored playlist without touching its existing tracks. trackUris are expanded to their tracks (an album adds all of its tracks). Appends by default; position inserts at that 0-based index. Nothing is saved if any URI resolves to nothing. Works only for playlists from playlists_list."

### D11. `playlists_remove_tracks`

- **Input**
  - `uri` (`uriField`): "Playlist URI from playlists_list."
  - `tracks`: `z.array(z.object({ position: z.number().int().min(0).describe(...), uri: uriField(...) })).min(1).max(200)`, refined so positions are unique ("Each position may appear only once.").
    - Field descriptions: `tracks`: "Tracks to remove, each as its 0-based position and the track URI at that position, both from playlists_get." `position`: "0-based position of the track in the playlist." `uri`: "URI of the track expected at that position."
- **Steps** (inside the write queue): `lookup(uri)` (`null` goes to D6). Every entry is checked before anything is saved:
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
- **Steps** (inside the write queue, D13):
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

`src/tools/playlists.ts` keeps a `WeakMap<MopidyClient, Promise<unknown>>` as a write queue. `exclusive(client, fn)` chains `fn` after the previous write for that client, whether it succeeded or failed, and stores the settled-and-caught promise as the new tail. `playlists_create`, `playlists_add_tracks`, `playlists_remove_tracks` and `playlists_delete` run their whole handler through it. Read tools do not.

- **Why**: over Streamable HTTP, several agents share one `MopidyClient` (bootstrap D2). Two concurrent `playlists_add_tracks` calls on one playlist would both read the old tracks, and the second save would drop the first call's tracks. That is the silent loss D9 exists to prevent.
- **Why per client, in a `WeakMap`**: there is one client per process in production. Tests create a client per test, so the queue never leaks between tests.
- **Why all writes, not per URI**: writes are rare and short. One queue also serializes `playlists_create` duplicate-name checks, and avoids keying on URIs that a save may change.
- **Why no library**: the queue is a few lines over a promise chain; `p-limit` or `async-mutex` would add a dependency for that.
- **Cost**: a write waits for earlier writes. Each Mopidy request inside keeps its own `callTimeoutMs`, so a stuck write delays the queue by at most its request timeouts.

### D14. Shared code added by this change (flag for the lead)

Additions to the shared modules. They extend S1, S2, S6 and S7 without changing their existing behaviour:

- **S1 `src/mopidy/models.ts`**: `PlaylistModel = { __model__: "Playlist"; uri: string; name: string | null; tracks: TrackModel[]; last_modified: number | null }`. Shape from the dev server; `name` is nullable because m3u derives it from the file name and may fail to decode it.
- **S2 façades**:
  - `src/mopidy/mixer.ts`: `mixerApi(mopidy)` with `getVolume(): Promise<number | null>`, `setVolume(volume: number): Promise<boolean>`, `getMute(): Promise<boolean | null>`, `setMute(mute: boolean): Promise<boolean>`.
  - `src/mopidy/playlists.ts`: `playlistsApi(mopidy)` with `asList(): Promise<RefModel[]>`, `getUriSchemes(): Promise<string[]>`, `lookup(uri): Promise<PlaylistModel | null>`, `create(name, uriScheme?): Promise<PlaylistModel | null>`, `save(playlist: PlaylistModel): Promise<PlaylistModel | null>`, `delete(uri): Promise<boolean>`.
  - Both are built on `controller(mopidy, "mixer" | "playlists")`. `save` takes `PlaylistModel` with `TrackModel[]`, so `Ref`s cannot be sent (the dev server answered HTTP 500 to that).
- **S6 `src/mopidy/errors.ts`**:
  - `MopidyUnknownUriError(uris, enabledSchemes?, nextStep?)`. The new optional third argument replaces the default sentence `Copy the URI exactly from library_search or library_browse results, then retry.` in the message without enabled schemes. Existing callers are unchanged. The `server-runtime` delta modifies the requirement accordingly.
  - New `MopidyPreconditionError(operation, reason, nextStep)` extending `MopidyError`, with message `` `Cannot ${operation}: ${reason}. ${nextStep}` ``. It covers requests that conflict with the current state: a duplicate name, a stale position, too many tracks. `MopidyUnsupportedError` does not fit, because S6 restricts it to "no backend in scope supports this", and these are not Mopidy errors either. The registry maps it like every `MopidyError`.
- **S7 `test/helpers/fake-mopidy.ts`**: `mixer` (`getVolume`, `setVolume`, `getMute`, `setMute`) and `playlists` (`asList`, `getUriSchemes`, `lookup`, `create`, `save`, `delete`) controller objects, routed through `invoke` under their Mopidy names (`core.mixer.get_volume`, ..., `core.playlists.delete`).

If `add-library-tools` changes any of S1-S7 before it merges, this section and the tasks follow it.

### D15. No new dependency

Clamping, the write queue, and position bookkeeping are each a few lines. Everything else is the shared S1-S7 code, mopidy.js and zod.

## Reuse of the shared conventions

| Convention (from `add-library-tools`) | Used here for |
|---|---|
| S1 `src/mopidy/models.ts` | `TrackModel`, `RefModel`; adds `PlaylistModel` (D14) |
| S2 `controller()` and `libraryApi(mopidy).lookup` | the new `mixerApi` / `playlistsApi` façades; resolving `trackUris` (D10) |
| S3 `formatTrack` / `trackOutput`, `formatRef` / `refOutput` | playlist tracks (with `position`), playlist list entries |
| S4 `pageInput` / `pageOutput` / `paginate` (50 / 200) | `playlists_list`, `playlists_get` |
| S5 `uriField`, `urisField`, `uriScheme`, `assertSchemesEnabled` | every URI input; D6 step 1; D10 unknown track URIs; D7 duplicate check by scheme |
| S6 `MopidyUnknownUriError`, `MopidyUnsupportedError` | not found / no backend; mixer unavailable, foreign backend, backend declined (D14 adds a next step and `MopidyPreconditionError`) |
| S7 `respond`, `calls`, `unexpectedCalls`, `hangNext`, `failNext`, `goOffline` | every tool test; `afterEach` asserts `unexpectedCalls` is empty in `src/tools/mixer.test.ts` and `src/tools/playlists.test.ts` |

## Failure modes

Rows M1-M4 reuse the bootstrap client behaviour (F1-F6) and library L1-L4. Each is tested again through one tool of each toolset.

| # | Situation | Outcome |
|---|---|---|
| M1 | Mopidy offline | Every tool waits up to 5 s, then `isError` with the offline message; nothing is sent. A write tool waits in the queue (D13) first, then fails the same way |
| M2 | Reconnect during a call | Connection back within 5 s: the call proceeds. Socket closes mid-request: "connection lost, outcome unknown". For a write that means the save may or may not have happened; the message says to check the state (`mixer_get_state`, `playlists_get`) before retrying. The queue moves on |
| M3 | Call timeout | `isError` timeout after `callTimeoutMs` for the stuck request; "may still have been applied". Multi-request tools (mixer set with read-back, playlist edits) fail at the step that timed out; earlier writes in the same call stay applied (M20) |
| M4 | Mopidy JSON-RPC error | `MopidyServerError` with type and detail (library D8), for example `ValidationError: Expected number smaller or equal to 100, not 101` if a value slipped past zod |
| M5 | Invalid input: volume outside 0-100 or not an integer, `volume` with `volumeChange`, empty set call, blank or 101-character name, malformed URI, more than 100 `trackUris`, duplicate remove positions, `limit` out of range | SDK input validation `isError`; handler not called; nothing sent |
| M6 | Unknown URI: scheme without a backend | Playlist URI: `MopidyUnknownUriError` listing the enabled schemes (D6 step 1). Track URI that resolves to nothing: the same error from `assertSchemesEnabled` (D10); nothing written |
| M7 | Unknown URI: enabled scheme, missing item | Playlist URI: `MopidyUnknownUriError` pointing to `playlists_list` (D6 step 3). Track URI: `MopidyUnknownUriError` pointing to the library tools; nothing written. Deleting an already deleted playlist gives the same as a missing one |
| M8 | Playlist URI of a backend without stored playlists (YouTube) | `MopidyUnsupportedError` naming the playlist schemes and suggesting `library_lookup` (D6 step 2) |
| M9 | Backend does not support the operation | Mixer: `set_*` false or volume null for a relative change: `MopidyUnsupportedError` naming the `[audio] mixer` setting. Playlists: no playlist backend, `uriScheme` without playlists, `create` null, `save` null, `delete` false: `MopidyUnsupportedError` with the specific next step (D7, D10, D12) |
| M10 | Backend raises inside Mopidy | Core logs and swallows it, so it shows as M7 or M9; those messages mention the Mopidy log |
| M11 | Empty results | No playlists: empty page and `uriSchemes` (possibly `[]`), no error. Empty playlist: `tracks: []`, `total: 0`. Mixer nulls in `mixer_get_state`: returned as null, no error |
| M12 | Partial results | `trackUris` partly unknown: all-or-nothing, nothing saved. `as_list` with one failing backend: Mopidy drops that backend's playlists silently (logged); not detectable |
| M13 | Concurrent calls | Playlist writes through this server run one at a time (D13), so concurrent edits all apply. Reads run concurrently. Concurrent `volumeChange` calls can race (both read 40, both set 50); accepted, the result shows the final volume. Edits from other Mopidy clients between our lookup and save can be lost; the remove URI check catches stale positions |
| M14 | Name collision on create | `MopidyPreconditionError` naming the existing URI; nothing created (Hazard 1) |
| M15 | `uriScheme` that stores no playlists | `MopidyUnsupportedError` listing the playlist schemes; Mopidy's silent fallback never happens (Hazard 2) |
| M16 | Large playlists | `playlists_get` pages over the full list (Mopidy sends it each time). Edits resend the full list on save. Additions over 500 tracks: `MopidyPreconditionError` before saving |
| M17 | Offset past the end, `position` past the end | `playlists_list` / `playlists_get`: empty page, `nextOffset: null`. `playlists_add_tracks`: `MopidyPreconditionError` stating the track count. `playlists_remove_tracks`: the same, nothing saved |
| M18 | Stale positions in remove | `MopidyPreconditionError` naming the position and both URIs, suggesting `playlists_get`; nothing saved |
| M19 | Mixer not ready (software mixer before audio starts) | `mixer_get_state` returns nulls; `mixer_set_state` gives the M9 error. A retry after startup works |
| M20 | A later step fails after an earlier write | Mixer: volume set, then mute fails: the mute error is returned and the volume stays changed. Create with tracks: created, then save fails: the error names the created URI and offers `playlists_add_tracks` or `playlists_delete` |
| M21 | The scheme-check request fails (D6, D10) | Its own typed error (offline, timeout, connection lost) is returned instead (library L16) |
| M22 | Malformed model sent to `save` | Prevented by the façade types (`PlaylistModel`, `TrackModel[]` from `lookup`). The dev server answered `Ref` tracks with HTTP 500, which over WebSocket would surface as a timeout (M3) |

## Risks / Trade-offs

- [The duplicate-name check races with other Mopidy clients] → The check and the create are two requests. A playlist created in between by an MPD client is still emptied by m3u. The window is milliseconds. Writes through this server are serialized (D13).
- [m3u name mapping] → A name with `/` is stored with `|`, so `a/b` does not match an existing `a|b` and would replace it. This is rare and backend-specific; the description says the result carries the final name.
- [Lost updates from other clients] → Between `lookup` and `save`, another Mopidy client's edit can be overwritten. Mopidy has no compare-and-swap; documented as a non-goal.
- [Track metadata lost on save] → m3u keeps only URI and name, so `playlists_get` shows no durations for m3u. The description points to `library_lookup`.
- [Read-back may differ from the request] → A hardware mixer may round the volume; the read-back shows the real value. That is intended.
- [Queue delays] → A slow write (large playlist on a slow backend) delays other writes in the same process. Writes are rare, and each request is bounded by `callTimeoutMs`.
- [Archive order] → The `server-runtime` delta modifies "Unknown URI errors name the enabled schemes", which only exists after `add-library-tools` is archived. `openspec validate --strict` passes now and notes that archive would refuse the delta until then. Archive `add-library-tools` first.

## Migration Plan

None. Only new tools are added. The shared error changes are additive: an optional constructor argument and a new class.
