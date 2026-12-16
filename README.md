# mopidy-mcp

An [MCP](https://modelcontextprotocol.io) server that lets AI agents control a [Mopidy](https://mopidy.com) music server. It talks to one Mopidy instance over its JSON-RPC WebSocket API and works with every Mopidy backend you have enabled (local files, YouTube, Spotify, SoundCloud, …). Backends are discovered at runtime.

> Status: 0.1.0, the first release; tool names and inputs may still change before 1.0. The server exposes `server_get_status`, the `library` tools (browse, search, look up, images), the `tracklist` tools (list, add, remove, clear, move, shuffle, options), the `playback` tools (status, play, pause, stop, next, previous, seek, history), the `mixer` tools (volume and mute) and the `playlists` tools (list, get, create, add and remove tracks, delete).

## Requirements

- Node.js 24 or newer
- A running Mopidy server with the HTTP frontend enabled (default `ws://localhost:6680/mopidy/ws`)

## Usage

### stdio (default)

Add it to your MCP client, for example Claude Desktop's `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "mopidy": {
      "command": "npx",
      "args": ["-y", "mopidy-mcp"],
      "env": { "MOPIDY_URL": "ws://localhost:6680/mopidy/ws" }
    }
  }
}
```

### Streamable HTTP

```bash
MOPIDY_MCP_TOKEN=change-me npx mopidy-mcp --transport http --host 0.0.0.0 --port 3000 --allowed-hosts music.lan
```

The MCP endpoint is `http://<host>:<port>/mcp`. Clients send `Authorization: Bearer <token>` when a token is set.

The server starts even when Mopidy is down, reconnects automatically, and reports connection problems as tool errors.

### Docker

The image `ghcr.io/mike-computer/mopidy-mcp` (tags: the version, e.g. `0.1.0`, and `latest` for stable releases; amd64 and arm64) runs the same CLI as a non-root user. It keeps the CLI defaults: stdio, and HTTP bound to `127.0.0.1` unless you say otherwise. Inside a container `localhost` is the container itself, so point `MOPIDY_URL` at the Mopidy host: `host.docker.internal` (Docker Desktop, or Linux with `--add-host=host.docker.internal:host-gateway`), the host's LAN name or IP, or use `--network host` on Linux.

stdio: the MCP client starts the container and talks to it over stdin/stdout, so `-i` is required.

```json
{
  "mcpServers": {
    "mopidy": {
      "command": "docker",
      "args": [
        "run",
        "-i",
        "--rm",
        "-e",
        "MOPIDY_URL=ws://host.docker.internal:6680/mopidy/ws",
        "ghcr.io/mike-computer/mopidy-mcp"
      ]
    }
  }
}
```

Streamable HTTP: the server must bind to `0.0.0.0` inside the container to be reachable through the published port. That disables the default localhost-only Host check, so set the allowed hosts and a token:

```bash
docker run -d --name mopidy-mcp --restart unless-stopped \
  -p 3000:3000 \
  -e MOPIDY_URL=ws://music.lan:6680/mopidy/ws \
  -e MOPIDY_MCP_TOKEN=change-me \
  -e MOPIDY_MCP_ALLOWED_HOSTS=music.lan \
  ghcr.io/mike-computer/mopidy-mcp --transport http --host 0.0.0.0
```

