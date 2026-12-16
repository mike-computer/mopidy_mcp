// The `playlists` toolset: list, view, create, edit and delete the stored
// playlists of whatever Mopidy backends store playlists
// (add-mixer-and-playlist-tools design.md D4-D16).
import { z } from "zod";
import type { MopidyClient } from "../mopidy/client.js";
import {
  emptyPlaylistsError,
  MopidyPreconditionError,
  MopidyUnknownUriError,
  MopidyUnsupportedError,
} from "../mopidy/errors.js";
import { libraryApi } from "../mopidy/library.js";
import type { PlaylistModel, TrackModel } from "../mopidy/models.js";
import { playlistsApi } from "../mopidy/playlists.js";
import { formatRef, formatTrack, refOutput, trackOutput } from "./format.js";
import { pageInput, pageOutput, paginate } from "./pagination.js";
import { defineTool, type Tool } from "./registry.js";
import {
  assertSchemesEnabled,
  expandPlaylistUris,
  findUnhandledUris,
  uriField,
  uriScheme,
  urisField,
} from "./uri.js";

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

/** Per-client write queue: the settled tail and how many writes are in it (D13). */
const writeQueues = new WeakMap<
  MopidyClient,
  { tail: Promise<void>; size: number }
>();

/**
 * Runs `fn` after every earlier playlist write of this client has settled, so
 * read-modify-write edits through this server never interleave (D13). A failed
 * write does not block the next one.
 */
function exclusive<T>(client: MopidyClient, fn: () => Promise<T>): Promise<T> {
  let queue = writeQueues.get(client);
  if (queue === undefined) {
    queue = { tail: Promise.resolve(), size: 0 };
    writeQueues.set(client, queue);
  }
  const state = queue;
  state.size += 1;
  const run = state.tail.then(fn).finally(() => {
    state.size -= 1;
  });
  state.tail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Most tracks one playlists_create or playlists_add_tracks call adds (D10). */
const MAX_TRACKS_PER_EDIT = 500;

function tooManyTracksError(count: number): MopidyPreconditionError {
  return new MopidyPreconditionError(
    `add ${String(count)} tracks`,
    `at most ${String(MAX_TRACKS_PER_EDIT)} tracks can be added in one call`,
    `Add fewer URIs per call; a single URI with more than ${String(MAX_TRACKS_PER_EDIT)} tracks cannot be added.`,
  );
}

/**
 * The tracks of `uris`, in order and with duplicates, exactly as
 * library.lookup returns them (D10). Stored playlists are expanded first.
 * Fails without writing anything when a URI resolves to nothing, when only
 * empty stored playlists were given, or when there are more than 500 tracks.
 */
async function resolveTrackUris(
  client: MopidyClient,
  uris: readonly string[],
): Promise<TrackModel[]> {
  const expanded = await expandPlaylistUris(client, uris);
  if (expanded.uris.length === 0)
    throw emptyPlaylistsError("add tracks", expanded.emptyPlaylists);
  if (expanded.uris.length > MAX_TRACKS_PER_EDIT)
    throw tooManyTracksError(expanded.uris.length);
  const unique = [...new Set(expanded.uris)];
  const found = await client.call((mopidy) =>
    libraryApi(mopidy).lookup(unique),
  );
  const notFound = unique.filter((uri) => (found[uri] ?? []).length === 0);
  if (notFound.length > 0) {
    await assertSchemesEnabled(client, notFound);
    throw new MopidyUnknownUriError(notFound);
  }
  const tracks = expanded.uris.flatMap((uri) => found[uri] ?? []);
  if (tracks.length > MAX_TRACKS_PER_EDIT)
    throw tooManyTracksError(tracks.length);
  return tracks;
}

/** The tracks of the caller's track source (D10, D16). */
function resolveTrackSource(
  client: MopidyClient,
  source: { trackUris: readonly string[] },
): Promise<TrackModel[]> {
  return resolveTrackUris(client, source.trackUris);
}

/** `playlists.save`; a null answer means the backend did not save it (D10). */
async function savePlaylist(
  client: MopidyClient,
  playlist: PlaylistModel,
): Promise<PlaylistModel> {
  const saved = await client.call((mopidy) =>
    playlistsApi(mopidy).save(playlist),
  );
  if (saved === null)
    throw new MopidyUnsupportedError(
      `save playlist ${JSON.stringify(playlist.uri)}`,
      "the backend did not save it; it may be read-only, or it failed (see the Mopidy log)",
      "Check the playlist with playlists_get before retrying.",
    );
  return saved;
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

const addTracks = defineTool({
  name: "playlists_add_tracks",
  toolset: "playlists",
  title: "Add tracks to a stored playlist",
  description:
    "Add tracks to a stored playlist without touching its existing tracks, from trackUris (up to 100 track, album or stored-playlist URIs, each expanded to its tracks), at most 500 tracks per call. Appends by default; position inserts at that 0-based index. Nothing is saved if any URI resolves to nothing. Works only for playlists from playlists_list.",
  inputSchema: z.object({
    uri: playlistUriInput(),
    trackUris: urisField(
      "Up to 100 track, album, stored-playlist or other library URIs to add; each is expanded to its tracks, in order, at most 500 tracks in total. Duplicates are kept.",
      100,
    ),
    position: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        "0-based position to insert the tracks at (0 = start); the track there and later ones move down. Omit to append.",
      ),
  }),
  outputSchema: z.object({
    uri: z.string().describe("Playlist URI."),
    name: playlistNameOutput,
    added: z.number().int().min(0).describe("Number of tracks added."),
    position: z
      .number()
      .int()
      .min(0)
      .describe("0-based position of the first added track."),
    trackCount: z
      .number()
      .int()
      .min(0)
      .describe("Number of tracks in the playlist after the change."),
  }),
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
  },
  handler: async ({ uri, position, ...source }, { client }) => {
    // Resolving only reads and can be slow, so it runs outside the queue (D10).
    const tracks = await resolveTrackSource(client, source);
    return exclusive(client, async () => {
      const playlist = await lookupPlaylist(client, uri);
      const count = playlist.tracks.length;
      const at = position ?? count;
      if (at > count)
        throw new MopidyPreconditionError(
          `add tracks at position ${String(at)} of ${JSON.stringify(uri)}`,
          `the playlist has ${String(count)} tracks`,
          `Use a position from 0 to ${String(count)}, or omit position to append.`,
        );
      const saved = await savePlaylist(client, {
        ...playlist,
        tracks: [
          ...playlist.tracks.slice(0, at),
          ...tracks,
          ...playlist.tracks.slice(at),
        ],
      });
      return {
        uri: saved.uri,
        ...nameOf(saved),
        added: tracks.length,
        position: at,
        trackCount: saved.tracks.length,
      };
    });
  },
});

