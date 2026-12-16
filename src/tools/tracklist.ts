// The `tracklist` toolset: list, add, remove, clear, move and shuffle the
// Mopidy tracklist (the play queue, shared with every other Mopidy client) and
// set its playback options (design.md D1-D11).
import { z } from "zod";
import type { MopidyClient } from "../mopidy/client.js";
import {
  emptyPlaylistsError,
  emptyTracklistError,
  MopidyServerError,
  MopidyUnknownUriError,
  notInTracklistError,
  positionOutOfRangeError,
  tracklistChangedError,
  tracklistFullError,
} from "../mopidy/errors.js";
import { playbackApi } from "../mopidy/playback.js";
import {
  tracklistApi,
  type TracklistCriteria,
  type TracklistOptions,
} from "../mopidy/tracklist.js";
import { formatTlTrack, tlTrackOutput } from "./format.js";
import { pageInput, pageNextOffset, pageOutput } from "./pagination.js";
import { defineTool, type Tool } from "./registry.js";
import { assertSchemesEnabled, expandPlaylistUris, urisField } from "./uri.js";

/** Most entries a mutating tool echoes; counts cover the rest. */
const MAX_ECHOED = 50;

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

const warningOutput = z
  .string()
  .optional()
  .describe(
    "Present only when another client (or consume mode) also changed the tracklist during this call. Then call tracklist_list before you use positions or pass version as expectedVersion.",
  );

const expectedVersionInput = z
  .number()
  .int()
  .min(0)
  .optional()
  .describe(
    "Tracklist version from tracklist_list or from the previous tracklist result without a warning. If the tracklist has changed since, nothing is changed and the call fails, so you can list it again.",
  );

/**
 * The best-effort guard against stale positions (design.md D8): fails before
 * the change when the tracklist version is no longer the one the caller read.
 */
function checkExpectedVersion(
  operation: string,
  expected: number | undefined,
  actual: number,
): void {
  if (expected !== undefined && expected !== actual)
    throw tracklistChangedError(operation, expected, actual);
}

/**
 * Mopidy adds exactly 1 to the version per applied change (design.md R13), so
 * any other step means another change happened during this call (D11).
 */
function concurrentChangeWarning(
  before: number,
  after: number,
): { warning: string } | Record<string, never> {
  if (after === before + 1) return {};
  return {
    warning: `The tracklist version went from ${String(before)} to ${String(after)}, not ${String(before + 1)}: another client (or consume mode) also changed the tracklist during this call. Call tracklist_list before you use positions again.`,
  };
}

/** The pre-read of clear, move and shuffle: length and version in parallel (D11). */
function readLengthAndVersion(
  client: MopidyClient,
): Promise<[length: number, version: number]> {
  return client.call((mopidy) => {
    const tracklist = tracklistApi(mopidy);
    return Promise.all([tracklist.getLength(), tracklist.getVersion()]);
  });
}

/** The post-read of every mutation (D11). */
function readVersion(client: MopidyClient): Promise<number> {
  return client.call((mopidy) => tracklistApi(mopidy).getVersion());
}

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

/** Page sizes of tracklist_list; the tracklist resource reads the default page. */
export const TRACKLIST_PAGE = { defaultLimit: 50, maxLimit: 200 };

/** The tracklist_list result (add-mopidy-events design.md D2). */
export const tracklistPageOutput = z.object({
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
    .describe("The entry that is playing or paused; null when there is none."),
  nextTlid: z
    .number()
    .int()
    .nullable()
    .describe(
      "Tracklist ID of the entry that plays when the current track ends; null if playback will stop.",
    ),
  options: optionsOutput,
});

/** One tracklist page with the current entry, next tlid and options, in one bounded call. */
export async function readTracklistPage(
  client: MopidyClient,
  { limit, offset }: { limit: number; offset: number },
): Promise<z.input<typeof tracklistPageOutput>> {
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
}

const list = defineTool({
  name: "tracklist_list",
  toolset: "tracklist",
  title: "List the tracklist",
  description:
    "List the Mopidy tracklist (the play queue) one page at a time. Each entry has its position (0 = first) and tlid; use tlids with tracklist_remove and positions with tracklist_move and tracklist_shuffle. Also returns the current entry, nextTlid (the entry that plays when the current track ends; null if playback will stop), the random/repeat/single/consume options, and the tracklist version, which changes whenever any client edits the tracklist. Pass nextOffset as offset for the next page.",
  inputSchema: z.object({
    ...pageInput(TRACKLIST_PAGE),
  }),
  outputSchema: tracklistPageOutput,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
  },
  handler: (page, { client }) => readTracklistPage(client, page),
});

