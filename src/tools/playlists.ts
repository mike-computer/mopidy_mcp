// The `playlists` toolset: list, view, create, edit and delete the stored
// playlists of whatever Mopidy backends store playlists
// (add-mixer-and-playlist-tools design.md D4-D16).
import { z } from "zod";
import type { MopidyClient } from "../mopidy/client.js";
import {
  emptyPlaylistsError,
  emptyTracklistError,
  MopidyError,
  MopidyOfflineError,
  MopidyPreconditionError,
  MopidyUnknownUriError,
  MopidyUnsupportedError,
} from "../mopidy/errors.js";
import { libraryApi } from "../mopidy/library.js";
import type { PlaylistModel, TrackModel } from "../mopidy/models.js";
import { playlistsApi } from "../mopidy/playlists.js";
import { tracklistApi } from "../mopidy/tracklist.js";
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

/** Page sizes of the playlist tools; the playlists resource reads the default page. */
export const PLAYLISTS_PAGE = { defaultLimit: 50, maxLimit: 200 };

/** The next step of every unknown playlist URI error (D6). */
const PLAYLIST_SOURCE = "Copy the URI exactly from playlists_list, then retry.";

const playlistUriInput = () => uriField("Playlist URI from playlists_list.");

const fromTracklistInput = (description: string) =>
  z.boolean().optional().describe(description);

/** Both trackUris and fromTracklist: true were given. */
function hasBothSources(input: {
  trackUris?: readonly string[] | undefined;
  fromTracklist?: boolean | undefined;
}): boolean {
  return input.trackUris !== undefined && input.fromTracklist === true;
}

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

/**
 * A playlist list entry. `type` is described here, not by the shared
 * refOutput, because library_lookup finds nothing for stored playlists (D4).
 */
const playlistRefOutput = refOutput.extend({
  type: z.string().describe('Always "playlist"; pass uri to playlists_get.'),
});

/**
 * Saving the initial tracks of a just-created playlist failed with a typed
 * Mopidy error (timeout, rejection, lost connection, offline). Keeps that
 * error's wording, including "may still have been applied", and adds the
 * created URI and how to finish or undo it (D7 step 6).
 */
class CreatedPlaylistSaveError extends MopidyError {
  override name = "CreatedPlaylistSaveError";
  constructor(uri: string, cause: MopidyError) {
    super(
      `The playlist ${JSON.stringify(uri)} was created, but saving its tracks failed: ${cause.message} The new playlist may be empty; add the tracks with playlists_add_tracks, or remove it with playlists_delete.`,
      { cause },
    );
  }
}

/** Name key of the duplicate-name check: trimmed, NFC, lower case (D7). */
function nameKey(name: string): string {
  return name.trim().normalize("NFC").toLowerCase();
}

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
 * write does not block the next one. A write that waited behind another fails
 * at once while Mopidy is offline, so N queued writes do not wait N × 5 s.
 */
