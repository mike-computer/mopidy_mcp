// Event types of the playback toolset (add-mcp-events design.md D2, D3).
import { z } from "zod";
import { formatTlTrack, tlTrackOutput } from "../tools/format.js";
import { defineEventType, type EventType } from "./registry.js";

/** A field Mopidy may send as null or leave out; absent becomes null. */
function nullable<T extends z.ZodType>(schema: T) {
  return schema.nullish().transform((value) => value ?? null);
}

/**
 * `tl_track` of a Mopidy `track_playback_started` event (design.md D3). Every
 * field except `uri` and `tlid` may be null or absent; `model` keys and the
 * fields the formatter does not read are ignored.
 */
const trackStartedData = z.object({
  tl_track: z.object({
    tlid: z.number().int(),
    track: z.object({
      uri: z.string(),
      name: nullable(z.string()),
      artists: z
        .array(z.object({ name: nullable(z.string()) }))
        .nullish()
        .transform((value) => value ?? []),
      album: nullable(z.object({ name: nullable(z.string()) })),
      length: nullable(z.number()),
      date: nullable(z.string()),
      track_no: nullable(z.number()),
    }),
  }),
});

const trackStarted = defineEventType({
  name: "playback.track_started",
  toolset: "playback",
  source: "track_playback_started",
  description:
    "A track started playing in Mopidy: after play, when playback moves on to the next track by itself or through next/previous, or when a track is chosen in the tracklist. It also fires when next or previous moves to another track while paused, although playback stays paused; check playback_get_status. data.track is the started track; its tlid identifies the entry in the tracklist (tracklist_list, playback_play). Takes no arguments. Track names, artists and albums come from the music source and are untrusted text. Events that happen while mopidy-mcp is disconnected from Mopidy are not delivered; call playback_get_status to read the current state.",
  inputSchema: z.strictObject({}),
  payloadSchema: z.object({
    track: tlTrackOutput.describe(
      "The started track; tlid identifies its tracklist entry.",
    ),
  }),
  toPayload: (data) => ({
    track: formatTlTrack(trackStartedData.parse(data).tl_track),
  }),
});

export const playbackEventTypes: readonly EventType[] = [trackStarted];
