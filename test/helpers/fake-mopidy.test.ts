import { ConnectionError, ServerError } from "../../src/mopidy/lib.js";
import { describe, expect, it, vi } from "vitest";
import { FakeMopidy } from "./fake-mopidy.js";

describe("FakeMopidy", () => {
  it("emits state events like mopidy.js", () => {
    const fake = new FakeMopidy();
    const online = vi.fn();
    const offline = vi.fn();
    const state = vi.fn();
    fake.on("state:online", online);
    fake.on("state:offline", offline);
    fake.on("state", state);

    fake.goOnline();
    fake.goOffline();

    expect(online).toHaveBeenCalledOnce();
    expect(offline).toHaveBeenCalledOnce();
    expect(state.mock.calls).toEqual([["state:online"], ["state:offline"]]);
  });

  it("rejects calls with ConnectionError while offline and does not send them", async () => {
    const fake = new FakeMopidy();
    await expect(fake.getVersion()).rejects.toBeInstanceOf(ConnectionError);
    expect(fake.sent).toEqual([]);
  });

  it("answers scripted results while online", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.version = "4.1.0";
    fake.uriSchemes = ["file"];
    await expect(fake.getVersion()).resolves.toBe("4.1.0");
    await expect(fake.getUriSchemes()).resolves.toEqual(["file"]);
    expect(fake.sent).toEqual(["core.get_version", "core.get_uri_schemes"]);
  });

  it("failNext rejects the next call with ServerError", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.failNext("Unknown URI");
    await expect(fake.getVersion()).rejects.toThrow(ServerError);
    await expect(fake.getVersion()).resolves.toBe("4.0.0");
  });

  it("hangNext keeps the call pending until released", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.hangNext();
    const call = fake.getVersion();
    expect(fake.pendingCount).toBe(1);
    fake.releaseHung();
    await expect(call).resolves.toBe("4.0.0");
    expect(fake.pendingCount).toBe(0);
  });

  it("going offline rejects hung calls with ConnectionError('WebSocket closed')", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.hangNext();
    const call = fake.getVersion();
    fake.goOffline();
    await expect(call).rejects.toThrow("WebSocket closed");
  });

  it("close goes offline and records closure", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    await fake.close();
    expect(fake.closed).toBe(true);
    expect(fake.online).toBe(false);
  });

  it("failNext sets the error data like mopidy.js", async () => {
    const fake = new FakeMopidy();
    fake.goOnline();
    fake.failNext("Application error", { type: "ValidationError" });
    const error: unknown = await fake.getVersion().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServerError);
    expect((error as InstanceType<typeof ServerError>).data).toEqual({
      type: "ValidationError",
    });
  });

  describe("controller scripting", () => {
    it("returns a scripted answer and records the call with its params", async () => {
      const fake = new FakeMopidy();
      fake.goOnline();
      fake.respond("core.library.browse", [{ uri: "file:///music" }]);
      await expect(fake.library.browse({ uri: null })).resolves.toEqual([
        { uri: "file:///music" },
      ]);
      expect(fake.calls).toEqual([
        { method: "core.library.browse", params: { uri: null } },
      ]);
      expect(fake.sent).toEqual(["core.library.browse"]);
    });

    it("passes the params to a scripted answer function", async () => {
      const fake = new FakeMopidy();
      fake.goOnline();
      fake.respond("core.library.lookup", (params) => {
        const { uris } = params as { uris: string[] };
        return Object.fromEntries(uris.map((uri) => [uri, []]));
      });
      fake.respond("core.library.search", []);
      fake.respond("core.library.get_images", {});
      await expect(
        fake.library.lookup({ uris: ["file:///a", "file:///b"] }),
      ).resolves.toEqual({ "file:///a": [], "file:///b": [] });
      await expect(
        fake.library.search({ query: { any: ["x"] } }),
      ).resolves.toEqual([]);
      await expect(
        fake.library.getImages({ uris: ["file:///a"] }),
      ).resolves.toEqual({});
      expect(fake.calls.map((call) => call.method)).toEqual([
        "core.library.lookup",
        "core.library.search",
        "core.library.get_images",
      ]);
    });

    it("hangNext applies to library calls", async () => {
      const fake = new FakeMopidy();
      fake.goOnline();
      fake.respond("core.library.browse", []);
      fake.hangNext();
      const call = fake.library.browse({ uri: null });
      expect(fake.pendingCount).toBe(1);
      fake.releaseHung();
      await expect(call).resolves.toEqual([]);
    });

    it("goOffline applies to library calls", async () => {
      const fake = new FakeMopidy();
      fake.respond("core.library.browse", []);
      await expect(fake.library.browse({ uri: null })).rejects.toBeInstanceOf(
        ConnectionError,
      );
      fake.goOnline();
      fake.hangNext();
      const call = fake.library.browse({ uri: null });
      fake.goOffline();
      await expect(call).rejects.toThrow("WebSocket closed");
    });

    it("rejects an unscripted method and records it in unexpectedCalls", async () => {
      const fake = new FakeMopidy();
      fake.goOnline();
      const error: unknown = await fake.library
        .lookup({ uris: ["file:///a"] })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(ServerError);
      expect((error as Error).message).toContain("core.library.lookup");
      expect(fake.unexpectedCalls).toEqual([
        { method: "core.library.lookup", params: { uris: ["file:///a"] } },
      ]);
    });

    it("does not record core.get_version or core.get_uri_schemes as unexpected", async () => {
      const fake = new FakeMopidy();
      fake.goOnline();
      await fake.getVersion();
      await fake.getUriSchemes();
      expect(fake.unexpectedCalls).toEqual([]);
      expect(fake.calls.map((call) => call.method)).toEqual([
        "core.get_version",
        "core.get_uri_schemes",
      ]);
    });
  });
});
