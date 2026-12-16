// The `library` toolset: browse, search, look up and get images from the
// Mopidy library, across whatever backends are enabled (design.md D1-D6).
import { z } from "zod";
import { MopidyUnsupportedError } from "../mopidy/errors.js";
import { libraryApi } from "../mopidy/library.js";
import {
  albumOutput,
  artistOutput,
  formatAlbum,
  formatArtist,
  formatRef,
  formatTrack,
  refOutput,
  trackOutput,
} from "./format.js";
import { pageInput, pageOutput, paginate } from "./pagination.js";
import { defineTool, type Tool } from "./registry.js";
import { assertSchemesEnabled, uriField, urisField } from "./uri.js";

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
} as const;

const browse = defineTool({
  name: "library_browse",
  toolset: "library",
  title: "Browse the library",
  description:
    "Browse the Mopidy library like a file tree. Without uri, lists one root directory per backend (for example local files or YouTube). With a directory uri from a previous result, lists its entries. Each entry has a type: browse a directory further; pass a track, album, artist or playlist uri to library_lookup. Paginated: pass nextOffset as offset to get the next page.",
  inputSchema: z.object({
    uri: uriField(
      "Directory URI from a previous library_browse result. Omit to list the root directory of each backend.",
    ).optional(),
    ...pageInput({ defaultLimit: 50, maxLimit: 200 }),
  }),
  outputSchema: z.object({
    items: z
      .array(refOutput)
      .describe("Entries of the directory, in Mopidy's order."),
    ...pageOutput,
  }),
  annotations: READ_ONLY,
  handler: async ({ uri, limit, offset }, { client }) => {
    const refs = await client.call((mopidy) =>
      libraryApi(mopidy).browse(uri ?? null),
    );
    // Mopidy answers [] for an unknown scheme too; only then is a hint needed.
    if (refs.length === 0 && uri !== undefined)
      await assertSchemesEnabled(client, [uri]);
    const page = paginate(refs, { limit, offset });
    return { ...page, items: page.items.map(formatRef) };
  },
});

const searchText = (description: string) =>
  z.string().trim().min(1).max(500).optional().describe(description);

/** Search inputs and the Mopidy query field each one is sent as. */
const SEARCH_FIELDS = {
  query: "any",
  artist: "artist",
  album: "album",
  trackName: "track_name",
  genre: "genre",
  date: "date",
} as const;

const search = defineTool({
  name: "library_search",
  toolset: "library",
  title: "Search the library",
  description:
    'Search the music library of every enabled backend, or only the URI roots in uris (for example ["youtube:"]). Use query for free text; artist, album, trackName, genre and date narrow the search on backends that support field search (some, such as YouTube, support only query). When combined with query, backends without field search may ignore the filters; check the results. Returns compact tracks, albums and artists; limit and offset apply to each list. Pass a track or album uri to library_lookup for its tracks.',
  inputSchema: z
    .object({
      query: searchText(
        "Free text to search for in any field. Provide query or at least one of artist, album, trackName, genre, date.",
      ),
      artist: searchText("Artist name to match."),
      album: searchText("Album name to match."),
      trackName: searchText("Track title to match."),
      genre: searchText("Genre to match."),
      date: searchText("Release date or year to match, for example 1997."),
      uris: urisField(
        'URI roots to limit the search to, for example ["file:"] or ["youtube:"]. Omit to search every backend.',
        20,
      ).optional(),
      exact: z
        .boolean()
        .default(false)
        .describe(
          "Match whole field values instead of substrings. Some backends ignore it.",
        ),
      ...pageInput({ defaultLimit: 10, maxLimit: 50 }),
    })
    .describe(
      "Provide query or at least one of artist, album, trackName, genre, date.",
    )
    .refine(
      (input) =>
        Object.keys(SEARCH_FIELDS).some(
          (key) => input[key as keyof typeof SEARCH_FIELDS] !== undefined,
        ),
      "Provide query or at least one of artist, album, trackName, genre, date.",
    ),
  outputSchema: z.object({
    tracks: z.array(trackOutput).describe("Matching tracks, this page."),
    albums: z.array(albumOutput).describe("Matching albums, this page."),
    artists: z.array(artistOutput).describe("Matching artists, this page."),
    totals: z
      .object({
        tracks: z.number().int().nonnegative(),
        albums: z.number().int().nonnegative(),
        artists: z.number().int().nonnegative(),
      })
      .describe("Number of matches of each type over all pages."),
    nextOffset: pageOutput.nextOffset,
  }),
  annotations: READ_ONLY,
  handler: async (input, { client }) => {
    const { uris, exact, limit, offset } = input;
    const query: Partial<
      Record<(typeof SEARCH_FIELDS)[keyof typeof SEARCH_FIELDS], string[]>
    > = {};
    for (const [key, field] of Object.entries(SEARCH_FIELDS)) {
      const value = input[key as keyof typeof SEARCH_FIELDS];
      if (value !== undefined) query[field] = [value];
    }
    const results = await client.call((mopidy) =>
      libraryApi(mopidy).search({
        query,
        ...(uris !== undefined && { uris }),
        exact,
      }),
    );
    if (results.length === 0) {
      if (uris !== undefined) await assertSchemesEnabled(client, uris);
      throw new MopidyUnsupportedError(
        uris === undefined
          ? "search in any enabled backend"
          : `search within ${uris.map((uri) => JSON.stringify(uri)).join(", ")}`,
        "no backend in scope returned a search result; the backends may not support search or these field filters, or they failed (see the Mopidy log)",
        "Retry with only query (free text), or use library_browse to navigate the library.",
      );
    }
    const window = { limit, offset };
    const tracks = paginate(
      results.flatMap((result) => result.tracks),
      window,
    );
    const albums = paginate(
      results.flatMap((result) => result.albums),
      window,
    );
    const artists = paginate(
      results.flatMap((result) => result.artists),
      window,
    );
    const hasMore = [tracks, albums, artists].some(
      (page) => page.nextOffset !== null,
    );
    return {
      tracks: tracks.items.map(formatTrack),
      albums: albums.items.map(formatAlbum),
      artists: artists.items.map(formatArtist),
      totals: {
        tracks: tracks.total,
        albums: albums.total,
        artists: artists.total,
      },
      nextOffset: hasMore ? offset + limit : null,
    };
  },
});

export const libraryTools: readonly Tool[] = [browse, search];
