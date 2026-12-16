// Mopidy URI inputs, the scheme check on empty results (design.md D6, S5) and
// the stored-playlist expansion shared by the tracklist and playlists tools.
import { z } from "zod";
import type { MopidyClient } from "../mopidy/client.js";
import { MopidyUnknownUriError } from "../mopidy/errors.js";
import type { PlaylistModel } from "../mopidy/models.js";
import { playlistsApi } from "../mopidy/playlists.js";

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

/**
 * Replaces each URI that Mopidy knows as a stored playlist by its track URIs,
 * in playlist order, at its place. Mopidy's tracklist.add resolves URIs through
 * the library, which does not resolve m3u playlist URIs, so they would add
 * nothing. Only URIs whose scheme stores playlists are looked up, each distinct
 * one once; a URI lookup returns null for is kept as is (a backend may use the
 * scheme for tracks too). `emptyPlaylists` lists the distinct input playlists
 * without tracks, in input order. Request errors propagate.
 */
export async function expandPlaylistUris(
  client: MopidyClient,
  uris: readonly string[],
): Promise<{ uris: string[]; emptyPlaylists: string[] }> {
  const schemes = new Set(
    await client.call((mopidy) => playlistsApi(mopidy).getUriSchemes()),
  );
  const candidates = [
    ...new Set(uris.filter((uri) => schemes.has(uriScheme(uri)))),
  ];
  if (candidates.length === 0) return { uris: [...uris], emptyPlaylists: [] };
  const found = await client.call((mopidy) =>
    Promise.all(candidates.map((uri) => playlistsApi(mopidy).lookup(uri))),
  );
  const playlists = new Map<string, PlaylistModel>();
  candidates.forEach((uri, i) => {
    const playlist = found[i];
    if (playlist !== null && playlist !== undefined)
      playlists.set(uri, playlist);
  });
  return {
    uris: uris.flatMap(
      (uri) => playlists.get(uri)?.tracks.map((track) => track.uri) ?? [uri],
    ),
    emptyPlaylists: candidates.filter(
      (uri) => playlists.get(uri)?.tracks.length === 0,
    ),
  };
}
