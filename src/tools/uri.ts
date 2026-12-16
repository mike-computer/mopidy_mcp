// Mopidy URI inputs and the scheme check on empty results (design.md D6, S5).
import { z } from "zod";
import type { MopidyClient } from "../mopidy/client.js";
import { MopidyUnknownUriError } from "../mopidy/errors.js";

const uriString = () =>
  z
    .string()
    .trim()
    .min(1)
    .max(2048)
    .regex(
      /^[A-Za-z][A-Za-z0-9+.-]*:/,
      "Expected a Mopidy URI with a scheme, such as file:///music or youtube:video:<id>",
    );

/** A Mopidy URI input: a scheme followed by `:`, at most 2048 characters. */
export function uriField(description: string) {
  return uriString().describe(description);
}

/** 1 to `max` Mopidy URIs. */
export function urisField(description: string, max: number) {
  return z.array(uriString()).min(1).max(max).describe(description);
}

/** The lowercase scheme, as Python's urlparse (and so Mopidy) reads it. */
export function uriScheme(uri: string): string {
  return uri.slice(0, uri.indexOf(":")).toLowerCase();
}

/**
 * Asks Mopidy for its enabled URI schemes (one request) and returns the URIs
 * whose scheme no backend handles, in input order. Request errors propagate.
 */
export async function findUnhandledUris(
  client: MopidyClient,
  uris: readonly string[],
): Promise<{ unhandled: string[]; enabledSchemes: string[] }> {
  const enabledSchemes = await client.call((mopidy) => mopidy.getUriSchemes());
  const enabled = new Set(enabledSchemes);
  return {
    unhandled: uris.filter((uri) => !enabled.has(uriScheme(uri))),
    enabledSchemes,
  };
}

/**
 * Throws MopidyUnknownUriError, listing the enabled schemes, when any URI's
 * scheme has no enabled backend. Call it when Mopidy returned nothing for
 * URIs the caller gave, before reporting them as not found.
 */
export async function assertSchemesEnabled(
  client: MopidyClient,
  uris: readonly string[],
): Promise<void> {
  const { unhandled, enabledSchemes } = await findUnhandledUris(client, uris);
  if (unhandled.length > 0)
    throw new MopidyUnknownUriError(unhandled, enabledSchemes);
}
