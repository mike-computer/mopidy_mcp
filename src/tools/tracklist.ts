// The `tracklist` toolset: list, add, remove, clear, move and shuffle the
// Mopidy tracklist (the play queue, shared with every other Mopidy client) and
// set its playback options (design.md D1-D11).
import { z } from "zod";
import { playbackApi } from "../mopidy/playback.js";
import { tracklistApi } from "../mopidy/tracklist.js";
import { formatTlTrack, tlTrackOutput } from "./format.js";
import { pageInput, pageNextOffset, pageOutput } from "./pagination.js";
import { defineTool, type Tool } from "./registry.js";

/** A tracklist entry with its position (design.md D3). */
const tracklistEntryOutput = tlTrackOutput.extend({
  position: z
    .number()
    .int()
    .nonnegative()
    .describe(
      "0-based position in the tracklist; use it with tracklist_move and tracklist_shuffle.",
    ),
});

const versionOutput = z
  .number()
  .int()
  .nonnegative()
  .describe(
    "Tracklist version; Mopidy increases it whenever any client changes the tracklist. Pass it as expectedVersion to tracklist_add, tracklist_move or tracklist_shuffle, but only from a result without a warning.",
  );

const optionsOutput = z
  .object({
    random: z.boolean().describe("Play in random order."),
    repeat: z.boolean().describe("Start over after the last track."),
    single: z
      .boolean()
      .describe("Stop (or, with repeat, repeat) after the current track."),
    consume: z.boolean().describe("Remove each track once it has played."),
  })
  .describe(
    "The tracklist playback options; change them with tracklist_set_options.",
  );

const list = defineTool({
  name: "tracklist_list",
  toolset: "tracklist",
  title: "List the tracklist",
  description:
    "List the Mopidy tracklist (the play queue) one page at a time. Each entry has its position (0 = first) and tlid; use tlids with tracklist_remove and positions with tracklist_move and tracklist_shuffle. Also returns the current entry, nextTlid (the entry that plays when the current track ends; null if playback will stop), the random/repeat/single/consume options, and the tracklist version, which changes whenever any client edits the tracklist. Pass nextOffset as offset for the next page.",
  inputSchema: z.object({
    ...pageInput({ defaultLimit: 50, maxLimit: 200 }),
  }),
  outputSchema: z.object({
    items: z
      .array(tracklistEntryOutput)
      .describe("Entries on this page, in tracklist order."),
    ...pageOutput,
    version: versionOutput,
    current: z
      .object({
        tlid: z.number().int().describe("Tracklist ID of the current entry."),
        position: z
          .number()
          .int()
          .nonnegative()
          .describe("Position of the current entry."),
      })
      .nullable()
      .describe(
        "The entry that is playing or paused; null when there is none.",
      ),
    nextTlid: z
      .number()
      .int()
      .nullable()
      .describe(
        "Tracklist ID of the entry that plays when the current track ends; null if playback will stop.",
      ),
    options: optionsOutput,
  }),
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
  },
  handler: async ({ limit, offset }, { client }) => {
    const [page, total, version, position, currentTlTrack, nextTlid, options] =
      await client.call((mopidy) => {
        const tracklist = tracklistApi(mopidy);
        return Promise.all([
          tracklist.slice(offset, offset + limit),
          tracklist.getLength(),
          tracklist.getVersion(),
          tracklist.index(),
          playbackApi(mopidy).getCurrentTlTrack(),
          tracklist.getEotTlid(),
          tracklist.getOptions(),
        ]);
      });
    return {
      items: page.map((tlTrack, i) => ({
        position: offset + i,
        ...formatTlTrack(tlTrack),
      })),
      total,
      nextOffset: pageNextOffset(total, { limit, offset }),
      version,
      current:
        currentTlTrack !== null && position !== null
          ? { tlid: currentTlTrack.tlid, position }
          : null,
      nextTlid,
      options,
    };
  },
});

export const tracklistTools: readonly Tool[] = [list];