const add = defineTool({
  name: "tracklist_add",
  toolset: "tracklist",
  title: "Add to the tracklist",
  description:
    "Add tracks to the Mopidy tracklist (the play queue) by URI: at the end, or at position (0 = top). Album and playlist URIs, including stored playlists, add all their tracks in order; emptyPlaylists lists stored playlists that had no tracks. Returns the new entries (up to 50) with their tlids, how many were added, where the first one landed, and the new tracklist version. Adding does not start playback; use the playback tools for that. An added entry without a duration may not exist on the backend (or is a stream) and may fail to play. With position, pass expectedVersion from tracklist_list to fail instead of inserting at a stale position. A warning in the result means another client changed the tracklist at the same time.",
  inputSchema: z.object({
    uris: urisField(
      "Track, album or playlist URIs, for example from library_search or library_browse, or stored playlist URIs. An album or playlist URI adds all its tracks in order. A URI listed twice is added twice.",
      50,
    ),
    position: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        "Position to insert the first track at (0 = top of the tracklist). A position past the end appends. Omit to append.",
      ),
    expectedVersion: expectedVersionInput,
  }),
  outputSchema: z.object({
    added: z
      .array(tlTrackOutput)
      .describe(
        "The new entries, first 50 only; call tracklist_list for the rest.",
      ),
    addedCount: z
      .number()
      .int()
      .nonnegative()
      .describe(
        "Number of entries added; compare it with what you expected, since URIs that resolve to nothing are skipped.",
      ),
    position: z
      .number()
      .int()
      .nonnegative()
      .nullable()
      .describe(
        "Position of the first new entry; null if it was removed again before it could be read.",
      ),
    length: z
      .number()
      .int()
      .nonnegative()
      .describe("Number of entries in the tracklist after the add."),
    version: versionOutput,
    emptyPlaylists: z
      .array(z.string())
      .describe(
        "Given stored playlists that had no tracks, so added nothing. Usually empty.",
      ),
    warning: warningOutput,
  }),
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
  },
  handler: async ({ uris, position, expectedVersion }, { client }) => {
    const expanded = await expandPlaylistUris(client, uris);
    // Every input was an empty stored playlist: nothing to add (D4).
    if (expanded.uris.length === 0)
      throw emptyPlaylistsError(
        "add to the tracklist",
        expanded.emptyPlaylists,
      );
    const before = await readVersion(client);
    checkExpectedVersion("add to the tracklist", expectedVersion, before);
    const added = await client
      .call((mopidy) => tracklistApi(mopidy).add(expanded.uris, position))
      .catch((error: unknown) => {
        // Identified by Mopidy's exception class only, never its message (D-B).
        if (
          error instanceof MopidyServerError &&
          error.mopidyType === "TracklistFull"
        )
          throw tracklistFullError("add to the tracklist");
        throw error;
      });
    const first = added[0];
    if (first === undefined) {
      await assertSchemesEnabled(client, expanded.uris);
      const empty = new Set(expanded.emptyPlaylists);
      throw new MopidyUnknownUriError(uris.filter((uri) => !empty.has(uri)));
    }
    const [firstPosition, length, version] = await client.call((mopidy) => {
      const tracklist = tracklistApi(mopidy);
      return Promise.all([
        tracklist.index(first.tlid),
        tracklist.getLength(),
        tracklist.getVersion(),
      ]);
    });
    return {
      added: added.slice(0, MAX_ECHOED).map(formatTlTrack),
      addedCount: added.length,
      position: firstPosition,
      length,
      version,
      emptyPlaylists: expanded.emptyPlaylists,
      ...concurrentChangeWarning(before, version),
    };
  },
});

