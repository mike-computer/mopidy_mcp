# mopidy-connection Specification

## Purpose

Maintains the single connection between mopidy-mcp and one Mopidy server, making offline, reconnecting and slow states predictable for every tool, and lets callers inspect that state.

## Requirements

### Requirement: Start independently of Mopidy
The server SHALL start and answer MCP `initialize` and `tools/list` whether or not Mopidy is reachable, and SHALL connect in the background.

#### Scenario: Mopidy down at startup
- **GIVEN** nothing listens at the Mopidy URL
- **WHEN** the server starts
- **THEN** it completes MCP initialization and lists its tools

### Requirement: Automatic reconnection
After the connection is lost, or if the first attempt fails, the server SHALL retry automatically with backoff that starts at 1 second and doubles up to a cap of 30 seconds, without a restart. Each state change SHALL be logged to stderr.

#### Scenario: Mopidy restarts
- **GIVEN** the server is connected
- **WHEN** Mopidy stops and later starts again
- **THEN** the server reconnects without a restart and later tool calls succeed

### Requirement: Bounded wait for connection
A tool call made while not connected SHALL wait up to 5 seconds for the connection to come online. If it is still offline, the call SHALL fail with an offline error result. It SHALL NOT be sent to Mopidy later.

#### Scenario: Connection comes up during the wait
- **GIVEN** the server is reconnecting
- **WHEN** a tool is called and the connection comes online 1 second later
- **THEN** the call is sent and succeeds

#### Scenario: Still offline after the wait
- **GIVEN** Mopidy stays unreachable
- **WHEN** a tool is called
- **THEN** after about 5 seconds the result has `isError: true` with an offline message, and the request is never sent to Mopidy afterwards

### Requirement: Per-call timeout
Every request to Mopidy SHALL fail with a timeout error result if no response arrives within the call timeout. The default is 15000 ms, configurable via `--call-timeout-ms`. A tool requirement MAY give a named command a longer timeout; that command then uses the longer one. A response arriving after the timeout SHALL be ignored.

#### Scenario: Mopidy never answers
- **GIVEN** the connection is open but Mopidy does not respond to a request
- **WHEN** the call timeout elapses
- **THEN** the result has `isError: true`, states that Mopidy did not respond in time, and states that the operation may still have been applied

#### Scenario: Late response
- **WHEN** a response arrives after its call timed out
- **THEN** it is discarded and does not affect any other call

### Requirement: Connection lost during a call
If the connection drops while a request is in flight, that call SHALL fail with an offline error result stating that the outcome is unknown. Calls SHALL NOT be retried automatically.

#### Scenario: Drop mid-call
- **WHEN** the WebSocket closes while a request is pending
- **THEN** the result has `isError: true`, says the connection was lost and the outcome is unknown, and the request is not resent

### Requirement: Mopidy errors become tool errors
A JSON-RPC error returned by Mopidy SHALL become an `isError: true` result that includes Mopidy's error message, or, when the error's `data.message` is a string, `data.type` (if present) and `data.message` in its place. Mopidy sends `Application error` as the message and the cause in `data.type` and `data.message`. The result SHALL NOT include the Python traceback, and SHALL NOT render a missing type as text such as `undefined`. It SHALL NOT become a protocol error or crash the server.

#### Scenario: Mopidy rejects a request
- **WHEN** Mopidy answers a request with a JSON-RPC error
- **THEN** the tool result has `isError: true` and contains Mopidy's message

#### Scenario: Mopidy error detail is surfaced
- **WHEN** Mopidy answers a request with a JSON-RPC error whose message is `Application error` and whose data has type `ValidationError`, message `Expected a valid URI, not 'x'` and a traceback
- **THEN** the tool result has `isError: true`, contains `ValidationError` and `Expected a valid URI, not 'x'`, and does not contain the traceback

#### Scenario: Mopidy error detail without a type
- **WHEN** Mopidy answers a request with a JSON-RPC error whose message is `Application error` and whose data has the message `Backend failed` and no type
- **THEN** the tool result has `isError: true`, contains `Backend failed`, and contains neither `undefined` nor `Application error`

### Requirement: Status tool
The server SHALL provide `server_get_status`, which takes no input and is read-only, non-destructive and idempotent. It SHALL return:
- `connected`
- `mopidyUrl`
- `mopidyVersion` and `uriSchemes`, fetched from Mopidy, or `null` when offline
- `readOnly`
- `toolsets`

Being offline is a normal result, not an error.

#### Scenario: Connected
- **GIVEN** Mopidy is reachable with backends `file` and `youtube` enabled
- **WHEN** `server_get_status` is called
- **THEN** it returns `connected: true`, the Mopidy version, and `uriSchemes` containing `file` and `youtube` as reported by Mopidy

#### Scenario: Offline
- **GIVEN** Mopidy is unreachable
- **WHEN** `server_get_status` is called
- **THEN** it returns promptly, without waiting for the connection, with `connected: false`, `mopidyVersion: null`, `uriSchemes: null`, and without `isError`

#### Scenario: Available in read-only mode
- **GIVEN** read-only mode
- **WHEN** a client lists tools
- **THEN** `server_get_status` is listed
