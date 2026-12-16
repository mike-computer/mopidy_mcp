# Spec Delta

## MODIFIED Requirements

### Requirement: Expected failures are tool results
These failures SHALL be returned as tool results with `isError: true` and a message that states the cause and a next step the caller can take, never as JSON-RPC protocol errors:
- Mopidy offline
- call timed out
- unknown URI
- operation not supported by the backend
- request that conflicts with the current Mopidy state (a precondition failure)
- error reported by Mopidy

#### Scenario: Failure while Mopidy is offline
- **GIVEN** Mopidy is unreachable
- **WHEN** a client calls a tool that needs Mopidy
- **THEN** the result has `isError: true` and its text names the Mopidy URL and suggests checking that Mopidy is running

## ADDED Requirements

### Requirement: Precondition errors name the operation, the reason and a next step
When a tool cannot perform a request because of the current Mopidy state, and the caller can change that state or its request (for example an empty tracklist or a stale tracklist version), the tool SHALL fail with `isError: true` and the message `Cannot <operation>: <reason>. <next step>`, where the next step names a tool or input the caller can use.

#### Scenario: Precondition failure message names the operation, the reason and a next step
- **GIVEN** the tracklist is empty
- **WHEN** `tracklist_shuffle` is called
- **THEN** the result has `isError: true` and its text is exactly `Cannot shuffle the tracklist: the tracklist is empty. Add tracks with tracklist_add first.`

### Requirement: Precondition item lists are truncated
When a precondition message lists items, it SHALL show at most five, rendering a tracklist ID as `tlid <n>` and a URI in quotes, followed by how many more there are.

#### Scenario: Long item lists in precondition messages are truncated
- **GIVEN** none of the tlids 101 to 108 is in the tracklist
- **WHEN** `tracklist_remove` is called with `tlids: [101, 102, 103, 104, 105, 106, 107, 108]`
- **THEN** the result has `isError: true`, its text contains `tlid 101, tlid 102, tlid 103, tlid 104, tlid 105 and 3 more`, and it does not contain `tlid 106`
