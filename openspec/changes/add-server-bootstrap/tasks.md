# Tasks

Rules for every task:
- Write or extend the test first and see it fail.
- Then implement until `pnpm test` passes (and `pnpm check` once the tooling chore has landed).
- Test names include the spec scenario title they cover.
- Before using any library API, confirm it in the installed `node_modules/**/*.d.ts`; do not rely on memory.
- No task needs a live Mopidy server. Tests use the fake Mopidy client.

## 1. Setup

- [x] 1.1 Add `@modelcontextprotocol/client` as a devDependency at the same version as `@modelcontextprotocol/server` (check with `npm view @modelcontextprotocol/client version`). Verify `pnpm install` succeeds and `import { Client, InMemoryTransport } from "@modelcontextprotocol/client"` typechecks.
- [x] 1.2 Read the installed `.d.ts` for `requireBearerAuth` / `verifyBearerToken`, `serveStdio`, `createMcpHandler`, `toNodeHandler` and the host/origin guards. Record the chosen bearer approach (SDK helper or `timingSafeEqual` fallback) in design.md D3, replacing the Open Question. Verify the design no longer lists it as open.

## 2. Configuration and logging

- [x] 2.1 Implement `src/log.ts`, which writes only to stderr. Verify with a test that spies on `process.stdout.write` and `process.stderr.write` and asserts nothing reaches stdout.
- [x] 2.2 Implement `src/config.ts`: `parseArgs` for flags, env for defaults, zod for validation, and a single formatted error. Verify with tests for the server-runtime scenarios "Supported settings", "Defaults", "Flag overrides env" and "Invalid value" (non-ws URL, port 0 and 70000, unknown transport, unknown toolset).

## 3. Mopidy client wrapper

- [x] 3.1 Create `test/helpers/fake-mopidy.ts`, an EventEmitter fake with `goOnline`, `goOffline`, `hangNext`, `failNext`, a scriptable `getVersion` / `getUriSchemes`, and `close`. Verify with a small self-test that the events and scripted results behave as described.
- [x] 3.2 Implement `src/mopidy/errors.ts`: the typed errors `MopidyOfflineError`, `MopidyTimeoutError`, `MopidyConnectionLostError` and `MopidyServerError`, plus `toErrorResult()` with actionable messages. Verify with unit tests asserting each message names the cause and a next step (the offline message includes the Mopidy URL).
- [x] 3.3 Implement `src/mopidy/client.ts`. It holds state from `state:online` / `state:offline` and creates mopidy.js with backoff 1000 to 30000 ms and a stderr console. Verify with fake-timer tests for F1, F2 and F7: "Mopidy down at startup", "Connection comes up during the wait", "Still offline after the wait" and "Mopidy restarts".
- [x] 3.4 Add the per-call timeout and error mapping to `call()`. Verify with fake-timer tests for F3, F4, F5 and F6: "Mopidy never answers", "Late response", "Drop mid-call", "Mopidy rejects a request" and concurrent calls with one timeout. Also assert no unhandled rejection: register an `unhandledRejection` listener and expect zero calls.
- [x] 3.5 Verify F12: after 1000 mixed calls (success, timeout, offline), the fake's listener counts and pending timers (`vi.getTimerCount()`) return to baseline.

## 4. Tool registry and server factory

