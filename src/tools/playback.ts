// The `playback` toolset: report and control Mopidy playback of the tracklist
// (status, play, pause, stop, next, previous, seek) and read the playback
// history (design.md D1-D11). Each control tool checks Mopidy's state before
// its command, because Mopidy 4 silently misbehaves in several cases (an
// unknown tlid plays another track, next at the end clears the current track,
// ...), and returns the status read after the command.
import { z } from "zod";
import type { MopidyClient } from "../mopidy/client.js";
import {
  emptyTracklistError,
  MopidyPreconditionError,
  MopidyTimeoutError,
  MopidyUnsupportedError,
  notInTracklistError,
} from "../mopidy/errors.js";
import { historyApi } from "../mopidy/history.js";
import type {
  HistoryEntryModel,
  PlaybackStateModel,
  TlTrackModel,
} from "../mopidy/models.js";
import { playbackApi } from "../mopidy/playback.js";
import { tracklistApi } from "../mopidy/tracklist.js";
import { formatTlTrack, tlTrackOutput } from "./format.js";
import { pageInput, pageOutput, paginate } from "./pagination.js";
import { defineTool, type Tool, type ToolDeps } from "./registry.js";

/** The status object every playback tool except the history returns (D2). */
export const playbackStatusOutput = z.object({
  state: z.enum(["playing", "paused", "stopped"]).describe("Playback state."),
  track: tlTrackOutput
    .optional()
    .describe(
      "The current track: playing, paused, or selected while stopped. tlid identifies it in the tracklist.",
    ),
  positionMs: z
    .number()
    .int()
    .nonnegative()
    .describe("Playback position in the current track, in milliseconds."),
  streamTitle: z
    .string()
    .optional()
    .describe(
      "Title the stream itself reports, such as the current song on an internet radio station. Absent for ordinary tracks.",
    ),
});

type PlaybackStatus = z.output<typeof playbackStatusOutput>;

function formatStatus(
  state: PlaybackStateModel,
  tlTrack: TlTrackModel | null,
  position: number | null,
  streamTitle: string | null,
): PlaybackStatus {
  return {
    state,
    ...(tlTrack !== null && { track: formatTlTrack(tlTrack) }),
    positionMs: position ?? 0,
    ...(streamTitle !== null && streamTitle !== "" && { streamTitle }),
  };
}

/** The four status reads in one bounded call, sent back to back (D2). */
export async function readPlaybackStatus(
  client: MopidyClient,
): Promise<PlaybackStatus> {
  const [state, tlTrack, position, streamTitle] = await client.call(
    (mopidy) => {
      const playback = playbackApi(mopidy);
      return Promise.all([
        playback.getState(),
        playback.getCurrentTlTrack(),
        playback.getTimePosition(),
        playback.getStreamTitle(),
      ]);
    },
  );
  return formatStatus(state, tlTrack, position, streamTitle);
}

/** Pause between status reads while waiting for a track to start (D4). */
const POLL_INTERVAL_MS = 250;
/** Status reads after the first one: 12 x 250 ms = 3 s (D4). */
const MAX_POLLS = 12;

