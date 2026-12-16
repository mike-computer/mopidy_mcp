import { afterEach, describe, expect, it, vi } from "vitest";
import { log } from "./log.js";

describe("log", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes every level to stderr and nothing to stdout (Logging while serving over stdio)", () => {
    const stdout = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    const stderr = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);

    log.info("connected");
    log.warn("reconnecting");
    log.error("boom", new Error("cause"));

    expect(stdout).not.toHaveBeenCalled();
    const lines = stderr.mock.calls.map(([chunk]) => String(chunk));
    expect(lines[0]).toBe("[mopidy-mcp] info connected\n");
    expect(lines[1]).toBe("[mopidy-mcp] warn reconnecting\n");
    expect(lines[2]).toMatch(/^\[mopidy-mcp\] error boom\nError: cause\n/);
  });

  it("provides a console-compatible object for libraries that log via console", () => {
    const stdout = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    const stderr = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);

    log.console.log("lib says hi");
    log.console.warn("lib warns");
    log.console.error("lib fails");
    log.console.info("lib info");
    log.console.debug("lib debug");

    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).toHaveBeenCalledTimes(5);
  });
  it("writes one compact line per library console call instead of dumping objects", () => {
    const stderr = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    const socket = {
      url: "ws://localhost:6680/mopidy/ws",
      nested: { deep: { deeper: [1, 2, 3] } },
    };
    const errorEvent = {
      type: "error",
      message: "connect ECONNREFUSED 127.0.0.1:6680",
      error: new Error("connect ECONNREFUSED 127.0.0.1:6680"),
      target: socket,
    };

    log.console.warn("WebSocket error:", errorEvent);
    log.console.warn("Server returned error:", {
      code: -32000,
      message: "Application error",
      data: { type: "X" },
    });
    log.console.error("failed:", new Error("boom"));
    log.console.warn("odd value:", { a: { b: { c: { d: 1 } } } }, 42);

    const lines = stderr.mock.calls.map(([chunk]) => String(chunk));
    expect(lines).toEqual([
      "[mopidy-mcp] warn mopidy.js: WebSocket error: connect ECONNREFUSED 127.0.0.1:6680\n",
      "[mopidy-mcp] warn mopidy.js: Server returned error: Application error\n",
      "[mopidy-mcp] error mopidy.js: failed: boom\n",
      "[mopidy-mcp] warn mopidy.js: odd value: { a: { b: [Object] } } 42\n",
    ]);
  });
  it("summarizes a real ws ErrorEvent whose message is empty by its underlying cause", () => {
    const stderr = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    const cause = Object.assign(
      new AggregateError(
        [
          new Error("connect ECONNREFUSED ::1:6999"),
          new Error("connect ECONNREFUSED 127.0.0.1:6999"),
        ],
        "",
      ),
      { code: "ECONNREFUSED" },
    );

    log.console.warn("WebSocket error:", {
      type: "error",
      message: "",
      error: cause,
      target: {},
    });
    log.console.warn(
      "bare:",
      Object.assign(new Error(""), { code: "ETIMEDOUT" }),
    );

    const lines = stderr.mock.calls.map(([chunk]) => String(chunk));
    expect(lines).toEqual([
      "[mopidy-mcp] warn mopidy.js: WebSocket error: connect ECONNREFUSED ::1:6999\n",
      "[mopidy-mcp] warn mopidy.js: bare: ETIMEDOUT\n",
    ]);
  });
});
