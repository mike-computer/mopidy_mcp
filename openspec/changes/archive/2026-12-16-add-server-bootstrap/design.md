# Design

## Context

Motivation is in proposal.md (Why); behaviour is in `specs/server-runtime` and `specs/mopidy-connection`. This document covers how.

Constraints found by reading the **installed** packages (not docs or memory):

- **`mopidy` 1.3.0** (`node_modules/mopidy/src/mopidy.{js,d.ts}`)
  - Options are `webSocketUrl`, `autoConnect`, `backoffDelayMin`, `backoffDelayMax`, `console` and `webSocket`.
  - Events are `state:online`, `state:offline`, `reconnectionPending` and `reconnecting`.
  - While the socket is not OPEN, `_send` rejects immediately with `Mopidy.ConnectionError`; it does not queue.
  - On close, every pending request is rejected with `ConnectionError("WebSocket closed")`.
  - A JSON-RPC error reply rejects with `Mopidy.ServerError`.
  - There is **no per-call timeout**.
  - The bundled `.d.ts` says "Mopidy v3.0.2 WebSocket API". The dev server is Mopidy 4.
- **`@modelcontextprotocol/server` 2.5.0**
  - Serving is factory-based. `serveStdio(factory)` comes from `@modelcontextprotocol/server/stdio`. `createMcpHandler(factory)` serves the 2026-07-28 protocol revision and falls back to stateless serving for 2025-era clients by default.
  - The handler does no Host, Origin or token checks itself.
  - Other exports used here: `McpServer`, `InMemoryTransport`, `requireBearerAuth`/`verifyBearerToken`, `ProtocolError`.
- **`@modelcontextprotocol/node` 2.1.2**
  - `toNodeHandler(handler)` adapts the handler to `node:http`.
  - The guards `hostHeaderValidation(hosts)`, `localhostHostValidation()`, `originValidation(hosts)` and `localhostOriginValidation()` have the shape `(req, res) => boolean`. They write the 403 themselves when they return `false`.
- **`@modelcontextprotocol/client` 2.5.0** (devDependency, added by task 1.1) provides `Client`, `InMemoryTransport` and `StreamableHTTPClientTransport` for protocol-level tests.

## Goals / Non-Goals

**Goals:**
- A layering that later capability changes plug into by adding one file under `src/tools/` and nothing else.
- Every failure in the checklist below has a defined outcome and a test that uses fake timers and a fake client.

**Non-Goals:**
- Retrying Mopidy calls. They are not idempotent in general: `tracklist.add` twice adds twice.
- Caching Mopidy state.
- Forwarding Mopidy events.
- An HTTP framework (Express, Hono). `node:http` is enough for one endpoint.

## Decisions

### D1. Layers and module boundaries

```
src/index.ts ----> config.ts            (parse + validate, exit on error)
     |
     +-----------> mopidy/client.ts     (ONE instance per process)
     |
     +-----------> transports/stdio.ts  --+
     +-----------> transports/http.ts   --+--> server.ts: createServer(deps) -> McpServer
                                                  |
                                                  v
                                          tools/registry.ts (defineTool, filtering,
                                                  |          error -> result mapping)
                                                  v
                                          tools/server.ts  (server_get_status)
                                          tools/<capability>.ts  (later changes)
```

- Only `src/mopidy/**` imports `mopidy`.
- `tools/**` never imports `transports/**` or `@modelcontextprotocol/node`.
- Tools receive a `MopidyClient` interface, never the raw mopidy.js object.

These rules will be enforced by dependency-cruiser in the separate tooling chore.

### D2. Factory per request, client per process

The SDK calls the factory per connection for stdio and **per request** for HTTP. So `createServer({ client, config })` must be cheap: it constructs an `McpServer` and registers tools. All long-lived state lives in the single `MopidyClient` created in `index.ts`: the socket, connection state and backoff.

- **Alternative: a sessionful `NodeStreamableHTTPServerTransport` with a session map.** Rejected. It is more code, it keeps per-session state we don't need, and the SDK steers v2 servers to `createMcpHandler`.

