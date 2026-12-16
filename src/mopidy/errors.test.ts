import { describe, expect, it } from "vitest";
import {
  MopidyConnectionLostError,
  MopidyError,
  MopidyOfflineError,
  MopidyPreconditionError,
  MopidyServerError,
  MopidyTimeoutError,
  MopidyUnknownUriError,
  MopidyUnsupportedError,
  emptyPlaylistsError,
  emptyTracklistError,
  notInTracklistError,
  positionOutOfRangeError,
  toErrorResult,
  tracklistChangedError,
  tracklistFullError,
} from "./errors.js";

const text = (error: MopidyError) => toErrorResult(error).content[0].text;

describe("Mopidy errors", () => {
  it("offline error names the URL and suggests checking that Mopidy is running (Failure while Mopidy is offline)", () => {
    const error = new MopidyOfflineError("ws://pi:6680/mopidy/ws");
    expect(error).toBeInstanceOf(MopidyError);
    expect(error.message).toContain("ws://pi:6680/mopidy/ws");
    expect(error.message).toMatch(/check that Mopidy is running/i);
  });

  it("timeout error says Mopidy did not respond in time and the operation may have been applied (Mopidy never answers)", () => {
    const error = new MopidyTimeoutError(15000);
    expect(error.message).toContain("15000 ms");
    expect(error.message).toMatch(/did not respond/i);
    expect(error.message).toMatch(/may still have been applied/i);
  });

  it("connection-lost error says the outcome is unknown (Drop mid-call)", () => {
    const error = new MopidyConnectionLostError();
    expect(error.message).toMatch(/connection to Mopidy was lost/i);
    expect(error.message).toMatch(/outcome is unknown/i);
  });

  it("server error includes Mopidy's message (Mopidy rejects a request)", () => {
    const error = new MopidyServerError("Invalid URI 'foo:bar'");
    expect(error.message).toContain("Invalid URI 'foo:bar'");
    expect(error.mopidyMessage).toBe("Invalid URI 'foo:bar'");
  });

  it("every message ends with an actionable next step", () => {
    for (const error of [
      new MopidyOfflineError("ws://x/mopidy/ws"),
      new MopidyTimeoutError(1),
      new MopidyConnectionLostError(),
      new MopidyServerError("boom"),
    ]) {
      expect(error.message).toMatch(/\b(check|retry)\b/i);
    }
  });

  it("toErrorResult turns a Mopidy error into an isError tool result", () => {
    const error = new MopidyOfflineError("ws://x/mopidy/ws");
    expect(toErrorResult(error)).toEqual({
      isError: true,
      content: [{ type: "text", text: error.message }],
    });
  });

  it("Unknown URI message lists enabled schemes", () => {
    const error = new MopidyUnknownUriError(
      ["spotify:track:abc"],
      ["file", "youtube", "yt"],
    );
    expect(error).toBeInstanceOf(MopidyError);
    expect(toErrorResult(error).isError).toBe(true);
    expect(text(error)).toBe(
      'No enabled Mopidy backend handles "spotify:track:abc". Enabled URI schemes: file, youtube, yt. Use a URI with one of these schemes, for example from library_search or library_browse.',
    );
  });

  it("Unknown URI message for an enabled scheme", () => {
    const error = new MopidyUnknownUriError(["file:///music/missing.wav"]);
    expect(toErrorResult(error).isError).toBe(true);
    expect(text(error)).toBe(
      'Mopidy found nothing for "file:///music/missing.wav". Copy the URI exactly from library_search or library_browse results, then retry.',
    );
  });

  it("Long URI lists are truncated in messages", () => {
    const uris = Array.from({ length: 8 }, (_, i) => `file:///missing-${i}`);
    const error = new MopidyUnknownUriError(uris);
    expect(toErrorResult(error).isError).toBe(true);
    for (const uri of uris.slice(0, 5)) expect(text(error)).toContain(uri);
    for (const uri of uris.slice(5)) expect(text(error)).not.toContain(uri);
    expect(text(error)).toContain(
      '"file:///missing-3", "file:///missing-4" and 3 more.',
    );
    expect(error.uris).toEqual(uris);
  });

  it("Unknown URI message with a specific source", () => {
    const error = new MopidyUnknownUriError(
      ["m3u:Gone.m3u8"],
      undefined,
      "Copy the URI exactly from playlists_list, then retry.",
    );
    expect(toErrorResult(error).isError).toBe(true);
    expect(text(error)).toBe(
      'Mopidy found nothing for "m3u:Gone.m3u8". Copy the URI exactly from playlists_list, then retry.',
    );
    expect(text(error)).not.toContain("library_search");
  });

  it("Unknown URI message with a specific source and a disabled scheme", () => {
    const error = new MopidyUnknownUriError(
      ["spotify:playlist:abc"],
      ["file", "m3u"],
      "Copy the URI exactly from playlists_list, then retry.",
    );
    expect(toErrorResult(error).isError).toBe(true);
    expect(text(error)).toBe(
      'No enabled Mopidy backend handles "spotify:playlist:abc". Enabled URI schemes: file, m3u. Copy the URI exactly from playlists_list, then retry.',
    );
    expect(text(error)).not.toContain("library_search");
  });

  it("Unsupported operation message names a next step", () => {
    const error = new MopidyUnsupportedError(
      'search within "file:"',
      "no backend in scope returned a search result",
      "Retry with only query (free text), or use library_browse to navigate the library.",
    );
    expect(error).toBeInstanceOf(MopidyError);
    expect(toErrorResult(error).isError).toBe(true);
    expect(text(error)).toBe(
      'Mopidy cannot search within "file:": no backend in scope returned a search result. Retry with only query (free text), or use library_browse to navigate the library.',
    );
  });
});

