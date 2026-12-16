// Typed façade over the Mopidy 4 playlists controller (design.md D10, D-C;
// add-mixer-and-playlist-tools D14). The mopidy.js types describe Mopidy 3.0.2
// (non-null names), so the casts to the wire models live here.
import { controller, type Mopidy } from "./lib.js";
import type { PlaylistModel, RefModel } from "./models.js";

export interface PlaylistsApi {
  /** `core.playlists.lookup`; null when no playlist backend knows the URI. */
  lookup(uri: string): Promise<PlaylistModel | null>;
  /** `core.playlists.get_uri_schemes`: the schemes of backends that store playlists. */
  getUriSchemes(): Promise<string[]>;
  /** `core.playlists.as_list`: every stored playlist as a Ref of type `playlist`. */
  asList(): Promise<RefModel[]>;
  /**
   * `core.playlists.create`; `uri_scheme` is sent only when given. Null when
   * the backend did not create it. Mopidy falls back to the first playlist
   * backend for an unknown scheme, and m3u empties a playlist of the same name.
   */
  create(name: string, uriScheme?: string): Promise<PlaylistModel | null>;
  /** `core.playlists.save`: replaces the whole playlist; null when not saved. */
  save(playlist: PlaylistModel): Promise<PlaylistModel | null>;
  /** `core.playlists.delete`; false when nothing was deleted. */
  delete(uri: string): Promise<boolean>;
}

export function playlistsApi(mopidy: Mopidy): PlaylistsApi {
  const playlists = (): Mopidy.core.PlaylistsController =>
    controller(mopidy, "playlists");
  return {
    lookup: async (uri) =>
      // mopidy.js types name and last_modified as non-null (Mopidy 3.0.2).
      (await playlists().lookup({ uri })) as unknown as PlaylistModel | null,
    getUriSchemes: () => playlists().getUriSchemes(),
    asList: async () => (await playlists().asList()) as unknown as RefModel[],
    create: async (name, uriScheme) =>
      (await playlists().create({
        name,
        ...(uriScheme === undefined ? {} : { uri_scheme: uriScheme }),
      })) as unknown as PlaylistModel | null,
    save: async (playlist) =>
      (await playlists().save({
        playlist: playlist as unknown as Mopidy.models.Playlist,
      })) as unknown as PlaylistModel | null,
    delete: (uri) => playlists().delete({ uri }),
  };
}
