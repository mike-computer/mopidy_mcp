// Shared plumbing for the integration suite: runs `src/index.ts` as a child
// process (the way an MCP host launches it) against the real dev Mopidy and
// drives it through the MCP client. Only `file:///music` content is used.
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

export const MOPIDY_URL =
  process.env.MOPIDY_URL ?? "ws://localhost:6680/mopidy/ws";

/** A Mopidy URL nothing listens on, to exercise the offline paths. */
export const UNREACHABLE_MOPIDY_URL = "ws://127.0.0.1:1/mopidy/ws";

/** Every playlist the suite creates starts with this; leftovers are swept. */
const PLAYLIST_PREFIX = "mcp-it-";
const RUN_ID = randomBytes(3).toString("hex");

/** A playlist name unique to this run, so tests never touch user playlists. */
export function playlistName(label: string): string {
  return `${PLAYLIST_PREFIX}${RUN_ID}-${label}`;
}

export const MUSIC_DIR = "file:///music";

interface ToolResult<T> {
  isError: boolean;
  text: string;
  data: T;
}

export interface Entry {
  uri: string;
  name: string;
  tlid: number;
  position?: number;
  durationMs?: number;
}

export interface Status {
  state: "playing" | "paused" | "stopped";
  positionMs: number;
  track?: Entry;
}

export interface Options {
  random: boolean;
  repeat: boolean;
  single: boolean;
  consume: boolean;
}

export interface TracklistPage {
  items: Entry[];
  total: number;
  nextOffset: number | null;
  version: number;
  current: { tlid: number; position: number } | null;
  nextTlid: number | null;
  options: Options;
}

export interface AddResult {
  added: Entry[];
  addedCount: number;
  position: number;
  length: number;
  version: number;
  emptyPlaylists: unknown[];
}

export interface MixerState {
  volume: number | null;
  mute: boolean | null;
}

export interface PlaylistRef {
  uri: string;
  name: string;
  trackCount: number;
}

export interface Server {
  client: Client;
  call: <T = Record<string, never>>(
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<ToolResult<T>>;
  /** Calls a tool that must succeed and returns its structured output. */
  ok: <T = Record<string, never>>(
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<T>;
  /** Calls a tool that must fail with `isError` and returns the message. */
  fail: (name: string, args?: Record<string, unknown>) => Promise<string>;
  close: () => Promise<void>;
}

export interface ConnectOptions {
  args?: string[];
  mopidyUrl?: string;
  /** Wait until the server reports a live Mopidy connection (default true). */
  waitForMopidy?: boolean;
}

/** Spawns the server over stdio and connects an MCP client to it. */
export async function connectServer(
  options: ConnectOptions = {},
): Promise<Server> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", "src/index.ts", ...(options.args ?? [])],
    cwd: ROOT,
    env: {
      PATH: process.env.PATH ?? "",
      MOPIDY_URL: options.mopidyUrl ?? MOPIDY_URL,
    },
    stderr: "ignore",
  });
  const client = new Client({ name: "integration-test", version: "0.0.0" });
  await client.connect(transport);

  const call = async <T>(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<ToolResult<T>> => {
    const result = await client.callTool({ name, arguments: args });
    const first = (result.content as { type: string; text?: string }[]).find(
      (part) => part.type === "text",
    );
    return {
      isError: result.isError === true,
      text: first?.text ?? "",
      data: (result.structuredContent ?? {}) as T,
    };
  };
  const ok = async <T>(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<T> => {
    const result = await call<T>(name, args);
    expect(result.isError, `${name} failed: ${result.text}`).toBe(false);
    return result.data;
  };
  const fail = async (
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<string> => {
    const result = await call(name, args);
    expect(result.isError, `${name} unexpectedly succeeded`).toBe(true);
    return result.text;
  };
  const server: Server = {
    client,
    call,
    ok,
    fail,
    close: () => client.close(),
  };

  if (options.waitForMopidy !== false) {
    await vi.waitFor(
      async () => {
        const status = await call<{ connected: boolean }>("server_get_status");
        if (!status.data.connected) throw new Error("Mopidy not connected yet");
      },
      { timeout: 20_000, interval: 200 },
    );
  }
  return server;
}

/** Puts the shared Mopidy back to a neutral state. */
async function resetMopidy(
  server: Server,
  baseline: MixerState,
): Promise<void> {
  await server.call("playback_stop");
  await server.call("tracklist_clear");
  await server.call("tracklist_set_options", {
    random: false,
    repeat: false,
    single: false,
    consume: false,
  });
  if (baseline.volume !== null) {
    await server.call("mixer_set_state", {
      volume: baseline.volume,
      mute: baseline.mute ?? false,
    });
  }
  const { data } = await server.call<{ items: PlaylistRef[] }>(
    "playlists_list",
    { limit: 200 },
  );
  for (const playlist of data.items) {
    if (playlist.name.startsWith(PLAYLIST_PREFIX)) {
      await server.call("playlists_delete", { uri: playlist.uri });
    }
  }
}

/**
 * Registers hooks that start one server per test file and reset the shared
 * Mopidy before and after every test, so no test sees or leaves state behind.
 */
export function useServer(): Server {
  let server: Server | undefined;
  let baseline: MixerState = { volume: null, mute: null };
  const current = (): Server => {
    if (!server) throw new Error("server is not connected yet");
    return server;
  };

  beforeAll(async () => {
    server = await connectServer();
    baseline = (await server.call<MixerState>("mixer_get_state")).data;
    await resetMopidy(server, baseline);
  });
  afterAll(async () => {
    if (server) {
      await resetMopidy(server, baseline);
      await server.close();
    }
  });
  beforeEach(async () => {
    await resetMopidy(current(), baseline);
  });
  afterEach(async () => {
    await resetMopidy(current(), baseline);
  });

  return {
    get client() {
      return current().client;
    },
    call: (name, args) => current().call(name, args),
    ok: (name, args) => current().ok(name, args),
    fail: (name, args) => current().fail(name, args),
    close: () => current().close(),
  };
}

/** The URIs of the three sine tones, discovered through the library tools. */
export async function discoverTones(server: Server): Promise<string[]> {
  const { items } = await server.ok<{ items: { uri: string }[] }>(
    "library_browse",
    { uri: MUSIC_DIR },
  );
  const uris = items.map((item) => item.uri);
  expect(uris.length).toBeGreaterThanOrEqual(3);
  return uris;
}

/** Adds the first `count` tones to the tracklist and returns the result. */
export async function addTones(
  server: Server,
  tones: string[],
  count = 3,
): Promise<AddResult> {
  return server.ok<AddResult>("tracklist_add", {
    uris: tones.slice(0, count),
  });
}
