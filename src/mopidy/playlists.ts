// Typed façade over the Mopidy 4 playlists controller (design.md D10, D-C).
// add-tracklist-tools needs only lookup and the playlist URI schemes;
// add-mixer-and-playlist-tools adds the rest of the controller here.
import { controller, type Mopidy } from "./lib.js";
import type { PlaylistModel } from "./models.js";

export interface PlaylistsApi {
  /** `core.playlists.lookup`; null when no playlist backend knows the URI. */
  lookup(uri: string): Promise<PlaylistModel | null>;
  /** `core.playlists.get_uri_schemes`: the schemes of backends that store playlists. */
  getUriSchemes(): Promise<string[]>;
}

export function playlistsApi(mopidy: Mopidy): PlaylistsApi {
  const playlists = (): Mopidy.core.PlaylistsController =>
    controller(mopidy, "playlists");
  return {
    lookup: async (uri) =>
      // mopidy.js types name and last_modified as non-null (Mopidy 3.0.2).
      (await playlists().lookup({ uri })) as unknown as PlaylistModel | null,
    getUriSchemes: () => playlists().getUriSchemes(),
  };
}
