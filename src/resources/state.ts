// The state resources (add-mopidy-events design.md D1): each one is the result
// of an existing read tool, produced by the same reader (D2).
import { mixerStateOutput, readMixerState } from "../tools/mixer.js";
import { defineResource, type StateResource } from "./registry.js";

const mixer = defineResource({
  name: "mixer",
  uri: "mopidy://mixer",
  toolset: "mixer",
  title: "Volume and mute",
  description:
    "Mopidy's current volume (0-100, linear) and mute state, the same object mixer_get_state returns. A value is null when Mopidy cannot report it. Change it with mixer_set_state.",
  outputSchema: mixerStateOutput,
  updatedBy: [],
  read: ({ client }) => readMixerState(client),
});

export const stateResources: readonly StateResource[] = [mixer];
