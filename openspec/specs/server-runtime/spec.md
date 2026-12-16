# server-runtime Specification

## Purpose

Runs mopidy-mcp as an MCP server process: validated configuration, stdio and Streamable HTTP transports, tool exposure (toolsets, read-only mode) and the result conventions every tool follows.

## Requirements

### Requirement: Validated startup configuration
The server SHALL read its configuration from CLI flags and environment variables, SHALL let flags override env vars, and SHALL validate all values before serving. The token is set by env var only, so it never appears in process listings.

#### Scenario: Supported settings
- **WHEN** the server reads its configuration
- **THEN** it accepts:
  - `--mopidy-url` / `MOPIDY_URL`
  - `--transport` / `MOPIDY_MCP_TRANSPORT` (`stdio` or `http`)
  - `--host` / `MOPIDY_MCP_HOST`
  - `--port` / `MOPIDY_MCP_PORT`
  - `MOPIDY_MCP_TOKEN`
  - `--allowed-hosts` / `MOPIDY_MCP_ALLOWED_HOSTS` (comma-separated)
  - `--read-only` / `MOPIDY_MCP_READ_ONLY`
  - `--toolsets` / `MOPIDY_MCP_TOOLSETS` (comma-separated)
  - `--call-timeout-ms` / `MOPIDY_MCP_CALL_TIMEOUT_MS`

#### Scenario: Defaults
- **WHEN** the server starts with no flags and no related env vars
- **THEN** it uses stdio, connects to `ws://localhost:6680/mopidy/ws`, binds HTTP (if selected) to `127.0.0.1:3000`, uses a 15000 ms call timeout, is not read-only and enables every toolset

#### Scenario: Empty env var
- **WHEN** a setting's env var is set to an empty string, e.g. `MOPIDY_MCP_TOOLSETS=`
- **THEN** the setting takes its default value, as if the variable were unset

#### Scenario: Flag overrides env
- **GIVEN** `MOPIDY_MCP_TRANSPORT=stdio` and `MOPIDY_MCP_READ_ONLY=true`
- **WHEN** the server starts with `--transport http --no-read-only`
- **THEN** it serves over Streamable HTTP and is not read-only

#### Scenario: Invalid value
- **WHEN** a value is invalid: a Mopidy URL that is not `ws:`/`wss:`, a port outside 1-65535, an unknown transport, or an unknown toolset name
- **THEN** the process writes a message naming the setting and the accepted values to stderr and exits with a non-zero code without serving

### Requirement: stdout carries only protocol messages in stdio mode
In stdio mode the server SHALL write nothing to stdout except MCP JSON-RPC messages. All logs, including those from libraries, SHALL go to stderr.

#### Scenario: Logging while serving over stdio
- **WHEN** the server logs a Mopidy connection state change while running over stdio
- **THEN** the log line appears on stderr and every line on stdout parses as a JSON-RPC message

### Requirement: Transport-independent tool behaviour
Tool listing and tool call results SHALL be identical over stdio and Streamable HTTP for the same configuration and Mopidy state.

#### Scenario: Same tool list on both transports
- **WHEN** a client lists tools over stdio and another client lists tools over HTTP with the same configuration
- **THEN** both receive the same tool names, schemas and annotations

### Requirement: Streamable HTTP endpoint
With `http` transport the server SHALL serve MCP at path `/mcp` on the configured host and port, handle concurrent clients independently, and answer other paths with HTTP 404.

#### Scenario: Two clients at once
- **WHEN** two MCP clients initialize and call tools concurrently over HTTP
- **THEN** each receives responses only for its own requests

#### Scenario: Unknown path
- **WHEN** a request is made to `/other`
- **THEN** the server responds with HTTP 404

### Requirement: Optional bearer token on HTTP
When `MOPIDY_MCP_TOKEN` is set, every HTTP request to `/mcp` SHALL carry `Authorization: Bearer <token>`. Otherwise the server SHALL respond HTTP 401 without processing the request. When no token is set, HTTP access is open and the server SHALL log a warning to stderr at startup.

#### Scenario: Missing or wrong token
- **GIVEN** a token is configured
- **WHEN** a request has no `Authorization` header or a different token
- **THEN** the server responds HTTP 401 and no tool runs

#### Scenario: Correct token
- **GIVEN** a token is configured
- **WHEN** a request carries the correct bearer token
- **THEN** the request is processed normally

#### Scenario: No token configured
- **WHEN** the HTTP server starts without a token
- **THEN** requests without `Authorization` are processed and a warning about open access is written to stderr

#### Scenario: stdio ignores the token
- **WHEN** the server runs over stdio with a token set
- **THEN** no authentication is applied

### Requirement: Host and Origin validation on HTTP
The HTTP transport SHALL reject requests with HTTP 403 when:
- the server is bound to a loopback address and the `Host` header does not name a loopback host, or
- an allowed-hosts list is configured and the `Host` header is neither on it nor a loopback host, or
- an `Origin` header is present and its host is neither on the allowed-hosts list nor a loopback host.

