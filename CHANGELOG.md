# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] - 2026-12-22

### Added

- MCP Events extension (`io.modelcontextprotocol/events`, beta) for clients on protocol revision 2026-07-28, over stdio and Streamable HTTP. Two event types in the `playback` toolset: `playback.track_started` (the started track, in the same compact shape as the tools) and `playback.state_changed` (`oldState`, `newState`, with an optional `newState` filter). Delivery by poll or push (no webhooks); the last 1000 events or 10 minutes per type are kept for cursors. Built on the official SDK support in `@modelcontextprotocol/server` 2.6.0.

### Changed

- README: per-client setup for Claude Code, Claude Desktop, Codex, Cursor, Gemini CLI and VS Code, example prompts, Mopidy setup for a remote server, and troubleshooting.

## [0.2.0] - 2026-12-16

### Added

- MCP resources for Mopidy's current state: `mopidy://playback`, `mopidy://tracklist`, `mopidy://mixer` and `mopidy://playlists`. Each returns the same JSON as the matching read tool and is listed only when its toolset is enabled; all are available in read-only mode.
- `notifications/resources/updated` driven by Mopidy events, at most once per resource every 250 ms, and for every resource when the connection to Mopidy comes up, reconnects or drops. Subscriptions work over stdio (`resources/subscribe`, or `subscriptions/listen` for 2026-07-28 clients) and over Streamable HTTP for 2026-07-28 clients; 2025-era HTTP clients can read the resources but get no subscriptions.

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

[0.3.0]: https://github.com/mike-computer/mopidy_mcp/releases/tag/v0.3.0
[0.2.0]: https://github.com/mike-computer/mopidy_mcp/releases/tag/v0.2.0
[0.1.0]: https://github.com/mike-computer/mopidy_mcp/releases/tag/v0.1.0