function sleep(ms: number): Promise<void> {
  // Global setTimeout, so vitest fake timers drive the wait (D4).
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Reads the status right after a command, then every 250 ms for up to 3 s
 * until `isDone` holds (D4). Mopidy reports `playing` only once the audio
 * layer has the new stream, which takes about a second for YouTube. Errors
 * from a read propagate.
 */
async function waitForStatus(
  client: MopidyClient,
  isDone: (status: PlaybackStatus) => boolean,
): Promise<{ status: PlaybackStatus; done: boolean }> {
  let status = await readPlaybackStatus(client);
  for (let poll = 0; poll < MAX_POLLS && !isDone(status); poll += 1) {
    await sleep(POLL_INTERVAL_MS);
    status = await readPlaybackStatus(client);
  }
  return { status, done: isDone(status) };
}

/** The status in words, for error messages (D11). */
function describeStatus({ state, track }: PlaybackStatus): string {
  if (track === undefined) return `${state} with no current track`;
  const tlid = `tlid ${String(track.tlid)}`;
  if (state === "playing") return `playing ${tlid}`;
  if (state === "paused") return `paused in ${tlid}`;
  return `stopped with ${tlid} selected`;
}

/** E3: playback did not start within the wait (D3, D11). */
function playFailedError(
  tlid: number | undefined,
  status: PlaybackStatus,
): MopidyPreconditionError {
  const what =
    tlid === undefined
      ? "playback did not start"
      : `tlid ${String(tlid)} did not start`;
  return new MopidyPreconditionError(
    tlid === undefined ? "start playback" : `play tlid ${String(tlid)}`,
    `3 s after the play command Mopidy is ${describeStatus(status)}, so ${what}; the track may be unplayable on its backend, or still buffering`,
    "Check playback_get_status in a few seconds. If it still does not show the track playing, call playback_stop, then playback_play with the tlid of another track from tracklist_list; playback_play without a tlid would retry the same track.",
  );
}

/** E10: Mopidy could not play the track a skip changed to (D6, D11). */
function skipFailedError(
  operation: string,
  expectedTlid: number,
  status: PlaybackStatus,
): MopidyPreconditionError {
  return new MopidyPreconditionError(
    operation,
    `Mopidy could not play tlid ${String(expectedTlid)} and is now ${describeStatus(status)}; the track is probably unplayable on its backend`,
    "Call tracklist_list to see the remaining tracks, then playback_play with the tlid of the one to play.",
  );
}

/**
 * Minimum timeout of the play, next and previous commands (design.md P3).
 * Mopidy answers them only after the backend resolved the new track (up to
 * 14 s for YouTube); 45 s plus the 3 s wait stays under the usual 60 s MCP
 * request timeout.
 */
const COMMAND_TIMEOUT_FLOOR_MS = 45_000;

/**
 * T1: a play, next or previous command timed out (design.md P3, D11). Still a
 * MopidyTimeoutError; only the message differs, because the generic "check the
 * state before you retry" leads agents to restart a slow stream.
 */
class PlaybackCommandTimeoutError extends MopidyTimeoutError {
  override name = "PlaybackCommandTimeoutError";
  constructor(command: PlaybackCommand, timeoutMs: number) {
    super(timeoutMs);
    this.message = `Mopidy did not respond to the ${command} command within ${String(timeoutMs)} ms. It may still have been applied: streams such as YouTube can take long to resolve, so the track may still start. Wait a few seconds, then call playback_get_status. Do not repeat the command: calling playback_play with the same tlid again would restart the track.`;
  }
}

type PlaybackCommand = "play" | "next" | "previous";

/**
 * Sends a play, next or previous command with the longer command timeout,
 * and reports its timeout as T1 (design.md P3). Never resends.
 */
async function sendCommand(
  { client, config }: ToolDeps,
  command: PlaybackCommand,
  request: Parameters<MopidyClient["call"]>[0],
): Promise<void> {
  const timeoutMs = Math.max(config.callTimeoutMs, COMMAND_TIMEOUT_FLOOR_MS);
  try {
    await client.call(request, { timeoutMs });
  } catch (error) {
    if (error instanceof MopidyTimeoutError)
      throw new PlaybackCommandTimeoutError(command, error.timeoutMs);
    throw error;
  }
}

/** E11: the track from before a skip is still current (D6, D11). */
function skipNotStartedError(
  direction: SkipDirection,
  expectedTlid: number,
  status: PlaybackStatus,
): MopidyPreconditionError {
  const tlid = `tlid ${String(expectedTlid)}`;
  return new MopidyPreconditionError(
    direction.operation,
    `3 s after the ${direction.command} command Mopidy is ${describeStatus(status)}, so ${tlid} did not start; it may be buffering or unplayable on its backend`,
    `Check playback_get_status in a few seconds. If it still does not show ${tlid}, call playback_stop, then playback_play with a tlid from tracklist_list.`,
  );
}

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
};

/** Hints of pause, stop and seek: repeating gives the same state (D9). */
const IDEMPOTENT_CONTROL = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
};

/** Hints of play, next and previous: repeating changes the track again (D9). */
const REPEATABLE_CONTROL = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
};

const getStatus = defineTool({
  name: "playback_get_status",
  toolset: "playback",
  title: "Get the playback status",
  description:
    "Report what Mopidy is playing: state (playing, paused or stopped), the current track with its tlid and durationMs, positionMs, and streamTitle for streams such as internet radio. Use it before controlling playback, or to check the outcome of a slow start.",
  inputSchema: z.object({}),
  outputSchema: playbackStatusOutput,
  annotations: READ_ONLY,
  handler: (_input, { client }) => readPlaybackStatus(client),
});

