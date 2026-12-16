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
  MopidyUnsupportedError,
  notInTracklistError,
} from "../mopidy/errors.js";
import type { PlaybackStateModel, TlTrackModel } from "../mopidy/models.js";
import { playbackApi } from "../mopidy/playback.js";
import { tracklistApi } from "../mopidy/tracklist.js";
import { formatTlTrack, tlTrackOutput } from "./format.js";
import { defineTool, type Tool } from "./registry.js";

/** The status object every playback tool except the history returns (D2). */
const playbackStatusOutput = z.object({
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
async function readStatus(client: MopidyClient): Promise<PlaybackStatus> {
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
  let status = await readStatus(client);
  for (let poll = 0; poll < MAX_POLLS && !isDone(status); poll += 1) {
    await sleep(POLL_INTERVAL_MS);
    status = await readStatus(client);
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

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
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
  handler: (_input, { client }) => readStatus(client),
});

/** Plays without a tlid: resume when paused, start when stopped (D3). */
async function playCurrent(client: MopidyClient): Promise<PlaybackStatus> {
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
  if (state === "playing") return readStatus(client);
  await client.call((mopidy) => playbackApi(mopidy).play());
  const { status, done } = await waitForStatus(
    client,
    (s) => s.state === "playing",
  );
  if (!done) throw playFailedError(undefined, status);
  return status;
}

/** Plays the tracklist entry `tlid` from its start (D3). */
async function playTlid(
  client: MopidyClient,
  tlid: number,
): Promise<PlaybackStatus> {
  const [index, before] = await client.call((mopidy) =>
    Promise.all([
      tracklistApi(mopidy).index(tlid),
      playbackApi(mopidy).getCurrentTlTrack(),
    ]),
  );
  // Mopidy would play the current track instead of an unknown tlid.
  if (index === null) throw notInTracklistError("play", [tlid]);
  await client.call((mopidy) => playbackApi(mopidy).play(tlid));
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
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
  },
  handler: ({ tlid }, { client }) =>
    tlid === undefined ? playCurrent(client) : playTlid(client, tlid),
});

/** Hints of pause, stop and seek: repeating gives the same state (D9). */
const IDEMPOTENT_CONTROL = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
};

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
    if (state === "paused") return readStatus(client);
    await client.call((mopidy) => playbackApi(mopidy).pause());
    const status = await readStatus(client);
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
    "Stop playback. With consume off, the current track stays selected, so playback_play starts it again from the beginning. With consume on (tracklist_set_options), Mopidy removes the stopped track from the tracklist.",
  inputSchema: z.object({}),
  outputSchema: playbackStatusOutput,
  annotations: IDEMPOTENT_CONTROL,
  handler: async (_input, { client }) => {
    await client.call((mopidy) => playbackApi(mopidy).stop());
    return readStatus(client);
  },
});

export const playbackTools: readonly Tool[] = [getStatus, play, pause, stop];
