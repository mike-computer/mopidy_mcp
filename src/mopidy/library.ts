// Typed façade over the Mopidy 4 library controller (design.md D9, S2). The
// mopidy.js types describe Mopidy 3.0.2 (non-null fields, no null browse URI,
// optional controller), so the casts to the wire models live here, once.
import { controller, type Mopidy } from "./lib.js";
import type {
  ImageModel,
  RefModel,
  SearchResultModel,
  TrackModel,
} from "./models.js";

/** Mopidy search query: field name (`any`, `artist`, `track_name`, ...) to values. */
type SearchQuery = Mopidy.core.Query;

export interface LibraryApi {
  /** `core.library.browse`; `null` lists the backends' root directories. */
  browse(uri: string | null): Promise<RefModel[]>;
  /** `core.library.search`; one result per backend that answered. `uris` is sent only when given. */
  search(request: {
    query: SearchQuery;
    uris?: readonly string[];
    exact: boolean;
  }): Promise<SearchResultModel[]>;
  /** `core.library.lookup`; maps every requested URI to its tracks (possibly none). */
  lookup(uris: readonly string[]): Promise<Record<string, TrackModel[]>>;
  /** `core.library.get_images`; maps every requested URI to its images (possibly none). */
  getImages(uris: readonly string[]): Promise<Record<string, ImageModel[]>>;
}

export function libraryApi(mopidy: Mopidy): LibraryApi {
  const library = (): Mopidy.core.LibraryController =>
    controller(mopidy, "library");
  return {
    browse: async (uri) =>
      // Mopidy 4 needs `uri: null` for the roots; mopidy.js types it as string.
      (await library().browse({ uri: uri as string })) as unknown as RefModel[],
    search: async ({ query, uris, exact }) =>
      (await library().search({
        query,
        ...(uris === undefined ? {} : { uris: [...uris] }),
        exact,
      })) as unknown as SearchResultModel[],
    lookup: async (uris) =>
      (await library().lookup({ uris: [...uris] })) as unknown as Record<
        string,
        TrackModel[]
      >,
    getImages: async (uris) =>
      (await library().getImages({ uris: [...uris] })) as unknown as Record<
        string,
        ImageModel[]
      >,
  };
}
