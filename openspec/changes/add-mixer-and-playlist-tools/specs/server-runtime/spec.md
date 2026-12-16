# Spec Delta

## MODIFIED Requirements

### Requirement: Unknown URI errors name the enabled schemes
When a tool fails because Mopidy found nothing for one or more URIs, the message SHALL quote the URIs (at most five, then how many more). If a URI's scheme has no enabled backend, it SHALL list the enabled URI schemes as reported by Mopidy. In both cases it SHALL end with where to copy the URI from: `library_search` or `library_browse` results by default, or the tool that lists the kind of item the caller asked for, such as `playlists_list` for playlists.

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
- **WHEN** a tool fails for the playlist URI `m3u:Gone.m3u8`, `m3u` is an enabled scheme, and the tool names `playlists_list` as the source
- **THEN** the message names the URI, suggests copying it from `playlists_list`, and does not mention `library_search`

#### Scenario: Unknown URI message with a specific source and a disabled scheme
- **GIVEN** the enabled URI schemes are `file` and `m3u`
- **WHEN** a tool fails for the playlist URI `spotify:playlist:abc` and names `playlists_list` as the source
- **THEN** the message names the URI and the schemes `file` and `m3u`, suggests copying the URI from `playlists_list`, and does not mention `library_search`
