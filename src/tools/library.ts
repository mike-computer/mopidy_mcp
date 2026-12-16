// The `library` toolset: browse, search, look up and get images from the
// Mopidy library, across whatever backends are enabled (design.md D1-D6).
import { z } from "zod";
import { libraryApi } from "../mopidy/library.js";
import { formatRef, refOutput } from "./format.js";
import { pageInput, pageOutput, paginate } from "./pagination.js";
import { defineTool, type Tool } from "./registry.js";
import { assertSchemesEnabled, uriField } from "./uri.js";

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

export const libraryTools: readonly Tool[] = [browse];
