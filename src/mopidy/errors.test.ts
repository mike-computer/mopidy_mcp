import { describe, expect, it } from "vitest";
import {
  MopidyConnectionLostError,
  MopidyError,
  MopidyOfflineError,
  MopidyServerError,
  MopidyTimeoutError,
  MopidyUnknownUriError,
  MopidyUnsupportedError,
  toErrorResult,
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