#### Scenario: Loopback is always allowed
- **GIVEN** the server is bound to `0.0.0.0` with allowed hosts `music.lan`
- **WHEN** a request arrives with `Host: localhost:3000`
- **THEN** the request is processed

#### Scenario: DNS-rebinding attempt on loopback
- **GIVEN** the server is bound to `127.0.0.1`
- **WHEN** a request arrives with `Host: evil.example`
- **THEN** the server responds HTTP 403

#### Scenario: LAN access with allowed hosts
- **GIVEN** the server is bound to `0.0.0.0` with allowed hosts `192.168.1.10`
- **WHEN** a request arrives with `Host: 192.168.1.10:3000`
- **THEN** the request is processed

#### Scenario: Allowed hosts are normalized
- **WHEN** allowed hosts are given as `Music.LAN, music.lan:3000, fe80::1`
- **THEN** they match `Host` headers case-insensitively and regardless of port, as `music.lan` and `[fe80::1]`, and an entry that is not a host name (e.g. `http://music.lan`) is rejected at startup as an invalid value

#### Scenario: Non-loopback bind without allowed hosts
- **WHEN** the server is bound to a non-loopback address and no allowed hosts are configured
- **THEN** `Host` is not validated, and the server logs a warning to stderr at startup recommending `--allowed-hosts`

#### Scenario: Browser origin not allowed
- **WHEN** a request carries `Origin: https://evil.example`
- **THEN** the server responds HTTP 403

### Requirement: Toolsets
Tools SHALL be grouped into toolsets: `playback`, `tracklist`, `library`, `mixer`, `playlists` and `server`. When `--toolsets` is given, only tools of the listed toolsets SHALL be exposed, plus the `server` toolset, which is always exposed. Toolsets with no tools yet are valid names.

#### Scenario: Restricting toolsets
- **WHEN** the server starts with `--toolsets mixer`
- **THEN** `tools/list` contains only `mixer` and `server` tools

#### Scenario: Server toolset always present
- **WHEN** the server starts with any toolsets value
- **THEN** `server_get_status` is listed

### Requirement: Read-only mode fails closed
In read-only mode the server SHALL expose only tools whose annotations declare `readOnlyHint: true`. A tool without that annotation SHALL be hidden. Hidden tools SHALL be absent from `tools/list`, and calls to them SHALL fail as unknown tools.

#### Scenario: Mutating tool hidden
- **GIVEN** read-only mode
- **WHEN** a client lists tools
- **THEN** no tool lacking `readOnlyHint: true` is listed

#### Scenario: Calling a hidden tool
- **GIVEN** read-only mode
- **WHEN** a client calls a tool that is hidden
- **THEN** the call fails as an unknown tool and nothing is sent to Mopidy

### Requirement: Tool definition conventions
Every exposed tool SHALL:
- be named `<controller>_<verb>` in snake_case
- have a description and an input schema in which every field has a description
- declare `readOnlyHint`, `destructiveHint` and `idempotentHint`
- declare an output schema and return structured content matching it on success

#### Scenario: Tool list invariants
- **WHEN** a client lists tools under any configuration
- **THEN** every tool satisfies the naming, description, annotation and output-schema conventions

### Requirement: Expected failures are tool results
These failures SHALL be returned as tool results with `isError: true` and a message that states the cause and a next step the caller can take, never as JSON-RPC protocol errors:
- Mopidy offline
- call timed out
- unknown URI
- operation not supported by the backend
- error reported by Mopidy

#### Scenario: Failure while Mopidy is offline
- **GIVEN** Mopidy is unreachable
- **WHEN** a client calls a tool that needs Mopidy
- **THEN** the result has `isError: true` and its text names the Mopidy URL and suggests checking that Mopidy is running

### Requirement: Unexpected errors do not crash the server
An unexpected exception inside a tool handler SHALL produce an `isError: true` result with a generic message. Details, including the stack, SHALL be logged to stderr, and the server SHALL keep serving.

#### Scenario: Handler throws
- **WHEN** a tool handler throws an unexpected error
- **THEN** the caller receives an `isError: true` result, the stack appears only on stderr, and a following call succeeds

### Requirement: Graceful shutdown
On SIGINT or SIGTERM, or when stdin closes in stdio mode, the server SHALL stop accepting requests, close the transport and the Mopidy connection, and exit with code 0 within 5 seconds.

#### Scenario: SIGTERM while idle
- **WHEN** the process receives SIGTERM
- **THEN** it closes the Mopidy connection and exits with code 0

#### Scenario: stdin closed
- **WHEN** the stdio client closes stdin
- **THEN** the process exits with code 0 and does not keep reconnecting to Mopidy