### D3. Transports use SDK helpers only

- **stdio:** `serveStdio(createServerFactory)`.
- **HTTP:** a `node:http` server. Each request goes through these steps in order:
  1. Path check: anything other than `/mcp` gets 404.
  2. Host guard:
     - `localhostHostValidation()` when bound to loopback
     - `hostHeaderValidation(allowedHosts)` when allowed hosts are configured
     - no Host check otherwise, with a startup warning
  3. Origin guard: `originValidation([...allowedHosts, ...loopback])`. It runs only when an `Origin` header is present.
  4. Bearer check, only when a token is set: a plain `Authorization: Bearer <token>` check that compares SHA-256 digests of the presented and configured tokens with `crypto.timingSafeEqual`, answering `401` with `WWW-Authenticate: Bearer` on failure. The SDK's `verifyBearerToken` / `requireBearerAuth` were checked in `@modelcontextprotocol/server` 2.5.0 and rejected: they are OAuth-oriented, reject tokens without an expiration, and expect a token verifier returning `AuthInfo`, which does not fit a static shared token.
  5. `toNodeHandler(createMcpHandler(createServerFactory))`.

  Exact option shapes must be read from the `.d.ts` at implementation time.

### D4. `MopidyClient` wrapper owns all connection semantics

It wraps a mopidy.js instance created with:
- `autoConnect: true`
- `backoffDelayMin: 1000`, `backoffDelayMax: 30000`
- `console` set to a logger that writes to stderr only

It tracks state from `state:online` / `state:offline` and exposes `isOnline()`, `call(fn, opts)` and `close()`. `call` does the following:

1. If offline, wait up to `connectWaitMs` (5000) for the connection. Waiting calls are kept in a set that the client's single `state:online` listener resolves, so concurrent waits never add listeners (no `MaxListenersExceededWarning`). If the wait runs out, throw `MopidyOfflineError`. The request is never sent.
2. Run `fn(mopidy)` raced against a `callTimeoutMs` timer. If the timer wins, throw `MopidyTimeoutError`. The late promise is left to settle and is ignored. Its rejection must be caught, so there is no unhandled rejection.
3. Map rejections:
   - `ConnectionError` while the request was in flight becomes `MopidyConnectionLostError`, meaning the outcome is unknown.
   - `ServerError` becomes `MopidyServerError`, carrying Mopidy's message.
4. Always clear timers and listeners, on every path.

The wrapper takes a `createMopidy` factory parameter so tests can inject a fake. That is the only seam needed.

- **Alternative: call mopidy.js directly in tools.** Rejected. Every tool would have to remember the timeout, wait and mapping, which is exactly what agents forget.

### D5. `defineTool` + registry centralise conventions

`defineTool({ name, toolset, description, inputSchema, outputSchema, annotations, handler })` returns a definition. `registerTools(server, tools, { client, config })` then:

- filters by toolset and read-only mode. A missing `readOnlyHint` counts as not read-only.
- registers each tool with `server.registerTool`.
- wraps the handler. Typed Mopidy errors become `isError` results through one `toErrorResult()` function. Any other throw is logged to stderr with its stack and becomes a generic `isError` result.

Error text templates live in `mopidy/errors.ts`, so wording stays consistent across all future tools. The spec's "unknown URI" and "not supported by the backend" failures have no typed error yet because no tool in this change takes a URI or depends on backend features: the first capability change that does SHALL add `MopidyUnknownUriError` / `MopidyUnsupportedError` to `mopidy/errors.ts` and map them through the same `toErrorResult()`, rather than inventing per-tool handling. Each later capability exports `const playbackTools = [defineTool(...), ...]`.

### D6. Configuration

`node:util` `parseArgs` reads the flags and `process.env` supplies the defaults. The result is merged and validated with one zod schema, and zod issues are formatted into a single stderr message before `process.exit(1)`. No CLI library is added; the surface is small.

### D7. Logging

A tiny `log.{info,warn,error}` writes `[mopidy-mcp] <level> <msg>` to `process.stderr`. No logging dependency. The `no-console` lint rule stays as a backstop.

