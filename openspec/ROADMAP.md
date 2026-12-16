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
| `add-library-tools` | `library` | browse, search, lookup, images. Introduces the **shared** compact formatting for Mopidy models (Track, Ref, Album, Artist, Image), pagination helpers, and the `MopidyUnknownUriError` / `MopidyUnsupportedError` errors that later changes reuse | todo |

The Wave 2 specs may start once the `add-library-tools` design is approved. They must reuse its shared helpers.

## Wave 2: capabilities (parallel)

| Change | Capability / toolset | Scope | Status |
|---|---|---|---|
| `add-playback-tools` | `playback` | play, pause, resume, stop, next, previous, seek, current track, state and position, stream title; read-only `history` access | todo |
| `add-tracklist-tools` | `tracklist` | add, remove, clear, move, shuffle, list with pagination, playback options (random, repeat, single, consume) | todo |
| `add-mixer-and-playlist-tools` | `mixer`, `playlists` | volume and mute; list, view, create, save, delete playlists | todo |

`library.refresh` and `playlists.refresh` are admin operations. Each spec decides whether to expose them and records why.

## Wave 3: integration

| Item | Scope | Status |
|---|---|---|
| Integration suite | `test/integration/` against the dev Mopidy using only `file:///music`; nightly CI green | todo |

## Wave 4: release 0.1.0

| Item | Scope | Status |
|---|---|---|
| Packaging | `npm pack` contents, `bin`, `files`, version 0.1.0, CHANGELOG | todo |
| Docker image | multi-stage image published to GHCR from CI | todo |
| Publishing | npm publish from CI (provenance), MCP Registry `server.json` | todo |

Publishing needs accounts or secrets from the user. The lead asks for them when this wave starts.

## Wave 5: after 0.1.0

| Change | Scope | Status |
|---|---|---|
| Mopidy events | Forward Mopidy events as MCP notifications; MCP resources for current state | todo |

## Open questions for the user

None.
