// The `playlists` toolset: list, view, create, edit and delete the stored
// playlists of whatever Mopidy backends store playlists
// (add-mixer-and-playlist-tools design.md D4-D16).
import { z } from "zod";
import { playlistsApi } from "../mopidy/playlists.js";
import { formatRef, refOutput } from "./format.js";
import { pageInput, pageOutput, paginate } from "./pagination.js";
import { defineTool, type Tool } from "./registry.js";

const PAGE = { defaultLimit: 50, maxLimit: 200 };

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

export const playlistsTools: readonly Tool[] = [list];
