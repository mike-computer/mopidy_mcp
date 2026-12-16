// Mopidy 4 wire models (design.md S1): the shapes Mopidy 4.0.5 actually sends,
// checked on the dev server. Unlike the mopidy.js type definitions (Mopidy
// 3.0.2), every field Mopidy may send as null is typed `T | null`.
// Later changes add their models here after checking them on the dev server.

export interface ArtistModel {
  __model__: "Artist";
  uri: string | null;
  name: string | null;
  sortname: string | null;
  musicbrainz_id: string | null;
}

export interface AlbumModel {
  __model__: "Album";
  uri: string | null;
  name: string | null;
  artists: ArtistModel[];
  num_tracks: number | null;
  num_discs: number | null;
  date: string | null;
  musicbrainz_id: string | null;
}

export interface TrackModel {
  __model__: "Track";
  uri: string;
  name: string | null;
  artists: ArtistModel[];
  album: AlbumModel | null;
  composers: ArtistModel[];
  performers: ArtistModel[];
  genre: string | null;
  track_no: number | null;
  disc_no: number | null;
  date: string | null;
  /** Milliseconds (Mopidy's DurationMs); 0 or null when unknown. */
  length: number | null;
  bitrate: number | null;
  comment: string | null;
  musicbrainz_id: string | null;
  last_modified: number | null;
}

export interface RefModel {
  __model__: "Ref";
  uri: string;
  name: string | null;
  /** `directory`, `track`, `album`, `artist` or `playlist`; kept open for new types. */
  type: string;
}

export interface ImageModel {
  __model__: "Image";
  uri: string;
  width: number | null;
  height: number | null;
}

export interface TlTrackModel {
  __model__: "TlTrack";
  tlid: number;
  track: TrackModel;
}

export interface SearchResultModel {
  __model__: "SearchResult";
  uri: string | null;
  tracks: TrackModel[];
  albums: AlbumModel[];
  artists: ArtistModel[];
}

/** A stored playlist; m3u keeps only each track's `uri` and `name` (`length` is null). */
export interface PlaylistModel {
  __model__: "Playlist";
  uri: string;
  name: string | null;
  tracks: TrackModel[];
  last_modified: number | null;
}

/** `core.playback.get_state`; Mopidy 4 validates against these three values. */
export type PlaybackStateModel = "playing" | "paused" | "stopped";

/**
 * One `core.history.get_history` entry, newest first: when the track started
 * playing (milliseconds since the Unix epoch) and a Ref of type `track`.
 */
export type HistoryEntryModel = readonly [timestampMs: number, ref: RefModel];
