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
});
