// Builders for Mopidy 4 wire models (src/mopidy/models.ts) with every field
// present, as Mopidy 4 sends them, defaulting to null or empty.
import type {
  AlbumModel,
  ArtistModel,
  ImageModel,
  PlaylistModel,
  RefModel,
  SearchResultModel,
  TlTrackModel,
  TrackModel,
} from "../../src/mopidy/models.js";

export function artist(fields: Partial<ArtistModel> = {}): ArtistModel {
  return {
    __model__: "Artist",
    uri: null,
    name: null,
    sortname: null,
    musicbrainz_id: null,
    ...fields,
  };
}

export function album(fields: Partial<AlbumModel> = {}): AlbumModel {
  return {
    __model__: "Album",
    uri: null,
    name: null,
    artists: [],
    num_tracks: null,
    num_discs: null,
    date: null,
    musicbrainz_id: null,
    ...fields,
  };
}

export function track(
  fields: Partial<TrackModel> & { uri: string },
): TrackModel {
  return {
    __model__: "Track",
    name: null,
    artists: [],
    album: null,
    composers: [],
    performers: [],
    genre: null,
    track_no: null,
    disc_no: null,
    date: null,
    length: null,
    bitrate: null,
    comment: null,
    musicbrainz_id: null,
    last_modified: null,
    ...fields,
  };
}

export function ref(uri: string, name: string, type: string): RefModel {
  return { __model__: "Ref", uri, name, type };
}

export function searchResult(
  fields: Partial<SearchResultModel> = {},
): SearchResultModel {
  return {
    __model__: "SearchResult",
    uri: null,
    tracks: [],
    albums: [],
    artists: [],
    ...fields,
  };
}

export function image(
  uri: string,
  width: number | null = null,
  height: number | null = null,
): ImageModel {
  return { __model__: "Image", uri, width, height };
}

/** A stored playlist as m3u returns it: tracks with only `uri` and `name`. */
export function playlist(uri: string, trackUris: string[]): PlaylistModel {
  return {
    __model__: "Playlist",
    uri,
    name: uri,
    tracks: trackUris.map((trackUri) => track({ uri: trackUri })),
    last_modified: null,
  };
}

export function tlTrack(
  tlid: number,
  fields: Partial<TrackModel> & { uri: string },
): TlTrackModel {
  return { __model__: "TlTrack", tlid, track: track(fields) };
}

/**
 * A deep copy of `value` with every `__model__` key renamed to `model`, as
 * Mopidy puts models in event payloads (add-mcp-events design.md E5).
 */
export function eventPayload(value: object): Record<string, unknown> {
  return rename(value) as Record<string, unknown>;
}

function rename(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(rename);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [
      key === "__model__" ? "model" : key,
      rename(field),
    ]),
  );
}