const remove = defineTool({
  name: "tracklist_remove",
  toolset: "tracklist",
  title: "Remove from the tracklist",
  description:
    "Remove entries from the Mopidy tracklist, either by tlid (from tracklist_list) or every entry with one of the given track URIs. Provide exactly one of tlids or uris. Returns the removed entries (up to 50), their count, the tlids or URIs that matched nothing, and the new version. Removing the entry that is playing leaves no current entry; use the playback tools to start another.",
  inputSchema: z
    .object({
      tlids: z
        .array(z.number().int().min(1))
        .min(1)
        .max(200)
        .optional()
        .describe(
          "Tracklist IDs (tlid) of the entries to remove, from tracklist_list.",
        ),
      uris: urisField(
        "Remove every entry with one of these track URIs.",
        50,
      ).optional(),
    })
    .describe("Provide exactly one of tlids or uris.")
    .refine(
      (input) => (input.tlids === undefined) !== (input.uris === undefined),
      "Provide exactly one of tlids or uris.",
    ),
  outputSchema: z.object({
    removed: z
      .array(tlTrackOutput)
      .describe("The removed entries, first 50 only."),
    removedCount: z
      .number()
      .int()
      .nonnegative()
      .describe("Number of entries removed."),
    notFound: z
      .array(z.union([z.number().int(), z.string()]))
      .describe(
        "Given tlids or URIs that matched no entry, in input order. Usually empty.",
      ),
    version: versionOutput,
    warning: warningOutput,
  }),
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
  },
  handler: async ({ tlids, uris }, { client }) => {
    const before = await readVersion(client);
    // The schema guarantees exactly one non-empty list; the façade refuses
    // empty criteria as a second line (design.md R6).
    const criteria: TracklistCriteria =
      tlids === undefined ? { uri: uris ?? [] } : { tlid: tlids };
    const removed = await client.call((mopidy) =>
      tracklistApi(mopidy).remove(criteria),
    );
    const given: (number | string)[] = [
      ...new Set<number | string>(tlids ?? uris ?? []),
    ];
    const matched = new Set<number | string>(
      tlids === undefined
        ? removed.map((entry) => entry.track.uri)
        : removed.map((entry) => entry.tlid),
    );
    if (removed.length === 0)
      throw notInTracklistError("remove from the tracklist", given);
    const after = await readVersion(client);
    return {
      removed: removed.slice(0, MAX_ECHOED).map(formatTlTrack),
      removedCount: removed.length,
      notFound: given.filter((item) => !matched.has(item)),
      version: after,
      ...concurrentChangeWarning(before, after),
    };
  },
});

const clear = defineTool({
  name: "tracklist_clear",
  toolset: "tracklist",
  title: "Clear the tracklist",
  description:
    "Remove every entry from the Mopidy tracklist. This also stops playback. Returns how many entries were removed and the new version. To remove only some entries, use tracklist_remove.",
  inputSchema: z.object({}),
  outputSchema: z.object({
    removedCount: z
      .number()
      .int()
      .nonnegative()
      .describe("Entries in the tracklist just before clearing."),
    version: versionOutput,
    warning: warningOutput,
  }),
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
  },
  handler: async (_input, { client }) => {
    const [length, before] = await readLengthAndVersion(client);
    await client.call((mopidy) => tracklistApi(mopidy).clear());
    const after = await readVersion(client);
    return {
      removedCount: length,
      version: after,
      ...concurrentChangeWarning(before, after),
    };
  },
});

const position = (description: string) =>
  z.number().int().min(0).describe(description);

const move = defineTool({
  name: "tracklist_move",
  toolset: "tracklist",
  title: "Move tracklist entries",
  description:
    "Move one entry, or count consecutive entries, of the Mopidy tracklist so that the first of them ends up at toPosition. Positions come from tracklist_list (0 = top); a toPosition past the end moves the entries to the end. For example, to play an entry next, move it to the current position + 1. Pass expectedVersion from tracklist_list to fail instead of moving the wrong entries if another client changed the tracklist.",
  inputSchema: z.object({
    fromPosition: position("Position of the first entry to move (0 = top)."),
    count: z
      .number()
      .int()
      .min(1)
      .default(1)
      .describe("Number of consecutive entries to move."),
    toPosition: position(
      "Position the first moved entry should end up at (0 = top). A value past the end moves the entries to the end.",
    ),
    expectedVersion: expectedVersionInput,
  }),
  outputSchema: z.object({
    position: z
      .number()
      .int()
      .nonnegative()
      .describe("Position the first moved entry ended up at."),
    count: z.number().int().positive().describe("Number of entries moved."),
    version: versionOutput,
    warning: warningOutput,
  }),
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
  },
  handler: async (
    { fromPosition, count, toPosition, expectedVersion },
    { client },
  ) => {
    const operation = "move tracklist entries";
    const [length, before] = await readLengthAndVersion(client);
    checkExpectedVersion(operation, expectedVersion, before);
    if (length === 0) throw emptyTracklistError(operation);
    if (fromPosition + count > length)
      throw positionOutOfRangeError(
        operation,
        `fromPosition ${String(fromPosition)} with count ${String(count)} reaches past the last entry`,
        length,
      );
    // Mopidy rejects to_position > length; inserting at length is the end (D7).
    const end = Math.min(toPosition, length);
    await client.call((mopidy) =>
      tracklistApi(mopidy).move(fromPosition, fromPosition + count, end),
    );
    const after = await readVersion(client);
    return {
      position: Math.min(toPosition, length - count),
      count,
      version: after,
      ...concurrentChangeWarning(before, after),
    };
  },
});

