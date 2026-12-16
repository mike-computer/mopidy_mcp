import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "./config.js";

describe("loadConfig", () => {
  it("Defaults", () => {
    expect(loadConfig([], {})).toEqual({
      mopidyUrl: "ws://localhost:6680/mopidy/ws",
      transport: "stdio",
      host: "127.0.0.1",
      port: 3000,
      token: undefined,
      allowedHosts: [],
      readOnly: false,
      toolsets: [
        "playback",
        "tracklist",
        "library",
        "mixer",
        "playlists",
        "server",
      ],
      callTimeoutMs: 15000,
    });
  });

  it("Supported settings (flags)", () => {
    const config = loadConfig(
      [
        "--mopidy-url",
        "wss://music.lan/mopidy/ws",
        "--transport",
        "http",
        "--host",
        "0.0.0.0",
        "--port",
        "8080",
        "--allowed-hosts",
        "192.168.1.10, music.lan",
        "--read-only",
        "--toolsets",
        "mixer,playback",
        "--call-timeout-ms",
        "2000",
      ],
      { MOPIDY_MCP_TOKEN: "s3cret" },
    );
    expect(config).toEqual({
      mopidyUrl: "wss://music.lan/mopidy/ws",
      transport: "http",
      host: "0.0.0.0",
      port: 8080,
      token: "s3cret",
      allowedHosts: ["192.168.1.10", "music.lan"],
      readOnly: true,
      toolsets: ["mixer", "playback", "server"],
      callTimeoutMs: 2000,
    });
  });

  it("Supported settings (env vars)", () => {
    const config = loadConfig([], {
      MOPIDY_URL: "ws://pi:6680/mopidy/ws",
      MOPIDY_MCP_TRANSPORT: "http",
      MOPIDY_MCP_HOST: "::",
      MOPIDY_MCP_PORT: "9000",
      MOPIDY_MCP_TOKEN: "t",
      MOPIDY_MCP_ALLOWED_HOSTS: "pi.lan",
      MOPIDY_MCP_READ_ONLY: "true",
      MOPIDY_MCP_TOOLSETS: "library",
      MOPIDY_MCP_CALL_TIMEOUT_MS: "500",
    });
    expect(config).toMatchObject({
      mopidyUrl: "ws://pi:6680/mopidy/ws",
      transport: "http",
      host: "::",
      port: 9000,
      token: "t",
      allowedHosts: ["pi.lan"],
      readOnly: true,
      toolsets: ["library", "server"],
      callTimeoutMs: 500,
    });
  });

  it("Flag overrides env", () => {
    const config = loadConfig(["--transport", "http"], {
      MOPIDY_MCP_TRANSPORT: "stdio",
    });
    expect(config.transport).toBe("http");
  });

  it("Empty env var", () => {
    const config = loadConfig([], {
      MOPIDY_URL: "",
      MOPIDY_MCP_TRANSPORT: "",
      MOPIDY_MCP_PORT: "",
      MOPIDY_MCP_TOOLSETS: "",
      MOPIDY_MCP_READ_ONLY: "",
      MOPIDY_MCP_CALL_TIMEOUT_MS: "",
    });
    expect(config).toEqual(loadConfig([], {}));
  });

  it("Allowed hosts are normalized", () => {
    expect(
      loadConfig(
        [
          "--allowed-hosts",
          "Music.LAN, music.lan:3000, fe80::1, [::1]:8080, 192.168.1.10:3000",
        ],
        {},
      ).allowedHosts,
    ).toEqual(["music.lan", "[fe80::1]", "[::1]", "192.168.1.10"]);
  });

  it.each(["http://music.lan", "music.lan/mcp", "user@music.lan", "bad host"])(
    "Invalid value: malformed allowed host %s",
    (entry) => {
      expect(() => loadConfig(["--allowed-hosts", entry], {})).toThrow(
        "--allowed-hosts / MOPIDY_MCP_ALLOWED_HOSTS",
      );
    },
  );

  it("Flag overrides env: --no-read-only turns off read-only set by env", () => {
    expect(
      loadConfig(["--no-read-only"], { MOPIDY_MCP_READ_ONLY: "true" }).readOnly,
    ).toBe(false);
    expect(
      loadConfig(["--read-only"], { MOPIDY_MCP_READ_ONLY: "false" }).readOnly,
    ).toBe(true);
  });

  it("treats an empty token as unset", () => {
    expect(loadConfig([], { MOPIDY_MCP_TOKEN: "" }).token).toBeUndefined();
  });

  it.each([
    [
      "non-ws Mopidy URL",
      ["--mopidy-url", "http://localhost:6680"],
      "--mopidy-url / MOPIDY_URL",
    ],
    ["port 0", ["--port", "0"], "--port / MOPIDY_MCP_PORT"],
    ["port 70000", ["--port", "70000"], "--port / MOPIDY_MCP_PORT"],
    ["non-numeric port", ["--port", "abc"], "--port / MOPIDY_MCP_PORT"],
    [
      "unknown transport",
      ["--transport", "sse"],
      "--transport / MOPIDY_MCP_TRANSPORT",
    ],
    [
      "unknown toolset",
      ["--toolsets", "mixer,karaoke"],
      "--toolsets / MOPIDY_MCP_TOOLSETS",
    ],
    [
      "zero call timeout",
      ["--call-timeout-ms", "0"],
      "--call-timeout-ms / MOPIDY_MCP_CALL_TIMEOUT_MS",
    ],
  ])("Invalid value: %s", (_name, argv, setting) => {
    expect(() => loadConfig(argv, {})).toThrow(ConfigError);
    expect(() => loadConfig(argv, {})).toThrow(setting);
  });

  it("Invalid value: names the accepted values", () => {
    expect(() => loadConfig(["--transport", "sse"], {})).toThrow(/stdio.*http/);
    expect(() => loadConfig(["--toolsets", "karaoke"], {})).toThrow(
      /playback, tracklist, library, mixer, playlists, server/,
    );
  });

  it("Invalid value: invalid boolean env var", () => {
    expect(() => loadConfig([], { MOPIDY_MCP_READ_ONLY: "maybe" })).toThrow(
      "--read-only / MOPIDY_MCP_READ_ONLY",
    );
  });

  it("Invalid value: unknown flag", () => {
    expect(() => loadConfig(["--verbose"], {})).toThrow(ConfigError);
  });
});
