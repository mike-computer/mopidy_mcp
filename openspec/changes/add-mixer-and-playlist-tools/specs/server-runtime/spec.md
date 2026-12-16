# Spec Delta

## MODIFIED Requirements

### Requirement: Expected failures are tool results
These failures SHALL be returned as tool results with `isError: true` and a message that states the cause and a next step the caller can take, never as JSON-RPC protocol errors:
- Mopidy offline
- call timed out
- unknown URI
- operation not supported by the backend
- error reported by Mopidy
- request that conflicts with the current state, such as a playlist name that already exists or a playlist that changed since the caller read it

#### Scenario: Failure while Mopidy is offline
- **GIVEN** Mopidy is unreachable
- **WHEN** a client calls a tool that needs Mopidy
- **THEN** the result has `isError: true` and its text names the Mopidy URL and suggests checking that Mopidy is running

#### Scenario: Conflict message names the cause and a next step
- **WHEN** a tool fails because the request conflicts with the current state
- **THEN** the message names the operation, the conflict, and what the caller can do instead

### Requirement: Unknown URI errors name the enabled schemes
When a tool fails because Mopidy found nothing for one or more URIs, the message SHALL quote the URIs (at most five, then how many more). If a URI's scheme has no enabled backend, it SHALL list the enabled URI schemes as reported by Mopidy; otherwise it SHALL suggest where to copy the URI from: `library_search` or `library_browse` results by default, or the tool that lists the kind of item the caller asked for, such as `playlists_list` for playlists.

#### Scenario: Unknown URI message lists enabled schemes
- **GIVEN** the enabled URI schemes are `file`, `youtube` and `yt`
- **WHEN** a tool fails for `spotify:track:abc`
- **THEN** the message names `spotify:track:abc` and the schemes `file`, `youtube` and `yt`

#### Scenario: Unknown URI message for an enabled scheme
- **WHEN** a tool fails for `file:///music/missing.wav` and `file` is an enabled scheme
- **THEN** the message names the URI and suggests copying URIs from `library_search` or `library_browse`

#### Scenario: Long URI lists are truncated in messages
- **WHEN** a tool fails for 8 unknown URIs
- **THEN** the message quotes the first 5 and says that 3 more were not found

#### Scenario: Unknown URI message with a specific source
- **WHEN** a tool fails for the playlist URI `m3u:Gone.m3u8` with an enabled scheme and names `playlists_list` as the source
- **THEN** the message names the URI, suggests copying it from `playlists_list`, and does not mention `library_search`