function exclusive<T>(client: MopidyClient, fn: () => Promise<T>): Promise<T> {
  let queue = writeQueues.get(client);
  if (queue === undefined) {
    queue = { tail: Promise.resolve(), size: 0 };
    writeQueues.set(client, queue);
  }
  const state = queue;
  const waited = state.size > 0;
  state.size += 1;
  const turn = (): Promise<T> => {
    if (waited && !client.isOnline()) throw new MopidyOfflineError(client.url);
    return fn();
  };
  const run = state.tail.then(turn).finally(() => {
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

/**
 * The tracks of the current tracklist, in order and without tlids (D16). Reads
 * one entry past the limit, so a long tracklist is detected cheaply.
 */
async function readTracklistTracks(
  client: MopidyClient,
): Promise<TrackModel[]> {
  const operation = "save the tracklist as a playlist";
  const [length, entries] = await client.call((mopidy) => {
    const tracklist = tracklistApi(mopidy);
    return Promise.all([
      tracklist.getLength(),
      tracklist.slice(0, MAX_TRACKS_PER_EDIT + 1),
    ]);
  });
  if (entries.length === 0) throw emptyTracklistError(operation);
  if (entries.length > MAX_TRACKS_PER_EDIT)
    throw new MopidyPreconditionError(
      operation,
      `the tracklist has ${String(length)} entries, and at most ${String(MAX_TRACKS_PER_EDIT)} tracks can be added in one call`,
      `Add its tracks with trackUris in parts of at most ${String(MAX_TRACKS_PER_EDIT)} (tracklist_list gives their URIs).`,
    );
  return entries.map((entry) => entry.track);
}

/** The tracks of the caller's track source (D10, D16). */
function resolveTrackSource(
  client: MopidyClient,
  source: { trackUris: readonly string[] } | { fromTracklist: true },
): Promise<TrackModel[]> {
  return "trackUris" in source
    ? resolveTrackUris(client, source.trackUris)
    : readTracklistTracks(client);
}

/** The track source of a playlists_create or playlists_add_tracks call, if any. */
function trackSourceOf(input: {
  trackUris?: readonly string[] | undefined;
  fromTracklist?: boolean | undefined;
}): { trackUris: readonly string[] } | { fromTracklist: true } | undefined {
  if (input.trackUris !== undefined) return { trackUris: input.trackUris };
  return input.fromTracklist === true ? { fromTracklist: true } : undefined;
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

/** The playlists_list result (add-mopidy-events design.md D2). */
export const playlistsPageOutput = z.object({
  items: z
    .array(playlistRefOutput)
    .describe("Stored playlists on this page, in Mopidy's order."),
  ...pageOutput,
  uriSchemes: z
    .array(z.string())
    .describe(
      "URI schemes of the backends that store playlists, for playlists_create's uriScheme.",
    ),
});

/** One page of stored playlists with the playlist URI schemes, in one bounded call. */
export async function readPlaylistsPage(
  client: MopidyClient,
  page: { limit: number; offset: number },
): Promise<z.input<typeof playlistsPageOutput>> {
  const [refs, uriSchemes] = await client.call((mopidy) => {
    const playlists = playlistsApi(mopidy);
    return Promise.all([playlists.asList(), playlists.getUriSchemes()]);
  });
  return { ...paginate(refs.map(formatRef), page), uriSchemes };
}

const list = defineTool({
  name: "playlists_list",
  toolset: "playlists",
  title: "List stored playlists",
  description:
    "List the stored playlists of every backend that stores them, with uri and name, paginated. uriSchemes lists the URI schemes of those backends; pass one as uriScheme to playlists_create. Use playlists_get for a playlist's tracks. Playlists of backends that do not store playlists (for example YouTube playlists found by library_search) are not listed; use library_lookup for those.",
  inputSchema: z.object({ ...pageInput(PLAYLISTS_PAGE) }),
  outputSchema: playlistsPageOutput,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
  },
  handler: (page, { client }) => readPlaylistsPage(client, page),
});

const get = defineTool({
  name: "playlists_get",
  toolset: "playlists",
  title: "Get a stored playlist",
  description:
    "Get a stored playlist's name and tracks, paginated, each with its 0-based position in the playlist. Positions are what playlists_add_tracks and playlists_remove_tracks take. Many backends store only a URI and name per track, so durations and artists may be missing; use library_lookup on a track URI for details.",
  inputSchema: z.object({
    uri: playlistUriInput(),
    ...pageInput(PLAYLISTS_PAGE),
  }),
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
    "Add tracks to a stored playlist without touching its existing tracks, either from trackUris (up to 100 track, album or stored-playlist URIs, each expanded to its tracks) or from the current tracklist (fromTracklist: true), at most 500 tracks per call. Provide exactly one of the two. Appends by default; position inserts at that 0-based index. Nothing is saved if any URI resolves to nothing. Works only for playlists from playlists_list.",
  inputSchema: z
    .object({
      uri: playlistUriInput(),
      trackUris: urisField(
        "Up to 100 track, album, stored-playlist or other library URIs to add; each is expanded to its tracks, in order, at most 500 tracks in total. Duplicates are kept. Not together with fromTracklist.",
        100,
      ).optional(),
      fromTracklist: fromTracklistInput(
        "true to add the tracks of the current tracklist, in order (at most 500). Not together with trackUris. false is the same as omitting it.",
      ),
      position: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe(
          "0-based position to insert the tracks at (0 = start); the track there and later ones move down. Omit to append.",
        ),
    })
    .refine(
      (input) => trackSourceOf(input) !== undefined && !hasBothSources(input),
      "Provide either trackUris or fromTracklist: true.",
    ),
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
  handler: async ({ uri, position, ...input }, { client }) => {
    const source = trackSourceOf(input);
    // Refined input always has a source.
    if (source === undefined) throw new Error("No track source");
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
    "Create a stored playlist, optionally with initial tracks: from trackUris (up to 100 track, album or stored-playlist URIs, each expanded to its tracks) or from the current tracklist (fromTracklist: true), at most 500 tracks either way; not both. Nothing is created if any URI resolves to nothing. Fails if a playlist with the same name already exists, because some backends would empty it; add to the existing one with playlists_add_tracks instead. uriScheme picks the backend; see uriSchemes from playlists_list.",
  inputSchema: z
    .object({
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
        "Up to 100 track, album, stored-playlist or other library URIs whose tracks become the playlist's initial tracks, in order; at most 500 tracks in total. Duplicates are kept. Not together with fromTracklist.",
        100,
      ).optional(),
      fromTracklist: fromTracklistInput(
        "true to use the tracks of the current tracklist, in order, as the initial tracks (at most 500). Not together with trackUris. false is the same as omitting it.",
      ),
    })
    .refine(
      (input) => !hasBothSources(input),
      "Use either trackUris or fromTracklist, not both.",
    ),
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
  handler: async ({ name, uriScheme: scheme, ...input }, { client }) => {
    const source = trackSourceOf(input);
    // Resolve first, outside the queue, so a bad URI creates nothing (D7).
    const tracks =
      source === undefined
        ? undefined
        : await resolveTrackSource(client, source);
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
      const key = nameKey(name);
      const duplicate = existing.find(
        (ref) =>
          (scheme === undefined || uriScheme(ref.uri) === scheme) &&
          ref.name !== null &&
          nameKey(ref.name) === key,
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
        const saved = await client
          .call((mopidy) => playlistsApi(mopidy).save({ ...created, tracks }))
          .catch((error: unknown) => {
            if (error instanceof MopidyError)
              throw new CreatedPlaylistSaveError(created.uri, error);
            throw error;
          });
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

const removeTracks = defineTool({
  name: "playlists_remove_tracks",
  toolset: "playlists",
  title: "Remove tracks from a stored playlist",
  description:
    "Remove tracks from a stored playlist by their 0-based positions from playlists_get. Each entry also names the track URI expected at that position; if any does not match (the playlist changed), nothing is removed. Other tracks keep their order.",
  inputSchema: z.object({
    uri: playlistUriInput(),
    tracks: z
      .array(
        z.object({
          position: z
            .number()
            .int()
            .min(0)
            .describe("0-based position of the track in the playlist."),
          uri: uriField("URI of the track expected at that position."),
        }),
      )
      .min(1)
      .max(200)
      .refine(
        (tracks) =>
          new Set(tracks.map((track) => track.position)).size === tracks.length,
        "Each position may appear only once.",
      )
      .describe(
        "Tracks to remove, each as its 0-based position and the track URI at that position, both from playlists_get. Each position may appear only once.",
      ),
  }),
  outputSchema: z.object({
    uri: z.string().describe("Playlist URI."),
    name: playlistNameOutput,
    removed: z.number().int().min(0).describe("Number of tracks removed."),
    trackCount: z
      .number()
      .int()
      .min(0)
      .describe("Number of tracks in the playlist after the change."),
  }),
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
  },
  handler: ({ uri, tracks }, { client }) =>
    exclusive(client, async () => {
      const playlist = await lookupPlaylist(client, uri);
      const count = playlist.tracks.length;
      for (const { position, uri: expected } of tracks) {
        const actual = playlist.tracks[position]?.uri;
        const reason =
          actual === undefined
            ? `position ${String(position)} is past the end; the playlist has ${String(count)} tracks`
            : actual === expected
              ? undefined
              : `position ${String(position)} holds ${JSON.stringify(actual)}, not ${JSON.stringify(expected)}; the playlist may have changed since it was read`;
        if (reason !== undefined)
          throw new MopidyPreconditionError(
            `remove tracks from ${JSON.stringify(uri)}`,
            reason,
            "Call playlists_get again and retry with the current positions.",
          );
      }
      const removed = new Set(tracks.map((track) => track.position));
      const saved = await savePlaylist(client, {
        ...playlist,
        tracks: playlist.tracks.filter((_, index) => !removed.has(index)),
      });
      return {
        uri: saved.uri,
        ...nameOf(saved),
        removed: removed.size,
        trackCount: saved.tracks.length,
      };
    }),
});

const remove = defineTool({
  name: "playlists_delete",
  toolset: "playlists",
  title: "Delete a stored playlist",
  description:
    "Delete a stored playlist permanently. Returns the deleted playlist's uri, name and track count. Its tracks stay in the library; only the playlist is removed.",
  inputSchema: z.object({ uri: playlistUriInput() }),
  outputSchema: z.object({
    uri: z.string().describe("URI of the deleted playlist."),
    name: playlistNameOutput,
    trackCount: z
      .number()
      .int()
      .min(0)
      .describe("Number of tracks the deleted playlist held."),
  }),
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
  },
  handler: ({ uri }, { client }) =>
    exclusive(client, async () => {
      // Mopidy's delete answers false both when not found and when refused,
      // so look the playlist up first (D12).
      const playlist = await lookupPlaylist(client, uri);
      const deleted = await client.call((mopidy) =>
        playlistsApi(mopidy).delete(uri),
      );
      if (!deleted)
        throw new MopidyUnsupportedError(
          `delete playlist ${JSON.stringify(uri)}`,
          "the backend did not delete it; it may be read-only, or it failed (see the Mopidy log)",
          "Check playlists_list to see whether it still exists.",
        );
      return {
        uri: playlist.uri,
        ...nameOf(playlist),
        trackCount: playlist.tracks.length,
      };
    }),
});

export const playlistsTools: readonly Tool[] = [
  list,
  get,
  create,
  addTracks,
  removeTracks,
  remove,
];
