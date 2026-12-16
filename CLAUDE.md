# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

`mopidy-mcp` is an MCP (Model Context Protocol) server that lets AI agents control **one** [Mopidy](https://mopidy.com) server. It talks to Mopidy's JSON-RPC-over-WebSocket API (`ws://<host>:6680/mopidy/ws`) through the [`mopidy`](https://github.com/mopidy/mopidy.js) npm package (mopidy.js). Distributed via npm (`npx mopidy-mcp`) and a Docker image; Node >= 20.

Status: tooling is scaffolded; features arrive through OpenSpec changes (see below). `src/index.ts` is a stub until the transport change lands.

## Commands

```bash
pnpm install
pnpm build                 # tsc -p tsconfig.build.json -> dist/
pnpm dev                   # tsx watch src/index.ts
pnpm test                  # vitest run
pnpm vitest run src/foo.test.ts -t "name"   # single file / single test
pnpm typecheck
pnpm lint                  # eslint (bans console.log/info: stdout is the stdio JSON-RPC channel)
pnpm format                # prettier
pnpm inspect               # build + MCP Inspector against dist/index.js
```

Tests live next to code (`src/**/*.test.ts`) or in `test/`. TypeScript is pinned to 6.x because typescript-eslint does not support TS 7 yet. pnpm only runs install scripts listed under `allowBuilds` in `pnpm-workspace.yaml`.

### Dev Mopidy server

`dev/mopidy/` runs a real Mopidy 4 + Mopidy-YouTube in Docker (Debian trixie + apt.mopidy.com, Mopidy-YouTube/yt-dlp via pip, deno as yt-dlp's JS runtime) for manual/integration testing — not installed on the host because the Debian packages would replace the image's Python 3.14.

```bash
docker compose -f dev/mopidy/compose.yaml up -d --build   # ws://localhost:6680/mopidy/ws
docker compose -f dev/mopidy/compose.yaml logs -f
curl -s localhost:6680/mopidy/rpc -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"core.get_uri_schemes"}'
```

- No sound card: audio goes to `fakesink sync=true`, so playback state/position behave realistically.
- `file:///music` holds three ~30 s sine tones for testing without any account.
- YouTube (`youtube:` / `yt:` schemes) works without an account: search, play, pause, seek. `dev/mopidy/yt_cookies.txt` (gitignored, must exist before `up`) is mounted but Mopidy-YouTube only reads `musicapi_cookiefile` when `musicapi_enabled = true`.
- Mopidy-Spotify is installed but disabled (`[spotify] enabled = false`): search/playlists work, but playback needs Premium plus a librespot `credentials.json` (mopidy-spotify issue #437). Credentials go in `dev/mopidy/secrets.conf` (gitignored; template in `secrets.conf.example`).

## Workflow rules

### Spec-driven development (OpenSpec, `spec-driven` schema)

Every behaviour change goes through OpenSpec before code. Project-wide constraints for artifacts live in `openspec/config.yaml` (`context` / `rules`) — read them; they are injected into every artifact.

- Skills (in `.claude/skills/`, symlinked to `.agents/skills/`): `openspec-propose`, `openspec-explore`, `openspec-apply-change`, `openspec-update-change`, `openspec-sync-specs`, `openspec-archive-change`. Prefer these over hand-writing artifacts.
- Changes live in `openspec/changes/<id>/` (proposal, design, tasks, spec deltas). `openspec/specs/` is the source of truth for current behaviour — read the capability spec before touching its tools.
- CLI: `openspec list`, `openspec list --specs`, `openspec show <id>`, `openspec status --change <id>`, `openspec validate <id> --strict`, `openspec archive <id>`.
- **One change per capability** (transport/server bootstrap, playback, tracklist, library, mixer, playlists). Don't bundle.
- Pure refactors, dependency bumps and tooling tweaks don't need a change.

### Commits

Conventional Commits; scope = capability where it applies: `feat(playback): add seek tool`, `docs(openspec): propose library change`, `chore(deps): ...`. Breaking tool-schema changes use `!` / `BREAKING CHANGE:`.

## Architecture

Layering (keep it):

- **Mopidy client layer** – owns the single mopidy.js instance (`new Mopidy({ webSocketUrl, autoConnect, backoffDelayMin, backoffDelayMax })`, config from `MOPIDY_URL`, see `.env.example`). mopidy.js 1.x calls methods with named-params objects (e.g. `mopidy.library.search({ query, uris })`) and has no `callingConvention` option. Wait for `state:online` before calls, survive reconnects, and map `ConnectionError` / JSON-RPC errors to typed errors. Its logging goes through `console.warn` (stderr) — never pass a console that writes to stdout.
- **Tool layer** – one module per capability, mirroring Mopidy core controllers: `playback`, `tracklist`, `library`, `mixer`, `playlists`. Tools receive the client via injection so tests can pass a mock.
- **Transport layer** – `src/index.ts` builds the `McpServer` and attaches either stdio or Streamable HTTP (selected by CLI flag / env). Tool code is transport-agnostic.

MCP SDK is the **v2 split-package** line, not the legacy `@modelcontextprotocol/sdk`:

- `@modelcontextprotocol/server` – `McpServer`; stdio transport from `@modelcontextprotocol/server/stdio`
- `@modelcontextprotocol/node` – `NodeStreamableHTTPServerTransport`, `toNodeHandler`, host/origin validation helpers
- zod 4 for tool schemas

### HTTP transport

Intended for LAN use: binds to a configurable host (may be `0.0.0.0`). Bearer-token auth is optional — enabled when a token env var is set, otherwise open. Use the host/origin validation helpers from `@modelcontextprotocol/node`.

### Multi-backend support (Spotify, YouTube, YouTube Music, …)

Mopidy routes by URI scheme; the server must stay backend-agnostic:

- Discover enabled backends at runtime with `mopidy.getUriSchemes()`; never hardcode a list. Typical schemes: `local:`, `file:`, `spotify:`, `youtube:`/`yt:` (Mopidy-YouTube), `ytmusic:` (Mopidy-YTMusic), `soundcloud:`, `tunein:`, `tidal:`, `jellyfin:`.
- Search/browse accept an optional backend filter mapped to `uris` (e.g. `["spotify:"]`); default is all backends.
- Backends differ (playlist editing, browse depth, search fields). "Not supported" is a normal tool result, not a crash; record quirks as spec scenarios.

### MCP conventions

- stdout is reserved for JSON-RPC in stdio mode – log to stderr only (enforced by lint).
- Every tool: zod input schema, LLM-oriented description, annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`). E.g. clearing the tracklist is destructive; search/get-state are read-only.
- Return compact results (name, artists, album, URI, length) rather than raw Mopidy models; limit/paginate search and browse.
- Mopidy offline / unknown URI → `isError: true` tool result with an actionable message, not a thrown protocol error.
- Tests mock mopidy.js; nothing requires a running Mopidy.
