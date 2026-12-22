import { describe, expect, it } from "vitest";
import { album, artist, track } from "../../test/helpers/models.js";
import {
  albumOutput,
  artistOutput,
  formatAlbum,
  formatArtist,
  formatImage,
  formatRef,
  formatTlTrack,
  formatTrack,
  imageOutput,
  refOutput,
  tlTrackOutput,
  trackOutput,
} from "./format.js";

const tone = track({
  uri: "file:///music/tone-440.wav",
  name: "tone-440.wav",
  length: 30185,
  bitrate: 2822400,
});

describe("compact model rendering", () => {
  it("Track rendered compactly", () => {
    const rendered = formatTrack(
      track({
        uri: "youtube:video:gAjR4_CbPpQ",
        name: "Daft Punk - Harder, Better, Faster, Stronger (Official Video)",
        artists: [
          artist({
            uri: "yt:channel:UC_kRDKYrUlrbtrSiyu5Tflg",
            name: "Daft Punk (Channel)",
          }),
        ],
        album: album({ name: "YouTube Playlist" }),
        length: 223000,
        comment: "gAjR4_CbPpQ",
        bitrate: null,
      }),
    );
    expect(rendered).toStrictEqual({
      uri: "youtube:video:gAjR4_CbPpQ",
      name: "Daft Punk - Harder, Better, Faster, Stronger (Official Video)",
      artists: ["Daft Punk (Channel)"],
      album: "YouTube Playlist",
      durationMs: 223000,
    });
    expect(trackOutput.parse(rendered)).toStrictEqual(rendered);
  });

  it("renders date and track number when Mopidy has them", () => {
    const rendered = formatTrack(
      track({ uri: "file:///a.flac", date: "2001-03-12", track_no: 3 }),
    );
    expect(rendered).toStrictEqual({
      uri: "file:///a.flac",
      date: "2001-03-12",
      trackNo: 3,
    });
    expect(trackOutput.parse(rendered)).toStrictEqual(rendered);
  });

  it("Missing track fields are omitted", () => {
    const rendered = formatTrack(tone);
    expect(rendered).toStrictEqual({
      uri: "file:///music/tone-440.wav",
      name: "tone-440.wav",
      durationMs: 30185,
    });
    expect(trackOutput.parse(rendered)).toStrictEqual(rendered);
  });

  it("Artists without names are dropped", () => {
    const rendered = formatTrack(
      track({ uri: "youtube:video:zzzzzzzzzzz", artists: [artist()] }),
    );
    expect(rendered).not.toHaveProperty("artists");
    expect(rendered).toStrictEqual({ uri: "youtube:video:zzzzzzzzzzz" });
    expect(trackOutput.parse(rendered)).toStrictEqual(rendered);
  });

  it("Duration omitted when unknown or not positive", () => {
    for (const length of [null, 0, -1]) {
      const rendered = formatTrack(track({ uri: "file:///a", length }));
      expect(rendered).not.toHaveProperty("durationMs");
      expect(trackOutput.parse(rendered)).toStrictEqual(rendered);
    }
  });

  it("Reference rendered compactly", () => {
    const rendered = formatRef({
      __model__: "Ref",
      uri: "file:///music",
      name: "Files",
      type: "directory",
    });
    expect(rendered).toStrictEqual({
      uri: "file:///music",
      name: "Files",
      type: "directory",
    });
    expect(refOutput.parse(rendered)).toStrictEqual(rendered);
  });

  it("Album rendered compactly", () => {
    const rendered = formatAlbum(
      album({
        uri: "youtube:playlist:PL9u",
        name: "Daft Punk Chill/Relaxing Mix",
        artists: [artist({ uri: "yt:channel:x", name: "Spoiled Pasta" })],
        num_tracks: 14,
        date: null,
      }),
    );
    expect(rendered).toStrictEqual({
      uri: "youtube:playlist:PL9u",
      name: "Daft Punk Chill/Relaxing Mix",
      artists: ["Spoiled Pasta"],
      trackCount: 14,
    });
    expect(albumOutput.parse(rendered)).toStrictEqual(rendered);
  });

  it("renders an album without values as an empty object", () => {
    const rendered = formatAlbum(album());
    expect(rendered).toStrictEqual({});
    expect(albumOutput.parse(rendered)).toStrictEqual(rendered);
  });

  it("Artist and image rendered compactly", () => {
    const renderedArtist = formatArtist(
      artist({ uri: "yt:channel:UC_k", name: "Daft Punk (Channel)" }),
    );
    const renderedImage = formatImage({
      __model__: "Image",
      uri: "https://i.ytimg.com/vi/gAjR4_CbPpQ/hq720.jpg",
      width: null,
      height: null,
    });
    expect(renderedArtist).toStrictEqual({
      uri: "yt:channel:UC_k",
      name: "Daft Punk (Channel)",
    });
    expect(renderedImage).toStrictEqual({
      uri: "https://i.ytimg.com/vi/gAjR4_CbPpQ/hq720.jpg",
    });
    expect(artistOutput.parse(renderedArtist)).toStrictEqual(renderedArtist);
    expect(imageOutput.parse(renderedImage)).toStrictEqual(renderedImage);
  });

  it("renders image width and height when known", () => {
    const rendered = formatImage({
      __model__: "Image",
      uri: "https://i.ytimg.com/x.jpg",
      width: 720,
      height: 404,
    });
    expect(rendered).toStrictEqual({
      uri: "https://i.ytimg.com/x.jpg",
      width: 720,
      height: 404,
    });
    expect(imageOutput.parse(rendered)).toStrictEqual(rendered);
  });

  it("Tracklist track rendered compactly", () => {
    const rendered = formatTlTrack({
      __model__: "TlTrack",
      tlid: 1,
      track: tone,
    });
    expect(rendered).toStrictEqual({
      tlid: 1,
      uri: "file:///music/tone-440.wav",
      name: "tone-440.wav",
      durationMs: 30185,
    });
    expect(tlTrackOutput.parse(rendered)).toStrictEqual(rendered);
  });

  it("formatTlTrack accepts a track with only the fields it reads", () => {
    const rendered = formatTlTrack({
      tlid: 7,
      track: {
        uri: "file:///music/song.mp3",
        name: "Song",
        artists: [{ name: "Artist A" }, { name: null }],
        album: { name: "Album B" },
        length: null,
        date: null,
        track_no: 3,
      },
    });
    expect(rendered).toStrictEqual({
      tlid: 7,
      uri: "file:///music/song.mp3",
      name: "Song",
      artists: ["Artist A"],
      album: "Album B",
      trackNo: 3,
    });
  });
});