For access from the same machine only, publish with `-p 127.0.0.1:3000:3000` and set `MOPIDY_MCP_ALLOWED_HOSTS=localhost`. Without a token or allowed hosts the server logs the same warnings as outside Docker (see [Security](#security)).

## Configuration

Flags take precedence over environment variables.

| Flag                | Environment variable         | Default                         | Description                                                                                                                         |
| ------------------- | ---------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `--mopidy-url`      | `MOPIDY_URL`                 | `ws://localhost:6680/mopidy/ws` | Mopidy WebSocket endpoint (`ws://` or `wss://`).                                                                                    |
| `--transport`       | `MOPIDY_MCP_TRANSPORT`       | `stdio`                         | `stdio` or `http`.                                                                                                                  |
| `--host`            | `MOPIDY_MCP_HOST`            | `127.0.0.1`                     | HTTP bind address. Use `0.0.0.0` for LAN access.                                                                                    |
| `--port`            | `MOPIDY_MCP_PORT`            | `3000`                          | HTTP port.                                                                                                                          |
| (env only)          | `MOPIDY_MCP_TOKEN`           | unset                           | Bearer token required on HTTP requests. Unset means open access. Env-only so it never shows up in process lists.                    |
| `--allowed-hosts`   | `MOPIDY_MCP_ALLOWED_HOSTS`   | empty                           | Comma-separated host names or IPs clients use to reach the server (checked against `Host` and `Origin`; case and port are ignored). |
| `--read-only`       | `MOPIDY_MCP_READ_ONLY`       | `false`                         | Expose only tools that do not change Mopidy state. `--no-read-only` overrides the env var.                                          |
| `--toolsets`        | `MOPIDY_MCP_TOOLSETS`        | all                             | Comma-separated subset of `playback, tracklist, library, mixer, playlists, server`. `server` is always enabled.                     |
| `--call-timeout-ms` | `MOPIDY_MCP_CALL_TIMEOUT_MS` | `15000`                         | Fail a Mopidy request that gets no answer within this time.                                                                         |

## Security

- HTTP binds to `127.0.0.1` by default, and only `localhost` Host headers are accepted (DNS-rebinding protection).
- For LAN access, bind to `0.0.0.0` **and** set `--allowed-hosts` to the names or IPs clients use. Without it the server logs a warning and does not validate `Host`.
- Without `MOPIDY_MCP_TOKEN` anyone who can reach the port can control Mopidy; the server logs a warning. Use a token, and put a reverse proxy in front for TLS.
- Browser requests carrying an `Origin` header outside the allowed hosts are rejected.

## Tools

| Tool                      | Toolset     | Read-only | Description                                                                                          |
| ------------------------- | ----------- | --------- | ---------------------------------------------------------------------------------------------------- |
| `server_get_status`       | `server`    | yes       | Connection state, Mopidy version, and URI schemes of enabled backends.                               |
| `library_browse`          | `library`   | yes       | List backend root directories, or the entries of a directory URI.                                    |
| `library_search`          | `library`   | yes       | Search tracks, albums and artists by free text or field filters.                                     |
| `library_lookup`          | `library`   | yes       | Resolve track, album, playlist or channel URIs to their tracks.                                      |
| `library_get_images`      | `library`   | yes       | Cover image URLs and sizes for URIs.                                                                 |
| `tracklist_list`          | `tracklist` | yes       | One page of the play queue with positions, tlids, the current entry, options and version.            |
| `tracklist_add`           | `tracklist` | no        | Add tracks by URI, including albums and stored playlists, at the end or at a position.               |
| `tracklist_remove`        | `tracklist` | no        | Remove entries by tlid, or every entry of the given track URIs.                                      |
| `tracklist_clear`         | `tracklist` | no        | Remove every entry; this also stops playback.                                                        |
| `tracklist_move`          | `tracklist` | no        | Move one entry or a block of entries to a new position.                                              |
| `tracklist_shuffle`       | `tracklist` | no        | Shuffle the whole tracklist or a range of it once.                                                   |
| `tracklist_set_options`   | `tracklist` | no        | Set the random, repeat, single and consume options.                                                  |
| `playback_get_status`     | `playback`  | yes       | State, current track with tlid, position and stream title.                                           |
| `playback_play`           | `playback`  | no        | Play a track by tlid, or resume or start the tracklist; waits for playback to start.                 |
| `playback_pause`          | `playback`  | no        | Pause playback, keeping the position.                                                                |
| `playback_stop`           | `playback`  | no        | Stop playback; with consume on, Mopidy may remove the stopped track.                                 |
| `playback_next`           | `playback`  | no        | Skip to the next track, keeping the state; fails at the end instead of stopping.                     |
| `playback_previous`       | `playback`  | no        | Go back to the previous track, keeping the state; fails at the start.                                |
| `playback_seek`           | `playback`  | no        | Seek within the current track while playing or paused.                                               |
| `playback_get_history`    | `playback`  | yes       | Recently played tracks, newest first, with their start times.                                        |
| `mixer_get_state`         | `mixer`     | yes       | Volume (0-100) and mute state; null when Mopidy cannot report them.                                  |
| `mixer_set_state`         | `mixer`     | no        | Set an absolute or relative volume and/or mute; returns the state read back.                         |
| `playlists_list`          | `playlists` | yes       | Stored playlists of every backend, paginated, and the URI schemes that store playlists.              |
| `playlists_get`           | `playlists` | yes       | Name and tracks of a stored playlist, paginated, each with its position.                             |
| `playlists_create`        | `playlists` | no        | Create a stored playlist, optionally with tracks from URIs or the tracklist; refuses existing names. |
| `playlists_add_tracks`    | `playlists` | no        | Add tracks from URIs or the tracklist to a stored playlist, keeping its existing tracks.             |
| `playlists_remove_tracks` | `playlists` | no        | Remove tracks by position, each checked against the expected track URI.                              |
| `playlists_delete`        | `playlists` | no        | Delete a stored playlist; returns its name and track count.                                          |

## Resources

The server also exposes Mopidy's current state as MCP resources (`application/json`). Resources are read-only; each one is listed only when its toolset is enabled with `--toolsets`, and all of them stay available in read-only mode.

| Resource             | Toolset     | Content                                        |
| -------------------- | ----------- | ---------------------------------------------- |
| `mopidy://playback`  | `playback`  | Same as `playback_get_status`.                 |
| `mopidy://tracklist` | `tracklist` | Same as `tracklist_list` (first 50 entries).   |
| `mopidy://mixer`     | `mixer`     | Same as `mixer_get_state`.                     |
| `mopidy://playlists` | `playlists` | Same as `playlists_list` (first 50 playlists). |

When Mopidy reports a change, the server sends `notifications/resources/updated` for the affected resources, at most once per resource every 250 ms, and once for every resource when the connection to Mopidy comes up or is lost. Who receives them depends on the transport and the client's protocol version:

- **stdio, 2025-era clients** (`initialize`): subscribe with `resources/subscribe` and get notifications only for the URIs they subscribed to.
- **stdio and Streamable HTTP, protocol 2026-07-28 clients**: open `subscriptions/listen` with `resourceSubscriptions`.
- **Streamable HTTP, 2025-era clients**: no notifications, because the server answers them one request at a time without a channel back to the client. `resources.subscribe` is not offered to them; they can still list and read every resource.

A notification only names the resource; read it again to get the new state. Playback position advancing on its own sends no notification.

## Development

See [AGENTS.md](AGENTS.md) for commands, the OpenSpec workflow and code rules, and `dev/mopidy/` for a dockerized Mopidy to test against.

## License

[MIT](LICENSE)
