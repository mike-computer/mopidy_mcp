# mopidy-mcp

[![npm](https://img.shields.io/npm/v/mopidy-mcp)](https://www.npmjs.com/package/mopidy-mcp)
[![CI](https://github.com/mike-computer/mopidy_mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/mike-computer/mopidy_mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

An [MCP](https://modelcontextprotocol.io) server that lets AI agents control a [Mopidy](https://mopidy.com) music server: search, queue, play, adjust the volume and manage playlists. It works with every Mopidy backend you have enabled (local files, YouTube, Spotify, SoundCloud, …), discovered at runtime.

> Status: pre-1.0. Tool names and inputs may still change before 1.0.

## What you can ask

- _"Play something by Miles Davis."_
- _"What's playing right now?"_
- _"Queue the rest of this album after the current song."_
- _"Shuffle the upcoming tracks and turn the volume down a bit."_
- _"Save the current queue as a playlist called Friday night."_

## Requirements

- Node.js 24 or newer (or Docker, see [Other ways to run](#other-ways-to-run)).
- Mopidy with its HTTP frontend enabled (on by default, `ws://localhost:6680/mopidy/ws`). If Mopidy runs on another machine, make it listen on the network in `mopidy.conf`, then use that machine's address in `MOPIDY_URL`:

  ```ini
  [http]
  hostname = 0.0.0.0
  ```

## Getting started

Every client runs the same command, `npx -y mopidy-mcp`, with `MOPIDY_URL` pointing at Mopidy. Most clients accept this standard config:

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

<details>
<summary>Claude Code</summary>

```bash
claude mcp add mopidy -e MOPIDY_URL=ws://localhost:6680/mopidy/ws -- npx -y mopidy-mcp
```

Add `-s user` to make it available in every project.

</details>

<details>
<summary>Claude Desktop</summary>

Open **Settings → Developer → Edit Config** and add the standard config to `claude_desktop_config.json`, then restart Claude Desktop. See the [MCP user guide](https://modelcontextprotocol.io/quickstart/user).

</details>

<details>
<summary>Codex</summary>

```bash
codex mcp add mopidy --env MOPIDY_URL=ws://localhost:6680/mopidy/ws -- npx -y mopidy-mcp
```

Or add it to `~/.codex/config.toml`:

```toml
[mcp_servers.mopidy]
command = "npx"
args = ["-y", "mopidy-mcp"]
env = { MOPIDY_URL = "ws://localhost:6680/mopidy/ws" }
```

</details>

<details>
<summary>Cursor</summary>

[<img src="https://cursor.com/deeplink/mcp-install-dark.svg" alt="Install in Cursor">](https://cursor.com/en/install-mcp?name=mopidy&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIm1vcGlkeS1tY3AiXSwiZW52Ijp7Ik1PUElEWV9VUkwiOiJ3czovL2xvY2FsaG9zdDo2NjgwL21vcGlkeS93cyJ9fQ%3D%3D)

Or add the standard config to `~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project).

</details>

<details>
<summary>Gemini CLI</summary>

```bash
gemini mcp add -s user -e MOPIDY_URL=ws://localhost:6680/mopidy/ws mopidy npx -y mopidy-mcp
```

Or add the standard config to `~/.gemini/settings.json`.

</details>

<details>
<summary>VS Code (GitHub Copilot)</summary>

[<img src="https://img.shields.io/badge/VS_Code-Install_Server-0098FF?style=flat-square" alt="Install in VS Code">](https://insiders.vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522mopidy%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522mopidy-mcp%2522%255D%252C%2522env%2522%253A%257B%2522MOPIDY_URL%2522%253A%2522ws%253A%2F%2Flocalhost%253A6680%2Fmopidy%2Fws%2522%257D%257D)

Or from a terminal:

```bash
code --add-mcp '{"name":"mopidy","command":"npx","args":["-y","mopidy-mcp"],"env":{"MOPIDY_URL":"ws://localhost:6680/mopidy/ws"}}'
```

</details>

Other clients: use the standard config, or see their MCP documentation. To check the setup, ask the agent for the Mopidy status: `server_get_status` reports whether it is connected, the Mopidy version and the enabled backends.

## Other ways to run

### Streamable HTTP

Serve one instance on the network for several clients:

```bash
MOPIDY_MCP_TOKEN=change-me npx mopidy-mcp --transport http --host 0.0.0.0 --port 3000 --allowed-hosts music.lan
```

The MCP endpoint is `http://<host>:<port>/mcp`. Clients send `Authorization: Bearer <token>` when a token is set. See [Security](#security) before exposing it.

### Docker

The image `ghcr.io/mike-computer/mopidy-mcp` (tags: each release version and `latest`; amd64 and arm64) runs the same CLI as a non-root user. It keeps the CLI defaults: stdio, and HTTP bound to `127.0.0.1` unless you say otherwise. Inside a container `localhost` is the container itself, so point `MOPIDY_URL` at the Mopidy host: `host.docker.internal` (Docker Desktop, or Linux with `--add-host=host.docker.internal:host-gateway`), the host's LAN name or IP, or use `--network host` on Linux.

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

The server also exposes Mopidy's current state as read-only MCP resources (`application/json`). Each one is listed only when its toolset is enabled, and all of them stay available in read-only mode.

| Resource             | Toolset     | Content                                        |
| -------------------- | ----------- | ---------------------------------------------- |
| `mopidy://playback`  | `playback`  | Same as `playback_get_status`.                 |
| `mopidy://tracklist` | `tracklist` | Same as `tracklist_list` (first 50 entries).   |
| `mopidy://mixer`     | `mixer`     | Same as `mixer_get_state`.                     |
| `mopidy://playlists` | `playlists` | Same as `playlists_list` (first 50 playlists). |

When Mopidy reports a change, clients that subscribed get `notifications/resources/updated` (at most once per resource every 250 ms, and for every resource when the connection to Mopidy comes up or is lost). A notification only names the resource; read it again for the new state. Playback position advancing on its own sends no notification.

<details>
<summary>Who receives notifications</summary>

- **stdio, 2025-era clients** (`initialize`): subscribe with `resources/subscribe` and get notifications only for the URIs they subscribed to.
- **stdio and Streamable HTTP, protocol 2026-07-28 clients**: open `subscriptions/listen` with `resourceSubscriptions`.
- **Streamable HTTP, 2025-era clients**: no notifications, because the server answers them one request at a time without a channel back to the client. `resources.subscribe` is not offered to them; they can still list and read every resource.

</details>

## Events

Clients on MCP protocol revision 2026-07-28, over stdio or Streamable HTTP, can subscribe to Mopidy playback events through the [MCP Events extension](https://modelcontextprotocol.io/extensions/events/overview) (`io.modelcontextprotocol/events`, beta). A host can then start an agent turn when a track starts or playback stops, instead of polling `playback_get_status`. 2025-era clients are not offered events.

| Event                    | Toolset    | Arguments                                              | Data                                                               |
| ------------------------ | ---------- | ------------------------------------------------------ | ------------------------------------------------------------------ |
| `playback.track_started` | `playback` | none                                                   | `track`: the started track, as `playback_get_status` returns it.   |
| `playback.state_changed` | `playback` | optional `newState` (`playing`, `paused` or `stopped`) | `oldState`, `newState`. Not sent for a track change while playing. |

- Event types are offered only when the `playback` toolset is enabled, and they stay available in read-only mode: subscribing never changes Mopidy.
- **Delivery:** poll (`events/poll`) and push (`events/stream`, with a heartbeat every 30 s by default). Webhooks are not offered.
- **Missed events:** a client that passes the cursor of its last event gets what it missed from an in-memory buffer of up to 1000 events or 10 minutes per event type. An older cursor, or one from before a server restart, is answered with `truncated: true`.
- **Mopidy disconnects:** subscriptions stay open, but events that happen while the server is disconnected from Mopidy are lost and not reported. Call `playback_get_status` to read the current state.
- Mopidy reports a track change while paused as `paused` to `playing`, immediately followed by `playing` to `paused`, together with a `playback.track_started`. Both state changes are delivered.
- Track names, artists and albums come from the music source and are untrusted text that can try to steer an agent.

**Try it in Claude Code:** MCP events are in public beta there. Start Claude Code with `CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1`, ask which events mopidy-mcp offers, ask Claude to subscribe to one, and approve the permission prompt. See [Subscribe to events from an MCP server](https://code.claude.com/docs/en/mcp.md) for the requirements.

## Troubleshooting

- **The agent says Mopidy is offline.** Check that Mopidy is running and that `MOPIDY_URL` is right. If Mopidy is on another machine, set `hostname = 0.0.0.0` in its `[http]` section and check the firewall allows port 6680. In Docker, `localhost` is the container itself (see [Docker](#docker)). The server starts anyway and reconnects on its own.
- **A source is missing from search results.** Only enabled Mopidy backends are searched; `server_get_status` lists their URI schemes. Install and configure the Mopidy extension for that source.
- **A stream takes a while to start.** Streaming backends such as YouTube can take 10 seconds or more before playback starts; the play tools wait for it.
- **Spotify tracks do not play.** Playback through Mopidy-Spotify needs a Spotify Premium account.
- **Logs.** The server logs to stderr, which your MCP client keeps in its MCP server logs (for Claude Desktop, see [Getting logs](https://modelcontextprotocol.io/quickstart/user)).

## Development

See [AGENTS.md](AGENTS.md) for commands, the OpenSpec workflow and code rules, and `dev/mopidy/` for a dockerized Mopidy to test against.

## License

[MIT](LICENSE)
