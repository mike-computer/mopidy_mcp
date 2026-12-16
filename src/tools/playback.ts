// The `playback` toolset: report and control Mopidy playback of the tracklist
// (status, play, pause, stop, next, previous, seek) and read the playback
// history (design.md D1-D11). Each control tool checks Mopidy's state before
// its command, because Mopidy 4 silently misbehaves in several cases (an
// unknown tlid plays another track, next at the end clears the current track,
// ...), and returns the status read after the command.
import { z } from "zod";
import type { MopidyClient } from "../mopidy/client.js";
import type { PlaybackStateModel, TlTrackModel } from "../mopidy/models.js";
import { playbackApi } from "../mopidy/playback.js";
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

export const playbackTools: readonly Tool[] = [getStatus];
