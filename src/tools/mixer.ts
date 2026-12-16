// The `mixer` toolset: read and change Mopidy's volume and mute state
// (add-mixer-and-playlist-tools design.md D2, D3).
import { z } from "zod";
import type { MopidyClient } from "../mopidy/client.js";
import { mixerApi } from "../mopidy/mixer.js";
import { defineTool, type Tool } from "./registry.js";

const stateOutput = z.object({
  volume: z
    .number()
    .int()
    .min(0)
    .max(100)
    .nullable()
    .describe(
      "Volume from 0 to 100 (linear); null when Mopidy cannot report it.",
    ),
  mute: z
    .boolean()
    .nullable()
    .describe("true when muted; null when Mopidy cannot report it."),
});

/** Volume and mute, read concurrently. */
function readState(
  client: MopidyClient,
): Promise<{ volume: number | null; mute: boolean | null }> {
  return client.call(async (mopidy) => {
    const mixer = mixerApi(mopidy);
    const [volume, mute] = await Promise.all([
      mixer.getVolume(),
      mixer.getMute(),
    ]);
    return { volume, mute };
  });
}

const getState = defineTool({
  name: "mixer_get_state",
  toolset: "mixer",
  title: "Get volume and mute",
  description:
    "Get Mopidy's current volume (0-100, linear) and mute state. A value is null when Mopidy cannot report it, usually because no mixer is configured or audio has not started yet.",
  inputSchema: z.object({}),
  outputSchema: stateOutput,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
  },
  handler: (_input, { client }) => readState(client),
});

export const mixerTools: readonly Tool[] = [getState];