### D8. Testing approach

- **Fake Mopidy** (`test/helpers/fake-mopidy.ts`): an `EventEmitter` with a scriptable `getVersion` / `getUriSchemes` and helpers `goOnline()`, `goOffline()`, `hangNext()` and `failNext(ServerError)`. It implements only what the wrapper uses.
- **Wrapper unit tests** use vitest fake timers and cover every row of the checklist below.
- **Protocol tests** connect a `Client` (`@modelcontextprotocol/client`) to `createServer` over `InMemoryTransport.createLinkedPair()`, with both halves imported from the same package.
- **Invariant tests** run over `listTools()` across these configurations: default, read-only, and each toolset alone.
- **Snapshot**: `listTools()` output goes to `test/__snapshots__/tools.json` via `toMatchFileSnapshot`.
- **HTTP tests** start the real `node:http` server on port 0 and use `fetch` for the 401, 403 and 404 cases.
- **Spec traceability**: each spec scenario maps to one test, whose name contains the scenario title.

### D9. `server_get_status`

- It reads `isOnline()` without waiting.
- When online, it fetches `getVersion` and `getUriSchemes` through `call` with the normal timeout.
- When offline it returns `null` for both immediately.
- If the connection is lost or goes offline during the call, it reports `connected: false` rather than an error. A Mopidy JSON-RPC error or a timeout still becomes an `isError` result.

### D10. Shutdown

The process handles SIGINT/SIGTERM, and the stdio handle closing (stdin EOF). On any of these it:
1. stops accepting requests (close the HTTP server or the stdio handle)
2. calls `client.close()`. mopidy.js `close()` only removes the listener that schedules reconnects; a reconnect timer already scheduled still fires and calls `connect()`. `MopidyClient.close()` therefore replaces `connect` with a no-op so a closed client never opens a new socket.
3. exits 0 explicitly, because that pending timer can otherwise keep the event loop alive for up to `backoffDelayMax`.

A 5 s `unref`'d timer forces exit if any step hangs.

## Failure-mode checklist (each row has a test)

| # | Situation | Outcome |
|---|---|---|
| F1 | Mopidy down at startup | Server serves; status shows `connected:false`; calls fail offline after 5 s |
| F2 | Call while reconnecting, comes up within 5 s | Call proceeds |
| F3 | Socket open, Mopidy never answers | Timeout result after `callTimeoutMs`; late reply ignored, no unhandled rejection |
| F4 | Socket closes mid-call | "Connection lost, outcome unknown"; no resend |
| F5 | Mopidy returns a JSON-RPC error | `isError` with Mopidy's message |
| F6 | Concurrent calls, one times out | The others are unaffected |
| F7 | Mopidy restarts | Reconnects (backoff 1 s to 30 s cap); later calls succeed |
| F8 | Handler throws an unexpected error | Generic `isError`; stack on stderr; server keeps serving |
| F9 | stdin EOF / SIGTERM during reconnect backoff | Exit 0 within 5 s; no further reconnect attempts |
| F10 | HTTP: bad Host / Origin / token / path | 403 / 403 / 401 / 404 before any tool runs |
| F11 | Invalid config | Single stderr message, exit 1, never listens |
| F12 | Listeners/timers after many calls | No growth: listener count returns to baseline |

## Risks / Trade-offs

- [mopidy.js types describe Mopidy 3.0.2] → Capability changes must check method shapes against `core.describe` from the dev server. This change only uses `getVersion` and `getUriSchemes`, which are stable.
- [A timed-out call may still apply on Mopidy] → The error message says so explicitly, and no automatic retry happens.
- [`createMcpHandler`'s 2025-era fallback is stateless] → Fine: we have no per-session state. Revisit if subscriptions are added.
- [Open HTTP by default on a non-loopback bind] → The default host is `127.0.0.1`. Binding to the LAN without a token or allowed hosts logs warnings. The README must say this.
- [Mopidy-wide outage makes every call wait 5 s] → Accepted; bounded and documented. `server_get_status` never waits.

## Migration Plan

None. This is the first release of the code, and nothing depends on it yet.
