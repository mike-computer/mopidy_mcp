// The state resources (add-mopidy-events design.md D1): each one is the result
// of an existing read tool, produced by the same reader (D2).
import { mixerStateOutput, readMixerState } from "../tools/mixer.js";
import { playbackStatusOutput, readPlaybackStatus } from "../tools/playback.js";
import {
  PLAYLISTS_PAGE,
  playlistsPageOutput,
  readPlaylistsPage,
} from "../tools/playlists.js";
import {
  readTracklistPage,
  TRACKLIST_PAGE,
  tracklistPageOutput,
} from "../tools/tracklist.js";
import { defineResource, type StateResource } from "./registry.js";

const playback = defineResource({
  name: "playback",
  uri: "mopidy://playback",
  toolset: "playback",
  title: "Playback status",
  description:
    "Mopidy's playback status: state (playing, paused or stopped), the current track with its tlid, the position and any stream title, the same object playback_get_status returns. positionMs is the position when the resource was read; it keeps advancing during playback without an update notification, so call playback_get_status for the live position.",
  outputSchema: playbackStatusOutput,
  // tracklist_changed too: removing the current entry changes `track` (D1).
  updatedBy: [
    "playback_state_changed",
    "track_playback_started",
    "track_playback_paused",
    "track_playback_resumed",
    "track_playback_ended",
    "seeked",
    "stream_title_changed",
    "tracklist_changed",
  ],
  read: ({ client }) => readPlaybackStatus(client),
});

const tracklist = defineResource({
  name: "tracklist",
  uri: "mopidy://tracklist",
  toolset: "tracklist",
  title: "Tracklist (first page)",
  description:
    "The first 50 entries of the Mopidy tracklist (the play queue) with their positions and tlids, the total, the current entry, nextTlid, the playback options and the tracklist version: the same object tracklist_list returns without input. For later entries call tracklist_list with offset 50 (nextOffset).",
  outputSchema: tracklistPageOutput,
  // The current entry and nextTlid change with the playing track (D1).
  updatedBy: [
    "tracklist_changed",
    "options_changed",
    "track_playback_started",
    "track_playback_ended",
  ],
  read: ({ client }) =>
    readTracklistPage(client, {
      limit: TRACKLIST_PAGE.defaultLimit,
      offset: 0,
    }),
});

const mixer = defineResource({
  name: "mixer",
  uri: "mopidy://mixer",
  toolset: "mixer",
  title: "Volume and mute",
  description:
    "Mopidy's current volume (0-100, linear) and mute state, the same object mixer_get_state returns. A value is null when Mopidy cannot report it. Change it with mixer_set_state.",
  outputSchema: mixerStateOutput,
  updatedBy: ["volume_changed", "mute_changed"],
  read: ({ client }) => readMixerState(client),
});

const playlists = defineResource({
  name: "playlists",
  uri: "mopidy://playlists",
  toolset: "playlists",
  title: "Stored playlists (first page)",
  description:
    "The first 50 stored playlists of every backend that stores them, with uri and name, the total and the playlist URI schemes: the same object playlists_list returns without input. For more call playlists_list with offset 50 (nextOffset); for a playlist's tracks call playlists_get.",
  outputSchema: playlistsPageOutput,
  updatedBy: ["playlist_changed", "playlist_deleted", "playlists_loaded"],
  read: ({ client }) =>
    readPlaylistsPage(client, {
      limit: PLAYLISTS_PAGE.defaultLimit,
      offset: 0,
    }),
});

export const stateResources: readonly StateResource[] = [
  playback,
  tracklist,
  mixer,
  playlists,
];
