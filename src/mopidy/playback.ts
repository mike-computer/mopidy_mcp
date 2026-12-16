// Typed façade over the Mopidy 4 playback controller (design.md D10, D-C).
// The mopidy.js types describe Mopidy 3.0.2 (`play` takes a `track`), so the
// Mopidy 4 shapes and casts live here.
import { controller, type Mopidy } from "./lib.js";
import type { PlaybackStateModel, TlTrackModel } from "./models.js";

export interface PlaybackApi {
  /** `core.playback.get_current_tl_track`; null when nothing is current. */
  getCurrentTlTrack(): Promise<TlTrackModel | null>;
  /** `core.playback.play`: `{ tlid }` with a tlid, `{}` (all defaults) without. */
  play(tlid?: number): Promise<void>;
  pause(): Promise<void>;
  stop(): Promise<void>;
  next(): Promise<void>;
  previous(): Promise<void>;
  /** `core.playback.seek` with `time_position`; false when Mopidy could not seek. */
  seek(positionMs: number): Promise<boolean>;
  getState(): Promise<PlaybackStateModel>;
  /** Milliseconds; 0 when nothing is current. */
  getTimePosition(): Promise<number | null>;
  /** The title the stream reports (internet radio); null for ordinary tracks. */
  getStreamTitle(): Promise<string | null>;
}

export function playbackApi(mopidy: Mopidy): PlaybackApi {
  const playback = (): Mopidy.core.PlaybackController =>
    controller(mopidy, "playback");
  return {
    getCurrentTlTrack: async () =>
      (await playback().getCurrentTlTrack()) as unknown as TlTrackModel | null,
    play: (tlid) => playback().play(tlid === undefined ? {} : { tlid }),
    pause: () => playback().pause(),
    stop: () => playback().stop(),
    next: () => playback().next(),
    previous: () => playback().previous(),
    seek: (positionMs) => playback().seek({ time_position: positionMs }),
    getState: () => playback().getState(),
    getTimePosition: () => playback().getTimePosition(),
    getStreamTitle: () => playback().getStreamTitle(),
  };
}
