# Spec Delta

## MODIFIED Requirements

### Requirement: Mopidy errors become tool errors
A JSON-RPC error returned by Mopidy SHALL become an `isError: true` result that includes Mopidy's error message. When the error carries a detail message in its data (Mopidy sends `Application error` as the message and the cause in `data.type` and `data.message`), the result SHALL include that type and detail message instead, and SHALL NOT include the Python traceback. It SHALL NOT become a protocol error or crash the server.

#### Scenario: Mopidy rejects a request
- **WHEN** Mopidy answers a request with a JSON-RPC error
- **THEN** the tool result has `isError: true` and contains Mopidy's message

#### Scenario: Mopidy error detail is surfaced
- **WHEN** Mopidy answers a request with a JSON-RPC error whose message is `Application error` and whose data has type `ValidationError`, message `Expected a valid URI, not 'x'` and a traceback
- **THEN** the tool result has `isError: true`, contains `ValidationError` and `Expected a valid URI, not 'x'`, and does not contain the traceback
