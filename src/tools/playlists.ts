// The `playlists` toolset: list, view, create, edit and delete the stored
// playlists of whatever Mopidy backends store playlists
// (add-mixer-and-playlist-tools design.md D4-D16).
import { z } from "zod";
import type { MopidyClient } from "../mopidy/client.js";
import {
  MopidyUnknownUriError,
  MopidyUnsupportedError,
} from "../mopidy/errors.js";
import type { PlaylistModel } from "../mopidy/models.js";
import { playlistsApi } from "../mopidy/playlists.js";
import { formatRef, formatTrack, refOutput, trackOutput } from "./format.js";
import { pageInput, pageOutput, paginate } from "./pagination.js";
import { defineTool, type Tool } from "./registry.js";
import { findUnhandledUris, uriField, uriScheme } from "./uri.js";

const PAGE = { defaultLimit: 50, maxLimit: 200 };

/** The next step of every unknown playlist URI error (D6). */
const PLAYLIST_SOURCE = "Copy the URI exactly from playlists_list, then retry.";

const playlistUriInput = () => uriField("Playlist URI from playlists_list.");

/** A playlist track with its 0-based position in the playlist (D5). */
const playlistTrackOutput = trackOutput.extend({
  position: z
    .number()
    .int()
    .min(0)
    .describe(
      "0-based position in the playlist; pass it to playlists_add_tracks or playlists_remove_tracks.",
    ),
});

const playlistNameOutput = z
  .string()
  .optional()
  .describe("Playlist name; absent when the backend has none.");

/** `{ name }` when the playlist has a name, else nothing. */
function nameOf(playlist: PlaylistModel): { name?: string } {
  return playlist.name === null || playlist.name === ""
    ? {}
    : { name: playlist.name };
}

/**
 * Explains why Mopidy found no playlist for `uri` and throws (D6): a scheme
 * without a backend, a backend that stores no playlists, or not found. Both
 * scheme lists are requested concurrently, only on this failure path.
 */
async function explainMissingPlaylist(
  client: MopidyClient,
  uri: string,
): Promise<never> {
  const [{ unhandled, enabledSchemes }, playlistSchemes] = await Promise.all([
    findUnhandledUris(client, [uri]),
    client.call((mopidy) => playlistsApi(mopidy).getUriSchemes()),
  ]);
  if (unhandled.length > 0)
    throw new MopidyUnknownUriError([uri], enabledSchemes, PLAYLIST_SOURCE);
  const scheme = uriScheme(uri);
  if (!playlistSchemes.includes(scheme))
    throw new MopidyUnsupportedError(
      `use ${JSON.stringify(uri)} as a stored playlist`,
      `the ${scheme} backend does not store playlists (playlist URI schemes: ${playlistSchemes.length > 0 ? playlistSchemes.join(", ") : "none"})`,
      "Use library_lookup to get its tracks, or playlists_create to make a stored playlist with them.",
    );
  throw new MopidyUnknownUriError([uri], undefined, PLAYLIST_SOURCE);
}

/** The whole stored playlist; a missing one is explained and thrown (D6). */
async function lookupPlaylist(
  client: MopidyClient,
  uri: string,
): Promise<PlaylistModel> {
  const found = await client.call((mopidy) => playlistsApi(mopidy).lookup(uri));
  return found ?? explainMissingPlaylist(client, uri);
}

const list = defineTool({
  name: "playlists_list",
  toolset: "playlists",
  title: "List stored playlists",
  description:
    "List the stored playlists of every backend that stores them, with uri and name, paginated. uriSchemes lists the URI schemes of those backends; pass one as uriScheme to playlists_create. Use playlists_get for a playlist's tracks. Playlists of backends that do not store playlists (for example YouTube playlists found by library_search) are not listed; use library_lookup for those.",
  inputSchema: z.object({ ...pageInput(PAGE) }),
  outputSchema: z.object({
    items: z
      .array(refOutput)
      .describe("Stored playlists on this page, in Mopidy's order."),
    ...pageOutput,
    uriSchemes: z
      .array(z.string())
      .describe(
        "URI schemes of the backends that store playlists, for playlists_create's uriScheme.",
      ),
  }),
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
  },
  handler: async (page, { client }) => {
    const [refs, uriSchemes] = await client.call((mopidy) => {
      const playlists = playlistsApi(mopidy);
      return Promise.all([playlists.asList(), playlists.getUriSchemes()]);
    });
    return { ...paginate(refs.map(formatRef), page), uriSchemes };
  },
});

const get = defineTool({
  name: "playlists_get",
  toolset: "playlists",
  title: "Get a stored playlist",
  description:
    "Get a stored playlist's name and tracks, paginated, each with its 0-based position in the playlist. Positions are what playlists_add_tracks and playlists_remove_tracks take. Many backends store only a URI and name per track, so durations and artists may be missing; use library_lookup on a track URI for details.",
  inputSchema: z.object({ uri: playlistUriInput(), ...pageInput(PAGE) }),
  outputSchema: z.object({
    uri: z.string().describe("Playlist URI."),
    name: playlistNameOutput,
    tracks: z
      .array(playlistTrackOutput)
      .describe("Tracks on this page, in playlist order."),
    ...pageOutput,
  }),
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
  },
  handler: async ({ uri, ...page }, { client }) => {
    const playlist = await lookupPlaylist(client, uri);
    const { items, total, nextOffset } = paginate(
      playlist.tracks.map((track, position) => ({
        position,
        ...formatTrack(track),
      })),
      page,
    );
    return {
      uri: playlist.uri,
      ...nameOf(playlist),
      tracks: items,
      total,
      nextOffset,
    };
  },
});

export const playlistsTools: readonly Tool[] = [list, get];