const shuffle = defineTool({
  name: "tracklist_shuffle",
  toolset: "tracklist",
  title: "Shuffle the tracklist",
  description:
    "Shuffle the Mopidy tracklist once: all entries, or count entries starting at fromPosition. The previous order is lost. To keep the playing track first, start at the current position + 1. To play in random order without reordering the tracklist, use tracklist_set_options with random instead.",
  inputSchema: z.object({
    fromPosition: position(
      "Position of the first entry to shuffle (0 = top); to keep the playing track and everything before it, use the current position + 1.",
    ).default(0),
    count: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe("Number of entries to shuffle; omit to shuffle to the end."),
    expectedVersion: expectedVersionInput,
  }),
  outputSchema: z.object({
    shuffledCount: z
      .number()
      .int()
      .nonnegative()
      .describe("Number of entries shuffled."),
    version: versionOutput,
    warning: warningOutput,
  }),
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
  },
  handler: async ({ fromPosition, count, expectedVersion }, { client }) => {
    const operation = "shuffle the tracklist";
    const [length, before] = await readLengthAndVersion(client);
    checkExpectedVersion(operation, expectedVersion, before);
    if (length === 0) throw emptyTracklistError(operation);
    if (fromPosition >= length)
      throw positionOutOfRangeError(
        operation,
        `fromPosition ${String(fromPosition)} is past the last entry`,
        length,
      );
    if (count !== undefined && fromPosition + count > length)
      throw positionOutOfRangeError(
        operation,
        `fromPosition ${String(fromPosition)} with count ${String(count)} reaches past the last entry`,
        length,
      );
    await client.call((mopidy) =>
      tracklistApi(mopidy).shuffle(
        fromPosition,
        count === undefined ? undefined : fromPosition + count,
      ),
    );
    const after = await readVersion(client);
    return {
      shuffledCount: count ?? length - fromPosition,
      version: after,
      ...concurrentChangeWarning(before, after),
    };
  },
});

const OPTION_NAMES = ["random", "repeat", "single", "consume"] as const;

const setOptions = defineTool({
  name: "tracklist_set_options",
  toolset: "tracklist",
  title: "Set tracklist options",
  description:
    "Set the Mopidy tracklist playback options. Give only the options to change: random (play in random order), repeat (start over at the end), single (stop after the current track; repeat + single repeats the current track), consume (remove each track from the tracklist once played). Returns all four options and which ones changed. tracklist_list shows the current options.",
  inputSchema: z
    .object({
      random: z
        .boolean()
        .optional()
        .describe(
          "Play the tracklist in random order (without reordering it).",
        ),
      repeat: z
        .boolean()
        .optional()
        .describe(
          "Start over after the last track; with single, repeat the current track.",
        ),
      single: z
        .boolean()
        .optional()
        .describe(
          "Stop after the current track; with repeat, repeat the current track.",
        ),
      consume: z
        .boolean()
        .optional()
        .describe("Remove each track from the tracklist once it has played."),
    })
    .describe("Provide at least one of random, repeat, single, consume.")
    .refine(
      (input) => OPTION_NAMES.some((name) => input[name] !== undefined),
      "Provide at least one of random, repeat, single, consume.",
    ),
  outputSchema: optionsOutput.extend({
    changed: z
      .array(z.enum(OPTION_NAMES))
      .describe(
        "Options this call changed; options that already had the requested value are not sent to Mopidy.",
      ),
  }),
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
  },
  handler: async (input, { client }) => {
    const current = await client.call((mopidy) =>
      tracklistApi(mopidy).getOptions(),
    );
    // Only differing options are sent: set_random(true) re-shuffles Mopidy's
    // random order even when random is already on (design.md R12, D9).
    const changed = OPTION_NAMES.filter(
      (name) => input[name] !== undefined && input[name] !== current[name],
    );
    const next: TracklistOptions = { ...current };
    for (const name of changed) next[name] = !current[name];
    if (changed.length > 0)
      await client.call((mopidy) =>
        Promise.all(
          changed.map((name) =>
            tracklistApi(mopidy).setOption(name, next[name]),
          ),
        ),
      );
    return { ...next, changed };
  },
});

export const tracklistTools: readonly Tool[] = [
  list,
  add,
  remove,
  clear,
  move,
  shuffle,
  setOptions,
];
