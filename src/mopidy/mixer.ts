// Typed façade over the Mopidy 4 mixer controller (design.md D14, library S2).
// Mopidy reports an unknown volume or mute as null, and a change the mixer did
// not apply as false (no mixer configured, or audio not started yet).
import { controller, type Mopidy } from "./lib.js";

export interface MixerApi {
  /** `core.mixer.get_volume`: 0-100, or null when unknown. */
  getVolume(): Promise<number | null>;
  /** `core.mixer.set_volume`; false when the mixer did not apply it. */
  setVolume(volume: number): Promise<boolean>;
  /** `core.mixer.get_mute`: null when unknown. */
  getMute(): Promise<boolean | null>;
  /** `core.mixer.set_mute`; false when the mixer did not apply it. */
  setMute(mute: boolean): Promise<boolean>;
}

export function mixerApi(mopidy: Mopidy): MixerApi {
  const mixer = (): Mopidy.core.MixerController => controller(mopidy, "mixer");
  return {
    getVolume: () => mixer().getVolume(),
    setVolume: (volume) => mixer().setVolume({ volume }),
    getMute: () => mixer().getMute(),
    setMute: (mute) => mixer().setMute({ mute }),
  };
}
