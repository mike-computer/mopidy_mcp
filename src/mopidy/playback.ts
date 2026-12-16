// Typed façade over the Mopidy 4 playback controller (design.md D10, D-C).
// add-tracklist-tools needs only the current entry; add-playback-tools adds
// the rest of the controller here.
import { controller, type Mopidy } from "./lib.js";
import type { TlTrackModel } from "./models.js";

export interface PlaybackApi {
  /** `core.playback.get_current_tl_track`; null when nothing is current. */
  getCurrentTlTrack(): Promise<TlTrackModel | null>;
}

export function playbackApi(mopidy: Mopidy): PlaybackApi {
  const playback = (): Mopidy.core.PlaybackController =>
    controller(mopidy, "playback");
  return {
    getCurrentTlTrack: async () =>
      (await playback().getCurrentTlTrack()) as unknown as TlTrackModel | null,
  };
}