describe("precondition errors", () => {
  it("MopidyPreconditionError renders Cannot <operation>: <reason>. <next step>", () => {
    const error = new MopidyPreconditionError(
      "do it",
      "it is not possible",
      "Try something else.",
    );
    expect(error).toBeInstanceOf(MopidyError);
    expect(toErrorResult(error).isError).toBe(true);
    expect(text(error)).toBe(
      "Cannot do it: it is not possible. Try something else.",
    );
  });

  it("Precondition failure message names the operation, the reason and a next step", () => {
    const error = emptyTracklistError("shuffle the tracklist");
    expect(toErrorResult(error).isError).toBe(true);
    expect(text(error)).toBe(
      "Cannot shuffle the tracklist: the tracklist is empty. Add tracks with tracklist_add first.",
    );
  });

  it("Long item lists in precondition messages are truncated", () => {
    const tlids = [101, 102, 103, 104, 105, 106, 107, 108];
    const error = notInTracklistError("remove from the tracklist", tlids);
    expect(toErrorResult(error).isError).toBe(true);
    expect(text(error)).toContain(
      "tlid 101, tlid 102, tlid 103, tlid 104, tlid 105 and 3 more",
    );
    expect(text(error)).not.toContain("tlid 106");
  });

  it("renders strings in a mixed item list as quoted URIs", () => {
    const error = notInTracklistError("remove from the tracklist", [
      4,
      "file:///music/a.wav",
    ]);
    expect(text(error)).toContain('tlid 4, "file:///music/a.wav";');
  });

  it("positionOutOfRangeError states the length and the valid positions", () => {
    const error = positionOutOfRangeError(
      "move tracklist entries",
      "fromPosition 4 with count 2 reaches past the last entry",
      5,
    );
    expect(text(error)).toBe(
      "Cannot move tracklist entries: fromPosition 4 with count 2 reaches past the last entry, but the tracklist has 5 entries (positions 0 to 4). Nothing was changed; call tracklist_list for the current positions, then retry.",
    );
  });

  it("notInTracklistError says the entry may already have been removed", () => {
    const error = notInTracklistError("remove from the tracklist", [9999]);
    expect(text(error)).toBe(
      "Cannot remove from the tracklist: no tracklist entry matches tlid 9999; it may already have been removed, by you or another client. Call tracklist_list for the current entries.",
    );
  });

  it("tracklistChangedError names both versions and tracklist_list", () => {
    const error = tracklistChangedError("move tracklist entries", 7, 8);
    expect(text(error)).toBe(
      "Cannot move tracklist entries: the tracklist changed since version 7 (it is now version 8), so positions you read may be stale. Nothing was changed; call tracklist_list and retry with the new positions and version.",
    );
  });

  it("tracklistFullError names tracklist_remove and tracklist_clear", () => {
    const error = tracklistFullError("add to the tracklist");
    expect(text(error)).toBe(
      "Cannot add to the tracklist: the tracklist is full (Mopidy's core/max_tracklist_length setting), and some of the tracks may have been added. Remove entries with tracklist_remove or tracklist_clear, call tracklist_list, then retry.",
    );
  });

  it("emptyPlaylistsError for one playlist says it is an empty playlist", () => {
    const error = emptyPlaylistsError("add to the tracklist", [
      "m3u:empty.m3u8",
    ]);
    expect(text(error)).toBe(
      'Cannot add to the tracklist: "m3u:empty.m3u8" is an empty playlist. Choose another playlist, or add tracks to it first.',
    );
  });

  it("emptyPlaylistsError for several playlists says they are empty playlists", () => {
    const error = emptyPlaylistsError("add to the tracklist", [
      "m3u:a.m3u8",
      "m3u:b.m3u8",
    ]);
    expect(text(error)).toBe(
      'Cannot add to the tracklist: "m3u:a.m3u8", "m3u:b.m3u8" are empty playlists. Choose another playlist, or add tracks to it first.',
    );
  });

  it.each([
    [
      emptyTracklistError("op"),
      "the tracklist is empty",
      "Add tracks with tracklist_add first.",
    ],
    [
      positionOutOfRangeError("op", "p", 1),
      "p, but the tracklist has 1 entry (position 0)",
      "Nothing was changed; call tracklist_list for the current positions, then retry.",
    ],
    [
      notInTracklistError("op", [1]),
      "no tracklist entry matches tlid 1; it may already have been removed, by you or another client",
      "Call tracklist_list for the current entries.",
    ],
    [
      tracklistChangedError("op", 1, 2),
      "the tracklist changed since version 1 (it is now version 2), so positions you read may be stale",
      "Nothing was changed; call tracklist_list and retry with the new positions and version.",
    ],
    [
      tracklistFullError("op"),
      "the tracklist is full (Mopidy's core/max_tracklist_length setting), and some of the tracks may have been added",
      "Remove entries with tracklist_remove or tracklist_clear, call tracklist_list, then retry.",
    ],
    [
      emptyPlaylistsError("op", ["m3u:x"]),
      '"m3u:x" is an empty playlist',
      "Choose another playlist, or add tracks to it first.",
    ],
  ])(
    "builder %# returns a MopidyPreconditionError with its parts",
    (error, reason, nextStep) => {
      expect(error).toBeInstanceOf(MopidyPreconditionError);
      expect(error.operation).toBe("op");
      expect(error.reason).toBe(reason);
      expect(error.nextStep).toBe(nextStep);
    },
  );
});
