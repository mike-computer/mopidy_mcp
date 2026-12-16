import { describe, expect, it } from "vitest";
import {
  MopidyConnectionLostError,
  MopidyError,
  MopidyOfflineError,
  MopidyServerError,
  MopidyTimeoutError,
  toErrorResult,
} from "./errors.js";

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
});