/** Plays without a tlid: resume when paused, start when stopped (D3). */
async function playCurrent(deps: ToolDeps): Promise<PlaybackStatus> {
  const { client } = deps;
  const [state, length] = await client.call((mopidy) =>
    Promise.all([
      playbackApi(mopidy).getState(),
      tracklistApi(mopidy).getLength(),
    ]),
  );
  // Checked before the state, so a phantom `paused` on an empty tracklist
  // also gets this error.
  if (length === 0) throw emptyTracklistError("play");
  // Mopidy's play() would restart the playing track.
  if (state === "playing") return readPlaybackStatus(client);
  await sendCommand(deps, "play", (mopidy) => playbackApi(mopidy).play());
  const { status, done } = await waitForStatus(
    client,
    (s) => s.state === "playing",
  );
  if (!done) throw playFailedError(undefined, status);
  return status;
}

/** Plays the tracklist entry `tlid` from its start (D3). */
async function playTlid(deps: ToolDeps, tlid: number): Promise<PlaybackStatus> {
  const { client } = deps;
  const [index, before] = await client.call((mopidy) =>
    Promise.all([
      tracklistApi(mopidy).index(tlid),
      playbackApi(mopidy).getCurrentTlTrack(),
    ]),
  );
  // Mopidy would play the current track instead of an unknown tlid.
  if (index === null) throw notInTracklistError("play", [tlid]);
  await sendCommand(deps, "play", (mopidy) => playbackApi(mopidy).play(tlid));
  const { status, done } = await waitForStatus(
    client,
    (s) => s.state === "playing" && s.track?.tlid === tlid,
  );
  if (done) return status;
  // Mopidy skipped the requested track as unplayable and plays a later one.
  // When it still reports the track from before the command as playing,
  // nothing plays: the position is frozen (design.md P17).
  if (
    status.state === "playing" &&
    status.track !== undefined &&
    status.track.tlid !== (before?.tlid ?? null)
  )
    return status;
  throw playFailedError(tlid, status);
}

const play = defineTool({
  name: "playback_play",
  toolset: "playback",
  title: "Play or resume",
  description:
    "Start or resume playback of the tracklist. With tlid, play that tracklist track from its start (also if it is the current track). Without tlid, resume if paused, start the current or first track if stopped, and do nothing if already playing. Returns the playback status afterwards. Tracks must be in the tracklist first (tracklist_add returns their tlids). If a track cannot be played, Mopidy may skip ahead to a later one, so check track.tlid in the result. Streams can take several seconds to start. With consume on (tracklist_set_options), Mopidy removes the track that was playing from the tracklist when another starts.",
  inputSchema: z.object({
    tlid: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        "Tracklist ID (tlid) of the track to play from its start, as shown by tracklist_add, tracklist_list or playback_get_status. Omit to resume when paused, or to start the current track (or the first one) when stopped.",
      ),
  }),
  outputSchema: playbackStatusOutput,
  annotations: REPEATABLE_CONTROL,
  handler: ({ tlid }, deps) =>
    tlid === undefined ? playCurrent(deps) : playTlid(deps, tlid),
});

const pause = defineTool({
  name: "playback_pause",
  toolset: "playback",
  title: "Pause",
  description:
    "Pause playback, keeping the position. Resume with playback_play. Does nothing if already paused; fails if playback is stopped.",
  inputSchema: z.object({}),
  outputSchema: playbackStatusOutput,
  annotations: IDEMPOTENT_CONTROL,
  handler: async (_input, { client }) => {
    const state = await client.call((mopidy) => playbackApi(mopidy).getState());
    // Mopidy would enter a `paused` state, without a track when none is
    // selected, that only stop leaves (design.md Context).
    if (state === "stopped")
      throw new MopidyPreconditionError(
        "pause",
        "playback is stopped",
        "Start playback with playback_play first.",
      );
    if (state === "paused") return readPlaybackStatus(client);
    await client.call((mopidy) => playbackApi(mopidy).pause());
    const status = await readPlaybackStatus(client);
    // Mopidy keeps the state when the backend's pause fails.
    if (status.state !== "paused")
      throw new MopidyUnsupportedError(
        `pause ${status.track?.uri ?? "the current track"}`,
        `its backend did not pause it (playback is still ${status.state})`,
        "Use playback_stop instead.",
      );
    return status;
  },
});

