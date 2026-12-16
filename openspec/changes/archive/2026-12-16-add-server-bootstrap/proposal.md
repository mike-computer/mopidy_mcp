# Proposal

## Why

`src/index.ts` is a stub, so no capability change (playback, tracklist, library, mixer, playlists) can land until there is a running MCP server with a reliable Mopidy connection. These foundations decide how every later tool behaves when Mopidy is offline, reconnecting, slow or partly unsupported. Fixing them once, with tests, keeps each later capability change small, so agents don't re-solve connection handling in every tool module.

## What Changes

- **CLI entry point and configuration**:
  - `npx mopidy-mcp` starts the server.
  - Configuration comes from env vars and CLI flags and is validated at startup: Mopidy URL, transport, HTTP host/port, optional bearer token, read-only mode and enabled toolsets.
  - Invalid configuration exits with a clear message on stderr.
- **Transports**:
  - stdio (default) and Streamable HTTP, chosen by flag or env var.
  - Tool behaviour is identical on both.
  - HTTP validates the Host/Origin headers.
  - HTTP requires a bearer token only when one is configured; otherwise it is open, which is intended for LAN use.
  - In stdio mode nothing but JSON-RPC is written to stdout.
- **Mopidy connection**:
  - The server keeps a single connection to Mopidy and starts even when Mopidy is unreachable.
  - It reconnects with bounded backoff.
  - Each call waits for the connection up to a bounded time, then fails.
  - Calls that never get an answer time out.
  - Connection and server failures become typed errors.
- **Tool result conventions**:
  - Shared conventions that every later tool module follows.
  - Expected failures are returned as `isError: true` tool results with an actionable message, not thrown as protocol errors. These are: Mopidy offline, request timed out, unknown URI, and operation not supported by the backend.
- **Tool registration**:
  - Tools are grouped into toolsets, one per capability.
  - Read-only mode exposes only tools that declare `readOnlyHint: true`. A tool missing annotations is hidden, so the check fails closed.
  - The enabled toolsets can be selected.
- **One diagnostic tool**, `server_get_status` (read-only):
  - Reports whether Mopidy is connected, its version and the URI schemes of the enabled backends, from `core.get_uri_schemes`.
  - Gives agents and users a backend-agnostic way to discover what the server can reach.
  - *Proposed; can be dropped if you want zero tools in this change.*
- **Test harness for all later changes**:
  - A fake Mopidy client that can go offline, reject or hang calls, and emit events.
  - Protocol-level tests through an in-memory MCP client.
  - Invariant tests over `tools/list`: every tool has all three hints, every input field is described, and names are snake_case `<controller>_<verb>`.
  - A committed snapshot of the tool schemas.

## Capabilities

### New Capabilities

- `server-runtime`: the process and configuration, the stdio and Streamable HTTP transports, HTTP auth and Host/Origin validation, toolsets and read-only mode, and the tool-result conventions that all tools share.
- `mopidy-connection`: the lifecycle of the single Mopidy connection, including startup when Mopidy is offline, reconnect and backoff, call timeouts, mapping errors to tool results, and the `server_get_status` diagnostic tool.

### Modified Capabilities

None. No specs exist yet.

## Out of Scope

- Any playback, tracklist, library, mixer or playlist tool. Each gets its own change.
- MCP resources, prompts and subscriptions: forwarding Mopidy events to clients as notifications is deferred to a later change.
- Controlling more than one Mopidy server.
- OAuth or any auth beyond an optional static bearer token. TLS termination is left to a reverse proxy.
- Releases: npm publishing, the Docker image, `server.json` and the MCP Registry.
- Project tooling such as lint, dependency-cruiser, knip, git hooks and CI. That is done separately as a `chore`, not through OpenSpec.
- LLM-based evals of tool descriptions.

## Impact

- **Code**:
  - New: `src/index.ts` (CLI), `src/config.ts`, `src/server.ts` (`createServer` factory), `src/mopidy/` (client wrapper, errors, formatting), `src/tools/registry.ts`, `src/tools/server.ts`, `src/transports/{stdio,http}.ts`.
  - New tests: `test/helpers/fake-mopidy.ts`, the invariant and snapshot tests.
- **Libraries, checked against the installed versions**:
  - `mopidy` 1.3.0:
    - Constructor options: `webSocketUrl`, `autoConnect`, `backoffDelayMin`, `backoffDelayMax` and `console`.
    - Events: `state:online`, `state:offline` and `reconnectionPending`.
    - Errors: `Mopidy.ConnectionError` and `Mopidy.ServerError`.
    - Methods: `close()`, `getUriSchemes()` and `getVersion()`.
    - It has **no per-call timeout**: a call stays pending until the socket closes. The wrapper must add one.
    - Its bundled type definitions target Mopidy 3.0.2 while the dev server runs Mopidy 4, so method shapes must be checked against the real server's `core.describe`.
  - `@modelcontextprotocol/server` (v2):
    - `McpServer` and its `registerTool` call.
    - The stdio transport from `@modelcontextprotocol/server/stdio`.
    - `InMemoryTransport` for tests.
  - `@modelcontextprotocol/node`: `NodeStreamableHTTPServerTransport`, `toNodeHandler`, and `hostHeaderValidation` / `originValidation` / `localhostHostValidation`.
  - `zod` 4 for configuration and tool schemas.
  - No new runtime dependencies are expected.
- **Documentation**: the architecture section of `CLAUDE.md` is superseded by this change's design.
