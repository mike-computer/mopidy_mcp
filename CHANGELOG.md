# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-16

First release: an MCP server that lets AI agents control one Mopidy server over its JSON-RPC WebSocket API.

### Added

- Transports: stdio (default) and Streamable HTTP with bearer-token auth and a Host allow-list (`--transport http`).
- Configuration by CLI flags or environment variables: `MOPIDY_URL`, read-only mode, toolset selection, per-call timeout.
- Resilient Mopidy connection: automatic reconnect, per-call timeouts, and expected failures (offline, timeout, unknown URI, unsupported operation) returned as actionable `isError` results.
- `server` toolset: `server_get_status`.
- `library` toolset: `library_browse`, `library_search`, `library_lookup`, `library_get_images`. Backends are discovered at runtime from URI schemes.
- `tracklist` toolset: `tracklist_list`, `tracklist_add` (including stored playlists), `tracklist_remove`, `tracklist_clear`, `tracklist_move`, `tracklist_shuffle`, `tracklist_set_options`, with optimistic `expectedVersion` checks.
- `playback` toolset: `playback_get_status`, `playback_play`, `playback_pause`, `playback_stop`, `playback_next`, `playback_previous`, `playback_seek`, `playback_get_history`.
- `mixer` toolset: `mixer_get_state`, `mixer_set_state` (absolute or relative volume, mute).
- `playlists` toolset: `playlists_list`, `playlists_get`, `playlists_create`, `playlists_add_tracks`, `playlists_remove_tracks`, `playlists_delete`.
- Distribution: npm package with provenance (`npx mopidy-mcp`), multi-arch Docker image `ghcr.io/mike-computer/mopidy-mcp` (amd64, arm64), and an MCP Registry entry `io.github.mike-computer/mopidy-mcp`.

[0.1.0]: https://github.com/mike-computer/mopidy_mcp/releases/tag/v0.1.0