const stop = defineTool({
  name: "playback_stop",
  toolset: "playback",
  title: "Stop",
  description:
    "Stop playback. With consume off, the current track stays selected, so playback_play starts it again from the beginning. With consume on (tracklist_set_options), Mopidy may remove the stopped track from the tracklist, and does not always: check track in the result, which is present only while the stopped track is still current.",
  inputSchema: z.object({}),
  outputSchema: playbackStatusOutput,
  annotations: IDEMPOTENT_CONTROL,
  handler: async (_input, { client }) => {
    await client.call((mopidy) => playbackApi(mopidy).stop());
    return readPlaybackStatus(client);
  },
});

/** What differs between next and previous (D6, E5-E7). */
interface SkipDirection {
  command: "next" | "previous";
  operation: string;
  /** E6 / E7: Mopidy reports no next (previous) track. */
  noTargetReason: string;
  noTargetNextStep: string;
}

const NEXT: SkipDirection = {
  command: "next",
  operation: "skip to the next track",
  noTargetReason:
    "there is no next track, because the current track is the last one to play and repeat is off",
  noTargetNextStep:
    "Turn on repeat with tracklist_set_options, play a specific track with playback_play and its tlid, or stop with playback_stop.",
};

const PREVIOUS: SkipDirection = {
  command: "previous",
  operation: "go back to the previous track",
  noTargetReason:
    "there is no previous track, because the current track is the first one and repeat, random and consume are off",
  noTargetNextStep:
    "Use playback_seek with positionMs 0 to restart the current track, or playback_play with a tlid.",
};

/**
 * Changes to the next or previous track, keeping the state (D6). Refuses to
 * run off either end of the tracklist, where Mopidy would stop and clear the
 * current track.
 */
async function skip(
  deps: ToolDeps,
  direction: SkipDirection,
): Promise<PlaybackStatus> {
  const { client } = deps;
  const isNext = direction.command === "next";
  const [beforeState, current, expectedTlid] = await client.call((mopidy) => {
    const tracklist = tracklistApi(mopidy);
    const playback = playbackApi(mopidy);
    return Promise.all([
      playback.getState(),
      playback.getCurrentTlTrack(),
      isNext ? tracklist.getNextTlid() : tracklist.getPreviousTlid(),
    ]);
  });
  // Mopidy would do nothing, though get_next_tlid reports the first track.
  if (current === null)
    throw new MopidyPreconditionError(
      direction.operation,
      "no track is playing, paused or selected",
      "Start playback with playback_play first.",
    );
  if (expectedTlid === null)
    throw new MopidyPreconditionError(
      direction.operation,
      direction.noTargetReason,
      direction.noTargetNextStep,
    );
  const beforeTlid = current.tlid;
  await sendCommand(deps, direction.command, (mopidy) => {
    const playback = playbackApi(mopidy);
    return isNext ? playback.next() : playback.previous();
  });
  const { status, done } = await waitForStatus(
    client,
    (s) => s.track?.tlid === expectedTlid && s.state === beforeState,
  );
  // With nothing playable after (before) an unplayable track, Mopidy stops
  // and clears the current track (design.md P18).
  if (!done && (status.track === undefined || status.state !== beforeState))
    throw skipFailedError(direction.operation, expectedTlid, status);
  // Mopidy keeps the old track current until the new stream starts, so the
  // new one is still buffering or could not be played (design.md D6). When
  // expectedTlid is beforeTlid (a restart), the wait above already succeeded.
  if (!done && status.track?.tlid === beforeTlid)
    throw skipNotStartedError(direction, expectedTlid, status);
  // Otherwise Mopidy skipped an unplayable track and moved on to a later one.
  return status;
}

const next = defineTool({
  name: "playback_next",
  toolset: "playback",
  title: "Next track",
  description:
    "Skip to the next track in the tracklist, keeping the playing, paused or stopped state. Respects the repeat and random options (tracklist_set_options). Fails instead of stopping when the current track is the last one and repeat is off, and when the next track cannot be played. With consume on, Mopidy removes the track you skip from the tracklist if it was playing or paused.",
  inputSchema: z.object({}),
  outputSchema: playbackStatusOutput,
  annotations: REPEATABLE_CONTROL,
  handler: (_input, deps) => skip(deps, NEXT),
});

const previous = defineTool({
  name: "playback_previous",
  toolset: "playback",
  title: "Previous track",
  description:
    "Go back to the previous track in the tracklist, keeping the playing, paused or stopped state. With repeat, random or consume on, Mopidy restarts the current track instead. Fails at the first track when those options are off (use playback_seek with positionMs 0 to restart the track), and when the previous track cannot be played.",
  inputSchema: z.object({}),
  outputSchema: playbackStatusOutput,
  annotations: REPEATABLE_CONTROL,
  handler: (_input, deps) => skip(deps, PREVIOUS),
});