const create = defineTool({
  name: "playlists_create",
  toolset: "playlists",
  title: "Create a stored playlist",
  description:
    "Create a stored playlist, optionally with initial tracks from trackUris (up to 100 track, album or stored-playlist URIs, each expanded to its tracks), at most 500 tracks. Nothing is created if any URI resolves to nothing. Fails if a playlist with the same name already exists, because some backends would empty it; add to the existing one with playlists_add_tracks instead. uriScheme picks the backend; see uriSchemes from playlists_list.",
  inputSchema: z.object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .describe(
        "Name of the new playlist (1-100 characters). Some backends adjust it, for example m3u replaces / with |; the result has the final name.",
      ),
    uriScheme: z
      .string()
      .trim()
      .toLowerCase()
      .max(32)
      .regex(/^[a-z][a-z0-9+.-]*$/, "Expected a URI scheme such as m3u")
      .optional()
      .describe(
        "URI scheme of the backend to store the playlist in, from uriSchemes of playlists_list (for example m3u). Omit to let Mopidy choose.",
      ),
    trackUris: urisField(
      "Up to 100 track, album, stored-playlist or other library URIs whose tracks become the playlist's initial tracks, in order; at most 500 tracks in total. Duplicates are kept.",
      100,
    ).optional(),
  }),
  outputSchema: z.object({
    uri: z.string().describe("URI of the new playlist."),
    name: playlistNameOutput,
    trackCount: z
      .number()
      .int()
      .min(0)
      .describe("Number of tracks in the new playlist."),
  }),
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
  },
  handler: async ({ name, uriScheme: scheme, ...source }, { client }) => {
    // Resolve first, outside the queue, so a bad URI creates nothing (D7).
    const tracks =
      source.trackUris === undefined
        ? undefined
        : await resolveTrackSource(client, { trackUris: source.trackUris });
    return exclusive(client, async () => {
      const [schemes, existing] = await client.call((mopidy) => {
        const playlists = playlistsApi(mopidy);
        return Promise.all([playlists.getUriSchemes(), playlists.asList()]);
      });
      const operation = `create playlist ${JSON.stringify(name)}`;
      if (schemes.length === 0)
        throw new MopidyUnsupportedError(
          operation,
          "no enabled backend stores playlists",
          "Enable a Mopidy extension that stores playlists (Mopidy's bundled m3u extension does), then retry.",
        );
      if (scheme !== undefined && !schemes.includes(scheme))
        throw new MopidyUnsupportedError(
          `${operation} in ${scheme}`,
          `the ${scheme} backend does not store playlists (playlist URI schemes: ${schemes.join(", ")})`,
          "Use one of these schemes as uriScheme, or omit it.",
        );
      const key = name.toLowerCase();
      const duplicate = existing.find(
        (ref) =>
          (scheme === undefined || uriScheme(ref.uri) === scheme) &&
          ref.name?.trim().toLowerCase() === key,
      );
      if (duplicate !== undefined)
        throw new MopidyPreconditionError(
          operation,
          `a playlist with this name already exists: ${JSON.stringify(duplicate.uri)}; creating it again would empty it on some backends`,
          "Use playlists_add_tracks with that URI, or choose another name.",
        );
      const created = await client.call((mopidy) =>
        playlistsApi(mopidy).create(name, scheme),
      );
      if (created === null)
        throw new MopidyUnsupportedError(
          operation,
          "the backend did not create it; it may not support creating playlists, or it failed (see the Mopidy log)",
          "Check playlists_list, or retry with another uriScheme.",
        );
      let result = created;
      if (tracks !== undefined) {
        const saved = await client.call((mopidy) =>
          playlistsApi(mopidy).save({ ...created, tracks }),
        );
        if (saved === null)
          throw new MopidyUnsupportedError(
            `save the tracks of the new playlist ${JSON.stringify(created.uri)}`,
            "the playlist was created empty, but the backend did not save its tracks (see the Mopidy log)",
            "Add them with playlists_add_tracks, or remove the empty playlist with playlists_delete.",
          );
        result = saved;
      }
      return {
        uri: result.uri,
        ...nameOf(result),
        trackCount: result.tracks.length,
      };
    });
  },
});

export const playlistsTools: readonly Tool[] = [list, get, create, addTracks];
