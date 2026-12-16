# Spec Delta

## MODIFIED Requirements

### Requirement: Per-call timeout
Every request to Mopidy SHALL fail with a timeout error result if no response arrives within the call timeout. The default is 15000 ms, configurable via `--call-timeout-ms`. A tool requirement MAY give a named command a longer timeout; that command then uses the longer one. A response arriving after the timeout SHALL be ignored.

#### Scenario: Mopidy never answers
- **GIVEN** the connection is open but Mopidy does not respond to a request
- **WHEN** the call timeout elapses
- **THEN** the result has `isError: true`, states that Mopidy did not respond in time, and states that the operation may still have been applied

#### Scenario: Late response
- **WHEN** a response arrives after its call timed out
- **THEN** it is discarded and does not affect any other call