const seek = defineTool({
  name: "playback_seek",
  toolset: "playback",
  title: "Seek",
  description:
    "Seek to positionMs in the current track, while playing or paused. Fails while stopped (use playback_play first), beyond the track's durationMs (use playback_next to skip), or for tracks without a known duration such as live streams.",
  inputSchema: z.object({
    positionMs: z
      .number()
      .int()
      .min(0)
      .max(86_400_000)
      .describe(
        "Position to seek to, in milliseconds from the start of the current track (0 to 86400000, which is 24 h). Must not exceed the track's durationMs.",
      ),
  }),
  outputSchema: playbackStatusOutput,
  annotations: IDEMPOTENT_CONTROL,
  handler: async ({ positionMs }, { client }) => {
    const [state, current] = await client.call((mopidy) => {
      const playback = playbackApi(mopidy);
      return Promise.all([playback.getState(), playback.getCurrentTlTrack()]);
    });
    // While stopped, Mopidy would start playback, or keep a hidden position
    // that the next play of any track starts from (design.md Context).
    if (state === "stopped" || current === null)
      throw new MopidyPreconditionError(
        "seek",
        "no track is playing or paused",
        "Start playback with playback_play, then seek.",
      );
    const { uri, length } = current.track;
    // Mopidy refuses a null length, and treats any position as past the end
    // of a 0 length.
    if (length === null || length <= 0)
      throw new MopidyUnsupportedError(
        `seek in ${uri}`,
        "the track has no known duration, as with live streams",
        "Use playback_next or playback_play to change tracks instead.",
      );
    // Mopidy would skip to the next track and report success.
    if (positionMs > length)
      throw new MopidyPreconditionError(
        `seek to ${String(positionMs)} ms`,
        `the current track is ${String(length)} ms long`,
        `Pass a positionMs from 0 to ${String(length)}, or use playback_next to skip the track.`,
      );
    const seeked = await client.call((mopidy) =>
      playbackApi(mopidy).seek(positionMs),
    );
    if (!seeked)
      throw new MopidyUnsupportedError(
        `seek in ${uri}`,
        "its backend reported that the seek failed",
        "Retry once; if it fails again, restart the track with playback_play and its tlid.",
      );
    return readPlaybackStatus(client);
  },
});

const historyEntryOutput = z.object({
  playedAtMs: z
    .number()
    .int()
    .positive()
    .describe(
      "When the track started playing, in milliseconds since the Unix epoch (UTC).",
    ),
  uri: z.string().describe("Track URI."),
  name: z
    .string()
    .optional()
    .describe(
      'Artist names and track title as Mopidy recorded them, for example "Artist - Title".',
    ),
});

/** The Ref's `type` is always `track` in the history, so it is dropped (D8). */
function formatHistoryEntry([playedAtMs, ref]: HistoryEntryModel): z.output<
  typeof historyEntryOutput
> {
  return {
    playedAtMs,
    uri: ref.uri,
    ...(ref.name !== null && ref.name !== "" && { name: ref.name }),
  };
}

const getHistory = defineTool({
  name: "playback_get_history",
  toolset: "playback",
  title: "Get the playback history",
  description:
    "List tracks Mopidy has started playing, newest first, with playedAtMs (Unix epoch milliseconds), uri and name. The history is kept by the Mopidy server since it started (or restored from its saved state) and covers every client, not only this one. Paginated: pass nextOffset as offset for older entries.",
  inputSchema: z.object({
    ...pageInput({ defaultLimit: 50, maxLimit: 200 }),
  }),
  outputSchema: z.object({
    items: z
      .array(historyEntryOutput)
      .describe("Played tracks on this page, newest first."),
    ...pageOutput,
  }),
  annotations: READ_ONLY,
  handler: async ({ limit, offset }, { client }) => {
    const history = await client.call((mopidy) =>
      historyApi(mopidy).getHistory(),
    );
    const page = paginate(history, { limit, offset });
    return { ...page, items: page.items.map(formatHistoryEntry) };
  },
});

export const playbackTools: readonly Tool[] = [
  getStatus,
  play,
  pause,
  stop,
  next,
  previous,
  seek,
  getHistory,
];
