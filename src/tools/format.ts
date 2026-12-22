// Compact rendering of Mopidy models for tool output (design.md S3), with the
// zod output schemas tools put in their outputSchema. Keys are camelCase and
// absent values are omitted, never set to undefined. Time values are whole
// milliseconds in fields ending in `Ms`.
import { z } from "zod";
import type {
  AlbumModel,
  ArtistModel,
  ImageModel,
  RefModel,
  TlTrackModel,
} from "../mopidy/models.js";

export const trackOutput = z.object({
  uri: z.string().describe("Track URI; pass it to other tools as is."),
  name: z.string().optional().describe("Track title."),
  artists: z.array(z.string()).optional().describe("Artist names."),
  album: z.string().optional().describe("Album name."),
  durationMs: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Track length in milliseconds; absent when unknown."),
  date: z.string().optional().describe("Release date or year."),
  trackNo: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Track number on its album."),
});

export const tlTrackOutput = trackOutput.extend({
  tlid: z
    .number()
    .int()
    .describe("Tracklist ID of this entry in the current tracklist."),
});

export const refOutput = z.object({
  uri: z.string().describe("URI of the entry."),
  name: z.string().optional().describe("Display name."),
  type: z
    .string()
    .describe(
      "Entry type: directory (browse it further), track, album, artist or playlist (pass to library_lookup).",
    ),
});

export const albumOutput = z.object({
  uri: z.string().optional().describe("Album URI."),
  name: z.string().optional().describe("Album name."),
  artists: z.array(z.string()).optional().describe("Album artist names."),
  date: z.string().optional().describe("Release date or year."),
  trackCount: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Number of tracks on the album."),
});

export const artistOutput = z.object({
  uri: z.string().optional().describe("Artist URI."),
  name: z.string().optional().describe("Artist name."),
});

export const imageOutput = z.object({
  uri: z.string().describe("Image URL."),
  width: z.number().int().optional().describe("Width in pixels, when known."),
  height: z.number().int().optional().describe("Height in pixels, when known."),
});

type TrackOutput = z.output<typeof trackOutput>;
type TlTrackOutput = z.output<typeof tlTrackOutput>;
type RefOutput = z.output<typeof refOutput>;
type AlbumOutput = z.output<typeof albumOutput>;
type ArtistOutput = z.output<typeof artistOutput>;
type ImageOutput = z.output<typeof imageOutput>;

/**
 * The track fields the compact formatter reads. RPC models satisfy it, and so
 * do parsed Mopidy event payloads, which carry `model` instead of `__model__`.
 */
export interface TrackFields {
  uri: string;
  name: string | null;
  artists: readonly { name: string | null }[];
  album: { name: string | null } | null;
  length: number | null;
  date: string | null;
  track_no: number | null;
}

/** The tracklist entry fields the compact formatter reads. */
export interface TlTrackFields {
  tlid: number;
  track: TrackFields;
}

/** Mopidy has a value: not null, not missing, not an empty string. */
function has<T>(value: T | null | undefined): value is T {
  return value !== null && value !== undefined && value !== "";
}

function artistNames(
  artists: readonly { name: string | null }[],
): { artists: string[] } | Record<string, never> {
  const names = artists.map((artist) => artist.name).filter(has);
  return names.length > 0 ? { artists: names } : {};
}

export function formatTrack(track: TrackFields): TrackOutput {
  return {
    uri: track.uri,
    ...(has(track.name) && { name: track.name }),
    ...artistNames(track.artists),
    ...(has(track.album?.name) && { album: track.album.name }),
    ...(has(track.length) && track.length > 0 && { durationMs: track.length }),
    ...(has(track.date) && { date: track.date }),
    ...(has(track.track_no) && { trackNo: track.track_no }),
  };
}

// TlTrackModel is assignable to TlTrackFields; naming it too lets callers pass
// an RPC model literal (with `__model__`) without an excess-property error.
export function formatTlTrack(
  tlTrack: TlTrackFields | TlTrackModel,
): TlTrackOutput {
  return { tlid: tlTrack.tlid, ...formatTrack(tlTrack.track) };
}

export function formatRef(ref: RefModel): RefOutput {
  return {
    uri: ref.uri,
    ...(has(ref.name) && { name: ref.name }),
    type: ref.type,
  };
}

export function formatAlbum(album: AlbumModel): AlbumOutput {
  return {
    ...(has(album.uri) && { uri: album.uri }),
    ...(has(album.name) && { name: album.name }),
    ...artistNames(album.artists),
    ...(has(album.date) && { date: album.date }),
    ...(has(album.num_tracks) && { trackCount: album.num_tracks }),
  };
}

export function formatArtist(artist: ArtistModel): ArtistOutput {
  return {
    ...(has(artist.uri) && { uri: artist.uri }),
    ...(has(artist.name) && { name: artist.name }),
  };
}

export function formatImage(image: ImageModel): ImageOutput {
  return {
    uri: image.uri,
    ...(has(image.width) && { width: image.width }),
    ...(has(image.height) && { height: image.height }),
  };
}
