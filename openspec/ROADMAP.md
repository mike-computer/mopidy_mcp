# Roadmap

Owned by the lead session (see "Multi-agent workflow" in `AGENTS.md`). It is the single source of truth for what is built next and in which order. Each agent reads it, and only the lead edits it.

Status values:
- `todo`
- `spec` (writing or reviewing)
- `approved`
- `impl`
- `review`
- `merged`
- `blocked` (see Open questions)

## Wave 0: harness for multi-agent work

| Item | Status |
|---|---|
| Subagent roster in `.claude/agents/`, branch protocol, roadmap | merged |

## Wave 1: foundation capability (sequential)

| Change | Capability / toolset | Scope | Status |
|---|---|---|---|
| `add-library-tools` | `library` | browse, search, lookup, images. Introduces the **shared** compact formatting for Mopidy models (Track, Ref, Album, Artist, Image), pagination helpers, and the `MopidyUnknownUriError` / `MopidyUnsupportedError` errors that later changes reuse | merged (#13) |

The Wave 2 specs may start once the `add-library-tools` design is approved. They must reuse its shared helpers.

## Wave 2: capabilities (parallel)

| Change | Capability / toolset | Scope | Status |
|---|---|---|---|
| `add-playback-tools` | `playback` | play, pause, resume, stop, next, previous, seek, current track, state and position, stream title; read-only `history` access | merged (#18) |
| `add-tracklist-tools` | `tracklist` | add, remove, clear, move, shuffle, list with pagination, playback options (random, repeat, single, consume) | merged (#15) |
| `add-mixer-and-playlist-tools` | `mixer`, `playlists` | volume and mute; list, view, create, save, delete playlists | merged (#19) |

`library.refresh` and `playlists.refresh` are admin operations. Each spec decides whether to expose them and records why.

### Wave 2 cross-change decisions (lead, 2026-12-16)

D-A Errors. There is one generic class, `MopidyPreconditionError(operation, reason, nextStep)`, with the message `Cannot <operation>: <reason>. <nextStep>`, in `src/mopidy/errors.ts`. add-tracklist-tools creates it.
- Tracklist-specific cases are builder functions in `errors.ts` that return a `MopidyPreconditionError` with fixed wording:
  - empty tracklist
  - position out of range
  - tlids not in the tracklist
  - tracklist changed since `expectedVersion`
  - tracklist full
  Builders truncate lists the same way the S6 unknown-URI error does.
- There are NO classes named `MopidyStateError`, `MopidyTracklistRangeError`, `MopidyNotInTracklistError` or `MopidyTracklistChangedError`.
- Only add-tracklist-tools carries the server-runtime delta that introduces the precondition-error category. The other two changes cite it and must not modify that requirement.
- add-mixer-and-playlist-tools keeps its additive optional `nextStep` on `MopidyUnknownUriError`, together with its server-runtime delta for that.

D-B `MopidyServerError` gains `readonly mopidyType?: string`, set in `mapError` from `error.data.type`. add-tracklist-tools owns this. A full tracklist is detected with `mopidyType === "TracklistFull"`, never by parsing message text.

D-C Facades and fake. add-tracklist-tools creates:
- `src/mopidy/tracklist.ts`: `tracklistApi`, plus an exported `TracklistCriteria = { tlid?: number[]; uri?: string[] }`. Its remove guard rejects `{}` and criteria whose lists are all empty, because of Mopidy bug 4.0.5 where remove-all-empty deletes every other entry.
- `src/mopidy/playback.ts` with only `getCurrentTlTrack()`. There is no `getCurrentTlid`.
- `src/mopidy/playlists.ts` with only `lookup` and `getUriSchemes`. See D-D.
- `fake.tracklist`, `fake.playback` and `fake.playlists`.
- A per-method failure helper `fake.failOn(method, message, data?)`.

Later changes EXTEND these files and objects with their own methods. They never rename and never duplicate them.

D-D Playing a stored playlist is owned by add-tracklist-tools.
- `tracklist_add` expands every input URI whose scheme is in `core.playlists.get_uri_schemes` into that playlist's track URIs, in order, using `core.playlists.lookup`. It then calls `tracklist.add` with the expanded list.
- A playlist-scheme URI for which lookup returns null is an unknown-URI error.
- Mopidy's `library.lookup` does NOT resolve m3u playlist URIs. The reviewer verified this, so `tracklist.add` alone does nothing.
- The expansion is a shared helper whose location and name tracklist states in its design (e.g. `expandPlaylistUris`), so the playlists change can reuse it.

D-E Saving the tracklist as a playlist is owned by add-mixer-and-playlist-tools.
- Add `fromTracklist: true` to `playlists_create` and `playlists_add_tracks`. It is mutually exclusive with `trackUris`, reads the tracklist through `tracklistApi` (extend it if needed), and uses the same write queue, limits and name checks.
- Its `resolveTrackUris` also expands stored-playlist URIs, through the D-D helper.

D-F Merge order: library (merged) -> tracklist -> then playback and mixer+playlists, which may be implemented in parallel once tracklist is merged. Each change declares its dependencies accordingly.

D-G Smoke tasks never run `docker compose up --build` when Mopidy is already running. First check `core.get_version` with curl and start Mopidy only if it is down.

## Wave 3: integration

| Item | Scope | Status |
|---|---|---|
| Integration suite | `test/integration/` against the dev Mopidy using only `file:///music`; nightly CI green | merged (#21) |

## Wave 4: release 0.1.0

| Item | Scope | Status |
|---|---|---|
| Packaging | `npm pack` contents, `bin`, `files`, version 0.1.0, CHANGELOG | released (#23) |
| Docker image | multi-stage image published to GHCR from CI: `Dockerfile`, PR build (`docker.yml`) and the multi-arch push job in `release.yml`; `ghcr.io/mike-computer/mopidy-mcp:0.1.0` (amd64, arm64) published and publicly pullable | released |
| Publishing | npm publish from CI with provenance: done early (`release.yml`, trusted publishing via OIDC, 0.0.1 and 0.0.2 published). 0.1.0 published with provenance. MCP Registry: `io.github.mike-computer/mopidy-mcp` 0.1.0 published by the `mcp-registry` job | released |

0.1.0 was released on 2026-12-16 by tagging `v0.1.0`; every `release.yml` job passed on the first run. The GHCR package was already publicly pullable (it inherits the public repository's visibility), so no manual step was needed. Later releases: bump `package.json` and `server.json`, add a CHANGELOG entry, merge, tag.

## Wave 5: after 0.1.0

| Change | Scope | Status |
|---|---|---|
| Mopidy events | Forward Mopidy events as MCP notifications; MCP resources for current state | merged (#25) |
| MCP Events extension | events/list plus poll/push via the official SDK Events support (typescript-sdk #3209); extension is beta | spec approved; waiting for SDK 2.6.0 on npm |

## Open questions for the user

None.
