// Integration: server_get_status, server flags and cross-cutting behaviour
// (offline failures, URI and pagination validation) against the dev Mopidy.
import { describe, expect, it } from "vitest";
import {
  MOPIDY_URL,
  UNREACHABLE_MOPIDY_URL,
  connectServer,
  useServer,
} from "./helpers.js";

interface Status {
  connected: boolean;
  mopidyUrl: string;
  mopidyVersion: string | null;
  uriSchemes: string[] | null;
  readOnly: boolean;
  toolsets: string[];
}

describe("server_get_status", () => {
  const server = useServer();

  it("Connected", async () => {
    const status = await server.ok<Status>("server_get_status");
    expect(status.connected).toBe(true);
    expect(status.mopidyUrl).toBe(MOPIDY_URL);
    expect(status.mopidyVersion).toMatch(/^\d+\.\d+/);
    expect(status.uriSchemes).toEqual(
      expect.arrayContaining(["file", "youtube"]),
    );
  });

  it("Malformed URI is rejected before Mopidy is called", async () => {
    const text = await server.fail("library_browse", { uri: "not a uri" });
    expect(text).toMatch(/uri/i);
  });

  it("Limit above the maximum is rejected", async () => {
    const text = await server.fail("library_browse", {
      uri: "file:///music",
      limit: 500,
    });
    expect(text).toMatch(/limit/i);
  });

  it("Unknown URI message lists enabled schemes", async () => {
    const text = await server.fail("library_lookup", { uris: ["nope:x"] });
    expect(text).toContain("nope:x");
    expect(text).toMatch(/Enabled URI schemes: .*\bfile\b/);
  });
});

describe("server flags", () => {
  it("Offline", async () => {
    const server = await connectServer({
      mopidyUrl: UNREACHABLE_MOPIDY_URL,
      waitForMopidy: false,
    });
    try {
      const result = await server.call<Status>("server_get_status");
      expect(result.isError).toBe(false);
      expect(result.data).toMatchObject({
        connected: false,
        mopidyVersion: null,
        uriSchemes: null,
      });
    } finally {
      await server.close();
    }
  });

  it("Failure while Mopidy is offline", async () => {
    const server = await connectServer({
      mopidyUrl: UNREACHABLE_MOPIDY_URL,
      waitForMopidy: false,
    });
    try {
      const text = await server.fail("tracklist_list");
      expect(text).toContain(UNREACHABLE_MOPIDY_URL);
      expect(text).toMatch(/running/i);
    } finally {
      await server.close();
    }
  }, 30_000);

  it("Available in read-only mode", async () => {
    const server = await connectServer({ args: ["--read-only"] });
    try {
      const { tools } = await server.client.listTools();
      const names = tools.map((tool) => tool.name);
      expect(names).toContain("server_get_status");
      // Mutating tool hidden: every listed tool is read-only.
      for (const tool of tools) {
        expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
      }
      expect(names).not.toContain("tracklist_clear");
      expect(names).not.toContain("playback_play");
    } finally {
      await server.close();
    }
  });

  it("Calling a hidden tool", async () => {
    const server = await connectServer({ args: ["--read-only"] });
    try {
      const outcome = await server.client
        .callTool({ name: "tracklist_clear", arguments: {} })
        .then(
          (result) => ({ failed: result.isError === true }),
          () => ({ failed: true }),
        );
      expect(outcome.failed).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("Restricting toolsets", async () => {
    const server = await connectServer({ args: ["--toolsets", "mixer"] });
    try {
      const { tools } = await server.client.listTools();
      const names = tools.map((tool) => tool.name).sort();
      expect(names).toEqual([
        "mixer_get_state",
        "mixer_set_state",
        "server_get_status",
      ]);
    } finally {
      await server.close();
    }
  });
});