- [ ] 4.1 Implement `src/tools/registry.ts`: `defineTool`, toolset and read-only filtering (a missing `readOnlyHint` means hidden), and a handler wrapper that maps typed errors through `toErrorResult` and unknown throws to a generic `isError` with the stack logged to stderr. Verify with unit tests for "Restricting toolsets", "Mutating tool hidden", "Calling a hidden tool" and "Handler throws" (F8), using throwaway test-only tool definitions.
- [ ] 4.2 Implement `src/server.ts` `createServer({ client, config })` returning a configured `McpServer`. Verify with a protocol test: in-memory `Client` and `listTools()` succeed with the fake client offline ("Mopidy down at startup").
- [ ] 4.3 Implement `server_get_status` in `src/tools/server.ts` (toolset `server`; read-only, idempotent, non-destructive; output schema). Verify with protocol tests for "Connected", "Offline" (returns without advancing fake timers past 0 ms), "Available in read-only mode" and "Server toolset always present".
- [ ] 4.4 Add `test/invariants.test.ts`. Across the default, read-only and each-single-toolset configurations, every listed tool must have a snake_case `<controller>_<verb>` name, a description, a description on every input field, all three hints, and an output schema. Verify the test passes, and that it fails when a test-only tool is registered without a hint (the test asserts this negative case itself).
- [ ] 4.5 Add the tool schema snapshot `test/__snapshots__/tools.json` via `toMatchFileSnapshot` over `listTools()` in the default configuration. Verify the snapshot file is created and committed, and that the test fails when a schema changes.

## 5. Transports and process lifecycle

- [ ] 5.1 Implement `src/transports/stdio.ts` with `serveStdio`. Verify with a test that spawns `tsx src/index.ts` with the fake-free default config pointing at an unused port: it completes `initialize` + `tools/list` over stdio, and every stdout line parses as JSON-RPC while connection-retry logs appear on stderr ("Logging while serving over stdio", "Mopidy down at startup").
- [ ] 5.2 Implement `src/transports/http.ts`: path check, then the host guard, the origin guard, the bearer check, and finally `toNodeHandler(createMcpHandler(...))`. Verify with tests on port 0 for "Unknown path", "DNS-rebinding attempt on loopback", "LAN access with allowed hosts", "Browser origin not allowed", "Missing or wrong token", "Correct token", "No token configured" (warning on stderr) and "Non-loopback bind without allowed hosts" (warning on stderr).
- [ ] 5.3 Verify "Two clients at once" and "Same tool list on both transports". Two HTTP clients call tools concurrently and each receives only its own results. The `listTools()` output over HTTP deep-equals the output over in-memory/stdio.
- [ ] 5.4 Implement `src/index.ts`: config, then one `MopidyClient`, then the selected transport, then shutdown handling (SIGINT/SIGTERM/stdin EOF, close the transport and client, forced exit after 5 s). Verify with spawn tests for "SIGTERM while idle", "stdin closed" (exit code 0, no reconnect logs afterwards: F9) and "Invalid value" (exit 1, nothing on stdout: F11).
- [ ] 5.5 "stdio ignores the token": verify with a spawn test that a stdio run with `MOPIDY_MCP_TOKEN` set still serves `tools/list`.

## 6. Documentation and final check

- [ ] 6.1 Update `README.md` (create it if missing) with install/run for stdio and HTTP, the configuration table matching `config.ts`, and the security notes (default loopback bind, warnings for open LAN access, `--allowed-hosts`). Verify every documented flag and env var exists in `config.ts`, checked by a test that parses the README table.
- [ ] 6.2 Update `.env.example` with every env var from `config.ts`. Verify by diffing its keys against the zod schema keys (a test or script).
- [ ] 6.3 Manual smoke test against the dev Mopidy (`docker compose -f dev/mopidy/compose.yaml up -d`): run `pnpm inspect`, call `server_get_status`, and confirm `uriSchemes` lists the dev backends. Then stop Mopidy and confirm `connected:false`. This is optional and not required for completion. Record the result in the PR description.
- [ ] 6.4 Remove the runtime packages that are now imported from `ignoreDependencies` in `knip.json`. Verify `pnpm knip` still passes with the list empty (or removed).
- [ ] 6.5 Run `openspec validate add-server-bootstrap --strict` and the full test suite. Verify both pass, and that every spec scenario title appears in at least one test name (checked with a grep script over `specs/**/spec.md` and `test/`, `src/**/*.test.ts`).

## Workflow follow-up

- Run the review (`/code-review` or a reviewer subagent comparing the diff against the specs, skipping style) and `openspec verify` if available, before archive.
- Archive the change with `openspec archive add-server-bootstrap` after review.
