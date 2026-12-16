// The `mixer` toolset: read and change Mopidy's volume and mute state
// (add-mixer-and-playlist-tools design.md D2, D3).
import { z } from "zod";
import type { MopidyClient } from "../mopidy/client.js";
import { MopidyUnsupportedError } from "../mopidy/errors.js";
import { mixerApi } from "../mopidy/mixer.js";
import { defineTool, type Tool } from "./registry.js";

export const mixerStateOutput = z.object({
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
export function readMixerState(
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
  outputSchema: mixerStateOutput,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
  },
  handler: (_input, { client }) => readMixerState(client),
});

const NO_MIXER_NEXT_STEP =
  "Check the mixer setting in the [audio] section of Mopidy's config (for example mixer = software); mixer_get_state returns null values while no mixer works.";

/** A volume or mute change Mopidy reported as not applied (D3). */
function noMixerError(operation: string): MopidyUnsupportedError {
  return new MopidyUnsupportedError(
    operation,
    "Mopidy has no working mixer (it reported the change as failed)",
    NO_MIXER_NEXT_STEP,
  );
}

const setState = defineTool({
  name: "mixer_set_state",
  toolset: "mixer",
  title: "Set volume and mute",
  description:
    "Change Mopidy's volume and/or mute state. Give volume for an absolute level (0-100), or volumeChange for a relative step (for example -10), clamped to 0-100; not both. mute true/false mutes or unmutes independently of the volume. Provide at least one of volume, volumeChange or mute. When both a volume and mute are given, muting happens before the volume change and unmuting after it, so nothing plays at the wrong level. Returns the volume and mute state read back from Mopidy.",
  inputSchema: z
    .object({
      volume: z
        .number()
        .int()
        .min(0)
        .max(100)
        .optional()
        .describe("Absolute volume to set, 0-100 (linear)."),
      volumeChange: z
        .number()
        .int()
        .min(-100)
        .max(100)
        .optional()
        .describe(
          "Relative volume change, for example 10 for louder or -10 for quieter. The result is clamped to 0-100.",
        ),
      mute: z
        .boolean()
        .optional()
        .describe(
          "true to mute, false to unmute. Mute is independent of the volume.",
        ),
    })
    .superRefine((input, ctx) => {
      if (
        input.volume === undefined &&
        input.volumeChange === undefined &&
        input.mute === undefined
      )
        ctx.addIssue({
          code: "custom",
          message: "Provide volume, volumeChange or mute.",
        });
      if (input.volume !== undefined && input.volumeChange !== undefined)
        ctx.addIssue({
          code: "custom",
          message: "Use either volume or volumeChange, not both.",
        });
    }),
  outputSchema: mixerStateOutput,
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
  },
  handler: async ({ volume, volumeChange, mute }, { client }) => {
    let target = volume;
    if (volumeChange !== undefined) {
      const current = await client.call((mopidy) =>
        mixerApi(mopidy).getVolume(),
      );
      if (current === null)
        throw new MopidyUnsupportedError(
          "change the volume",
          "Mopidy reports the current volume as unknown, so it has no working mixer",
          NO_MIXER_NEXT_STEP,
        );
      target = Math.min(100, Math.max(0, current + volumeChange));
    }
    const setVolume = async (): Promise<void> => {
      if (target === undefined) return;
      const level = target;
      const applied = await client.call((mopidy) =>
        mixerApi(mopidy).setVolume(level),
      );
      if (!applied)
        throw noMixerError(
          volumeChange === undefined ? "set the volume" : "change the volume",
        );
    };
    const setMute = async (value: boolean): Promise<void> => {
      const applied = await client.call((mopidy) =>
        mixerApi(mopidy).setMute(value),
      );
      if (!applied) throw noMixerError(value ? "mute" : "unmute");
    };
    // Mute before a volume change, unmute after it (D3).
    if (mute === true) await setMute(true);
    await setVolume();
    if (mute === false) await setMute(false);
    return readMixerState(client);
  },
});

export const mixerTools: readonly Tool[] = [getState, setState];
